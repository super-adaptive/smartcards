/// <reference types="bun" />
import { SQL } from 'bun';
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

type Reserved = Awaited<ReturnType<SQL['reserve']>>;
type Row = Record<string, unknown>;

/** The database could not be reached (or went away): retrying later may succeed, unlike a refused lock or a bad password. */
export class PostgresConnectionError extends Error {}

/** Our own refusals (lock held, newer schema, invalid board): worded for people and free of connection details. */
class Refusal extends Error {}

export function isConnectionError(e: unknown): e is PostgresConnectionError {
  return e instanceof PostgresConnectionError;
}

interface DriverError {
  code?: string;
  errno?: string;
}

/** The server's SQLSTATEs that mean "the connection is gone or not ready": 08 connection exceptions, 57P01-03 shutdown or starting up, 53300 too many connections. */
const CONNECTION_SQLSTATE = /^(08|57P0[1-3]|53300)/;
/** Driver and socket errors that mean the database could not be reached or went away. */
const CONNECTION_CODES = new Set([
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ERR_POSTGRES_IDLE_TIMEOUT',
  'ERR_POSTGRES_LIFETIME_TIMEOUT',
  'ConnectionRefused',
  'ConnectionClosed',
  'FailedToOpenSocket',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
]);

/** An error the server answered with (bad SQL, constraint, missing table): the connection itself is fine. */
function isServerError(e: unknown): boolean {
  const { code, errno } = e as DriverError;
  return code === 'ERR_POSTGRES_SERVER_ERROR' && !CONNECTION_SQLSTATE.test(errno ?? '');
}

/**
 * True only for failures a later attempt can fix: the database was not reachable or the connection went away.
 * Everything else (credentials, certificates, corrupt data, our own bugs) is not retried, so it ends the start
 * instead of looping behind a misleading "not reachable" message.
 */
export function isRetryableError(e: unknown): boolean {
  const { code, errno } = (e ?? {}) as DriverError;
  if (code === 'ERR_POSTGRES_SERVER_ERROR') return CONNECTION_SQLSTATE.test(errno ?? '');
  if (code && CONNECTION_CODES.has(code)) return true;
  // The driver's own wording once a reserved connection has died under it.
  return e instanceof Error && /must be a PostgresSQLConnection/.test(e.message);
}

const DEFAULT_HEARTBEAT_MS = 5000;
/** A write running longer than this on the lock connection is treated as a lost connection (a partition hangs, it does not error). */
const WRITE_STALL_MS = 30_000;
/** How long close() waits for the database: a dead connection never answers. */
const CLOSE_MS = 2000;
const CLOSE_LOST_MS = 500;
/** The default schema before the app was renamed from Super Adaptive; `open` renames it, data and all. */
const OLD_SCHEMA = 'super_adaptive';
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * All boards live in one Postgres schema (`smartcards` by default, never `public`). Opening takes a session
 * advisory lock on a reserved connection, and every query, the heartbeat included, runs on that one connection
 * through a serial queue. So a write cannot succeed once the lock is gone: the lock lives exactly as long as the
 * connection that carries the write. When the connection drops another process may have taken over and memory can no
 * longer be trusted, so `onLockLost` runs (by default: exit non-zero) and every later write is refused. A commit is
 * one transaction. A failed commit means "not committed" when the server said no; when the connection died instead,
 * the outcome is unknown, so the commit rejects and the lock is reported lost rather than carrying on.
 *
 * Driver errors can embed the connection string, so everything logged or thrown here goes through `safe()`.
 */
export class PostgresBackend implements StorageBackend {
  private readonly url: string;
  private readonly schema: string;
  private readonly oldSchema: string | undefined;
  private readonly tls: boolean | { ca: string };
  private readonly heartbeatMs: number;
  private readonly onLockLost: () => void;
  private sql: SQL | null = null;
  private lockConn: Reserved | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lost = false;
  private ready = false;
  private tail: Promise<unknown> = Promise.resolve();
  private busySince = 0;
  private readonly secrets: string[] = [];
  readonly accounts: PostgresAccounts;

  constructor(opts: {
    url: string;
    schema?: string;
    /** A schema to take over by renaming it when `schema` doesn't exist yet; the default schema's is the old default. */
    oldSchema?: string;
    tls?: boolean | { ca: string };
    onLockLost?: () => void;
    heartbeatMs?: number;
  }) {
    this.url = opts.url;
    this.schema = opts.schema ?? 'smartcards';
    this.oldSchema = opts.oldSchema ?? (opts.schema === undefined ? OLD_SCHEMA : undefined);
    this.tls = opts.tls ?? false;
    this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    // Accounts use the same queue, lock connection and error handling as the boards.
    this.accounts = new PostgresAccounts({
      exec: (fn) => this.exec(fn),
      run: (fn) => this.run(fn),
      transaction: (conn, fn) => this.transaction(conn, fn),
      t: (table) => this.t(table),
    });
    this.onLockLost =
      opts.onLockLost ??
      (() => {
        console.error('Storage lock lost: exiting');
        process.exit(1);
      });
  }

  async open(): Promise<LoadedBoard[]> {
    if (this.sql) throw new Refusal('the Postgres backend is already open');
    if (!/^[a-z_][a-z0-9_]*$/.test(this.schema)) {
      throw new Refusal('the Postgres schema name must be lower-case letters, digits and underscores');
    }
    this.collectSecrets();
    let sql: SQL | null = null;
    let lockConn: Reserved | null = null;
    try {
      sql = new SQL({
        url: this.url,
        max: 1, // the one connection is the lock connection
        connectionTimeout: 10,
        tls: this.tls,
        connection: { application_name: `smartcards:${this.schema}` },
      });
      lockConn = await sql.reserve();
      await this.setKeepalives(lockConn);
      await this.lockSchema(lockConn, this.schema);
      await this.renameOldSchema(lockConn);
      this.sql = sql;
      this.lockConn = lockConn;
      this.lost = false;
      this.ready = false;
      this.tail = Promise.resolve();
      await this.migrate();
      const boards = await this.loadBoards();
      await this.accounts.verify(); // an unreadable account refuses open, like an invalid board
      this.ready = true;
      this.heartbeat = setInterval(() => void this.beat(), this.heartbeatMs);
      return boards;
    } catch (e) {
      this.sql = null;
      this.lockConn = null;
      if (sql) await this.shutdown(sql, lockConn, false);
      throw this.safe(e, 'could not open Postgres storage');
    }
  }

  private async lockSchema(conn: Reserved, schema: string): Promise<void> {
    const [lock] = await conn.unsafe('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS held', [schema]);
    if (!lock?.held) {
      throw new Refusal(
        `storage schema "${schema}" is in use by another process; stop that server first. ` +
          'If it was just killed or lost its network, its database session may still be timing out: try again shortly',
      );
    }
  }

  /** Takes over a store written under the old schema name. Its lock is taken too: an older server may still hold it. */
  private async renameOldSchema(conn: Reserved): Promise<void> {
    const old = this.oldSchema;
    if (old === undefined) return;
    // Only a schema with our migrations table is ours to rename.
    const [found] = await conn.unsafe(
      `SELECT to_regnamespace($1) IS NULL AND EXISTS (SELECT 1 FROM pg_tables
         WHERE schemaname = $2 AND tablename = 'schema_migrations') AS rename`,
      [this.schema, old],
    );
    if (!found?.rename) return;
    await this.lockSchema(conn, old);
    await conn.unsafe(`ALTER SCHEMA "${old}" RENAME TO "${this.schema}"`);
    console.log(`Storage: renamed the Postgres schema "${old}" to "${this.schema}"`);
  }

  async createBoard(board: Board): Promise<void> {
    await this.exec((conn) =>
      conn.unsafe(`INSERT INTO ${this.t('boards')} (id, version, state) VALUES ($1, $2, $3)`, [
        board.id,
        board.version,
        JSON.stringify(board),
      ]),
    );
  }

  async commit(boardId: Id, change: ChangeEntry, board: Board, snapshot?: SnapshotWrite): Promise<void> {
    await this.exec((conn) =>
      this.transaction(conn, async (tx) => {
        await tx.unsafe(`INSERT INTO ${this.t('changes')} (board_id, seq, entry) VALUES ($1, $2, $3)`, [
          boardId,
          change.seq,
          JSON.stringify(change),
        ]);
        const updated = await tx.unsafe(`UPDATE ${this.t('boards')} SET version = $1, state = $2 WHERE id = $3`, [
          board.version,
          JSON.stringify(board),
          boardId,
        ]);
        if (updated.count !== 1) throw new CommandError('not_found', `board "${boardId}" does not exist`);
        if (snapshot) {
          await tx.unsafe(
            `INSERT INTO ${this.t('snapshots')} (board_id, check_in_id, state) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [boardId, snapshot.checkInId, JSON.stringify(snapshot.board)],
          );
        }
      }),
    );
  }

  async commitMany(writes: readonly DocWrite[]): Promise<void> {
    checkCommitMany(writes);
    await this.exec((conn) =>
      this.transaction(conn, async (tx) => {
        for (const w of writes) {
          const table = this.t(w.kind === 'board' ? 'boards' : 'canvases');
          // The version check is the UPDATE's own WHERE, so a stale seq changes no row and rolls everything back.
          const updated = await tx.unsafe(
            `UPDATE ${table} SET version = $1, state = $2 WHERE id = $3 AND version = $4`,
            [w.change.seq, JSON.stringify(w.state), w.id, w.change.seq - 1],
          );
          if (updated.count !== 1) {
            const rows: Row[] = await tx.unsafe(`SELECT version FROM ${table} WHERE id = $1`, [w.id]);
            throw staleWrite(w, rows[0] ? Number(rows[0].version) : null);
          }
          if (w.kind === 'board') {
            await tx.unsafe(`INSERT INTO ${this.t('changes')} (board_id, seq, entry) VALUES ($1, $2, $3)`, [
              w.id,
              w.change.seq,
              JSON.stringify(w.change),
            ]);
            if (w.snapshot) {
              await tx.unsafe(
                `INSERT INTO ${this.t('snapshots')} (board_id, check_in_id, state) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
                [w.id, w.snapshot.checkInId, JSON.stringify(w.snapshot.board)],
              );
            }
          } else {
            await tx.unsafe(`INSERT INTO ${this.t('canvas_changes')} (canvas_id, seq, entry) VALUES ($1, $2, $3)`, [
              w.id,
              w.change.seq,
              JSON.stringify(w.change),
            ]);
          }
        }
      }),
    );
  }

  async readSnapshot(boardId: Id, checkInId: Id): Promise<Board | null> {
    // Unlike a file, a database cannot be peeked at without a connection: a backend that is not open finds nothing.
    if (typeof checkInId !== 'string' || !this.sql) return null;
    const rows: Row[] = await this.exec((conn) =>
      conn.unsafe(`SELECT state FROM ${this.t('snapshots')} WHERE board_id = $1 AND check_in_id = $2`, [
        boardId,
        checkInId,
      ]),
    );
    return rows[0] ? parseSnapshot(boardId, checkInId, rows[0].state as string) : null;
  }

  async listSnapshots(boardId: Id): Promise<SnapshotWrite[]> {
    const rows: Row[] = await this.exec((conn) =>
      conn.unsafe(
        `SELECT check_in_id, state FROM ${this.t('snapshots')} WHERE board_id = $1 ORDER BY check_in_id COLLATE "C"`,
        [boardId],
      ),
    );
    return rows.map((r) => ({
      checkInId: r.check_in_id as Id,
      board: parseSnapshot(boardId, r.check_in_id as Id, r.state as string),
    }));
  }

  async importBoard({ board, changes, snapshots }: LoadedBoard & { snapshots: SnapshotWrite[] }): Promise<void> {
    await this.exec((conn) =>
      this.transaction(conn, async (tx) => {
        const existing = await tx.unsafe(`SELECT 1 FROM ${this.t('boards')} WHERE id = $1`, [board.id]);
        if (existing.length) throw new CommandError('conflict', `board "${board.id}" already exists`);
        await tx.unsafe(`INSERT INTO ${this.t('boards')} (id, version, state) VALUES ($1, $2, $3)`, [
          board.id,
          board.version,
          JSON.stringify(board),
        ]);
        for (const change of changes) {
          await tx.unsafe(`INSERT INTO ${this.t('changes')} (board_id, seq, entry) VALUES ($1, $2, $3)`, [
            board.id,
            change.seq,
            JSON.stringify(change),
          ]);
        }
        // Plain inserts: a repeated check-in id fails the whole import instead of silently dropping a snapshot.
        for (const s of snapshots) {
          await tx.unsafe(`INSERT INTO ${this.t('snapshots')} (board_id, check_in_id, state) VALUES ($1, $2, $3)`, [
            board.id,
            s.checkInId,
            JSON.stringify(s.board),
          ]);
        }
      }),
    );
  }

  async openCanvases(): Promise<LoadedCanvas[]> {
    const rows = (await this.exec((conn) =>
      conn.unsafe(`SELECT id, state FROM ${this.t('canvases')} ORDER BY id COLLATE "C"`),
    )) as { id: Id; state: string }[];
    const canvases: LoadedCanvas[] = [];
    for (const { id, state } of rows) {
      const fail = (message: string) => new Refusal(`canvas "${id}": ${message}`);
      let doc: CanvasDoc;
      try {
        doc = readCanvasDoc(JSON.parse(state));
      } catch (e) {
        throw fail(`its stored state is unreadable: ${(e as Error).message}`);
      }
      const errors = validateCanvasDoc(doc);
      if (errors.length) throw fail(`invalid state: ${errors.join('; ')}`);
      const entries = (await this.exec((conn) =>
        conn.unsafe(`SELECT seq, entry FROM ${this.t('canvas_changes')} WHERE canvas_id = $1 ORDER BY seq`, [id]),
      )) as { seq: number; entry: string }[];
      canvases.push({
        doc,
        changes: entries.map(({ seq, entry }) => {
          try {
            return JSON.parse(entry) as CanvasChangeEntry;
          } catch (e) {
            throw fail(`change ${seq} is unreadable: ${(e as Error).message}`);
          }
        }),
      });
    }
    return canvases;
  }

  async createCanvas(doc: CanvasDoc): Promise<void> {
    await this.exec((conn) =>
      this.transaction(conn, async (tx) => {
        const existing = await tx.unsafe(`SELECT 1 FROM ${this.t('canvases')} WHERE id = $1`, [doc.id]);
        if (existing.length) throw new CommandError('conflict', `canvas "${doc.id}" already exists`);
        await tx.unsafe(`INSERT INTO ${this.t('canvases')} (id, version, state) VALUES ($1, $2, $3)`, [
          doc.id,
          doc.version,
          JSON.stringify(doc),
        ]);
      }),
    );
  }

  async commitCanvas(canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void> {
    await this.exec((conn) =>
      this.transaction(conn, async (tx) => {
        await tx.unsafe(`INSERT INTO ${this.t('canvas_changes')} (canvas_id, seq, entry) VALUES ($1, $2, $3)`, [
          canvasId,
          change.seq,
          JSON.stringify(change),
        ]);
        const updated = await tx.unsafe(`UPDATE ${this.t('canvases')} SET version = $1, state = $2 WHERE id = $3`, [
          doc.version,
          JSON.stringify(doc),
          canvasId,
        ]);
        if (updated.count !== 1) throw new CommandError('not_found', `canvas "${canvasId}" does not exist`);
      }),
    );
  }

  async importCanvas({ doc, changes }: LoadedCanvas): Promise<void> {
    checkCanvasImport(doc, changes);
    await this.exec((conn) =>
      this.transaction(conn, async (tx) => {
        const existing = await tx.unsafe(`SELECT 1 FROM ${this.t('canvases')} WHERE id = $1`, [doc.id]);
        if (existing.length) throw new CommandError('conflict', `canvas "${doc.id}" already exists`);
        await tx.unsafe(`INSERT INTO ${this.t('canvases')} (id, version, state) VALUES ($1, $2, $3)`, [
          doc.id,
          doc.version,
          JSON.stringify(doc),
        ]);
        for (const change of changes) {
          await tx.unsafe(`INSERT INTO ${this.t('canvas_changes')} (canvas_id, seq, entry) VALUES ($1, $2, $3)`, [
            doc.id,
            change.seq,
            JSON.stringify(change),
          ]);
        }
      }),
    );
  }

  async close(): Promise<void> {
    const { sql, lockConn } = this;
    if (!sql) return;
    this.stopHeartbeat();
    this.sql = null;
    this.lockConn = null;
    await this.shutdown(sql, lockConn, !this.lost);
  }

  /**
   * Gives the lock connection back and closes the driver, within a time limit. Closing the pool waits for a reserved
   * connection that died and never returns, and a hang here would keep a failed start from retrying or exiting.
   */
  private async shutdown(sql: SQL, conn: Reserved | null, unlock: boolean) {
    const body = async () => {
      if (conn) {
        if (unlock) {
          await this.tail; // let a running write finish first
          // Unlocking explicitly frees the schema at once; closing the connection would do the same.
          await conn.unsafe('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [this.schema]).catch(() => {});
        }
        await Promise.resolve(conn.release()).catch(() => {});
      }
      await sql.close({ timeout: 0 }).catch(() => {});
    };
    await Promise.race([body().catch(() => {}), delay(unlock ? CLOSE_MS : CLOSE_LOST_MS)]);
  }

  /** `"<schema>".<table>`; the schema name is checked against a strict pattern in `open()`. */
  private t(table: string): string {
    return `"${this.schema}".${table}`;
  }

  /**
   * One transaction on the lock connection. Written out because the driver's `begin` on a reserved connection leaks an
   * unhandled rejection whenever the callback fails. Safe because the serial queue means nothing else uses the connection.
   */
  private async transaction<R>(conn: Reserved, fn: (tx: Reserved) => Promise<R>): Promise<R> {
    await conn.unsafe('BEGIN');
    try {
      const result = await fn(conn);
      await conn.unsafe('COMMIT');
      return result;
    } catch (e) {
      await conn.unsafe('ROLLBACK').catch(() => {});
      throw e;
    }
  }

  /** Runs `fn` on the lock connection after everything queued before it. */
  private run<R>(fn: (conn: Reserved) => Promise<R>): Promise<R> {
    const conn = this.lockConn;
    if (!conn) return Promise.reject(new Refusal('the Postgres backend is not open'));
    if (this.lost) return Promise.reject(new Refusal('the Postgres storage lock was lost; this process must restart'));
    const next = this.tail.then(async () => {
      this.busySince = Date.now();
      try {
        return await fn(conn);
      } finally {
        this.busySince = 0;
      }
    });
    this.tail = next.catch(() => {});
    return next;
  }

  /**
   * Runs a statement or transaction. A server-side failure leaves memory and storage in step (the transaction rolled
   * back). A dead connection does not: the commit may or may not have landed, so the lock is reported lost.
   */
  private async exec<R>(fn: (conn: Reserved) => Promise<R>): Promise<R> {
    try {
      return await this.run(fn);
    } catch (e) {
      if (e instanceof CommandError || e instanceof Refusal) throw e;
      const error = this.safe(e, 'Postgres query failed');
      if (!isServerError(e)) this.lose(error);
      throw error;
    }
  }

  private async beat(): Promise<void> {
    if (!this.lockConn || this.lost) return;
    if (this.busySince) {
      // A running write is itself the probe; only one that never comes back is a sign of a lost connection.
      if (Date.now() - this.busySince > WRITE_STALL_MS) {
        this.lose(new PostgresConnectionError('Postgres lock connection lost: a query stopped answering'));
      }
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A connection that hangs (a network partition) is as lost as one that errors.
      await Promise.race([
        this.run((conn) => conn.unsafe('SELECT 1')),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('the heartbeat timed out')), Math.max(this.heartbeatMs * 2, 1000));
        }),
      ]);
    } catch (e) {
      this.lose(e instanceof Refusal ? e : this.safe(e, 'Postgres lock connection lost'));
    } finally {
      clearTimeout(timer);
    }
  }

  /** The single-writer lock (or the certainty about a write) is gone: log why, stop, and tell the owner once. */
  private lose(error: Error) {
    if (this.lost || !this.ready) return;
    this.lost = true;
    this.stopHeartbeat();
    console.error(error.message);
    this.onLockLost();
  }

  private stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /**
   * Makes the server notice a vanished client (a partition, a killed host) within about 25 s, so its session, and
   * the lock with it, ends soon instead of after the operating system's default of hours. Settings the server does not
   * know are skipped.
   */
  private async setKeepalives(conn: Reserved) {
    const settings: [string, string][] = [
      ['tcp_keepalives_idle', '10'],
      ['tcp_keepalives_interval', '5'],
      ['tcp_keepalives_count', '3'],
      ['tcp_user_timeout', '25000'],
    ];
    for (const [name, value] of settings) {
      try {
        await conn.unsafe('SELECT set_config($1, $2, false)', [name, value]);
      } catch (e) {
        if (!isServerError(e)) throw e;
      }
    }
  }

  /** Runs the migrations this schema has not seen yet, each together with its bookkeeping row. */
  private async migrate() {
    // Check first: CREATE SCHEMA IF NOT EXISTS needs database-level CREATE even when the schema exists.
    const [found] = await this.run((c) =>
      c.unsafe('SELECT 1 AS found FROM pg_namespace WHERE nspname = $1', [this.schema]),
    );
    if (!found) await this.run((c) => c.unsafe(`CREATE SCHEMA "${this.schema}"`));
    await this.run((c) =>
      c.unsafe(
        `CREATE TABLE IF NOT EXISTS ${this.t('schema_migrations')} (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`,
      ),
    );
    const applied = new Set<number>(
      (await this.run((c) => c.unsafe(`SELECT id FROM ${this.t('schema_migrations')}`))).map(
        (r: Row) => r.id as number,
      ),
    );
    const latest = Math.max(...MIGRATIONS.map((m) => m.id));
    const newest = Math.max(0, ...applied);
    if (newest > latest) {
      throw new Refusal(
        `database was written by a newer version (schema migration ${newest}, this build knows up to ${latest}); upgrade Smartcards`,
      );
    }
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;
      await this.run((c) =>
        this.transaction(c, async (tx) => {
          await tx.unsafe(migration.sql(`"${this.schema}".`, 'postgres'));
          await tx.unsafe(`INSERT INTO ${this.t('schema_migrations')} (id, applied_at) VALUES ($1, $2)`, [
            migration.id,
            new Date().toISOString(),
          ]);
        }),
      );
    }
  }

  private async loadBoards(): Promise<LoadedBoard[]> {
    const rows = await this.run((c) => c.unsafe(`SELECT id, state FROM ${this.t('boards')} ORDER BY id COLLATE "C"`));
    const boards: LoadedBoard[] = [];
    for (const { id, state } of rows as { id: Id; state: string }[]) {
      const fail = (message: string) => new Refusal(`board "${id}": ${message}`);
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
      const entries = (await this.run((c) =>
        c.unsafe(`SELECT seq, entry FROM ${this.t('changes')} WHERE board_id = $1 ORDER BY seq`, [id]),
      )) as { seq: number; entry: string }[];
      boards.push({
        board,
        changes: entries.map(({ seq, entry }) => {
          try {
            return JSON.parse(entry) as ChangeEntry;
          } catch (e) {
            throw fail(`change ${seq} is unreadable: ${(e as Error).message}`);
          }
        }),
      });
    }
    return boards;
  }

  /** What must never appear in a message: the URL, its password (raw, decoded, encoded), and `user:password`. */
  private collectSecrets() {
    this.secrets.length = 0;
    this.secrets.push(this.url);
    try {
      const parsed = new URL(this.url);
      for (const pw of [parsed.password, decodeURIComponent(parsed.password)]) {
        if (pw) this.secrets.push(pw, encodeURIComponent(pw));
      }
    } catch {
      throw new Refusal('the Postgres storage URL is not valid (expected postgres://user:password@host:port/database)');
    }
  }

  /**
   * A copy of a driver error that is safe to log or show: secrets replaced, no original stack or cause. Failures to
   * reach the database become `PostgresConnectionError`, so callers can tell "try again later" from a real refusal.
   */
  private safe(e: unknown, context: string): Error {
    if (e instanceof CommandError || e instanceof Refusal) return e;
    let text = e instanceof Error ? e.message : String(e);
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length)) {
      text = text.split(secret).join('[redacted]');
    }
    text = text.replace(/connection must be a PostgresSQLConnection/, 'the connection to the database was closed');
    return new (isRetryableError(e) ? PostgresConnectionError : Error)(`${context}: ${text}`);
  }
}

function parseSnapshot(boardId: Id, checkInId: Id, state: string): Board {
  try {
    return readStoredBoard(JSON.parse(state));
  } catch (e) {
    throw new Refusal(`board "${boardId}": snapshot "${checkInId}" is unreadable: ${(e as Error).message}`);
  }
}

interface AccountsHost {
  exec: <R>(fn: (conn: Reserved) => Promise<R>) => Promise<R>;
  /** Like `exec`, without turning failures into lost-lock reports: for the checks `open()` makes. */
  run: <R>(fn: (conn: Reserved) => Promise<R>) => Promise<R>;
  transaction: <R>(conn: Reserved, fn: (tx: Reserved) => Promise<R>) => Promise<R>;
  t: (table: string) => string;
}

/** Accounts in the same schema. Every record is read through the shared parsers, so a corrupt row refuses instead of vanishing. */
class PostgresAccounts implements AccountStorage {
  constructor(private readonly host: AccountsHost) {}

  private parse<T>(text: string, parser: (value: unknown, what: string) => T, what: string): T {
    try {
      return parser(JSON.parse(text), what);
    } catch (e) {
      throw new Refusal(`accounts: ${what} is unreadable: ${(e as Error).message}`);
    }
  }
  private users(rows: Row[]): User[] {
    return rows.map((r) => this.parse(r.state as string, parseUser, 'a stored user'));
  }
  private tokens(rows: Row[]): TokenRecord[] {
    return rows.map((r) => this.parse(r.state as string, parseToken, 'a stored token'));
  }
  private sessions(rows: Row[]): SessionRecord[] {
    return rows.map((r) =>
      this.parse(
        JSON.stringify({ hash: r.hash, userId: r.user_id, expiresAt: r.expires_at }),
        parseSession,
        'a stored session',
      ),
    );
  }
  private orgLog(rows: Row[]): OrgLogEntry[] {
    return rows.map((r) =>
      this.parse(
        JSON.stringify({ seq: Number(r.seq), ...JSON.parse(r.entry as string) }),
        parseOrgLogEntry,
        'a stored organisation log entry',
      ),
    );
  }
  private views(rows: Row[]): PersonalView[] {
    return rows.map((r) => this.parse(r.state as string, parsePersonalView, 'a stored personal view'));
  }
  private query(sql: string, params: unknown[] = []): Promise<Row[]> {
    return this.host.exec((conn) => conn.unsafe(sql, params));
  }

  async getUser(id: Id) {
    return this.users(await this.query(`SELECT state FROM ${this.host.t('users')} WHERE id = $1`, [id]))[0] ?? null;
  }
  async findUserBySubject(issuer: string, subject: string) {
    const rows = await this.query(`SELECT state FROM ${this.host.t('users')} WHERE issuer = $1 AND subject = $2`, [
      issuer,
      subject,
    ]);
    return this.users(rows)[0] ?? null;
  }
  async findUserByEmail(email: string) {
    const rows = await this.query(`SELECT state FROM ${this.host.t('users')} WHERE email_lower = $1`, [
      normalEmail(email),
    ]);
    return this.users(rows)[0] ?? null;
  }
  async listUsers() {
    return this.users(await this.query(`SELECT state FROM ${this.host.t('users')} ORDER BY id COLLATE "C"`));
  }
  async countAdmins() {
    return (await this.listUsers()).filter((u) => isOrgAdmin(u) && !u.disabled).length;
  }
  async putUser(user: User, log: OrgLogDraft[] = []) {
    const { t } = this.host;
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const other = await tx.unsafe(`SELECT id FROM ${t('users')} WHERE issuer = $1 AND subject = $2 AND id <> $3`, [
          user.issuer,
          user.subject,
          user.id,
        ]);
        if (other.length) throw new CommandError('conflict', 'a user with this issuer and subject already exists');
        const key = emailKey(user);
        // A stored account that keeps its address always passes; one kept from before uniqueness stays unindexed.
        const stored =
          this.users(await tx.unsafe(`SELECT state FROM ${t('users')} WHERE id = $1`, [user.id]))[0] ?? null;
        const holder = await this.emailHolder(tx, key, user.id);
        assertEmailFree(stored, user, holder);
        await tx.unsafe(
          `INSERT INTO ${t('users')} (id, issuer, subject, email_lower, state) VALUES ($1, $2, $3, $4, $5) ` +
            'ON CONFLICT (id) DO UPDATE SET issuer = excluded.issuer, subject = excluded.subject, ' +
            'email_lower = excluded.email_lower, state = excluded.state',
          [user.id, user.issuer, user.subject, holder === null ? key : null, JSON.stringify(user)],
        );
        for (const draft of log) await this.insertOrgLog(tx, draft);
      }),
    );
  }
  private async emailHolder(tx: Reserved, key: string | null, exceptId: Id): Promise<Id | null> {
    if (key === null) return null;
    const rows = await tx.unsafe(`SELECT id FROM ${this.host.t('users')} WHERE email_lower = $1 AND id <> $2`, [
      key,
      exceptId,
    ]);
    return rows.length ? (rows[0].id as Id) : null;
  }
  async recordLogin(id: Id, login: LoginFields) {
    const { t } = this.host;
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const rows = await tx.unsafe(`SELECT state FROM ${t('users')} WHERE id = $1 FOR UPDATE`, [id]);
        const user = this.users(rows)[0];
        if (!user || user.disabled) return null;
        const next = { ...user, ...login };
        assertEmailFree(user, next, await this.emailHolder(tx, emailKey(next), id));
        return this.storeUser(tx, next);
      }),
    );
  }
  async promoteFirstAdmin(id: Id, log: OrgLogDraft[] = []) {
    const { t } = this.host;
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const promoted = decidePromotion(this.users(await tx.unsafe(`SELECT state FROM ${t('users')} FOR UPDATE`)), id);
        if (!promoted) return null;
        for (const draft of log) await this.insertOrgLog(tx, draft);
        return this.storeUser(tx, promoted);
      }),
    );
  }
  async markMigrated(id: Id, orgAdmin: boolean, stamp: AccessStamp) {
    const { t } = this.host;
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const user = this.users(await tx.unsafe(`SELECT state FROM ${t('users')} WHERE id = $1 FOR UPDATE`, [id]))[0];
        if (!user) return null;
        const decision = decideMigration(user, orgAdmin);
        if (!decision) return user;
        await this.insertOrgLog(tx, orgDraft(stamp, decision.event));
        return this.storeUser(tx, decision.user);
      }),
    );
  }
  async changeAccess(id: Id, patch: AccessPatch, stamp: AccessStamp) {
    const { t } = this.host;
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx): Promise<AccessChange> => {
        const all = this.users(await tx.unsafe(`SELECT state FROM ${t('users')} FOR UPDATE`));
        const decision = decideAccess(all, id, patch);
        if (decision.outcome !== 'applied') return decision;
        const { user, event, endsAccess } = decision;
        if (event) {
          await this.insertOrgLog(tx, orgDraft(stamp, event));
          if (endsAccess) {
            await tx.unsafe(`DELETE FROM ${t('sessions')} WHERE user_id = $1`, [id]);
            await tx.unsafe(
              `UPDATE ${t('tokens')} SET state = (state::jsonb || jsonb_build_object('revokedAt', $1::text))::text ` +
                `WHERE user_id = $2 AND state::jsonb->>'revokedAt' IS NULL`,
              [stamp.at, id],
            );
          }
          await this.storeUser(tx, user);
        }
        return { outcome: 'applied', user };
      }),
    );
  }
  async setPassword(id: Id, hash: string, mustChange: boolean, log?: OrgLogDraft) {
    const { t } = this.host;
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const user = this.users(await tx.unsafe(`SELECT state FROM ${t('users')} WHERE id = $1 FOR UPDATE`, [id]))[0];
        if (!user) return null;
        if (log) await this.insertOrgLog(tx, log);
        return this.storeUser(tx, { ...user, passwordHash: hash, mustChangePassword: mustChange });
      }),
    );
  }
  async setKind(id: Id, kind: AccountKind, stamp: AccessStamp) {
    const { t } = this.host;
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx): Promise<AccessChange> => {
        const all = this.users(await tx.unsafe(`SELECT state FROM ${t('users')} FOR UPDATE`));
        const decision = decideKind(all, id, kind);
        if (decision.outcome !== 'applied') return decision;
        if (decision.event) {
          await this.insertOrgLog(tx, orgDraft(stamp, decision.event));
          await this.storeUser(tx, decision.user);
        }
        return { outcome: 'applied', user: decision.user };
      }),
    );
  }
  private async storeUser(tx: Reserved, user: User) {
    // An account kept from before e-mails were unique stays unindexed while an earlier one holds its address.
    const key = emailKey(user);
    const held =
      key !== null &&
      (await tx.unsafe(`SELECT 1 FROM ${this.host.t('users')} WHERE email_lower = $1 AND id <> $2`, [key, user.id]))
        .length > 0;
    await tx.unsafe(`UPDATE ${this.host.t('users')} SET state = $1, email_lower = $2 WHERE id = $3`, [
      JSON.stringify(user),
      held ? null : key,
      user.id,
    ]);
    return user;
  }

  async putSession(session: SessionRecord) {
    await this.query(
      `INSERT INTO ${this.host.t('sessions')} (hash, user_id, expires_at) VALUES ($1, $2, $3) ` +
        'ON CONFLICT (hash) DO UPDATE SET user_id = excluded.user_id, expires_at = excluded.expires_at',
      [session.hash, session.userId, session.expiresAt],
    );
  }
  async touchSession(hash: string, expiresAt: string) {
    await this.query(`UPDATE ${this.host.t('sessions')} SET expires_at = $1 WHERE hash = $2`, [expiresAt, hash]);
  }
  async getSession(hash: string) {
    const rows = await this.query(`SELECT hash, user_id, expires_at FROM ${this.host.t('sessions')} WHERE hash = $1`, [
      hash,
    ]);
    return this.sessions(rows)[0] ?? null;
  }
  async deleteSession(hash: string) {
    await this.query(`DELETE FROM ${this.host.t('sessions')} WHERE hash = $1`, [hash]);
  }
  async deleteSessionsFor(userId: Id) {
    await this.query(`DELETE FROM ${this.host.t('sessions')} WHERE user_id = $1`, [userId]);
  }

  async putToken(token: TokenRecord) {
    const { t } = this.host;
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const other = await tx.unsafe(`SELECT id FROM ${t('tokens')} WHERE hash = $1 AND id <> $2`, [
          token.hash,
          token.id,
        ]);
        if (other.length) throw new CommandError('conflict', 'a token with this hash already exists');
        await tx.unsafe(
          `INSERT INTO ${t('tokens')} (id, user_id, hash, state) VALUES ($1, $2, $3, $4) ` +
            'ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, hash = excluded.hash, state = excluded.state',
          [token.id, token.userId, token.hash, JSON.stringify(token)],
        );
      }),
    );
  }
  async getToken(id: Id) {
    return this.tokens(await this.query(`SELECT state FROM ${this.host.t('tokens')} WHERE id = $1`, [id]))[0] ?? null;
  }
  async touchToken(id: Id, lastUsedAt: string) {
    await this.query(
      `UPDATE ${this.host.t('tokens')} SET state = (state::jsonb || jsonb_build_object('lastUsedAt', $1::text))::text WHERE id = $2`,
      [lastUsedAt, id],
    );
  }
  async getTokenByHash(hash: string) {
    return (
      this.tokens(await this.query(`SELECT state FROM ${this.host.t('tokens')} WHERE hash = $1`, [hash]))[0] ?? null
    );
  }
  async listTokens(userId: Id) {
    const tokens = this.tokens(
      await this.query(`SELECT state FROM ${this.host.t('tokens')} WHERE user_id = $1`, [userId]),
    );
    return tokens.sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
    );
  }

  async appendOrgLog(draft: OrgLogDraft) {
    return this.host.exec((conn) => this.host.transaction(conn, (tx) => this.insertOrgLog(tx, draft)));
  }
  /** Gives the draft the next `seq`, serialised with other writers of the log; runs in the change's own transaction. */
  private async insertOrgLog(tx: Reserved, draft: OrgLogDraft): Promise<OrgLogEntry> {
    const table = this.host.t('org_log');
    await tx.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', ['org_log']);
    const [row] = await tx.unsafe(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ${table}`);
    const seq = Number(row?.n);
    await tx.unsafe(`INSERT INTO ${table} (seq, at, entry) VALUES ($1, $2, $3)`, [
      seq,
      draft.at,
      JSON.stringify(draft),
    ]);
    return { seq, ...draft };
  }
  async listOrgLog(range: { since?: string; until?: string } = {}) {
    return this.orgLog(
      await this.query(
        `SELECT seq, entry FROM ${this.host.t('org_log')} WHERE ($1::text IS NULL OR at >= $1) AND ($2::text IS NULL OR at < $2) ORDER BY seq`,
        [range.since ?? null, range.until ?? null],
      ),
    );
  }
  async readPolicies() {
    return this.host.exec((conn) => this.readPolicyRow(conn));
  }
  private async readPolicyRow(conn: Reserved): Promise<Policies> {
    const rows = await conn.unsafe(`SELECT value FROM ${this.host.t('org_settings')} WHERE key = 'policies'`);
    const value = rows[0]?.value as string | undefined;
    return value === undefined ? { ...DEFAULT_POLICIES } : this.parse(value, parsePolicies, 'a stored policy setting');
  }
  async writePolicies(policies: Policies, log: OrgLogDraft) {
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        await this.insertOrgLog(tx, log);
        await tx.unsafe(
          `INSERT INTO ${this.host.t('org_settings')} (key, value) VALUES ('policies', $1) ` +
            'ON CONFLICT (key) DO UPDATE SET value = excluded.value',
          [JSON.stringify(policies)],
        );
      }),
    );
  }

  async listViews(ownerId: Id, canvasId: Id) {
    return this.views(
      await this.query(
        `SELECT state FROM ${this.host.t('personal_views')} WHERE owner_id = $1 AND canvas_id = $2 ORDER BY id COLLATE "C"`,
        [ownerId, canvasId],
      ),
    );
  }
  async putView(view: PersonalView) {
    const { t } = this.host;
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        // Two writers on one owner must not both pass the count: serialise them for the rest of the transaction.
        await tx.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', [`personal_views:${view.ownerId}`]);
        const stored = await tx.unsafe(`SELECT canvas_id FROM ${t('personal_views')} WHERE owner_id = $1 AND id = $2`, [
          view.ownerId,
          view.id,
        ]);
        if (stored.length && stored[0]?.canvas_id !== view.canvasId) {
          throw new CommandError('conflict', `view "${view.id}" belongs to another canvas`);
        }
        if (!stored.length) {
          const [count] = await tx.unsafe(
            `SELECT COUNT(*)::int AS n FROM ${t('personal_views')} WHERE owner_id = $1 AND canvas_id = $2`,
            [view.ownerId, view.canvasId],
          );
          if ((count?.n as number) >= MAX_PERSONAL_VIEWS) throw new CommandError('invalid', PERSONAL_VIEW_CAP_MESSAGE);
        }
        await tx.unsafe(
          `INSERT INTO ${t('personal_views')} (owner_id, id, canvas_id, state) VALUES ($1, $2, $3, $4) ` +
            'ON CONFLICT (owner_id, id) DO UPDATE SET state = excluded.state',
          [view.ownerId, view.id, view.canvasId, JSON.stringify(view)],
        );
      }),
    );
  }
  async deleteView(ownerId: Id, viewId: Id) {
    const rows = await this.query(
      `DELETE FROM ${this.host.t('personal_views')} WHERE owner_id = $1 AND id = $2 RETURNING id`,
      [ownerId, viewId],
    );
    return rows.length > 0;
  }

  private trackers(rows: Row[]): TrackerConnection[] {
    return rows.map((r) => this.parse(r.state as string, parseTrackerConnection, 'a stored tracker connection'));
  }
  async getTrackerConnection(boardId: Id) {
    const rows = await this.query(`SELECT state FROM ${this.host.t('tracker_connections')} WHERE board_id = $1`, [
      boardId,
    ]);
    return this.trackers(rows)[0] ?? null;
  }
  async listTrackerConnections() {
    return this.trackers(
      await this.query(`SELECT state FROM ${this.host.t('tracker_connections')} ORDER BY board_id COLLATE "C"`, []),
    );
  }
  async putTrackerConnection(connection: TrackerConnection, log: OrgLogDraft) {
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        await this.insertOrgLog(tx, log);
        await tx.unsafe(
          `INSERT INTO ${this.host.t('tracker_connections')} (board_id, state) VALUES ($1, $2) ` +
            'ON CONFLICT (board_id) DO UPDATE SET state = excluded.state',
          [connection.boardId, JSON.stringify(connection)],
        );
      }),
    );
  }
  async deleteTrackerConnection(boardId: Id, log: OrgLogDraft) {
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const gone = await tx.unsafe(
          `DELETE FROM ${this.host.t('tracker_connections')} WHERE board_id = $1 RETURNING board_id`,
          [boardId],
        );
        if (gone.length) await this.insertOrgLog(tx, log);
        return gone.length > 0;
      }),
    );
  }

  private templates(rows: Row[]): BoardTemplate[] {
    return sortTemplates(
      rows.map((r) => stripBuiltIn(this.parse(r.state as string, parseBoardTemplate, 'a stored template'))),
    );
  }
  async getTemplate(id: Id) {
    const rows = await this.query(`SELECT state FROM ${this.host.t('board_templates')} WHERE id = $1`, [id]);
    return this.templates(rows)[0] ?? null;
  }
  async listTemplates() {
    return this.templates(await this.query(`SELECT state FROM ${this.host.t('board_templates')}`, []));
  }
  async putTemplate(template: BoardTemplate, log: OrgLogDraft) {
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        await this.insertOrgLog(tx, log);
        await tx.unsafe(
          `INSERT INTO ${this.host.t('board_templates')} (id, state) VALUES ($1, $2) ` +
            'ON CONFLICT (id) DO UPDATE SET state = excluded.state',
          [template.id, JSON.stringify(stripBuiltIn(template))],
        );
      }),
    );
  }
  async deleteTemplate(id: Id, log: OrgLogDraft) {
    return this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        const gone = await tx.unsafe(`DELETE FROM ${this.host.t('board_templates')} WHERE id = $1 RETURNING id`, [id]);
        if (gone.length) await this.insertOrgLog(tx, log);
        return gone.length > 0;
      }),
    );
  }

  async exportAll() {
    return this.host.exec((conn) => this.read(conn));
  }

  /** Reads every account record, which proves they are all readable; `open()` runs this before it reports ready. */
  async verify() {
    await this.host.run((conn) => this.read(conn));
  }

  private async read(
    conn: Reserved,
  ): Promise<AccountsExport & { trackers: TrackerConnection[]; templates: BoardTemplate[] }> {
    const { t } = this.host;
    const users = this.users(await conn.unsafe(`SELECT state FROM ${t('users')} ORDER BY id COLLATE "C"`));
    const tokens = this.tokens(await conn.unsafe(`SELECT state FROM ${t('tokens')} ORDER BY id COLLATE "C"`));
    this.sessions(await conn.unsafe(`SELECT hash, user_id, expires_at FROM ${t('sessions')}`));
    const orgLog = this.orgLog(await conn.unsafe(`SELECT seq, entry FROM ${t('org_log')} ORDER BY seq`));
    const policies = await this.readPolicyRow(conn);
    const views = this.views(
      await conn.unsafe(`SELECT state FROM ${t('personal_views')} ORDER BY owner_id COLLATE "C", id COLLATE "C"`),
    );
    const trackers = this.trackers(
      await conn.unsafe(`SELECT state FROM ${t('tracker_connections')} ORDER BY board_id COLLATE "C"`),
    );
    const templates = this.templates(await conn.unsafe(`SELECT state FROM ${t('board_templates')}`));
    return { users, tokens, orgLog, policies, views, trackers, templates };
  }

  async importAll(data: AccountsExport) {
    const { t } = this.host;
    await this.host.exec((conn) =>
      this.host.transaction(conn, async (tx) => {
        if ((await tx.unsafe(`SELECT 1 FROM ${t('users')} LIMIT 1`)).length) {
          throw new CommandError('conflict', 'accounts already exist');
        }
        const owners = emailOwners(data.users);
        for (const u of data.users) {
          const key = emailKey(u);
          await tx.unsafe(
            `INSERT INTO ${t('users')} (id, issuer, subject, email_lower, state) VALUES ($1, $2, $3, $4, $5)`,
            [u.id, u.issuer, u.subject, key !== null && owners.get(key) === u.id ? key : null, JSON.stringify(u)],
          );
        }
        for (const k of data.tokens) {
          await tx.unsafe(`INSERT INTO ${t('tokens')} (id, user_id, hash, state) VALUES ($1, $2, $3, $4)`, [
            k.id,
            k.userId,
            k.hash,
            JSON.stringify(k),
          ]);
        }
        for (const { seq, ...rest } of data.orgLog) {
          await tx.unsafe(`INSERT INTO ${t('org_log')} (seq, at, entry) VALUES ($1, $2, $3)`, [
            seq,
            rest.at,
            JSON.stringify(rest),
          ]);
        }
        await tx.unsafe(`INSERT INTO ${t('org_settings')} (key, value) VALUES ('policies', $1)`, [
          JSON.stringify(data.policies),
        ]);
        for (const v of data.views ?? []) {
          await tx.unsafe(
            `INSERT INTO ${t('personal_views')} (owner_id, id, canvas_id, state) VALUES ($1, $2, $3, $4)`,
            [v.ownerId, v.id, v.canvasId, JSON.stringify(v)],
          );
        }
        for (const c of data.trackers ?? []) {
          await tx.unsafe(`INSERT INTO ${t('tracker_connections')} (board_id, state) VALUES ($1, $2)`, [
            c.boardId,
            JSON.stringify(c),
          ]);
        }
        for (const tpl of data.templates ?? []) {
          await tx.unsafe(`INSERT INTO ${t('board_templates')} (id, state) VALUES ($1, $2)`, [
            tpl.id,
            JSON.stringify(stripBuiltIn(parseBoardTemplate(tpl, 'an imported template'))),
          ]);
        }
      }),
    );
  }
}
