import {
  type ClientMessage,
  decodeTextFrame,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  type ServerMessage,
  type TextFrameData,
} from '../../shared/live';
import type { Id } from '../../shared/types';

export type LiveState = 'connecting' | 'open' | 'closed';

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
/** A connection has to stay up this long to count as a success, or a server accepting and closing would be hit each second. */
const STABLE_MS = 5000;
// 4401 (no session) and 1008 (a policy refusal: a revoked account, too many frames, a message the server can't take)
// are retried slowly; a revoked account's next upgrade is refused anyway. Only 4403 (no access to the canvas any more)
// is final: a new socket would be refused the same way.
const SLOW_CODES = new Set([4401, 1008]);
const FINAL_CODES = new Set([4403]);

/**
 * Board ids per `subscribe` or `unsubscribe` message: the server refuses JSON messages over 16 KB, and 16 ids of the
 * longest length stay well under it.
 */
export const SUBSCRIBE_CHUNK = 16;

interface Events {
  state: (s: LiveState) => void;
  /** Messages about a board come only while it is subscribed. */
  message: (m: ServerMessage) => void;
  frame: (f: TextFrameData) => void;
  /** The server closed the socket for good; the connection is closed and makes no new one. */
  refused: (r: { code: number; reason: string }) => void;
}

/** The canvas's live socket, on this page's host. */
export function liveUrl(canvasId: Id): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/api/canvases/${encodeURIComponent(canvasId)}/live`;
}

interface Options {
  url: string;
  WebSocketImpl?: typeof WebSocket;
  random?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

/**
 * The one live socket of a canvas. It keeps the set of boards subscribed and sends it again on every new socket;
 * what the server goes on sending about a board after it was unsubscribed is dropped here.
 */
export class LiveConnection {
  state: LiveState = 'connecting';
  private readonly boards = new Set<Id>();
  private socket: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private deadTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners: { [K in keyof Events]: Set<Events[K]> } = {
    state: new Set(),
    message: new Set(),
    frame: new Set(),
    refused: new Set(),
  };
  private readonly Impl: typeof WebSocket;
  private readonly random: () => number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;

  constructor(private readonly opts: Options) {
    this.Impl = opts.WebSocketImpl ?? WebSocket;
    this.random = opts.random ?? Math.random;
    // Called bare: a browser's own timers refuse to run with `this` set to something else.
    const { setTimer = setTimeout, clearTimer = clearTimeout } = opts;
    this.setTimer = ((fn: () => void, ms?: number) => setTimer(fn, ms)) as typeof setTimeout;
    this.clearTimer = ((t?: never) => clearTimer(t)) as typeof clearTimeout;
    this.connect();
  }

  on<K extends keyof Events>(event: K, fn: Events[K]): () => void {
    (this.listeners[event] as Set<Events[K]>).add(fn);
    return () => {
      (this.listeners[event] as Set<Events[K]>).delete(fn);
    };
  }

  send(m: ClientMessage): boolean {
    if (this.state !== 'open' || !this.socket) return false;
    this.socket.send(JSON.stringify(m));
    return true;
  }

  sendFrame(b: Uint8Array): boolean {
    if (this.state !== 'open' || !this.socket) return false;
    this.socket.send(b as Uint8Array<ArrayBuffer>);
    return true;
  }

  /** Subscribes to boards not subscribed yet; while closed they go out when the socket opens. */
  subscribe(ids: Id[]): void {
    const added = ids.filter((id) => !this.boards.has(id));
    for (const id of added) this.boards.add(id);
    if (this.state === 'open') this.sendBoards('subscribe', added);
  }

  unsubscribe(ids: Id[]): void {
    const removed = ids.filter((id) => this.boards.has(id));
    for (const id of removed) this.boards.delete(id);
    if (this.state === 'open') this.sendBoards('unsubscribe', removed);
  }

  /** A board the server refused: dropped from the set without a message, so no new socket asks for it again. */
  forget(id: Id): void {
    this.boards.delete(id);
  }

  subscribed(): Id[] {
    return [...this.boards];
  }

  private sendBoards(t: 'subscribe' | 'unsubscribe', ids: Id[], socket = this.socket): void {
    for (let i = 0; i < ids.length; i += SUBSCRIBE_CHUNK) {
      socket?.send(JSON.stringify({ t, boards: ids.slice(i, i + SUBSCRIBE_CHUNK) } satisfies ClientMessage));
    }
  }

  close(): void {
    this.stopped = true;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.stopTimers();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onclose = s.onmessage = s.onerror = null;
      s.close();
    }
    this.setState('closed');
  }

  private setState(s: LiveState): void {
    if (this.state === s) return;
    this.state = s;
    for (const fn of this.listeners.state) fn(s);
  }

  private connect(): void {
    if (this.stopped) return;
    this.setState('connecting');
    const socket = new this.Impl(this.opts.url);
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      this.stableTimer = this.setTimer(() => {
        this.stableTimer = null;
        this.attempt = 0;
      }, STABLE_MS);
      this.schedulePing();
      // A new socket is in no room: every board still subscribed goes out again.
      this.sendBoards('subscribe', [...this.boards], socket);
      this.setState('open');
    };
    socket.onmessage = (e) => {
      this.heardFromServer();
      this.receive(e.data);
    };
    socket.onerror = () => {}; // a close always follows
    socket.onclose = (e) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopTimers();
      if (FINAL_CODES.has(e.code)) {
        this.stopped = true;
        this.setState('closed');
        for (const fn of this.listeners.refused) fn({ code: e.code, reason: e.reason ?? '' });
        return;
      }
      this.schedule(SLOW_CODES.has(e.code));
    };
  }

  /**
   * A socket can look open with nothing getting through: a laptop waking on another network, a NAT that forgot it. Browser
   * code never sees a protocol ping, so this is one of ours. It is timed from each ping, not from the last message: a
   * hidden tab's timers run late, and a late timer mustn't take a pong that came on time for silence.
   */
  private schedulePing(): void {
    this.pingTimer = this.setTimer(() => {
      this.schedulePing();
      if (!this.send({ t: 'ping' }) || this.deadTimer !== null) return;
      this.deadTimer = this.setTimer(() => {
        this.deadTimer = null;
        this.giveUpOnSocket();
      }, HEARTBEAT_TIMEOUT_MS);
    }, HEARTBEAT_INTERVAL_MS);
  }

  private heardFromServer(): void {
    if (this.deadTimer !== null) this.clearTimer(this.deadTimer);
    this.deadTimer = null;
  }

  private giveUpOnSocket(): void {
    const s = this.socket;
    this.socket = null;
    this.stopTimers();
    if (s) {
      s.onopen = s.onclose = s.onmessage = s.onerror = null;
      s.close();
    }
    this.schedule(false);
  }

  private stopTimers(): void {
    for (const timer of [this.stableTimer, this.pingTimer, this.deadTimer]) if (timer !== null) this.clearTimer(timer);
    this.stableTimer = this.pingTimer = this.deadTimer = null;
  }

  private receive(data: unknown): void {
    if (typeof data === 'string') {
      let m: unknown;
      try {
        m = JSON.parse(data);
      } catch {
        return;
      }
      if (!m || typeof (m as { t?: unknown }).t !== 'string') return;
      // Until the server has run an unsubscribe, it goes on sending that board's messages.
      const b = (m as { b?: unknown }).b;
      if (typeof b === 'string' && !this.boards.has(b)) return;
      for (const fn of this.listeners.message) fn(m as ServerMessage);
    } else if (data instanceof ArrayBuffer) {
      const f = decodeTextFrame(new Uint8Array(data));
      if (!f || !this.boards.has(f.boardId)) return;
      for (const fn of this.listeners.frame) fn(f);
    }
  }

  private schedule(refused: boolean): void {
    this.setState('connecting');
    const base = refused ? MAX_DELAY_MS : Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** this.attempt);
    this.attempt++;
    const delay = base * (0.5 + 0.5 * this.random());
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }
}
