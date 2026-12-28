// Card keys (#52): a caller's stable name for a card, such as "MEM-482", unique among its board's cards.

import type { Board, Card, Id } from './types';

export const MAX_KEY_LENGTH = 64;
/** How a tool argument names a card by key instead of by id. */
export const KEY_REF = 'ext:';

/** A stored key: 1 to 64 characters, no whitespace, and not a reference prefix (`ext:`, `$`). */
export const validKey = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length >= 1 &&
  v.length <= MAX_KEY_LENGTH &&
  !/\s/.test(v) &&
  !v.startsWith(KEY_REF) &&
  !v.startsWith('$');

/** The card holding a key on a board, other than `except`. */
export const cardWithKey = (board: Pick<Board, 'cards'>, key: string, except?: Id): Card | undefined =>
  board.cards.find((c) => c.key === key && c.id !== except);

/** Every key held by two cards of the board, naming both (validation). */
export function keyErrors(board: Pick<Board, 'cards'>): string[] {
  const seen = new Map<string, Id>();
  const errors: string[] = [];
  for (const c of board.cards) {
    if (c.key === undefined) continue;
    if (!validKey(c.key)) {
      errors.push(
        `card ${c.id}: key must be 1 to ${MAX_KEY_LENGTH} characters without spaces, not starting with ext: or $`,
      );
      continue;
    }
    const other = seen.get(c.key);
    if (other) errors.push(`cards "${other}" and "${c.id}" both have key "${c.key}"`);
    else seen.set(c.key, c.id);
  }
  return errors;
}
