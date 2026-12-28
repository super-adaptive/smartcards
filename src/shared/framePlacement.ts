import type { Rect } from './layout';
import type { Id } from './types';

/** Gap between the boards of the unplaced row. */
export const UNPLACED_GAP = 400;
/** Placements are integers within this distance of the canvas origin, on both axes. */
export const MAX_PLACEMENT = 1_000_000;

/** Where a board's frame sits on the canvas (its top-left corner), and the area it belongs to, if any. */
export interface BoardPlacement {
  x: number;
  y: number;
  areaId: Id | null;
}

/** The outer size of a board's frame (`boardFrameSize`), as the canvas needs it for the overlap rule. */
export interface BoardFrameSize {
  id: Id;
  width: number;
  height: number;
}

export function frameRectOf(placement: BoardPlacement, size: BoardFrameSize): Rect {
  return { x: placement.x, y: placement.y, w: size.width, h: size.height };
}
