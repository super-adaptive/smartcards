import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { stripRegistry } from '../../shared/boardTypes/fixture';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import type { CanvasCommand, CanvasDoc } from '../../shared/canvas';
import { createBoard, EMPTY_FILTER } from '../../shared/defaults';
import { asAgentSelf, asPerson } from '../../shared/testing';
import type { ChangeEntry, SavedView } from '../../shared/types';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { BoardStore } from '../store';
import {
  makeConnection,
  makeOrgDraft,
  makePersonalView,
  makeSession,
  makeTemplate,
  makeToken,
  makeUser,
} from './accounts-contract';
import { linkBoards, linkSteps, makeCanvas } from './canvas-contract';
import { boardWrite, cardWrite, createCard, opts, releasedStoryMap, seeded } from './contract';
import { FileBackend } from './file';
import { MigrationError, migrateStorage } from './migrate';
import { SqliteBackend } from './sqlite';

describe('migrateStorage', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sab-migrate-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const files = (name: string) => new FileBackend(join(dir, name));
  const sqlite = (name: string) => new SqliteBackend(join(dir, `${name}.db`));

  /** Boards `b1` (with a finished check-in) and `b2` in a file storage. */
  async function populate() {
    const store = await BoardStore.open(files('src'), opts());
    await seeded(store, 'b1');
    await store.apply('b1', createCard('c1'), asPerson);
    await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } }, asPerson);
    await store.apply('b1', { type: 'checkIn.end' }, asPerson);
    await seeded(store, 'b2');
    await store.close();
  }

  /** Canvas `ops` (renamed to `rename`) with board `b2` on it, plus board `b1` on the default canvas. */
  async function populateCanvases(backend: FileBackend | SqliteBackend, rename = 'Operations') {
    const store = await BoardStore.open(backend, opts());
    await store.canvases.create('ops', 'Ops', 'The ops canvas', asPerson);
    await store.canvases.apply('ops', { type: 'canvas.update', patch: { name: rename } }, asPerson);
    await seeded(store, 'b1');
    await store.create('b2', 'On ops', { canvasId: 'ops' });
    await store.close();
  }

  const canvasDump = async (backend: FileBackend | SqliteBackend) => {
    await backend.open();
    const all = await backend.openCanvases();
    await backend.close();
    return all;
  };

  /** Everything a backend holds, as a migration sees it. */
  async function dump(backend: FileBackend | SqliteBackend) {
    const boards = await backend.open();
    const all = [];
    for (const b of boards) all.push({ ...b, snapshots: await backend.listSnapshots(b.board.id) });
    await backend.close();
    return all;
  }

  test('file to sqlite to file gives identical boards, changes and snapshots', async () => {
    await populate();
    const before = await dump(files('src'));
    expect(before.map((b) => b.board.id)).toEqual(['b1', 'b2']);
    expect(before[0]!.snapshots).toHaveLength(1);

    expect((await migrateStorage(files('src'), sqlite('mid'))).copied).toEqual(['b1', 'b2']);
    expect((await migrateStorage(sqlite('mid'), files('end'))).copied).toEqual(['b1', 'b2']);

    expect(await dump(sqlite('mid'))).toEqual(before);
    expect(await dump(files('end'))).toEqual(before);
  });

  test('refuses when the target holds any board with a source id, before copying anything', async () => {
    await populate();
    const store = await BoardStore.open(sqlite('mid'), opts());
    await store.create('b2', 'Already here');
    await store.close();

    const err = await migrateStorage(files('src'), sqlite('mid')).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationError);
    expect(err.message).toContain('b2');
    expect(err.copied).toEqual([]);
    expect(err.failed).toEqual(['b2']);
    expect((await dump(sqlite('mid'))).map((b) => b.board.id)).toEqual(['b2']);
  });

  test('a failure part way reports what was copied and leaves no partial board', async () => {
    await populate();
    const target = sqlite('mid');
    const real = target.importBoard.bind(target);
    target.importBoard = async (data) => {
      if (data.board.id === 'b2') throw new Error('disk on fire');
      return real(data);
    };

    const err = await migrateStorage(files('src'), target).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationError);
    expect(err.copied).toEqual(['b1']);
    expect(err.failed).toEqual(['b2']);
    expect(err.message).toContain('disk on fire');
    expect(err.message).toContain('--skip-existing');
    expect((await dump(sqlite('mid'))).map((b) => b.board.id)).toEqual(['b1']);
  });

  test('re-running with skipExisting copies only the rest', async () => {
    await populate();
    const store = await BoardStore.open(sqlite('mid'), opts());
    await store.create('b1', 'Already here');
    await store.close();

    const result = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
    expect(result).toEqual({
      copied: ['b2'],
      skipped: ['b1'],
      accounts: 'none',
      canvases: { copied: [], skipped: [] },
    });
    const after = await dump(sqlite('mid'));
    expect(after.map((b) => b.board.id)).toEqual(['b1', 'b2']);
    expect(after[0]!.board.title).toBe('Already here');
  });

  describe('canvases', () => {
    test('canvases are copied with their logs', async () => {
      await populateCanvases(files('src'));
      const before = await canvasDump(files('src'));
      expect(before.map((c) => c.doc.id)).toEqual(['ops']);
      expect(before[0]!.changes).toHaveLength(1);

      const result = await migrateStorage(files('src'), sqlite('mid'));
      expect(result.canvases).toEqual({ copied: ['ops'], skipped: [] });
      expect((await migrateStorage(sqlite('mid'), files('end'))).canvases.copied).toEqual(['ops']);

      const after = await canvasDump(files('end'));
      expect(after).toEqual(before);
      expect(after[0]!.doc.name).toBe('Operations');
      expect(after[0]!.changes).toHaveLength(1);
      const store = await BoardStore.open(files('end'), opts());
      expect(store.get('b2').canvasId).toBe('ops');
      await store.close();
    });

    // Characterisation: areas ride in the canvas doc and its log, which migrate-storage already copies whole.
    test('migrate-storage copies areas and their log', async () => {
      const store = await BoardStore.open(files('src'), opts());
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.createBoard('ops', 'b1', 'One', asPerson);
      await store.canvases.createBoard('ops', 'b2', 'Two', asPerson);
      const area = { id: 'ar', title: 'Payments', icon: 'Users', x: 0, y: 0, width: 1900, height: 1100 };
      await store.canvases.apply('ops', { type: 'area.add', area, boardIds: ['b1', 'b2'] }, asPerson);
      await store.close();
      const before = await canvasDump(files('src'));
      expect(before[0]!.doc.areas.map((a) => a.id)).toEqual(['ar']);
      expect(before[0]!.changes.map((e) => e.command.type)).toEqual([
        'canvas.placeBoard',
        'canvas.placeBoard',
        'area.add',
      ]);

      const result = await migrateStorage(files('src'), sqlite('mid'));
      expect(result.canvases).toEqual({ copied: ['ops'], skipped: [] });
      expect(await canvasDump(sqlite('mid'))).toEqual(before);

      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.canvases).toEqual({ copied: [], skipped: ['ops'] });
      expect(await canvasDump(sqlite('mid'))).toEqual(before);
    });

    test('pre-stage-4 data copies no canvas', async () => {
      await populate();
      const result = await migrateStorage(files('src'), sqlite('mid'));
      expect(result.canvases).toEqual({ copied: [], skipped: [] });
      const store = await BoardStore.open(sqlite('mid'), opts());
      const listed = store.canvases.list().find((c) => c.id === 'default');
      expect(listed?.version).toBe(0);
      await store.close();
    });

    test('a rerun copies nothing new', async () => {
      await populateCanvases(files('src'));
      await migrateStorage(files('src'), sqlite('mid'));
      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.canvases).toEqual({ copied: [], skipped: ['ops'] });
      const after = await canvasDump(sqlite('mid'));
      expect(after.map((c) => c.doc.id)).toEqual(['ops']);
      expect(after[0]!.changes).toHaveLength(1);
    });

    test('migrate-storage copies stage-1 saved views and the target migrates on open', async () => {
      const view = (id: string): SavedView => ({ id, name: id, filter: { ...EMPTY_FILTER }, viewport: 'close' });
      // Stage-1 data, stored through the backend itself: b1 from before stage 4 (no canvas stored), b2 on canvas ops.
      const source = files('src');
      await source.open();
      await source.createCanvas(makeCanvas('ops'));
      const b1 = createBoard('b1', 'One');
      b1.views = [view('sv-a'), view('sv-b')];
      const b2 = createBoard('b2', 'Two');
      b2.canvasId = 'ops';
      b2.views = [view('sv-c')];
      await source.createBoard(b1);
      await source.createBoard(b2);
      await source.close();

      expect((await migrateStorage(files('src'), sqlite('mid'))).copied).toEqual(['b1', 'b2']);
      const copied = await dump(sqlite('mid'));
      expect(copied.map((b) => b.board.views)).toEqual([b1.views, b2.views]);
      expect((await canvasDump(sqlite('mid'))).map((c) => [c.doc.id, c.doc.views])).toEqual([['ops', []]]);

      const store = await BoardStore.open(sqlite('mid'), opts());
      try {
        expect(store.canvases.get('default').views.map((v) => v.id)).toEqual(['b1.sv-a', 'b1.sv-b']);
        expect(store.canvases.get('ops').views.map((v) => [v.id, v.createdBy.by])).toEqual([
          ['b2.sv-c', MIGRATION_ACTOR],
        ]);
        expect([store.get('b1').views, store.get('b2').views]).toEqual([[], []]);
      } finally {
        await store.close();
      }
      const opened = { boards: await dump(sqlite('mid')), canvases: await canvasDump(sqlite('mid')) };
      expect(opened.canvases.map((c) => c.doc.id)).toEqual(['default', 'ops']);

      const err = await migrateStorage(files('src'), sqlite('mid')).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.copied).toEqual([]);
      const skipped = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(skipped.copied).toEqual([]);
      expect({ boards: await dump(sqlite('mid')), canvases: await canvasDump(sqlite('mid')) }).toEqual(opened);
    });

    test("an identical target canvas isn't a clash", async () => {
      await populateCanvases(files('src'));
      await migrateStorage(files('src'), sqlite('mid'));
      // Boards are skipped, so the board clash needs skipExisting; the canvas must not refuse on its own.
      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.canvases.skipped).toEqual(['ops']);
      // Without skipExisting only the boards refuse, never ops.
      const err = await migrateStorage(files('src'), sqlite('mid')).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.message).not.toContain('canvas "ops"');
    });

    test('migrate-storage copies pre-3b groups, access and owners as the legacy fields, and a rerun copies nothing', async () => {
      // A source as PR 5 stored it: the canvas's `groups` and `access`, the board's owning `clusterId`.
      const userId = makeUser(1).id;
      const groups = [
        { id: 'default', name: 'Default group', parentId: null, members: [] },
        { id: 'org', name: 'Organisation', parentId: null, members: [] },
        { id: 'team', name: 'Team', parentId: 'org', members: [{ userId, role: 'admin' }] },
      ];
      const access = [{ userId: makeUser(2).id, grantedBy: null }];
      const source = files('src');
      await source.open();
      // A member account the role migration leaves alone, so the lists may name it.
      await source.accounts.putUser(makeUser(1, { role: 'editor', orgAdmin: false }));
      await source.createCanvas({ ...makeCanvas('ops', 'Ops'), groups, access } as unknown as CanvasDoc);
      await source.createBoard({ ...createBoard('b1', 'One'), canvasId: 'ops', clusterId: 'team' } as never);
      await source.close();
      const canvasesBefore = await canvasDump(files('src'));
      const boardsBefore = await dump(files('src'));
      expect(canvasesBefore[0]!.doc.legacyGroups).toEqual(groups);
      expect(canvasesBefore[0]!.doc.legacyAccess).toEqual(access);
      expect(boardsBefore[0]!.board.legacyClusterId).toBe('team');

      const first = await migrateStorage(files('src'), sqlite('mid'));
      expect(first).toEqual({
        copied: ['b1'],
        skipped: [],
        accounts: 'copied',
        canvases: { copied: ['ops'], skipped: [] },
      });
      expect(await canvasDump(sqlite('mid'))).toEqual(canvasesBefore);
      expect(await dump(sqlite('mid'))).toEqual(boardsBefore);

      // Boards that exist clash without skipExisting; with it the rerun copies nothing and the target is untouched.
      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again).toEqual({
        copied: [],
        skipped: ['b1'],
        accounts: 'identical',
        canvases: { copied: [], skipped: ['ops'] },
      });
      expect(await canvasDump(sqlite('mid'))).toEqual(canvasesBefore);
      expect(await dump(sqlite('mid'))).toEqual(boardsBefore);

      // The target opens and migrates as the source would have: the team's ADMIN is the board's admin.
      const onTarget = await BoardStore.open(sqlite('mid'), opts());
      try {
        expect(onTarget.get('b1').access?.admins).toEqual([userId]);
        expect('legacyClusterId' in onTarget.get('b1')).toBe(false);
        expect(Object.keys(onTarget.canvases.get('ops')).filter((k) => k.startsWith('legacy'))).toEqual([]);
      } finally {
        await onTarget.close();
      }
    });

    test('a PR 3 source without groups migrates and reruns', async () => {
      const source = files('src');
      await source.open();
      await source.createCanvas(makeCanvas('ops', 'Ops'));
      await source.createBoard({ ...createBoard('b1', 'One'), canvasId: 'ops' });
      await source.close();

      const first = await migrateStorage(files('src'), sqlite('mid'));
      expect(first.copied).toEqual(['b1']);
      expect(first.canvases).toEqual({ copied: ['ops'], skipped: [] });
      const [canvas] = await canvasDump(sqlite('mid'));
      expect(Object.keys(canvas!.doc).filter((k) => k.startsWith('legacy'))).toEqual([]);
      expect(canvas!.changes).toEqual([]);
      const [board] = await dump(sqlite('mid'));
      expect('legacyClusterId' in board!.board).toBe(false);
      expect(await canvasDump(sqlite('mid'))).toEqual(await canvasDump(files('src')));
      const onTarget = await BoardStore.open(sqlite('mid'), opts());
      expect(onTarget.list().map((b) => b.id)).toEqual(['b1']);
      await onTarget.close();

      const before = { canvases: await canvasDump(sqlite('mid')), boards: await dump(sqlite('mid')) };
      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.copied).toEqual([]);
      expect(again.skipped).toEqual(['b1']);
      expect(again.canvases).toEqual({ copied: [], skipped: ['ops'] });
      expect({ canvases: await canvasDump(sqlite('mid')), boards: await dump(sqlite('mid')) }).toEqual(before);
    });

    test('a canvas import that fails leaves a target that still opens, with no board on a missing canvas', async () => {
      await populateCanvases(files('src'));
      const target = sqlite('mid');
      const real = target.importCanvas.bind(target);
      target.importCanvas = async (data) => {
        if (data.doc.id === 'ops') throw new Error('disk on fire');
        return real(data);
      };
      const err = await migrateStorage(files('src'), target).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.failed).toEqual(['ops']);
      expect(err.message).toContain('disk on fire');
      expect(err.message).toContain('canvases');

      const store = await BoardStore.open(sqlite('mid'), opts());
      expect(store.list().map((b) => b.id)).not.toContain('b2');
      expect(store.canvases.list().map((c) => c.id)).not.toContain('ops');
      await store.close();
    });

    test('a differing target canvas refuses before anything is copied', async () => {
      await populateCanvases(files('src'));
      const target = sqlite('mid');
      await target.open();
      await target.importCanvas({
        doc: { ...(await canvasDump(files('src')))[0]!.doc, name: 'Other', version: 0 },
        changes: [],
      });
      await target.close();
      const err = await migrateStorage(files('src'), sqlite('mid')).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.message).toContain('canvas "ops"');
      expect(err.copied).toEqual([]);
      expect(err.failed).toEqual(['ops']);
      expect(await dump(sqlite('mid'))).toEqual([]);
    });
  });

  describe('links', () => {
    // Characterisation: links and their steps ride in the canvas doc and its log, which migrate-storage copies whole.
    test('links are copied with their canvas and a rerun is identical', async () => {
      const store = await BoardStore.open(files('src'), opts());
      await linkBoards(store);
      await linkSteps(store);
      await store.close();
      const before = await canvasDump(files('src'));
      expect(before[0]!.doc.links.map((l) => [l.id, l.state])).toEqual([['l1', 'active']]);

      await migrateStorage(files('src'), sqlite('mid'));
      expect(await canvasDump(sqlite('mid'))).toEqual(before);
      await migrateStorage(sqlite('mid'), files('back'));
      expect(await canvasDump(files('back'))).toEqual(before);

      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.canvases).toEqual({ copied: [], skipped: ['ops'] });
      expect(await canvasDump(sqlite('mid'))).toEqual(before);
    });
  });

  test('lane widgets are copied with their board and log, and a rerun is identical', async () => {
    const store = await BoardStore.open(files('src'), opts());
    await seeded(store, 'b1');
    const lane = store.get('b1').lanes[0]!.id;
    await store.apply('b1', { type: 'widget.add', widget: { id: 'w1', laneId: lane, kind: 'statusCounts' } }, asPerson);
    await store.close();
    const before = await dump(files('src'));
    expect(before.find((b) => b.board.id === 'b1')!.board.widgets).toHaveLength(1);
    await migrateStorage(files('src'), sqlite('mid'));
    expect(await dump(sqlite('mid'))).toEqual(before);
    await migrateStorage(sqlite('mid'), files('back'));
    expect(await dump(files('back'))).toEqual(before);
  });

  describe('clones', () => {
    // Characterisation: a clone and its reference entry are board data and log lines, which migrate-storage copies whole.
    test('clones and reference entries are copied and a rerun is identical', async () => {
      const source = files('src');
      await source.open();
      const lane = { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane' } } as const;
      const ctx = {
        boardTypes: BUILT_IN_BOARD_TYPES,
        cloneSource: () => ({ boardType: 'main', card: 'card' }) as const,
      };
      const own = boardWrite(createBoard('own', 'Own'), lane);
      const host = boardWrite(createBoard('host', 'Host'), lane);
      for (const [id, w] of [
        ['own', own],
        ['host', host],
      ] as const) {
        await source.createBoard(createBoard(id, id));
        await source.commit(id, w.write.change as ChangeEntry, w.board);
      }
      const card = cardWrite(own.board, 'c1');
      const add = boardWrite(
        host.board,
        { type: 'clone.add', clone: { id: 'k1', of: { boardId: 'own', cardId: 'c1' }, laneId: 'lane-a' } },
        asAgentSelf,
        false,
        ctx,
      );
      const noted = boardWrite(
        add.board,
        { type: 'clone.noted', owner: { boardId: 'own', seq: 2, command: 'card.create' }, cloneIds: ['k1'] },
        asAgentSelf,
        false,
        { ...ctx, serverNote: true },
      );
      await source.commit('host', add.write.change as ChangeEntry, add.board);
      await source.commitMany([card.write, noted.write]);
      await source.close();
      const before = await dump(files('src'));
      expect(before.find((b) => b.board.id === 'host')!.board.clones).toHaveLength(1);
      expect(before.find((b) => b.board.id === 'host')!.changes.map((c) => c.command.type)).toEqual([
        'lane.create',
        'clone.add',
        'clone.noted',
      ]);

      await migrateStorage(files('src'), sqlite('mid'));
      expect(await dump(sqlite('mid'))).toEqual(before);
      await migrateStorage(sqlite('mid'), files('back'));
      expect(await dump(files('back'))).toEqual(before);

      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.copied).toEqual([]);
      expect(again.skipped).toEqual(['host', 'own']);
      expect(await dump(sqlite('mid'))).toEqual(before);
    });
  });

  describe('accounts', () => {
    /** Three stage-2 users (an admin, a disabled editor, a viewer), a token each way, a role change and a session. */
    async function withAccounts(backend: FileBackend | SqliteBackend) {
      await backend.open();
      const { accounts } = backend;
      await accounts.putUser(makeUser(1, { role: 'admin' }));
      await accounts.putUser(makeUser(2, { role: 'editor', disabled: true }));
      await accounts.putUser(makeUser(3, { role: 'viewer' }));
      await accounts.putToken(makeToken(1, makeUser(2).id, { revokedAt: '2026-10-31T07:02:12.529Z' }));
      await accounts.appendOrgLog(makeOrgDraft(1, makeUser(2).id));
      await accounts.writePolicies(
        { createCanvas: 'members', createBoard: 'canvasAdmins' },
        makeOrgDraft(2, makeUser(1).id),
      );
      await accounts.putSession(makeSession(1, makeUser(1).id));
      const data = await accounts.exportAll();
      await backend.close();
      return data;
    }
    const exported = async (backend: FileBackend | SqliteBackend) => {
      await backend.open();
      const data = await backend.accounts.exportAll();
      const session = await backend.accounts.getSession('hash-session-1');
      await backend.close();
      return { data, session };
    };

    test('users, roles, token hashes, the organisation log and the policies are copied, sessions are not', async () => {
      await populate();
      const before = await withAccounts(files('src'));
      expect(before.users).toHaveLength(3);
      expect(before.orgLog).toHaveLength(2);
      expect(before.policies).toEqual({ createCanvas: 'members', createBoard: 'canvasAdmins' });

      expect((await migrateStorage(files('src'), sqlite('mid'))).accounts).toBe('copied');
      expect(await exported(sqlite('mid'))).toEqual({ data: before, session: null });
      expect((await migrateStorage(sqlite('mid'), files('end'))).accounts).toBe('copied');
      expect(await exported(files('end'))).toEqual({ data: before, session: null });
    });

    test('migrate-storage copies personal views and a rerun is identical', async () => {
      await populate();
      const source = files('src');
      await source.open();
      await source.accounts.putUser(makeUser(1, { role: 'admin' }));
      await source.accounts.putUser(makeUser(2));
      await source.accounts.putView(makePersonalView(1, makeUser(1).id));
      await source.accounts.putView(makePersonalView(2, makeUser(2).id, { canvasId: 'ops' }));
      const before = await source.accounts.exportAll();
      await source.close();
      expect(before.views).toHaveLength(2);

      expect((await migrateStorage(files('src'), sqlite('mid'))).accounts).toBe('copied');
      expect((await exported(sqlite('mid'))).data).toEqual(before);
      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again.accounts).toBe('identical');
      expect((await migrateStorage(sqlite('mid'), files('end'))).accounts).toBe('copied');
      expect((await exported(files('end'))).data).toEqual(before);
    });

    test('migrate-storage copies tracker connections, secrets included, and a rerun is identical', async () => {
      await populate();
      const source = files('src');
      await source.open();
      await source.accounts.putUser(makeUser(1, { role: 'admin' }));
      const connection = makeConnection('b1');
      await source.accounts.putTrackerConnection(connection, {
        at: connection.updatedAt,
        actor: { kind: 'person', personId: makeUser(1).id },
        event: { type: 'tracker.set', boardId: 'b1', provider: 'github', target: 'acme/web', secret: 'set' },
      });
      const before = await source.accounts.exportAll();
      await source.close();
      expect(before.trackers).toEqual([connection]);

      expect((await migrateStorage(files('src'), sqlite('mid'))).accounts).toBe('copied');
      expect((await exported(sqlite('mid'))).data).toEqual(before);
      expect((await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true })).accounts).toBe('identical');
      expect((await migrateStorage(sqlite('mid'), files('end'))).accounts).toBe('copied');
      expect((await exported(files('end'))).data).toEqual(before);
    });

    test('migrate-storage copies board templates and a rerun is identical', async () => {
      await populate();
      const source = files('src');
      await source.open();
      await source.accounts.putUser(makeUser(1, { role: 'admin' }));
      const template = makeTemplate('t1');
      await source.accounts.putTemplate(template, {
        at: '2026-11-16T09:00:00.000Z',
        actor: { kind: 'person', personId: makeUser(1).id },
        event: { type: 'template.set', templateId: 't1', name: template.name, version: 1 },
      });
      const before = await source.accounts.exportAll();
      await source.close();
      expect(before.templates).toEqual([template]);

      expect((await migrateStorage(files('src'), sqlite('mid'))).accounts).toBe('copied');
      expect((await exported(sqlite('mid'))).data).toEqual(before);
      expect((await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true })).accounts).toBe('identical');
      expect((await migrateStorage(sqlite('mid'), files('end'))).accounts).toBe('copied');
      expect((await exported(files('end'))).data).toEqual(before);
    });

    test('a target whose personal views differ is refused and nothing is copied', async () => {
      await populate();
      const source = files('src');
      await source.open();
      await source.accounts.putUser(makeUser(1, { role: 'admin' }));
      await source.accounts.putView(makePersonalView(1, makeUser(1).id));
      await source.close();
      await migrateStorage(files('src'), sqlite('mid'));
      const target = sqlite('mid');
      await target.open();
      await target.accounts.putView(makePersonalView(2, makeUser(1).id));
      await target.close();
      const viewsOf = async () => (await exported(sqlite('mid'))).data.views;
      const present = await viewsOf();

      // The boards are there already, so the rerun needs skipExisting to get as far as the accounts.
      const err = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true }).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.message).toMatch(/already has 1 user\(s\)/);
      expect(err.copied).toEqual([]);
      expect(await viewsOf()).toEqual(present);
    });

    test('a source without users reports none', async () => {
      await populate();
      expect((await migrateStorage(files('src'), sqlite('mid'))).accounts).toBe('none');
    });

    test('a target with other users is refused before anything is copied, even with skipExisting', async () => {
      await populate();
      await withAccounts(files('src'));
      const target = sqlite('mid');
      await target.open();
      await target.accounts.putUser(makeUser(9, { role: 'admin' }));
      await target.close();

      for (const skipExisting of [false, true]) {
        const err = await migrateStorage(files('src'), sqlite('mid'), { skipExisting }).catch((e) => e);
        expect(err).toBeInstanceOf(MigrationError);
        expect(err.message).toMatch(/already has 1 user\(s\)/);
        expect(err.copied).toEqual([]);
      }
      const after = await dump(sqlite('mid'));
      expect(after).toEqual([]);
      expect((await exported(sqlite('mid'))).data.users.map((u) => u.id)).toEqual([makeUser(9).id]);
    });

    test('a target that already holds exactly the same accounts is a no-op, so a re-run works', async () => {
      await populate();
      const before = await withAccounts(files('src'));
      await migrateStorage(files('src'), sqlite('mid'));
      const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
      expect(again).toEqual({
        copied: [],
        skipped: ['b1', 'b2'],
        accounts: 'identical',
        canvases: { copied: [], skipped: [] },
      });
      expect((await exported(sqlite('mid'))).data).toEqual(before);
    });

    test('migrate-storage copies pre-PR-5 accounts and a rerun copies nothing', async () => {
      await populate();
      const before = await withAccounts(files('src'));
      expect(before.users.every((u) => u.orgAdmin === undefined)).toBe(true);
      expect((await migrateStorage(files('src'), sqlite('mid'))).accounts).toBe('copied');
      const copied = (await exported(sqlite('mid'))).data;
      expect(copied).toEqual(before);
      expect(copied.users.every((u) => !('superadmin' in u))).toBe(true);
      expect((await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true })).accounts).toBe('identical');
      expect((await exported(sqlite('mid'))).data).toEqual(before);
    });

    test('the opened target has the access', async () => {
      await populate();
      await withAccounts(files('src'));
      await migrateStorage(files('src'), sqlite('mid'));
      const store = await BoardStore.open(sqlite('mid'), opts());
      try {
        expect(await store.accounts.getUser(makeUser(1).id)).toMatchObject({ role: 'admin', orgAdmin: true });
        expect(await store.accounts.getUser(makeUser(2).id)).toMatchObject({ orgAdmin: false, disabled: true });
        // Phase 3b: a stage-2 editor gets nothing (members edit open boards) and a stage-2 viewer is a viewer account.
        // No group data was ever stored, so the group migration leaves the canvases alone (Ruling F-b).
        expect(Object.keys(store.canvases.get('default')).filter((k) => k.startsWith('legacy'))).toEqual([]);
        expect(await store.accounts.getUser(makeUser(3).id)).toMatchObject({
          role: 'viewer',
          orgAdmin: false,
          kind: 'viewer',
        });
        expect(store.canvases.get('default').admins).toEqual([]);
        expect(store.canvases.changes('default')).toEqual([]);
      } finally {
        await store.close();
      }
    });

    test('a rerun after the target was opened is refused and copies nothing', async () => {
      await populate();
      await withAccounts(files('src'));
      await migrateStorage(files('src'), sqlite('mid'));
      await (await BoardStore.open(sqlite('mid'), opts())).close();
      const opened = await exported(sqlite('mid'));
      const canvases = await canvasDump(sqlite('mid'));

      const err = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true }).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.message).toMatch(/user\(s\) that differ/);
      expect(err.copied).toEqual([]);
      expect(await exported(sqlite('mid'))).toEqual(opened);
      expect(await canvasDump(sqlite('mid'))).toEqual(canvases);
    });

    test('a failing account import reports what was copied and leaves no accounts behind', async () => {
      await populate();
      await withAccounts(files('src'));
      const target = sqlite('mid');
      target.accounts.importAll = async () => {
        throw new Error('disk on fire');
      };
      const err = await migrateStorage(files('src'), target).catch((e) => e);
      expect(err).toBeInstanceOf(MigrationError);
      expect(err.message).toContain('accounts');
      expect(err.message).toContain('disk on fire');
      expect(err.copied).toEqual(['b1', 'b2']);
      expect((await exported(sqlite('mid'))).data.users).toEqual([]);
    });
  });

  test('both locks are taken: a source with a running store refuses', async () => {
    await populate();
    const running = await BoardStore.open(sqlite('mid'), opts());
    await expect(migrateStorage(sqlite('mid'), files('end'))).rejects.toThrow(/already open/);
    await expect(migrateStorage(files('src'), sqlite('mid'))).rejects.toThrow(/already open/);
    await running.close();
    // The refused attempts released what they had taken.
    expect((await migrateStorage(files('src'), sqlite('mid'))).copied).toEqual(['b1', 'b2']);
  });
});

describe('migrateStorage board types', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sab-migrate-types-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('migrate-storage copies type verbatim', async () => {
    const strip = { ...opts(), boardTypes: stripRegistry };
    const source = await BoardStore.open(new FileBackend(join(dir, 'src')), strip);
    await source.create('strip', 'Strip', { type: 'test-strip' });
    await source.create('plain', 'Plain');
    const before = source.get('strip');
    await source.close();

    await migrateStorage(new FileBackend(join(dir, 'src')), new SqliteBackend(join(dir, 'end.db')));
    const target = await BoardStore.open(new SqliteBackend(join(dir, 'end.db')), strip);
    expect(target.get('strip').type).toBe('test-strip');
    expect(target.get('strip')).toEqual(before);
    expect('type' in target.get('plain')).toBe(false);
    await target.close();
  });
});

describe('migrateStorage story maps', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sab-migrate-maps-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('story maps and their entries are copied and a rerun is identical', async () => {
    const source = await BoardStore.open(new FileBackend(join(dir, 'src')), opts());
    await releasedStoryMap(source);
    const before = { map: source.get('map'), main: source.get('b1') };
    const logs = { map: source.changes('map'), main: source.changes('b1') };
    await source.close();

    const first = await migrateStorage(new FileBackend(join(dir, 'src')), new SqliteBackend(join(dir, 'end.db')));
    expect(first.copied.sort()).toEqual(['b1', 'map']);
    const target = await BoardStore.open(new SqliteBackend(join(dir, 'end.db')), opts());
    expect({ map: target.get('map'), main: target.get('b1') }).toEqual(before);
    expect({ map: target.changes('map'), main: target.changes('b1') }).toEqual(logs);
    expect(target.storyMapsOf('b1')).toEqual(['map']);
    await target.close();

    // A rerun skips what is there and leaves it identical.
    const again = await migrateStorage(new FileBackend(join(dir, 'src')), new SqliteBackend(join(dir, 'end.db')), {
      skipExisting: true,
    });
    expect(again.copied).toEqual([]);
    const reopened = await BoardStore.open(new SqliteBackend(join(dir, 'end.db')), opts());
    expect({ map: reopened.get('map'), main: reopened.get('b1') }).toEqual(before);
    expect({ map: reopened.changes('map'), main: reopened.changes('b1') }).toEqual(logs);
    await reopened.close();
  });
});

describe('migrateStorage view levels', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sab-migrate-level-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const files = (name: string) => new FileBackend(join(dir, name));
  const sqlite = (name: string) => new SqliteBackend(join(dir, `${name}.db`));
  const exported = async (backend: FileBackend | SqliteBackend) => {
    await backend.open();
    const data = await backend.accounts.exportAll();
    const canvases = await backend.openCanvases();
    await backend.close();
    return { data, canvases };
  };

  test("migrate-storage copies a view's level", async () => {
    const source = await BoardStore.open(files('src'), opts());
    await source.canvases.create('lvl', 'Levels', '', asPerson);
    const view = { name: 'Depts', target: { kind: 'viewport', x: 0, y: 0, zoom: 1 }, scope: { kind: 'canvas' } };
    await source.canvases.apply(
      'lvl',
      { type: 'view.add', view: { ...view, id: 'sv1', level: { kind: 'rollUp', depth: 1 } } } as CanvasCommand,
      asPerson,
    );
    await source.canvases.apply('lvl', { type: 'view.add', view: { ...view, id: 'sv2' } } as CanvasCommand, asPerson);
    await source.accounts.putUser(makeUser(1, { role: 'admin' }));
    await source.accounts.putView(
      makePersonalView(1, makeUser(1).id, { canvasId: 'lvl', level: { kind: 'rollUp', depth: 3 } }),
    );
    await source.accounts.putView(makePersonalView(2, makeUser(1).id, { canvasId: 'lvl', level: { kind: 'boards' } }));
    await source.accounts.putView(makePersonalView(3, makeUser(1).id, { canvasId: 'lvl' }));
    await source.close();
    const before = await exported(files('src'));
    expect(before.data.views.map((v) => v.level)).toEqual([
      { kind: 'rollUp', depth: 3 },
      { kind: 'boards' },
      undefined,
    ]);
    expect(before.canvases[0]!.doc.views.map((v) => v.level)).toEqual([{ kind: 'rollUp', depth: 1 }, undefined]);

    await migrateStorage(files('src'), sqlite('mid'));
    expect(await exported(sqlite('mid'))).toEqual(before);
    await migrateStorage(sqlite('mid'), files('end'));
    expect(await exported(files('end'))).toEqual(before);
    // A rerun is identical.
    const again = await migrateStorage(files('src'), sqlite('mid'), { skipExisting: true });
    expect(again.accounts).toBe('identical');
    expect(await exported(sqlite('mid'))).toEqual(before);
  });
});
