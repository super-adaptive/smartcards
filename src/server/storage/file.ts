/// <reference types="node" />

import { randomUUID } from 'node:crypto';
import {
  appendFile,
  chmod,
  link,
  mkdir,
  mkdtemp,
  open as openHandle,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  truncate,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type AccessChange,
  type AccessPatch,
  type AccessStamp,
  type AccountKind,
  type AccountsExport,
  byEarliest,
  decideAccess,
  decideKind,
  decideMigration,
  decidePromotion,
  emailKey,
  isOrgAdmin,
  type LoginFields,
  normalEmail,
  parsePersonalView,
  parseRoleChange,
  parseSession,
  parseToken,
  parseUser,
  type SessionRecord,
  type TokenRecord,
  type User,
} from '../../shared/accounts';
import {
  applyCanvasCommand,
  CANVAS_ID,
  type CanvasChangeEntry,
  type CanvasDoc,
  readCanvasDoc,
  validateCanvasDoc,
} from '../../shared/canvas';
import { applyCommand, CommandError } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import { BOARD_ID, noNewId } from '../../shared/ids';
import {
  DEFAULT_POLICIES,
  type OrgLogDraft,
  type OrgLogEntry,
  orgDraft,
  type Policies,
  parseOrgLogEntry,
  parsePolicies,
} from '../../shared/org';
import { type BoardTemplate, parseBoardTemplate } from '../../shared/templates/model';
import { parseTrackerConnection, type TrackerConnection } from '../../shared/trackers';
import type { Actor, Board, ChangeEntry, Id } from '../../shared/types';
import { CHECK_IN_ID, validateBoard } from '../../shared/validate';
import { MAX_PERSONAL_VIEWS, PERSONAL_VIEW_CAP_MESSAGE, type PersonalView } from '../../shared/views';
import { readStoredBoard, replayLegacyBoard, replayLegacyCanvas } from '../legacyGroups';
import { acquireDataDirLock } from '../lock';
import {
  type AccountStorage,
  assertEmailFree,
  checkCanvasImport,
  checkCommitMany,
  type DocWrite,
  type LoadedBoard,
  type LoadedCanvas,
  type SnapshotWrite,
  type StorageBackend,
  staleWrite,
} from './backend';
import { sortTemplates, stripBuiltIn } from './templates';

/** Not a valid board id (it starts with an underscore), so the board scan never takes it for a board. */
const ACCOUNTS_DIR = '_accounts';
const ORG_LOG_FILE = 'org-log.jsonl';
/** Who wrote a stage-2 role-change line: a user id (`u-…`) is a person; `bootstrap`, `migration` and `sign-in` are the server's own writers. */
const legacyActor = (by: string): Actor =>
  by.startsWith('u-') ? { kind: 'person', personId: by } : { kind: 'agent', agentId: by, initiative: 'self' };
/** Likewise for canvases: `_canvases/<canvasId>/canvas.json` and `changes.jsonl`. */
const CANVASES_DIR = '_canvases';
/** Likewise: `_commits/<uuid>.json`, a multi-document commit between its commit point and its last write. */
const COMMITS_DIR = '_commits';

export interface FileBackendOptions {
  /** Test only: runs once a `commitMany` journal is in place, before any line is appended; a throw there is a crash. */
  afterJournal?: () => Promise<void>;
}

/** The journal of one `commitMany`: every write, whole. */
interface CommitJournal {
  writes: DocWrite[];
}

/**
 * Each board lives in `<dataDir>/<boardId>/`: `board.json` (current state), `changes.jsonl` (append-only change log,
 * the source of truth) and `snapshots/<checkInId>.json`. Accounts live beside the boards in `_accounts/`. Opening takes
 * the data directory lock (`lock.ts`), so no other process writes the same directory meanwhile.
 */
export class FileBackend implements StorageBackend {
  private releaseLock: (() => void) | null = null;
  /** Boards (and `canvas:<id>` keys) whose failed log append could not be cut back: the log's tail is unknown until the backend is reopened. */
  private readonly broken = new Set<Id>();
  /** Each document's stored version, `board:<id>` or `canvas:<id>`: what `commitMany` checks its writes against. */
  private readonly versions = new Map<string, number>();
  readonly accounts: FileAccounts;

  constructor(
    private readonly dataDir: string,
    private readonly options: FileBackendOptions = {},
  ) {
    this.accounts = new FileAccounts(join(dataDir, ACCOUNTS_DIR));
  }

  async open(): Promise<LoadedBoard[]> {
    await mkdir(this.dataDir, { recursive: true });
    const release = await acquireDataDirLock(this.dataDir);
    try {
      await this.rollForward();
      this.versions.clear();
      const boards: LoadedBoard[] = [];
      const entries = await readdir(this.dataDir, { withFileTypes: true });
      // Sorted by id, like the SQL backends, so every backend lists boards in the same order.
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (!entry.isDirectory() || !BOARD_ID.test(entry.name)) continue;
        const loaded = await loadBoard(join(this.dataDir, entry.name), entry.name);
        if (loaded) {
          boards.push(loaded);
          this.versions.set(`board:${entry.name}`, loaded.board.version);
        }
      }
      await this.accounts.load();
      this.releaseLock = release;
      return boards;
    } catch (e) {
      release();
      throw e;
    }
  }

  async createBoard(board: Board): Promise<void> {
    const dir = this.boardDir(board.id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'changes.jsonl'), '', { flag: 'a' });
    await writeAtomic(join(dir, 'board.json'), board);
    this.versions.set(`board:${board.id}`, board.version);
  }

  async commit(boardId: Id, change: ChangeEntry, board: Board, snapshot?: SnapshotWrite): Promise<void> {
    if (this.broken.has(boardId)) {
      throw new Error(`board "${boardId}" is unavailable after a failed change log write; reopen the store`);
    }
    const dir = this.boardDir(boardId);
    await this.appendToLog(dir, boardId, change);
    // The log line is the commit point. A later write that fails is repaired when the store is reopened (replay
    // rewrites board.json, missing snapshots are recreated), so it is only logged.
    const report = (what: string) => (e: unknown) =>
      console.error(`board "${boardId}": change ${change.seq} is committed but writing ${what} failed`, e);
    await writeAtomic(join(dir, 'board.json'), board).catch(report('board.json'));
    this.versions.set(`board:${boardId}`, change.seq);
    if (snapshot) await writeSnapshot(dir, snapshot.checkInId, snapshot.board).catch(report('the snapshot'));
  }

  /**
   * Several commits as one unit, with no transaction to lean on: the journal is the commit point. Every write is checked
   * against the versions this backend tracks first; then `_commits/<uuid>.json` holding all of them is renamed into
   * place. From then on the commit has happened: the lines, state files and snapshots follow, the journal goes only after
   * all of them were written, and a failure on the way never rejects. It marks every document whose line isn't certainly
   * appended as broken (refused until reopen) and leaves the journal, which `open()` rolls forward.
   */
  async commitMany(writes: readonly DocWrite[]): Promise<void> {
    checkCommitMany(writes);
    for (const w of writes) {
      if (this.broken.has(brokenKey(w))) {
        throw new Error(`${w.kind} "${w.id}" is unavailable after a failed change log write; reopen the store`);
      }
      const stored = this.versions.get(docKey(w));
      if (stored === undefined || stored !== w.change.seq - 1) throw staleWrite(w, stored ?? null);
    }
    const root = join(this.dataDir, COMMITS_DIR);
    const id = randomUUID();
    const journal = join(root, `${id}.json`);
    try {
      await mkdir(root, { recursive: true });
      await writeAtomic(journal, { writes: [...writes] } satisfies CommitJournal, undefined, true);
    } catch (e) {
      await rm(`${journal}.tmp`, { force: true }).catch(() => {});
      throw e;
    }

    // Committed. Whatever fails from here is repaired by the next open(), never rejected.
    const appended = new Set<string>();
    try {
      await this.options.afterJournal?.();
      for (const w of writes) {
        await appendFile(join(this.docDir(w), 'changes.jsonl'), `${JSON.stringify(w.change)}\n`);
        appended.add(docKey(w));
        this.versions.set(docKey(w), w.change.seq);
      }
    } catch (e) {
      for (const w of writes) if (!appended.has(docKey(w))) this.broken.add(brokenKey(w));
      console.error(`commitMany ${id}: committed, but appending its change lines failed; reopen the store`, e);
      return;
    }
    try {
      for (const w of writes) {
        const dir = this.docDir(w);
        await writeAtomic(join(dir, w.kind === 'board' ? 'board.json' : 'canvas.json'), w.state);
        if (w.kind === 'board' && w.snapshot) await writeSnapshot(dir, w.snapshot.checkInId, w.snapshot.board);
      }
      await unlink(journal);
    } catch (e) {
      // The lines are in, so replay repairs the state files on reopen; the journal stays and is found already applied.
      console.error(`commitMany ${id}: committed, but writing its state files failed`, e);
    }
  }

  private docDir(w: Pick<DocWrite, 'kind' | 'id'>): string {
    return w.kind === 'board' ? this.boardDir(w.id) : this.canvasDir(w.id);
  }

  /**
   * Finishes every `commitMany` a crash or a failure left behind, before any board is read: a log one line short gets
   * the line, a log that has it must hold the same entry (or the store refuses to open), then the journal goes.
   */
  private async rollForward(): Promise<void> {
    const root = join(this.dataDir, COMMITS_DIR);
    const names = await readdir(root).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    for (const name of names.sort()) {
      const path = join(root, name);
      // A journal that never got renamed into place was never committed.
      if (name.endsWith('.tmp')) {
        await rm(path, { force: true });
        continue;
      }
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      // A read error says nothing about the content: let it fail the open (the lock is released, the journal stays).
      const text = await readFile(path, 'utf8');
      const writes = parseJournal(text);
      if (!writes) {
        // The journal is synced before it is renamed into place and lines follow only the rename, so content that is
        // not a whole journal belongs to a commit that never got as far as a line. Keep it for inspection, not for use.
        console.warn(`storage: setting aside the unreadable multi-document commit journal "${id}" as ${name}.corrupt`);
        await rename(path, `${path}.corrupt`);
        continue;
      }
      for (const w of writes) {
        const disagrees = () =>
          new Error(`storage holds a multi-document commit "${id}" that disagrees with ${w.kind} "${w.id}"'s log`);
        const logPath = join(this.docDir(w), 'changes.jsonl');
        const text = await readFile(logPath, 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') throw disagrees();
          throw e;
        });
        const lines = text.split('\n');
        const tail = lines.pop()!;
        // A torn last line is a failed append of this very commit or an older one: cut it, as loading would.
        if (tail !== '') await truncate(logPath, Buffer.byteLength(text) - Buffer.byteLength(tail));
        if (lines.length >= w.change.seq) {
          if (!isDeepStrictEqual(JSON.parse(lines[w.change.seq - 1]!), jsonCopy(w.change))) throw disagrees();
        } else if (lines.length === w.change.seq - 1) {
          await appendFile(logPath, `${JSON.stringify(w.change)}\n`);
        } else {
          throw disagrees();
        }
      }
      await unlink(path);
    }
  }

  async readSnapshot(boardId: Id, checkInId: Id): Promise<Board | null> {
    if (typeof checkInId !== 'string' || !CHECK_IN_ID.test(checkInId)) return null;
    try {
      const path = join(this.boardDir(boardId), 'snapshots', `${checkInId}.json`);
      return readStoredBoard(JSON.parse(await readFile(path, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async listSnapshots(boardId: Id): Promise<SnapshotWrite[]> {
    const dir = join(this.boardDir(boardId), 'snapshots');
    const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    const snapshots: SnapshotWrite[] = [];
    for (const name of names.sort()) {
      const checkInId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
      if (!CHECK_IN_ID.test(checkInId)) continue; // a leftover `.tmp` file
      snapshots.push({ checkInId, board: readStoredBoard(JSON.parse(await readFile(join(dir, name), 'utf8'))) });
    }
    return snapshots;
  }

  /**
   * Builds the board in a temp directory next to the others and renames it into place, so a crash leaves either the
   * whole board or nothing. The temp name starts with a dot, so `open()` never takes it for a board.
   */
  async importBoard({ board, changes, snapshots }: LoadedBoard & { snapshots: SnapshotWrite[] }): Promise<void> {
    if (!BOARD_ID.test(board.id)) throw new CommandError('invalid', `"${board.id}" is not a valid board id`);
    const dir = this.boardDir(board.id);
    if (await exists(dir)) throw new CommandError('conflict', `board "${board.id}" already exists`);
    const tmp = await mkdtemp(join(this.dataDir, `.import-${board.id}-`));
    try {
      const log = changes.map((c) => `${JSON.stringify(c)}\n`).join('');
      await writeFile(join(tmp, 'changes.jsonl'), log);
      for (const s of snapshots) await writeSnapshot(tmp, s.checkInId, s.board);
      await writeAtomic(join(tmp, 'board.json'), board);
      await chmod(tmp, 0o755); // mkdtemp makes 0700; boards made with mkdir get the default mode
      await rename(tmp, dir);
      this.versions.set(`board:${board.id}`, board.version);
    } catch (e) {
      await rm(tmp, { recursive: true, force: true });
      throw e;
    }
  }

  async openCanvases(): Promise<LoadedCanvas[]> {
    if (!this.releaseLock) throw new Error('the file backend is not open');
    const entries = await readdir(join(this.dataDir, CANVASES_DIR), { withFileTypes: true }).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      },
    );
    const canvases: LoadedCanvas[] = [];
    // A dot-name is an import in progress; sorted by id like the SQL backends.
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory() || !CANVAS_ID.test(entry.name)) continue;
      const loaded = await loadCanvas(this.canvasDir(entry.name), entry.name);
      if (loaded) {
        canvases.push(loaded);
        this.versions.set(`canvas:${entry.name}`, loaded.doc.version);
      }
    }
    return canvases;
  }

  async createCanvas(doc: CanvasDoc): Promise<void> {
    if (!CANVAS_ID.test(doc.id)) throw new CommandError('invalid', `"${doc.id}" is not a valid canvas id`);
    const dir = this.canvasDir(doc.id);
    if (await exists(join(dir, 'canvas.json'))) throw new CommandError('conflict', `canvas "${doc.id}" already exists`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'changes.jsonl'), '', { flag: 'a' });
    await writeAtomic(join(dir, 'canvas.json'), doc);
    this.versions.set(`canvas:${doc.id}`, doc.version);
  }

  async commitCanvas(canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void> {
    const key = `canvas:${canvasId}`;
    if (this.broken.has(key)) {
      throw new Error(`canvas "${canvasId}" is unavailable after a failed change log write; reopen the store`);
    }
    const dir = this.canvasDir(canvasId);
    if (!(await exists(join(dir, 'canvas.json')))) {
      throw new CommandError('not_found', `canvas "${canvasId}" does not exist`);
    }
    await this.appendToLog(dir, key, change, `canvas "${canvasId}"`);
    this.versions.set(key, change.seq);
    // As for boards, the log line is the commit point; replay repairs a canvas.json that failed to write.
    await writeAtomic(join(dir, 'canvas.json'), doc).catch((e) =>
      console.error(`canvas "${canvasId}": change ${change.seq} is committed but writing canvas.json failed`, e),
    );
  }

  /** Built in a dot-named temp directory and renamed into place, like `importBoard`. */
  async importCanvas({ doc, changes }: LoadedCanvas): Promise<void> {
    if (!CANVAS_ID.test(doc.id)) throw new CommandError('invalid', `"${doc.id}" is not a valid canvas id`);
    checkCanvasImport(doc, changes);
    const dir = this.canvasDir(doc.id);
    if (await exists(join(dir, 'canvas.json'))) throw new CommandError('conflict', `canvas "${doc.id}" already exists`);
    const root = join(this.dataDir, CANVASES_DIR);
    await mkdir(root, { recursive: true });
    const tmp = await mkdtemp(join(root, `.import-${doc.id}-`));
    try {
      await writeFile(join(tmp, 'changes.jsonl'), changes.map((c) => `${JSON.stringify(c)}\n`).join(''));
      await writeAtomic(join(tmp, 'canvas.json'), doc);
      await chmod(tmp, 0o755);
      await rename(tmp, dir);
      this.versions.set(`canvas:${doc.id}`, doc.version);
    } catch (e) {
      await rm(tmp, { recursive: true, force: true });
      throw e;
    }
  }

  async close(): Promise<void> {
    this.releaseLock?.();
    this.releaseLock = null;
  }

  private boardDir(boardId: Id): string {
    return join(this.dataDir, boardId);
  }

  private canvasDir(canvasId: Id): string {
    return join(this.dataDir, CANVASES_DIR, canvasId);
  }

  /** Appends one log line; on failure cuts the log back so no fragment is left for the next line to land on. */
  private async appendToLog(
    dir: string,
    key: string,
    change: ChangeEntry | CanvasChangeEntry,
    what = `board "${key}"`,
  ) {
    const path = join(dir, 'changes.jsonl');
    const { size } = await stat(path);
    try {
      await appendFile(path, `${JSON.stringify(change)}\n`);
    } catch (e) {
      try {
        await truncate(path, size);
      } catch (cut) {
        this.broken.add(key);
        console.error(`${what}: could not cut the change log back after a failed write`, cut);
      }
      throw e;
    }
  }
}

const docKey = (w: Pick<DocWrite, 'kind' | 'id'>) => `${w.kind}:${w.id}`;
/** The key `broken` uses: a board's bare id, `canvas:<id>` for a canvas. */
const brokenKey = (w: Pick<DocWrite, 'kind' | 'id'>) => (w.kind === 'board' ? w.id : `canvas:${w.id}`);
const byId = <T extends { id: Id }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const copy = <T>(value: T): T => structuredClone(value);
const byBoardId = (a: TrackerConnection, b: TrackerConnection) =>
  a.boardId < b.boardId ? -1 : a.boardId > b.boardId ? 1 : 0;
const viewKey = (ownerId: Id, id: Id) => JSON.stringify([ownerId, id]);
const byOwnerThenId = (a: PersonalView, b: PersonalView) =>
  a.ownerId === b.ownerId ? byId(a, b) : a.ownerId < b.ownerId ? -1 : 1;

/**
 * Accounts as one JSON file per kind in `<dataDir>/_accounts/` (users, tokens, sessions, personal views, the organisation log and its settings), written
 * atomically and readable by the owner only. The directory lock makes this process the only writer, so the files are
 * loaded once and kept in memory; writes are queued so two at once cannot lose each other, and memory only changes after
 * the file did. A file that cannot be read refuses `open()`.
 */
class FileAccounts implements AccountStorage {
  private users = new Map<Id, User>();
  private tokens = new Map<Id, TokenRecord>();
  private sessions = new Map<string, SessionRecord>();
  private orgLog: OrgLogEntry[] = [];
  private policies: Policies = { ...DEFAULT_POLICIES };
  private views = new Map<string, PersonalView>();
  private trackers = new Map<Id, TrackerConnection>();
  private templates = new Map<Id, BoardTemplate>();
  private loaded = false;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly dir: string) {}

  async load() {
    this.loaded = false;
    this.tail = Promise.resolve();
    const users = await this.read('users.json', parseUser);
    const tokens = await this.read('tokens.json', parseToken);
    const sessions = await this.read('sessions.json', parseSession);
    this.orgLog = await this.readOrgLog();
    this.policies = await this.readSettings();
    const views = await this.read('views.json', parsePersonalView);
    const trackers = await this.read('trackers.json', parseTrackerConnection);
    this.trackers = new Map(trackers.map((c) => [c.boardId, c]));
    const templates = await this.read('templates.json', parseBoardTemplate);
    this.templates = new Map(templates.map((t) => [t.id, stripBuiltIn(t)]));
    this.users = new Map(users.map((u) => [u.id, u]));
    this.views = new Map(views.map((v) => [viewKey(v.ownerId, v.id), v]));
    this.tokens = new Map(tokens.map((t) => [t.id, t]));
    this.sessions = new Map(sessions.map((s) => [s.hash, s]));
    const clash = findClash(users, tokens);
    if (clash) throw new Error(`accounts: ${clash}`);
    this.loaded = true;
  }

  async getUser(id: Id) {
    return copyOrNull(this.open().users.get(id));
  }
  async findUserBySubject(issuer: string, subject: string) {
    return copyOrNull([...this.open().users.values()].find((u) => u.issuer === issuer && u.subject === subject));
  }
  async findUserByEmail(email: string) {
    const key = normalEmail(email);
    const matches = [...this.open().users.values()].filter((u) => emailKey(u) === key);
    return copyOrNull(matches.sort(byEarliest)[0]);
  }
  async listUsers() {
    return copy([...this.open().users.values()].sort(byId));
  }
  async countAdmins() {
    return [...this.open().users.values()].filter((u) => isOrgAdmin(u) && !u.disabled).length;
  }
  putUser(user: User, log: OrgLogDraft[] = []) {
    return this.write(async () => {
      for (const other of this.users.values()) {
        if (other.id !== user.id && other.issuer === user.issuer && other.subject === user.subject) {
          throw new CommandError('conflict', 'a user with this issuer and subject already exists');
        }
      }
      assertEmailFree(this.users.get(user.id) ?? null, user, this.emailHolder(emailKey(user), user.id));
      await this.appendLog(log);
      const next = new Map(this.users).set(user.id, copy(user));
      await this.persist('users.json', [...next.values()]);
      this.users = next;
    });
  }
  private emailHolder(key: string | null, exceptId: Id): Id | null {
    if (key === null) return null;
    return [...this.users.values()].find((u) => u.id !== exceptId && emailKey(u) === key)?.id ?? null;
  }
  recordLogin(id: Id, login: LoginFields) {
    return this.write(async () => {
      const user = this.users.get(id);
      if (!user || user.disabled) return null;
      const next = { ...user, ...login };
      assertEmailFree(user, next, this.emailHolder(emailKey(next), id));
      return this.storeUser(next);
    });
  }
  promoteFirstAdmin(id: Id, log: OrgLogDraft[] = []) {
    return this.write(async () => {
      const promoted = decidePromotion([...this.users.values()], id);
      if (!promoted) return null;
      await this.appendLog(log);
      return this.storeUser(promoted);
    });
  }
  markMigrated(id: Id, orgAdmin: boolean, stamp: AccessStamp) {
    return this.write(async () => {
      const user = this.users.get(id);
      if (!user) return null;
      const decision = decideMigration(user, orgAdmin);
      if (!decision) return copy(user);
      await this.appendLog([orgDraft(stamp, decision.event)]);
      return this.storeUser(decision.user);
    });
  }
  /** The log line, then what ends, then the user that makes the change real: a crash part way can only over-log or over-revoke. */
  changeAccess(id: Id, patch: AccessPatch, stamp: AccessStamp): Promise<AccessChange> {
    return this.write(async () => {
      const decision = decideAccess([...this.users.values()], id, patch);
      if (decision.outcome !== 'applied') return decision;
      const { user, event, endsAccess } = decision;
      if (event) {
        await this.appendLog([orgDraft(stamp, event)]);
        let sessions = this.sessions;
        let tokens = this.tokens;
        if (endsAccess) {
          tokens = new Map(
            [...tokens].map(([key, t]) => [key, t.userId === id && !t.revokedAt ? { ...t, revokedAt: stamp.at } : t]),
          );
          await this.persist('tokens.json', [...tokens.values()]);
          sessions = new Map([...sessions].filter(([, s]) => s.userId !== id));
          await this.persist('sessions.json', [...sessions.values()]);
        }
        await this.storeUser(user);
        this.tokens = tokens;
        this.sessions = sessions;
      }
      return { outcome: 'applied', user: copy(user) };
    });
  }
  setPassword(id: Id, hash: string, mustChange: boolean, log?: OrgLogDraft) {
    return this.write(async () => {
      const user = this.users.get(id);
      if (!user) return null;
      if (log) await this.appendLog([log]);
      return this.storeUser({ ...user, passwordHash: hash, mustChangePassword: mustChange });
    });
  }
  setKind(id: Id, kind: AccountKind, stamp: AccessStamp): Promise<AccessChange> {
    return this.write(async () => {
      const decision = decideKind([...this.users.values()], id, kind);
      if (decision.outcome !== 'applied') return decision;
      if (decision.event) {
        await this.appendLog([orgDraft(stamp, decision.event)]);
        await this.storeUser(decision.user);
      }
      return { outcome: 'applied', user: copy(decision.user) };
    });
  }
  private async storeUser(user: User) {
    const next = new Map(this.users).set(user.id, user);
    await this.persist('users.json', [...next.values()]);
    this.users = next;
    return copy(user);
  }

  putSession(session: SessionRecord) {
    return this.write(async () => {
      const next = new Map(this.sessions).set(session.hash, copy(session));
      await this.persist('sessions.json', [...next.values()]);
      this.sessions = next;
    });
  }
  touchSession(hash: string, expiresAt: string) {
    return this.write(async () => {
      const session = this.sessions.get(hash);
      if (!session) return;
      const next = new Map(this.sessions).set(hash, { ...session, expiresAt });
      await this.persist('sessions.json', [...next.values()]);
      this.sessions = next;
    });
  }
  async getSession(hash: string) {
    return copyOrNull(this.open().sessions.get(hash));
  }
  deleteSession(hash: string) {
    return this.dropSessions((s) => s.hash === hash);
  }
  deleteSessionsFor(userId: Id) {
    return this.dropSessions((s) => s.userId === userId);
  }
  private dropSessions(doomed: (s: SessionRecord) => boolean) {
    return this.write(async () => {
      const next = new Map([...this.sessions].filter(([, s]) => !doomed(s)));
      if (next.size === this.sessions.size) return;
      await this.persist('sessions.json', [...next.values()]);
      this.sessions = next;
    });
  }

  putToken(token: TokenRecord) {
    return this.write(async () => {
      for (const other of this.tokens.values()) {
        if (other.id !== token.id && other.hash === token.hash) {
          throw new CommandError('conflict', 'a token with this hash already exists');
        }
      }
      const next = new Map(this.tokens).set(token.id, copy(token));
      await this.persist('tokens.json', [...next.values()]);
      this.tokens = next;
    });
  }
  async getToken(id: Id) {
    return copyOrNull(this.open().tokens.get(id));
  }
  touchToken(id: Id, lastUsedAt: string) {
    return this.write(async () => {
      const token = this.tokens.get(id);
      if (!token) return;
      const next = new Map(this.tokens).set(id, { ...token, lastUsedAt });
      await this.persist('tokens.json', [...next.values()]);
      this.tokens = next;
    });
  }
  async getTokenByHash(hash: string) {
    return copyOrNull([...this.open().tokens.values()].find((t) => t.hash === hash));
  }
  async listTokens(userId: Id) {
    const own = [...this.open().tokens.values()].filter((t) => t.userId === userId);
    return copy(own.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : byId(a, b))));
  }

  appendOrgLog(draft: OrgLogDraft) {
    return this.write(async () => copy((await this.appendLog([draft]))[0] as OrgLogEntry));
  }
  async listOrgLog(range: { since?: string; until?: string } = {}) {
    const { since, until } = range;
    return copy(
      this.open().orgLog.filter((e) => (since === undefined || e.at >= since) && (until === undefined || e.at < until)),
    );
  }
  async readPolicies() {
    return copy(this.open().policies);
  }
  /** The log line first, then the setting (R9): a crash may leave the line without the change, never the reverse. */
  writePolicies(policies: Policies, log: OrgLogDraft) {
    return this.write(async () => {
      await this.appendLog([log]);
      await this.persist('org-settings.json', policies);
      this.policies = copy(policies);
    });
  }

  /** Appends to the log file and then to memory, so the next `seq` follows what is on disk. Call inside `write`. */
  private async appendLog(drafts: OrgLogDraft[]): Promise<OrgLogEntry[]> {
    if (!drafts.length) return [];
    const entries = drafts.map((d, i): OrgLogEntry => ({ seq: this.orgLog.length + 1 + i, ...copy(d) }));
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, ORG_LOG_FILE);
    // Only a missing log is empty: any other failure refuses the append, since cutting back to a guessed size of 0
    // would wipe the log.
    const size = await stat(path).then(
      (st) => st.size,
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return 0;
        throw e;
      },
    );
    try {
      await appendFile(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
    } catch (e) {
      // Cut back what a failed append wrote, so the next line doesn't land on a fragment.
      await truncate(path, size).catch(() => {});
      throw e;
    }
    this.orgLog = [...this.orgLog, ...entries];
    return entries;
  }

  async listViews(ownerId: Id, canvasId: Id) {
    const own = [...this.open().views.values()].filter((v) => v.ownerId === ownerId && v.canvasId === canvasId);
    return copy(own.sort(byId));
  }
  putView(view: PersonalView) {
    return this.write(async () => {
      const key = viewKey(view.ownerId, view.id);
      const stored = this.views.get(key);
      if (stored && stored.canvasId !== view.canvasId) {
        throw new CommandError('conflict', `view "${view.id}" belongs to another canvas`);
      }
      if (!stored) {
        const kept = [...this.views.values()].filter((v) => v.ownerId === view.ownerId && v.canvasId === view.canvasId);
        if (kept.length >= MAX_PERSONAL_VIEWS) throw new CommandError('invalid', PERSONAL_VIEW_CAP_MESSAGE);
      }
      const next = new Map(this.views).set(key, copy(view));
      await this.persist('views.json', [...next.values()]);
      this.views = next;
    });
  }
  deleteView(ownerId: Id, viewId: Id) {
    return this.write(async () => {
      const key = viewKey(ownerId, viewId);
      if (!this.views.has(key)) return false;
      const next = new Map(this.views);
      next.delete(key);
      await this.persist('views.json', [...next.values()]);
      this.views = next;
      return true;
    });
  }

  async getTrackerConnection(boardId: Id) {
    return copyOrNull(this.open().trackers.get(boardId));
  }
  async listTrackerConnections() {
    return copy([...this.open().trackers.values()].sort(byBoardId));
  }
  /** The log line first, then the connection (R9). */
  putTrackerConnection(connection: TrackerConnection, log: OrgLogDraft) {
    return this.write(async () => {
      await this.appendLog([log]);
      const next = new Map(this.trackers).set(connection.boardId, copy(connection));
      await this.persist('trackers.json', [...next.values()]);
      this.trackers = next;
    });
  }
  deleteTrackerConnection(boardId: Id, log: OrgLogDraft) {
    return this.write(async () => {
      if (!this.trackers.has(boardId)) return false;
      await this.appendLog([log]);
      const next = new Map(this.trackers);
      next.delete(boardId);
      await this.persist('trackers.json', [...next.values()]);
      this.trackers = next;
      return true;
    });
  }

  async getTemplate(id: Id) {
    return copyOrNull(this.open().templates.get(id));
  }
  async listTemplates() {
    return copy(sortTemplates([...this.open().templates.values()]));
  }
  /** The log line first, then the template. */
  putTemplate(template: BoardTemplate, log: OrgLogDraft) {
    return this.write(async () => {
      await this.appendLog([log]);
      const next = new Map(this.templates).set(template.id, stripBuiltIn(copy(template)));
      await this.persist('templates.json', [...next.values()]);
      this.templates = next;
    });
  }
  deleteTemplate(id: Id, log: OrgLogDraft) {
    return this.write(async () => {
      if (!this.templates.has(id)) return false;
      await this.appendLog([log]);
      const next = new Map(this.templates);
      next.delete(id);
      await this.persist('templates.json', [...next.values()]);
      this.templates = next;
      return true;
    });
  }

  async exportAll() {
    this.open();
    return copy({
      users: [...this.users.values()].sort(byId),
      tokens: [...this.tokens.values()].sort(byId),
      orgLog: this.orgLog,
      policies: this.policies,
      views: [...this.views.values()].sort(byOwnerThenId),
      trackers: [...this.trackers.values()].sort(byBoardId),
      templates: sortTemplates([...this.templates.values()]),
    });
  }

  /** Tokens, the log, the policies and views go to disk before the users, so a crash part way still leaves storage without users. */
  importAll(data: AccountsExport) {
    return this.write(async () => {
      if (this.users.size) throw new CommandError('conflict', 'accounts already exist');
      const clash = findClash(data.users, data.tokens);
      if (clash) throw new CommandError('conflict', clash);
      await this.persist('tokens.json', data.tokens);
      await this.writeOrgLog(data.orgLog);
      await this.persist('org-settings.json', data.policies);
      const views = data.views ?? [];
      await this.persist('views.json', views);
      const trackers = data.trackers ?? [];
      await this.persist('trackers.json', trackers);
      const templates = (data.templates ?? []).map((t) => stripBuiltIn(parseBoardTemplate(t, 'an imported template')));
      await this.persist('templates.json', templates);
      await this.persist('users.json', data.users);
      this.tokens = new Map(data.tokens.map((t) => [t.id, copy(t)]));
      this.orgLog = copy(data.orgLog);
      this.policies = copy(data.policies);
      this.views = new Map(views.map((v) => [viewKey(v.ownerId, v.id), copy(v)]));
      this.trackers = new Map(trackers.map((c) => [c.boardId, copy(c)]));
      this.templates = new Map(templates.map((t) => [t.id, copy(t)]));
      this.users = new Map(data.users.map((u) => [u.id, copy(u)]));
    });
  }

  private open(): this {
    if (!this.loaded) throw new Error('the file backend is not open');
    return this;
  }

  /** Runs `fn` after every write queued before it. */
  private write<R>(fn: () => Promise<R>): Promise<R> {
    if (!this.loaded) return Promise.reject(new Error('the file backend is not open'));
    const next = this.tail.then(fn);
    this.tail = next.catch(() => {});
    return next;
  }

  private async persist(file: string, value: unknown) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeAtomic(join(this.dir, file), value, 0o600);
  }

  /**
   * `org-log.jsonl`, one entry per line. When it is absent the stage-2 `role-changes.json` is copied into it once as
   * `legacy` events (R8), so a second open finds the file and adds none.
   */
  private async readOrgLog(): Promise<OrgLogEntry[]> {
    let text: string;
    try {
      text = await readFile(join(this.dir, ORG_LOG_FILE), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`accounts: ${ACCOUNTS_DIR}/${ORG_LOG_FILE} is unreadable: ${(e as Error).message}`);
      }
      const legacy = (await this.read('role-changes.json', parseRoleChange)).map(
        (c, i): OrgLogEntry => ({
          seq: i + 1,
          at: c.at,
          actor: legacyActor(c.by),
          event: { type: 'legacy', userId: c.userId, change: c.change },
        }),
      );
      if (legacy.length) await this.writeOrgLog(legacy);
      return legacy;
    }
    try {
      const lines = text.split('\n');
      const tail = lines.pop() as string; // '' when the log ends with a newline
      if (tail !== '') {
        // A crash mid-append leaves a partial last line; cut the log back to the last full line.
        await truncate(join(this.dir, ORG_LOG_FILE), Buffer.byteLength(text) - Buffer.byteLength(tail));
      }
      return lines
        .filter((line) => line.trim() !== '')
        .map((line, i) => parseOrgLogEntry(JSON.parse(line), `line ${i + 1}`));
    } catch (e) {
      throw new Error(`accounts: ${ACCOUNTS_DIR}/${ORG_LOG_FILE} is unreadable: ${(e as Error).message}`);
    }
  }
  private async writeOrgLog(entries: OrgLogEntry[]) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, ORG_LOG_FILE);
    await writeFile(`${path}.tmp`, entries.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
  private async readSettings(): Promise<Policies> {
    let text: string;
    try {
      text = await readFile(join(this.dir, 'org-settings.json'), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_POLICIES };
      throw new Error(`accounts: ${ACCOUNTS_DIR}/org-settings.json is unreadable: ${(e as Error).message}`);
    }
    try {
      return parsePolicies(JSON.parse(text));
    } catch (e) {
      throw new Error(`accounts: ${ACCOUNTS_DIR}/org-settings.json is unreadable: ${(e as Error).message}`);
    }
  }

  private async read<T>(file: string, parse: (value: unknown, what: string) => T): Promise<T[]> {
    let text: string;
    try {
      text = await readFile(join(this.dir, file), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(`accounts: ${ACCOUNTS_DIR}/${file} is unreadable: ${(e as Error).message}`);
    }
    try {
      const items = JSON.parse(text) as unknown;
      if (!Array.isArray(items)) throw new Error('it is not a list');
      return items.map((item, i) => parse(item, `record ${i + 1}`));
    } catch (e) {
      throw new Error(`accounts: ${ACCOUNTS_DIR}/${file} is unreadable: ${(e as Error).message}`);
    }
  }
}

function copyOrNull<T>(value: T | undefined): T | null {
  return value === undefined ? null : copy(value);
}

/** Two users with one issuer and subject, or two tokens with one hash: what the SQL backends refuse with a unique index. */
function findClash(users: User[], tokens: TokenRecord[]): string | null {
  const subjects = new Set<string>();
  for (const u of users) {
    const key = JSON.stringify([u.issuer, u.subject]);
    if (subjects.has(key)) return 'two users share an issuer and subject';
    subjects.add(key);
  }
  const hashes = new Set<string>();
  for (const t of tokens) {
    if (hashes.has(t.hash)) return 'two tokens share a hash';
    hashes.add(t.hash);
  }
  return null;
}

function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function writeAtomic(path: string, value: unknown, mode?: number, durable = false) {
  await writeFile(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, ...(mode === undefined ? [] : [{ mode }]));
  // Durable writes (the commit journal) reach the disk before the rename and the rename before anything depends on it,
  // so a power cut leaves the whole file or none. Two fsyncs, so only the journal pays; board.json is repaired by replay.
  if (durable) await syncPath(`${path}.tmp`);
  await rename(`${path}.tmp`, path);
  if (durable) await syncPath(dirname(path), true);
}

/** The writes of a journal, or null unless the whole of it is well formed (nothing is applied from a part). */
function parseJournal(text: string): DocWrite[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const writes = (parsed as { writes?: unknown } | null)?.writes;
  if (!Array.isArray(writes) || !writes.length) return null;
  for (const w of writes as Partial<DocWrite>[]) {
    if (typeof w !== 'object' || w === null) return null;
    const idOk = w.kind === 'board' ? BOARD_ID.test(String(w.id)) : w.kind === 'canvas' && CANVAS_ID.test(String(w.id));
    const seq = (w.change as { seq?: unknown } | undefined)?.seq;
    if (!idOk || typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return null;
  }
  return writes as DocWrite[];
}

async function syncPath(path: string, tolerant = false) {
  try {
    const handle = await openHandle(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (e) {
    if (!tolerant) throw e; // a directory cannot always be opened or synced (Windows); the file itself was synced
  }
}

/**
 * Creates `snapshots/<id>.json`, never replacing an existing file: the content goes to a temp file first and is then
 * hard-linked into place, which fails if the target exists. Refuses ids that could leave the snapshots directory.
 */
async function writeSnapshot(boardDir: string, checkInId: Id, board: Board) {
  const snapshots = join(boardDir, 'snapshots');
  const target = resolve(snapshots, `${checkInId}.json`);
  const inside = relative(resolve(snapshots), target);
  if (!CHECK_IN_ID.test(checkInId) || inside.startsWith('..') || inside.includes(sep)) {
    throw new CommandError('invalid', `refusing to write a snapshot for check-in id "${checkInId}"`);
  }
  await mkdir(snapshots, { recursive: true });
  const tmp = `${target}.tmp`;
  await writeFile(tmp, `${JSON.stringify(board, null, 2)}\n`);
  try {
    await link(tmp, target);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

/** Loads one board directory: drops a half-written last log line and replays entries newer than board.json. */
async function loadBoard(dir: string, boardId: Id): Promise<LoadedBoard | null> {
  const fail = (message: string) => new Error(`board "${boardId}": ${message}`);
  let board: Board;
  try {
    board = readStoredBoard(JSON.parse(await readFile(join(dir, 'board.json'), 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; // creation never finished
    throw fail(`board.json is unreadable: ${(e as Error).message}`);
  }
  if (board.id !== boardId) {
    throw fail(
      `directory ${dir} holds the board "${board.id}", so it is a copy or was renamed; remove it or restore its name`,
    );
  }

  const logPath = join(dir, 'changes.jsonl');
  const text = await readFile(logPath, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return '';
    throw e;
  });
  const lines = text.split('\n');
  const tail = lines.pop()!; // '' when the log ends with a newline
  const changes: ChangeEntry[] = lines.map((line, i) => {
    try {
      return JSON.parse(line) as ChangeEntry;
    } catch {
      throw fail(`changes.jsonl line ${i + 1} is not valid JSON`);
    }
  });
  if (tail !== '') {
    // A crash mid-append leaves a partial last line; cut the log back to the last full line.
    const keep = Buffer.byteLength(text) - Buffer.byteLength(tail);
    await truncate(logPath, keep);
  }

  changes.forEach((e, i) => {
    if (e.seq !== i + 1) throw fail(`changes.jsonl line ${i + 1} has seq ${e.seq}, expected ${i + 1}`);
  });
  if (board.version > changes.length) {
    throw fail(`board.json is at version ${board.version} but the log ends at seq ${changes.length}`);
  }
  // Exact board states by version, for recreating snapshots a crash left unwritten.
  const known = new Map<number, Board>([[board.version, board]]);
  const stale = changes.slice(board.version);
  board = replay(board, stale, fail, (b, e) => e.command.type === 'checkIn.end' && known.set(b.version, b));
  const errors = validateBoard(board);
  if (errors.length) throw fail(`invalid state: ${errors.join('; ')}`);
  if (stale.length) await writeAtomic(join(dir, 'board.json'), board);
  await restoreSnapshots(dir, boardId, board, changes, known, fail);
  return { board, changes };
}

function replay(
  board: Board,
  entries: ChangeEntry[],
  fail: (m: string) => Error,
  onEach?: (b: Board, entry: ChangeEntry) => void,
): Board {
  let current = board;
  for (const entry of entries) {
    try {
      // A pre-3b owner change replays onto the legacy field; everything else through the shared apply.
      const legacy = replayLegacyBoard(current, entry.command);
      const next =
        legacy ?? applyCommand(current, entry.command, { actor: entry.actor, now: entry.at, newId: noNewId }).board;
      current = { ...next, version: entry.seq };
    } catch (e) {
      throw fail(`replaying change seq ${entry.seq} failed: ${(e as Error).message}`);
    }
    onEach?.(current, entry);
  }
  return current;
}

/**
 * A crash between the checkIn.end log line and its snapshot file loses the snapshot; rebuild it from the board state
 * right after that entry. States not at hand are recomputed by replaying the whole log from a fresh board.
 */
async function restoreSnapshots(
  dir: string,
  boardId: Id,
  board: Board,
  changes: ChangeEntry[],
  known: Map<number, Board>,
  fail: (m: string) => Error,
) {
  const missing: ChangeEntry[] = [];
  for (const e of changes) {
    if (e.command.type !== 'checkIn.end' || !e.checkInId) continue;
    if (!(await exists(join(dir, 'snapshots', `${e.checkInId}.json`)))) missing.push(e);
  }
  if (!missing.length) return;
  if (missing.some((e) => !known.has(e.seq))) {
    // Board title at creation: the first title change recorded the original in its inverse.
    const renamed = changes.find((e) => e.command.type === 'config.update' && e.command.patch.title !== undefined);
    const original = renamed?.inverse?.type === 'config.update' ? renamed.inverse.patch.title : undefined;
    const rebuilt = new Map<number, Board>();
    // A board on a canvas other than the default carries its canvasId from creation; the replay must start with it.
    const fresh = createBoard(boardId, original ?? board.title);
    if (board.canvasId !== undefined) fresh.canvasId = board.canvasId;
    if (board.type !== undefined) fresh.type = board.type;
    const final = replay(fresh, changes, fail, (b, e) => {
      if (e.command.type === 'checkIn.end') rebuilt.set(b.version, b);
    });
    // Only trust the rebuild if it lands exactly on the loaded state; otherwise leave those snapshots missing.
    if (isDeepStrictEqual(jsonCopy(final), jsonCopy(board))) {
      for (const [seq, b] of rebuilt) if (!known.has(seq)) known.set(seq, b);
    }
  }
  for (const e of missing) {
    const state = known.get(e.seq);
    if (state) await writeSnapshot(dir, e.checkInId!, state);
    else console.warn(`board "${boardId}": snapshot ${e.checkInId} is missing and could not be rebuilt from the log`);
  }
}

/** Loads one canvas directory: drops a half-written last log line and replays entries newer than canvas.json. */
async function loadCanvas(dir: string, canvasId: Id): Promise<LoadedCanvas | null> {
  const fail = (message: string) => new Error(`canvas "${canvasId}": ${message}`);
  let doc: CanvasDoc;
  try {
    doc = readCanvasDoc(JSON.parse(await readFile(join(dir, 'canvas.json'), 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; // creation never finished
    throw fail(`canvas.json is unreadable: ${(e as Error).message}`);
  }
  if (doc.id !== canvasId) {
    throw fail(
      `directory ${dir} holds the canvas "${doc.id}", so it is a copy or was renamed; remove it or restore its name`,
    );
  }

  const logPath = join(dir, 'changes.jsonl');
  const text = await readFile(logPath, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return '';
    throw e;
  });
  const lines = text.split('\n');
  const tail = lines.pop()!;
  const changes: CanvasChangeEntry[] = lines.map((line, i) => {
    try {
      return JSON.parse(line) as CanvasChangeEntry;
    } catch {
      throw fail(`changes.jsonl line ${i + 1} is not valid JSON`);
    }
  });
  if (tail !== '') await truncate(logPath, Buffer.byteLength(text) - Buffer.byteLength(tail));

  changes.forEach((e, i) => {
    if (e.seq !== i + 1) throw fail(`changes.jsonl line ${i + 1} has seq ${e.seq}, expected ${i + 1}`);
  });
  if (doc.version > changes.length) {
    throw fail(`canvas.json is at version ${doc.version} but the log ends at seq ${changes.length}`);
  }
  const stale = changes.slice(doc.version);
  for (const entry of stale) {
    try {
      // A delete only reached the log after the store checked the board count, and a placement after the overlap check,
      // so replay needs neither (and must not depend on today's boards).
      // A pre-3b group or access command replays onto the legacy fields; everything else through the shared apply.
      const legacy = replayLegacyCanvas(doc, entry.command);
      doc = {
        ...(legacy ??
          applyCanvasCommand(doc, entry.command, {
            actor: entry.actor,
            now: entry.at,
            boardCount: 0,
            boards: [],
            lanesOf: () => null,
            replay: true,
            newId: noNewId,
          }).doc),
        version: entry.seq,
      };
    } catch (e) {
      throw fail(`replaying change seq ${entry.seq} failed: ${(e as Error).message}`);
    }
  }
  const errors = validateCanvasDoc(doc);
  if (errors.length) throw fail(`invalid state: ${errors.join('; ')}`);
  if (stale.length) await writeAtomic(join(dir, 'canvas.json'), doc);
  return { doc, changes };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}
