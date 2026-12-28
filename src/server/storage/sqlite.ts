/// <reference types="bun" />
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  type AccessChange,
  type AccessPatch,
  type AccessStamp,
  type AccountKind,
  type AccountsExport,
  decideAccess,
  decideKind,
  decideMigration,
  decidePromotion,
  emailKey,
  emailOwners,
  isOrgAdmin,
  type LoginFields,
  normalEmail,
  parsePersonalView,
  parseSession,
  parseToken,
  parseUser,
  type SessionRecord,
  type TokenRecord,
  type User,
} from '../../shared/accounts';
import { type CanvasChangeEntry, type CanvasDoc, readCanvasDoc, validateCanvasDoc } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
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
import type { Board, ChangeEntry, Id } from '../../shared/types';
import { validateBoard } from '../../shared/validate';
import { MAX_PERSONAL_VIEWS, PERSONAL_VIEW_CAP_MESSAGE, type PersonalView } from '../../shared/views';
import { readStoredBoard } from '../legacyGroups';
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
import { MIGRATIONS } from './schema';
import { sortTemplates, stripBuiltIn } from './templates';

/** Database files open in this process. The directory lock is shared within a process, so it cannot see these. */
const openFiles = new Set<string>();

/**
 * All boards live in one SQLite file in WAL mode. Opening takes the lock of the file's directory (`lock.ts`), so no
 * other process writes it meanwhile. A commit is one transaction that keeps the change log, the board row and the
 * snapshot in step, so loading needs no replay.
 */
export class SqliteBackend implements StorageBackend {
  private readonly file: string;
  private db: Database | null = null;
  private releaseLock: (() => void) | null = null;
  readonly accounts: AccountStorage = new SqliteAccounts(() => this.handle());

  constructor(file: string) {
    this.file = resolve(file);
  }

  async open(): Promise<LoadedBoard[]> {
    if (openFiles.has(this.file)) throw new Error(`database ${this.file} is already open in this process`);
    openFiles.add(this.file);
    let release: (() => void) | null = null;
    let db: Database | null = null;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      release = await acquireDataDirLock(dirname(this.file));
      db = new Database(this.file, { create: true });
      db.run('PRAGMA journal_mode = WAL');
      // A returned commit must survive power loss; WAL defaults to NORMAL, which can lose the last commits.
      db.run('PRAGMA synchronous = FULL');
      // Wait a moment for an external writer's lock instead of failing the request at once.
      db.run('PRAGMA busy_timeout = 1000');
      migrate(db);
      const boards = loadBoards(db);
      new SqliteAccounts(() => db as Database).read(); // an unreadable account refuses open, like an invalid board
      this.db = db;
      this.releaseLock = release;
      return boards;
    } catch (e) {
      db?.close();
      release?.();
      openFiles.delete(this.file);
      throw e;
    }
  }

  async createBoard(board: Board): Promise<void> {
    this.handle()
      .query('INSERT INTO boards (id, version, state) VALUES (?, ?, ?)')
      .run(board.id, board.version, JSON.stringify(board));
  }

  async commit(boardId: Id, change: ChangeEntry, board: Board, snapshot?: SnapshotWrite): Promise<void> {
    const db = this.handle();
    db.transaction(() => {
      db.query('INSERT INTO changes (board_id, seq, entry) VALUES (?, ?, ?)').run(
        boardId,
        change.seq,
        JSON.stringify(change),
      );
      const { changes } = db
        .query('UPDATE boards SET version = ?, state = ? WHERE id = ?')
        .run(board.version, JSON.stringify(board), boardId);
      if (changes !== 1) throw new Error(`board "${boardId}" does not exist`);
      if (snapshot) {
        db.query('INSERT INTO snapshots (board_id, check_in_id, state) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(
          boardId,
          snapshot.checkInId,
          JSON.stringify(snapshot.board),
        );
      }
    })();
  }

  async commitMany(writes: readonly DocWrite[]): Promise<void> {
    checkCommitMany(writes);
    const db = this.handle();
    db.transaction(() => {
      for (const w of writes) {
        const board = w.kind === 'board';
        // The version check is the UPDATE's own WHERE, so a stale seq changes no row and rolls everything back.
        const { changes } = db
          .query(`UPDATE ${board ? 'boards' : 'canvases'} SET version = ?, state = ? WHERE id = ? AND version = ?`)
          .run(w.change.seq, JSON.stringify(w.state), w.id, w.change.seq - 1);
        if (changes !== 1) {
          const row = db.query(`SELECT version FROM ${board ? 'boards' : 'canvases'} WHERE id = ?`).get(w.id) as {
            version: number;
          } | null;
          throw staleWrite(w, row ? row.version : null);
        }
        if (board) {
          db.query('INSERT INTO changes (board_id, seq, entry) VALUES (?, ?, ?)').run(
            w.id,
            w.change.seq,
            JSON.stringify(w.change),
          );
          if (w.snapshot) {
            db.query(
              'INSERT INTO snapshots (board_id, check_in_id, state) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
            ).run(w.id, w.snapshot.checkInId, JSON.stringify(w.snapshot.board));
          }
        } else {
          db.query('INSERT INTO canvas_changes (canvas_id, seq, entry) VALUES (?, ?, ?)').run(
            w.id,
            w.change.seq,
            JSON.stringify(w.change),
          );
        }
      }
    })();
  }

  async readSnapshot(boardId: Id, checkInId: Id): Promise<Board | null> {
    if (typeof checkInId !== 'string') return null;
    // Readable without open(), like the file backend: a closed backend looks at the file read-only.
    const db = this.db ?? (existsSync(this.file) ? new Database(this.file, { readonly: true }) : null);
    if (!db) return null;
    try {
      const row = db
        .query('SELECT state FROM snapshots WHERE board_id = ? AND check_in_id = ?')
        .get(boardId, checkInId) as { state: string } | null;
      return row ? readStoredBoard(JSON.parse(row.state)) : null;
    } finally {
      if (db !== this.db) db.close();
    }
  }

  async listSnapshots(boardId: Id): Promise<SnapshotWrite[]> {
    const rows = this.handle()
      .query('SELECT check_in_id, state FROM snapshots WHERE board_id = ? ORDER BY check_in_id')
      .all(boardId) as { check_in_id: Id; state: string }[];
    return rows.map((r) => ({ checkInId: r.check_in_id, board: readStoredBoard(JSON.parse(r.state)) }));
  }

  async importBoard({ board, changes, snapshots }: LoadedBoard & { snapshots: SnapshotWrite[] }): Promise<void> {
    const db = this.handle();
    db.transaction(() => {
      if (db.query('SELECT 1 FROM boards WHERE id = ?').get(board.id)) {
        throw new CommandError('conflict', `board "${board.id}" already exists`);
      }
      db.query('INSERT INTO boards (id, version, state) VALUES (?, ?, ?)').run(
        board.id,
        board.version,
        JSON.stringify(board),
      );
      for (const change of changes) {
        db.query('INSERT INTO changes (board_id, seq, entry) VALUES (?, ?, ?)').run(
          board.id,
          change.seq,
          JSON.stringify(change),
        );
      }
      // Plain inserts: a repeated check-in id fails the whole import instead of silently dropping a snapshot.
      for (const s of snapshots) {
        db.query('INSERT INTO snapshots (board_id, check_in_id, state) VALUES (?, ?, ?)').run(
          board.id,
          s.checkInId,
          JSON.stringify(s.board),
        );
      }
    })();
  }

  async openCanvases(): Promise<LoadedCanvas[]> {
    return loadCanvases(this.handle());
  }

  async createCanvas(doc: CanvasDoc): Promise<void> {
    const db = this.handle();
    db.transaction(() => {
      if (db.query('SELECT 1 FROM canvases WHERE id = ?').get(doc.id)) {
        throw new CommandError('conflict', `canvas "${doc.id}" already exists`);
      }
      db.query('INSERT INTO canvases (id, version, state) VALUES (?, ?, ?)').run(
        doc.id,
        doc.version,
        JSON.stringify(doc),
      );
    })();
  }

  async commitCanvas(canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void> {
    const db = this.handle();
    db.transaction(() => {
      db.query('INSERT INTO canvas_changes (canvas_id, seq, entry) VALUES (?, ?, ?)').run(
        canvasId,
        change.seq,
        JSON.stringify(change),
      );
      const { changes } = db
        .query('UPDATE canvases SET version = ?, state = ? WHERE id = ?')
        .run(doc.version, JSON.stringify(doc), canvasId);
      if (changes !== 1) throw new CommandError('not_found', `canvas "${canvasId}" does not exist`);
    })();
  }

  async importCanvas({ doc, changes }: LoadedCanvas): Promise<void> {
    checkCanvasImport(doc, changes);
    const db = this.handle();
    db.transaction(() => {
      if (db.query('SELECT 1 FROM canvases WHERE id = ?').get(doc.id)) {
        throw new CommandError('conflict', `canvas "${doc.id}" already exists`);
      }
      db.query('INSERT INTO canvases (id, version, state) VALUES (?, ?, ?)').run(
        doc.id,
        doc.version,
        JSON.stringify(doc),
      );
      for (const change of changes) {
        db.query('INSERT INTO canvas_changes (canvas_id, seq, entry) VALUES (?, ?, ?)').run(
          doc.id,
          change.seq,
          JSON.stringify(change),
        );
      }
    })();
  }

  async close(): Promise<void> {
    if (!this.db) return;
    try {
      // Fold the WAL back into the main file, so the .db file alone holds every board after a clean close.
      try {
        this.db.run('PRAGMA wal_checkpoint(TRUNCATE)');
      } finally {
        this.db.close();
      }
    } finally {
      this.db = null;
      this.releaseLock?.();
      this.releaseLock = null;
      openFiles.delete(this.file);
    }
  }

  private handle(): Database {
    if (!this.db) throw new Error('the SQLite backend is not open');
    return this.db;
  }
}

/** Runs the migrations this database has not seen yet, each together with its bookkeeping row. */
function migrate(db: Database) {
  db.run('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set((db.query('SELECT id FROM schema_migrations').all() as { id: number }[]).map((r) => r.id));
  const latest = Math.max(...MIGRATIONS.map((m) => m.id));
  const newest = Math.max(0, ...applied);
  if (newest > latest) {
    throw new Error(
      `database was written by a newer version (schema migration ${newest}, this build knows up to ${latest}); upgrade Smartcards`,
    );
  }
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue;
    db.transaction(() => {
      db.run(migration.sql('', 'sqlite'));
      db.query('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
        migration.id,
        new Date().toISOString(),
      );
    })();
  }
}

function loadBoards(db: Database): LoadedBoard[] {
  const rows = db.query('SELECT id, state FROM boards ORDER BY id').all() as { id: Id; state: string }[];
  return rows.map(({ id, state }) => {
    const fail = (message: string) => new Error(`board "${id}": ${message}`);
    let board: Board;
    try {
      board = readStoredBoard(JSON.parse(state));
    } catch (e) {
      throw fail(`its stored state is unreadable: ${(e as Error).message}`);
    }
    let errors: string[];
    try {
      errors = validateBoard(board);
    } catch (e) {
      errors = [(e as Error).message];
    }
    if (errors.length) throw fail(`invalid state: ${errors.join('; ')}`);
    const entries = db.query('SELECT entry FROM changes WHERE board_id = ? ORDER BY seq').all(id) as {
      entry: string;
    }[];
    return { board, changes: entries.map(({ entry }) => JSON.parse(entry) as ChangeEntry) };
  });
}

function loadCanvases(db: Database): LoadedCanvas[] {
  const rows = db.query('SELECT id, state FROM canvases ORDER BY id').all() as { id: Id; state: string }[];
  return rows.map(({ id, state }) => {
    const fail = (message: string) => new Error(`canvas "${id}": ${message}`);
    let doc: CanvasDoc;
    try {
      doc = readCanvasDoc(JSON.parse(state));
    } catch (e) {
      throw fail(`its stored state is unreadable: ${(e as Error).message}`);
    }
    const errors = validateCanvasDoc(doc);
    if (errors.length) throw fail(`invalid state: ${errors.join('; ')}`);
    const entries = db.query('SELECT entry FROM canvas_changes WHERE canvas_id = ? ORDER BY seq').all(id) as {
      entry: string;
    }[];
    return { doc, changes: entries.map(({ entry }) => JSON.parse(entry) as CanvasChangeEntry) };
  });
}

/** Accounts in the same database. Every record is read through the shared parsers, so a corrupt row throws. */
class SqliteAccounts implements AccountStorage {
  constructor(private readonly db: () => Database) {}

  private rows(sql: string, ...params: string[]): { state: string }[] {
    return this.db()
      .query(sql)
      .all(...params) as { state: string }[];
  }
  private users(rows: { state: string }[]): User[] {
    return rows.map((r) => parseUser(JSON.parse(r.state), 'a stored user'));
  }
  private tokens(rows: { state: string }[]): TokenRecord[] {
    return rows.map((r) => parseToken(JSON.parse(r.state), 'a stored token'));
  }

  async getUser(id: Id) {
    return this.users(this.rows('SELECT state FROM users WHERE id = ?', id))[0] ?? null;
  }
  async findUserBySubject(issuer: string, subject: string) {
    return (
      this.users(this.rows('SELECT state FROM users WHERE issuer = ? AND subject = ?', issuer, subject))[0] ?? null
    );
  }
  async findUserByEmail(email: string) {
    return this.users(this.rows('SELECT state FROM users WHERE email_lower = ?', normalEmail(email)))[0] ?? null;
  }
  async listUsers() {
    return this.users(this.rows('SELECT state FROM users ORDER BY id'));
  }
  async countAdmins() {
    return (await this.listUsers()).filter((u) => isOrgAdmin(u) && !u.disabled).length;
  }
  async putUser(user: User, log: OrgLogDraft[] = []) {
    const db = this.db();
    db.transaction(() => {
      const other = db
        .query('SELECT id FROM users WHERE issuer = ? AND subject = ? AND id <> ?')
        .get(user.issuer, user.subject, user.id);
      if (other) throw new CommandError('conflict', 'a user with this issuer and subject already exists');
      // A stored account that keeps its address always passes; one kept from before uniqueness stays unindexed.
      const stored = this.users(this.rows('SELECT state FROM users WHERE id = ?', user.id))[0] ?? null;
      const holder = this.emailHolder(emailKey(user), user.id);
      assertEmailFree(stored, user, holder);
      db.query(
        'INSERT INTO users (id, issuer, subject, email_lower, state) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT (id) DO UPDATE SET issuer = excluded.issuer, subject = excluded.subject, ' +
          'email_lower = excluded.email_lower, state = excluded.state',
      ).run(user.id, user.issuer, user.subject, holder === null ? emailKey(user) : null, JSON.stringify(user));
      for (const draft of log) this.insertOrgLog(draft);
    })();
  }
  private emailHolder(key: string | null, exceptId: Id): Id | null {
    if (key === null) return null;
    const row = this.db().query('SELECT id FROM users WHERE email_lower = ? AND id <> ?').get(key, exceptId) as {
      id: Id;
    } | null;
    return row?.id ?? null;
  }
  async recordLogin(id: Id, login: LoginFields) {
    const db = this.db();
    return db.transaction(() => {
      const user = this.users(this.rows('SELECT state FROM users WHERE id = ?', id))[0];
      if (!user || user.disabled) return null;
      const next = { ...user, ...login };
      assertEmailFree(user, next, this.emailHolder(emailKey(next), id));
      return this.storeUser(next);
    })();
  }
  async promoteFirstAdmin(id: Id, log: OrgLogDraft[] = []) {
    const db = this.db();
    return db.transaction(() => {
      const promoted = decidePromotion(this.users(this.rows('SELECT state FROM users')), id);
      if (!promoted) return null;
      for (const draft of log) this.insertOrgLog(draft);
      return this.storeUser(promoted);
    })();
  }
  async markMigrated(id: Id, orgAdmin: boolean, stamp: AccessStamp) {
    const db = this.db();
    return db.transaction(() => {
      const user = this.users(this.rows('SELECT state FROM users WHERE id = ?', id))[0];
      if (!user) return null;
      const decision = decideMigration(user, orgAdmin);
      if (!decision) return user;
      this.insertOrgLog(orgDraft(stamp, decision.event));
      return this.storeUser(decision.user);
    })();
  }
  async changeAccess(id: Id, patch: AccessPatch, stamp: AccessStamp): Promise<AccessChange> {
    const db = this.db();
    return db.transaction((): AccessChange => {
      const decision = decideAccess(this.users(this.rows('SELECT state FROM users')), id, patch);
      if (decision.outcome !== 'applied') return decision;
      const { user, event, endsAccess } = decision;
      if (event) {
        this.insertOrgLog(orgDraft(stamp, event));
        if (endsAccess) {
          db.query('DELETE FROM sessions WHERE user_id = ?').run(id);
          db.query(
            "UPDATE tokens SET state = json_set(state, '$.revokedAt', ?) WHERE user_id = ? AND json_extract(state, '$.revokedAt') IS NULL",
          ).run(stamp.at, id);
        }
        this.storeUser(user);
      }
      return { outcome: 'applied', user };
    })();
  }
  async setPassword(id: Id, hash: string, mustChange: boolean, log?: OrgLogDraft) {
    const db = this.db();
    return db.transaction(() => {
      const user = this.users(this.rows('SELECT state FROM users WHERE id = ?', id))[0];
      if (!user) return null;
      if (log) this.insertOrgLog(log);
      return this.storeUser({ ...user, passwordHash: hash, mustChangePassword: mustChange });
    })();
  }
  async setKind(id: Id, kind: AccountKind, stamp: AccessStamp): Promise<AccessChange> {
    const db = this.db();
    return db.transaction((): AccessChange => {
      const decision = decideKind(this.users(this.rows('SELECT state FROM users')), id, kind);
      if (decision.outcome !== 'applied') return decision;
      if (decision.event) {
        this.insertOrgLog(orgDraft(stamp, decision.event));
        this.storeUser(decision.user);
      }
      return { outcome: 'applied', user: decision.user };
    })();
  }
  private storeUser(user: User) {
    const db = this.db();
    // An account kept from before e-mails were unique stays unindexed while an earlier one holds its address.
    const key = emailKey(user);
    const held = key !== null && db.query('SELECT 1 FROM users WHERE email_lower = ? AND id <> ?').get(key, user.id);
    db.query('UPDATE users SET state = ?, email_lower = ? WHERE id = ?').run(
      JSON.stringify(user),
      held ? null : key,
      user.id,
    );
    return user;
  }

  async putSession(session: SessionRecord) {
    this.db()
      .query(
        'INSERT INTO sessions (hash, user_id, expires_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT (hash) DO UPDATE SET user_id = excluded.user_id, expires_at = excluded.expires_at',
      )
      .run(session.hash, session.userId, session.expiresAt);
  }
  async touchSession(hash: string, expiresAt: string) {
    this.db().query('UPDATE sessions SET expires_at = ? WHERE hash = ?').run(expiresAt, hash);
  }
  async getSession(hash: string) {
    return this.sessions('SELECT hash, user_id, expires_at FROM sessions WHERE hash = ?', hash)[0] ?? null;
  }
  async deleteSession(hash: string) {
    this.db().query('DELETE FROM sessions WHERE hash = ?').run(hash);
  }
  async deleteSessionsFor(userId: Id) {
    this.db().query('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
  private sessions(sql: string, ...params: string[]): SessionRecord[] {
    const rows = this.db()
      .query(sql)
      .all(...params) as { hash: string; user_id: string; expires_at: string }[];
    return rows.map((r) =>
      parseSession({ hash: r.hash, userId: r.user_id, expiresAt: r.expires_at }, 'a stored session'),
    );
  }

  async putToken(token: TokenRecord) {
    const db = this.db();
    db.transaction(() => {
      const other = db.query('SELECT id FROM tokens WHERE hash = ? AND id <> ?').get(token.hash, token.id);
      if (other) throw new CommandError('conflict', 'a token with this hash already exists');
      db.query(
        'INSERT INTO tokens (id, user_id, hash, state) VALUES (?, ?, ?, ?) ' +
          'ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, hash = excluded.hash, state = excluded.state',
      ).run(token.id, token.userId, token.hash, JSON.stringify(token));
    })();
  }
  async getToken(id: Id) {
    return this.tokens(this.rows('SELECT state FROM tokens WHERE id = ?', id))[0] ?? null;
  }
  async touchToken(id: Id, lastUsedAt: string) {
    this.db().query("UPDATE tokens SET state = json_set(state, '$.lastUsedAt', ?) WHERE id = ?").run(lastUsedAt, id);
  }
  async getTokenByHash(hash: string) {
    return this.tokens(this.rows('SELECT state FROM tokens WHERE hash = ?', hash))[0] ?? null;
  }
  async listTokens(userId: Id) {
    const tokens = this.tokens(this.rows('SELECT state FROM tokens WHERE user_id = ?', userId));
    return tokens.sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
    );
  }

  async appendOrgLog(draft: OrgLogDraft) {
    return this.db().transaction(() => this.insertOrgLog(draft))();
  }
  /** Gives the draft the next `seq`; callers run it inside the transaction of the change it belongs to. */
  private insertOrgLog(draft: OrgLogDraft): OrgLogEntry {
    const db = this.db();
    const { n } = db.query('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM org_log').get() as { n: number };
    db.query('INSERT INTO org_log (seq, at, entry) VALUES (?, ?, ?)').run(n, draft.at, JSON.stringify(draft));
    return { seq: n, ...draft };
  }
  async listOrgLog(range: { since?: string; until?: string } = {}) {
    return this.orgLogList(range);
  }
  private orgLogList(range: { since?: string; until?: string } = {}): OrgLogEntry[] {
    const rows = this.db()
      .query('SELECT seq, entry FROM org_log WHERE (?1 IS NULL OR at >= ?1) AND (?2 IS NULL OR at < ?2) ORDER BY seq')
      .all(range.since ?? null, range.until ?? null) as { seq: number; entry: string }[];
    return rows.map((r) => parseOrgLogEntry({ seq: r.seq, ...JSON.parse(r.entry) }, 'a stored organisation log entry'));
  }
  async readPolicies() {
    return this.policyRead();
  }
  private policyRead(): Policies {
    const row = this.db().query("SELECT value FROM org_settings WHERE key = 'policies'").get() as {
      value: string;
    } | null;
    return row ? parsePolicies(JSON.parse(row.value), 'a stored policy setting') : { ...DEFAULT_POLICIES };
  }
  async writePolicies(policies: Policies, log: OrgLogDraft) {
    const db = this.db();
    db.transaction(() => {
      this.insertOrgLog(log);
      db.query(
        "INSERT INTO org_settings (key, value) VALUES ('policies', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(JSON.stringify(policies));
    })();
  }

  private viewList(sql: string, ...params: string[]): PersonalView[] {
    return this.rows(sql, ...params).map((r) => parsePersonalView(JSON.parse(r.state), 'a stored personal view'));
  }
  async listViews(ownerId: Id, canvasId: Id) {
    return this.viewList(
      'SELECT state FROM personal_views WHERE owner_id = ? AND canvas_id = ? ORDER BY id',
      ownerId,
      canvasId,
    );
  }
  async putView(view: PersonalView) {
    const db = this.db();
    db.transaction(() => {
      const stored = db
        .query('SELECT canvas_id FROM personal_views WHERE owner_id = ? AND id = ?')
        .get(view.ownerId, view.id) as { canvas_id: string } | null;
      if (stored && stored.canvas_id !== view.canvasId) {
        throw new CommandError('conflict', `view "${view.id}" belongs to another canvas`);
      }
      if (!stored) {
        const { n } = db
          .query('SELECT COUNT(*) AS n FROM personal_views WHERE owner_id = ? AND canvas_id = ?')
          .get(view.ownerId, view.canvasId) as { n: number };
        if (n >= MAX_PERSONAL_VIEWS) throw new CommandError('invalid', PERSONAL_VIEW_CAP_MESSAGE);
      }
      db.query(
        'INSERT INTO personal_views (owner_id, id, canvas_id, state) VALUES (?, ?, ?, ?) ' +
          'ON CONFLICT (owner_id, id) DO UPDATE SET state = excluded.state',
      ).run(view.ownerId, view.id, view.canvasId, JSON.stringify(view));
    })();
  }
  async deleteView(ownerId: Id, viewId: Id) {
    return this.db().query('DELETE FROM personal_views WHERE owner_id = ? AND id = ?').run(ownerId, viewId).changes > 0;
  }

  private trackerList(sql: string, ...params: string[]): TrackerConnection[] {
    return this.rows(sql, ...params).map((r) => parseTrackerConnection(JSON.parse(r.state)));
  }
  async getTrackerConnection(boardId: Id) {
    return this.trackerList('SELECT state FROM tracker_connections WHERE board_id = ?', boardId)[0] ?? null;
  }
  async listTrackerConnections() {
    return this.trackerList('SELECT state FROM tracker_connections ORDER BY board_id');
  }
  async putTrackerConnection(connection: TrackerConnection, log: OrgLogDraft) {
    const db = this.db();
    db.transaction(() => {
      this.insertOrgLog(log);
      db.query(
        'INSERT INTO tracker_connections (board_id, state) VALUES (?, ?) ' +
          'ON CONFLICT (board_id) DO UPDATE SET state = excluded.state',
      ).run(connection.boardId, JSON.stringify(connection));
    })();
  }
  async deleteTrackerConnection(boardId: Id, log: OrgLogDraft) {
    const db = this.db();
    return db.transaction(() => {
      const gone = db.query('DELETE FROM tracker_connections WHERE board_id = ?').run(boardId).changes > 0;
      if (gone) this.insertOrgLog(log);
      return gone;
    })();
  }

  private templateList(sql: string, ...params: string[]): BoardTemplate[] {
    return this.rows(sql, ...params).map((r) => stripBuiltIn(parseBoardTemplate(JSON.parse(r.state))));
  }
  async getTemplate(id: Id) {
    return this.templateList('SELECT state FROM board_templates WHERE id = ?', id)[0] ?? null;
  }
  async listTemplates() {
    return sortTemplates(this.templateList('SELECT state FROM board_templates'));
  }
  async putTemplate(template: BoardTemplate, log: OrgLogDraft) {
    const db = this.db();
    db.transaction(() => {
      this.insertOrgLog(log);
      db.query(
        'INSERT INTO board_templates (id, state) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET state = excluded.state',
      ).run(template.id, JSON.stringify(stripBuiltIn(template)));
    })();
  }
  async deleteTemplate(id: Id, log: OrgLogDraft) {
    const db = this.db();
    return db.transaction(() => {
      const gone = db.query('DELETE FROM board_templates WHERE id = ?').run(id).changes > 0;
      if (gone) this.insertOrgLog(log);
      return gone;
    })();
  }

  async exportAll() {
    return this.read();
  }

  /** Also what `open()` runs to prove every account record is readable. */
  read(): AccountsExport & { trackers: TrackerConnection[]; templates: BoardTemplate[] } {
    const users = this.users(this.rows('SELECT state FROM users ORDER BY id'));
    const tokens = this.tokens(this.rows('SELECT state FROM tokens ORDER BY id'));
    this.sessions('SELECT hash, user_id, expires_at FROM sessions');
    const views = this.viewList('SELECT state FROM personal_views ORDER BY owner_id, id');
    const trackers = this.trackerList('SELECT state FROM tracker_connections ORDER BY board_id');
    const templates = sortTemplates(this.templateList('SELECT state FROM board_templates'));
    return { users, tokens, orgLog: this.orgLogList(), policies: this.policyRead(), views, trackers, templates };
  }

  async importAll(data: AccountsExport) {
    const db = this.db();
    db.transaction(() => {
      if (db.query('SELECT 1 FROM users').get()) throw new CommandError('conflict', 'accounts already exist');
      const owners = emailOwners(data.users);
      for (const u of data.users) {
        const key = emailKey(u);
        db.query('INSERT INTO users (id, issuer, subject, email_lower, state) VALUES (?, ?, ?, ?, ?)').run(
          u.id,
          u.issuer,
          u.subject,
          key !== null && owners.get(key) === u.id ? key : null,
          JSON.stringify(u),
        );
      }
      for (const t of data.tokens) {
        db.query('INSERT INTO tokens (id, user_id, hash, state) VALUES (?, ?, ?, ?)').run(
          t.id,
          t.userId,
          t.hash,
          JSON.stringify(t),
        );
      }
      for (const { seq, ...rest } of data.orgLog) {
        db.query('INSERT INTO org_log (seq, at, entry) VALUES (?, ?, ?)').run(seq, rest.at, JSON.stringify(rest));
      }
      db.query("INSERT INTO org_settings (key, value) VALUES ('policies', ?)").run(JSON.stringify(data.policies));
      for (const v of data.views ?? []) {
        db.query('INSERT INTO personal_views (owner_id, id, canvas_id, state) VALUES (?, ?, ?, ?)').run(
          v.ownerId,
          v.id,
          v.canvasId,
          JSON.stringify(v),
        );
      }
      for (const c of data.trackers ?? []) {
        db.query('INSERT INTO tracker_connections (board_id, state) VALUES (?, ?)').run(c.boardId, JSON.stringify(c));
      }
      for (const t of data.templates ?? []) {
        db.query('INSERT INTO board_templates (id, state) VALUES (?, ?)').run(
          t.id,
          JSON.stringify(stripBuiltIn(parseBoardTemplate(t, 'an imported template'))),
        );
      }
    })();
  }
}
