import {
  type AccessChange,
  type AccessPatch,
  type AccessStamp,
  type AccountKind,
  type AccountsExport,
  emailKey,
  type LoginFields,
  type SessionRecord,
  type TokenRecord,
  type User,
} from '../../shared/accounts';
import type { CanvasChangeEntry, CanvasDoc } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import type { OrgLogDraft, OrgLogEntry, Policies } from '../../shared/org';
import type { BoardTemplate } from '../../shared/templates/model';
import type { TrackerConnection } from '../../shared/trackers';
import type { Board, ChangeEntry, Id } from '../../shared/types';
import type { PersonalView } from '../../shared/views';

/** Another account already has this e-mail address (compared without case); a conflict. */
export class EmailInUseError extends CommandError {
  constructor() {
    super('conflict', 'a user with this e-mail already exists');
    this.name = 'EmailInUseError';
  }
}

/**
 * The one e-mail uniqueness rule, used by every write that can set an address. `heldBy` is whoever else is indexed under
 * the address of `after`. With `before` given (a sign-in refreshing its own record) an address that did not change passes,
 * so an account kept from before addresses were unique can still be updated; `putUser` passes null and is always checked.
 */
export function assertEmailFree(before: User | null, after: User, heldBy: Id | null): void {
  const key = emailKey(after);
  if (key === null || (before !== null && emailKey(before) === key)) return;
  if (heldBy !== null && heldBy !== after.id) throw new EmailInUseError();
}

export interface LoadedBoard {
  board: Board;
  changes: ChangeEntry[];
}
export interface LoadedCanvas {
  doc: CanvasDoc;
  changes: CanvasChangeEntry[];
}
export interface SnapshotWrite {
  checkInId: Id;
  board: Board;
}

/** One document's share of a `commitMany`: its next change and the state after it. */
export type DocWrite =
  | { kind: 'board'; id: Id; change: ChangeEntry; state: Board; snapshot?: SnapshotWrite }
  | { kind: 'canvas'; id: Id; change: CanvasChangeEntry; state: CanvasDoc };

/**
 * Users, sessions, agent tokens, the organisation log and the organisation's policies. Usable once `open()` has resolved, under the same single-writer
 * lock as the boards. Sessions and tokens are known by their hashes only. A stored record that cannot be read refuses
 * `open()`: starting with fewer users would silently drop their roles.
 */
export interface AccountStorage {
  getUser(id: Id): Promise<User | null>;
  findUserBySubject(issuer: string, subject: string): Promise<User | null>;
  /** Ordered by id. */
  listUsers(): Promise<User[]>;
  /**
   * Creates or replaces by id; another user with the same issuer and subject is refused as a conflict, and another
   * user with the same non-null e-mail (compared with `normalEmail`) as `EmailInUseError`. The `log` lines are written
   * with the user as one unit (R9), so a new user never exists without the line that says who made it.
   */
  putUser(user: User, log?: OrgLogDraft[]): Promise<void>;
  /** Matches without regard to case or surrounding spaces. */
  findUserByEmail(email: string): Promise<User | null>;
  /** organisation admins that are not disabled: the ones who can still administer. */
  countAdmins(): Promise<number>;
  /**
   * Updates only these fields, as one unit, so a role or disabled change made since the caller's read survives.
   * Returns the stored user, or null when the user is disabled or missing (nothing is written then).
   */
  recordLogin(id: Id, login: LoginFields): Promise<User | null>;
  /**
   * As one unit: makes this user an organisation admin (`orgAdmin: true`, and the stage-2 `role: 'admin'` until that is
   * gone) if no organisation admin can administer and they aren't disabled, and writes the `log` lines. Null when
   * nothing changed, and then nothing is logged.
   */
  promoteFirstAdmin(id: Id, log?: OrgLogDraft[]): Promise<User | null>;
  /**
   * As one unit: updates only these fields, unless that would leave no admin who can administer, adds the
   * `account.change` line (from the stamp and what changed), and ends the user's sessions and revokes their tokens when
   * disabled flips. So two overlapping changes can't overwrite each other, a sign-in, or together remove the last
   * admin, and no change goes unlogged. A rejection means nothing was applied. The file backend has no transaction: it
   * appends the line first, so after a crash a line may exist without its change, never a change without its line (R9).
   */
  changeAccess(id: Id, patch: AccessPatch, stamp: AccessStamp): Promise<AccessChange>;
  /**
   * As one unit: when the user has no `orgAdmin` field, writes it and adds the `account.change` line `migrated: …`;
   * when the field is set, changes nothing. Returns the stored user, null when missing.
   */
  markMigrated(id: Id, orgAdmin: boolean, stamp: AccessStamp): Promise<User | null>;
  /**
   * As one unit: stores the hash and the must-change flag on the user and writes the `log` line, if any; returns the
   * stored user, null when missing (nothing is logged then).
   */
  setPassword(id: Id, hash: string, mustChange: boolean, log?: OrgLogDraft): Promise<User | null>;
  /**
   * As one unit: sets the account kind and adds the `account.change` line `kind member -> viewer`; no line when nothing
   * changes. An organisation admin can't become a viewer (`superadmin-viewer`).
   */
  setKind(id: Id, kind: AccountKind, stamp: AccessStamp): Promise<AccessChange>;
  /** Creates or replaces by hash. Expiry is the caller's to check. */
  putSession(session: SessionRecord): Promise<void>;
  /** Moves the expiry of a session that exists; never creates one, so a refresh can't revive an ended session. */
  touchSession(hash: string, expiresAt: string): Promise<void>;
  getSession(hash: string): Promise<SessionRecord | null>;
  deleteSession(hash: string): Promise<void>;
  deleteSessionsFor(userId: Id): Promise<void>;
  /** Creates or replaces by id; a hash that belongs to another token is refused as a conflict. */
  putToken(token: TokenRecord): Promise<void>;
  getToken(id: Id): Promise<TokenRecord | null>;
  getTokenByHash(hash: string): Promise<TokenRecord | null>;
  /** Updates only this field, as one unit, so it can't undo a revocation made since the caller's read. Never creates. */
  touchToken(id: Id, lastUsedAt: string): Promise<void>;
  /** Oldest first. */
  listTokens(userId: Id): Promise<TokenRecord[]>;
  /** Adds one line to the organisation log and gives it the next `seq` (1, 2, 3, …). */
  appendOrgLog(draft: OrgLogDraft): Promise<OrgLogEntry>;
  /** Oldest first; `since` and `until` compare with `at` as strings, `since` included and `until` excluded. */
  listOrgLog(range?: { since?: string; until?: string }): Promise<OrgLogEntry[]>;
  /** The organisation's policies; the defaults on a store that never had them set. */
  readPolicies(): Promise<Policies>;
  /** Stores the policies and their `policy.set` line as one unit (R9). */
  writePolicies(policies: Policies, log: OrgLogDraft): Promise<void>;
  /** One owner's views of one canvas, ordered by id. */
  listViews(ownerId: Id, canvasId: Id): Promise<PersonalView[]>;
  /**
   * Creates or replaces by (ownerId, id), as one unit with the count check. Refuses a 51st view of that owner on that
   * canvas (invalid: `you keep at most 50 views per canvas`) and a canvasId that differs from the stored one (conflict).
   * Personal views aren't board data: not logged, no undo.
   */
  putView(view: PersonalView): Promise<void>;
  /** True when a view was removed. */
  deleteView(ownerId: Id, viewId: Id): Promise<boolean>;
  /** A board's tracker connection, secret included: for the server's own use, never for a response. */
  getTrackerConnection(boardId: Id): Promise<TrackerConnection | null>;
  /** Every tracker connection, by board id. */
  listTrackerConnections(): Promise<TrackerConnection[]>;
  /** Creates or replaces by board id, with its `tracker.set` line as one unit (R9). */
  putTrackerConnection(connection: TrackerConnection, log: OrgLogDraft): Promise<void>;
  /** Removes a board's connection with its `tracker.remove` line as one unit; false (and no line) when there was none. */
  deleteTrackerConnection(boardId: Id, log: OrgLogDraft): Promise<boolean>;
  /** An organisation template by id; never carries `builtIn`. */
  getTemplate(id: Id): Promise<BoardTemplate | null>;
  /** Every organisation template, by name (case-insensitive), ties by id. */
  listTemplates(): Promise<BoardTemplate[]>;
  /** Creates or replaces by id, with its `template.set` line as one unit; `builtIn` is dropped. */
  putTemplate(template: BoardTemplate, log: OrgLogDraft): Promise<void>;
  /** Removes a template with its `template.remove` line as one unit; false (and no line) when there was none. */
  deleteTemplate(id: Id, log: OrgLogDraft): Promise<boolean>;
  /**
   * Users and tokens ordered by id, the organisation log in order, the policies, views by owner then id, tracker
   * connections by board id, templates by name (then id); never sessions.
   */
  exportAll(): Promise<AccountsExport & { trackers: TrackerConnection[]; templates: BoardTemplate[] }>;
  /** Writes users, tokens, the organisation log, the policies, views, tracker connections and templates as one unit into storage that has no users; a conflict otherwise. */
  importAll(data: AccountsExport): Promise<void>;
}

/** Where board data lives. The store is the only caller and serialises commits per board. */
export interface StorageBackend {
  readonly accounts: AccountStorage;
  /** Takes the single-writer lock and loads every board. Throws when another process holds the lock. */
  open(): Promise<LoadedBoard[]>;
  createBoard(board: Board): Promise<void>;
  /** The commit point: resolved means committed, rejected means not committed. */
  commit(boardId: Id, change: ChangeEntry, board: Board, snapshot?: SnapshotWrite): Promise<void>;
  /**
   * Several commits as one unit. Resolved means every write committed; rejected means none did (the file backend's
   * journal makes a failure after its commit point a resolution, not a rejection). Each document at most once; each
   * change's seq is its document's next. A single write is the same as `commit` or `commitCanvas`.
   */
  commitMany(writes: readonly DocWrite[]): Promise<void>;
  readSnapshot(boardId: Id, checkInId: Id): Promise<Board | null>;
  /** Every snapshot of a board, ordered by check-in id; what a migration copies besides `open()`'s boards. */
  listSnapshots(boardId: Id): Promise<SnapshotWrite[]>;
  /** Writes a whole board with its log and snapshots as one unit; refuses an id that exists, leaves nothing on failure. */
  importBoard(data: LoadedBoard & { snapshots: SnapshotWrite[] }): Promise<void>;
  /** Every canvas ordered by id. Only after `open()` resolved; one that cannot be read or is invalid refuses, naming it. */
  openCanvases(): Promise<LoadedCanvas[]>;
  /** Refuses an existing id as a conflict. */
  createCanvas(doc: CanvasDoc): Promise<void>;
  /** The commit point: resolved means committed, rejected means not committed. */
  commitCanvas(canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void>;
  /** Writes a whole canvas with its log as one unit; refuses an id that exists (conflict), leaves nothing on failure. */
  importCanvas(data: LoadedCanvas): Promise<void>;
  close(): Promise<void>;
}

/** What every backend's `importCanvas` checks first: a contiguous log from seq 1 that ends at the doc's version. */
export function checkCanvasImport(doc: CanvasDoc, changes: CanvasChangeEntry[]): void {
  changes.forEach((c, i) => {
    if (c.seq !== i + 1) throw new CommandError('invalid', `canvas "${doc.id}": change ${i + 1} has seq ${c.seq}`);
  });
  if (doc.version !== changes.length) {
    throw new CommandError(
      'invalid',
      `canvas "${doc.id}" is at version ${doc.version} but has ${changes.length} changes`,
    );
  }
}

const docName = (w: Pick<DocWrite, 'kind' | 'id'>) => `${w.kind} "${w.id}"`;

/** What every backend's `commitMany` refuses first, before anything is written. */
export function checkCommitMany(writes: readonly DocWrite[]): void {
  if (!writes.length) throw new CommandError('invalid', 'commitMany needs at least one write');
  const seen = new Set<string>();
  for (const w of writes) {
    const name = docName(w);
    if (seen.has(name)) throw new CommandError('invalid', `commitMany writes ${name} twice`);
    seen.add(name);
  }
}

/** The refusal for a write whose document is missing (`stored` null) or not at the version before its seq. */
export function staleWrite(w: DocWrite, stored: number | null): CommandError {
  return stored === null
    ? new CommandError('not_found', `${docName(w)} does not exist`)
    : new CommandError('conflict', `${docName(w)} is at version ${stored}, not ${w.change.seq - 1}`);
}
