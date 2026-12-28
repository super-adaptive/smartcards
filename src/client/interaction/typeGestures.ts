import type { Board, Command, Id } from '../../shared/types';
import { type CardTypes, cardTypeState, dataOf } from '../cardTypes/useCardTypes';

/**
 * The command a type gesture sends for the card under the pointer, or null when the card's type has no gesture on
 * this key. The type returns the new data; the server validates it like any other write.
 */
export function gestureCommand(types: CardTypes, board: Board, cardId: Id, key: string): Command | null {
  const card = board.cards.find((c) => c.id === cardId);
  const state = card && cardTypeState(types, board, card);
  const gesture = state?.type?.behavior.gestures?.find((g) => g.key === key);
  if (!card || !state?.type || !gesture) return null;
  const data = dataOf(card, state.codeType);
  const next = gesture.apply({ card, board, data });
  return {
    type: 'card.update',
    cardId,
    patch: { typeData: { [state.codeType]: { v: state.type.manifest.version, data: next } } },
  };
}
