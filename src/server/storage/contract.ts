import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { stripRegistry } from '../../shared/boardTypes/fixture';
import { applyCanvasCommand, type CanvasChangeEntry, type CanvasDoc, createCanvasDoc } from '../../shared/canvas';
import { type ApplyContext, applyCommand, CommandError } from '../../shared/commands';
import { createBoard, EMPTY_FILTER } from '../../shared/defaults';
import { noNewId } from '../../shared/ids';
import { asAgentSelf, asPerson } from '../../shared/testing';
import type { Actor, Board, ChangeEntry, Command, SavedView } from '../../shared/types';
import { BoardStore, type StoreOptions } from '../store';
import type { DocWrite, LoadedBoard, LoadedCanvas, SnapshotWrite, StorageBackend } from './backend';

export interface BackendEnv {
  /** A new backend instance over the same storage: a reopen, or a second process. */
  backend: () => StorageBackend;
  cleanup: () => Promise<void>;
}

export interface ContractOptions {
  /**
   * Whether a second open is refused while the first is open. Defaults to true. A backend whose exclusion cannot be
   * seen from inside one process (the file backend's lock is shared and counted per process) sets this to false and
   * proves refusal in its own tests.
   */
  refusesConcurrentOpen?: boolean;
}

/** Deterministic clock (one second per call) and ids (`id-1`, `id-2`, …). */
export function opts() {
  let t = 0;
  let n = 0;
  return {
    now: () => new Date(Date.UTC(2026, 9, 28, 20, 0, t++)).toISOString(),
    newId: () => `id-${++n}`,
  };
}

/** A board with person p-dylan and lane lane-a; seq 1 and 2. */
export async function seeded(store: BoardStore, id = 'b1') {
  await store.create(id, 'Board one');
  await store.apply(
    id,
    { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
    asAgentSelf,
  );
  await store.apply(id, { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, asAgentSelf);
}

/**
 * A main board `b1` (from `seeded`) with a story map `map` that feeds it: column `ca` into `lane-a`, stories s1 and s2 above
 * the slice line and s3 below it; then the first two are released. Returns the release's change.
 */
export async function releasedStoryMap(store: BoardStore): Promise<ChangeEntry> {
  await seeded(store, 'b1');
  await store.create('map', 'Map', { type: 'story-map', mainBoardId: 'b1' });
  const steps: Command[] = [
    { type: 'storyMap.addColumn', column: { id: 'ca', name: 'Column' }, laneId: 'lane-a' },
    { type: 'storyMap.add', card: { id: 's1', title: 'S1' }, zoneId: 'ca', slot: 0 },
    { type: 'storyMap.add', card: { id: 's2', title: 'S2' }, zoneId: 'ca', slot: 1 },
    { type: 'storyMap.add', card: { id: 's3', title: 'S3' }, zoneId: 'ca', slot: 2 },
    { type: 'storyMap.setSlice', slice: 2 },
  ];
  for (const step of steps) await store.apply('map', step, asAgentSelf);
  return (await store.apply('map', { type: 'storyMap.release' }, asAgentSelf)).change;
}

/**
 * Boards `b1` (from `seeded`; cards m1 and m2, m1 blocks m2), `b2` (lane lane-b) and `b3` (lane lane-c, a clone of
 * b1/m1), all on the default canvas; then m1 moves to b2, so the move writes all three boards and the canvas (the
 * relation becomes a link). Returns the move's change.
 */
export async function movedCard(store: BoardStore): Promise<ChangeEntry> {
  await seeded(store, 'b1');
  await store.create('b2', 'Board two');
  await store.apply('b2', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } }, asAgentSelf);
  await store.create('b3', 'Board three');
  await store.apply('b3', { type: 'lane.create', lane: { id: 'lane-c', title: 'Lane C' } }, asAgentSelf);
  for (const step of [
    createCard('m1'),
    createCard('m2'),
    { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'm1', to: 'm2' } },
  ] as Command[]) {
    await store.apply('b1', step, asAgentSelf);
  }
  await store.apply(
    'b3',
    { type: 'clone.add', clone: { id: 'k1', of: { boardId: 'b1', cardId: 'm1' }, laneId: 'lane-c' } },
    asAgentSelf,
  );
  const move: Command = {
    type: 'card.moveToBoard',
    to: 'b2',
    places: [{ cardId: 'm1', laneId: 'lane-b', zoneId: null, x: 20, y: 20 }],
  };
  return (await store.apply('b1', move, asAgentSelf)).change;
}

export const createCard = (id: string, title = id): Command => ({
  type: 'card.create',
  card: { id, laneId: 'lane-a', title },
});

/** The next write on `board` (at its version + 1) for `commitMany`, built with the real domain logic; `board` is the state after it. */
export function boardWrite(
  board: Board,
  command: Command,
  actor: Actor = asAgentSelf,
  snapshot = false,
  extra: Partial<ApplyContext> = {},
) {
  const seq = board.version + 1;
  const at = `2026-11-09T10:00:${String(seq % 60).padStart(2, '0')}.000Z`;
  const r = applyCommand(board, command, { actor, now: at, newId: noNewId, ...extra });
  const state: Board = { ...r.board, version: seq };
  const change: ChangeEntry = {
    seq,
    at,
    actor,
    checkInId: r.resolved.type === 'checkIn.end' ? 'ci1' : null,
    command: r.resolved,
    inverse: r.inverse,
    cardIds: r.cardIds,
  };
  const write: DocWrite = {
    kind: 'board',
    id: board.id,
    change,
    state,
    ...(snapshot ? { snapshot: { checkInId: 'ci1', board: state } } : {}),
  };
  return { write, board: state };
}

/** A card created on `board`: its next `commitMany` write. */
export const cardWrite = (board: Board, id: string) =>
  boardWrite(board, { type: 'card.create', card: { id, laneId: 'lane-a', title: id } });

/** A canvas at version 0, and the write that renames it. */
export const newCanvas = (id = 'ops') =>
  createCanvasDoc(id, 'Operations', '', { by: asPerson, at: '2026-11-05T09:00:00.000Z' });
export function canvasWrite(doc: CanvasDoc, name: string) {
  const seq = doc.version + 1;
  const at = `2026-11-09T11:00:${String(seq % 60).padStart(2, '0')}.000Z`;
  const r = applyCanvasCommand(
    doc,
    { type: 'canvas.update', patch: { name } },
    { actor: asPerson, now: at, boardCount: 0, boards: [], lanesOf: () => null, newId: noNewId },
  );
  const state: CanvasDoc = { ...r.doc, version: seq };
  const change: CanvasChangeEntry = { seq, at, actor: asPerson, command: r.resolved, inverse: r.inverse };
  return { write: { kind: 'canvas', id: doc.id, change, state } as DocWrite, doc: state };
}

export async function rejection(p: Promise<unknown>): Promise<CommandError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof CommandError) return e;
    throw e;
  }
  throw new Error('expected a rejection');
}

/** Delegates to a real backend, except that `failNextCommit` (or `failNextCanvasCommit`) makes the next commit reject without writing. */
export class FlakyBackend implements StorageBackend {
  failNextCommit = false;
  failNextCanvasCommit = false;
  constructor(private readonly inner: StorageBackend) {}
  get accounts() {
    return this.inner.accounts;
  }
  open(): Promise<LoadedBoard[]> {
    return this.inner.open();
  }
  createBoard(board: Board): Promise<void> {
    return this.inner.createBoard(board);
  }
  async commit(boardId: string, change: ChangeEntry, board: Board, snapshot?: SnapshotWrite): Promise<void> {
    if (this.failNextCommit) {
      this.failNextCommit = false;
      throw new Error('simulated commit failure');
    }
    await this.inner.commit(boardId, change, board, snapshot);
  }
  commitMany(writes: readonly DocWrite[]): Promise<void> {
    return this.inner.commitMany(writes);
  }
  readSnapshot(boardId: string, checkInId: string): Promise<Board | null> {
    return this.inner.readSnapshot(boardId, checkInId);
  }
  listSnapshots(boardId: string): Promise<SnapshotWrite[]> {
    return this.inner.listSnapshots(boardId);
  }
  importBoard(data: LoadedBoard & { snapshots: SnapshotWrite[] }): Promise<void> {
    return this.inner.importBoard(data);
  }
  openCanvases(): Promise<LoadedCanvas[]> {
    return this.inner.openCanvases();
  }
  createCanvas(doc: CanvasDoc): Promise<void> {
    return this.inner.createCanvas(doc);
  }
  async commitCanvas(canvasId: string, change: CanvasChangeEntry, doc: CanvasDoc): Promise<void> {
    if (this.failNextCanvasCommit) {
      this.failNextCanvasCommit = false;
      throw new Error('simulated commit failure');
    }
    return this.inner.commitCanvas(canvasId, change, doc);
  }
  importCanvas(data: LoadedCanvas): Promise<void> {
    return this.inner.importCanvas(data);
  }
  close(): Promise<void> {
    return this.inner.close();
  }
}

/**
 * The behaviour every storage backend must show through `BoardStore`. Each backend's test file calls this once with a
 * factory for a fresh, empty storage.
 */
export function describeBackendContract(
  name: string,
  makeBackend: () => Promise<BackendEnv>,
  { refusesConcurrentOpen = true }: ContractOptions = {},
) {
  describe(`${name} backend contract`, () => {
    let env: BackendEnv;
    let opened: BoardStore[];

    beforeEach(async () => {
      env = await makeBackend();
      opened = [];
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      for (const store of opened) await store.close();
      await env.cleanup();
    });

    /** Opens a store on a new backend instance; closed again after the test. */
    const open = async (backend: StorageBackend = env.backend(), extra: Partial<StoreOptions> = {}) => {
      const store = await BoardStore.open(backend, { ...opts(), ...extra });
      opened.push(store);
      return store;
    };
    /** Closes `store` and opens the storage again, as after a restart. */
    const reopen = async (store: BoardStore, extra: Partial<StoreOptions> = {}) => {
      const at = opened.indexOf(store);
      if (at >= 0) opened.splice(at, 1);
      await store.close();
      return open(env.backend(), extra);
    };

    describe('story maps', () => {
      test('a story map survives commit and reopen', async () => {
        let store = await open();
        const release = await releasedStoryMap(store);
        const before = { map: store.get('map'), main: store.get('b1') };
        const logs = { map: store.changes('map'), main: store.changes('b1') };
        store = await reopen(store);

        expect(store.get('map')).toEqual(before.map);
        expect(store.get('b1')).toEqual(before.main);
        expect(store.changes('map')).toEqual(logs.map);
        expect(store.changes('b1')).toEqual(logs.main);
        expect(store.list().find((b) => b.id === 'map')?.type).toBe('story-map');
        expect(store.mainBoardOf('map')).toBe('b1');
        expect(store.storyMapsOf('b1')).toEqual(['map']);
        expect(store.changes('b1').at(-1)?.command.type).toBe('card.arrive');
        // The logs and the index are whole: the release can still be undone after the restart.
        await store.apply('map', release.inverse!, asAgentSelf, { undo: true });
        expect(store.get('b1').cards.map((c) => c.id)).toEqual([]);
        expect(store.get('map').clones).toBeUndefined();
      });
    });

    describe('cross-board moves', () => {
      test('a moved card survives commit and reopen on every board and the canvas, and can still be undone', async () => {
        let store = await open();
        const moved = await movedCard(store);
        const ids = ['b1', 'b2', 'b3'];
        const boards = Object.fromEntries(ids.map((id) => [id, store.get(id)]));
        const logs = Object.fromEntries(ids.map((id) => [id, store.changes(id)]));
        const canvas = { doc: store.canvases.get('default'), log: store.canvases.changes('default') };
        store = await reopen(store);

        for (const id of ids) {
          expect(store.get(id)).toEqual(boards[id]);
          expect(store.changes(id)).toEqual(logs[id]);
        }
        expect(store.canvases.get('default')).toEqual(canvas.doc);
        expect(store.canvases.changes('default')).toEqual(canvas.log);
        expect(store.get('b1').cards.map((c) => c.id)).toEqual(['m2']);
        expect(store.get('b2').cards.map((c) => c.id)).toEqual(['m1']);
        expect(store.get('b3').clones?.[0]?.of).toEqual({ boardId: 'b2', cardId: 'm1' });
        expect(store.changes('b2').at(-1)?.command.type).toBe('card.arrive');
        expect(store.changes('b3').at(-1)?.command.type).toBe('clone.repoint');
        expect(store.canvases.changes('default').at(-1)?.command.type).toBe('link.rehome');
        expect(store.canvases.get('default').links).toHaveLength(1);
        // The logs and the clone index are whole: the move can still be undone after the restart.
        await store.apply('b1', moved.inverse!, asAgentSelf, { undo: true });
        expect(
          store
            .get('b1')
            .cards.map((c) => c.id)
            .sort(),
        ).toEqual(['m1', 'm2']);
        expect(store.get('b1').relations.map((r) => r.id)).toEqual(['r1']);
        expect(store.get('b2').cards).toEqual([]);
        expect(store.get('b3').clones?.[0]?.of).toEqual({ boardId: 'b1', cardId: 'm1' });
        expect(store.canvases.get('default').links).toEqual([]);
      });
    });

    describe('board types', () => {
      const strip = { boardTypes: stripRegistry };
      /** The board as a fresh backend instance stores it, with the store closed. */
      const stored = async (store: BoardStore, id: string) => {
        const at = opened.indexOf(store);
        if (at >= 0) opened.splice(at, 1);
        await store.close();
        const backend = env.backend();
        const boards = await backend.open();
        await backend.close();
        return boards.find((b) => b.board.id === id)!;
      };

      test('a board stored before PR 7 opens as main, twice, writing nothing', async () => {
        let store = await open();
        await seeded(store);
        store = await reopen(store);
        const first = { version: store.get('b1').version, changes: store.changes('b1').length };
        store = await reopen(store);
        expect(store.list()[0]!.type).toBe('main');
        expect({ version: store.get('b1').version, changes: store.changes('b1').length }).toEqual(first);
        expect('type' in store.get('b1')).toBe(false);
        const loaded = await stored(store, 'b1');
        expect('type' in loaded.board).toBe(false);
        expect(loaded.board.version).toBe(first.version);
        expect(loaded.changes).toHaveLength(first.changes);
      });

      test('a strip board keeps its type through commit and reopen', async () => {
        let store = await open(env.backend(), strip);
        const created = await store.create('strip', 'Strip', { type: 'test-strip' });
        expect(created.type).toBe('test-strip');
        await store.apply('strip', { type: 'lane.create', lane: { id: 'l1', title: 'Lane' } }, asAgentSelf);
        await store.apply(
          'strip',
          { type: 'card.create', card: { id: 'c1', laneId: 'l1', title: 'One' } },
          asAgentSelf,
        );
        expect(store.get('strip').type).toBe('test-strip');
        store = await reopen(store, strip);
        expect(store.get('strip').type).toBe('test-strip');
        expect(store.list()[0]!.type).toBe('test-strip');
        expect(store.get('strip').cards.map((c) => c.id)).toEqual(['c1']);
      });

      test('a stored unknown type refuses open and releases the lock', async () => {
        // On the file backend the lock is shared within one process, so only sqlite and postgres prove the release.
        const store = await open(env.backend(), strip);
        await store.create('strip', 'Strip', { type: 'test-strip' });
        await store.close();
        opened.splice(opened.indexOf(store), 1);
        await expect(BoardStore.open(env.backend(), opts())).rejects.toThrow(
          'board "strip" is of type "test-strip", which this server does not know; a newer version of Smartcards may have written it',
        );
        const again = await open(env.backend(), strip);
        expect(again.get('strip').type).toBe('test-strip');
      });

      test('create refuses an unknown type and writes nothing', async () => {
        let store = await open();
        const err = await rejection(store.create('x', 'X', { type: 'nope' }));
        expect(err).toMatchObject({ code: 'invalid', message: 'board type "nope" is not known' });
        expect(store.list()).toEqual([]);
        store = await reopen(store);
        expect(store.list()).toEqual([]);
      });

      test('create with type main stores no key', async () => {
        let store = await open();
        const board = await store.create('m', 'M', { type: 'main' });
        expect('type' in board).toBe(false);
        store = await reopen(store);
        expect('type' in store.get('m')).toBe(false);
        expect(store.list()[0]!.type).toBe('main');
      });
    });

    test('create + apply keeps the board and one change with seq 1', async () => {
      const store = await open();
      const created = await store.create('b1', 'Board one');
      expect(created.version).toBe(0);
      expect(store.changes('b1')).toEqual([]);

      const { change } = await store.apply('b1', { type: 'lane.create', lane: { title: 'Lane A' } }, asAgentSelf);
      expect(store.changes('b1')).toEqual([change]);
      expect(change).toMatchObject({ seq: 1, actor: asAgentSelf, checkInId: null, at: '2026-10-28T20:00:00.000Z' });
      expect(change.command).toEqual({
        type: 'lane.create',
        lane: { id: 'id-1', title: 'Lane A', index: 0, height: 240 },
      });
      expect(store.get('b1').version).toBe(1);
      expect(store.get('b1').lanes.map((l) => l.id)).toEqual(['id-1']);
      expect(store.list()).toEqual([
        {
          id: 'b1',
          title: 'Board one',
          type: 'main',
          canvasId: 'default',
          cards: 0,
          lanes: 1,
          version: 1,
          archived: false,
        },
      ]);
    });

    test('a config.update setting views is refused, and stored entries that set views still load', async () => {
      const MIGRATION: Actor = { kind: 'agent', agentId: 'migration', initiative: 'self' };
      const view: SavedView = { id: 'sv-a', name: 'Mine', filter: { ...EMPTY_FILTER }, viewport: 'mid' };
      // A stage-1 log: the board's views were set by a config.update, stored through the backend itself. The file
      // backend's test replays such an entry from the log.
      const at = '2026-10-28T19:00:00.000Z';
      const fresh = createBoard('b1', 'Board one');
      const setViews: Command = { type: 'config.update', patch: { views: [view] } };
      const result = applyCommand(fresh, setViews, { actor: asAgentSelf, now: at, newId: () => 'unused' });
      const entry: ChangeEntry = {
        seq: 1,
        at,
        actor: asAgentSelf,
        checkInId: null,
        command: result.resolved,
        inverse: result.inverse,
        cardIds: result.cardIds,
      };
      const backend = env.backend();
      await backend.open();
      await backend.createBoard(fresh);
      await backend.commit('b1', entry, { ...result.board, version: 1 });
      await backend.close();

      const store = await open();
      expect(store.canvases.get('default').views.map((v) => [v.id, v.target])).toEqual([
        ['b1.sv-a', { kind: 'board', id: 'b1', zoom: 'mid' }],
      ]);
      expect(store.changes('b1').map((e) => [e.command, e.actor])).toEqual([
        [setViews, asAgentSelf],
        [{ type: 'config.update', patch: { views: [] } }, MIGRATION],
      ]);
      const refused = await rejection(store.apply('b1', setViews, asAgentSelf));
      expect(refused).toMatchObject({ code: 'invalid', message: 'saved views are canvas views now: use view.add' });
      expect(store.get('b1').version).toBe(2);
      const again = await reopen(store);
      expect(again.changes('b1')).toHaveLength(2);
    });

    test('reopen returns the same board, changes and versions', async () => {
      const store = await open();
      await seeded(store);
      await store.create('b2', 'Board two');
      await store.apply('b1', createCard('c1', 'First'), asPerson);
      await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asPerson);
      const board = store.get('b1');
      const changes = store.changes('b1');
      const list = store.list();

      const reopened = await reopen(store);
      expect(reopened.get('b1')).toEqual(board);
      expect(reopened.changes('b1')).toEqual(changes);
      expect(reopened.get('b1').version).toBe(4);
      expect(reopened.get('b2').version).toBe(0);
      expect(reopened.list()).toEqual(list);
      const { change } = await reopened.apply('b1', createCard('c2'), asPerson);
      expect(change.seq).toBe(5);
    });

    test('lane widgets survive commit and reopen, and their undo still applies', async () => {
      const store = await open();
      await seeded(store);
      const lane = store.get('b1').lanes[0]!.id;
      await store.apply(
        'b1',
        { type: 'widget.add', widget: { id: 'w1', laneId: lane, kind: 'statusCounts' } },
        asPerson,
      );
      const board = store.get('b1');
      const reopened = await reopen(store);
      expect(reopened.get('b1').widgets).toEqual([{ id: 'w1', laneId: lane, kind: 'statusCounts' }]);
      expect(reopened.get('b1')).toEqual(board);
      expect(reopened.changes('b1').at(-1)!.inverse).toEqual({ type: 'widget.remove', widgetId: 'w1' });
      await reopened.apply('b1', { type: 'widget.remove', widgetId: 'w1' }, asPerson);
      expect((await reopen(reopened)).get('b1').widgets).toBeUndefined();
    });

    test('a change keeps coEditors and via across a reopen, and has no such keys without them', async () => {
      const store = await open();
      await seeded(store);
      const shared = await store.apply('b1', createCard('c1'), asPerson, {
        coEditors: [{ kind: 'person', personId: 'p2' }],
        via: 'shared-text',
      });
      const plain = await store.apply('b1', createCard('c2'), asPerson);
      expect(shared.change.coEditors).toEqual([{ kind: 'person', personId: 'p2' }]);
      expect(shared.change.via).toBe('shared-text');
      expect('coEditors' in plain.change || 'via' in plain.change).toBe(false);

      const [one, two] = (await reopen(store)).changes('b1').slice(-2);
      expect(one?.coEditors).toEqual([{ kind: 'person', personId: 'p2' }]);
      expect(one?.via).toBe('shared-text');
      expect(two && ('coEditors' in two || 'via' in two)).toBe(false);
    });

    test('a change keeps its principal across a reopen, and has no such key without one', async () => {
      const store = await open();
      await seeded(store);
      const signedIn = await store.apply('b1', createCard('c1'), asPerson, { principal: 'u-1' });
      const plain = await store.apply('b1', createCard('c2'), asPerson);
      expect(signedIn.change.principal).toBe('u-1');
      expect('principal' in plain.change).toBe(false);

      const [one, two] = (await reopen(store)).changes('b1').slice(-2);
      expect(one?.principal).toBe('u-1');
      expect(two && 'principal' in two).toBe(false);
    });

    test('a failed commit leaves memory and the log unchanged', async () => {
      const flaky = new FlakyBackend(env.backend());
      const store = await open(flaky);
      await seeded(store);
      const board = store.get('b1');
      const changes = store.changes('b1');
      const seen: unknown[] = [];
      store.subscribe('b1', (a) => seen.push(a));

      flaky.failNextCommit = true;
      await expect(store.apply('b1', createCard('c1'), asPerson)).rejects.toThrow('simulated commit failure');
      expect(store.get('b1')).toEqual(board);
      expect(store.changes('b1')).toEqual(changes);
      expect(seen).toEqual([]);

      // the seq is reused and nothing of the failed change is left behind, also after a reopen
      const { change } = await store.apply('b1', createCard('c2'), asPerson);
      expect(change.seq).toBe(3);
      const reopened = await reopen(store);
      expect(reopened.get('b1').cards.map((c) => c.id)).toEqual(['c2']);
      expect(reopened.changes('b1').map((e) => e.seq)).toEqual([1, 2, 3]);
    });

    if (refusesConcurrentOpen) {
      test('a second open while the first is open rejects', async () => {
        const first = await open();
        await expect(BoardStore.open(env.backend(), opts())).rejects.toThrow();
        await reopen(first);
      });
    }

    test('a snapshot is readable after reopen, and unknown ids give not_found', async () => {
      const store = await open();
      await seeded(store);
      await store.apply('b1', createCard('c1'), asPerson);
      const start = await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } }, asPerson);
      const checkInId = start.board.activeCheckIn!.id;
      await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asPerson);
      const end = await store.apply('b1', { type: 'checkIn.end' }, asPerson);
      await store.apply('b1', createCard('c2'), asPerson);
      expect(await store.snapshot('b1', checkInId)).toEqual(end.board);

      const reopened = await reopen(store);
      expect(await reopened.snapshot('b1', checkInId)).toEqual(end.board);
      await expect(reopened.snapshot('b1', 'other')).rejects.toThrow(CommandError);
      expect((await rejection(reopened.snapshot('b1', 'other'))).code).toBe('not_found');
      await expect(reopened.snapshot('b1', '../board')).rejects.toThrow(CommandError);
      await expect(reopened.snapshot('nope', checkInId)).rejects.toThrow(CommandError);
      expect(await env.backend().readSnapshot('b1', 'other')).toBeNull();
    });

    test('a snapshot is never overwritten', async () => {
      const backend = env.backend();
      const store = await open(backend);
      await seeded(store);
      const first = store.get('b1');
      const second: Board = { ...first, title: 'Another board' };
      const [change] = store.changes('b1');
      // Not through the store, which refuses to reuse a check-in id: the backend itself must keep the first one.
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await backend.commit('b1', { ...change!, seq: 3 }, first, { checkInId: 'ci1', board: first });
      await backend.commit('b1', { ...change!, seq: 4 }, second, { checkInId: 'ci1', board: second }).catch(() => {}); // a backend may refuse the second write or ignore it; either way the first stays
      expect(await backend.readSnapshot('b1', 'ci1')).toEqual(first);
    });

    describe('listSnapshots and importBoard', () => {
      /** A board with a finished check-in, read back from the storage as a backend hands it to a migration. */
      async function exported() {
        const store = await open();
        await seeded(store);
        await store.apply('b1', createCard('c1'), asPerson);
        await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } }, asPerson);
        await store.apply('b1', { type: 'checkIn.end' }, asPerson);
        await store.close();
        opened.splice(opened.indexOf(store), 1);
        const backend = env.backend();
        const [loaded] = await backend.open();
        const snapshots = await backend.listSnapshots('b1');
        await backend.close();
        return { ...loaded!, snapshots };
      }
      /** A second, empty storage of the same kind, opened. */
      async function target() {
        const other = await makeBackend();
        const backend = other.backend();
        await backend.open();
        return { other, backend };
      }

      test('a board survives an import with its log and snapshots', async () => {
        const data = await exported();
        expect(data.snapshots).toHaveLength(1);
        const { other, backend } = await target();
        await backend.importBoard(data);
        await backend.close();
        const store = await BoardStore.open(other.backend(), opts());
        expect(store.get('b1')).toEqual(data.board);
        expect(store.changes('b1')).toEqual(data.changes);
        expect(await store.snapshot('b1', data.snapshots[0]!.checkInId)).toEqual(data.snapshots[0]!.board);
        await store.close();
        await other.cleanup();
      });

      test('an existing id is refused and the board there stays as it was', async () => {
        const data = await exported();
        const { other, backend } = await target();
        await backend.importBoard(data);
        const again = { ...data, board: { ...data.board, title: 'Another' } };
        await expect(backend.importBoard(again)).rejects.toThrow(/b1/);
        await backend.close();
        const store = await BoardStore.open(other.backend(), opts());
        expect(store.get('b1').title).toBe(data.board.title);
        expect(store.changes('b1')).toEqual(data.changes);
        await store.close();
        await other.cleanup();
      });

      test('a failing import leaves no partial board', async () => {
        const data = await exported();
        const { other, backend } = await target();
        // The same check-in id twice: the second snapshot cannot be written, after the rest already was.
        const broken = { ...data, snapshots: [...data.snapshots, ...data.snapshots] };
        await expect(backend.importBoard(broken)).rejects.toThrow();
        await backend.close();
        const check = other.backend();
        expect(await check.open()).toEqual([]);
        await check.importBoard(data); // and the board can still be imported properly
        await check.close();
        await other.cleanup();
      });
    });

    test('create validates the id and refuses duplicates', async () => {
      const store = await open();
      await store.create('b1', 'Board one');
      expect((await rejection(store.create('b1', 'Again'))).code).toBe('conflict');
      for (const bad of ['', 'B1', '-b', '../x', 'a/b', 'a'.repeat(64)]) {
        expect((await rejection(store.create(bad, 'Bad'))).code).toBe('invalid');
      }
      expect((await rejection(store.create('b2', '  '))).code).toBe('invalid');
      expect(() => store.get('nope')).toThrow(CommandError);
      expect(store.list().map((b) => b.id)).toEqual(['b1']);
    });

    test('createBoard for an existing id is refused', async () => {
      const store = await open();
      await seeded(store);
      await store.apply('b1', createCard('c1'), asPerson);
      const board = store.get('b1');
      expect((await rejection(store.create('b1', 'Replacement'))).code).toBe('conflict');
      const reopened = await reopen(store);
      expect(reopened.get('b1')).toEqual(board);
      expect(reopened.list()).toHaveLength(1);
    });

    test('changes survive unicode text and 1,000 cards round trip', async () => {
      const store = await open();
      await seeded(store);
      const title = (i: number) => `Kaart ${i} ✅ 日本語 😀 “quotes” \\ "q"\nline two\ttab`;
      for (let batch = 0; batch < 10; batch++) {
        const commands = Array.from({ length: 100 }, (_, i) =>
          createCard(`c${batch * 100 + i}`, title(batch * 100 + i)),
        );
        await store.apply('b1', { type: 'batch', commands }, asPerson);
      }
      await store.apply('b1', { type: 'config.update', patch: { title: 'Bord – ñandú ☃' } }, asPerson);
      const board = store.get('b1');
      const changes = store.changes('b1');

      const reopened = await reopen(store);
      expect(reopened.get('b1')).toEqual(board);
      expect(reopened.get('b1').cards).toHaveLength(1000);
      expect(reopened.get('b1').cards[7]!.title).toBe(title(7));
      expect(reopened.get('b1').title).toBe('Bord – ñandú ☃');
      expect(reopened.changes('b1')).toEqual(changes);
    }, 30_000);

    test('apply bumps version to the change seq and notifies subscribers', async () => {
      const store = await open();
      await seeded(store);
      const seen: Awaited<ReturnType<BoardStore['apply']>>[] = [];
      const unsubscribe = store.subscribe('b1', (a) => seen.push(a));
      const applied = await store.apply('b1', createCard('c1'), asPerson);
      expect(applied.change.seq).toBe(3);
      expect(applied.board.version).toBe(3);
      expect(store.get('b1').version).toBe(3);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.change.seq).toBe(3);
      unsubscribe();
      await store.apply('b1', createCard('c2'), asPerson);
      expect(seen).toHaveLength(1);
    });

    test('applies are serialised per board (10 concurrent card.create → seq 1..10, all cards present)', async () => {
      const store = await open();
      await store.create('b1', 'Board one');
      await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, asAgentSelf);
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => store.apply('b1', createCard(`c${i}`), asAgentSelf)),
      );
      expect(results.map((r) => r.change.seq)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      const reopened = await reopen(store);
      expect(reopened.changes('b1').map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      const board = reopened.get('b1');
      expect(board.version).toBe(11);
      expect(board.cards.map((c) => c.id).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `c${i}`).sort());
    });

    test('a rejected apply does not break the chain for later applies', async () => {
      const store = await open();
      await seeded(store);
      const [bad, good] = await Promise.allSettled([
        store.apply('b1', { type: 'card.delete', cardId: 'missing' }, asPerson),
        store.apply('b1', createCard('c1'), asPerson),
      ]);
      expect(bad.status).toBe('rejected');
      expect(good.status).toBe('fulfilled');
      expect(store.get('b1').cards.map((c) => c.id)).toEqual(['c1']);
      expect(store.get('b1').version).toBe(3);
    });

    test('an invalid command writes nothing and rejects with the CommandError', async () => {
      const store = await open();
      await seeded(store);
      const board = store.get('b1');
      const changes = store.changes('b1');
      const err = await rejection(
        store.apply('b1', { type: 'card.setStatus', cardId: 'nope', statusId: 'done' }, asPerson),
      );
      expect(err.code).toBe('not_found');
      expect(store.get('b1')).toEqual(board);
      expect(store.changes('b1')).toEqual(changes);
      expect((await rejection(store.apply('nope', createCard('c1'), asPerson))).code).toBe('not_found');
      const reopened = await reopen(store);
      expect(reopened.get('b1')).toEqual(board);
      expect(reopened.changes('b1')).toEqual(changes);
    });

    test('checkIn.end stores a snapshot and returns a summary', async () => {
      const store = await open();
      await seeded(store);
      await store.apply('b1', createCard('c1'), asPerson);
      const start = await store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } }, asPerson);
      const checkInId = start.board.activeCheckIn!.id;
      expect(start.change.checkInId).toBe(checkInId);
      const during = await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asAgentSelf);
      expect(during.change.checkInId).toBe(checkInId);
      const added = await store.apply('b1', createCard('c2'), asPerson);
      expect(start.summary).toBeUndefined();

      const end = await store.apply('b1', { type: 'checkIn.end' }, asPerson);
      expect(end.change.checkInId).toBe(checkInId);
      expect(end.summary).toEqual({
        statusChanges: [{ cardId: 'c1', from: 'not-started', to: 'done', byAgent: true }],
        newCards: [{ cardId: 'c2', byAgent: false }],
        goalsAchieved: [],
        goalsUnachieved: [],
        stillBlocked: [],
        byPeople: 1,
        byAgents: 1,
      });
      expect(added.change.checkInId).toBe(checkInId);
      expect(await store.snapshot('b1', checkInId)).toEqual(end.board);
      await expect(store.snapshot('b1', 'other')).rejects.toThrow(CommandError);
      await expect(store.snapshot('b1', '../board')).rejects.toThrow(CommandError);
      const after = await store.apply('b1', createCard('c3'), asPerson);
      expect(after.change.checkInId).toBeNull();
    });

    test('checkIn.start refuses an id that is not safe as a file name', async () => {
      const store = await open();
      await seeded(store);
      const err = await rejection(
        store.apply('b1', { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: '../../evil' }, asPerson),
      );
      expect(err.code).toBe('invalid');
      expect(store.get('b1').activeCheckIn).toBeNull();
    });

    test('checkIn.start refuses an id already used by an earlier check-in, also in another case', async () => {
      const store = await open();
      await seeded(store);
      const start = { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' } as const;
      await store.apply('b1', start, asPerson);
      await store.apply('b1', { type: 'checkIn.end' }, asPerson);
      const version = store.get('b1').version;
      const changes = store.changes('b1');
      const err = await rejection(store.apply('b1', start, asPerson));
      expect(err.code).toBe('conflict');
      expect(err.message).toBe('check-in id already used');
      expect(store.get('b1').version).toBe(version);
      expect(store.changes('b1')).toHaveLength(version);

      // upper case is refused outright (ids are lower case), so a case-folding backend cannot alias a snapshot
      const upper = await rejection(store.apply('b1', { ...start, id: 'CI1' }, asPerson));
      expect(upper.code).toBe('invalid');
      expect(store.changes('b1')).toEqual(changes);
    });

    test('changes() filters by afterSeq and sinceIso', async () => {
      const store = await open();
      await seeded(store); // seq 1 at 09:00:00, seq 2 at 09:00:01
      await store.apply('b1', createCard('c1'), asPerson); // seq 3 at 09:00:02
      await store.apply('b1', createCard('c2'), asPerson); // seq 4 at 09:00:03
      expect(store.changes('b1').map((e) => e.seq)).toEqual([1, 2, 3, 4]);
      expect(store.changes('b1', { afterSeq: 2 }).map((e) => e.seq)).toEqual([3, 4]);
      expect(store.changes('b1', { sinceIso: '2026-10-28T20:00:02.000Z' }).map((e) => e.seq)).toEqual([3, 4]);
      expect(store.changes('b1', { afterSeq: 3, sinceIso: '2026-10-28T20:00:01.000Z' }).map((e) => e.seq)).toEqual([4]);
      expect(() => store.changes('b1', { sinceIso: 'yesterday' })).toThrow(CommandError);
      expect(() => store.changes('nope')).toThrow(CommandError);
    });

    test('Applied hands out copies: mutating it does not touch store state', async () => {
      const store = await open();
      await seeded(store);
      store.subscribe('b1', (a) => {
        a.board.title = 'mutated by subscriber';
        a.change.cardIds.push('x');
      });
      const applied = await store.apply('b1', createCard('c1'), asPerson);
      applied.board.cards = [];
      applied.change.seq = 99;
      expect(store.get('b1').title).toBe('Board one');
      expect(store.get('b1').cards.map((c) => c.id)).toEqual(['c1']);
      expect(store.changes('b1', { afterSeq: 2 })).toEqual([expect.objectContaining({ seq: 3, cardIds: ['c1'] })]);
    });

    describe('commitMany', () => {
      /** An open backend holding boards `a` and `b` (a lane each) and canvas `ops`. */
      async function seedDocs() {
        const backend = env.backend();
        await backend.open();
        const boards: Record<string, Board> = {};
        for (const id of ['a', 'b']) {
          await backend.createBoard(createBoard(id, `Board ${id}`));
          const lane = boardWrite(createBoard(id, `Board ${id}`), {
            type: 'lane.create',
            lane: { id: 'lane-a', title: 'Lane' },
          });
          await backend.commit(id, lane.write.change as ChangeEntry, lane.board);
          boards[id] = lane.board;
        }
        const canvas = newCanvas();
        await backend.createCanvas(canvas);
        return { backend, a: boards.a!, b: boards.b!, canvas };
      }
      /** What a reopened backend holds of the documents. */
      async function stored(backend: StorageBackend) {
        await backend.close();
        const again = env.backend();
        const boards = await again.open();
        const canvases = await again.openCanvases();
        await again.close();
        return {
          boards: new Map(boards.map((l) => [l.board.id, l])),
          canvases: new Map(canvases.map((l) => [l.doc.id, l])),
        };
      }

      test('commitMany commits two boards and a canvas as one, and reopen shows all three', async () => {
        const { backend, a, b, canvas } = await seedDocs();
        const wa = cardWrite(a, 'c1');
        const wb = cardWrite(b, 'c2');
        const wc = canvasWrite(canvas, 'Renamed');
        await backend.commitMany([wa.write, wb.write, wc.write]);
        const after = await stored(backend);
        expect(after.boards.get('a')!.board).toEqual(wa.board);
        expect(after.boards.get('b')!.board).toEqual(wb.board);
        expect(after.boards.get('a')!.changes.map((c) => c.seq)).toEqual([1, 2]);
        expect(after.boards.get('b')!.changes.at(-1)).toEqual(wb.write.change);
        expect(after.canvases.get('ops')!.doc).toEqual(wc.doc);
        expect(after.canvases.get('ops')!.changes).toEqual([wc.write.change]);
      });

      test('commitMany refuses a missing document and commits none', async () => {
        const { backend, a } = await seedDocs();
        const ghost = cardWrite({ ...createBoard('ghost', 'Ghost'), lanes: a.lanes }, 'c9');
        const e = await rejection(backend.commitMany([cardWrite(a, 'c1').write, ghost.write]));
        expect(e).toMatchObject({ code: 'not_found', message: 'board "ghost" does not exist' });
        const after = await stored(backend);
        expect(after.boards.get('a')!.board.version).toBe(1);
        expect(after.boards.get('a')!.changes).toHaveLength(1);
      });

      test('a stale seq refuses the whole', async () => {
        const { backend, a, b } = await seedDocs();
        const stale = cardWrite(b, 'c2');
        stale.write.change.seq = 1; // the stored version, not + 1
        const e = await rejection(backend.commitMany([cardWrite(a, 'c1').write, stale.write]));
        expect(e).toMatchObject({ code: 'conflict', message: 'board "b" is at version 1, not 0' });
        const after = await stored(backend);
        expect(after.boards.get('a')!.board.version).toBe(1);
        expect(after.boards.get('a')!.changes).toHaveLength(1);
        expect(after.boards.get('b')!.changes).toHaveLength(1);
      });

      test('a document written twice is refused', async () => {
        const { backend, a } = await seedDocs();
        const first = cardWrite(a, 'c1');
        const second = cardWrite(first.board, 'c2');
        const e = await rejection(backend.commitMany([first.write, second.write]));
        expect(e).toMatchObject({ code: 'invalid', message: 'commitMany writes board "a" twice' });
        expect((await stored(backend)).boards.get('a')!.changes).toHaveLength(1);
      });

      test('an empty list is refused', async () => {
        const { backend } = await seedDocs();
        const e = await rejection(backend.commitMany([]));
        expect(e).toMatchObject({ code: 'invalid', message: 'commitMany needs at least one write' });
        await backend.close();
      });

      test('one write is the same as commit', async () => {
        const { backend, a, b } = await seedDocs();
        const viaMany = cardWrite(a, 'c1');
        const viaOne = cardWrite(b, 'c1');
        await backend.commitMany([viaMany.write]);
        await backend.commit('b', viaOne.write.change as ChangeEntry, viaOne.board);
        const after = await stored(backend);
        const [pa, pb] = [after.boards.get('a')!, after.boards.get('b')!];
        expect(pa.board).toEqual({ ...pb.board, id: 'a', title: pa.board.title });
        expect(pa.changes.map((c) => [c.seq, c.command, c.cardIds])).toEqual(
          pb.changes.map((c) => [c.seq, c.command, c.cardIds]),
        );
      });

      test('a commitMany after a plain commit of the same board is not stale', async () => {
        const { backend, a, b } = await seedDocs();
        const plain = cardWrite(a, 'c1');
        await backend.commit('a', plain.write.change as ChangeEntry, plain.board);
        const next = cardWrite(plain.board, 'c2');
        await backend.commitMany([next.write, cardWrite(b, 'c3').write]);
        const after = await stored(backend);
        expect(after.boards.get('a')!.board).toEqual(next.board);
        expect(after.boards.get('a')!.changes.map((c) => c.seq)).toEqual([1, 2, 3]);
      });
    });

    describe('restore guard', () => {
      async function withDeletedCard() {
        const store = await open();
        await seeded(store);
        await store.apply('b1', createCard('c1'), asPerson);
        const { change } = await store.apply('b1', { type: 'card.delete', cardId: 'c1' }, asPerson);
        return { store, inverse: change.inverse! as Extract<Command, { type: 'card.restore' }> };
      }

      test('undoing a card delete with the recorded inverse succeeds', async () => {
        const { store, inverse } = await withDeletedCard();
        const { board } = await store.apply('b1', inverse, asPerson);
        expect(board.cards.map((c) => c.id)).toEqual(['c1']);
      });

      test('a forged card.restore is rejected and nothing is written', async () => {
        const { store, inverse } = await withDeletedCard();
        const changes = store.changes('b1');
        const forged: Command = {
          ...inverse,
          card: { ...inverse.card, createdBy: { by: asAgentSelf, at: inverse.card.createdBy.at } },
        };
        const err = await rejection(store.apply('b1', forged, asPerson));
        expect(err.code).toBe('conflict');
        expect(err.message).toBe('restore must match a recorded deletion');
        const never: Command = { ...inverse, card: { ...inverse.card, id: 'c9' } };
        expect((await rejection(store.apply('b1', never, asPerson))).code).toBe('conflict');
        expect(store.changes('b1')).toEqual(changes);
      });

      test('a deletion can be restored only once', async () => {
        const { store, inverse } = await withDeletedCard();
        await store.apply('b1', inverse, asPerson);
        const again = await rejection(store.apply('b1', inverse, asPerson));
        expect(again.message).toBe('restore must match a recorded deletion');
        // A newer deletion records its own inverse, which may then be restored (once).
        const { change } = await store.apply('b1', { type: 'card.delete', cardId: 'c1' }, asPerson);
        await store.apply('b1', change.inverse!, asPerson);
        expect((await rejection(store.apply('b1', change.inverse!, asPerson))).message).toBe(
          'restore must match a recorded deletion',
        );
      });

      test('note.restore must match the recorded note.remove', async () => {
        const store = await open();
        await seeded(store);
        await store.apply('b1', createCard('c1'), asPerson);
        await store.apply('b1', { type: 'note.add', cardId: 'c1', text: 'hello', noteId: 'n1' }, asPerson);
        const { change } = await store.apply('b1', { type: 'note.remove', cardId: 'c1', noteId: 'n1' }, asPerson);
        const inverse = change.inverse as Extract<Command, { type: 'note.restore' }>;
        const forged: Command = { ...inverse, note: { ...inverse.note, by: asAgentSelf } };
        expect((await rejection(store.apply('b1', forged, asPerson))).message).toBe(
          'restore must match a recorded deletion',
        );
        await store.apply('b1', inverse, asPerson);
        expect(store.get('b1').cards[0]!.notes.map((n) => n.id)).toEqual(['n1']);
        await store.apply('b1', { type: 'note.remove', cardId: 'c1', noteId: 'n1' }, asPerson);
        // the first removal was already restored; only the newer one counts
        expect((await rejection(store.apply('b1', { ...inverse, index: 5 }, asPerson))).code).toBe('conflict');
      });

      test('the value card restore guard is keyed on lane and value card id', async () => {
        const store = await open();
        await seeded(store);
        await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } }, asAgentSelf);
        const removals: Command[] = [];
        for (const laneId of ['lane-a', 'lane-b']) {
          await store.apply('b1', { type: 'valueCard.add', laneId, valueCard: { id: 'v1', title: 'Goal' } }, asPerson);
          await store.apply(
            'b1',
            { type: 'valueCard.setAchieved', laneId, valueCardId: 'v1', achieved: true },
            asPerson,
          );
        }
        for (const laneId of ['lane-a', 'lane-b']) {
          const { change } = await store.apply('b1', { type: 'valueCard.remove', laneId, valueCardId: 'v1' }, asPerson);
          removals.push(change.inverse!);
        }
        // lane-b's later removal must not hide lane-a's deletion
        const { board } = await store.apply('b1', removals[0]!, asPerson);
        expect(board.lanes.find((l) => l.id === 'lane-a')!.valueCards.map((v) => v.id)).toEqual(['v1']);
      });

      test('a batch cannot smuggle a forged restore past the guard', async () => {
        const { store, inverse } = await withDeletedCard();
        const forged: Command = {
          ...inverse,
          card: { ...inverse.card, createdBy: { by: asAgentSelf, at: inverse.card.createdBy.at } },
        };
        const move: Command = { type: 'lane.update', laneId: 'lane-a', patch: { title: 'x' } };
        const err = await rejection(store.apply('b1', { type: 'batch', commands: [move, forged] }, asPerson));
        expect(err.message).toBe('restore must match a recorded deletion');
        const note: Command = {
          type: 'note.restore',
          cardId: 'c1',
          note: { id: 'n9', text: 'fake', by: asAgentSelf, at: 'x' },
          index: 0,
        };
        expect((await rejection(store.apply('b1', { type: 'batch', commands: [inverse, note] }, asPerson))).code).toBe(
          'conflict',
        );
        const goal: Command = {
          type: 'valueCard.add',
          laneId: 'lane-a',
          valueCard: { id: 'v1', title: 'Goal', achieved: { by: asPerson, at: 'x' } },
        };
        expect((await rejection(store.apply('b1', { type: 'batch', commands: [goal] }, asPerson))).code).toBe(
          'conflict',
        );
        // The genuine inverse is still accepted, also inside a batch.
        const { board } = await store.apply('b1', { type: 'batch', commands: [inverse] }, asPerson);
        expect(board.cards.map((c) => c.id)).toEqual(['c1']);
      });

      test('a batch cannot restore the same deletion twice', async () => {
        const { store, inverse } = await withDeletedCard();
        const twice: Command = { type: 'batch', commands: [inverse, { type: 'card.delete', cardId: 'c1' }, inverse] };
        const err = await rejection(store.apply('b1', twice, asPerson));
        expect(err.message).toBe('restore must match a recorded deletion');
        expect(store.get('b1').cards).toEqual([]);
      });

      test('a deletion made inside a batch is undone by the inverse batch', async () => {
        const store = await open();
        await seeded(store);
        await store.apply('b1', createCard('c1'), asPerson);
        const { change } = await store.apply(
          'b1',
          { type: 'batch', commands: [{ type: 'card.delete', cardId: 'c1' }] },
          asPerson,
        );
        const { board } = await store.apply('b1', change.inverse!, asPerson);
        expect(board.cards.map((c) => c.id)).toEqual(['c1']);
        expect((await rejection(store.apply('b1', change.inverse!, asPerson))).code).toBe('conflict');
      });

      test('valueCard.add with an achieved stamp must match a recorded valueCard.remove', async () => {
        const store = await open();
        await seeded(store);
        const stamp = { by: asPerson, at: '2026-09-30T20:00:00.000Z' };
        const forged: Command = {
          type: 'valueCard.add',
          laneId: 'lane-a',
          valueCard: { id: 'v1', title: 'Goal', achieved: stamp },
        };
        expect((await rejection(store.apply('b1', forged, asPerson))).message).toBe(
          'restore must match a recorded deletion',
        );
        await store.apply(
          'b1',
          { type: 'valueCard.add', laneId: 'lane-a', valueCard: { id: 'v1', title: 'Goal' } },
          asPerson,
        );
        await store.apply(
          'b1',
          { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'v1', achieved: true },
          asPerson,
        );
        const { change } = await store.apply(
          'b1',
          { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' },
          asPerson,
        );
        const { board } = await store.apply('b1', change.inverse!, asPerson);
        expect(board.lanes[0]!.valueCards[0]!.achieved).not.toBeNull();
        await store.apply('b1', { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' }, asPerson);
        expect((await rejection(store.apply('b1', forged, asPerson))).code).toBe('conflict');
      });
    });
  });
}
