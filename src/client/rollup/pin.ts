import type { Id } from '../../shared/types';
import { AREA_LEVEL, BOARD_TILE_LEVEL, levelNumber, type ViewLevel, type ViewTarget } from '../../shared/views';

/** The level a person pinned on this tab; null follows the zoom. Never stored, except when saved into a view. */
export type Pin = ViewLevel | null;

/**
 * The level shown now: 0 boards, 1 board tiles, 2 areas. A check-in walk shows boards; a pin overrides the zoom at every
 * zoom (a stored rollUp of any depth is the area level); neither a pin nor the zoom's own level passes the canvas's
 * `levels` (an Areas pin on a canvas without areas shows board tiles, and takes effect again once an area holds a
 * board); a canvas without levels (`levels` 0) shows boards whatever is asked.
 */
export function shownLevelNumber(levels: number, zoomLevel: number, pin: Pin, walking: boolean): 0 | 1 | 2 {
  if (walking || levels < 1) return 0;
  if (pin) return Math.min(levelNumber(pin), levels) as 0 | 1 | 2;
  return zoomLevel >= 2 && levels >= 2 ? 2 : zoomLevel >= 1 ? 1 : 0;
}

/**
 * A jump to a board, or to a lane of one, that a pinned tile (an area's or the board's own) has replaced lifts the pin:
 * the target must show.
 */
export function pinAfterJump(pin: Pin, target: ViewTarget, replaced: (boardId: Id) => boolean): Pin {
  if (pin?.kind !== 'rollUp' && pin?.kind !== 'boardTiles') return pin;
  if (target.kind === 'board') return replaced(target.id) ? null : pin;
  if (target.kind === 'lane') return replaced(target.boardId) ? null : pin;
  return pin;
}

/** A pinned level one step in: areas give board tiles, board tiles give boards; no pin is unchanged. */
export function pinOneIn(pin: Pin): Pin {
  if (pin?.kind === 'rollUp') return BOARD_TILE_LEVEL;
  if (pin?.kind === 'boardTiles') return { kind: 'boards' };
  return pin;
}

/** The level shown, which is what saving a view captures: the pin when set, else the zoom's own. Areas save at depth 1. */
export function shownLevel(pin: Pin, level: 0 | 1 | 2): ViewLevel {
  if (pin) return shownLevel(null, levelNumber(pin));
  return level === 0 ? { kind: 'boards' } : level === 1 ? BOARD_TILE_LEVEL : AREA_LEVEL;
}
