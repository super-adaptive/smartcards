import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../../shared/accounts';
import { boardAccessOf } from '../../shared/boardAccess';
import { stripRegistry } from '../../shared/boardTypes/fixture';
import {
  applyCanvasCommand,
  type CanvasChangeEntry,
  type CanvasCommand,
  type CanvasDoc,
  createCanvasDoc,
} from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import { createBoard, EMPTY_FILTER } from '../../shared/defaults';
import { noNewId } from '../../shared/ids';
import { asAgentSelf, asPerson } from '../../shared/testing';
import type { Actor, Board, Command, SavedView } from '../../shared/types';
import { legacyView, legacyViewId, MAX_SHARED_VIEWS, type View } from '../../shared/views';
import type { CanvasApplied } from '../canvasStore';
import { BoardStore, type StoreOptions } from '../store';
import { changeLines } from './accounts-contract';
import type { StorageBackend } from './backend';
import { type BackendEnv, FlakyBackend, opts, rejection } from './contract';

const STAMP = { by: asPerson, at: '2026-11-05T09:00:00.000Z' };

/** A canvas at version 0, as `createCanvas` stores it. */
export const makeCanvas = (id = 'ops', name = 'Operations') => createCanvasDoc(id, name, '', STAMP);

/** The entry for renaming `doc` plus the doc after it (version = seq), built with the real domain logic. */
export function renameCanvas(doc: CanvasDoc, name: string, seq = doc.version + 1) {
  const at = `2026-11-05T09:00:${String(seq).padStart(2, '0')}.000Z`;
  const {
    doc: next,
    resolved,
    inverse,
  } = applyCanvasCommand(
    doc,
    { type: 'canvas.update', patch: { name } },
    { actor: asPerson, now: at, boardCount: 0, boards: [], lanesOf: () => null, newId: noNewId },
  );
  const entry: CanvasChangeEntry = { seq, at, actor: asPerson, command: resolved, inverse };
  return { entry, doc: { ...next, version: seq } };
}

/** Canvas `ops` with boards `b1` and `b2`, a card each, `b2` taking links at the admin level. */
export async function linkBoards(store: BoardStore): Promise<void> {
  await store.canvases.create('ops', 'Ops', '', asPerson);
  for (const id of ['b1', 'b2']) {
    await store.canvases.createBoard('ops', id, id, asPerson);
    await store.apply(id, { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, asAgentSelf);
    await store.apply(id, { type: 'card.create', card: { id: `${id}-c`, laneId: 'lane-a', title: id } }, asAgentSelf);
  }
  await store.apply('b2', { type: 'config.update', patch: { incomingLinks: 'admin' } }, asAgentSelf);
}

/**
 * Four link steps on `linkBoards`' canvas: a link asked by someone who can't write on `b2`, approved, and a second one
 * added and removed. Returns how many canvas entries they made.
 */
export async function linkSteps(store: BoardStore): Promise<number> {
  const ends = { from: { boardId: 'b1', cardId: 'b1-c' }, to: { boardId: 'b2', cardId: 'b2-c' } };
  const onOps = (command: CanvasCommand, actor: Actor = asPerson) => store.canvases.apply('ops', command, actor);
  await store.canvases.apply(
    'ops',
    { type: 'link.add', link: { id: 'l1', typeId: 'blocks', ...ends }, via: 'from' },
    asPerson,
    { mayWrite: () => false },
  );
  await onOps({ type: 'link.decide', linkId: 'l1', state: 'active' }, asAgentSelf);
  await onOps({ type: 'link.add', link: { id: 'l2', typeId: 'relates-to', ...ends }, via: 'to' });
  await onOps({ type: 'link.remove', linkId: 'l2', boardId: 'b2' });
  return 4;
}

/**
 * The behaviour every storage backend must show for canvases, working on the backend directly: open, act, close, then
 * open a new instance. Each backend's test file calls this once with a factory for a fresh, empty storage.
 */
export function describeCanvasContract(name: string, makeBackend: () => Promise<BackendEnv>) {
  describe(`${name} canvas contract`, () => {
    let env: BackendEnv;
    let opened: StorageBackend[];

    beforeEach(async () => {
      env = await makeBackend();
      opened = [];
    });
    afterEach(async () => {
      for (const backend of opened) await backend.close();
      await env.cleanup();
    });

    const open = async () => {
      const backend = env.backend();
      await backend.open();
      opened.push(backend);
      return backend;
    };
    /** Closes `backend` and opens the storage again, as after a restart. */
    const reopen = async (backend: StorageBackend) => {
      opened.splice(opened.indexOf(backend), 1);
      await backend.close();
      return open();
    };

    test('a fresh storage has no canvases', async () => {
      const backend = await open();
      expect(await backend.openCanvases()).toEqual([]);
    });

    test('create + commit survive a reopen', async () => {
      const backend = await open();
      const doc = makeCanvas();
      await backend.createCanvas(doc);
      const { entry, doc: next } = renameCanvas(doc, 'Operations 2');
      await backend.commitCanvas('ops', entry, next);
      const again = await reopen(backend);
      expect(await again.openCanvases()).toEqual([{ doc: next, changes: [entry] }]);
      expect(next.version).toBe(1);
      expect(next.name).toBe('Operations 2');
    });

    test('the principal of a change is kept, or absent without one', async () => {
      const backend = await open();
      const doc = makeCanvas();
      await backend.createCanvas(doc);
      const first = renameCanvas(doc, 'One');
      const second = renameCanvas(first.doc, 'Two');
      const withPrincipal = { ...second.entry, principal: 'u-1' };
      await backend.commitCanvas('ops', first.entry, first.doc);
      await backend.commitCanvas('ops', withPrincipal, second.doc);
      const [loaded] = await (await reopen(backend)).openCanvases();
      expect(loaded!.changes[0]).toEqual(first.entry);
      expect('principal' in loaded!.changes[0]!).toBe(false);
      expect(loaded!.changes[1]!.principal).toBe('u-1');
    });

    test('createCanvas refuses an existing id', async () => {
      const backend = await open();
      const doc = makeCanvas();
      await backend.createCanvas(doc);
      const error = await rejection(backend.createCanvas(makeCanvas('ops', 'Other')));
      expect(error.code).toBe('conflict');
      expect(await (await reopen(backend)).openCanvases()).toEqual([{ doc, changes: [] }]);
    });

    test('commitCanvas on a canvas that does not exist is not_found', async () => {
      const backend = await open();
      const { entry, doc } = renameCanvas(makeCanvas(), 'Ghost');
      expect((await rejection(backend.commitCanvas('ops', entry, doc))).code).toBe('not_found');
      expect(await (await reopen(backend)).openCanvases()).toEqual([]);
    });

    test('importCanvas refuses a log with gaps or a version that does not match it, and stores nothing', async () => {
      const backend = await open();
      const doc = makeCanvas();
      const one = renameCanvas(doc, 'One');
      const two = renameCanvas(one.doc, 'Two');
      const gap = { ...two.entry, seq: 3 };
      expect(
        (await rejection(backend.importCanvas({ doc: { ...two.doc, version: 3 }, changes: [one.entry, gap] }))).code,
      ).toBe('invalid');
      expect((await rejection(backend.importCanvas({ doc: one.doc, changes: [one.entry, two.entry] }))).code).toBe(
        'invalid',
      );
      expect((await rejection(backend.importCanvas({ doc: two.doc, changes: [one.entry] }))).code).toBe('invalid');
      const fresh = await reopen(backend);
      expect(await fresh.openCanvases()).toEqual([]);
      await fresh.importCanvas({ doc: two.doc, changes: [one.entry, two.entry] });
      expect(await (await reopen(fresh)).openCanvases()).toEqual([{ doc: two.doc, changes: [one.entry, two.entry] }]);
    });

    test('canvases are listed by id', async () => {
      const backend = await open();
      await backend.createCanvas(makeCanvas('b-two', 'Two'));
      await backend.createCanvas(makeCanvas('a-one', 'One'));
      const ids = (await (await reopen(backend)).openCanvases()).map((c) => c.doc.id);
      expect(ids).toEqual(['a-one', 'b-two']);
    });

    test('importCanvas writes doc and log as one unit', async () => {
      const backend = await open();
      const first = renameCanvas(makeCanvas(), 'One');
      const second = renameCanvas(first.doc, 'Two');
      expect(second.doc.version).toBe(2);
      const data = { doc: second.doc, changes: [first.entry, second.entry] };
      await backend.importCanvas(data);
      expect(await (await reopen(backend)).openCanvases()).toEqual([data]);
    });

    test('importCanvas refuses an existing id and leaves it as it was', async () => {
      const backend = await open();
      const doc = makeCanvas();
      await backend.createCanvas(doc);
      const other = renameCanvas(makeCanvas('ops', 'Other'), 'Renamed');
      const error = await rejection(backend.importCanvas({ doc: other.doc, changes: [other.entry] }));
      expect(error.code).toBe('conflict');
      expect(await (await reopen(backend)).openCanvases()).toEqual([{ doc, changes: [] }]);
    });

    test('a failing importCanvas leaves no canvas', async () => {
      const backend = await open();
      const first = renameCanvas(makeCanvas(), 'One');
      const doubled = { ...first.entry };
      await expect(
        backend.importCanvas({ doc: { ...first.doc, version: 2 }, changes: [first.entry, doubled] }),
      ).rejects.toThrow();
      expect(await (await reopen(backend)).openCanvases()).toEqual([]);
    });

    test("boards and canvases don't see each other", async () => {
      const backend = await open();
      await backend.createBoard(createBoard('ops', 'Board'));
      await backend.createCanvas(makeCanvas());
      opened.splice(opened.indexOf(backend), 1);
      await backend.close();
      const again = env.backend();
      const boards = await again.open();
      opened.push(again);
      expect(boards.map((b) => b.board.id)).toEqual(['ops']);
      expect((await again.openCanvases()).map((c) => c.doc.id)).toEqual(['ops']);
    });
  });

  describe(`${name} canvas store`, () => {
    let env: BackendEnv;
    let stores: BoardStore[];

    beforeEach(async () => {
      env = await makeBackend();
      stores = [];
    });
    afterEach(async () => {
      for (const store of stores) await store.close();
      await env.cleanup();
    });

    const open = async (backend: StorageBackend = env.backend(), extra: Partial<StoreOptions> = {}) => {
      const store = await BoardStore.open(backend, { ...opts(), ...extra });
      stores.push(store);
      return store;
    };
    const reopen = async (store: BoardStore) => {
      stores.splice(stores.indexOf(store), 1);
      await store.close();
      return open();
    };
    /** What a fresh backend instance finds stored, with the store closed. */
    const stored = async (store: BoardStore) => {
      stores.splice(stores.indexOf(store), 1);
      await store.close();
      const backend = env.backend();
      await backend.open();
      try {
        return await backend.openCanvases();
      } finally {
        await backend.close();
      }
    };
    /**
     * Boards and canvases as a fresh backend instance finds them, with the store closed: what was stored, before an open
     * migrates it (the group migration retires groups, access lists and owning groups at open).
     */
    const storedAll = async (store: BoardStore) => {
      stores.splice(stores.indexOf(store), 1);
      await store.close();
      const backend = env.backend();
      const boards = await backend.open();
      try {
        return { boards, canvases: await backend.openCanvases() };
      } finally {
        await backend.close();
      }
    };
    const rename = (name: string): CanvasCommand => ({ type: 'canvas.update', patch: { name } });

    test('the default canvas stays virtual over reopens', async () => {
      let store = await open();
      store = await reopen(store);
      store = await reopen(store);
      expect(store.canvases.list()).toEqual([
        { id: 'default', name: 'Default canvas', description: '', version: 0, boards: 0, changedAt: null },
      ]);
      expect(await stored(store)).toEqual([]);
    });

    test('the first write stores the default canvas', async () => {
      const store = await open();
      const { doc } = await store.canvases.apply('default', rename('Org'), asPerson);
      expect(doc.version).toBe(1);
      const [loaded, ...rest] = await stored(store);
      expect(rest).toEqual([]);
      expect(loaded!.doc.id).toBe('default');
      expect(loaded!.doc.version).toBe(1);
      expect(loaded!.doc.name).toBe('Org');
      expect(loaded!.doc.createdBy).toBeNull();
      expect(loaded!.changes).toHaveLength(1);
    });

    test('pre-stage-4 boards are on the default canvas', async () => {
      const store = await open();
      await store.create('b1', 'One');
      expect(store.list()[0]!.canvasId).toBe('default');
      expect('canvasId' in store.get('b1')).toBe(false);
      const again = await reopen(store);
      expect(again.list()[0]!.canvasId).toBe('default');
      expect('canvasId' in again.get('b1')).toBe(false);
      expect(again.canvases.list()[0]!.boards).toBe(1);
    });

    test('create, rename, reopen', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      const { doc, change } = await store.canvases.apply('ops', rename('Operations'), asPerson);
      const again = await reopen(store);
      expect(again.canvases.get('ops')).toEqual(doc);
      expect(again.canvases.changes('ops')).toEqual([change]);
      expect(doc.createdBy?.by).toEqual(asPerson);
    });

    test('createBoard puts the board on the canvas', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      const board = await store.canvases.createBoard('ops', 'b2', 'Two', asPerson);
      expect(board.canvasId).toBe('ops');
      const again = await reopen(store);
      expect(again.get('b2').canvasId).toBe('ops');
      expect(again.list()[0]!.canvasId).toBe('ops');
      expect(again.canvases.list().find((c) => c.id === 'ops')!.boards).toBe(1);
    });

    const frame = (store: BoardStore, boardId: string) => store.framesOnCanvas('ops').find((f) => f.id === boardId)!;

    test('a strip board is placed with its own frame size', async () => {
      const store = await open(env.backend(), { boardTypes: stripRegistry });
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.createBoard('ops', 'b1', 'Main', asPerson);
      const board = await store.canvases.createBoard('ops', 'strip', 'Strip', asPerson, { type: 'test-strip' });
      expect(board.type).toBe('test-strip');
      expect(board.canvasId).toBe('ops');
      expect(store.list().find((b) => b.id === 'strip')!.type).toBe('test-strip');
      const f = store.framesOnCanvas('ops').find((x) => x.id === 'strip')!;
      expect([f.width, f.height]).toEqual([336, 344]);
      await store.canvases.createBoard('ops', 'b3', 'Three', asPerson);
      const { placements } = store.canvases.get('ops');
      expect(placements.b3!.x).toBeGreaterThanOrEqual(placements.strip!.x + 336);
    });

    test('createBoard places new boards in a row', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.createBoard('ops', 'b1', 'One', asPerson);
      await store.canvases.createBoard('ops', 'b2', 'Two', asAgentSelf);
      const expected = {
        b1: { x: 0, y: 0, areaId: null },
        b2: { x: frame(store, 'b1').width + 400, y: 0, areaId: null },
      };
      expect(store.canvases.get('ops').placements).toEqual(expected);
      const log = store.canvases.changes('ops');
      expect(log.map((e) => e.command.type)).toEqual(['canvas.placeBoard', 'canvas.placeBoard']);
      expect(log.map((e) => e.actor)).toEqual([asPerson, asAgentSelf]);
      const again = await reopen(store);
      expect(again.canvases.get('ops').placements).toEqual(expected);
      expect(again.canvases.changes('ops')).toHaveLength(2);
    });

    /** Characterisation: areas ride in the canvas doc and its log, so every backend should carry them unchanged. */
    const addArea = async (store: BoardStore) => {
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.createBoard('ops', 'b1', 'One', asPerson);
      await store.canvases.createBoard('ops', 'b2', 'Two', asPerson);
      const { change } = await store.canvases.apply(
        'ops',
        {
          type: 'area.add',
          area: { id: 'ar', title: 'Payments', x: 0, y: 0, width: 1900, height: 1100 },
          boardIds: ['b1'],
        },
        asPerson,
      );
      return change;
    };

    test('areas survive a commit and a reopen', async () => {
      const store = await open();
      await addArea(store);
      // b2's top-left lies in the right padding of the area fitted around b1, but its frame sticks out: the area grows.
      const x = frame(store, 'b1').width + 20;
      const before = { ...store.canvases.get('ops').areas[0]! };
      expect(x).toBeGreaterThanOrEqual(before.x);
      expect(x).toBeLessThan(before.x + before.width);
      expect(x + frame(store, 'b2').width).toBeGreaterThan(before.x + before.width);
      await store.canvases.apply(
        'ops',
        { type: 'canvas.placeBoard', boardId: 'b2', x, y: 0, areaId: 'ar' },
        asAgentSelf,
      );
      const grown = { ...store.canvases.get('ops').areas[0]! };
      expect(grown.width).toBeGreaterThan(before.width);
      expect(grown.x).toBe(before.x);
      await store.canvases.apply('ops', { type: 'area.update', areaId: 'ar', patch: { icon: 'Users' } }, asPerson);
      const area = store.canvases.get('ops').areas[0]!;
      await store.canvases.apply(
        'ops',
        { type: 'area.move', areaId: 'ar', x: area.x + 40, y: area.y + 40 },
        asAgentSelf,
      );

      const doc = store.canvases.get('ops');
      const log = store.canvases.changes('ops');
      expect(doc.areas).toHaveLength(1);
      expect(doc.areas[0]).toMatchObject({ id: 'ar', title: 'Payments', icon: 'Users' });
      expect(doc.placements.b1!.areaId).toBe('ar');
      expect(doc.placements.b2).toMatchObject({ x: x + 40, areaId: 'ar' });

      const again = await reopen(store);
      expect(again.canvases.get('ops')).toEqual(doc);
      const reloaded = again.canvases.changes('ops');
      expect(reloaded).toEqual(log);
      expect(reloaded).toHaveLength(6);
      const lastFour = reloaded.slice(2);
      expect(lastFour.map((e) => e.command.type)).toEqual([
        'area.add',
        'canvas.placeBoard',
        'area.update',
        'area.move',
      ]);
      expect(lastFour.map((e) => e.actor)).toEqual([asPerson, asAgentSelf, asPerson, asAgentSelf]);
      const placed = lastFour[1]!.command;
      expect(placed.type === 'canvas.placeBoard' && placed.areaRects).toEqual([
        { areaId: 'ar', x: grown.x, y: grown.y, width: grown.width, height: grown.height },
      ]);
    });

    /** Characterisation (may pass at once on the file backend): views ride in the canvas doc and its log. */
    test('views survive commit and reopen', async () => {
      const store = await open();
      await addArea(store);
      const laneId = 'lane-a';
      await store.apply('b1', { type: 'lane.create', lane: { id: laneId, title: 'Lane A' } }, asAgentSelf);
      const target = { kind: 'lane', boardId: 'b1', laneId } as const;
      const scope = { kind: 'board', boardId: 'b1' } as const;
      await store.canvases.apply(
        'ops',
        { type: 'view.add', view: { id: 'v1', name: 'Lane', target, scope } },
        asPerson,
      );
      const area = { kind: 'area', id: 'ar' } as const;
      await store.canvases.apply(
        'ops',
        { type: 'view.add', view: { id: 'v2', name: 'Area', target: area, filter: null, scope: { kind: 'canvas' } } },
        asAgentSelf,
      );
      await store.canvases.apply(
        'ops',
        { type: 'view.update', viewId: 'v1', scope, patch: { name: 'First lane' } },
        asPerson,
      );
      // The store knows each board's lanes: a lane the board doesn't have is refused.
      const missing = { kind: 'lane', boardId: 'b1', laneId: 'nope' } as const;
      const refused = await rejection(
        store.canvases.apply('ops', { type: 'view.add', view: { name: 'X', target: missing, scope } }, asPerson),
      );
      expect([refused.code, refused.message]).toEqual(['not_found', 'view target: lane "nope" is not on board "b1"']);

      const doc = store.canvases.get('ops');
      expect(doc.views.map((v) => [v.id, v.name, v.createdBy.by])).toEqual([
        ['v1', 'First lane', asPerson],
        ['v2', 'Area', asAgentSelf],
      ]);
      const log = store.canvases.changes('ops');
      const again = await reopen(store);
      expect(again.canvases.get('ops')).toEqual(doc);
      expect(again.canvases.changes('ops')).toEqual(log);
      expect(log.slice(-3).map((e) => e.command.type)).toEqual(['view.add', 'view.add', 'view.update']);
    });

    test('a failed area commit changes nothing', async () => {
      const flaky = new FlakyBackend(env.backend());
      const store = await open(flaky);
      await addArea(store);
      const doc = store.canvases.get('ops');
      const changes = store.canvases.changes('ops');
      const move: CanvasCommand = { type: 'area.move', areaId: 'ar', x: doc.areas[0]!.x + 40, y: doc.areas[0]!.y };

      flaky.failNextCanvasCommit = true;
      await expect(store.canvases.apply('ops', move, asPerson)).rejects.toThrow('simulated commit failure');
      expect(store.canvases.get('ops')).toEqual(doc);
      expect(store.canvases.changes('ops')).toEqual(changes);

      const { doc: moved } = await store.canvases.apply('ops', move, asPerson);
      expect(moved.areas[0]!.x).toBe(doc.areas[0]!.x + 40);
      expect(moved.version).toBe(doc.version + 1);
    });

    test('the default canvas stays virtual until an area is added to it, then is stored', async () => {
      const store = await open();
      expect(store.canvases.get('default').areas).toEqual([]);
      expect(await stored(store)).toEqual([]);
      // `stored` closed the first store; open() makes a new one on the same storage, which holds nothing for the default canvas.
      const again = await open();
      const rect = { title: 'Area', x: 0, y: 0, width: 1900, height: 1100 };
      await again.canvases.apply('default', { type: 'area.add', area: { id: 'ar', ...rect } }, asPerson);
      const [loaded, ...rest] = await stored(again);
      expect(rest).toEqual([]);
      expect(loaded!.doc.id).toBe('default');
      expect(loaded!.doc.areas.map((a) => a.id)).toEqual(['ar']);
      expect(loaded!.changes.map((e) => e.command.type)).toEqual(['area.add']);
    });

    test('placement uses current frame sizes', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.createBoard('ops', 'b1', 'One', asPerson);
      await store.canvases.createBoard('ops', 'b2', 'Two', asPerson);
      const lane = (id: string): Command => ({ type: 'lane.create', lane: { id, title: id } });
      const heightBefore = frame(store, 'b1').height;
      for (const id of ['l1', 'l2', 'l3']) await store.apply('b1', lane(id), asAgentSelf);
      expect(frame(store, 'b1').height).toBeGreaterThan(heightBefore);
      const place = (x: number, y: number) =>
        store.canvases.apply('ops', { type: 'canvas.placeBoard', boardId: 'b2', x, y }, asPerson);
      expect((await rejection(place(10, 10))).code).toBe('invalid');
      // Just below b1 as it was before the lanes: now inside the taller frame.
      expect((await rejection(place(0, heightBefore))).code).toBe('invalid');
      await place(frame(store, 'b1').width, 0);
      expect(store.canvases.get('ops').placements.b2).toEqual({ x: frame(store, 'b1').width, y: 0, areaId: null });
    });

    test('placing a board of another canvas is refused', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.create('b9', 'Nine');
      const place: CanvasCommand = { type: 'canvas.placeBoard', boardId: 'b9', x: 0, y: 0 };
      expect((await rejection(store.canvases.apply('ops', place, asPerson))).code).toBe('not_found');
    });

    test('createBoard on an unknown or deleted canvas is not_found', async () => {
      const store = await open();
      expect((await rejection(store.canvases.createBoard('nope', 'b2', 'Two', asPerson))).code).toBe('not_found');
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.apply('ops', { type: 'canvas.delete' }, asPerson);
      expect((await rejection(store.canvases.createBoard('ops', 'b2', 'Two', asPerson))).code).toBe('not_found');
      expect(store.list()).toEqual([]);
    });

    test('a board is only created on a canvas the storage holds', async () => {
      const store = await open();
      expect((await rejection(store.create('b2', 'Two', { canvasId: 'nope' }))).code).toBe('not_found');
      expect(store.list()).toEqual([]);
    });

    test('delete and createBoard on one canvas are serialised', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      const del = store.canvases.apply('ops', { type: 'canvas.delete' }, asPerson);
      const add = store.canvases.createBoard('ops', 'b3', 'Three', asPerson);
      const results = await Promise.allSettled([del, add]);
      // The delete was queued first, so it always wins and the board is refused.
      expect(results[0].status).toBe('fulfilled');
      expect(results[1].status).toBe('rejected');
      expect(((results[1] as PromiseRejectedResult).reason as CommandError).code).toBe('not_found');
      expect(store.list().some((b) => b.id === 'b3')).toBe(false);
    });

    test('a deleted canvas is hidden and refuses writes, restore works once', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.apply('ops', { type: 'canvas.delete' }, asPerson);
      expect(store.canvases.list().map((c) => c.id)).toEqual(['default']);
      expect(store.canvases.has('ops')).toBe(false);
      expect(() => store.canvases.get('ops')).toThrow(CommandError);
      expect((await rejection(store.canvases.apply('ops', rename('X'), asPerson))).code).toBe('not_found');
      expect((await rejection(store.canvases.create('ops', 'Again', '', asPerson))).code).toBe('conflict');
      await store.canvases.apply('ops', { type: 'canvas.restore' }, asPerson);
      expect(store.canvases.has('ops')).toBe(true);
      expect((await rejection(store.canvases.apply('ops', { type: 'canvas.restore' }, asPerson))).code).toBe(
        'conflict',
      );
    });

    test('applies are serialised per canvas', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      const all = await Promise.all(
        Array.from({ length: 10 }, (_, i) => store.canvases.apply('ops', rename(`N${i}`), asPerson)),
      );
      expect(all.map((a) => a.change.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(store.canvases.get('ops').name).toBe('N9');
    });

    test('a failed commit leaves memory and the log unchanged', async () => {
      const flaky = new FlakyBackend(env.backend());
      const store = await open(flaky);
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.canvases.apply('ops', rename('One'), asPerson);
      const doc = store.canvases.get('ops');
      const changes = store.canvases.changes('ops');
      const seen: unknown[] = [];
      store.canvases.subscribe('ops', (a) => seen.push(a));

      flaky.failNextCanvasCommit = true;
      await expect(store.canvases.apply('ops', rename('Two'), asPerson)).rejects.toThrow('simulated commit failure');
      expect(store.canvases.get('ops')).toEqual(doc);
      expect(store.canvases.changes('ops')).toEqual(changes);
      expect(seen).toEqual([]);

      const { change } = await store.canvases.apply('ops', rename('Three'), asPerson);
      expect(change.seq).toBe(2);
      const again = await reopen(store);
      expect(again.canvases.get('ops').name).toBe('Three');
      expect(again.canvases.changes('ops').map((e) => e.seq)).toEqual([1, 2]);
    });

    test('a failed first write of the default canvas can be retried', async () => {
      const flaky = new FlakyBackend(env.backend());
      const store = await open(flaky);
      flaky.failNextCanvasCommit = true;
      await expect(store.canvases.apply('default', rename('Org'), asPerson)).rejects.toThrow('simulated');
      expect(store.canvases.get('default').version).toBe(0);
      const { doc } = await store.canvases.apply('default', rename('Org'), asPerson);
      expect(doc.version).toBe(1);
      expect(await stored(store)).toHaveLength(1);
    });

    test("a board on a canvas storage doesn't hold refuses the open", async () => {
      const backend = env.backend();
      await backend.open();
      await backend.importBoard({
        board: { ...createBoard('b9', 'Nine'), canvasId: 'gone' },
        changes: [],
        snapshots: [],
      });
      await backend.close();
      const error = await BoardStore.open(env.backend(), opts()).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('"b9"');
      expect((error as Error).message).toContain('"gone"');
      // The refused open gave its lock back: a second try fails the same way, not with "already open / in use".
      const again = await BoardStore.open(env.backend(), opts()).catch((e: Error) => e);
      expect((again as Error).message).toContain('"gone"');
    });

    test('canvas writes are refused after close', async () => {
      const store = await open();
      await store.canvases.create('ops', 'Ops', '', asPerson);
      await store.close();
      await expect(store.canvases.create('x', 'X', '', asPerson)).rejects.toThrow('closed');
      await expect(store.canvases.apply('ops', rename('N'), asPerson)).rejects.toThrow('closed');
      await expect(store.canvases.createBoard('ops', 'b1', 'One', asPerson)).rejects.toThrow('closed');
    });

    test('subscribers hear committed changes only', async () => {
      const store = await open();
      const seen: CanvasApplied[] = [];
      const off = store.canvases.subscribe('default', (a) => seen.push(a));
      const { doc, change } = await store.canvases.apply('default', rename('Org'), asAgentSelf);
      expect(seen).toEqual([{ doc, change }]);
      await rejection(store.canvases.apply('default', { type: 'canvas.delete' }, asAgentSelf));
      expect(seen).toHaveLength(1);
      off();
      await store.canvases.apply('default', rename('Org 2'), asAgentSelf);
      expect(seen).toHaveLength(1);
    });

    /** A stage-2 account as it was stored before PR 5: no `orgAdmin` flag, so the next open migrates it. */
    const stage2User = (id: string, over: Partial<User> = {}): User => ({
      id,
      issuer: 'https://login.example',
      subject: id,
      email: `${id}@example.com`,
      name: id,
      role: 'editor',
      disabled: false,
      createdAt: '2026-11-06T09:00:00.000Z',
      lastLoginAt: '2026-11-06T09:00:00.000Z',
      ...over,
    });
    /** An account made since PR 5, which has the flag, so no open migrates it. */
    const user = (id: string): User => stage2User(id, { orgAdmin: false });

    // Characterisation: groups ride in the canvas doc and its log, owners in the board, so every backend carries them.
    test('data stored before phase 3b opens into the legacy fields, and the group migration carries it', async () => {
      // A canvas and a board as PR 5 stored them: the canvas's `groups` and `access`, the board's owning `clusterId`.
      const team = {
        id: 'team',
        name: 'Team',
        parentId: null,
        members: [
          { userId: 'u-ann', role: 'admin' },
          { userId: 'u-bob', role: 'editor' },
        ],
      };
      const groups = [{ id: 'default', name: 'Default group', parentId: null, members: [] }, team];
      const access = [{ userId: 'u-vic', grantedBy: null }];
      const oldCanvas = { ...makeCanvas(), groups, access };
      const oldBoard = { ...createBoard('b1', 'One'), canvasId: 'ops', clusterId: 'team' };
      const writer = env.backend();
      await writer.open();
      for (const id of ['u-ann', 'u-bob', 'u-vic']) await writer.accounts.putUser(user(id));
      await writer.createCanvas(oldCanvas as unknown as CanvasDoc);
      await writer.createBoard(oldBoard as unknown as Board);
      await writer.close();

      const reader = env.backend();
      const [board] = await reader.open();
      const [canvas] = await reader.openCanvases();
      await reader.close();
      expect(board!.board.legacyClusterId).toBe('team');
      expect('clusterId' in board!.board).toBe(false);
      expect(canvas!.doc.legacyGroups).toEqual(groups);
      expect(canvas!.doc.legacyAccess).toEqual(access);
      expect('groups' in canvas!.doc || 'access' in canvas!.doc).toBe(false);

      // The open runs the group migration on it: the team's rights are the board's, then the legacy fields go.
      const store = await open();
      expect(boardAccessOf(store.get('b1'))).toEqual({ admins: ['u-ann'], editors: ['u-bob'], editing: 'named' });
      expect('legacyClusterId' in store.get('b1')).toBe(false);
      expect(Object.keys(store.canvases.get('ops')).filter((k) => k.startsWith('legacy'))).toEqual([]);
      expect((await store.accounts.getUser('u-vic'))?.kind).toBe('viewer');
      const { boards, canvases } = await storedAll(store);
      expect('legacyClusterId' in boards[0]!.board || 'clusterId' in boards[0]!.board).toBe(false);
      const keys = Object.keys(canvases[0]!.doc);
      expect(keys.filter((k) => k.startsWith('legacy') || k === 'groups' || k === 'access')).toEqual([]);
    });

    test('the default canvas stays virtual until it is first written, then is stored', async () => {
      const store = await open();
      expect(Object.keys(store.canvases.get('default')).filter((k) => k.startsWith('legacy'))).toEqual([]);
      expect(await stored(store)).toEqual([]);
      // `stored` closed the first store; open() makes a new one on the same storage, which holds nothing for the default canvas.
      const again = await open();
      await again.canvases.apply('default', { type: 'canvas.update', patch: { name: 'Org' } }, asPerson);
      const [loaded, ...rest] = await stored(again);
      expect(rest).toEqual([]);
      expect(loaded!.doc).toMatchObject({ id: 'default', name: 'Org' });
      expect(loaded!.changes.map((e) => e.command.type)).toEqual(['canvas.update']);
    });

    describe('the role migration', () => {
      const MIGRATION: Actor = { kind: 'agent', agentId: 'migration', initiative: 'self' };
      const legacyKeys = (store: BoardStore) =>
        Object.keys(store.canvases.get('default')).filter((k) => k.startsWith('legacy'));
      const kinds = async (store: BoardStore) =>
        Object.fromEntries((await store.accounts.listUsers()).map((u) => [u.id, u.kind ?? 'member']));
      /** Stage-2 users admin, editor, viewer and a disabled editor, stored as stage 2 left them. */
      const putStage2 = async (store: BoardStore) => {
        await store.accounts.putUser(stage2User('u-admin', { role: 'admin' }));
        await store.accounts.putUser(stage2User('u-editor', { role: 'editor' }));
        await store.accounts.putUser(stage2User('u-viewer', { role: 'viewer' }));
        await store.accounts.putUser(stage2User('u-gone', { role: 'editor', disabled: true }));
      };

      test('the role migration gives everyone what they had: members edit open boards, a viewer is a viewer', async () => {
        const first = await open();
        await putStage2(first);
        const store = await reopen(first);
        const flags = Object.fromEntries((await store.accounts.listUsers()).map((u) => [u.id, u.orgAdmin]));
        expect(flags).toEqual({ 'u-admin': true, 'u-editor': false, 'u-gone': false, 'u-viewer': false });
        expect(await kinds(store)).toEqual({
          'u-admin': 'member',
          'u-editor': 'member',
          'u-gone': 'member',
          'u-viewer': 'viewer',
        });
        // No group, access list or owning group was ever stored: nothing tells this store from a fresh one, so the group
        // migration leaves it alone (Ruling F-b) and the organisation admin reaches admin through the override.
        expect(legacyKeys(store)).toEqual([]);
        expect(store.canvases.get('default').admins).toEqual([]);
        expect(store.canvases.changes('default')).toEqual([]);
        const history = await store.accounts.listOrgLog();
        expect(changeLines(history)).toEqual([
          ['u-admin', 'migrated: role admin, orgAdmin on'],
          ['u-editor', 'migrated: role editor, orgAdmin off'],
          ['u-gone', 'migrated: role editor, orgAdmin off'],
          ['u-viewer', 'kind member -> viewer'],
          ['u-viewer', 'migrated: role viewer, orgAdmin off'],
        ]);
      });

      test('a rerun writes nothing', async () => {
        const first = await open();
        await putStage2(first);
        const migrated = await reopen(first);
        const doc = migrated.canvases.get('default');
        const log = migrated.canvases.changes('default');
        const history = await migrated.accounts.listOrgLog();
        const users = await migrated.accounts.listUsers();
        const again = await reopen(migrated);
        expect(again.canvases.get('default')).toEqual(doc);
        expect(again.canvases.changes('default')).toEqual(log);
        expect(await again.accounts.listOrgLog()).toEqual(history);
        expect(await again.accounts.listUsers()).toEqual(users);
      });

      test('a crash before the flag finishes on reopen without a second kind line', async () => {
        const store = await open();
        await store.accounts.putUser(stage2User('u-viewer', { role: 'viewer' }));
        // The kind change of the migration landed; the process died before the flag was written.
        await store.accounts.setKind('u-viewer', 'viewer', { at: '2026-11-07T09:00:00.000Z', actor: MIGRATION });
        const again = await reopen(store);
        expect((await again.accounts.getUser('u-viewer'))?.orgAdmin).toBe(false);
        expect(changeLines(await again.accounts.listOrgLog())).toEqual([
          ['u-viewer', 'kind member -> viewer'],
          ['u-viewer', 'migrated: role viewer, orgAdmin off'],
        ]);
        expect(again.canvases.changes('default')).toEqual([]);
      });

      test('a stage-2 editor gets no group and no canvas entry', async () => {
        const store = await open();
        await store.accounts.putUser(stage2User('u-editor', { role: 'editor' }));
        const again = await reopen(store);
        expect(legacyKeys(again)).toEqual([]);
        expect(again.canvases.changes('default')).toEqual([]);
        expect(await kinds(again)).toEqual({ 'u-editor': 'member' });
      });

      test('an account that already has a kind keeps it, whatever its stage-2 role says', async () => {
        const store = await open();
        // A new sign-in since UR3a: the stage-2 role is a default, the kind is the account's.
        await store.accounts.putUser(stage2User('u-new', { role: 'viewer', kind: 'member' }));
        const again = await reopen(store);
        expect(await kinds(again)).toEqual({ 'u-new': 'member' });
        expect((await again.accounts.getUser('u-new'))?.orgAdmin).toBe(false);
      });

      test('storage without users writes nothing and the default canvas stays virtual', async () => {
        const store = await open();
        const again = await reopen(store);
        expect(again.canvases.get('default').version).toBe(0);
        expect(await again.accounts.listOrgLog()).toEqual([]);
        expect(await stored(again)).toEqual([]);
      });

      test('a stage-2 admin store: a new sign-in after open is not promoted, and the migrated admin is the last organisation admin', async () => {
        const first = await open();
        await first.accounts.putUser(stage2User('u-admin', { role: 'admin' }));
        const store = await reopen(first);
        // A newcomer the `--admin` rule would match: promotion needs no organisation admin who can administer.
        await store.accounts.putUser(user('u-new'));
        expect(await store.accounts.promoteFirstAdmin('u-new')).toBeNull();
        expect(await store.accounts.countAdmins()).toBe(1);
        const stamp = { at: '2026-11-07T09:00:00.000Z', actor: { kind: 'person', personId: 'u-admin' } as const };
        expect(await store.accounts.changeAccess('u-admin', { orgAdmin: false }, stamp)).toEqual({
          outcome: 'last-admin',
        });
        expect(await store.accounts.changeAccess('u-admin', { disabled: true }, stamp)).toEqual({
          outcome: 'last-admin',
        });
      });
    });

    describe('the saved-view migration', () => {
      const MIGRATION: Actor = { kind: 'agent', agentId: 'migration', initiative: 'self' };
      const saved = (id: string, over: Partial<SavedView> = {}): SavedView => ({
        id,
        name: `View ${id}`,
        filter: { ...EMPTY_FILTER },
        viewport: null,
        ...over,
      });
      /** A board as stage 1 left it: its saved views on the board, nothing on any canvas. */
      const stage1Board = (id: string, views: SavedView[], canvasId?: string): Board => {
        const board = createBoard(id, `Board ${id}`);
        if (canvasId) board.canvasId = canvasId;
        board.views = views;
        return board;
      };
      /** Stores canvases and boards through the backend itself: `BoardStore` migrates on open and refuses `views`. */
      const putRaw = async (canvases: CanvasDoc[], boards: Board[]) => {
        const backend = env.backend();
        await backend.open();
        for (const doc of canvases) await backend.createCanvas(doc);
        for (const board of boards) await backend.createBoard(board);
        await backend.close();
      };
      /** What the migration makes of a saved view, stamped as `view.add` stamps it. */
      const migrated = (boardId: string, view: SavedView): View => ({
        ...legacyView({ id: boardId }, view),
        createdBy: { by: MIGRATION, at: expect.any(String) as unknown as string },
      });
      const boardLog = (store: BoardStore, id: string) => store.changes(id).map((e) => [e.command, e.actor]);
      const canvasLog = (store: BoardStore, id: string) =>
        store.canvases.changes(id).map((e) => [e.command.type, e.actor]);

      /** b1 from before stage 4 (default canvas, never stored) with two saved views; b2 on canvas ops with one. */
      const twoBoards = async () => {
        const b1 = [saved('sv-a', { viewport: 'fitBoard' }), saved('not valid!', { viewport: 'far' })];
        const b2 = [saved('sv-b', { filter: { ...EMPTY_FILTER, hiddenStatusIds: ['done'] } })];
        await putRaw([makeCanvas('ops')], [stage1Board('b1', b1), stage1Board('b2', b2, 'ops')]);
        return { b1, b2 };
      };

      test("the saved-view migration turns every board's views into board-scope views", async () => {
        const { b1, b2 } = await twoBoards();
        const store = await open();
        expect(store.canvases.get('default').views).toEqual(b1.map((v) => migrated('b1', v)));
        expect(store.canvases.get('default').views.map((v) => v.id)).toEqual([
          'b1.sv-a',
          legacyViewId('b1', 'not valid!'),
        ]);
        expect(store.canvases.get('default').views[1]!.target).toEqual({ kind: 'board', id: 'b1', zoom: 'far' });
        expect(store.canvases.get('ops').views).toEqual(b2.map((v) => migrated('b2', v)));
        expect(canvasLog(store, 'default')).toEqual([
          ['view.add', MIGRATION],
          ['view.add', MIGRATION],
        ]);
        expect(canvasLog(store, 'ops')).toEqual([['view.add', MIGRATION]]);
        for (const id of ['b1', 'b2']) {
          expect(store.get(id).views).toEqual([]);
          expect(boardLog(store, id)).toEqual([[{ type: 'config.update', patch: { views: [] } }, MIGRATION]]);
        }
        // Data from before stage 4: the default canvas is stored by its first view.add.
        const kept = await stored(store);
        const defaultCanvas = kept.find((c) => c.doc.id === 'default');
        expect(defaultCanvas?.changes.map((e) => e.command.type)).toEqual(['view.add', 'view.add']);
      });

      test('a rerun writes nothing', async () => {
        await twoBoards();
        const first = await open();
        const state = (store: BoardStore) => ({
          canvases: ['default', 'ops'].map((id) => [store.canvases.get(id), store.canvases.changes(id)]),
          boards: ['b1', 'b2'].map((id) => [store.get(id), store.changes(id)]),
        });
        const before = state(first);
        const again = await reopen(first);
        expect(state(again)).toEqual(before);
      });

      test('a crash after some views finishes on reopen without a second entry', async () => {
        const views = [saved('sv-a'), saved('sv-b', { viewport: 'close' })];
        // The first view.add of the migration landed; the process died before the second and before the board.
        const canvas = createCanvasDoc('default', 'Default canvas', '', null);
        const { doc, resolved, inverse } = applyCanvasCommand(
          canvas,
          { type: 'view.add', view: legacyView({ id: 'b1' }, views[0]!) },
          {
            actor: MIGRATION,
            now: '2026-11-07T09:00:00.000Z',
            boardCount: 1,
            boards: [],
            lanesOf: () => null,
            newId: noNewId,
            replay: true,
          },
        );
        const backend = env.backend();
        await backend.open();
        await backend.createCanvas(canvas);
        await backend.commitCanvas(
          'default',
          { seq: 1, at: '2026-11-07T09:00:00.000Z', actor: MIGRATION, command: resolved, inverse },
          { ...doc, version: 1 },
        );
        await backend.createBoard(stage1Board('b1', views));
        await backend.close();
        const store = await open();
        expect(canvasLog(store, 'default')).toEqual([
          ['view.add', MIGRATION],
          ['view.add', MIGRATION],
        ]);
        expect(store.canvases.get('default').views.map((v) => v.id)).toEqual(['b1.sv-a', 'b1.sv-b']);
        expect(store.get('b1').views).toEqual([]);
        expect(boardLog(store, 'b1')).toEqual([[{ type: 'config.update', patch: { views: [] } }, MIGRATION]]);
      });

      test('over the cap the board keeps its list and the server says why', async () => {
        const full = makeCanvas('ops');
        full.views = Array.from({ length: MAX_SHARED_VIEWS - 1 }, (_, i) => ({
          id: `v-${String(i).padStart(3, '0')}`,
          name: `View ${i}`,
          target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
          filter: null,
          scope: { kind: 'canvas' },
          createdBy: STAMP,
        }));
        const three = [saved('sv-1'), saved('sv-2'), saved('sv-3')];
        await putRaw([full], [stage1Board('b1', three, 'ops'), stage1Board('b2', [saved('sv-x')])]);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const store = await open();
        expect(warn.mock.calls.map((c) => c.join(' '))).toEqual([
          `saved views of board "b1": 2 not migrated: canvas "ops" holds ${MAX_SHARED_VIEWS} views, the most it can`,
        ]);
        warn.mockRestore();
        expect(store.canvases.get('ops').views).toHaveLength(MAX_SHARED_VIEWS);
        expect(store.canvases.get('ops').views.at(-1)?.id).toBe('b1.sv-1');
        expect(store.get('b1').views).toEqual(three);
        expect(store.changes('b1')).toEqual([]);
        expect(store.canvases.get('default').views.map((v) => v.id)).toEqual(['b2.sv-x']);
        expect(store.get('b2').views).toEqual([]);
      });

      test('a saved view with a malformed filter migrates cleaned and open never throws', async () => {
        const ownerIds = Array.from({ length: 600 }, (_, i) => `p-${i}`);
        const filter = {
          ...EMPTY_FILTER,
          hiddenStatusIds: [1, 'done', 'done'],
          ownerIds,
        } as unknown as SavedView['filter'];
        await putRaw([], [stage1Board('b1', [saved('sv-a', { filter })])]);
        const store = await open();
        const [view] = store.canvases.get('default').views;
        expect(view?.filter?.board?.state).toEqual({
          ...EMPTY_FILTER,
          hiddenStatusIds: ['done'],
          ownerIds: ownerIds.slice(0, 500),
        });
        expect(store.get('b1').views).toEqual([]);
      });

      test('a view squatting a migrated id counts as migrated only when it is the same view', async () => {
        // A view under b1.sv-a that isn't what the migration makes of sv-a (stored before dotted ids were reserved).
        const squat: View = {
          ...legacyView({ id: 'b1' }, saved('sv-a')),
          name: 'Someone else',
          createdBy: STAMP,
        };
        const same: View = { ...legacyView({ id: 'b2' }, saved('sv-c')), createdBy: STAMP };
        const canvas = createCanvasDoc('default', 'Default canvas', '', null);
        canvas.views = [squat, same];
        const views = [saved('sv-a'), saved('sv-b')];
        await putRaw([canvas], [stage1Board('b1', views), stage1Board('b2', [saved('sv-c')])]);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const store = await open();
        expect(warn.mock.calls.map((c) => c.join(' '))).toEqual([
          'saved view "sv-a" of board "b1" not migrated: view id "b1.sv-a" is taken by a different view',
        ]);
        warn.mockRestore();
        expect(store.canvases.get('default').views.map((v) => v.id)).toEqual(['b1.sv-a', 'b2.sv-c', 'b1.sv-b']);
        expect(store.canvases.get('default').views[0]).toEqual(squat);
        expect(store.get('b1').views).toEqual(views);
        expect(store.changes('b1')).toEqual([]);
        // The same view counts as migrated: b2's list is emptied without a second view.add.
        expect(store.get('b2').views).toEqual([]);
        expect(canvasLog(store, 'default')).toEqual([['view.add', MIGRATION]]);
        // Nobody else can make a dotted id now, not even an agent calling itself "migration".
        for (const actor of [asPerson, MIGRATION]) {
          const err = await rejection(
            store.canvases.apply('default', { type: 'view.add', view: legacyView({ id: 'b1' }, saved('sv-z')) }, actor),
          );
          expect(err.code).toBe('invalid');
        }
      });

      test('two saved ids that map to one view id: the second is logged, not lost', async () => {
        // "my view!" hashes to hf3b35b9f3813d14f, which is also a valid saved id of its own.
        const views = [saved('my view!'), saved('hf3b35b9f3813d14f')];
        expect(new Set(views.map((v) => legacyViewId('b1', v.id))).size).toBe(1);
        await putRaw([], [stage1Board('b1', views)]);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const store = await open();
        expect(warn.mock.calls.map((c) => c.join(' '))).toEqual([
          'saved view "hf3b35b9f3813d14f" of board "b1" not migrated: view id "b1.hf3b35b9f3813d14f" is taken by a different view',
        ]);
        warn.mockRestore();
        expect(store.canvases.get('default').views.map((v) => v.name)).toEqual(['View my view!']);
        expect(store.get('b1').views).toEqual(views);
      });

      test('a saved view that still cannot be added is logged and its board keeps the list', async () => {
        const gone = makeCanvas('ops');
        gone.deleted = STAMP;
        const views = [saved('sv-a')];
        await putRaw([gone], [stage1Board('b1', views, 'ops'), stage1Board('b2', [saved('sv-b')])]);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const store = await open();
        expect(warn.mock.calls.map((c) => c.join(' '))).toEqual([
          'saved view "sv-a" of board "b1" not migrated: canvas "ops" not found',
        ]);
        warn.mockRestore();
        expect(store.get('b1').views).toEqual(views);
        expect(store.changes('b1')).toEqual([]);
        expect(store.get('b2').views).toEqual([]);
      });
    });

    describe('links', () => {
      // Characterisation: links ride in the canvas doc and its log, which every backend already stores whole.
      test('links survive commit and reopen', async () => {
        const store = await open();
        await linkBoards(store);
        const steps = await linkSteps(store);
        const doc = store.canvases.get('ops');
        const log = store.canvases.changes('ops');
        expect(doc.links.map((l) => [l.id, l.state, l.approval])).toEqual([['l1', 'active', 'admin']]);
        expect(log.slice(-steps).map((e) => e.command.type)).toEqual([
          'link.add',
          'link.decide',
          'link.add',
          'link.remove',
        ]);
        const again = await reopen(store);
        expect(again.canvases.get('ops')).toEqual(doc);
        expect(again.canvases.changes('ops')).toEqual(log);
      });
    });
  });
}
