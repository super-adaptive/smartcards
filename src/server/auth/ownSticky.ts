import type { User } from '../../shared/accounts';
import { CommandError } from '../../shared/commands';
import type { Id } from '../../shared/types';
import type { BoardStore } from '../store';
import type { Authorize } from './authorize';

/**
 * Whether the user may change this card's text as themselves, asked of the one guard as an edit of it: `write` on the
 * board, or the board type's own-sticky rule (brainstorm call 7); a brainstorm theme needs its board admin (R14). False
 * for a board that isn't there.
 */
export function mayWriteCard(authorize: Authorize, store: BoardStore, user: User, boardId: Id, cardId: Id): boolean {
  const held = store.peek(boardId)?.board;
  if (!held) return false;
  // Shared typing saves `title`/`description`: an edit of this card's text, on record as the user.
  const edit = { type: 'card.update', cardId, patch: {} } as const;
  try {
    authorize.boardCommand(user, held, edit, undefined, { kind: 'person', personId: user.id });
    return true;
  } catch (e) {
    if (e instanceof CommandError) return false;
    throw e;
  }
}
