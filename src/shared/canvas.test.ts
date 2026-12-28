import { describe, expect, test } from 'vitest';
import { type Area, areaAround, areaFit } from './areas';
import {
  applyCanvasCommand,
  boardSpotAt,
  type CanvasApplyContext,
  type CanvasCommand,
  type CanvasDoc,
  canvasOf,
  createCanvasDoc,
  DEFAULT_CANVAS_ID,
  placementOf,
  readCanvasDoc,
  validateCanvasDoc,
} from './canvas';
import { CommandError } from './commands';
import { type BoardFrameSize, type BoardPlacement, frameRectOf, MAX_PLACEMENT } from './framePlacement';
import { noNewId } from './ids';
import type { CanvasLink } from './links';
import { canvasCommandNeeds } from './permissions';
import { asPerson } from './testing';

const now = '2026-11-05T10:00:00.000Z';
const ctx = (boardCount = 0, boards: BoardFrameSize[] = []): CanvasApplyContext => ({
  actor: asPerson,
  now,
  boardCount,
  boards,
  lanesOf: () => null,
  newId: noNewId,
});
/** A context whose `newId` hands out `ids` in order. */
const ctxWith = (boards: BoardFrameSize[], ids = ['n1', 'n2']): CanvasApplyContext => {
  const queue = [...ids];
  return {
    actor: asPerson,
    now,
    boardCount: boards.length,
    boards,
    lanesOf: () => null,
    newId: () => {
      const id = queue.shift();
      if (!id) throw new Error('no more ids');
      return id;
    },
  };
};
const doc = (over: Partial<CanvasDoc> = {}): CanvasDoc => ({ ...createCanvasDoc('ops', 'A', 'd', null), ...over });

function codeOf(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a CommandError');
}

describe('canvas docs', () => {
  test('createCanvasDoc gives a valid version-0 doc', () => {
    const d = createCanvasDoc('ops', 'Ops', '', null);
    expect(validateCanvasDoc(d)).toEqual([]);
    expect(d.version).toBe(0);
    expect(d.deleted).toBeNull();
  });

  test('ids, names and descriptions are validated', () => {
    for (const id of ['_accounts', '../x', 'Ops', '', 'a'.repeat(64)]) {
      expect(validateCanvasDoc(doc({ id }))).toHaveLength(1);
    }
    expect(validateCanvasDoc(doc({ name: '   ' }))).toHaveLength(1);
    expect(validateCanvasDoc(doc({ name: 'n'.repeat(121) }))).toHaveLength(1);
    expect(validateCanvasDoc(doc({ description: 'd'.repeat(2001) }))).toHaveLength(1);
  });

  test('readCanvasDoc adds an empty views list', () => {
    const old = { id: 'ops', name: 'Ops', description: '', version: 0 };
    const read = readCanvasDoc(old);
    expect(read.views).toEqual([]);
    expect(validateCanvasDoc(read)).toEqual([]);
    expect(createCanvasDoc('ops', 'Ops', '', null).views).toEqual([]);
  });

  test('readCanvasDoc fills missing fields and refuses a wrong shape', () => {
    const { deleted: _deleted, ...raw } = doc();
    expect(readCanvasDoc(raw).deleted).toBeNull();
    expect(() => readCanvasDoc({ id: 3 })).toThrow();
  });

  test('readCanvasDoc refuses a createdBy or deleted that is not null or a stamp', () => {
    for (const bad of [
      'yes',
      3,
      true,
      [],
      {},
      { by: asPerson },
      { at: now },
      { by: 'x', at: now },
      { by: asPerson, at: 5 },
    ]) {
      expect(() => readCanvasDoc({ ...doc(), createdBy: bad })).toThrow(/createdBy/);
      expect(() => readCanvasDoc({ ...doc(), deleted: bad })).toThrow(/deleted/);
    }
    const stamp = { by: asPerson, at: now };
    expect(readCanvasDoc({ ...doc(), createdBy: stamp, deleted: stamp })).toMatchObject({
      createdBy: stamp,
      deleted: stamp,
    });
  });

  test('canvasOf', () => {
    expect(canvasOf({})).toBe(DEFAULT_CANVAS_ID);
    expect(canvasOf({ canvasId: 'ops' })).toBe('ops');
  });
});

describe('applyCanvasCommand', () => {
  test('canvas.update renames and its inverse restores only the touched keys', () => {
    const d = doc();
    const r = applyCanvasCommand(d, { type: 'canvas.update', patch: { name: ' B ' } }, ctx());
    expect(r.doc.name).toBe('B');
    expect(r.doc.description).toBe('d');
    expect(r.resolved).toEqual({ type: 'canvas.update', patch: { name: 'B' } });
    expect(r.inverse).toEqual({ type: 'canvas.update', patch: { name: 'A' } });
    expect(d.name).toBe('A');
  });

  test('canvas.update refuses unknown and unsafe keys', () => {
    for (const patch of [{ id: 'x' }, { version: 3 }, JSON.parse('{"__proto__":{}}')]) {
      const e = codeOf(() => applyCanvasCommand(doc(), { type: 'canvas.update', patch } as CanvasCommand, ctx()));
      expect(e.code).toBe('invalid');
    }
  });

  test('canvas.delete sets a tombstone and canvas.restore clears it', () => {
    const del = applyCanvasCommand(doc(), { type: 'canvas.delete' }, ctx());
    expect(del.doc.deleted).toEqual({ by: asPerson, at: now });
    expect(del.inverse).toEqual({ type: 'canvas.restore' });
    const back = applyCanvasCommand(del.doc, del.inverse!, ctx());
    expect(back.doc.deleted).toBeNull();
    expect(back.inverse).toEqual({ type: 'canvas.delete' });
  });

  test('canvas.delete is refused for default and while boards are on it', () => {
    expect(codeOf(() => applyCanvasCommand(doc({ id: 'default' }), { type: 'canvas.delete' }, ctx())).code).toBe(
      'invalid',
    );
    const one = codeOf(() => applyCanvasCommand(doc(), { type: 'canvas.delete' }, ctx(1)));
    expect(one.code).toBe('invalid');
    expect(one.message).toContain('1 board');
    expect(one.message).not.toContain('1 boards');
    const two = codeOf(() => applyCanvasCommand(doc(), { type: 'canvas.delete' }, ctx(2)));
    expect(two.message).toContain('2 boards');
  });

  test('restore of a canvas that is not deleted is a conflict, and delete of a deleted canvas is a conflict', () => {
    expect(codeOf(() => applyCanvasCommand(doc(), { type: 'canvas.restore' }, ctx())).code).toBe('conflict');
    const deleted = doc({ deleted: { by: asPerson, at: now } });
    expect(codeOf(() => applyCanvasCommand(deleted, { type: 'canvas.delete' }, ctx())).code).toBe('conflict');
  });

  test('a resolved command replays to the same doc', () => {
    const d = doc();
    const r = applyCanvasCommand(d, { type: 'canvas.update', patch: { name: ' B ', description: 'x' } }, ctx());
    expect(applyCanvasCommand(d, r.resolved, ctx()).doc).toEqual(r.doc);
  });
});

describe('placements', () => {
  const a = { id: 'a', width: 500, height: 400 };
  const b = { id: 'b', width: 500, height: 400 };
  const place = (d: CanvasDoc, cmd: CanvasCommand, boards = [a, b]) =>
    applyCanvasCommand(d, cmd, ctx(boards.length, boards));
  const placed = (x: number, y: number) => ({ x, y, areaId: null });

  test('placeBoard places a board and its inverse unplaces it', () => {
    const r = place(doc(), { type: 'canvas.placeBoard', boardId: 'a', x: 10.4, y: -3.6 }, [a]);
    expect(r.doc.placements.a).toEqual({ x: 10, y: -4, areaId: null });
    expect(r.resolved).toEqual({ type: 'canvas.placeBoard', boardId: 'a', x: 10, y: -4, areaId: null });
    expect(r.inverse).toEqual({ type: 'canvas.unplaceBoard', boardId: 'a' });
  });

  test('moving a placed board inverts to its previous placement', () => {
    const d = doc({ placements: { a: placed(0, 0) } });
    const r = place(d, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 0 });
    expect(r.doc.placements.a).toEqual(placed(900, 0));
    expect(r.inverse).toEqual({ type: 'canvas.placeBoard', boardId: 'a', x: 0, y: 0, areaId: null });
  });

  test('placeBoard refuses an overlap with a placed board', () => {
    const d = doc({ placements: { a: placed(0, 0) } });
    const e = codeOf(() => place(d, { type: 'canvas.placeBoard', boardId: 'b', x: 499, y: 0 }));
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('overlap');
    expect(place(d, { type: 'canvas.placeBoard', boardId: 'b', x: 500, y: 0 }).doc.placements.b).toBeDefined();
  });

  test("placeBoard refuses what isn't on the canvas or out of range", () => {
    expect(codeOf(() => place(doc(), { type: 'canvas.placeBoard', boardId: 'nope', x: 0, y: 0 })).code).toBe(
      'not_found',
    );
    for (const x of [Number.POSITIVE_INFINITY, 1_000_001, Number.NaN]) {
      expect(codeOf(() => place(doc(), { type: 'canvas.placeBoard', boardId: 'a', x, y: 0 })).code).toBe('invalid');
    }
    expect(codeOf(() => place(doc(), { type: 'canvas.placeBoard', boardId: 'a', x: 0, y: 0, areaId: 'z' })).code).toBe(
      'not_found',
    );
  });

  test('placeBoard never stores a negative zero', () => {
    const r = place(doc(), { type: 'canvas.placeBoard', boardId: 'a', x: -0.4, y: -0 }, [a]);
    expect(Object.is(r.doc.placements.a!.x, 0)).toBe(true);
    expect(Object.is(r.doc.placements.a!.y, 0)).toBe(true);
    expect(Object.is((r.resolved as { x: number }).x, 0)).toBe(true);
  });

  test('a logged placeBoard replays without the boards that existed then', () => {
    const live = place(doc(), { type: 'canvas.placeBoard', boardId: 'a', x: 30, y: 40 }, [a]);
    const replayed = applyCanvasCommand(doc(), live.resolved, { ...ctx(0, []), replay: true });
    expect(replayed.doc).toEqual(live.doc);
    // Without the flag the same entry needs its board, and an overlap with a placed one is refused.
    expect(codeOf(() => applyCanvasCommand(doc(), live.resolved, ctx(0, []))).code).toBe('not_found');
    const d = doc({ placements: { b: placed(30, 40) } });
    expect(codeOf(() => place(d, live.resolved)).code).toBe('invalid');
    expect(applyCanvasCommand(d, live.resolved, { ...ctx(2, [a, b]), replay: true }).doc.placements.a).toEqual(
      placed(30, 40),
    );
    // The shape check still runs on replay.
    const bad = { type: 'canvas.placeBoard', boardId: 'a', x: 2_000_000, y: 0 } as CanvasCommand;
    expect(codeOf(() => applyCanvasCommand(doc(), bad, { ...ctx(0, []), replay: true })).code).toBe('invalid');
  });

  test('unplaceBoard removes the placement and inverts to it', () => {
    const d = doc({ placements: { a: placed(7, 8) } });
    const r = place(d, { type: 'canvas.unplaceBoard', boardId: 'a' });
    expect(r.doc.placements).toEqual({});
    expect(r.inverse).toEqual({ type: 'canvas.placeBoard', boardId: 'a', x: 7, y: 8, areaId: null });
    expect(codeOf(() => place(doc(), { type: 'canvas.unplaceBoard', boardId: 'a' })).code).toBe('invalid');
  });

  test('placementOf lays out unplaced boards in a row', () => {
    const c = { id: 'c', width: 300, height: 100 };
    const row = placementOf({ placements: { a: placed(100, 50) }, areas: [] }, [c, b, a]);
    expect(row.get('a')).toEqual(placed(100, 50));
    expect(row.get('b')).toEqual(placed(100 + 500 + 400, 50));
    expect(row.get('c')).toEqual(placed(1000 + 500 + 400, 50));
    const none = placementOf({ placements: {}, areas: [] }, [b, a]);
    expect(none.get('a')).toEqual(placed(0, 0));
    expect(none.get('b')).toEqual(placed(900, 0));
  });

  test('frameRectOf', () => {
    expect(frameRectOf(placed(5, 6), a)).toEqual({ x: 5, y: 6, w: 500, h: 400 });
  });

  test('readCanvasDoc gives old docs an empty placements map', () => {
    const { placements: _p, ...old } = doc();
    const read = readCanvasDoc(old);
    expect(read.placements).toEqual({});
    expect(validateCanvasDoc(read)).toEqual([]);
  });

  test('validateCanvasDoc checks each placement', () => {
    expect(validateCanvasDoc(doc({ placements: { a: { x: 1.5, y: 0, areaId: null } } }))).toHaveLength(1);
    expect(validateCanvasDoc(doc({ placements: { a: { x: 2_000_000, y: 0, areaId: null } } }))).toHaveLength(1);
    expect(validateCanvasDoc(doc({ placements: { a: { x: 0, y: 0, areaId: 'z' } } }))).toHaveLength(1);
  });
});

describe('canvas docs with areas', () => {
  const area = { id: 'ar', title: 'Area', x: 600, y: 10, width: 1000, height: 500 };

  test('readCanvasDoc gives old docs an empty areas list', () => {
    const { areas: _a, ...old } = doc();
    const read = readCanvasDoc(old);
    expect(read.areas).toEqual([]);
    expect(validateCanvasDoc(read)).toEqual([]);
  });

  test('a placement naming an unknown area is invalid', () => {
    const d = doc({ placements: { a: { x: 0, y: 0, areaId: 'nope' } } });
    expect(validateCanvasDoc(d)).toEqual(['placement of board "a" names unknown area "nope"']);
    const missing = doc({ placements: { a: { x: 0, y: 0 } as BoardPlacement } });
    expect(validateCanvasDoc(missing)).toEqual(['placement of board "a" is missing its areaId']);
    expect(validateCanvasDoc({ ...d, areas: [area], placements: { a: { x: 0, y: 0, areaId: 'ar' } } })).toEqual([]);
  });

  test('placementOf starts the row right of the areas', () => {
    const a = { id: 'a', width: 500, height: 400 };
    const b = { id: 'b', width: 300, height: 200 };
    const row = placementOf({ placements: { a: { x: 0, y: 30, areaId: null } }, areas: [area] }, [a, b]);
    expect(row.get('b')).toEqual({ x: 1600 + 400, y: 10, areaId: null });
    expect(placementOf({ placements: {}, areas: [area] }, [b]).get('b')).toEqual({ x: 2000, y: 10, areaId: null });
  });
});

describe('area commands', () => {
  const a = { id: 'a', width: 500, height: 400 };
  const b = { id: 'b', width: 500, height: 400 };
  const c = { id: 'c', width: 500, height: 400 };
  const boards = [a, b, c];
  const run = (d: CanvasDoc, cmd: CanvasCommand, sizes: BoardFrameSize[] = boards) =>
    applyCanvasCommand(d, cmd, ctxWith(sizes));
  const err = (d: CanvasDoc, cmd: CanvasCommand) => codeOf(() => run(d, cmd));
  const ar = (id: string, x: number, y: number, width: number, height: number, over: Partial<Area> = {}): Area => ({
    id,
    title: id,
    x,
    y,
    width,
    height,
    ...over,
  });
  const loose = (x: number, y: number): BoardPlacement => ({ x, y, areaId: null });
  const inArea = (areaId: string, x: number, y: number): BoardPlacement => ({ x, y, areaId });
  const png = 'data:image/png;base64,AAAA';
  const rect = (areaId: string, x: number, y: number, width: number, height: number) => ({
    areaId,
    x,
    y,
    width,
    height,
  });
  /** An inverse's rect: set only while the area is still at `from`, the rect the change produced. */
  const undoRect = (r: ReturnType<typeof rect>, from: ReturnType<typeof rect>) => {
    const { areaId: _id, ...expected } = from;
    return { ...r, expected };
  };
  /** Area A fitted exactly around a at (48, 112) and b at (648, 112). */
  const withA = (over: Partial<CanvasDoc> = {}) =>
    doc({
      areas: [ar('A', 0, 0, 1196, 560)],
      placements: { a: inArea('A', 48, 112), b: inArea('A', 648, 112) },
      ...over,
    });

  test('area.add adds an area with a generated id and removes it on undo', () => {
    const d = doc();
    const r = run(d, { type: 'area.add', area: { title: ' Payments ', x: 0, y: 0, width: 1900, height: 1100 } });
    const added = { id: 'n1', title: 'Payments', x: 0, y: 0, width: 1900, height: 1100 };
    expect(r.resolved).toEqual({ type: 'area.add', area: added });
    expect(r.doc.areas).toEqual([added]);
    expect(r.inverse).toEqual({ type: 'area.remove', areaId: 'n1' });
    expect(run(r.doc, r.inverse!).doc).toEqual(d);
  });

  test('area.add with boardIds fits around them and refuses a loose board in the way', () => {
    const d = doc({ placements: { a: loose(0, 0), b: loose(600, 0) } });
    const cmd: CanvasCommand = {
      type: 'area.add',
      area: { title: 'P', x: -48, y: -112, width: 480, height: 320 },
      boardIds: ['b', 'a'],
    };
    const r = run(d, cmd);
    expect(r.resolved).toEqual({
      type: 'area.add',
      area: { id: 'n1', title: 'P', x: -48, y: -112, width: 1196, height: 560 },
      boardIds: ['a', 'b'],
    });
    expect(r.doc.placements).toEqual({ a: inArea('n1', 0, 0), b: inArea('n1', 600, 0) });
    expect(run(r.doc, r.inverse!).doc).toEqual(d);
    const crowded = doc({ placements: { ...d.placements, c: loose(300, 420) } });
    const e = err(crowded, cmd);
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('would overlap board "c"');
  });

  test('area.add refuses overlap with an area, a 65th area, bad looks and short sizes', () => {
    const one = doc({ areas: [ar('X', 0, 0, 480, 320)] });
    const at = (x: number, y: number, over: object = {}): CanvasCommand => ({
      type: 'area.add',
      area: { title: 'N', x, y, width: 480, height: 320, ...over },
    });
    expect(err(one, at(400, 0)).message).toContain('would overlap area "X"');
    expect(run(one, at(480, 0)).doc.areas).toHaveLength(2);
    const full = doc({ areas: Array.from({ length: 64 }, (_, i) => ar(`a${i}`, i * 480, 0, 480, 320)) });
    expect(err(full, at(0, 1000)).message).toContain('a canvas holds at most 64 areas');
    expect(err(doc(), at(0, 0, { icon: 'Nope' }))).toEqual({
      code: 'invalid',
      message: 'area n1: unknown icon "Nope"',
    });
    expect(err(doc(), at(0, 0, { icon: 'Users', image: png })).message).toContain('both an icon and an image');
    expect(err(doc(), at(0, 0, { width: 479 })).message).toContain('size must be whole numbers of at least 480 x 320');
    expect(err(doc(), at(0, 0, { height: 319 })).message).toContain('size must be');
    expect(err(doc({ areas: [ar('X', 0, 0, 480, 320)] }), at(0, 1000, { id: 'X' })).message).toContain(
      'area "X" already exists',
    );
  });

  test('area.update patches only touched keys; an icon clears a logo; undo restores both', () => {
    const d = doc({ areas: [ar('A', 0, 0, 480, 320, { image: png, description: 'd', color: 'blue' })] });
    const r = run(d, { type: 'area.update', areaId: 'A', patch: { icon: 'Rocket' } });
    expect(r.doc.areas[0]).toEqual(ar('A', 0, 0, 480, 320, { icon: 'Rocket', description: 'd', color: 'blue' }));
    expect(r.inverse).toEqual({ type: 'area.update', areaId: 'A', patch: { icon: null, image: png } });
    expect(run(r.doc, r.inverse!).doc).toEqual(d);
    const cleared = run(d, { type: 'area.update', areaId: 'A', patch: { description: null, title: ' T ' } });
    expect(cleared.doc.areas[0]).toEqual(ar('A', 0, 0, 480, 320, { title: 'T', image: png, color: 'blue' }));
    expect(cleared.resolved).toEqual({ type: 'area.update', areaId: 'A', patch: { description: null, title: 'T' } });
    expect(cleared.inverse).toEqual({ type: 'area.update', areaId: 'A', patch: { description: 'd', title: 'A' } });
    expect(run(cleared.doc, cleared.inverse!).doc).toEqual(d);
    const bad = { type: 'area.update', areaId: 'A', patch: { x: 5 } } as unknown as CanvasCommand;
    expect(err(d, bad).message).toContain('cannot be patched');
    const both = { type: 'area.update', areaId: 'A', patch: { icon: 'Rocket', image: png } } as CanvasCommand;
    expect(err(d, both)).toEqual({ code: 'invalid', message: 'area "A": has both an icon and an image' });
    expect(err(d, { type: 'area.update', areaId: 'Z', patch: { title: 'x' } }).code).toBe('not_found');
  });

  test('area.move moves the area and its boards in one change', () => {
    const d = withA({ placements: { ...withA().placements, c: loose(3000, 0) } });
    const r = run(d, { type: 'area.move', areaId: 'A', x: 300.2, y: -40 });
    expect(r.resolved).toEqual({ type: 'area.move', areaId: 'A', x: 300, y: -40 });
    expect(r.doc.areas[0]).toMatchObject({ x: 300, y: -40, width: 1196, height: 560 });
    expect(r.doc.placements).toEqual({ a: inArea('A', 348, 72), b: inArea('A', 948, 72), c: loose(3000, 0) });
    expect(r.inverse).toEqual({ type: 'area.move', areaId: 'A', x: 0, y: 0 });
    expect(run(r.doc, r.inverse!).doc).toEqual(d);
    const near = withA({ areas: [...withA().areas, ar('B', 0, 1000, 480, 320)] });
    expect(err(near, { type: 'area.move', areaId: 'A', x: 0, y: 600 }).message).toContain(
      'area "A" would overlap area "B"',
    );
    expect(err(d, { type: 'area.move', areaId: 'A', x: 2000, y: 0 }).message).toContain(
      'area "A" would overlap board "c"',
    );
  });

  test('area.move changes placements only', () => {
    const sizes = boards.map((s) => Object.freeze({ ...s }));
    const d = withA();
    const r = run(d, { type: 'area.move', areaId: 'A', x: 10, y: 20 }, sizes);
    const { areas: _a, placements: _p, ...rest } = r.doc;
    const { areas: _a0, placements: _p0, ...restBefore } = d;
    expect(rest).toEqual(restBefore);
    expect(sizes).toEqual(boards);
  });

  test('area.resize refuses cutting off a member; Fit to boards restores with its inverse', () => {
    const e = err(withA(), { type: 'area.resize', areaId: 'A', x: 0, y: 0, width: 1195, height: 560 });
    expect(e).toEqual({ code: 'invalid', message: 'area "A" must hold its boards' });
    const big = withA({ areas: [ar('A', -100, -100, 2000, 1000)] });
    const frames = ['a', 'b'].map((id) => frameRectOf(big.placements[id]!, a));
    const fit = areaAround(frames);
    const r = run(big, { type: 'area.resize', areaId: 'A', x: fit.x, y: fit.y, width: fit.w, height: fit.h });
    expect(r.doc.areas[0]).toEqual(ar('A', 0, 0, 1196, 560));
    expect(r.inverse).toEqual({ type: 'area.resize', areaId: 'A', x: -100, y: -100, width: 2000, height: 1000 });
    expect(run(r.doc, r.inverse!).doc).toEqual(big);
  });

  test('area.remove leaves boards where they are; undo re-adds them', () => {
    const d = withA({ areas: [ar('A', 0, 0, 1196, 560, { icon: 'Users', description: 'd' })] });
    const r = run(d, { type: 'area.remove', areaId: 'A' });
    expect(r.resolved).toEqual({ type: 'area.remove', areaId: 'A' });
    expect(r.doc.areas).toEqual([]);
    expect(r.doc.placements).toEqual({ a: loose(48, 112), b: loose(648, 112) });
    expect(r.inverse).toEqual({ type: 'area.add', area: d.areas[0], boardIds: ['a', 'b'], boardsInside: true });
    expect(run(r.doc, r.inverse!).doc).toEqual(d);
  });

  test('undoing area.remove is refused when a member has moved on', () => {
    const removed = run(withA({ areas: [...withA().areas, ar('Y', 0, 1000, 1900, 1100)] }), {
      type: 'area.remove',
      areaId: 'A',
    });
    const joined = run(removed.doc, { type: 'canvas.placeBoard', boardId: 'b', x: 48, y: 1112, areaId: 'Y' }).doc;
    const e = err(joined, removed.inverse!);
    expect(e.code).toBe('invalid');
    expect(e.message).toContain('board "b" is in area "Y"');

    const removed2 = run(withA({ areas: [...withA().areas, ar('Z', 0, -700, 1900, 640)] }), {
      type: 'area.remove',
      areaId: 'A',
    });
    const moved = run(removed2.doc, { type: 'canvas.placeBoard', boardId: 'a', x: 48, y: 50 }).doc;
    expect(err(moved, removed2.inverse!).message).toContain('area "A" would overlap area "Z"');
  });

  test('undoing area.remove is refused when a member has moved out of the old rect, never re-adding a huge area', () => {
    const removed = run(withA(), { type: 'area.remove', areaId: 'A' });
    const far = run(removed.doc, { type: 'canvas.placeBoard', boardId: 'a', x: 8000, y: 3000 }).doc;
    expect(err(far, removed.inverse!)).toEqual({ code: 'invalid', message: 'board "a" is not inside area "A"' });
    // A member that only grew through its lanes still comes back, and the area grows around it.
    const back = run(removed.doc, removed.inverse!, [a, { ...b, height: 600 }, c]);
    expect(back.doc.areas[0]).toEqual(ar('A', 0, 0, 1196, 760));
    expect(back.doc.placements.b).toEqual(inArea('A', 648, 112));
  });

  test('placeBoard into an area grows it in the same change', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)], placements: { a: loose(0, 2000) } });
    const r = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' });
    expect(r.doc.placements.a).toEqual(inArea('A', 900, 200));
    expect(r.doc.areas[0]).toEqual(ar('A', 0, 0, 1448, 648));
    expect(r.resolved).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'a',
      x: 900,
      y: 200,
      areaId: 'A',
      areaRects: [rect('A', 0, 0, 1448, 648)],
    });
    expect(r.inverse).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'a',
      x: 0,
      y: 2000,
      areaId: null,
      areaRects: [undoRect(rect('A', 0, 0, 1000, 600), rect('A', 0, 0, 1448, 648))],
    });
    // From the unplaced row, the inverse takes the board off the canvas and shrinks the area back.
    const fresh = doc({ areas: [ar('A', 0, 0, 1000, 600)] });
    const r2 = run(fresh, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' });
    expect(r2.inverse).toEqual({
      type: 'canvas.unplaceBoard',
      boardId: 'a',
      areaRects: [undoRect(rect('A', 0, 0, 1000, 600), rect('A', 0, 0, 1448, 648))],
    });
    expect(run(r2.doc, r2.inverse!).doc).toEqual(fresh);
  });

  test('placeBoard refuses a top-left corner outside the area', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)] });
    for (const [x, y] of [
      [-1, 100],
      [100, -1],
      [1000, 100],
      [100, 600],
    ] as const) {
      const e = err(d, { type: 'canvas.placeBoard', boardId: 'a', x, y, areaId: 'A' });
      expect(e).toEqual({ code: 'invalid', message: 'board "a" is not inside area "A"' });
    }
  });

  test('undo of a drop from loose into an area takes the board out and shrinks the area', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)], placements: { a: loose(0, 2000) } });
    const r = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' });
    const back = run(r.doc, r.inverse!);
    expect(back.doc).toEqual(d);
    expect(back.resolved).toMatchObject({ areaRects: [rect('A', 0, 0, 1000, 600)] });
    expect(back.inverse).toMatchObject({
      areaRects: [undoRect(rect('A', 0, 0, 1448, 648), rect('A', 0, 0, 1000, 600))],
    });
  });

  test("undoing a drop never reverts someone else's move or resize of the area", () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)], placements: { a: loose(0, 2000) } });
    const drop = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' });
    const moved = run(drop.doc, { type: 'area.move', areaId: 'A', x: 300, y: 0 }).doc;
    const undo = run(moved, drop.inverse!);
    expect(undo.doc.areas[0]).toEqual(ar('A', 300, 0, 1448, 648));
    expect(undo.doc.placements.a).toEqual(loose(0, 2000));
    expect(undo.resolved).toEqual({ type: 'canvas.placeBoard', boardId: 'a', x: 0, y: 2000, areaId: null });
    const resized = run(drop.doc, { type: 'area.resize', areaId: 'A', x: 0, y: 0, width: 2000, height: 1000 }).doc;
    expect(run(resized, drop.inverse!).doc.areas[0]).toEqual(ar('A', 0, 0, 2000, 1000));
  });

  test('undo of a move from one area to another restores both', () => {
    const d = doc({
      areas: [ar('X', 0, 0, 1196, 560), ar('Y', 2000, 0, 1000, 600)],
      placements: { a: inArea('X', 48, 112) },
    });
    const r = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 2900, y: 200, areaId: 'Y' });
    expect(r.doc.areas).toEqual([ar('X', 0, 0, 1196, 560), ar('Y', 2000, 0, 1448, 648)]);
    const yOld = rect('Y', 2000, 0, 1000, 600);
    const yGrown = rect('Y', 2000, 0, 1448, 648);
    expect(r.resolved).toMatchObject({ areaRects: [yGrown] });
    expect(r.inverse).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'a',
      x: 48,
      y: 112,
      areaId: 'X',
      areaRects: [undoRect(yOld, yGrown)],
    });
    const back = run(r.doc, r.inverse!);
    expect(back.doc).toEqual(d);
    expect(back.resolved).toEqual({ ...r.inverse, areaRects: [yOld] });
    expect(back.inverse).toEqual({ ...r.resolved, areaRects: [undoRect(yGrown, yOld)] });
    expect(run(back.doc, back.inverse!).doc).toEqual(r.doc);
  });

  test('a loose board may not overlap an area', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)] });
    expect(err(d, { type: 'canvas.placeBoard', boardId: 'a', x: 800, y: 300 })).toEqual({
      code: 'invalid',
      message: 'board "a" would overlap area "A"',
    });
    expect(run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 1000, y: 300 }).doc.placements.a).toEqual(
      loose(1000, 300),
    );
  });

  test('growing into a neighbour is refused', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600), ar('B', 1100, 0, 1000, 600)] });
    const e = err(d, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' });
    expect(e).toEqual({ code: 'invalid', message: 'area "A" would overlap area "B"' });
    const withC = doc({ areas: [ar('A', 0, 0, 1000, 600)], placements: { c: loose(1420, 0) } });
    expect(err(withC, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' }).message).toBe(
      'area "A" would overlap board "c"',
    );
  });

  test("moving a board out of an area keeps the area's size", () => {
    const d = withA();
    const r = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 3000, y: 0, areaId: null });
    expect(r.doc.areas).toEqual(d.areas);
    expect(r.doc.placements.a).toEqual(loose(3000, 0));
    expect(r.resolved).toEqual({ type: 'canvas.placeBoard', boardId: 'a', x: 3000, y: 0, areaId: null });
    expect(r.inverse).toEqual({ type: 'canvas.placeBoard', boardId: 'a', x: 48, y: 112, areaId: 'A' });
    expect(run(r.doc, r.inverse!).doc).toEqual(d);
  });

  test('undoing a drop re-fits to the members still inside', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)], placements: { a: loose(0, 2000), b: loose(600, 2000) } });
    const dropA = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 900, y: 200, areaId: 'A' });
    expect(dropA.doc.areas[0]).toEqual(ar('A', 0, 0, 1448, 648));
    const dropB = run(dropA.doc, { type: 'canvas.placeBoard', boardId: 'b', x: 1420, y: 200, areaId: 'A' });
    expect(dropB.doc.areas[0]).toEqual(ar('A', 0, 0, 1968, 648));
    const undoA = run(dropB.doc, dropA.inverse!);
    const area = undoA.doc.areas[0]!;
    const fitB = areaFit({ x: 0, y: 0, w: 1000, h: 600 }, [frameRectOf(undoA.doc.placements.b!, b)]);
    expect({ x: area.x, y: area.y, w: area.width, h: area.height }).toEqual(fitB);
    expect(undoA.doc.placements.a).toEqual(loose(0, 2000));
  });

  test('undo of a move between areas works when the area it returns to has to grow', () => {
    const replayCtx: CanvasApplyContext = { ...ctx(), replay: true };
    const d = doc({
      areas: [ar('X', 0, 0, 1196, 560), ar('Y', 2000, 0, 1000, 600)],
      placements: { a: inArea('X', 48, 112), b: inArea('X', 648, 112) },
    });
    const moved = run(d, { type: 'canvas.placeBoard', boardId: 'a', x: 2900, y: 200, areaId: 'Y' });
    const yOld = rect('Y', 2000, 0, 1000, 600);
    const yGrown = rect('Y', 2000, 0, 1448, 648);
    // X was shrunk on the left after a left it, so taking a back grows X while Y gets its old rect.
    const shrunk = run(moved.doc, { type: 'area.resize', areaId: 'X', x: 40, y: 0, width: 1156, height: 560 }).doc;
    const undo = run(shrunk, moved.inverse!);
    expect(undo.doc.areas).toEqual([ar('X', 0, 0, 1196, 560), ar('Y', 2000, 0, 1000, 600)]);
    expect(undo.resolved).toMatchObject({ areaRects: [rect('X', 0, 0, 1196, 560), yOld] });
    expect(undo.inverse).toMatchObject({
      areaRects: [undoRect(rect('X', 40, 0, 1156, 560), rect('X', 0, 0, 1196, 560)), undoRect(yGrown, yOld)],
    });
    expect(applyCanvasCommand(shrunk, undo.resolved, replayCtx).doc).toEqual(undo.doc);
    // A member of X, or a itself, grew through its lanes (400 to 600 high) since X was last fitted.
    for (const sizes of [
      [a, { ...b, height: 600 }, c],
      [{ ...a, height: 600 }, b, c],
    ]) {
      const grown = run(moved.doc, moved.inverse!, sizes);
      expect(grown.doc.areas).toEqual([ar('X', 0, 0, 1196, 760), ar('Y', 2000, 0, 1000, 600)]);
      expect(grown.doc.placements.a).toEqual(inArea('X', 48, 112));
      expect(grown.resolved).toMatchObject({ areaRects: [rect('X', 0, 0, 1196, 760), yOld] });
      expect(applyCanvasCommand(moved.doc, grown.resolved, replayCtx).doc).toEqual(grown.doc);
    }
  });

  test("undoing a move between areas keeps someone else's later move of the area it left", () => {
    const d = doc({
      areas: [ar('X', 0, 0, 1196, 560), ar('Y', 2000, 0, 1000, 600)],
      placements: { a: inArea('X', 48, 112), b: inArea('X', 648, 112), c: inArea('Y', 2048, 112) },
    });
    // b goes from X into Y, which grows to hold it.
    const placed = run(d, { type: 'canvas.placeBoard', boardId: 'b', x: 2600, y: 112, areaId: 'Y' });
    const yGrown = rect('Y', 2000, 0, 1148, 600);
    expect(placed.doc.areas[1]).toEqual(ar('Y', 2000, 0, 1148, 600));
    expect(placed.inverse).toMatchObject({ areaId: 'X', areaRects: [undoRect(rect('Y', 2000, 0, 1000, 600), yGrown)] });
    // Someone else moves Y (with c and b) down.
    const moved = run(placed.doc, { type: 'area.move', areaId: 'Y', x: 2000, y: 1000 }).doc;
    const undo = run(moved, placed.inverse!);
    expect(undo.doc.placements.b).toEqual(inArea('X', 648, 112));
    expect(undo.doc.placements.c).toEqual(inArea('Y', 2048, 1112));
    // Y keeps its moved rect, fitted to c, never set back to its old rect at y 0.
    const y = undo.doc.areas.find((r) => r.id === 'Y')!;
    const fitC = areaFit({ x: 2000, y: 1000, w: 1148, h: 600 }, [frameRectOf(undo.doc.placements.c!, c)]);
    expect({ x: y.x, y: y.y, w: y.width, h: y.height }).toEqual(fitC);
    expect(y.y).toBe(1000);
    expect(undo.doc.areas.find((r) => r.id === 'X')).toEqual(ar('X', 0, 0, 1196, 560));
    // Neither area changed in the undo, so it resolves to the bare placement.
    expect(undo.resolved).toEqual({ type: 'canvas.placeBoard', boardId: 'b', x: 648, y: 112, areaId: 'X' });
  });

  test('a malformed areaRects is refused', () => {
    const d = doc({ areas: [ar('A', 0, 0, 1000, 600)] });
    for (const areaRects of ['x', [null], [rect('A', 0, 0, 1000, 600), rect('A', 0, 0, 1000, 600)]]) {
      const cmd = { type: 'canvas.placeBoard', boardId: 'a', x: 2000, y: 0, areaRects } as unknown as CanvasCommand;
      expect(err(d, cmd).code).toBe('invalid');
    }
    const unknown = { type: 'canvas.placeBoard', boardId: 'a', x: 2000, y: 0, areaRects: [rect('Z', 0, 0, 480, 320)] };
    expect(err(d, unknown as CanvasCommand).code).toBe('not_found');
  });

  test('replaying resolved commands without boards gives the same doc', () => {
    const replayCtx: CanvasApplyContext = {
      actor: asPerson,
      now,
      boards: [],
      boardCount: 0,
      lanesOf: () => null,
      replay: true,
      newId: noNewId,
    };
    const ctxLive = ctxWith(boards);
    let live = doc({ placements: { a: loose(0, 0), b: loose(600, 0), c: loose(5000, 0) } });
    let replayed = structuredClone(live);
    const step = (cmd: CanvasCommand) => {
      const r = applyCanvasCommand(live, cmd, ctxLive);
      live = r.doc;
      replayed = applyCanvasCommand(replayed, r.resolved, replayCtx).doc;
      expect(replayed).toEqual(live);
      return r;
    };
    step({ type: 'area.add', area: { title: 'P', x: -48, y: -112, width: 480, height: 320 }, boardIds: ['a', 'b'] });
    const drop = step({ type: 'canvas.placeBoard', boardId: 'c', x: 1100, y: 0, areaId: 'n1' });
    expect(live.areas[0]!.width).toBeGreaterThan(1196);
    const undo = step(drop.inverse!);
    step(undo.inverse!);
    step({ type: 'area.move', areaId: 'n1', x: 0, y: 0 });
    step({ type: 'area.resize', areaId: 'n1', x: 0, y: 0, width: 3000, height: 1000 });
    step({ type: 'area.update', areaId: 'n1', patch: { title: 'Q', color: 'blue' } });
    step({ type: 'canvas.placeBoard', boardId: 'c', x: 5000, y: 0, areaId: null });
    const removed = step({ type: 'area.remove', areaId: 'n1' });
    step(removed.inverse!);
  });
});

describe('groups and the canvas access list are gone', () => {
  const unknown = (cmd: unknown) => codeOf(() => applyCanvasCommand(doc(), cmd as CanvasCommand, ctxWith([])));

  test('a group or access command is refused as unknown', () => {
    expect(unknown({ type: 'group.add', group: { name: 'Payments' } })).toEqual({
      code: 'invalid',
      message: 'unknown canvas command "group.add"',
    });
    for (const type of ['group.update', 'group.remove', 'group.setMember', 'group.removeMember']) {
      expect(unknown({ type, userId: 'u-1', role: 'admin', patch: { name: 'X' } }).message).toBe(
        `unknown canvas command "${type}"`,
      );
    }
    expect(unknown({ type: 'access.grant', userId: 'u-1' })).toEqual({
      code: 'invalid',
      message: 'unknown canvas command "access.grant"',
    });
    expect(unknown({ type: 'access.revoke', userId: 'u-1' }).message).toBe('unknown canvas command "access.revoke"');
  });

  test('a new doc has no groups, no access list and no legacy fields', () => {
    const d = createCanvasDoc('ops', 'Ops', '', null);
    for (const key of ['groups', 'access', 'legacyGroups', 'legacyAccess']) expect(key in d).toBe(false);
  });

  test('readCanvasDoc keeps a stored groups and access list as the legacy fields, for the migration', () => {
    const old = { id: 'ops', name: 'Ops', description: '', version: 0 };
    const groups = [{ id: 'team', name: 'Team', parentId: null, members: [{ userId: 'u-1', role: 'admin' }] }];
    const access = [{ userId: 'u-2', grantedBy: null }];
    const read = readCanvasDoc({ ...old, groups, access });
    expect(read.legacyGroups).toEqual(groups);
    expect(read.legacyAccess).toEqual(access);
    expect('groups' in read || 'access' in read).toBe(false);
    expect(validateCanvasDoc(read)).toEqual([]);
    // Written back under the legacy names, the doc reads the same.
    expect(readCanvasDoc(JSON.parse(JSON.stringify(read)))).toEqual(read);
    const plain = readCanvasDoc(old);
    expect('legacyGroups' in plain || 'legacyAccess' in plain).toBe(false);
  });

  test('canvas.retireLegacy drops the legacy fields; it is the migration’s only', () => {
    const stored = { ...doc(), groups: [{ id: 'default', name: 'Default group', parentId: null, members: [] }] };
    const d = readCanvasDoc({ ...stored, access: [] });
    const retired = applyCanvasCommand(d, { type: 'canvas.retireLegacy' }, { ...ctxWith([]), migration: true });
    expect('legacyGroups' in retired.doc || 'legacyAccess' in retired.doc).toBe(false);
    expect(retired.inverse).toBeNull();
    expect(codeOf(() => applyCanvasCommand(d, { type: 'canvas.retireLegacy' }, ctxWith([]))).message).toBe(
      '"canvas.retireLegacy" is written by the server only',
    );
  });

  test('a stored view filter keeps no cluster part: it is dropped when read', () => {
    const view = {
      id: 'v1',
      name: 'Dimmed',
      target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
      scope: { kind: 'canvas' },
      createdBy: { by: asPerson, at: now },
    };
    const board = { boardId: 'b1', state: { done: 'show' } };
    const read = readCanvasDoc({
      ...doc(),
      views: [
        { ...view, filter: { cluster: { mode: 'dim' } } },
        { ...view, id: 'v2', filter: { board, cluster: { mode: 'hide' } } },
      ],
    });
    expect(read.views.map((v) => v.filter)).toEqual([null, { board }]);
  });

  test('a stored cluster view is kept for the migration while the legacy groups are there, and dropped after', () => {
    const view = {
      id: 'v-team',
      name: 'Team',
      target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
      filter: null,
      scope: { kind: 'cluster' },
      createdBy: { by: asPerson, at: now },
    };
    const groups = [{ id: 'default', name: 'Default group', parentId: null, members: [] }];
    expect(readCanvasDoc({ ...doc(), groups, views: [view] }).views).toHaveLength(1);
    expect(readCanvasDoc({ ...doc(), views: [view] }).views).toEqual([]);
  });
});

describe('canvas docs with links', () => {
  const { links: _links, ...legacy } = createCanvasDoc('ops', 'A', 'd', null);

  test('readCanvasDoc adds an empty links list', () => {
    expect(readCanvasDoc(legacy).links).toEqual([]);
    expect(createCanvasDoc('ops', 'A', 'd', null).links).toEqual([]);
  });

  test('a doc without links validates once read', () => {
    expect(validateCanvasDoc(readCanvasDoc(legacy))).toEqual([]);
  });

  test('a stored list of links is kept as read', () => {
    const link = {
      id: 'l1',
      typeId: 'needs',
      from: { boardId: 'a', cardId: 'a1' },
      to: { boardId: 'b', cardId: 'b1' },
      state: 'active',
      askedFrom: 'from',
      approval: null,
      createdBy: { by: asPerson, at: now },
      decidedBy: null,
    };
    const read = readCanvasDoc({ ...legacy, links: [link] });
    expect(read.links).toEqual([link]);
    expect(validateCanvasDoc(read)).toEqual([]);
  });
});

describe('canvas admins', () => {
  const withAdmins = (admins: string[]): CanvasDoc => ({ ...createCanvasDoc('cv', 'Canvas', '', null), admins });
  const run = (doc: CanvasDoc, command: CanvasCommand) => applyCanvasCommand(doc, command, ctx());

  test('a new canvas starts without admins and a stored doc without the field reads as none', () => {
    expect(createCanvasDoc('cv', 'Canvas', '', null).admins).toEqual([]);
    const { admins: _admins, ...legacy } = createCanvasDoc('cv', 'Canvas', '', null);
    expect(readCanvasDoc(legacy).admins).toEqual([]);
  });

  test.each<[string, CanvasDoc, CanvasCommand, string[]]>([
    [
      'addAdmin keeps the list sorted',
      withAdmins(['u-ann', 'u-dan']),
      { type: 'canvas.addAdmin', userId: 'u-bob' },
      ['u-ann', 'u-bob', 'u-dan'],
    ],
    [
      'removeAdmin of one of two',
      withAdmins(['u-ann', 'u-bob']),
      { type: 'canvas.removeAdmin', userId: 'u-ann' },
      ['u-bob'],
    ],
  ])('%s, and its inverse restores the doc', (_name, doc, command, expected) => {
    const r = run(doc, command);
    expect(r.doc.admins).toEqual(expected);
    expect(run(r.doc, r.inverse!).doc).toEqual(doc);
  });

  test.each<[string, CanvasDoc, CanvasCommand, string]>([
    [
      'the only admin',
      withAdmins(['u-ann']),
      { type: 'canvas.removeAdmin', userId: 'u-ann' },
      'a canvas keeps at least one canvas admin',
    ],
    [
      'a second add',
      withAdmins(['u-ann']),
      { type: 'canvas.addAdmin', userId: 'u-ann' },
      '"u-ann" is already a canvas admin',
    ],
    [
      'a non-admin removed',
      withAdmins(['u-ann']),
      { type: 'canvas.removeAdmin', userId: 'u-bob' },
      '"u-bob" is not a canvas admin',
    ],
  ])('refuses %s', (_name, doc, command, message) => {
    expect(() => run(doc, command)).toThrow(new CommandError('invalid', message));
  });
});

describe('boardSpotAt', () => {
  const size = { w: 500, h: 400 };
  const frames = new Map([['other', { x: 0, y: 0, w: 500, h: 400 }]]);
  const withOther = (over: Partial<CanvasDoc> = {}) =>
    doc({ placements: { other: { x: 0, y: 0, areaId: null } }, ...over });

  test('returns the point when free', () => {
    expect(boardSpotAt(withOther(), frames, 'new', { x: 500, y: 0 }, size)).toEqual({ x: 500, y: 0, areaId: null });
  });

  test('returns null when the frame would overlap a placed frame', () => {
    expect(boardSpotAt(withOther(), frames, 'new', { x: 499, y: 10 }, size)).toBeNull();
  });

  test('names the area its corner falls in', () => {
    const area = { id: 'ar', title: 'A', x: 1000, y: 0, width: 2000, height: 900 } satisfies Area;
    expect(boardSpotAt(withOther({ areas: [area] }), frames, 'new', { x: 1200, y: 100 }, size)?.areaId).toBe('ar');
  });

  test('returns null when the frame reaches into an area its corner is not in', () => {
    const area = { id: 'ar', title: 'A', x: 1000, y: 0, width: 2000, height: 900 } satisfies Area;
    // The corner is left of the area; the 500-wide frame reaches into it.
    expect(boardSpotAt(withOther({ areas: [area] }), frames, 'new', { x: 700, y: 100 }, size)).toBeNull();
    // Another area under the frame, past the one the corner is in.
    const next = { id: 'br', title: 'B', x: 1400, y: 0, width: 800, height: 900 } satisfies Area;
    expect(boardSpotAt(withOther({ areas: [area, next] }), frames, 'new', { x: 1100, y: 100 }, size)).toBeNull();
  });

  test('returns null beyond the placement range', () => {
    expect(boardSpotAt(withOther(), frames, 'new', { x: MAX_PLACEMENT + 1, y: 0 }, size)).toBeNull();
    expect(boardSpotAt(withOther(), frames, 'new', { x: 0, y: Number.NaN }, size)).toBeNull();
  });

  test('rounds to integers', () => {
    expect(boardSpotAt(withOther(), frames, 'new', { x: 600.4, y: -3.6 }, size)).toEqual({
      x: 600,
      y: -4,
      areaId: null,
    });
  });
});

describe('link.rehome', () => {
  const stamp = { by: asPerson, at: now };
  const lk = (id: string, over: Partial<CanvasLink> = {}): CanvasLink => ({
    id,
    typeId: 'blocks',
    from: { boardId: 'b1', cardId: 'c1' },
    to: { boardId: 'b2', cardId: 'c2' },
    state: 'active',
    askedFrom: 'from',
    approval: null,
    createdBy: stamp,
    decidedBy: null,
    ...over,
  });
  const rehome = (over: object = {}): CanvasCommand =>
    ({
      type: 'link.rehome',
      from: { boardId: 'b1', seq: 5 },
      add: [],
      remove: [],
      repoint: [],
      retyped: [],
      ...over,
    }) as CanvasCommand;
  const server = (): CanvasApplyContext => ({ ...ctx(), serverNote: true });

  test('adds, removes and re-points links in one step', () => {
    const d = doc({ links: [lk('l1'), lk('l2')] });
    const r = applyCanvasCommand(
      d,
      rehome({
        add: [lk('l3', { typeId: 'relates-to' })],
        remove: [lk('l1')],
        repoint: [{ linkId: 'l2', from: { boardId: 'b3', cardId: 'c1' }, to: { boardId: 'b2', cardId: 'c2' } }],
        retyped: [{ linkId: 'l3', relationTypeId: 'custom' }],
      }),
      server(),
    );
    expect(r.doc.links.map((l) => l.id)).toEqual(['l2', 'l3']);
    expect(r.doc.links[0]?.from.boardId).toBe('b3');
  });

  test('refuses a remove whose link differs from the stored one', () => {
    const d = doc({ links: [lk('l1')] });
    const e = codeOf(() => applyCanvasCommand(d, rehome({ remove: [lk('l1', { state: 'pending' })] }), server()));
    expect(e.code).toBe('conflict');
  });

  test('a client-sent link.rehome is refused, and the permission is server-only', () => {
    expect(codeOf(() => applyCanvasCommand(doc(), rehome(), ctx())).code).toBe('invalid');
    expect(canvasCommandNeeds(rehome())[0]?.action).toBe('serverOnly');
  });

  test('replay takes the logged entry', () => {
    const r = applyCanvasCommand(doc(), rehome({ add: [lk('l9')] }), { ...ctx(), replay: true });
    expect(r.doc.links).toHaveLength(1);
  });
});
