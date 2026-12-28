import type { Id } from '../../shared/types';

/**
 * The cards I am typing in, or finished typing in a moment ago, in this tab. A save of shared text goes on my board undo
 * stack only for these: another tab of the same person, or an agent acting as them, may be the one who typed. A mark
 * belongs to one connection and one board (two boards may hold the same card id), and ends with the first save pushed after the session ends (the leave
 * saves at once). One that no save claimed lapses after `ENDED_GRACE_MS`. Kept apart from `textDoc.ts` so the board can
 * ask without loading the editor and Yjs.
 */
const ENDED_GRACE_MS = 5000;

interface Mark {
  open: boolean;
  endedAt: number;
}
const marks = new WeakMap<object, Map<string, Mark>>();
/** Board ids never hold a `/`. */
const cardKey = (boardId: Id, cardId: Id) => `${boardId}/${cardId}`;

function marksOf(connection: object): Map<string, Mark> {
  let m = marks.get(connection);
  if (!m) {
    m = new Map();
    marks.set(connection, m);
  }
  return m;
}

/** I typed in this card (through the editor, not an outside edit merged into it). */
export const markTyped = (connection: object, boardId: Id, cardId: Id): void => {
  marksOf(connection).set(cardKey(boardId, cardId), { open: true, endedAt: 0 });
};

/** The session I typed in has ended. */
export const endTyping = (connection: object, boardId: Id, cardId: Id, now = Date.now()): void => {
  const mark = marksOf(connection).get(cardKey(boardId, cardId));
  if (mark?.open) {
    mark.open = false;
    mark.endedAt = now;
  }
};

/** Whether a save of this card is mine to undo. The first one after the session ends uses the mark up. */
export function claimTyped(connection: object, boardId: Id, cardId: Id, now = Date.now()): boolean {
  const m = marksOf(connection);
  const key = cardKey(boardId, cardId);
  const mark = m.get(key);
  if (!mark) return false;
  if (mark.open) return true;
  m.delete(key);
  return now - mark.endedAt <= ENDED_GRACE_MS;
}
