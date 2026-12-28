// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Rect } from '../../shared/layout';
import type { CanvasLink } from '../../shared/links';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Id } from '../../shared/types';
import type { BoardLook } from '../canvas/boardLook';
import { ROLLUP_FADE_MS } from './levels';
import { type RollUpInput, type RollUps, useRollUps } from './useRollUps';

const spy = vi.hoisted(() => ({ figures: vi.fn() }));
vi.mock('../../shared/rollup', async (original) => {
  const actual = await original<typeof import('../../shared/rollup')>();
  spy.figures.mockImplementation(actual.boardTileFigures);
  return { ...actual, boardTileFigures: spy.figures };
});

/** Two areas: Product holds four boards, Platform one; `loose` sits in no area and keeps its board tile at the area level. */
const AREAS = [
  { id: 'product', title: 'Product' },
  { id: 'platform', title: 'Platform' },
];
const keyOf = (areas: typeof AREAS) => JSON.stringify(areas.map((a) => [a.id, a.title]));

const board = (id: string, cards = 2): Board => ({
  ...makeBoard(),
  id,
  title: `Board ${id}`,
  cards: Array.from({ length: cards }, (_, i) => cardFixture({ id: `${id}-c${i}` })),
});
const BOARDS = [board('s1'), board('s2'), board('a1'), board('a2'), board('i1'), board('loose')];
const AREA_OF = new Map<Id, Id>([
  ['s1', 'product'],
  ['s2', 'product'],
  ['a1', 'product'],
  ['a2', 'product'],
  ['i1', 'platform'],
]);
const ALL = BOARDS.map((b) => b.id).sort();
const framesOf = (boards: Board[]) =>
  new Map<Id, Rect>(boards.map((b, i) => [b.id, { x: i * 3000, y: 0, w: 2000, h: 1500 }]));

function input(over: Partial<RollUpInput> = {}): RollUpInput {
  return {
    boards: BOARDS,
    known: BOARDS.map((b) => ({ id: b.id, title: b.title })),
    areas: AREAS,
    areasKey: keyOf(AREAS),
    areaOf: AREA_OF,
    links: [],
    frames: framesOf(BOARDS),
    zoomLevel: 0,
    pin: null,
    walking: false,
    subscribed: new Set(BOARDS.map((b) => b.id)),
    ...over,
  };
}
const run = (first: RollUpInput = input()) => renderHook((p: RollUpInput) => useRollUps(p), { initialProps: first });
const ids = (set: ReadonlySet<Id> | ReadonlyMap<Id, string>) => [...(set.keys?.() ?? set)].sort();
const tileIds = (r: RollUps) => r.boardTiles.map((t) => t.boardId);
const link = (id: string, from: [Id, Id], to: [Id, Id]): CanvasLink => ({
  id,
  typeId: 'blocks',
  from: { boardId: from[0], cardId: from[1] },
  to: { boardId: to[0], cardId: to[1] },
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: { by: { kind: 'person', personId: 'p-dylan' }, at: '2026-11-10T10:00:00.000Z' },
  decidedBy: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  spy.figures.mockClear();
  vi.stubGlobal('matchMedia', undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('how many levels a canvas has (B3)', () => {
  test('no drawn board: no level, and figures are never worked out, whatever the zoom or the pin', () => {
    const base = input({ frames: new Map() });
    const { result, rerender } = run(base);
    expect(result.current.levels).toBe(0);
    const first = result.current;
    rerender({ ...base, zoomLevel: 2, pin: { kind: 'rollUp', depth: 1 } });
    expect(spy.figures).not.toHaveBeenCalled();
    expect(result.current.tiles).toBe(first.tiles);
    expect(result.current.boardTiles).toBe(first.boardTiles);
    expect(result.current.replacedNow).toBe(first.replacedNow);
    expect(result.current.level).toBe(0);
  });

  test('boards but none in an area: one level, board tiles, and the zoom never reaches the areas', () => {
    const { result } = run(input({ areaOf: new Map(), zoomLevel: 2 }));
    expect(result.current.levels).toBe(1);
    expect(result.current.level).toBe(1);
    expect(result.current.tiles).toEqual([]);
    expect(tileIds(result.current).sort()).toEqual(ALL);
  });

  test('areas with no board in them add no level; a board in an area adds the second', () => {
    expect(run(input({ areaOf: new Map() })).result.current.levels).toBe(1);
    expect(run(input()).result.current.levels).toBe(2);
  });
});

describe('nothing is derived while boards are shown (PR11-RF5, F14)', () => {
  test('at Close, unpinned, nothing; at a tile level once per board; back at Close after the fade, no more', () => {
    const { result, rerender } = run(input());
    expect(spy.figures).not.toHaveBeenCalled();
    rerender(input({ zoomLevel: 1 }));
    expect(spy.figures).toHaveBeenCalledTimes(BOARDS.length);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 0 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 0 }));
    expect(result.current.tiles).toEqual([]);
    expect(result.current.boardTiles).toEqual([]);
    expect(spy.figures).toHaveBeenCalledTimes(BOARDS.length);
  });

  test('a pin shows its level at Close (a stored depth from 1 is the areas), and a walk shows boards whatever the zoom', () => {
    const { result, rerender } = run(input({ pin: { kind: 'rollUp', depth: 3 } }));
    expect(result.current.level).toBe(2);
    expect(result.current.tiles.map((t) => t.areaId)).toEqual(['product', 'platform']);
    rerender(input({ pin: { kind: 'boardTiles' } }));
    expect(result.current.level).toBe(1);
    expect(result.current.tiles.map((t) => t.fading)).toEqual(['out', 'out']);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(result.current.tiles).toEqual([]);
    expect(tileIds(result.current).sort()).toEqual(ALL);
    rerender(input({ pin: { kind: 'rollUp', depth: 1 }, walking: true, zoomLevel: 2 }));
    expect(result.current.level).toBe(0);
  });
});

describe('the board-tile level (B5)', () => {
  test('a tall frame gives a 4:3 tile about its centre, the rect the level and Fit canvas use', () => {
    const frames = framesOf(BOARDS);
    frames.set('s1', { x: 0, y: 0, w: 1000, h: 6000 });
    const { result } = run(input({ zoomLevel: 1, frames }));
    const s1 = result.current.boardTiles.find((t) => t.boardId === 's1');
    expect((s1?.rect.w ?? 0) / (s1?.rect.h ?? 1)).toBeCloseTo(4 / 3, 9);
    expect((s1?.rect.y ?? 0) + (s1?.rect.h ?? 0) / 2).toBeCloseTo(3000, 6);
    expect(result.current.boardTileLevel?.tileRects.get('board-tile:s1')).toEqual(s1?.rect);
    expect(result.current.tileRects.get('board-tile:s1')).toEqual(s1?.rect);
  });

  test('every board with a frame has a board tile about its frame, and is replaced by it', () => {
    const frames = framesOf(BOARDS);
    frames.delete('i1');
    const { result } = run(input({ zoomLevel: 1, frames }));
    expect(result.current.level).toBe(1);
    expect(result.current.tiles).toEqual([]);
    expect(tileIds(result.current)).toEqual(['s1', 's2', 'a1', 'a2', 'loose']);
    const s1 = result.current.boardTiles[0];
    expect(s1?.rect).toEqual(result.current.boardTileLevel?.tileRects.get('board-tile:s1'));
    expect((s1?.rect.w ?? 0) / (s1?.rect.h ?? 1)).toBeCloseTo(4 / 3, 9);
    expect(s1?.title).toBe('Board s1');
    expect(s1?.figures?.figures.cards).toBe(2);
    expect(s1?.figures?.statuses.length).toBeGreaterThan(0);
    expect(s1?.notLive).toBe(false);
    expect(s1?.admins).toEqual([]);
    expect(s1?.look).toBe('shown');
    expect([...result.current.replaced]).toEqual([
      ['s1', 'board-tile:s1'],
      ['s2', 'board-tile:s2'],
      ['a1', 'board-tile:a1'],
      ['a2', 'board-tile:a2'],
      ['loose', 'board-tile:loose'],
    ]);
  });

  test('a board not held has a tile without figures; one not subscribed is not live', () => {
    const loaded = BOARDS.filter((b) => b.id !== 's2');
    const { result } = run(input({ zoomLevel: 1, boards: loaded, subscribed: new Set(['s1']) }));
    const byId = new Map(result.current.boardTiles.map((t) => [t.boardId, t]));
    expect(byId.get('s2')?.figures).toBeNull();
    expect(byId.get('s2')?.title).toBe('Board s2');
    expect(byId.get('s1')?.notLive).toBe(false);
    expect(byId.get('a1')?.notLive).toBe(true);
  });

  test('a board tile carries its board’s admins', () => {
    const withAdmins = BOARDS.map((b) =>
      b.id === 's1' ? { ...b, access: { admins: ['u1', 'u2'], editors: [], editing: 'everyone' as const } } : b,
    );
    const { result } = run(input({ zoomLevel: 1, boards: withAdmins }));
    const byId = new Map(result.current.boardTiles.map((t) => [t.boardId, t]));
    expect(byId.get('s1')?.admins).toEqual(['u1', 'u2']);
    expect(byId.get('s2')?.admins).toEqual([]);
  });

  test('a board tile takes its board’s look', () => {
    const looks = new Map<Id, BoardLook>([
      ['s1', 'dimmed'],
      ['s2', 'hidden'],
    ]);
    const { result } = run(input({ zoomLevel: 1, looks }));
    const look = Object.fromEntries(result.current.boardTiles.map((t) => [t.boardId, t.look]));
    expect(look).toMatchObject({ s1: 'dimmed', s2: 'hidden', a1: 'shown' });
  });

  test('a board tile counts the links on its board', () => {
    const { result } = run(input({ zoomLevel: 1, links: [link('l1', ['i1', 'i1-c0'], ['s1', 's1-c0'])] }));
    const byId = new Map(result.current.boardTiles.map((t) => [t.boardId, t]));
    expect(byId.get('s1')?.figures?.external.in.map((r) => r.count)).toEqual([1]);
    expect(byId.get('i1')?.figures?.external.out.map((r) => r.count)).toEqual([1]);
    expect(byId.get('a1')?.figures?.external.total).toBe(0);
  });
});

describe('the area level, tiles and the replaced boards', () => {
  test('one tile per area in area order; a board outside every area keeps its board tile (B4)', () => {
    const { result } = run(input({ zoomLevel: 2 }));
    expect(result.current.level).toBe(2);
    expect(result.current.tiles.map((t) => t.areaId)).toEqual(['product', 'platform']);
    expect(result.current.tiles.map((t) => t.rollUp.boardIds.sort())).toEqual([['a1', 'a2', 's1', 's2'], ['i1']]);
    expect(tileIds(result.current)).toEqual(['loose']);
    expect(ids(result.current.replaced)).toEqual(ALL);
    expect(result.current.replaced.get('s1')).toBe('rollup:product');
    expect(result.current.replaced.get('i1')).toBe('rollup:platform');
    expect(result.current.replaced.get('loose')).toBe('board-tile:loose');
  });

  test('a tile carries its area’s colour, null for an area without one', () => {
    const areas = [
      { id: 'product', title: 'Product', color: 'teal' as const },
      { id: 'platform', title: 'Platform' },
    ];
    const { result } = run(input({ zoomLevel: 2, areas, areasKey: JSON.stringify(areas) }));
    expect(result.current.tiles.map((t) => t.color)).toEqual(['teal', null]);
  });

  test('area tiles are 4:3 and tileRects holds them and the board tile of a board outside every area', () => {
    const { result } = run(input({ zoomLevel: 2 }));
    for (const t of result.current.tiles) {
      expect(t.rect.w / t.rect.h).toBeCloseTo(4 / 3);
      expect(result.current.tileRects.get(`rollup:${t.areaId}`)).toEqual(t.rect);
    }
    // Grown to its minimum (title and status counts), 4:3, and moved clear of the area tiles at full size.
    const loose = result.current.tileRects.get('board-tile:loose');
    expect((loose?.w ?? 0) / (loose?.h ?? 1)).toBeCloseTo(4 / 3, 9);
    expect(loose?.w ?? 0).toBeGreaterThanOrEqual(framesOf(BOARDS).get('loose')?.w ?? Infinity);
  });

  test('a level chip name reads Boards, Board tiles or Areas; a tile level replaces every drawn board', () => {
    const { result } = run(input());
    expect(result.current.levelName({ kind: 'boards' })).toBe('Boards');
    expect(result.current.levelName({ kind: 'boardTiles' })).toBe('Board tiles');
    expect(result.current.levelName({ kind: 'rollUp', depth: 1 })).toBe('Areas');
    expect(result.current.levelName({ kind: 'rollUp', depth: 3 })).toBe('Areas');
    expect(result.current.replacedAt({ kind: 'rollUp', depth: 3 }, 's1')).toBe(true);
    expect(result.current.replacedAt({ kind: 'rollUp', depth: 1 }, 'loose')).toBe(true);
    expect(result.current.replacedAt({ kind: 'boardTiles' }, 's1')).toBe(true);
    expect(result.current.replacedAt({ kind: 'boardTiles' }, 'loose')).toBe(true);
    expect(result.current.replacedAt({ kind: 'boardTiles' }, 'nowhere')).toBe(false);
    expect(result.current.replacedAt({ kind: 'boards' }, 's1')).toBe(false);
  });

  test('a tile’s rect is 4:3 about its boards’ padded box, never under half its size, and its rows come from the boards', () => {
    const { result } = run(input({ zoomLevel: 2 }));
    const product = result.current.tiles.find((t) => t.areaId === 'product');
    const box = { x: -48, y: -48, w: 3 * 3000 + 2000 + 96, h: 1500 + 96 };
    const rect = product?.rect as Rect;
    expect(rect.w / rect.h).toBeCloseTo(4 / 3);
    expect(rect.x + rect.w / 2).toBeCloseTo(box.x + box.w / 2);
    expect(rect.y + rect.h / 2).toBeCloseTo(box.y + box.h / 2);
    expect((rect.w * rect.h) / (box.w * box.h)).toBeLessThanOrEqual(1 + 1e-9);
    expect(rect.w).toBeGreaterThanOrEqual(0.5 * Math.sqrt((box.w * box.h * 4) / 3) - 1e-6);
    expect(product?.rollUp.totals.cards).toBe(8);
    expect(product?.rollUp.rows.map((r) => r.kind)).toEqual(['board', 'board', 'board', 'board']);
    expect(product?.rollUp.name).toBe('Product');
    // Every board of it is held: the area's type figures are worked out.
    expect(product?.rollUp.figures).not.toBeNull();
  });

  test('an area with a board not held has no type figures', () => {
    const loaded = BOARDS.filter((b) => b.id !== 's2');
    const { result } = run(input({ zoomLevel: 2, boards: loaded }));
    expect(result.current.tiles.find((t) => t.areaId === 'product')?.rollUp.figures).toBeNull();
    expect(result.current.tiles.find((t) => t.areaId === 'platform')?.rollUp.figures).not.toBeNull();
  });

  test('a tile with no frame to sit on is not drawn', () => {
    const frames = framesOf(BOARDS);
    frames.delete('i1');
    const { result } = run(input({ zoomLevel: 2, frames }));
    expect(result.current.tiles.map((t) => t.areaId)).toEqual(['product']);
  });

  test('a board look dims a tile only when all its boards are dimmed, and hides it when all are hidden', () => {
    const look = (m: [Id, BoardLook][]) => new Map<Id, BoardLook>(m);
    const { result, rerender } = run(input({ zoomLevel: 2, looks: look([['s1', 'dimmed']]) }));
    const lookOf = () => Object.fromEntries(result.current.tiles.map((t) => [t.areaId, t.look]));
    expect(lookOf()).toEqual({ platform: 'shown', product: 'shown' });
    rerender(
      input({ zoomLevel: 2, looks: look(['s1', 's2', 'a1', 'a2'].map((id) => [id, 'dimmed'] as [Id, BoardLook])) }),
    );
    expect(lookOf()).toEqual({ platform: 'shown', product: 'dimmed' });
    rerender(input({ zoomLevel: 2, looks: look(['i1', 's1'].map((id) => [id, 'hidden'] as [Id, BoardLook])) }));
    expect(lookOf()).toEqual({ platform: 'hidden', product: 'shown' });
  });
});

describe('the fade (PR11-RF4)', () => {
  test('entering a level mounts the tiles fading in with the boards still shown; they are replaced when the fade ends', () => {
    const { result, rerender } = run(input());
    rerender(input({ zoomLevel: 1 }));
    expect(result.current.boardTiles.every((t) => t.fading === 'in')).toBe(true);
    expect(result.current.replacedNow.size).toBe(0);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS - 1));
    expect(result.current.replacedNow.size).toBe(0);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.boardTiles.every((t) => t.fading === null)).toBe(true);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
  });

  test('areasReplacedNow holds the areas whose tile has finished fading in, and only at the area level', () => {
    const { result, rerender } = run(input({ zoomLevel: 2 }));
    expect(result.current.areasReplacedNow.size).toBe(0);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS - 1));
    expect(result.current.areasReplacedNow.size).toBe(0);
    act(() => void vi.advanceTimersByTime(1));
    expect([...result.current.areasReplacedNow].sort()).toEqual(['platform', 'product']);
    rerender(input({ zoomLevel: 1 }));
    expect(result.current.areasReplacedNow.size).toBe(0);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(result.current.areasReplacedNow.size).toBe(0);
  });

  test('from board tiles to areas: no frame comes back, the area tiles fade in over the leaving board tiles', () => {
    const { result, rerender } = run(input({ zoomLevel: 1 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const loose = result.current.boardTiles.find((t) => t.boardId === 'loose');
    rerender(input({ zoomLevel: 2 }));
    expect(ids(result.current.replacedNow)).toEqual(ALL);
    expect(result.current.tiles.map((t) => t.fading)).toEqual(['in', 'in']);
    const fading = Object.fromEntries(result.current.boardTiles.map((t) => [t.boardId, t.fading]));
    // The board outside every area keeps its tile as it was: no fade, the same object.
    expect(fading).toEqual({ loose: null, s1: 'out', s2: 'out', a1: 'out', a2: 'out', i1: 'out' });
    expect(result.current.boardTiles.find((t) => t.boardId === 'loose')).toBe(loose);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(tileIds(result.current)).toEqual(['loose']);
    expect(result.current.tiles.map((t) => t.fading)).toEqual([null, null]);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
  });

  test('back from areas to board tiles: still no frame comes back', () => {
    const { result, rerender } = run(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 1 }));
    expect(ids(result.current.replacedNow)).toEqual(ALL);
    expect(result.current.tiles.map((t) => t.fading)).toEqual(['out', 'out']);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(result.current.tiles).toEqual([]);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
  });

  test('going back to boards returns them at once and fades the tiles out, then unmounts them', () => {
    const { result, rerender } = run(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 0 }));
    expect(result.current.replacedNow.size).toBe(0);
    expect(result.current.tiles.map((t) => t.fading)).toEqual(['out', 'out']);
    expect(result.current.boardTiles.map((t) => t.fading)).toEqual(['out']);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(result.current.tiles).toEqual([]);
    expect(result.current.boardTiles).toEqual([]);
  });

  test('reduced motion switches at once, both ways, with no fading class', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { result, rerender } = run(input());
    rerender(input({ zoomLevel: 2 }));
    expect(result.current.tiles.map((t) => t.fading)).toEqual([null, null]);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
    rerender(input({ zoomLevel: 1 }));
    expect(result.current.tiles).toEqual([]);
    expect(result.current.boardTiles.map((t) => t.fading).every((f) => f === null)).toBe(true);
    rerender(input({ zoomLevel: 0 }));
    expect(result.current.boardTiles).toEqual([]);
    expect(result.current.replacedNow.size).toBe(0);
  });

  test('each tile is mounted once per crossing: 1 → 2 → 1 sets the leaving tiles in the render of the change (eff3908)', () => {
    // What each commit draws, by node id: a tile absent from one commit and back in the next is mounted again.
    const commits: string[][] = [];
    const { rerender } = renderHook(
      (p: RollUpInput) => {
        const r = useRollUps(p);
        useLayoutEffect(() => {
          commits.push([
            ...r.tiles.map((t) => `rollup:${t.areaId}`),
            ...r.boardTiles.map((t) => `board-tile:${t.boardId}`),
          ]);
        });
        return r;
      },
      { initialProps: input({ zoomLevel: 1 }) },
    );
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 1 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const mounts = new Map<string, number>();
    let before = new Set<string>();
    for (const ids of commits) {
      for (const id of ids) if (!before.has(id)) mounts.set(id, (mounts.get(id) ?? 0) + 1);
      before = new Set(ids);
    }
    // Board tiles of area boards: mounted at the start and again on the way back; the loose one once, for good.
    expect(Object.fromEntries(mounts)).toEqual({
      'board-tile:s1': 2,
      'board-tile:s2': 2,
      'board-tile:a1': 2,
      'board-tile:a2': 2,
      'board-tile:i1': 2,
      'board-tile:loose': 1,
      'rollup:product': 1,
      'rollup:platform': 1,
    });
  });

  test('the last area removed at the area level lands on board tiles, every board still replaced', () => {
    const { result, rerender } = run(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ zoomLevel: 2, areas: [], areasKey: keyOf([]), areaOf: new Map() }));
    expect(result.current.levels).toBe(1);
    expect(result.current.level).toBe(1);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
    expect(ids(result.current.replaced)).toEqual(ALL);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(ids(result.current.replacedNow)).toEqual(ALL);
    expect(tileIds(result.current).sort()).toEqual(ALL);
  });
});

describe('a pin deeper than the canvas’s levels (fix round 1)', () => {
  const noAreas = { areas: [], areasKey: keyOf([]), areaOf: new Map<Id, Id>() };

  test('an Areas pin on a canvas without areas shows board tiles; it shows the areas again once an area holds a board', () => {
    const pin = { kind: 'rollUp', depth: 1 } as const;
    const { result, rerender } = run(input({ ...noAreas, pin }));
    expect(result.current.levels).toBe(1);
    expect(result.current.level).toBe(1);
    expect(result.current.tiles).toEqual([]);
    expect(tileIds(result.current).sort()).toEqual(ALL);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ pin }));
    expect(result.current.level).toBe(2);
    expect(result.current.tiles.map((t) => t.areaId)).toEqual(['product', 'platform']);
  });

  test('the last area removed under an Areas pin fades like an unpinned crossing: no frame back, no unfaded tile', () => {
    const pin = { kind: 'rollUp', depth: 1 } as const;
    const { result, rerender } = run(input({ pin }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    rerender(input({ ...noAreas, pin }));
    expect(result.current.level).toBe(1);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
    expect(result.current.tiles.map((t) => t.fading)).toEqual(['out', 'out']);
    const fading = Object.fromEntries(result.current.boardTiles.map((t) => [t.boardId, t.fading]));
    expect(fading).toEqual({ s1: 'in', s2: 'in', a1: 'in', a2: 'in', i1: 'in', loose: null });
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(result.current.tiles).toEqual([]);
    expect(result.current.boardTiles.every((t) => t.fading === null)).toBe(true);
    expect(ids(result.current.replacedNow)).toEqual(ALL);
  });
});

describe('identity: a change re-renders only its tile (PR11-RF5)', () => {
  const shown = (level: 1 | 2 = 2) => run(input({ zoomLevel: level }));

  test('a change on a board of one tile gives the other tile the very same object, and works out one board', () => {
    const { result, rerender } = shown();
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const before = new Map(result.current.tiles.map((t) => [t.areaId, t]));
    const looseBefore = result.current.boardTiles[0];
    spy.figures.mockClear();
    const changed = { ...BOARDS[0], cards: [...(BOARDS[0] as Board).cards, cardFixture({ id: 'extra' })] } as Board;
    const boards = [changed, ...BOARDS.slice(1)];
    rerender(input({ zoomLevel: 2, boards }));
    const after = new Map(result.current.tiles.map((t) => [t.areaId, t]));
    expect(spy.figures).toHaveBeenCalledTimes(1);
    expect(after.get('platform')).toBe(before.get('platform'));
    expect(after.get('platform')?.rollUp).toBe(before.get('platform')?.rollUp);
    expect(after.get('product')).not.toBe(before.get('product'));
    expect(after.get('product')?.rollUp.totals.cards).toBe(9);
    expect(result.current.boardTiles[0]).toBe(looseBefore);
  });

  test('at board tiles, a change on one board gives every other board tile the very same object', () => {
    const { result, rerender } = shown(1);
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const before = result.current.boardTiles;
    const changed = { ...BOARDS[0], cards: [cardFixture({ id: 'only' })] } as Board;
    rerender(input({ zoomLevel: 1, boards: [changed, ...BOARDS.slice(1)] }));
    const after = result.current.boardTiles;
    expect(after[0]).not.toBe(before[0]);
    expect(after[0]?.figures?.figures.cards).toBe(1);
    expect(after.slice(1).every((t, i) => t === before[i + 1])).toBe(true);
  });

  test('a scope change that gives frames a new map with the same rects changes no tile and works out nothing', () => {
    const { result, rerender } = shown();
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const before = result.current;
    spy.figures.mockClear();
    rerender(input({ zoomLevel: 2, frames: new Map(framesOf(BOARDS)) }));
    expect(result.current.tiles.every((t, i) => t === before.tiles[i])).toBe(true);
    expect(result.current.boardTiles.every((t, i) => t === before.boardTiles[i])).toBe(true);
    expect(spy.figures).not.toHaveBeenCalled();
  });

  test('a canvas change that only edits a view or an area’s size changes no tile', () => {
    const { result, rerender } = shown();
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const before = result.current;
    // The doc is a new object on every change: new areas array, links array and board-to-area map, equal by value.
    rerender(input({ zoomLevel: 2, areas: AREAS.map((a) => ({ ...a })), areaOf: new Map(AREA_OF), links: [] }));
    expect(result.current.tiles.every((t, i) => t === before.tiles[i])).toBe(true);
    expect(result.current.boardTiles.every((t, i) => t === before.boardTiles[i])).toBe(true);
    expect(result.current.replaced).toBe(before.replaced);
    expect(result.current.replacedNow).toBe(before.replacedNow);
  });

  test('a card deleted at one end of a link drops it from the other board’s tile; no other tile changes', () => {
    const links = [link('l1', ['i1', 'i1-c0'], ['s1', 's1-c0'])];
    const { result, rerender } = run(input({ zoomLevel: 1, links }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const before = new Map(result.current.boardTiles.map((t) => [t.boardId, t]));
    expect(before.get('i1')?.figures?.external.total).toBe(1);
    spy.figures.mockClear();
    const s1 = BOARDS[0] as Board;
    const deleted = { ...s1, cards: s1.cards.filter((c) => c.id !== 's1-c0') };
    rerender(input({ zoomLevel: 1, links, boards: [deleted, ...BOARDS.slice(1)] }));
    const after = new Map(result.current.boardTiles.map((t) => [t.boardId, t]));
    expect(after.get('i1')?.figures?.external.total).toBe(0);
    expect(after.get('s1')?.figures?.external.total).toBe(0);
    expect(spy.figures.mock.calls.map((c) => (c[0] as Board).id).sort()).toEqual(['i1', 's1']);
    for (const id of ['s2', 'a1', 'a2', 'loose']) expect(after.get(id)).toBe(before.get(id));
  });

  test('a card deleted on a board outside an area drops the crossing link from the area’s External', () => {
    const links = [link('l1', ['loose', 'loose-c0'], ['i1', 'i1-c0'])];
    const { result, rerender } = shown();
    rerender(input({ zoomLevel: 2, links }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const platform = () => result.current.tiles.find((t) => t.areaId === 'platform');
    expect(platform()?.rollUp.figures?.external.total).toBe(1);
    const product = result.current.tiles.find((t) => t.areaId === 'product');
    const loose = BOARDS[5] as Board;
    const deleted = { ...loose, cards: loose.cards.filter((c) => c.id !== 'loose-c0') };
    rerender(input({ zoomLevel: 2, links, boards: [...BOARDS.slice(0, 5), deleted] }));
    expect(platform()?.rollUp.figures?.external.total).toBe(0);
    expect(result.current.tiles.find((t) => t.areaId === 'product')).toBe(product);
  });

  test('a link that blocks a card changes the figures of its two boards only, and only their tile', () => {
    const { result, rerender } = shown();
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const before = new Map(result.current.tiles.map((t) => [t.areaId, t]));
    spy.figures.mockClear();
    rerender(input({ zoomLevel: 2, links: [link('l1', ['i1', 'i1-c0'], ['s1', 's1-c0'])] }));
    const after = new Map(result.current.tiles.map((t) => [t.areaId, t]));
    expect(after.get('product')?.rollUp.totals.blocked).toBe(1);
    expect(spy.figures.mock.calls.map((c) => (c[0] as Board).id).sort()).toEqual(['i1', 's1']);
    expect(after.get('platform')?.rollUp.rows).toEqual(before.get('platform')?.rollUp.rows);
  });
});

describe('moving a board into another area re-shapes the tiles live (PR11-RF3)', () => {
  test('a board dropped into Platform leaves Product’s tile for Platform’s', () => {
    const { result, rerender } = run(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const moved = new Map(AREA_OF).set('a1', 'platform');
    rerender(input({ zoomLevel: 2, areaOf: moved }));
    const boardsOf = (id: string) => result.current.tiles.find((t) => t.areaId === id)?.rollUp.boardIds.sort();
    expect(boardsOf('product')).toEqual(['a2', 's1', 's2']);
    expect(boardsOf('platform')).toEqual(['a1', 'i1']);
    expect(result.current.replaced.get('a1')).toBe('rollup:platform');
  });

  test('a board dropped out of every area gets its own board tile', () => {
    const { result, rerender } = run(input({ zoomLevel: 2 }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    const moved = new Map(AREA_OF);
    moved.delete('a1');
    rerender(input({ zoomLevel: 2, areaOf: moved }));
    expect(result.current.replaced.get('a1')).toBe('board-tile:a1');
    expect(tileIds(result.current).sort()).toEqual(['a1', 'loose']);
  });
});

describe('not live (F2)', () => {
  test('counts the tile’s boards that are not subscribed, and names them', () => {
    const { result } = run(input({ zoomLevel: 2, subscribed: new Set(['s1', 'a1', 'a2', 'i1']) }));
    const product = result.current.tiles.find((t) => t.areaId === 'product');
    expect(product?.notLive).toBe(1);
    expect(product?.notLiveIds).toEqual(['s2']);
    expect(result.current.tiles.find((t) => t.areaId === 'platform')?.notLive).toBe(0);
    expect(result.current.boardTiles.find((t) => t.boardId === 'loose')?.notLive).toBe(true);
  });

  test('a board only the canvas’s board list names counts as missing, and its tile still counts it', () => {
    const loaded = BOARDS.filter((b) => b.id !== 's2');
    const { result } = run(input({ zoomLevel: 2, boards: loaded }));
    const product = result.current.tiles.find((t) => t.areaId === 'product');
    expect(product?.rollUp.missing).toBe(1);
    expect(product?.rollUp.boardIds.sort()).toEqual(['a1', 'a2', 's1', 's2']);
    expect(product?.rollUp.totals.cards).toBe(6);
  });
});

describe('the blocking lines between tiles (Task 7)', () => {
  const LINKS = [link('l1', ['s1', 's1-c0'], ['i1', 'i1-c0']), link('l2', ['loose', 'loose-c0'], ['a1', 'a1-c1'])];

  test('the lines join the tiles of the level shown, and there are none while boards are shown', () => {
    const { result, rerender } = run(input({ zoomLevel: 0, links: LINKS }));
    expect(result.current.lines).toEqual([]);
    rerender(input({ zoomLevel: 2, links: LINKS }));
    expect(result.current.lines.map((l) => [l.id, l.waits])).toEqual([
      ['board-tile:loose--rollup:product', ['rollup:product']],
      ['rollup:platform--rollup:product', ['rollup:platform']],
    ]);
    rerender(input({ zoomLevel: 1, links: LINKS }));
    expect(result.current.lines.map((l) => l.id)).toEqual([
      'board-tile:a1--board-tile:loose',
      'board-tile:i1--board-tile:s1',
    ]);
  });

  test('the list keeps its identity while the links, the tiles and their rects stay the same', () => {
    const { result, rerender } = run(input({ zoomLevel: 2, links: LINKS }));
    const before = result.current.lines;
    // A new frames map with the same rects, a subscription change, the same links in a new list: the same lines.
    rerender(input({ zoomLevel: 2, links: [...LINKS], frames: new Map(framesOf(BOARDS)), subscribed: new Set() }));
    act(() => void vi.advanceTimersByTime(ROLLUP_FADE_MS));
    expect(result.current.lines).toBe(before);
    rerender(input({ zoomLevel: 2, links: LINKS.slice(0, 1) }));
    expect(result.current.lines).not.toBe(before);
    expect(result.current.lines.map((l) => l.id)).toEqual(['rollup:platform--rollup:product']);
  });
});
