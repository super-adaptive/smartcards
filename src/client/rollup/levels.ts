import { CARD_W } from '../../shared/layout';
import { PRESET_ZOOM } from '../canvas/zoom';

/**
 * On-screen card width (px) below which each roll-up level is entered: level 1 (board tiles) below 30 px, level 2
 * (areas) below 18 px.
 */
export const ROLLUP_BELOW: readonly number[] = [30, 18];
/** The same 10 % as semantic zoom: leaving a level needs the width to pass its threshold by this much. */
export const ROLLUP_HYSTERESIS = 0.1;
export const ROLLUP_FADE_MS = 200;
/** The smallest zoom a jump to a board or lane lands at on a canvas with levels: boards are drawn from here. */
export const ROLLUP_EXIT_ZOOM = PRESET_ZOOM.far;

/** The threshold between level `level - 1` and `level`; callers stay within `ROLLUP_BELOW.length`. */
const edge = (level: number) => ROLLUP_BELOW[level - 1] ?? 0;

/**
 * The roll-up level for a zoom: 0 shows boards, 1 board tiles, 2 the areas. `levels` is how many the canvas has (0 to 2); `prev` is
 * the level shown now, so a zoom hovering at a threshold doesn't flicker.
 */
export function levelFor(zoom: number, prev: number, levels: number): number {
  const w = CARD_W * zoom;
  const max = Math.min(levels, ROLLUP_BELOW.length);
  let level = Math.max(0, Math.min(prev, max));
  while (level > 0 && w >= edge(level) * (1 + ROLLUP_HYSTERESIS)) level--;
  while (level < max && w < edge(level + 1) * (1 - ROLLUP_HYSTERESIS)) level++;
  return level;
}

/** The zoom at which `level` (≥ 1) is left for a finer one. */
export function exitZoom(level: number): number {
  return (edge(level) * (1 + ROLLUP_HYSTERESIS)) / CARD_W;
}

/** The zoom below which `level` (≥ 1) is entered from a finer one. */
export function enterZoom(level: number): number {
  return (edge(level) * (1 - ROLLUP_HYSTERESIS)) / CARD_W;
}

/** What the level chip says: `Boards` at level 0, `Board tiles` at level 1, `Areas` at level 2. */
export function levelLabel(level: 0 | 1 | 2): 'Boards' | 'Board tiles' | 'Areas' {
  return level === 0 ? 'Boards' : level === 1 ? 'Board tiles' : 'Areas';
}
