import type { Id } from '../../shared/types';
import type { NodeDecor } from './scopes';

/** How a whole board is drawn: dimmed, or hidden (a roll-up tile stands in for it). */
export type BoardLook = 'dimmed' | 'hidden';

/**
 * One precedence for every source: the walk's focus card, then hidden (by the board's look or the board filter), then
 * dimmed by either, then the selected chain's root ring, then its impact tint (a dim or hide wins over both).
 */
export function nodeLook(
  cardId: Id,
  decor: NodeDecor | undefined,
  boardLook: BoardLook | undefined,
): 'focus' | 'hidden' | 'dimmed' | 'chain-root' | 'chain-impacted' | null {
  if (decor && cardId === decor.focusCardId) return 'focus';
  if (boardLook === 'hidden' || decor?.hidden?.has(cardId)) return 'hidden';
  if (boardLook === 'dimmed' || decor?.dimmed?.has(cardId)) return 'dimmed';
  if (decor?.roots?.has(cardId)) return 'chain-root';
  if (decor?.impacted?.has(cardId)) return 'chain-impacted';
  return null;
}
