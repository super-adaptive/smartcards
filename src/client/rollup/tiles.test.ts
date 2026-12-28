import { describe, expect, it } from 'vitest';
import type { Rect } from '../../shared/layout';
import type { RollUpRow } from '../../shared/rollup';
import type { Board } from '../../shared/types';
import { boardTileId, rollupId } from '../canvas/nodeIds';
import { fitRect } from '../canvas/zoom';
import { boardLayoutSize } from './fit';
import { AREA_TITLE_BAND, areaTileRect, BOARD_TILE_MIN_ZOOM, PUSH_GAP } from './geometry';
import { enterZoom, exitZoom, levelFor, ROLLUP_EXIT_ZOOM } from './levels';
import { BORDER_PX } from './panel';
import {
  areaLevelLayout,
  boardMinContent,
  boardTileLevelLayout,
  boardTileMin,
  ROLLUP_PAD,
  replacedBy,
  rowTarget,
  tileMates,
  tileRect,
} from './tiles';

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

describe('roll-up tiles', () => {
  it("tileRect is the frames' bounding box grown by 48, null without frames", () => {
    expect(ROLLUP_PAD).toBe(48);
    const frames = new Map([
      ['a', rect(0, 0, 100, 50)],
      ['b', rect(300, 200, 100, 100)],
      ['c', rect(9999, 9999, 1, 1)],
    ]);
    expect(tileRect(['a', 'b'], frames)).toEqual(rect(-48, -48, 400 + 96, 300 + 96));
    expect(tileRect(['x', 'y'], frames)).toBeNull();
    expect(tileRect([], frames)).toBeNull();
  });

  it('replacedBy maps each board to its tile area', () => {
    const tiles = new Map([
      ['g1', ['a', 'b']],
      ['g2', ['c']],
    ]);
    expect(replacedBy(tiles)).toEqual(
      new Map([
        ['a', 'g1'],
        ['b', 'g1'],
        ['c', 'g2'],
      ]),
    );
  });

  it('tileMates adds the boards sharing a tile with the region, once', () => {
    const tiles = new Map([
      ['g1', ['a', 'b', 'c']],
      ['g2', ['d', 'e']],
    ]);
    const replaced = replacedBy(tiles);
    expect(tileMates(['a', 'b', 'd'], replaced, tiles).sort()).toEqual(['c', 'e']);
    expect(tileMates(['a', 'b', 'c'], replaced, tiles)).toEqual([]);
    expect(tileMates(['standing'], replaced, tiles)).toEqual([]);
    expect(tileMates([], replaced, tiles)).toEqual([]);
  });

  it('a board tile replaces its board alone: it keeps no other board subscribed', () => {
    const tiles = new Map([
      ['rollup:g1', ['a', 'b']],
      ['board-tile:c', ['c']],
    ]);
    const replaced = replacedBy(tiles);
    expect(replaced.get('c')).toBe('board-tile:c');
    expect(replaced.get('a')).toBe('rollup:g1');
    expect(tileMates(['c'], replaced, tiles)).toEqual([]);
    expect(tileMates(['a', 'c'], replaced, tiles)).toEqual(['b']);
  });
});

const ctxOf = (frames: Map<string, Rect>, boardsOf: Record<string, string[]>) => ({
  frames,
  tiles: new Map(Object.entries(boardsOf)),
});

describe('roll-up row jumps', () => {
  const ctx = ctxOf(new Map(), {});

  it('rowTarget lands a board at a zoom of at least 0.2', () => {
    const row: RollUpRow = { kind: 'missing', boardId: 'b1', title: 'B' };
    const t = rowTarget(row, ctx);
    expect(t?.target).toEqual({ kind: 'board', id: 'b1' });
    expect(t?.minZoom).toBe(0.2);
    expect(t?.minZoom).toBe(ROLLUP_EXIT_ZOOM);
    expect(t?.maxZoom).toBe(Number.POSITIVE_INFINITY);
    const story = rowTarget({ kind: 'storyMap', boardId: 's', title: 'S', stories: 1, released: 0 }, ctx);
    expect(story?.target).toEqual({ kind: 'board', id: 's' });
  });

  it('a goal on its lane', () => {
    const t = rowTarget({ kind: 'goal', boardId: 'b1', laneId: 'l1' }, ctx);
    expect(t?.target).toEqual({ kind: 'lane', boardId: 'b1', laneId: 'l1' });
    expect(t?.minZoom).toBe(0.2);
    expect(t?.maxZoom).toBe(Number.POSITIVE_INFINITY);
  });

  // 1280 px pane, no insets: fit zoom = min(1280 / width, height ratio).
  const size = { width: 1280, height: 800 };
  const landing = (target: ReturnType<typeof rowTarget>) => {
    if (!target || 'kind' in target.target) throw new Error('expected a rect target');
    const r = target.target;
    return fitRect(
      { x: r.x, y: r.y, width: r.w, height: r.h },
      size,
      { top: 0, bottom: 0, side: 0 },
      {
        min: target.minZoom,
        max: target.maxZoom,
      },
    ).zoom;
  };

  it('the header and "+ n more" fit the tile`s own boards inside the board-tile band (B9)', () => {
    // Two boards that would fit at 0.3 on a 1280 px pane (4266 px wide): held just below the board tiles' entry.
    const small = new Map<string, Rect>([
      ['p1', rect(0, 0, 2000, 300)],
      ['p2', rect(2266, 0, 2000, 300)],
    ]);
    const t = rowTarget({ kind: 'tile', areaId: 'north' }, ctxOf(small, { north: ['p1', 'p2'] }));
    expect(t?.target).toEqual(rect(0, 0, 4266, 300));
    expect(t?.minZoom).toBeCloseTo(exitZoom(2) * 1.01, 10);
    expect(t?.maxZoom).toBeLessThan(enterZoom(1));
    expect(levelFor(landing(t), 2, 2)).toBe(1);
    expect(levelFor(landing(t), 0, 2)).toBe(1);
  });

  it('an area too large to fit above the areas` exit is held at it and shows board tiles', () => {
    const huge = new Map<string, Rect>([
      ['h1', rect(0, 0, 16000, 1000)],
      ['h2', rect(16000, 0, 16000, 1000)],
    ]);
    const t = rowTarget({ kind: 'tile', areaId: 'big' }, ctxOf(huge, { big: ['h1', 'h2'] }));
    expect(landing(t)).toBeCloseTo(exitZoom(2) * 1.01, 10);
    expect(levelFor(landing(t), 2, 2)).toBe(1);
  });

  it('a mid-sized area fits exactly, inside the band', () => {
    // 1280 / 0.12 = 10,667 px wide: fits at 0.12.
    const mid = new Map<string, Rect>([['m1', rect(0, 0, 10667, 300)]]);
    const t = rowTarget({ kind: 'tile', areaId: 'mid' }, ctxOf(mid, { mid: ['m1'] }));
    expect(landing(t)).toBeCloseTo(1280 / 10667, 4);
    expect(levelFor(landing(t), 2, 2)).toBe(1);
  });

  it('answers null when none of the area`s boards has a frame', () => {
    expect(rowTarget({ kind: 'tile', areaId: 'g' }, ctxOf(new Map(), { g: ['x'] }))).toBeNull();
  });
});

describe('areaLevelLayout', () => {
  it('keeps each area title band clear of the tile stacked above it, and an outside board 4:3 about its frame', () => {
    // Two wide areas, one above the other: their 4:3 tiles grow taller and overlap, titles included.
    const frames = new Map([
      ['a1', rect(0, 0, 6000, 1500)],
      ['b1', rect(0, 2000, 6000, 1500)],
      ['solo', rect(9000, 0, 2000, 1500)],
    ]);
    const out = areaLevelLayout(
      [
        { areaId: 'A', boardIds: ['a1'] },
        { areaId: 'B', boardIds: ['b1', 'not-drawn'] },
      ],
      frames,
    );
    const a = out.tileRects.get(rollupId('A')) as Rect;
    const b = out.tileRects.get(rollupId('B')) as Rect;
    expect(a.y + a.h).toBeLessThanOrEqual(b.y - AREA_TITLE_BAND + 1e-6);
    // 2000 × 1500 is 4:3 already, and nothing overlaps it.
    expect(out.tileRects.get(boardTileId('solo'))).toEqual(frames.get('solo'));
    expect([...out.replaced]).toEqual([
      ['a1', rollupId('A')],
      ['b1', rollupId('B')],
      ['solo', boardTileId('solo')],
    ]);
  });
});

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('board tiles (owner, 2026-11-20)', () => {
  it('a tall frame gives a 4:3 tile of the same surface about its centre', () => {
    const frames = new Map([['tall', rect(0, 0, 3000, 12000)]]);
    const t = boardTileLevelLayout(frames).tileRects.get(boardTileId('tall')) as Rect;
    expect(t.w / t.h).toBeCloseTo(4 / 3, 9);
    expect(t.w * t.h).toBeCloseTo(3000 * 12000, 3);
    expect(t.x + t.w / 2).toBeCloseTo(1500, 6);
    expect(t.y + t.h / 2).toBeCloseTo(6000, 6);
  });

  it('a small frame grows about its centre, still 4:3, until it holds its title and status counts', () => {
    const frames = new Map([['short', rect(1000, 1000, 1200, 300)]]);
    const min = { w: 2000, h: 1800 };
    const t = boardTileLevelLayout(frames, new Map([['short', min]])).tileRects.get(boardTileId('short')) as Rect;
    expect(t.w / t.h).toBeCloseTo(4 / 3, 9);
    expect(t.w).toBeGreaterThanOrEqual(min.w - 1e-6);
    expect(t.h).toBeCloseTo(min.h, 6);
    expect(t.x + t.w / 2).toBeCloseTo(1600, 6);
    expect(t.y + t.h / 2).toBeCloseTo(1150, 6);
  });

  it('overlapping board tiles move apart at full size, sharing the shorter move, a gap apart', () => {
    const frames = new Map([
      ['a', rect(0, 0, 4000, 3000)],
      ['b', rect(3000, 0, 4000, 3000)],
    ]);
    const out = boardTileLevelLayout(frames).tileRects;
    const half = (1000 + PUSH_GAP) / 2;
    expect(out.get(boardTileId('a'))).toEqual(rect(-half, 0, 4000, 3000));
    expect(out.get(boardTileId('b'))).toEqual(rect(3000 + half, 0, 4000, 3000));
    // Frames on top of each other: the shorter way apart is up and down.
    const same = boardTileLevelLayout(
      new Map([
        ['a', rect(0, 0, 4000, 3000)],
        ['b', rect(0, 0, 4000, 3000)],
      ]),
    ).tileRects;
    expect(same.get(boardTileId('a'))).toEqual(rect(0, -(3000 + PUSH_GAP) / 2, 4000, 3000));
    expect(same.get(boardTileId('b'))).toEqual(rect(0, (3000 + PUSH_GAP) / 2, 4000, 3000));
  });

  it('small boards side by side both keep their minimum: pushed apart, not shrunk', () => {
    const frames = new Map([
      ['cv', rect(0, 0, 600, 400)],
      ['feed', rect(100, 450, 500, 300)],
    ]);
    const min = { w: 1600, h: 1200 };
    const out = boardTileLevelLayout(
      frames,
      new Map([
        ['cv', min],
        ['feed', min],
      ]),
    ).tileRects;
    const cv = out.get(boardTileId('cv')) as Rect;
    const feed = out.get(boardTileId('feed')) as Rect;
    expect(overlap(cv, feed)).toBe(false);
    for (const t of [cv, feed]) {
      expect(t.w).toBeGreaterThanOrEqual(min.w - 1e-6);
      expect(t.h).toBeGreaterThanOrEqual(min.h - 1e-6);
    }
  });

  it('at the area level the area tile stays and an outside board tile moves clear of it and its title', () => {
    const frames = new Map([
      ['a1', rect(0, 0, 4000, 3000)],
      ['solo', rect(1000, 3500, 4000, 3000)],
    ]);
    const out = areaLevelLayout([{ areaId: 'A', boardIds: ['a1'] }], frames);
    const area = out.tileRects.get(rollupId('A')) as Rect;
    const solo = out.tileRects.get(boardTileId('solo')) as Rect;
    expect(area).toEqual(areaTileRect(tileRect(['a1'], frames) as Rect));
    expect(solo.w).toBe(4000);
    expect(solo.h).toBe(3000);
    expect(overlap(area, solo)).toBe(false);
    // Below the area tile; and a tile below an area keeps clear of nothing more than the gap.
    expect(solo.y).toBeGreaterThanOrEqual(area.y + area.h + PUSH_GAP - 1e-6);
  });

  it('an outside board tile starts at the area level where it sits at the board-tile level', () => {
    // A small board grown to its minimum pushes `solo` at the board-tile level; at the area level the small board is
    // under its area's tile, which is about its frame and clear of `solo`.
    const frames = new Map([
      ['small', rect(0, 0, 400, 300)],
      ['solo', rect(1000, 0, 4000, 3000)],
    ]);
    const mins = new Map([['small', { w: 3000, h: 2250 }]]);
    const boardLevel = boardTileLevelLayout(frames, mins);
    const atBoards = boardLevel.tileRects.get(boardTileId('solo')) as Rect;
    expect(atBoards.x).toBeGreaterThan(1000);
    const atAreas = areaLevelLayout([{ areaId: 'A', boardIds: ['small'] }], frames, mins, boardLevel).tileRects.get(
      boardTileId('solo'),
    ) as Rect;
    expect(atAreas).toEqual(atBoards);
  });

  it("the minimum is the leanest layout with every status, a story map's stories, or Not loaded, at the entry zoom", () => {
    const flow = (px: number) => (px + 2 * BORDER_PX) / BOARD_TILE_MIN_ZOOM;
    expect(boardTileMin(null)).toEqual({
      w: flow(boardLayoutSize('not-loaded', boardMinContent(null)).w),
      h: flow(boardLayoutSize('not-loaded', boardMinContent(null)).h),
    });
    const board = {
      type: undefined,
      statuses: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
      lanes: [{ valueCards: [{ achieved: null }, { achieved: null }, { achieved: null }, { achieved: 'x' }] }],
    } as unknown as Board;
    const c = boardMinContent(board);
    expect(c).toMatchObject({ loaded: true, story: false, statuses: 3, topGoals: 2 });
    const s = boardLayoutSize('no-external', c);
    expect(boardTileMin(board)).toEqual({ w: flow(s.w), h: flow(s.h) });
    // More statuses need a taller tile.
    const more = { ...board, statuses: [...board.statuses, { id: 's4' }] } as Board;
    expect(boardTileMin(more).h).toBeGreaterThan(boardTileMin(board).h);
  });
});
