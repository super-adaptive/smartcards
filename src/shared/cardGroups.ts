// Card groups (#50): a free-text theme on a card, such as "Calendar", that keeps its cards together.

import type { Board, Id } from './types';

export const MAX_GROUP_LENGTH = 60;

/** A stored group: trimmed text of 1 to 60 characters. */
export const validGroup = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 1 && v.length <= MAX_GROUP_LENGTH && v.trim() === v;

/** The groups of a lane's cards (or the whole board's), in order of first appearance top to bottom. */
export function groupsOf(board: Pick<Board, 'cards'>, laneId?: Id): string[] {
  const cards = board.cards
    .filter((c) => laneId === undefined || c.laneId === laneId)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return [...new Set(cards.flatMap((c) => (c.group ? [c.group] : [])))];
}
