import type { Board, Card, Id } from './types';

// Cards by id per board, cached by the identity of `board.cards`, so resolving 300 links never scans 1,000 cards (F16).
const cardMaps = new WeakMap<object, ReadonlyMap<Id, Card>>();

export function cardIndex(board: Pick<Board, 'cards'>): ReadonlyMap<Id, Card> {
  let cards = cardMaps.get(board.cards);
  if (!cards) {
    cards = new Map(board.cards.map((c) => [c.id, c]));
    cardMaps.set(board.cards, cards);
  }
  return cards;
}

export function cardOf(board: Pick<Board, 'cards'>, cardId: Id): Card | undefined {
  return cardIndex(board).get(cardId);
}
