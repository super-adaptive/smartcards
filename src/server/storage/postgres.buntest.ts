import { SQL } from 'bun';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createBoard } from '../../shared/defaults';
import { asAgentSelf } from '../../shared/testing';
import { BoardStore } from '../store';
import { describeAccountsContract, makePersonalView, makeUser } from './accounts-contract';
import { describeCanvasContract } from './canvas-contract';
import { boardWrite, describeBackendContract, opts } from './contract';
import { isConnectionError, isRetryableError, PostgresBackend } from './postgres';
import { MIGRATIONS } from './schema';
import { SUPABASE_ROOT_CA } from './supabase-ca';

const url = process.env.TEST_POSTGRES_URL;
/** TEST_POSTGRES_TLS=supabase runs the suite the way `supabase://` connects; the URL then needs `?sslmode=verify-full`. */
const tls = process.env.TEST_POSTGRES_TLS === 'supabase' ? { ca: SUPABASE_ROOT_CA } : undefined;
const FAKE_PASSWORD = 'hunter2-Fake-Pa55';
/** Sessions blocked on a table in schema `$1`. By lock, not `application_name`: a pooler replaces that name with its own. */
const WAITING_ON_SCHEMA_LOCK = `SELECT l.pid FROM pg_locks l
  JOIN pg_class c ON c.oid = l.relation
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT l.granted AND n.nspname = $1`;

describe('PostgresBackend without a reachable database', () => {
  const unreachable = `postgres://app:${FAKE_PASSWORD}@127.0.0.1:1/boards`;

  test('an unreachable host fails open as a connection error that shows neither password nor URL', async () => {
    const e = await new PostgresBackend({ url: unreachable }).open().catch((err) => err);
    expect(e).toBeInstanceOf(Error);
    expect(isConnectionError(e)).toBe(true);
    const shown = `${e.message} ${e.stack} ${JSON.stringify(e)}`;
    expect(shown).not.toContain(FAKE_PASSWORD);
    expect(shown).not.toContain('127.0.0.1:1');
  });

  test('a malformed URL is refused without echoing it', async () => {
    const e = await new PostgresBackend({ url: `postgres://app:${FAKE_PASSWORD}@[nope/x` }).open().catch((err) => err);
    expect(e).toBeInstanceOf(Error);
    expect(`${e.message} ${e.stack}`).not.toContain(FAKE_PASSWORD);
  });

  test('only known connection failures are retryable', () => {
    const driver = (code: string, errno?: string) => Object.assign(new Error('x'), { code, errno });
    expect(isRetryableError(driver('ERR_POSTGRES_CONNECTION_CLOSED'))).toBe(true);
    expect(isRetryableError(driver('ERR_POSTGRES_CONNECTION_TIMEOUT'))).toBe(true);
    expect(isRetryableError(driver('ECONNREFUSED'))).toBe(true);
    expect(isRetryableError(driver('ERR_POSTGRES_SERVER_ERROR', '57P03'))).toBe(true);
    expect(isRetryableError(new Error('connection must be a PostgresSQLConnection'))).toBe(true);
    // Credentials, certificates, data errors and plain bugs must end the start instead of looping.
    expect(isRetryableError(driver('ERR_POSTGRES_SERVER_ERROR', '28P01'))).toBe(false);
    expect(isRetryableError(driver('ERR_POSTGRES_AUTHENTICATION_FAILED_PBKDF2'))).toBe(false);
    expect(isRetryableError(driver('DEPTH_ZERO_SELF_SIGNED_CERT'))).toBe(false);
    expect(isRetryableError(driver('UNABLE_TO_VERIFY_LEAF_SIGNATURE'))).toBe(false);
    expect(isRetryableError(driver('ERR_TLS_CERT_ALTNAME_INVALID'))).toBe(false);
    expect(isRetryableError(new SyntaxError('Unexpected token'))).toBe(false);
    expect(isRetryableError(new Error('something unknown'))).toBe(false);
    expect(isRetryableError(undefined)).toBe(false);
  });

  test('a lock-refused error is not a connection error', () => {
    expect(isConnectionError(new Error('storage is in use by another process'))).toBe(false);
  });
});

if (!url) {
  console.warn('TEST_POSTGRES_URL not set: skipping Postgres backend tests');
} else {
  const schemas: string[] = [];
  const newSchema = () => {
    const schema = `sa_test_${Math.random().toString(36).slice(2, 10)}`;
    schemas.push(schema);
    return schema;
  };
  const admin = new SQL({ url, max: 2, tls });
  const dropAll = async () => {
    for (const s of schemas.splice(0)) await admin.unsafe(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
  };

  describe('PostgresBackend', () => {
    let schema: string;
    beforeEach(() => {
      schema = newSchema();
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await dropAll();
    });

    test('a second backend on the same schema is refused while the lock is held', async () => {
      const first = new PostgresBackend({ url, tls, schema });
      await first.open();
      await expect(new PostgresBackend({ url, tls, schema }).open()).rejects.toThrow(/in use by another process/);
      await first.close();
      const again = new PostgresBackend({ url, tls, schema });
      await again.open();
      await again.close();
    });

    test('a refused lock is not a connection error', async () => {
      const first = new PostgresBackend({ url, tls, schema });
      await first.open();
      const e = await new PostgresBackend({ url, tls, schema }).open().catch((err) => err);
      expect(isConnectionError(e)).toBe(false);
      await first.close();
    });

    test('a store under the old schema name is taken over by renaming it, never while an older server holds it', async () => {
      const oldSchema = newSchema();
      const before = new PostgresBackend({ url, tls, schema: oldSchema });
      await before.open();
      await before.createBoard(createBoard('kept', 'Kept'));
      const renaming = () => new PostgresBackend({ url, tls, schema, oldSchema });
      await expect(renaming().open()).rejects.toThrow(/in use by another process/);
      await before.close();

      const after = renaming();
      expect((await after.open()).map((b) => b.board.id)).toEqual(['kept']);
      await after.close();
      const left = await admin.unsafe('SELECT to_regnamespace($1) IS NULL AS gone', [oldSchema]);
      expect(left[0].gone).toBe(true);

      // A second schema with the old name is left alone once the new one exists.
      const stray = new PostgresBackend({ url, tls, schema: oldSchema });
      await stray.open();
      await stray.close();
      const again = renaming();
      expect((await again.open()).map((b) => b.board.id)).toEqual(['kept']);
      await again.close();
    });

    test('tables exist only in the configured schema', async () => {
      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      await backend.createBoard(createBoard('b1', 'One'));
      const rows = await admin.unsafe(
        `SELECT table_schema, table_name FROM information_schema.tables
         WHERE table_name IN ('boards', 'changes', 'snapshots', 'schema_migrations', 'users', 'sessions', 'tokens', 'role_changes', 'personal_views', 'org_log', 'org_settings')
           AND table_schema IN ('public', $1)`,
        [schema],
      );
      expect(new Set(rows.map((r: { table_schema: string }) => r.table_schema))).toEqual(new Set([schema]));
      expect(rows).toHaveLength(11);
      await backend.close();
    });

    test('commitMany is all or nothing: a commitMany failing on its second write rolls back the first', async () => {
      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      const a = createBoard('a', 'A');
      const b = createBoard('b', 'B');
      for (const board of [a, b]) await backend.createBoard(board);
      const lane = { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane' } } as const;
      const first = boardWrite(a, lane);
      const second = boardWrite(b, lane);
      // Both writes pass every check; the database itself refuses the second one's change row, mid-transaction.
      await admin.unsafe(`CREATE FUNCTION "${schema}".boom() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.board_id = 'b' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$`);
      await admin.unsafe(
        `CREATE TRIGGER boom BEFORE INSERT ON "${schema}".changes FOR EACH ROW EXECUTE FUNCTION "${schema}".boom()`,
      );
      await expect(backend.commitMany([first.write, second.write])).rejects.toThrow();
      await backend.close();

      const again = new PostgresBackend({ url, tls, schema });
      const boards = await again.open();
      await again.close();
      const loaded = (id: string) => boards.find((l) => l.board.id === id)!;
      expect(loaded('a').board.version).toBe(0);
      expect(loaded('a').board.lanes).toEqual([]);
      expect(loaded('a').changes).toEqual([]);
      expect(loaded('b').changes).toEqual([]);
    });

    test('a database from a newer version refuses open, naming both versions', async () => {
      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      await backend.close();
      await admin.unsafe(`INSERT INTO "${schema}".schema_migrations (id, applied_at) VALUES (99, 'later')`);
      await expect(new PostgresBackend({ url, tls, schema }).open()).rejects.toThrow(/migration 99.*up to 8/);
    });

    test('migrations are recorded once and survive a reopen', async () => {
      for (let i = 0; i < 2; i++) {
        const backend = new PostgresBackend({ url, tls, schema });
        await backend.open();
        await backend.close();
      }
      const rows = await admin.unsafe(`SELECT id FROM "${schema}".schema_migrations ORDER BY id`);
      expect(rows.map((r: { id: number }) => r.id)).toEqual(MIGRATIONS.map((m) => m.id));
    });

    test('a stored board that is invalid refuses open, naming the board', async () => {
      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      await backend.createBoard(createBoard('b1', 'One'));
      await backend.close();
      await admin.unsafe(`UPDATE "${schema}".boards SET state = '{"id":"b1"}' WHERE id = 'b1'`);
      await expect(new PostgresBackend({ url, tls, schema }).open()).rejects.toThrow(/board "b1"/);
    });

    test('a schema at migration 1 upgrades and gains the account tables', async () => {
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      await admin.unsafe(
        `CREATE TABLE "${schema}".schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`,
      );
      await admin.unsafe(MIGRATIONS[0]!.sql(`"${schema}".`, 'postgres'));
      await admin.unsafe(`INSERT INTO "${schema}".schema_migrations (id, applied_at) VALUES (1, 'earlier')`);
      await admin.unsafe(`INSERT INTO "${schema}".boards (id, version, state) VALUES ('b1', 0, $1)`, [
        JSON.stringify(createBoard('b1', 'One')),
      ]);

      const backend = new PostgresBackend({ url, tls, schema });
      expect((await backend.open()).map((b) => b.board.id)).toEqual(['b1']);
      await backend.accounts.putUser(makeUser(1));
      expect(await backend.accounts.listUsers()).toHaveLength(1);
      await backend.close();
    });

    test('a schema at migration 3 upgrades, keeps its accounts and gains personal_views', async () => {
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      await admin.unsafe(
        `CREATE TABLE "${schema}".schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`,
      );
      for (const m of MIGRATIONS.slice(0, 3)) {
        await admin.unsafe(m.sql(`"${schema}".`, 'postgres'));
        await admin.unsafe(`INSERT INTO "${schema}".schema_migrations (id, applied_at) VALUES ($1, 'earlier')`, [m.id]);
      }
      const ann = makeUser(1);
      await admin.unsafe(`INSERT INTO "${schema}".users (id, issuer, subject, state) VALUES ($1, $2, $3, $4)`, [
        ann.id,
        ann.issuer,
        ann.subject,
        JSON.stringify(ann),
      ]);

      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      expect(await backend.accounts.listUsers()).toEqual([ann]);
      expect((await backend.accounts.findUserByEmail('USER1@example.com'))?.id).toBe(ann.id);
      expect(await backend.accounts.listViews(ann.id, 'main')).toEqual([]);
      await backend.accounts.putView(makePersonalView(1, ann.id));
      expect(await backend.accounts.listViews(ann.id, 'main')).toHaveLength(1);
      await backend.close();
      const rows = await admin.unsafe(`SELECT id FROM "${schema}".schema_migrations ORDER BY id`);
      expect(rows.map((r: { id: number }) => r.id)).toEqual(MIGRATIONS.map((m) => m.id));
    });

    test('migration 5 opens a database whose accounts share an e-mail, indexing the earliest', async () => {
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      await admin.unsafe(
        `CREATE TABLE "${schema}".schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`,
      );
      for (const m of MIGRATIONS.slice(0, 4)) {
        await admin.unsafe(m.sql(`"${schema}".`, 'postgres'));
        await admin.unsafe(`INSERT INTO "${schema}".schema_migrations (id, applied_at) VALUES ($1, 'earlier')`, [m.id]);
      }
      const late = makeUser(1, { email: 'A@x.test', createdAt: '2026-02-01T00:00:00.000Z' });
      const early = makeUser(2, { email: 'a@x.test', createdAt: '2026-01-01T00:00:00.000Z' });
      for (const u of [late, early]) {
        await admin.unsafe(`INSERT INTO "${schema}".users (id, issuer, subject, state) VALUES ($1, $2, $3, $4)`, [
          u.id,
          u.issuer,
          u.subject,
          JSON.stringify(u),
        ]);
      }
      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      expect((await backend.accounts.findUserByEmail('a@x.test'))?.id).toBe(early.id);
      expect((await backend.accounts.getUser(late.id))?.email).toBe('A@x.test');
      await backend.close();
    });

    test.each([
      [
        'a personal view',
        'personal_views',
        `INSERT INTO "SCHEMA".personal_views (owner_id, id, canvas_id, state) VALUES ('u', 'v-1', 'main', '{"id":"v-1"}')`,
      ],
      [
        'a personal view that is not JSON',
        'personal_views',
        `INSERT INTO "SCHEMA".personal_views (owner_id, id, canvas_id, state) VALUES ('u', 'v-1', 'main', '{')`,
      ],
      [
        'a user',
        'users',
        `INSERT INTO "SCHEMA".users (id, issuer, subject, state) VALUES ('u-x', 'i', 's', '{"id":"u-x"}')`,
      ],
      [
        'a user that is not JSON',
        'users',
        `INSERT INTO "SCHEMA".users (id, issuer, subject, state) VALUES ('u-x', 'i', 's', '{')`,
      ],
      ['a token', 'tokens', `INSERT INTO "SCHEMA".tokens (id, user_id, hash, state) VALUES ('t-x', 'u', 'h', '[]')`],
      [
        'an organisation log entry',
        'org_log',
        `INSERT INTO "SCHEMA".org_log (seq, at, entry) VALUES (1, 'x', '{"at":1}')`,
      ],
      [
        'a policy setting',
        'org_settings',
        `INSERT INTO "SCHEMA".org_settings (key, value) VALUES ('policies', '{"createCanvas":"nobody"}')`,
      ],
    ])(
      'a stored account record that is invalid refuses open, and not as a connection error (%s)',
      async (_what, table, insert) => {
        const backend = new PostgresBackend({ url, tls, schema });
        await backend.open();
        await backend.close();
        await admin.unsafe(insert.replace('SCHEMA', schema));
        const e = await new PostgresBackend({ url, tls, schema }).open().catch((err) => err);
        expect(e.message).toMatch(/accounts: a stored/);
        expect(isConnectionError(e)).toBe(false);
        // The refusal gave the lock back.
        await admin.unsafe(`DELETE FROM "${schema}".${table}`);
        const again = new PostgresBackend({ url, tls, schema });
        await again.open();
        await again.close();
      },
    );

    test('account writes go through the lock connection: once the lock is lost they are refused', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const onLockLost = vi.fn();
      const backend = new PostgresBackend({ url, tls, schema, heartbeatMs: 60_000, onLockLost });
      await backend.open();
      await backend.accounts.putUser(makeUser(1));
      await admin.unsafe('SELECT pg_terminate_backend($1)', [await lockPid()]);
      await expect(backend.accounts.putUser(makeUser(2))).rejects.toThrow();
      expect(onLockLost).toHaveBeenCalledTimes(1);
      await expect(backend.accounts.putSession({ hash: 'h', userId: 'u', expiresAt: 'x' })).rejects.toThrow(
        /lock was lost/,
      );
      await backend.close();
      const check = new PostgresBackend({ url, tls, schema });
      await check.open();
      expect((await check.accounts.listUsers()).map((u) => u.id)).toEqual([makeUser(1).id]);
      await check.close();
    });

    /** The backend pid holding this schema's advisory lock, seen from the admin connection. */
    const lockPid = async (): Promise<number> => {
      const rows = await admin.unsafe(
        `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted
           AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
        [schema],
      );
      return rows[0].pid;
    };

    /** Polls until `done()` holds, up to about 2 s. */
    const until = async (done: () => Promise<boolean>) => {
      for (let i = 0; i < 100 && !(await done()); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const waitingOnLock = async () => (await admin.unsafe(WAITING_ON_SCHEMA_LOCK, [schema])).length > 0;

    test('after a takeover the old holder cannot write and the new holder can', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const onLockLost = vi.fn();
      // The heartbeat is too slow to notice first: only the write itself can tell A that its lock is gone.
      const storeA = await BoardStore.open(
        new PostgresBackend({ url, tls, schema, heartbeatMs: 60_000, onLockLost }),
        opts(),
      );
      await storeA.create('b1', 'One');
      await admin.unsafe('SELECT pg_terminate_backend($1)', [await lockPid()]);
      let storeB: BoardStore | undefined;
      for (let i = 0; i < 50 && !storeB; i++) {
        storeB = await BoardStore.open(new PostgresBackend({ url, tls, schema }), opts()).catch(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50)); // the server is still ending A's session
          return undefined;
        });
      }
      expect(storeB).toBeDefined();
      const lane = { type: 'lane.create', lane: { title: 'Lane' } } as const;
      await expect(storeA.apply('b1', lane, asAgentSelf)).rejects.toThrow();
      expect(onLockLost).toHaveBeenCalledTimes(1);
      await storeB!.apply('b1', lane, asAgentSelf);
      await storeB!.close();
      const storeC = await BoardStore.open(new PostgresBackend({ url, tls, schema }), opts());
      expect(storeC.get('b1').version).toBe(1);
      expect(storeC.changes('b1')).toHaveLength(1);
      await storeC.close();
      await storeA.close().catch(() => {});
    });

    test('losing every connection while loading boards ends the open quickly as a connection error', async () => {
      const first = new PostgresBackend({ url, tls, schema });
      await first.open();
      await first.createBoard(createBoard('b1', 'One'));
      await first.close();
      const blocker = await admin.reserve();
      await blocker.unsafe('BEGIN');
      await blocker.unsafe(`LOCK TABLE "${schema}".boards IN ACCESS EXCLUSIVE MODE`);
      const opening = new PostgresBackend({ url, tls, schema }).open().catch((err) => err);
      await until(waitingOnLock);
      await admin.unsafe(`SELECT pg_terminate_backend(pid) FROM (${WAITING_ON_SCHEMA_LOCK}) AS w`, [schema]);
      const started = Date.now();
      const e = await opening;
      expect(Date.now() - started).toBeLessThan(3000);
      expect(isConnectionError(e)).toBe(true);
      await blocker.unsafe('ROLLBACK');
      blocker.release();
      // Nothing is left holding the schema: a retry can open it.
      const again = new PostgresBackend({ url, tls, schema });
      expect((await again.open()).map((b) => b.board.id)).toEqual(['b1']);
      await again.close();
    });

    test('a corrupt change entry refuses open naming the board and seq, and is not retried', async () => {
      const store = await BoardStore.open(new PostgresBackend({ url, tls, schema }), opts());
      await store.create('b1', 'One');
      await store.apply('b1', { type: 'lane.create', lane: { title: 'Lane' } }, asAgentSelf);
      await store.close();
      await admin.unsafe(`UPDATE "${schema}".changes SET entry = '{nope' WHERE board_id = 'b1' AND seq = 1`);
      const e = await new PostgresBackend({ url, tls, schema }).open().catch((err) => err);
      expect(e.message).toMatch(/board "b1": change 1 is unreadable/);
      expect(isConnectionError(e)).toBe(false);
    });

    test('a refused lock says the other session may still be timing out', async () => {
      const first = new PostgresBackend({ url, tls, schema });
      await first.open();
      await expect(new PostgresBackend({ url, tls, schema }).open()).rejects.toThrow(/timing out: try again shortly/);
      await first.close();
    });

    test('the lock connection asks the server for TCP keepalives', async () => {
      const backend = new PostgresBackend({ url, tls, schema });
      await backend.open();
      const conn = (backend as unknown as { lockConn: { unsafe: (q: string) => Promise<Record<string, string>[]> } })
        .lockConn;
      const show = async (name: string) => (await conn.unsafe(`SHOW ${name}`))[0]![name];
      expect(await show('tcp_keepalives_idle')).toBe('10');
      expect(await show('tcp_keepalives_interval')).toBe('5');
      expect(await show('tcp_keepalives_count')).toBe('3');
      await backend.close();
    });

    test('terminating the lock connection calls onLockLost', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const lost = Promise.withResolvers<void>();
      const backend = new PostgresBackend({ url, tls, schema, heartbeatMs: 100, onLockLost: () => lost.resolve() });
      await backend.open();
      await admin.unsafe('SELECT pg_terminate_backend($1)', [await lockPid()]);
      await Promise.race([
        lost.promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('onLockLost not called')), 200)),
      ]);
      expect(log).toHaveBeenCalled();
      await backend.close();
    });

    test('a commit that fails because the connection died rejects, memory stays, and the lock is reported lost', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const onLockLost = vi.fn();
      const backend = new PostgresBackend({ url, tls, schema, heartbeatMs: 60_000, onLockLost });
      const store = await BoardStore.open(backend, opts());
      await store.create('b1', 'One');
      const before = store.get('b1').version;
      // Hold the commit at its first insert, then kill the connection it runs on: it died mid-transaction.
      const blocker = await admin.reserve();
      await blocker.unsafe('BEGIN');
      await blocker.unsafe(`LOCK TABLE "${schema}".changes IN ACCESS EXCLUSIVE MODE`);
      const pending = store
        .apply('b1', { type: 'lane.create', lane: { title: 'Lane A' } }, asAgentSelf)
        .catch((err) => err);
      await until(waitingOnLock);
      await admin.unsafe(`SELECT pg_terminate_backend(pid) FROM (${WAITING_ON_SCHEMA_LOCK}) AS w`, [schema]);
      const e = await pending;
      await blocker.unsafe('ROLLBACK');
      blocker.release();
      expect(e).toBeInstanceOf(Error);
      expect(store.get('b1').version).toBe(before);
      expect(store.changes('b1')).toEqual([]);
      expect(onLockLost).toHaveBeenCalledTimes(1);
      await store.close().catch(() => {});
    });
  });

  describeBackendContract('postgres', async () => {
    const schema = newSchema();
    return {
      backend: () => new PostgresBackend({ url, tls, schema }),
      cleanup: dropAll,
    };
  });

  describeCanvasContract('postgres', async () => {
    const schema = newSchema();
    return {
      backend: () => new PostgresBackend({ url, tls, schema }),
      cleanup: dropAll,
    };
  });

  describeAccountsContract('postgres', async () => {
    const schema = newSchema();
    return {
      backend: () => new PostgresBackend({ url, tls, schema }),
      cleanup: dropAll,
      breakHistory: async () => {
        await admin.unsafe(`ALTER TABLE "${schema}".org_log ADD CONSTRAINT no_history CHECK (false) NOT VALID`);
      },
      // A schema from before migration 6: the tables are migrated once, then taken back to the stage-2 state.
      seedLegacy: async (changes) => {
        const backend = new PostgresBackend({ url, tls, schema });
        await backend.open();
        await backend.close();
        await admin.unsafe(`DROP TABLE "${schema}".org_log`);
        await admin.unsafe(`DROP TABLE "${schema}".org_settings`);
        await admin.unsafe(`DELETE FROM "${schema}".schema_migrations WHERE id = 6`);
        for (const [i, c] of changes.entries()) {
          await admin.unsafe(`INSERT INTO "${schema}".role_changes (seq, entry) VALUES ($1, $2)`, [
            i + 1,
            JSON.stringify(c),
          ]);
        }
      },
    };
  });
}
