import { describe, expect, it } from 'vitest';
import type { Rect } from '../../shared/layout';
import { canvasBounds } from '../canvas/zoom';
import { drawnRects, type FitLevels, type FitPlan, fitCeiling, fitTopPx, planFit } from './canvasFit';
import { AREA_TITLE_PX } from './geometry';
import { enterZoom, exitZoom, levelFor } from './levels';

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });

// Two areas: `a` holds boards a1 and a2, `b` holds the tall b1; board `c` is in no area.
const frames = new Map([
  ['a1', r(0, 0, 100, 100)],
  ['a2', r(0, 200, 100, 100)],
  ['b1', r(300, 0, 100, 3000)],
  ['c', r(600, 0, 100, 100)],
]);
const areas = [
  { areaId: 'a', rect: r(-10, -10, 120, 320) },
  { areaId: 'b', rect: r(290, -10, 120, 3020) },
];

describe('drawnRects', () => {
  it('without a roll-up level, fits the frames and the areas', () => {
    expect(drawnRects({ frames, areas, tileRects: new Map(), replaced: new Map() })).toEqual([
      ...frames.values(),
      ...areas.map((a) => a.rect),
    ]);
  });

  it('at the area level, fits the area tiles and the frames still drawn, never the frames and areas they replace', () => {
    const tileRects = new Map([
      ['rollup:a', r(-20, 50, 140, 105)],
      ['rollup:b', r(0, 1000, 700, 525)],
      ['board-tile:c', r(600, 0, 100, 100)],
    ]);
    const replaced = new Map([
      ['a1', 'rollup:a'],
      ['a2', 'rollup:a'],
      ['b1', 'rollup:b'],
      ['c', 'board-tile:c'],
    ]);
    expect(drawnRects({ frames, areas, tileRects, replaced })).toEqual([...tileRects.values()]);
  });

  it('keeps a frame no tile replaces and an area without a tile', () => {
    const frames2 = new Map([...frames, ['d', r(900, 0, 100, 100)]]);
    const tileRects = new Map([['rollup:a', r(-20, 50, 140, 105)]]);
    const replaced = new Map([
      ['a1', 'rollup:a'],
      ['a2', 'rollup:a'],
    ]);
    expect(drawnRects({ frames: frames2, areas, tileRects, replaced })).toEqual([
      r(-20, 50, 140, 105),
      frames.get('b1'),
      frames.get('c'),
      r(900, 0, 100, 100),
      areas[1]!.rect,
    ]);
  });
});

describe('fitCeiling', () => {
  it('has none while boards are shown or a level is pinned', () => {
    expect(fitCeiling(0, 0, false)).toBeUndefined();
    expect(fitCeiling(1, 1, true)).toBeUndefined();
    expect(fitCeiling(2, 0, true)).toBeUndefined();
  });

  it.each([1, 2] as const)('keeps level %i shown: its ceiling stays below the zoom that leaves it', (level) => {
    const ceiling = fitCeiling(level, level, false)!;
    expect(ceiling).toBeLessThan(exitZoom(level));
    expect(levelFor(ceiling, level, 2)).toBe(level);
  });

  it.each([
    [1, 0],
    [2, 0],
    [2, 1],
  ] as const)('reaches level %i from level %i: its ceiling stays below the zoom that enters it', (level, from) => {
    const ceiling = fitCeiling(level, from, false)!;
    expect(ceiling).toBeLessThan(enterZoom(level));
    expect(levelFor(ceiling, from, 2)).toBe(level);
  });
});

describe('planFit', () => {
  // A 1000 × 700 pane; the fit's zoom is the largest that shows every rect, under the ceiling.
  const zoomFor = ({ rects, maxZoom }: Pick<FitPlan, 'rects' | 'maxZoom'>) => {
    const b = canvasBounds([...rects]);
    return b ? Math.min(1000 / b.w, 700 / b.h, maxZoom ?? 2) : null;
  };
  // The boards' level draws wide frames; the area level draws a 4:3 tile far taller than they are.
  const boardsLevel = [r(0, 0, 20000, 2000)];
  const areaLevel = [r(5000, -3000, 10000, 7500)];
  const levelsOf = (level: 0 | 1 | 2, pinned = false): FitLevels => ({
    level,
    pinned,
    rectsAt: (l) => (l === 2 ? areaLevel : boardsLevel),
    levelAt: (zoom) => levelFor(zoom, level, 2) as 0 | 1 | 2,
  });
  const landsAt = (from: 0 | 1 | 2, plan: { rects: readonly Rect[]; maxZoom?: number }) => {
    const zoom = zoomFor(plan) as number;
    return { zoom, level: levelFor(zoom, from, 2) };
  };

  it.each([0, 1] as const)('from level %i, a fit that lands at the areas fits the area tiles there', (from) => {
    // The frames alone fit at 0.05, the area level: the plan fits its tiles instead.
    expect(zoomFor({ rects: boardsLevel })).toBeLessThan(enterZoom(2));
    const plan = planFit(levelsOf(from), zoomFor);
    expect(plan.rects).toBe(areaLevel);
    expect(plan.level).toBe(2);
    const { zoom, level } = landsAt(from, plan);
    expect(level).toBe(2);
    // Every tile is inside the view at the zoom it lands on.
    expect(10000 * zoom).toBeLessThanOrEqual(1000 + 1e-9);
    expect(7500 * zoom).toBeLessThanOrEqual(700 + 1e-9);
  });

  it('from the boards, a fit that stays at the boards fits the frames with no ceiling', () => {
    const small = { ...levelsOf(0), rectsAt: () => [r(0, 0, 2000, 1000)] };
    const plan = planFit(small, zoomFor);
    expect(plan).toEqual({ rects: [r(0, 0, 2000, 1000)], maxZoom: undefined, level: 0 });
  });

  it('at the area level, fits its tiles under the ceiling that keeps it', () => {
    const plan = planFit(levelsOf(2), zoomFor);
    expect(plan).toEqual({ rects: areaLevel, maxZoom: fitCeiling(2, 2, false), level: 2 });
    expect(landsAt(2, plan).level).toBe(2);
  });

  it('with a pin, fits what the pinned level draws, at any zoom', () => {
    const pinned: FitLevels = { ...levelsOf(1, true), levelAt: () => 1 };
    expect(planFit(pinned, zoomFor)).toEqual({ rects: boardsLevel, maxZoom: undefined, level: 1 });
  });

  it('keeps the area title’s screen height free at the top only at the area level', () => {
    expect(fitTopPx(0)).toBe(0);
    expect(fitTopPx(1)).toBe(0);
    expect(fitTopPx(2)).toBe(AREA_TITLE_PX);
    expect(AREA_TITLE_PX).toBeGreaterThanOrEqual(13 * 1.25 + 3);
  });
});
