import { type ServerMessage, type TextField, TextFrame, type TextFrameData } from '../../shared/live';
import type { Id } from '../../shared/types';
import type { LiveConnection } from './connection';

/** Something the server said about one field, in the order it said it. */
export type TextEvent = { message: ServerMessage } | { frame: TextFrameData };

interface Held {
  events: TextEvent[];
  /** Updates went by that weren't kept: the document has to ask for them. */
  missed: boolean;
}

interface CardTextState {
  open: Map<Id, Record<TextField, Held>>;
  attached: Set<string>;
}

const FIELDS: TextField[] = ['title', 'description'];
const MAX_HELD_CARETS = 32;
const states = new WeakMap<LiveConnection, CardTextState>();

function stateOf(connection: LiveConnection): CardTextState {
  let state = states.get(connection);
  if (!state) {
    state = { open: new Map(), attached: new Set() };
    states.set(connection, state);
  }
  return state;
}

const fresh = (): Held => ({ events: [], missed: false });
/** Board ids never hold a `/`, so a card's key can't be read as another board's. */
const cardKey = (boardId: Id, cardId: Id) => `${boardId}/${cardId}`;
const attachKey = (boardId: Id, cardId: Id, field: TextField) => `${field}:${cardKey(boardId, cardId)}`;

function holdFrame(held: Held, frame: TextFrameData): void {
  if (frame.kind === TextFrame.Update) {
    held.missed = true;
    return;
  }
  if (frame.kind === TextFrame.Awareness) {
    const carets = held.events.filter((e) => 'frame' in e && e.frame.kind === TextFrame.Awareness);
    if (carets.length >= MAX_HELD_CARETS) held.events.splice(held.events.indexOf(carets[0] as TextEvent), 1);
  }
  held.events.push({ frame });
}

/**
 * The one owner of a card's `text.join` and `text.leave`: presence needs them as soon as the modal opens, in solo mode
 * too, and a re-join after a reconnect (`welcome`) covers both fields at once.
 *
 * The answer can arrive before the editor's lazy chunk has loaded, so what the server says to a field nobody is attached
 * to yet is held for `attachTextField`. It stays small however long a solo modal is open: updates only leave a mark.
 */
export function openCardText(connection: LiveConnection, boardId: Id, cardId: Id): () => void {
  const state = stateOf(connection);
  const held: Record<TextField, Held> = { title: fresh(), description: fresh() };
  const key = cardKey(boardId, cardId);
  state.open.set(key, held);
  const waiting = (field: TextField) => !state.attached.has(attachKey(boardId, cardId, field));
  const join = () => void connection.send({ t: 'text.join', b: boardId, cardId });
  const restart = () => {
    for (const field of FIELDS) if (waiting(field)) held[field] = fresh();
  };
  join();
  const offMessage = connection.on('message', (m) => {
    if (m.t === 'pong' || m.t === 'canvas.change' || m.t === 'access' || m.b !== boardId) return;
    if (m.t === 'welcome') {
      restart();
      join();
    } else if (m.t === 'text.joined' && m.cardId === cardId) {
      restart();
      for (const field of FIELDS) if (waiting(field)) held[field].events.push({ message: m });
    } else if (m.t === 'text.error' && m.cardId === cardId && waiting(m.field)) {
      const others = held[m.field].events.filter((e) => !('message' in e && e.message.t === 'text.error'));
      held[m.field].events = [...others, { message: m }];
    }
  });
  const offFrame = connection.on('frame', (f) => {
    if (f.boardId === boardId && f.cardId === cardId && waiting(f.field)) holdFrame(held[f.field], f);
  });
  return () => {
    offMessage();
    offFrame();
    state.open.delete(key);
    connection.send({ t: 'text.leave', b: boardId, cardId });
  };
}

/**
 * Hands one field's held events to its document, which takes over from here. They stay held after `detach`, because
 * StrictMode mounts a document twice in one go and the second needs them as well.
 */
export function attachTextField(
  connection: LiveConnection,
  boardId: Id,
  cardId: Id,
  field: TextField,
): { events: readonly TextEvent[]; missed: boolean; detach: () => void } {
  const state = stateOf(connection);
  const key = attachKey(boardId, cardId, field);
  state.attached.add(key);
  const held = state.open.get(cardKey(boardId, cardId))?.[field];
  return { events: [...(held?.events ?? [])], missed: held?.missed ?? false, detach: () => state.attached.delete(key) };
}
