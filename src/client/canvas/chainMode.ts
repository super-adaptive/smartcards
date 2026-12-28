import type { ChainMode } from '../../shared/chain';
import type { CardRef } from '../../shared/links';
import { cardPointerAction, type PointerInfo } from '../interaction/gestures';

/** The mode a click chose for the card it selects, kept next to that card (chain-modes design 2.2). */
export interface ChainPick extends CardRef {
  mode: ChainMode;
}

/**
 * The chain mode a click on a card chooses: a plain click full, ⇧-click up, ⇧⌘-click down. Null for every other
 * click (⌥, ⌃, ⌘ alone): those keep the mode the card has.
 */
export function clickedChainMode(e: Omit<PointerInfo, 'type'>): ChainMode | null {
  const action = cardPointerAction({ ...e, type: 'click' });
  if (action === 'flip') return 'full';
  if (action === 'chainUp') return 'up';
  if (action === 'chainDown') return 'down';
  return null;
}

/** The mode of the chain shown for `root`: the pick while it is for that card, else full. */
export function chainModeFor(pick: ChainPick | null, root: CardRef | null): ChainMode {
  return pick && root && pick.boardId === root.boardId && pick.cardId === root.cardId ? pick.mode : 'full';
}
