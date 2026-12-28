import type { CanvasChangeEntry } from './canvas';
import type { LaneTops } from './layout';
import type { Actor, ChangeEntry, Id } from './types';

// Timing and size limits shared by the live-collaboration server and client.
export const POINTER_INTERVAL_MS = 66;
export const MAX_POINTER_RATE = 30; // messages per second per connection
export const MAX_FRAME_BYTES = 1_048_576;
export const MAX_TITLE = 500;
export const MAX_DESCRIPTION = 100_000;
export const RENDER_DELAY_MS = 100;
export const POINTER_GAP_MS = 1000;
export const POINTER_IDLE_MS = 5000;
export const SAVE_PAUSE_MS = 2000;
export const SAVE_MAX_MS = 10_000;
export const SESSION_GRACE_MS = 60_000;
export const AGENT_WRITE_TTL_MS = 30_000;
export const AGENT_SET_TTL_MS = 60_000;
export const MAX_DOING = 80;
export const PRESENCE_INTERVAL_MS = 250; // presence is broadcast at most this often
export const MAX_OPEN_CARDS = 20; // cards one connection may have open
export const MAX_ID_LENGTH = 255;
export const MAX_NAME = 80;
export const HEARTBEAT_INTERVAL_MS = 25_000; // a client pings this often, however quiet the board
export const HEARTBEAT_TIMEOUT_MS = 20_000; // nothing back this long after a ping: the socket is dead, whatever it says
export const MAX_SUBSCRIBED_BOARDS = 64; // boards one canvas socket may be subscribed to at once

/** A pointer position relative to a lane, so viewers with different lanes folded still agree on what is under it. */
export interface PointerAnchor {
  laneId: Id;
  x: number;
  dy: number; // offset from the lane's top; may be outside the lane
}
export type TextField = 'title' | 'description';
export interface PresenceEntry {
  key: string; // actorKey(actor): one per person or agent, however many tabs
  name: string;
  kind: 'person' | 'agent';
  cardIds: Id[]; // cards open, or being worked on
  doing?: string; // agents only
}

/**
 * One socket per canvas. `hello` and `ping` are about the socket; every other message names its board in `b`, and is
 * ignored unless the socket is subscribed to that board.
 */
export type ClientMessage =
  | { t: 'hello'; actor: Actor; name: string } // login off only, once per socket; with login on it's ignored
  | { t: 'ping' }
  | { t: 'subscribe'; boards: Id[] }
  | { t: 'unsubscribe'; boards: Id[] }
  // `ts`: the sender's own clock (ms, any origin) when it read the position, so the pointer's path keeps its timing
  // however late the message travels (#43).
  | { t: 'pointer'; b: Id; a: PointerAnchor; ts?: number }
  | { t: 'pointerGone'; b: Id }
  | { t: 'text.join'; b: Id; cardId: Id }
  | { t: 'text.leave'; b: Id; cardId: Id }
  | { t: 'text.recover'; b: Id; cardId: Id; field: TextField; text: string };
export type ServerMessage =
  | { t: 'pong' }
  // The answer to subscribing to a board: this socket's connection id in that board's room.
  | { t: 'welcome'; b: Id; connectionId: string; presence: PresenceEntry[] }
  | { t: 'presence'; b: Id; presence: PresenceEntry[] }
  | {
      t: 'pointers';
      b: Id;
      at: number;
      // `at`: when the sender read the position, on the server's clock, for a sender that says (`ts`); else the frame's.
      moved: { id: string; key: string; name: string; a: PointerAnchor; at?: number }[];
      gone: string[];
    }
  | { t: 'text.joined'; b: Id; cardId: Id; epochs: Record<TextField, string>; saved: Record<TextField, string> }
  | { t: 'text.closed'; b: Id; cardId: Id; reason: 'deleted'; by: string }
  | { t: 'text.error'; b: Id; cardId: Id; field: TextField; message: string }
  // The answer to text.recover, to each who offers, after any change it made has gone out. `denied`: a viewer's.
  | { t: 'text.recovered'; b: Id; cardId: Id; field: TextField; restored: boolean; denied?: boolean }
  // A save of this session's committed, sent after every update that made this text: see TextDoc's `held`.
  | { t: 'text.saved'; b: Id; cardId: Id; field: TextField; text: string }
  // A committed change to a subscribed board, as its SSE stream would carry it.
  | { t: 'change'; b: Id; change: ChangeEntry }
  // A committed change to the canvas the socket is on.
  | { t: 'canvas.change'; change: CanvasChangeEntry }
  // A subscription refused: a board not on this canvas, one too many, or (login off) an agent acting for a stranger.
  | { t: 'denied'; b: Id; reason: string }
  // The user's organisation admin flag changed while the socket was open: the client reads `/api/me?canvas=` again.
  | { t: 'access'; orgAdmin: boolean };

export const accessMessage = (orgAdmin: boolean): Extract<ServerMessage, { t: 'access' }> => ({
  t: 'access',
  orgAdmin,
});

/** The access message, from a parsed server message; null when it is something else or malformed. */
export function parseAccessMessage(m: unknown): Extract<ServerMessage, { t: 'access' }> | null {
  if (typeof m !== 'object' || m === null) return null;
  const { t, orgAdmin } = m as Record<string, unknown>;
  return t === 'access' && typeof orgAdmin === 'boolean' ? accessMessage(orgAdmin) : null;
}

/** "person:<id>" or "agent:<id>": one key per person or agent, whatever the initiative. */
export function actorKey(actor: Actor): string {
  return actor.kind === 'person' ? `person:${actor.personId}` : `agent:${actor.agentId}`;
}

/** Anchor a flow-space point to the lane under it (nearest lane when above or below all). Null without lanes. */
export function toAnchor(p: { x: number; y: number }, tops: LaneTops): PointerAnchor | null {
  let nearest: [Id, { top: number; height: number }] | null = null;
  for (const entry of tops) {
    const { top, height } = entry[1];
    if (!nearest) nearest = entry;
    if (p.y >= top) nearest = entry; // the last lane starting at or above the point
    if (p.y < top + height) break;
  }
  if (!nearest) return null;
  return { laneId: nearest[0], x: p.x, dy: p.y - nearest[1].top };
}

/** Resolve an anchor in this viewer's layout. The offset is clamped into the lane only when the lane is folded. */
export function fromAnchor(a: PointerAnchor, tops: LaneTops, folded: ReadonlySet<Id>): { x: number; y: number } | null {
  const lane = tops.get(a.laneId);
  if (!lane) return null;
  const dy = folded.has(a.laneId) ? Math.min(Math.max(a.dy, 0), lane.height - 1) : a.dy;
  return { x: a.x, y: lane.top + dy };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;

function parseActor(v: unknown): Actor | null {
  if (!isRecord(v)) return null;
  if (v.kind === 'person' && isId(v.personId)) return { kind: 'person', personId: v.personId };
  if (v.kind === 'agent' && isId(v.agentId)) {
    if (v.initiative === 'self') return { kind: 'agent', agentId: v.agentId, initiative: 'self' };
    if (v.initiative === 'request' && isId(v.onBehalfOf)) {
      return { kind: 'agent', agentId: v.agentId, initiative: 'request', onBehalfOf: v.onBehalfOf };
    }
  }
  return null;
}

function parseAnchor(v: unknown): PointerAnchor | null {
  if (!isRecord(v) || !isId(v.laneId)) return null;
  if (typeof v.x !== 'number' || typeof v.dy !== 'number') return null;
  if (!Number.isFinite(v.x) || !Number.isFinite(v.dy)) return null;
  return { laneId: v.laneId, x: v.x, dy: v.dy };
}

/** Parse one text message from a client; null when malformed. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(m)) return null;
  switch (m.t) {
    case 'hello': {
      const actor = parseActor(m.actor);
      const name = typeof m.name === 'string' ? m.name.trim() : '';
      return actor && name !== '' && Array.from(name).length <= MAX_NAME ? { t: 'hello', actor, name } : null;
    }
    case 'ping':
      return { t: 'ping' };
    case 'subscribe':
    case 'unsubscribe': {
      const { boards } = m;
      if (!Array.isArray(boards) || boards.length > MAX_SUBSCRIBED_BOARDS || !boards.every(isId)) return null;
      return { t: m.t, boards: [...boards] };
    }
  }
  // Everything else is about one board.
  const b = m.b;
  if (!isId(b)) return null;
  switch (m.t) {
    case 'pointer': {
      const a = parseAnchor(m.a);
      if (!a) return null;
      return typeof m.ts === 'number' && Number.isFinite(m.ts)
        ? { t: 'pointer', b, a, ts: m.ts }
        : { t: 'pointer', b, a };
    }
    case 'pointerGone':
      return { t: 'pointerGone', b };
    case 'text.join':
    case 'text.leave':
      return isId(m.cardId) ? { t: m.t, b, cardId: m.cardId } : null;
    case 'text.recover':
      if (!isId(m.cardId) || !FIELDS.includes(m.field as TextField)) return null;
      if (typeof m.text !== 'string') return null;
      return { t: m.t, b, cardId: m.cardId, field: m.field as TextField, text: m.text };
    default:
      return null;
  }
}

// Binary frames: [kind][field][boardId length][boardId utf-8][cardId length][cardId utf-8][payload]
export const TextFrame = { SyncVector: 0, SyncUpdate: 1, Update: 2, Ack: 3, Awareness: 4 } as const;
export type TextFrameKind = (typeof TextFrame)[keyof typeof TextFrame];
export interface TextFrameData {
  kind: TextFrameKind;
  field: TextField;
  boardId: Id;
  cardId: Id;
  payload: Uint8Array;
}

const FIELDS: TextField[] = ['title', 'description'];
const KINDS = new Set<number>(Object.values(TextFrame));
const utf8 = new TextEncoder();

export function encodeTextFrame(f: TextFrameData): Uint8Array<ArrayBuffer> {
  const board = utf8.encode(f.boardId);
  const card = utf8.encode(f.cardId);
  if (board.length > 255) throw new RangeError('board id longer than 255 bytes');
  if (card.length > 255) throw new RangeError('card id longer than 255 bytes');
  const head = 4 + board.length + card.length;
  const out = new Uint8Array(head + f.payload.length);
  out[0] = f.kind;
  out[1] = FIELDS.indexOf(f.field);
  out[2] = board.length;
  out.set(board, 3);
  out[3 + board.length] = card.length;
  out.set(card, 4 + board.length);
  out.set(f.payload, head);
  return out;
}

/** Whether these ids fit a binary frame: `MAX_ID_LENGTH` counts UTF-16 units, the frame's length bytes count bytes. */
export const fitsTextFrame = (boardId: Id, cardId: Id): boolean =>
  utf8.encode(boardId).length <= 255 && utf8.encode(cardId).length <= 255;

/**
 * An Ack's payload: how many Update and SyncUpdate frames this connection has sent for the field since it joined, as a
 * big-endian 32-bit number. Refused frames count, so numbers can skip. It means the frame with that number has merged,
 * and so has everything of this client's before it.
 *
 * After a refused frame, or one Yjs can't merge yet, the document may hold what the server doesn't. The server then sends
 * a SyncVector at the next accepted frame, and acknowledges nothing for the field, not even a frame that merged, until a
 * SyncUpdate answers that vector and everything has merged. Clients must answer a SyncVector at any time. A frame held
 * like this when its connection leaves stays unmerged and unacknowledged: to the client it is unconfirmed.
 */
export function encodeAck(count: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, count);
  return out;
}

export function decodeAck(payload: Uint8Array): number {
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0);
}

/** Decode a binary frame; null when truncated, carrying an unknown kind or field, or an empty or invalid id. */
export function decodeTextFrame(b: Uint8Array): TextFrameData | null {
  if (b.length < 4) return null;
  const kind = b[0] ?? -1;
  const field = FIELDS[b[1] ?? -1];
  if (!KINDS.has(kind) || !field) return null;
  const boardLen = b[2] ?? 0;
  const cardAt = 3 + boardLen;
  if (boardLen === 0 || b.length < cardAt + 1) return null;
  const cardLen = b[cardAt] ?? 0;
  const payloadAt = cardAt + 1 + cardLen;
  if (cardLen === 0 || b.length < payloadAt) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let boardId: string;
  let cardId: string;
  try {
    boardId = decoder.decode(b.subarray(3, cardAt));
    cardId = decoder.decode(b.subarray(cardAt + 1, payloadAt));
  } catch {
    return null;
  }
  return { kind: kind as TextFrameKind, field, boardId, cardId, payload: b.slice(payloadAt) };
}
