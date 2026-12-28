import type { Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';
import { rollupId } from '../canvas/nodeIds';
import { AREA_TITLE_PX } from './geometry';
import { enterZoom, exitZoom } from './levels';

export interface DrawnInput {
  /** Every board's frame on the canvas. */
  frames: ReadonlyMap<Id, Rect>;
  /** Every area as drawn, with its id. */
  areas: readonly { areaId: Id; rect: Rect }[];
  /** The current level's tiles, by node id (`RollUps.tileRects`); empty while boards are shown. */
  tileRects: ReadonlyMap<string, Rect>;
  /** Each board a tile replaces, to that tile's node id (`RollUps.replaced`). */
  replaced: ReadonlyMap<Id, string>;
}

/**
 * What Fit canvas fits: what a level draws. The tiles of a roll-up level, then the frames no tile replaces, then the
 * areas without a tile of their own. Without a level, every frame and area. (An area tile's title, a fixed height on
 * screen, is kept in view by the fit itself: `FitPlan.level`.)
 */
export function drawnRects({ frames, areas, tileRects, replaced }: DrawnInput): Rect[] {
  return [
    ...tileRects.values(),
    ...[...frames].filter(([id]) => !replaced.has(id)).map(([, rect]) => rect),
    ...areas.filter((a) => !tileRects.has(rollupId(a.areaId))).map((a) => a.rect),
  ];
}

/** Just under the zoom that enters or leaves a level: a fit no higher than this lands at that level. */
const BELOW = 0.99;

/**
 * The highest zoom a fit may land at to show `level`, reached from the level shown now (`from`): fitting a level's
 * tiles never zooms in far enough to leave that level, or, coming from a finer one, to stay short of it (it would then
 * draw what the fit did not fit). None for the boards, or while a pin holds the level at any zoom.
 */
export function fitCeiling(level: 0 | 1 | 2, from: 0 | 1 | 2, pinned: boolean): number | undefined {
  if (level === 0 || pinned) return undefined;
  return (from < level ? enterZoom(level) : exitZoom(level)) * BELOW;
}

/** What a fit needs to know of the levels: the one shown, what each draws, and where a zoom lands from here. */
export interface FitLevels {
  /** The level shown now. */
  level: 0 | 1 | 2;
  /** A pin holds the level at every zoom. */
  pinned: boolean;
  /** What a level draws, to fit (`drawnRects`). */
  rectsAt(level: 0 | 1 | 2): readonly Rect[];
  /** The level shown at a zoom reached from the zoom now. */
  levelAt(zoom: number): 0 | 1 | 2;
}

/** A fit's rects, the highest zoom it may land at, and the level it fits. */
export interface FitPlan {
  rects: readonly Rect[];
  maxZoom?: number;
  level: 0 | 1 | 2;
}

/**
 * Screen px a fit of `level` keeps free at the top of the pane: at the area level the topmost tile's title sits above
 * its rect, a fixed height on screen.
 */
export const fitTopPx = (level: 0 | 1 | 2) => (level === 2 ? AREA_TITLE_PX : 0);

/**
 * What Fit canvas (and a `?canvas=` open) fits: what will be drawn at the zoom it lands on. It fits the level shown;
 * when that fit lands at a coarser level, it fits that level's rects instead, under the ceiling that keeps it there.
 * `zoomFor` is the zoom a plan's fit lands at (null without any rect). Two steps at most, with no loop: the ceiling keeps
 * the second fit from landing finer. A second fit may land a little coarser still (board tiles can reach past their frames)
 * and is kept: it draws close to what it fit, and the areas are the coarsest level.
 */
export function planFit(levels: FitLevels, zoomFor: (plan: FitPlan) => number | null): FitPlan {
  const { level, pinned } = levels;
  const here: FitPlan = { rects: levels.rectsAt(level), maxZoom: fitCeiling(level, level, pinned), level };
  if (pinned) return here;
  const zoom = zoomFor(here);
  if (zoom === null) return here;
  const landed = levels.levelAt(zoom);
  if (landed <= level) return here;
  return { rects: levels.rectsAt(landed), maxZoom: fitCeiling(landed, level, false), level: landed };
}
