import type { ServerMessage } from '../../shared/live';
import type { Id } from '../../shared/types';
import type { LiveConnection } from './connection';
import { PresenceStore } from './PresenceStore';
import { PointerBuffer } from './pointerBuffer';

export interface LivePointer {
  key: string;
  name: string;
  buffer: PointerBuffer;
}

/** One board's live side, over the canvas socket: everything it sends names `boardId`. */
export interface LiveHandle {
  boardId: Id;
  connection: LiveConnection;
  /** By connection id. Mutated in place; `onPointersChange` fires when connections appear or leave. */
  pointers: Map<string, LivePointer>;
  onPointersChange(fn: () => void): () => void;
  /** Who else is on the board and in which cards (me left out). */
  presence: PresenceStore;
}

/**
 * Applies a `pointers` batch; true when the set of connections changed. My own key is never drawn (my other tab),
 * and a person with several tabs shows only the tab that moved last: a new connection of a key replaces the old.
 */
export function applyPointers(
  pointers: Map<string, LivePointer>,
  m: Extract<ServerMessage, { t: 'pointers' }>,
  ownKey: string | null,
): boolean {
  let changed = false;
  for (const p of m.moved) {
    if (p.key === ownKey) continue;
    let entry = pointers.get(p.id);
    if (!entry) {
      for (const [id, other] of pointers) {
        if (other.key !== p.key) continue;
        pointers.delete(id);
      }
      entry = { key: p.key, name: p.name, buffer: new PointerBuffer() };
      pointers.set(p.id, entry);
      changed = true;
    }
    if (entry.name !== p.name) {
      entry.name = p.name;
      changed = true;
    }
    // The sample's own time when the sender gave one; the frame's time keeps the clocks lined up either way.
    entry.buffer.push(p.at ?? m.at, p.a, performance.now(), m.at);
  }
  for (const id of m.gone) changed = pointers.delete(id) || changed;
  return changed;
}

/**
 * A board's handle on the canvas socket, with what keeps it current: `receive` takes the messages about this board,
 * `reset` forgets everything when the socket is no longer open (a new one knows nothing of the old).
 */
export function boardLive(
  connection: LiveConnection,
  boardId: Id,
  ownKey: string | null,
): { handle: LiveHandle; receive: (m: ServerMessage) => void; reset: () => void } {
  const presence = new PresenceStore(ownKey);
  const pointers = new Map<string, LivePointer>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const fn of listeners) fn();
  };
  const clear = () => {
    if (pointers.size === 0) return;
    pointers.clear();
    changed();
  };
  const handle: LiveHandle = {
    boardId,
    connection,
    pointers,
    presence,
    onPointersChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const receive = (m: ServerMessage) => {
    if (m.t === 'welcome') {
      // A fresh connection to the board: whatever was tracked belongs to the old one.
      presence.apply(m.presence);
      return clear();
    }
    if (m.t === 'presence') return presence.apply(m.presence);
    if (m.t === 'pointers' && applyPointers(pointers, m, ownKey)) changed();
  };
  const reset = () => {
    presence.clear();
    clear();
  };
  return { handle, receive, reset };
}
