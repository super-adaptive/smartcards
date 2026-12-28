import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { CommandError } from '../../shared/commands';
import {
  actorKey,
  encodeAck,
  encodeTextFrame,
  MAX_DESCRIPTION,
  MAX_TITLE,
  SAVE_MAX_MS,
  SAVE_PAUSE_MS,
  SESSION_GRACE_MS,
  type ServerMessage,
  type TextField,
  TextFrame,
  type TextFrameData,
  type TextFrameKind,
} from '../../shared/live';
import { applyTextChange, mergeOutsideEdit } from '../../shared/mergeEdit';
import type { Actor, Card, Id } from '../../shared/types';

export type SaveFn = (patch: Partial<Record<TextField, string>>, actor: Actor, coEditors: Actor[]) => Promise<void>;
export type DecodedFrame = TextFrameData;

export interface TextSessionOptions {
  /** The card's board; every frame and message the session sends names it. */
  boardId: Id;
  cardId: Id;
  card: Pick<Card, 'title' | 'description'>;
  save: SaveFn;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  sessionGraceMs?: number;
  /** Called once, when the session is over and its owner should forget it. */
  onEnd?: () => void;
}

/** Whom a save goes on record as: the last typist, under the name the session knows them by, and the others. */
type Credit = { actor: Actor; name: string; coEditors: Actor[] };

/** A frame that can't be read: its connection closes, and nothing else is affected. */
export class BadFrameError extends Error {}

const FIELDS: TextField[] = ['title', 'description'];
const LIMITS: Record<TextField, number> = { title: MAX_TITLE, description: MAX_DESCRIPTION };
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;
const NEWLINE = /\r\n|\r|\n/g;
const NOT_SAVED_YET = 'Not saved yet: retrying';
const SHUTDOWN_TRIES = 3;
const SHUTDOWN_GAP_MS = 200;
const MAX_CARET_BYTES = 4096;
/** A tab has one; more than a few is someone filling the session with fake carets. */
const MAX_CARETS_PER_CONNECTION = 8;
/** What a CSS colour needs, and without `;` or `:` nothing else can follow it into the style attribute it ends up in. */
const SAFE_COLOR = /^[#\w(),.%\s-]{1,40}$/;
/** Marks the session's own edits, which go to everyone; a client's edit goes to everyone else. */
const SERVER = Symbol('server');
const LEAVING = Symbol('leaving');

interface FieldState {
  doc: Y.Doc;
  text: Y.Text;
  awareness: Awareness;
  /** What the board held when this session began. */
  seed: string;
  /** What the board holds, as far as this session has heard. */
  lastSaved: string;
  /** The text of the save under way, until the store confirms it. */
  inFlight: string | null;
  /** Who typed since the last save, under the name the session knows them by, with the order of their latest edit. */
  typists: Map<string, Typist>;
  /** The reason last reported, which someone joining hears too. A value that stays invalid is reported once. */
  error: string | null;
  /** Which connection each awareness client id belongs to: the first to claim it, until it leaves. */
  caretOwners: Map<number, string>;
}

interface Typist {
  actor: Actor;
  name: string;
  order: number;
}

/** Who a connection is. The server knows the name; a client can't choose how it appears to others. */
export interface TextMember {
  actor: Actor;
  name: string;
  canWrite: () => Promise<boolean>;
}

interface Member {
  who: TextMember;
  send: (frame: Uint8Array | string) => void;
  updates: Record<TextField, number>;
  /**
   * Whether this client's document may hold what the server doesn't. `needed`: a frame was refused, so the next accepted
   * one sends a vector. `waiting`: a vector went out. Anything but `clear` withholds Acks for the field.
   */
  resync: Record<TextField, 'clear' | 'needed' | 'waiting'>;
  /** Client ids this connection has claimed, until it leaves; removing a caret doesn't give up its id. */
  claimed: Record<TextField, Set<number>>;
  /** The awareness clients this connection speaks for, removed when it leaves. */
  clients: Record<TextField, Set<number>>;
}

const withoutNewlines = (s: string) => s.replace(NEWLINE, ' ');
const clean = (field: TextField, s: string) => (field === 'title' ? withoutNewlines(s) : s);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The caret state others receive, in the shape `y-codemirror.next` reads: `{ user: { name, color, colorLight? }, cursor }`.
 * The name is the server's. Colours may come from the client. Everything else is dropped.
 */
function caretState(claimed: Record<string, unknown>, name: string): Record<string, unknown> {
  const user: Record<string, unknown> = { name };
  if (isRecord(claimed.user)) {
    for (const key of ['color', 'colorLight']) {
      const value = claimed.user[key];
      if (typeof value === 'string' && SAFE_COLOR.test(value)) user[key] = value;
    }
  }
  const { cursor } = claimed;
  return { user, cursor: isRecord(cursor) ? cursor : null };
}

/** Why this text can't be saved, if so. */
function invalidReason(field: TextField, text: string): string | null {
  if (field === 'title' && text.trim() === '') return 'A card needs a title';
  if (text.length > LIMITS[field] && Array.from(text).length > LIMITS[field]) {
    return `A ${field} can be at most ${LIMITS[field].toLocaleString('en-US')} characters`;
  }
  return null;
}

/**
 * The shared text of one open card: a Yjs document and an awareness per field, in memory only. People's typing merges
 * here and reaches the board as plain text through `save`: 2 s after a pause, at most 10 s after the first unsaved edit,
 * and when someone leaves. Typed text is never given up on: a failed save stays dirty and retries, and the session
 * doesn't end until it succeeds. The one exception is a save refused because its typist may no longer write (`putBack`).
 */
export class TextSession {
  readonly epochs: Record<TextField, string>;
  private readonly fields: Record<TextField, FieldState>;
  private readonly members = new Map<string, Member>();
  private readonly boardId: Id;
  private readonly cardId: Id;
  private readonly saveText: SaveFn;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly graceMs: number;
  private readonly onEnd?: () => void;

  private saveTimer: unknown = null;
  private graceTimer: unknown = null;
  /** When the oldest edit not yet part of a save was made. */
  private unsavedSince: number | null = null;
  private saving: Promise<boolean> | null = null;
  private failures = 0;
  private notBefore = 0;
  private editOrder = 0;
  /** Credit for a save that only re-writes a merge, when nobody typed since the save before it. */
  private lastTypist: Pick<Typist, 'actor' | 'name'> | null = null;
  private over = false;

  constructor(opts: TextSessionOptions) {
    this.boardId = opts.boardId;
    this.cardId = opts.cardId;
    this.saveText = opts.save;
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? setTimeout;
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.graceMs = opts.sessionGraceMs ?? SESSION_GRACE_MS;
    this.onEnd = opts.onEnd;
    this.fields = {
      title: this.makeField('title', clean('title', opts.card.title)),
      description: this.makeField('description', opts.card.description),
    };
    this.epochs = { title: crypto.randomUUID(), description: crypto.randomUUID() };
  }

  /** True while some text differs from the board, including text that can't be saved as it is. */
  get dirty(): boolean {
    return FIELDS.some((field) => this.fields[field].text.toString() !== this.fields[field].lastSaved);
  }

  get ended(): boolean {
    return this.over;
  }

  /** The connections in the session. */
  get connections(): string[] {
    return [...this.members.keys()];
  }

  join(connectionId: string, who: TextMember, send: (frame: Uint8Array | string) => void): void {
    if (this.over) return;
    this.stopGrace();
    const previous = this.members.get(connectionId);
    const member: Member = previous
      ? { ...previous, who, send }
      : {
          who,
          send,
          updates: { title: 0, description: 0 },
          resync: { title: 'clear', description: 'clear' },
          claimed: { title: new Set(), description: new Set() },
          clients: { title: new Set(), description: new Set() },
        };
    this.members.set(connectionId, member);
    const saved = { title: this.fields.title.lastSaved, description: this.fields.description.lastSaved };
    send(
      JSON.stringify({
        t: 'text.joined',
        b: this.boardId,
        cardId: this.cardId,
        epochs: this.epochs,
        saved,
      } satisfies ServerMessage),
    );
    for (const field of FIELDS) {
      const { doc, awareness, error } = this.fields[field];
      send(this.frame(TextFrame.SyncVector, field, Y.encodeStateVector(doc)));
      send(this.frame(TextFrame.SyncUpdate, field, Y.encodeStateAsUpdate(doc)));
      const known = [...awareness.getStates().keys()];
      if (known.length) send(this.frame(TextFrame.Awareness, field, encodeAwarenessUpdate(awareness, known)));
      if (error) send(this.errorMessage(field, error));
    }
  }

  /** Saves at once, whoever else is still in. Never rejects. */
  async leave(connectionId: string): Promise<void> {
    const member = this.members.get(connectionId);
    if (!member) return;
    this.members.delete(connectionId);
    for (const field of FIELDS) {
      const { awareness, caretOwners } = this.fields[field];
      removeAwarenessStates(awareness, [...member.clients[field]], LEAVING);
      for (const client of member.claimed[field]) caretOwners.delete(client);
    }
    if (this.members.size === 0) this.startGrace();
    await this.flush();
  }

  /**
   * Handles one frame of a connection. The caller keeps each connection's frames in order. Rejects with BadFrameError
   * for a frame that can't be read, or with whatever `canWrite` rejected with; either way nothing was merged.
   */
  async receive(connectionId: string, frame: DecodedFrame): Promise<void> {
    const member = this.members.get(connectionId);
    if (!member || this.over) return;
    const { field, payload } = frame;
    const state = this.fields[field];
    switch (frame.kind) {
      case TextFrame.SyncVector:
        member.send(
          this.frame(
            TextFrame.SyncUpdate,
            field,
            readable(() => Y.encodeStateAsUpdate(state.doc, payload)),
          ),
        );
        return;
      case TextFrame.Update:
      case TextFrame.SyncUpdate:
        return this.merge(connectionId, member, field, payload, frame.kind === TextFrame.SyncUpdate);
      case TextFrame.Awareness:
        this.relayCarets(connectionId, member, field, payload);
        return;
      default:
        throw new BadFrameError('a client does not send this kind of frame');
    }
  }

  /** A write to the board that may be this session's own save, or someone else's. Merged in if it is someone else's. */
  outsideEdit(field: TextField, written: string): void {
    if (this.over) return;
    const state = this.fields[field];
    const theirs = clean(field, written);
    if (theirs === state.inFlight) {
      // Our own save, committed: from here on outside edits are relative to it.
      state.lastSaved = theirs;
      state.inFlight = null;
      return;
    }
    if (theirs === state.lastSaved) return;
    const merged = mergeOutsideEdit(state.lastSaved, state.text.toString(), theirs);
    applyTextChange(state.text, merged, SERVER);
    state.lastSaved = theirs;
    this.announceSaved(field, theirs);
    if (merged === theirs) state.typists.clear();
    else this.markUnsaved();
  }

  /**
   * A client's text from a session that is gone, already merged by it with this session's text (see `TextDoc`). Every
   * client that has something offers it, as what acknowledged text was lost is on all of them in any order: from the
   * seed, what two offers share is kept once. False, changing nothing, if the result couldn't be saved.
   */
  recover(field: TextField, text: string, connectionId?: string): boolean {
    if (this.over) return false;
    const member = connectionId === undefined ? [...this.members.values()][0] : this.members.get(connectionId);
    if (!member) return false;
    const state = this.fields[field];
    const offered = clean(field, text);
    if (invalidReason(field, offered)) return false;
    const before = state.text.toString();
    const merged = mergeOutsideEdit(state.seed, before, offered);
    if (invalidReason(field, merged)) return false;
    applyTextChange(state.text, merged, SERVER);
    if (state.text.toString() !== before) {
      this.credit(state, member.who);
      this.markUnsaved();
    }
    return true;
  }

  /** Saves everything savable now and waits for it. Never rejects; a failure stays dirty and retries by itself. */
  async flush(): Promise<void> {
    for (;;) {
      const saved = await this.saveOnce();
      if (!saved || this.over || !this.hasSavable()) return;
    }
  }

  /**
   * The server is stopping: a few quick tries, whatever the backoff says, then the session ends. What still isn't saved
   * is left to the clients' recovery.
   */
  async finish(): Promise<void> {
    for (let attempt = 1; attempt <= SHUTDOWN_TRIES; attempt++) {
      await this.flush();
      if (this.over || !this.hasSavable() || attempt === SHUTDOWN_TRIES) break;
      await new Promise<void>((resolve) => this.setTimer(resolve, SHUTDOWN_GAP_MS));
    }
    if (!this.over && this.dirty)
      console.error(`board "${this.boardId}", card "${this.cardId}": shared text not saved at shutdown`);
    this.dispose();
  }

  /** The card is gone: tells everyone in the session who did it. Nothing more can be saved. */
  closeDeleted(by: string): void {
    const closed: ServerMessage = { t: 'text.closed', b: this.boardId, cardId: this.cardId, reason: 'deleted', by };
    for (const member of this.members.values()) member.send(JSON.stringify(closed));
    this.dispose();
  }

  /** Ends the session now, saving nothing further. */
  dispose(): void {
    if (this.over) return;
    this.over = true;
    this.stopSaveTimer();
    this.stopGrace();
    this.members.clear();
    for (const field of FIELDS) {
      this.fields[field].awareness.destroy();
      this.fields[field].doc.destroy();
    }
    this.onEnd?.();
  }

  private makeField(field: TextField, seed: string): FieldState {
    const doc = new Y.Doc();
    const text = doc.getText('text');
    text.insert(0, seed);
    const awareness = new Awareness(doc);
    awareness.setLocalState(null); // the server has no caret
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.broadcast(this.frame(TextFrame.Update, field, update), origin);
    });
    awareness.on(
      'update',
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const sender = typeof origin === 'string' ? this.members.get(origin) : undefined;
        if (sender) {
          for (const id of [...added, ...updated]) sender.clients[field].add(id);
          for (const id of removed) sender.clients[field].delete(id);
        }
        const changed = [...added, ...updated, ...removed];
        if (changed.length) {
          this.broadcast(this.frame(TextFrame.Awareness, field, encodeAwarenessUpdate(awareness, changed)), origin);
        }
      },
    );
    return {
      doc,
      text,
      awareness,
      seed,
      lastSaved: seed,
      inFlight: null,
      typists: new Map(),
      error: null,
      caretOwners: new Map(),
    };
  }

  private frame(kind: TextFrameKind, field: TextField, payload: Uint8Array): Uint8Array {
    return encodeTextFrame({ kind, field, boardId: this.boardId, cardId: this.cardId, payload });
  }

  private errorMessage(field: TextField, message: string): string {
    return JSON.stringify({
      t: 'text.error',
      b: this.boardId,
      cardId: this.cardId,
      field,
      message,
    } satisfies ServerMessage);
  }

  private broadcast(frame: Uint8Array | string, except?: unknown): void {
    for (const [id, member] of this.members) if (id !== except) member.send(frame);
  }

  private async merge(
    connectionId: string,
    member: Member,
    field: TextField,
    payload: Uint8Array,
    isAnswer: boolean,
  ): Promise<void> {
    const count = ++member.updates[field];
    const allowed = await member.who.canWrite();
    if (this.over || this.members.get(connectionId) !== member) return;
    const state = this.fields[field];
    if (!allowed) {
      // A client answering a sync with nothing to add writes nothing, whatever its role.
      if (readable(() => addsNothing(state.doc, payload))) {
        if (member.resync[field] === 'clear') member.send(this.frame(TextFrame.Ack, field, encodeAck(count)));
        return;
      }
      member.resync[field] = 'needed';
      member.send(this.errorMessage(field, 'You can view this board but not edit it'));
      return;
    }
    const before = state.text.toString();
    try {
      readable(() => Y.applyUpdate(state.doc, payload, connectionId));
    } finally {
      // Even a frame that failed partway may have merged something, which is now text like any other.
      if (field === 'title') this.replaceNewlines(state);
      if (state.text.toString() !== before) {
        this.credit(state, member.who);
        this.markUnsaved();
      }
    }
    const held = readable(() => isHeldBack(state.doc, payload));
    // The client's document may hold what the server never took: a refused frame, or what Yjs just set aside because it
    // follows one. Only an answer to the server's vector can bring that back, so nothing is acknowledged until then.
    if (member.resync[field] === 'waiting') {
      if (!isAnswer) return;
      if (!held) {
        member.resync[field] = 'clear';
        member.send(this.frame(TextFrame.Ack, field, encodeAck(count)));
        return;
      }
      member.resync[field] = 'needed';
    }
    if (member.resync[field] === 'needed' || held) {
      member.resync[field] = 'waiting';
      member.send(this.frame(TextFrame.SyncVector, field, Y.encodeStateVector(state.doc)));
      return;
    }
    member.send(this.frame(TextFrame.Ack, field, encodeAck(count)));
  }

  /** Only what this connection may say about carets it owns goes through, under the name the server knows it by. */
  private relayCarets(connectionId: string, member: Member, field: TextField, payload: Uint8Array): void {
    const { awareness, caretOwners } = this.fields[field];
    const accepted: Caret[] = [];
    for (const { client, clock, state } of readable(() => readCarets(payload))) {
      const owner = caretOwners.get(client);
      if (state === TOO_LARGE || (owner !== undefined && owner !== connectionId)) continue;
      if (state === null) {
        if (owner === connectionId) accepted.push({ client, clock, state });
        continue;
      }
      if (owner === undefined) {
        if (member.claimed[field].size >= MAX_CARETS_PER_CONNECTION) continue;
        caretOwners.set(client, connectionId);
        member.claimed[field].add(client);
      }
      accepted.push({ client, clock, state: caretState(state, member.who.name) });
    }
    if (accepted.length) applyAwarenessUpdate(awareness, writeCarets(accepted), connectionId);
  }

  /** Each newline on its own, so the text between them, and typing in it, isn't touched. */
  private replaceNewlines(state: FieldState): void {
    const found = [...state.text.toString().matchAll(NEWLINE)];
    if (found.length === 0) return;
    state.doc.transact(() => {
      for (const match of found.reverse()) {
        state.text.delete(match.index, match[0].length);
        state.text.insert(match.index, ' ');
      }
    }, SERVER);
  }

  /** After the updates that made this text, as the socket keeps order: whoever hears it holds all of its history. */
  private announceSaved(field: TextField, text: string): void {
    const saved: ServerMessage = { t: 'text.saved', b: this.boardId, cardId: this.cardId, field, text };
    this.broadcast(JSON.stringify(saved));
  }

  private credit(state: FieldState, { actor, name }: TextMember): void {
    state.typists.set(actorKey(actor), { actor, name, order: ++this.editOrder });
    this.lastTypist = { actor, name };
  }

  private markUnsaved(): void {
    this.unsavedSince ??= this.now();
    this.armSave();
  }

  /** Sets the next save: `due`, or by the pause and maximum rules. Never before a failed save's backoff is over. */
  private armSave(due?: number): void {
    this.stopSaveTimer();
    const now = this.now();
    const at = Math.max(due ?? Math.min(now + SAVE_PAUSE_MS, (this.unsavedSince ?? now) + SAVE_MAX_MS), this.notBefore);
    this.saveTimer = this.setTimer(
      () => {
        this.saveTimer = null;
        void this.saveOnce();
      },
      Math.max(at - now, 0),
    );
  }

  private stopSaveTimer(): void {
    if (this.saveTimer !== null) this.clearTimer(this.saveTimer);
    this.saveTimer = null;
  }

  private stopGrace(): void {
    if (this.graceTimer !== null) this.clearTimer(this.graceTimer);
    this.graceTimer = null;
  }

  private startGrace(): void {
    this.stopGrace();
    this.graceTimer = this.setTimer(() => {
      this.graceTimer = null;
      if (this.members.size > 0) return;
      // Typed text outlives the grace period until it is on the board.
      if (this.saving || this.hasSavable()) return this.startGrace();
      if (this.dirty)
        console.warn(`board "${this.boardId}", card "${this.cardId}": dropping shared text that can't be saved`);
      this.dispose();
    }, this.graceMs);
  }

  private hasSavable(): boolean {
    return FIELDS.some((field) => {
      const text = this.fields[field].text.toString();
      return text !== this.fields[field].lastSaved && invalidReason(field, text) === null;
    });
  }

  /** One round of saving, after any under way. False when the save failed. */
  private async saveOnce(): Promise<boolean> {
    while (this.saving) await this.saving;
    if (this.over) return true;
    const patch = this.collectPatch();
    if (!patch) {
      this.unsavedSince = null;
      return true;
    }
    const credit = this.creditFor(patch);
    if (!credit) return false;
    this.stopSaveTimer();
    this.unsavedSince = null;
    this.saving = this.write(patch, credit);
    const saved = await this.saving;
    this.saving = null;
    if (!this.over && saved && this.hasSavable() && this.saveTimer === null) this.markUnsaved();
    return saved;
  }

  /** What has changed and can be saved. A value that can't be is reported instead; its next edit tries again. */
  private collectPatch(): Partial<Record<TextField, string>> | null {
    const patch: Partial<Record<TextField, string>> = {};
    for (const field of FIELDS) {
      const state = this.fields[field];
      const text = state.text.toString();
      const reason = text === state.lastSaved ? null : invalidReason(field, text);
      if (reason && reason !== state.error) this.broadcast(this.errorMessage(field, reason));
      // A failure's hint stays until a save works, so someone joining mid-save hears it too.
      if (reason || text === state.lastSaved || state.error !== NOT_SAVED_YET) state.error = reason;
      if (reason) continue;
      if (text === state.lastSaved) state.typists.clear();
      else patch[field] = text;
    }
    return Object.keys(patch).length ? patch : null;
  }

  private creditFor(patch: Partial<Record<TextField, string>>): Credit | null {
    const latest = new Map<string, Typist>();
    for (const field of Object.keys(patch) as TextField[]) {
      for (const [key, typist] of this.fields[field].typists) {
        const known = latest.get(key);
        if (!known || known.order < typist.order) latest.set(key, typist);
      }
    }
    const inOrder = [...latest.values()].sort((a, b) => a.order - b.order);
    const last = inOrder.pop() ?? this.lastTypist;
    return last && { actor: last.actor, name: last.name, coEditors: inOrder.map((t) => t.actor) };
  }

  /**
   * Runs one save. Who typed goes back on a failure, so the retry credits them. A save refused because whoever it is
   * credited to may no longer write is not a failure: it is put back (`putBack`), and true, as nothing is left to retry.
   */
  private async write(patch: Partial<Record<TextField, string>>, { actor, name, coEditors }: Credit): Promise<boolean> {
    const fields = Object.keys(patch) as TextField[];
    const taken = new Map(fields.map((field) => [field, this.fields[field].typists]));
    for (const field of fields) {
      this.fields[field].typists = new Map();
      this.fields[field].inFlight = patch[field] as string;
    }
    try {
      await this.saveText(patch, actor, coEditors);
    } catch (e) {
      if (this.over) return false;
      if (e instanceof CommandError && e.code === 'forbidden') {
        this.putBack(fields, actor, name);
        return true;
      }
      for (const field of fields) {
        const state = this.fields[field];
        state.inFlight = null;
        const newer = state.typists;
        state.typists = taken.get(field) ?? new Map();
        for (const [key, typist] of newer) state.typists.set(key, typist);
      }
      this.saveFailed(fields, e);
      return false;
    }
    this.failures = 0;
    this.notBefore = 0;
    for (const field of fields) {
      const state = this.fields[field];
      if (state.error === NOT_SAVED_YET) state.error = null;
      if (state.inFlight !== null) {
        state.lastSaved = state.inFlight;
        state.inFlight = null;
      }
      this.announceSaved(field, patch[field] as string);
    }
    return true;
  }

  /**
   * The typist lost the right to write between merging and saving (design call 11): their save isn't retried, under their
   * name or anyone else's. Each field goes back to the last save for everyone in the card, taking what was typed since
   * with it, so nothing partial remains, and everyone is told why. The session carries on.
   */
  private putBack(fields: TextField[], actor: Actor, name: string): void {
    const message = `Not saved: ${name} can no longer edit this board`;
    for (const field of fields) {
      const state = this.fields[field];
      state.inFlight = null;
      state.typists = new Map();
      state.error = null;
      applyTextChange(state.text, state.lastSaved, SERVER);
      this.broadcast(this.errorMessage(field, message));
    }
    if (this.lastTypist && actorKey(this.lastTypist.actor) === actorKey(actor)) this.lastTypist = null;
    this.failures = 0;
    this.notBefore = 0;
    this.unsavedSince = null;
    this.stopSaveTimer();
  }

  private saveFailed(fields: TextField[], e: unknown): void {
    this.failures++;
    if (this.failures === 1)
      console.error(`board "${this.boardId}", card "${this.cardId}": could not save shared text, retrying`, e);
    for (const field of fields) {
      if (this.fields[field].error === NOT_SAVED_YET) continue;
      this.fields[field].error = NOT_SAVED_YET;
      this.broadcast(this.errorMessage(field, NOT_SAVED_YET));
    }
    const delay = Math.min(RETRY_FIRST_MS * 2 ** (this.failures - 1), RETRY_MAX_MS);
    this.notBefore = this.now() + delay;
    this.unsavedSince ??= this.now();
    this.armSave(this.notBefore);
  }
}

/** Whether an update holds nothing the document lacks: no struct it doesn't have, no delete it hasn't made. */
function addsNothing(doc: Y.Doc, update: Uint8Array): boolean {
  const { store } = doc;
  const { structs, ds } = Y.decodeUpdate(update);
  for (const struct of structs) {
    if (struct.id.clock + struct.length > Y.getState(store, struct.id.client)) return false;
  }
  for (const [client, ranges] of ds.clients) {
    const known = Y.getState(store, client);
    for (const { clock, len } of ranges) {
      if (clock + len > known) return false;
      for (let at = clock; at < clock + len; ) {
        const item = Y.getItem(store, Y.createID(client, at));
        if (!item.deleted) return false;
        at = item.id.clock + item.length;
      }
    }
  }
  return true;
}

/** Whether Yjs set this update aside, waiting for something of the same client(s) the document doesn't have. */
function isHeldBack(doc: Y.Doc, update: Uint8Array): boolean {
  const pending = doc.store.pendingStructs;
  if (!pending) return false;
  const waiting = Y.parseUpdateMetaV2(pending.update).from;
  for (const client of Y.parseUpdateMeta(update).from.keys()) if (waiting.has(client)) return true;
  return false;
}

const TOO_LARGE = Symbol('too large');

interface Caret {
  client: number;
  clock: number;
  state: Record<string, unknown> | null;
}

/** The wire format of an awareness update, kept apart here because a client's states must be checked before they apply. */
function readCarets(payload: Uint8Array) {
  const decoder = decoding.createDecoder(payload);
  const carets: { client: number; clock: number; state: Record<string, unknown> | null | typeof TOO_LARGE }[] = [];
  for (let left = decoding.readVarUint(decoder); left > 0; left--) {
    const client = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const json = decoding.readVarString(decoder);
    if (Buffer.byteLength(json) > MAX_CARET_BYTES) {
      carets.push({ client, clock, state: TOO_LARGE });
      continue;
    }
    const state: unknown = JSON.parse(json);
    if (state !== null && !isRecord(state)) throw new Error('an awareness state must be an object');
    carets.push({ client, clock, state });
  }
  return carets;
}

function writeCarets(carets: Caret[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, carets.length);
  for (const { client, clock, state } of carets) {
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, clock);
    encoding.writeVarString(encoder, JSON.stringify(state));
  }
  return encoding.toUint8Array(encoder);
}

/** Runs what reads a client's bytes; whatever it throws means the bytes were bad. */
function readable<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    throw new BadFrameError(e instanceof Error ? e.message : 'unreadable frame');
  }
}
