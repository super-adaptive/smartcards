import { Database } from 'bun:sqlite';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createBoard } from '../../shared/defaults';
import { BoardStore } from '../store';
import { describeAccountsContract, makePersonalView, makeUser } from './accounts-contract';
import { describeCanvasContract, makeCanvas } from './canvas-contract';
import { boardWrite, describeBackendContract, opts } from './contract';
import { MIGRATIONS } from './schema';
import { SqliteBackend } from './sqlite';

describe('SqliteBackend', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sab-sqlite-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('opens in WAL mode with full synchronous commits', async () => {
    const file = join(dir, 'boards.db');
    const backend = new SqliteBackend(file);
    await backend.open();
    const probe = new Database(file, { readonly: true });
    expect(probe.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    probe.close();
    // synchronous is per connection, so ask the backend's own (2 = FULL).
    const own = (backend as unknown as { db: Database }).db;
    expect(own.query('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
    await backend.close();
  });

  test('a process holding the .lock file refuses open', async () => {
    // pid 1 is always alive and is never this process.
    await writeFile(join(dir, '.lock'), '1');
    await expect(new SqliteBackend(join(dir, 'boards.db')).open()).rejects.toThrow(/in use by process 1/);
  });

  test('a stored board that is invalid refuses open, naming the board', async () => {
    const file = join(dir, 'boards.db');
    const backend = new SqliteBackend(file);
    await backend.open();
    await backend.createBoard(createBoard('b1', 'One'));
    await backend.close();
    const db = new Database(file);
    db.run(`UPDATE boards SET state = '{"id":"b1"}' WHERE id = 'b1'`);
    db.close();
    await expect(new SqliteBackend(file).open()).rejects.toThrow(/board "b1"/);
  });

  test('after close the .db file alone holds every board', async () => {
    const file = join(dir, 'boards.db');
    const backend = new SqliteBackend(file);
    await backend.open();
    await backend.createBoard(createBoard('b1', 'One'));
    await backend.close();
    const copy = join(dir, 'copy.db'); // no -wal or -shm next to it
    await copyFile(file, copy);
    const loaded = await new SqliteBackend(copy).open();
    expect(loaded.map((b) => b.board.id)).toEqual(['b1']);
  });

  test('a database from a newer version refuses open, naming both versions', async () => {
    const file = join(dir, 'boards.db');
    const backend = new SqliteBackend(file);
    await backend.open();
    await backend.close();
    const db = new Database(file);
    db.run(`INSERT INTO schema_migrations (id, applied_at) VALUES (99, 'later')`);
    db.close();
    await expect(new SqliteBackend(file).open()).rejects.toThrow(/migration 99.*up to 8/);
  });

  test('migrations are recorded once and survive a reopen', async () => {
    const file = join(dir, 'boards.db');
    for (let i = 0; i < 2; i++) {
      const backend = new SqliteBackend(file);
      await backend.open();
      await backend.close();
    }
    const db = new Database(file, { readonly: true });
    expect(db.query('SELECT id FROM schema_migrations').all()).toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
      { id: 4 },
      { id: 5 },
      { id: 6 },
      { id: 7 },
      { id: 8 },
    ]);
    db.close();
  });

  test('a database at migration 1 upgrades and gains the account tables', async () => {
    const file = join(dir, 'boards.db');
    const old = new Database(file, { create: true });
    old.run('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    old.run(MIGRATIONS[0]!.sql('', 'sqlite'));
    old.run(`INSERT INTO schema_migrations (id, applied_at) VALUES (1, 'earlier')`);
    old
      .query('INSERT INTO boards (id, version, state) VALUES (?, ?, ?)')
      .run('b1', 0, JSON.stringify(createBoard('b1', 'One')));
    old.close();

    const backend = new SqliteBackend(file);
    expect((await backend.open()).map((b) => b.board.id)).toEqual(['b1']);
    await backend.accounts.putUser(makeUser(1));
    expect(await backend.accounts.listUsers()).toHaveLength(1);
    await backend.close();
  });

  test('migration 5 opens a database whose accounts share an e-mail, indexing the earliest', async () => {
    const file = join(dir, 'boards.db');
    const old = new Database(file, { create: true });
    old.run('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.slice(0, 4)) {
      old.run(m.sql('', 'sqlite'));
      old.query(`INSERT INTO schema_migrations (id, applied_at) VALUES (?, 'earlier')`).run(m.id);
    }
    const late = makeUser(1, { email: 'A@x.test', createdAt: '2026-02-01T00:00:00.000Z' });
    const early = makeUser(2, { email: 'a@x.test', createdAt: '2026-01-01T00:00:00.000Z' });
    for (const u of [late, early]) {
      old
        .query('INSERT INTO users (id, issuer, subject, state) VALUES (?, ?, ?, ?)')
        .run(u.id, u.issuer, u.subject, JSON.stringify(u));
    }
    old.close();

    const backend = new SqliteBackend(file);
    await backend.open();
    expect((await backend.accounts.findUserByEmail('a@x.test'))?.id).toBe(early.id);
    expect((await backend.accounts.getUser(late.id))?.email).toBe('A@x.test');
    await backend.close();
  });

  test('a database at migration 3 upgrades, keeps its accounts, gains personal_views and an e-mail lookup', async () => {
    const file = join(dir, 'boards.db');
    const old = new Database(file, { create: true });
    old.run('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.slice(0, 3)) {
      old.run(m.sql('', 'sqlite'));
      old.query(`INSERT INTO schema_migrations (id, applied_at) VALUES (?, 'earlier')`).run(m.id);
    }
    const ann = makeUser(1);
    old
      .query('INSERT INTO users (id, issuer, subject, state) VALUES (?, ?, ?, ?)')
      .run(ann.id, ann.issuer, ann.subject, JSON.stringify(ann));
    old.close();

    const backend = new SqliteBackend(file);
    await backend.open();
    expect(await backend.accounts.listUsers()).toEqual([ann]);
    expect((await backend.accounts.findUserByEmail('USER1@example.com'))?.id).toBe(ann.id);
    expect(await backend.accounts.listViews(ann.id, 'main')).toEqual([]);
    await backend.accounts.putView(makePersonalView(1, ann.id));
    expect(await backend.accounts.listViews(ann.id, 'main')).toHaveLength(1);
    await backend.close();
    const db = new Database(file, { readonly: true });
    expect(db.query('SELECT id FROM schema_migrations').all()).toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
      { id: 4 },
      { id: 5 },
      { id: 6 },
      { id: 7 },
      { id: 8 },
    ]);
    db.close();
  });

  test.each([
    [
      'a personal view',
      'personal_views',
      `INSERT INTO personal_views (owner_id, id, canvas_id, state) VALUES ('u', 'v-1', 'main', '{"id":"v-1"}')`,
    ],
    [
      'a personal view that is not JSON',
      'personal_views',
      `INSERT INTO personal_views (owner_id, id, canvas_id, state) VALUES ('u', 'v-1', 'main', '{')`,
    ],
    ['a user', 'users', `INSERT INTO users (id, issuer, subject, state) VALUES ('u-x', 'i', 's', '{"id":"u-x"}')`],
    [
      'a user that is not JSON',
      'users',
      `INSERT INTO users (id, issuer, subject, state) VALUES ('u-x', 'i', 's', '{')`,
    ],
    ['a token', 'tokens', `INSERT INTO tokens (id, user_id, hash, state) VALUES ('t-x', 'u', 'h', '[]')`],
    ['an organisation log entry', 'org_log', `INSERT INTO org_log (seq, at, entry) VALUES (1, 'x', '{"at":1}')`],
    [
      'a policy setting',
      'org_settings',
      `INSERT INTO org_settings (key, value) VALUES ('policies', '{"createCanvas":"nobody"}')`,
    ],
  ])('a stored account record that is invalid refuses open (%s)', async (_what, table, insert) => {
    const file = join(dir, 'boards.db');
    const backend = new SqliteBackend(file);
    await backend.open();
    await backend.close();
    const db = new Database(file);
    db.run(insert);
    db.close();
    await expect(new SqliteBackend(file).open()).rejects.toThrow();
    // The refusal released the lock and the file: it can be opened again once the record is gone.
    const fixed = new Database(file);
    fixed.run(`DELETE FROM ${table}`);
    fixed.close();
    const again = new SqliteBackend(file);
    await again.open();
    await again.close();
  });
  describe('commitMany', () => {
    test('commitMany is all or nothing: a commitMany failing on its second write rolls back the first', async () => {
      const file = join(dir, 'boards.db');
      const backend = new SqliteBackend(file);
      await backend.open();
      let a = createBoard('a', 'A');
      const b = createBoard('b', 'B');
      for (const board of [a, b]) await backend.createBoard(board);
      const lane = { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane' } } as const;
      const first = boardWrite(a, lane);
      const second = boardWrite(b, lane);
      // Both writes pass every check; the database itself refuses the second one's change row, mid-transaction.
      const db = (backend as unknown as { db: Database }).db;
      db.run(
        `CREATE TRIGGER boom BEFORE INSERT ON changes WHEN NEW.board_id = 'b' BEGIN SELECT RAISE(ABORT, 'boom'); END`,
      );
      await expect(backend.commitMany([first.write, second.write])).rejects.toThrow('boom');
      await backend.close();

      const again = new SqliteBackend(file);
      const boards = await again.open();
      await again.close();
      a = boards.find((l) => l.board.id === 'a')!.board;
      expect(a.version).toBe(0);
      expect(a.lanes).toEqual([]);
      expect(boards.find((l) => l.board.id === 'a')!.changes).toEqual([]);
      expect(boards.find((l) => l.board.id === 'b')!.changes).toEqual([]);
    });
  });
});

describeBackendContract('sqlite', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sab-contract-'));
  return {
    backend: () => new SqliteBackend(join(root, 'boards.db')),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
});

describeAccountsContract('sqlite', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sab-accounts-'));
  return {
    backend: () => new SqliteBackend(join(root, 'boards.db')),
    cleanup: () => rm(root, { recursive: true, force: true }),
    breakHistory: async () => {
      const db = new Database(join(root, 'boards.db'));
      db.run(`CREATE TRIGGER no_history BEFORE INSERT ON org_log BEGIN SELECT RAISE(ABORT, 'refused'); END`);
      db.close();
    },
    // A database from before migration 6: the tables are migrated once, then taken back to the stage-2 state.
    seedLegacy: async (changes) => {
      const backend = new SqliteBackend(join(root, 'boards.db'));
      await backend.open();
      await backend.close();
      const db = new Database(join(root, 'boards.db'));
      db.run('DROP TABLE org_log');
      db.run('DROP TABLE org_settings');
      db.run('DELETE FROM schema_migrations WHERE id = 6');
      for (const [i, c] of changes.entries()) {
        db.query('INSERT INTO role_changes (seq, entry) VALUES (?, ?)').run(i + 1, JSON.stringify(c));
      }
      db.close();
    },
  };
});

describeCanvasContract('sqlite', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sab-canvas-'));
  return {
    backend: () => new SqliteBackend(join(root, 'boards.db')),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
});

describe('SqliteBackend canvases', () => {
  test('an unreadable canvas refuses openCanvases, naming the canvas', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sab-canvas-bad-'));
    try {
      const file = join(root, 'boards.db');
      const backend = new SqliteBackend(file);
      await backend.open();
      await backend.createCanvas(makeCanvas());
      await backend.close();
      const db = new Database(file);
      db.run(`UPDATE canvases SET state = ? WHERE id = 'ops'`, [JSON.stringify({ ...makeCanvas(), name: '' })]);
      db.close();
      const again = new SqliteBackend(file);
      await again.open();
      await expect(again.openCanvases()).rejects.toThrow(/canvas "ops"/);
      await again.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('opening PR 3 data leaves the canvases and boards rows as they were', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sab-canvas-old-'));
    try {
      const file = join(root, 'boards.db');
      const writer = new SqliteBackend(file);
      await writer.open();
      await writer.createCanvas(makeCanvas());
      await writer.createBoard({ ...createBoard('b1', 'One'), canvasId: 'ops' });
      await writer.close();
      const rows = () => {
        const db = new Database(file, { readonly: true });
        try {
          return {
            canvases: db.query('SELECT * FROM canvases ORDER BY id').all(),
            canvasLog: db.query('SELECT * FROM canvas_changes ORDER BY canvas_id, seq').all(),
            boards: db.query('SELECT * FROM boards ORDER BY id').all(),
            log: db.query('SELECT * FROM changes ORDER BY board_id, seq').all(),
          };
        } finally {
          db.close();
        }
      };
      const before = rows();
      expect(JSON.stringify(before.canvases)).not.toContain('groups');
      expect(JSON.stringify(before.boards)).not.toContain('clusterId');

      const store = await BoardStore.open(new SqliteBackend(file), opts());
      expect(Object.keys(store.canvases.get('ops')).filter((k) => k.startsWith('legacy'))).toEqual([]);
      expect('legacyClusterId' in store.get('b1')).toBe(false);
      await store.close();
      expect(rows()).toEqual(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
