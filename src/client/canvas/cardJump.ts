import { createContext } from 'react';
import type { Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';
import { PRESET_ZOOM } from './zoom';

/** The card a clone stands for, or a clone of this card: a board and a card on it. */
export interface CardTarget {
  boardId: Id;
  cardId: Id;
}

export interface CardJumpOptions {
  /** Move only the view: the focused board and the selection stay (the chain chip's jump to a root block). */
  keepSelection?: boolean;
}

/** Jumps the view to a card on any board of the canvas (focus, selection and the animation are the canvas's). */
export const CardJumpContext = createContext<(target: CardTarget, options?: CardJumpOptions) => void>(() => {});

type XY = { x: number; y: number };

export type CardJumpPlan = { type: 'center'; x: number; y: number; zoom: number } | { type: 'fit'; rect: Rect } | null;

/**
 * Where the view goes for a card: its centre at close zoom (or closer, never farther out) when the card is drawn;
 * else its board's frame in view; nothing when the board is not on the canvas.
 */
export function planCardJump(
  _target: CardTarget,
  where: { cardCentre: XY | null; frame: Rect | null },
  zoom: number,
): CardJumpPlan {
  if (where.cardCentre)
    return { type: 'center', x: where.cardCentre.x, y: where.cardCentre.y, zoom: Math.max(zoom, PRESET_ZOOM.close) };
  if (where.frame) return { type: 'fit', rect: where.frame };
  return null;
}
