import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import * as Y from 'yjs';
import {
  decodeAck,
  encodeTextFrame,
  MAX_FRAME_BYTES,
  type ServerMessage,
  type TextField,
  TextFrame,
  type TextFrameData,
  type TextFrameKind,
} from '../../shared/live';
import { applyTextChange, mergeOutsideEdit } from '../../shared/mergeEdit';
import type { Id } from '../../shared/types';
import { attachTextField, type TextEvent } from './cardText';
import type { LiveConnection, LiveState } from './connection';
import { endTyping, markTyped } from './typedCards';

export type TextDocStatus = 'syncing' | 'live' | 'reconnecting';

interface Events {
  /** `text` and `awareness` are new objects now: rebuild whatever was bound to them. */
  replaced: () => void;
  status: (status: TextDocStatus) => void;
  error: (message: string) => void;
}

/** How long a close waits for the server to confirm what was just typed, before saving it another way. */
const ACK_WAIT_MS = 1500;
/** A Yjs update without structs or deletes: `[0, 0]`. */
const EMPTY_UPDATE_BYTES = 2;

/** Marks what came from the server, so it isn't sent back. */
const SERVER = Symbol('server');
/**
 * The client side of one shared field: its Y.Doc and Awareness, and the frames that keep them with the server's. The
 * server's state is the only seed. Joining and leaving are the card's (`openCardText`), for both fields at once.
 */
export class TextDoc {
  text: Y.Text;
  awareness: Awareness;
  status: TextDocStatus;
  private doc: Y.Doc;
  /** The document of a new epoch and that epoch, until it has its first state and can take over. */
  private incoming: Y.Doc | null = null;
  private incomingEpoch: string | null = null;
  /** The epoch of `doc`. */
  private epoch: string | null = null;
  /** `incoming` holds the new session's text and I offered mine: this is my text as offered, until the answer. */
  private offeredFrom: string | null = null;
  /**
   * The last text the server told me it saved, or had saved when I joined. The socket is ordered and every update goes
   * out before the save is announced, so my document holds all of this text's history: a true ancestor of it.
   */
  private held = '';
  /** What the session I'm joining had saved, which becomes `held` once my document has that session's state. */
  private savedAtJoin: string | null = null;
  /** The card was deleted: nothing more goes out, and nothing is left to save. */
  private closed = false;
  private joined = false;
  /** Update and SyncUpdate frames sent since joining, as the server counts them. */
  private writes = 0;
  /** The number of the last of those that had something in it, and the last the server confirmed. Acks can skip numbers. */
  private lastWrite = 0;
  private lastAcked = 0;
  private destroyed = false;
  private readonly connection: LiveConnection;
  private readonly boardId: Id;
  private readonly cardId: Id;
  private readonly field: TextField;
  private readonly me: { name: string; color: string };
  private readonly listeners: { [K in keyof Events]: Set<Events[K]> } = {
    replaced: new Set(),
    status: new Set(),
    error: new Set(),
  };
  private readonly detach: () => void;
  private readonly off: (() => void)[];

  constructor(opts: {
    connection: LiveConnection;
    boardId: Id;
    cardId: Id;
    field: TextField;
    me: { name: string; color: string };
  }) {
    this.connection = opts.connection;
    this.boardId = opts.boardId;
    this.cardId = opts.cardId;
    this.field = opts.field;
    this.me = opts.me;
    this.status = this.connection.state === 'open' ? 'syncing' : 'reconnecting';
    this.doc = new Y.Doc();
    this.text = this.doc.getText('text');
    this.awareness = this.makeAwareness(this.doc);
    this.doc.on('update', this.onUpdate);
    this.off = [
      this.connection.on('state', (s) => this.onConnectionState(s)),
      this.connection.on('message', (m) => {
        if ('b' in m && m.b === this.boardId) this.onMessage(m);
      }),
      this.connection.on('frame', (f) => {
        if (this.mine(f)) this.onFrame(f);
      }),
    ];
    const held = attachTextField(this.connection, this.boardId, this.cardId, this.field);
    this.detach = held.detach;
    // A tick later, with nothing able to arrive in between. The server counts every answer, and StrictMode mounts a
    // document and throws it away in one go: held state must be answered by the document that stays, and only once.
    queueMicrotask(() => {
      if (this.destroyed) return;
      for (const event of held.events) this.replay(event);
      if (held.missed) this.send(TextFrame.SyncVector, Y.encodeStateVector(this.doc));
    });
  }

  /**
   * My text as it would go into a board that moved on while I couldn't reach a session, by the same rule as a recovery.
   * Null when the session has it all: leaving it saves, so a normal close adds nothing to the change log. Frames sent and
   * not confirmed get a moment; a socket can look open with nothing getting through. What's read is as of the call, and
   * this goes on working after `destroy`, which closing the modal is about to do. Null too with the card gone.
   */
  async pendingEdit(): Promise<((board: string) => string) | null> {
    if (this.closed || this.destroyed) return null;
    const { held } = this;
    const mine = this.text.toString();
    const edit = (board: string) => mergeOutsideEdit(held, board, mine);
    if (!this.joined || this.incoming || this.connection.state !== 'open') return edit;
    return (await this.confirmedInTime(this.lastWrite)) ? null : edit;
  }

  private confirmedInTime(upTo: number): Promise<boolean> {
    if (this.lastAcked >= upTo) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (confirmed: boolean) => {
        clearTimeout(timer);
        off();
        resolve(confirmed);
      };
      const timer = setTimeout(() => finish(false), ACK_WAIT_MS);
      const off = this.connection.on('frame', (f) => {
        if (f.kind !== TextFrame.Ack || !this.mine(f)) return;
        if (decodeAck(f.payload) >= upTo) finish(true);
      });
    });
  }

  private mine(f: TextFrameData): boolean {
    return f.boardId === this.boardId && f.cardId === this.cardId && f.field === this.field;
  }

  on<K extends keyof Events>(event: K, fn: Events[K]): () => void {
    (this.listeners[event] as Set<Events[K]>).add(fn);
    return () => {
      (this.listeners[event] as Set<Events[K]>).delete(fn);
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    endTyping(this.connection, this.boardId, this.cardId);
    for (const off of this.off) off();
    this.detach();
    // Sends the removal. The server also removes it at leave, so it doesn't matter which of the two gets there first.
    removeAwarenessStates(this.awareness, [this.doc.clientID], 'destroy');
    this.destroyed = true;
    this.dropDoc(this.doc, this.awareness);
    this.dropIncoming();
  }

  private replay(event: TextEvent): void {
    if ('message' in event) this.onMessage(event.message);
    else this.onFrame(event.frame);
  }

  private onConnectionState(state: LiveState): void {
    if (state === 'open') return;
    this.joined = false;
    // The server counts per join, and a new connection is a new join.
    this.writes = this.lastWrite = this.lastAcked = 0;
    // What it was waiting for is lost with the socket. The next join starts over, and `epoch` is still `doc`'s own.
    this.dropIncoming();
    this.setStatus('reconnecting');
  }

  private dropIncoming(): void {
    this.incoming?.destroy();
    this.incoming = null;
    this.incomingEpoch = null;
    this.offeredFrom = null;
    this.savedAtJoin = null;
  }

  private onMessage(m: ServerMessage): void {
    if (this.closed) return;
    if (m.t === 'text.joined' && m.cardId === this.cardId) {
      const epoch = m.epochs[this.field];
      this.dropIncoming();
      if (this.epoch !== null && this.epoch !== epoch) {
        this.incoming = new Y.Doc();
        this.incomingEpoch = epoch;
      } else this.epoch = epoch;
      this.savedAtJoin = m.saved[this.field];
      this.joined = true;
      this.setStatus('syncing');
      this.announce();
    } else if (m.t === 'text.error' && m.cardId === this.cardId && m.field === this.field) {
      for (const fn of this.listeners.error) fn(m.message);
    } else if (m.t === 'text.recovered' && m.cardId === this.cardId && m.field === this.field) {
      if (this.offeredFrom === null || !this.incoming) return;
      // Taken: my text is in the session, so only what I typed since goes on top. Refused for what it would make of the
      // field: all of it stays here, for me to edit down. A viewer has nothing to bring.
      this.takeOver(this.incoming, m.denied ? this.text.toString() : m.restored ? this.offeredFrom : this.held);
      this.setStatus('live');
    } else if (m.t === 'text.saved' && m.cardId === this.cardId && m.field === this.field) {
      if (this.incoming) this.savedAtJoin = m.text;
      else this.held = m.text;
    } else if (m.t === 'text.closed' && m.cardId === this.cardId) {
      this.closed = true;
      this.joined = false;
      this.dropIncoming();
    }
  }

  private onFrame(f: TextFrameData): void {
    if (this.closed) return;
    switch (f.kind) {
      case TextFrame.SyncVector:
        this.sendWrite(TextFrame.SyncUpdate, Y.encodeStateAsUpdate(this.incoming ?? this.doc, f.payload));
        return;
      case TextFrame.SyncUpdate:
        Y.applyUpdate(this.incoming ?? this.doc, f.payload, SERVER);
        if (this.offeredFrom !== null) return;
        if (this.incoming) {
          if (this.offer(this.incoming)) return;
        } else if (this.savedAtJoin !== null) {
          this.held = this.savedAtJoin;
          this.savedAtJoin = null;
        }
        if (this.joined) this.setStatus('live');
        return;
      case TextFrame.Update:
        Y.applyUpdate(this.incoming ?? this.doc, f.payload, SERVER);
        return;
      case TextFrame.Ack:
        this.lastAcked = Math.max(this.lastAcked, decodeAck(f.payload));
        return;
      case TextFrame.Awareness:
        if (!this.incoming) applyAwarenessUpdate(this.awareness, f.payload, SERVER);
    }
  }

  /**
   * The session this document belonged to is gone, and what it held may have gone with it. One merge from one ancestor:
   * a deletion saved meanwhile shows from `held` to the new text and stays, a word saved while I was away too, and what's
   * mine shows from `held` to my text. What both have is the same change, and comes out once. It goes to the server as
   * an offer and comes back as the session's text. True while waiting for that answer, with typing going on here.
   */
  private offer(next: Y.Doc): boolean {
    const mine = this.text.toString();
    const text = mergeOutsideEdit(this.held, next.getText('text').toString(), mine);
    if (text === next.getText('text').toString()) {
      this.takeOver(next, mine);
      return false;
    }
    const message = {
      t: 'text.recover',
      b: this.boardId,
      cardId: this.cardId,
      field: this.field,
      text,
    } as const;
    // The socket would close on anything larger, and again on every return. As edits it can go in pieces.
    if (new TextEncoder().encode(JSON.stringify(message)).length > MAX_FRAME_BYTES || !this.connection.send(message)) {
      this.takeOver(next, this.held);
      return false;
    }
    this.offeredFrom = mine;
    return true;
  }

  /** Swaps to the new session's document, and puts on it what I have beyond `base`. */
  private takeOver(next: Y.Doc, base: string): void {
    const mine = this.text.toString();
    this.dropDoc(this.doc, this.awareness);
    this.doc = next;
    this.epoch = this.incomingEpoch;
    this.held = this.savedAtJoin ?? this.held;
    this.savedAtJoin = null;
    this.offeredFrom = null;
    this.incoming = null;
    this.incomingEpoch = null;
    this.text = next.getText('text');
    this.awareness = this.makeAwareness(next);
    next.on('update', this.onUpdate);
    this.announce();
    applyTextChange(this.text, mergeOutsideEdit(base, this.text.toString(), mine), null);
    for (const fn of this.listeners.replaced) fn();
  }

  private dropDoc(doc: Y.Doc, awareness: Awareness): void {
    doc.off('update', this.onUpdate);
    awareness.destroy();
    doc.destroy();
  }

  private makeAwareness(doc: Y.Doc): Awareness {
    const awareness = new Awareness(doc);
    awareness.setLocalStateField('user', {
      name: this.me.name,
      color: this.me.color,
      colorLight: `${this.me.color}33`,
    });
    awareness.on('update', (change: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === SERVER || this.destroyed || this.incoming || awareness !== this.awareness) return;
      const id = doc.clientID;
      if (change.added.includes(id) || change.updated.includes(id) || change.removed.includes(id))
        this.send(TextFrame.Awareness, encodeAwarenessUpdate(awareness, [id]));
    });
    return awareness;
  }

  /** Tells a fresh join about my caret, past the clock of whatever the server still remembers of it. */
  private announce(): void {
    if (!this.incoming) this.awareness.setLocalState(this.awareness.getLocalState());
  }

  private readonly onUpdate = (update: Uint8Array, origin: unknown): void => {
    // Typing goes on in the old document while the new one gets ready. It can't merge into that session, and comes along
    // when it takes over. Offline it stays here too, until the next sync.
    if (origin === SERVER) return;
    // The editor's own changes carry an origin; a merge of an outside edit into my text has none.
    if (origin !== null) markTyped(this.connection, this.boardId, this.cardId);
    if (!this.incoming) this.sendWrite(TextFrame.Update, update);
  };

  /** A frame the server counts. An answer with nothing in it has nothing to wait for. */
  private sendWrite(kind: TextFrameKind, payload: Uint8Array): void {
    if (!this.send(kind, payload)) return;
    this.writes++;
    if (payload.length > EMPTY_UPDATE_BYTES) this.lastWrite = this.writes;
  }

  private send(kind: TextFrameKind, payload: Uint8Array): boolean {
    if (!this.joined) return false;
    return this.connection.sendFrame(
      encodeTextFrame({
        kind,
        field: this.field,
        boardId: this.boardId,
        cardId: this.cardId,
        payload,
      }),
    );
  }

  private setStatus(status: TextDocStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const fn of this.listeners.status) fn(status);
  }
}
