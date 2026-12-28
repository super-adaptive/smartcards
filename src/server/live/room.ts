import {
  actorKey,
  MAX_OPEN_CARDS,
  MAX_POINTER_RATE,
  POINTER_INTERVAL_MS,
  type PointerAnchor,
  PRESENCE_INTERVAL_MS,
  type PresenceEntry,
  type ServerMessage,
} from '../../shared/live';
import type { Actor, Id } from '../../shared/types';

/** A peer whose pending pointer frames are skipped while this much is queued on its socket. */
const STALLED_BYTES = 1_048_576;
const RATE_WINDOW_MS = 1000;
const SKEW_WINDOW = 50; // a sender's messages its clock offset is learned from

export interface LivePeer {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
  /** Bytes queued on the socket and not yet sent. */
  buffered(): number;
}

export interface Who {
  actor: Actor;
  name: string;
}

interface Member {
  id: string;
  peer: LivePeer;
  who: Who;
  key: string;
  cardIds: Id[];
  /** The latest pointer, which later peers and recovering peers are sent in full. */
  anchor: PointerAnchor | null;
  /** When the sender read `anchor`, on this server's clock (its `ts` plus `skews`' least), or null when it gave none. */
  anchorAt: number | null;
  /** Receipt minus the sender's `ts`, of its last messages: the least is its clock's offset plus the fastest delivery. */
  skews: number[];
  windowStart: number;
  inWindow: number;
  /** Frames were skipped while this peer was stalled, so its next one carries every pointer. */
  missed: boolean;
}

/** Agents shown without a socket, per room: caller-chosen ids must not grow the room without bound. */
export const MAX_SOCKETLESS_AGENTS = 50;

export interface RoomOptions {
  /** The board this room is for; every message it sends names it. */
  boardId: Id;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  /** Called when the last agent expires from a room nobody is in, so its owner can drop it. */
  onIdle?: () => void;
}

/** An agent working on the board without a socket: each card it is on lapses on its own. */
interface AgentState {
  name: string;
  doing?: string;
  cards: Map<Id, number>; // card id -> when it lapses
}

/** One board's live state: who is here and where their pointers are. In memory only; nothing in it is board data. */
export class Room {
  private readonly members = new Map<string, Member>();
  private readonly moved = new Set<string>();
  private readonly gone = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceSentAt = Number.NEGATIVE_INFINITY;
  /** What the others were last told, so a trailing message is skipped when nothing differs. */
  private presenceSent = '';
  private readonly agents = new Map<string, AgentState>();
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryAt = Number.POSITIVE_INFINITY;
  private nextId = 1;
  private readonly now: () => number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private readonly onIdle?: () => void;
  readonly boardId: Id;

  constructor(opts: RoomOptions) {
    this.boardId = opts.boardId;
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? setTimeout;
    this.clearTimer = opts.clearTimer ?? clearTimeout;
    this.onIdle = opts.onIdle;
  }

  /** Agents are present without a connection, so a room with one is worth keeping for whoever joins next. */
  get hasAgents(): boolean {
    return this.agents.size > 0;
  }

  /** Who is here, people and agents. */
  entries(): PresenceEntry[] {
    return this.presence();
  }

  /**
   * Marks an agent on these cards until `ttlMs` from now. `replace` drops its other cards and its description first (an explicit
   * statement of where it is); otherwise they are added and the description is kept unless a new one is given. Renewing a card already shown sends nothing. False when the room already holds the most socketless agents.
   */
  markAgent(
    key: string,
    name: string,
    cardIds: Id[],
    ttlMs: number,
    opts: { replace?: boolean; doing?: string } = {},
  ): boolean {
    const until = this.now() + ttlMs;
    const known = this.agents.get(key);
    if (!known && this.agents.size >= MAX_SOCKETLESS_AGENTS) return false;
    const unchanged =
      known !== undefined &&
      !opts.replace &&
      known.name === name &&
      (opts.doing === undefined || opts.doing === known.doing) &&
      cardIds.every((id) => known.cards.has(id));
    if (unchanged) {
      for (const id of cardIds) known.cards.set(id, Math.max(known.cards.get(id) ?? 0, until));
      return true;
    }
    const before = this.presenceJson();
    const agent = known ?? { name, cards: new Map<Id, number>() };
    agent.name = name;
    if (opts.replace) {
      agent.cards.clear();
      agent.doing = undefined;
    }
    if (opts.doing !== undefined) agent.doing = opts.doing;
    for (const id of cardIds) agent.cards.set(id, Math.max(agent.cards.get(id) ?? 0, until));
    this.agents.set(key, agent);
    this.armExpiry(until);
    if (this.presenceJson() !== before) this.broadcastPresence();
    return true;
  }

  clearAgent(key: string): void {
    if (!this.agents.has(key)) return;
    const before = this.presenceJson();
    this.agents.delete(key);
    if (this.agents.size === 0) this.stopExpiry();
    if (this.presenceJson() !== before) this.broadcastPresence();
    this.checkIdle();
  }

  private armExpiry(at: number): void {
    if (this.expiryTimer && this.expiryAt <= at) return;
    if (this.expiryTimer) this.clearTimer(this.expiryTimer);
    this.expiryAt = at;
    this.expiryTimer = this.setTimer(
      () => {
        this.expiryTimer = null;
        this.expiryAt = Number.POSITIVE_INFINITY;
        this.expire();
      },
      Math.max(0, at - this.now()),
    );
  }

  private expire(): void {
    const before = this.presenceJson();
    const now = this.now();
    let next = Number.POSITIVE_INFINITY;
    for (const [key, agent] of this.agents) {
      for (const [id, until] of agent.cards) {
        if (until <= now) agent.cards.delete(id);
        else next = Math.min(next, until);
      }
      if (agent.cards.size === 0) this.agents.delete(key);
    }
    if (next < Number.POSITIVE_INFINITY) this.armExpiry(next);
    if (this.presenceJson() !== before) this.broadcastPresence();
    this.checkIdle();
  }

  private stopExpiry(): void {
    if (this.expiryTimer) this.clearTimer(this.expiryTimer);
    this.expiryTimer = null;
    this.expiryAt = Number.POSITIVE_INFINITY;
  }

  private checkIdle(): void {
    if (this.members.size === 0 && this.agents.size === 0) this.onIdle?.();
  }

  get size(): number {
    return this.members.size;
  }

  /** Adds the peer, sends it a welcome and returns its connection id. Others hear of it only when this actor is new. */
  join(peer: LivePeer, who: Who): string {
    const id = `c${this.nextId++}-${crypto.randomUUID().slice(0, 8)}`;
    const key = actorKey(who.actor);
    const before = this.presenceJson();
    this.members.set(id, {
      id,
      peer,
      who,
      key,
      cardIds: [],
      anchor: null,
      anchorAt: null,
      skews: [],
      windowStart: 0,
      inWindow: 0,
      missed: true, // its first pointer frame shows everyone already here
    });
    send(peer, { t: 'welcome', b: this.boardId, connectionId: id, presence: this.presence() });
    if (this.presenceJson() !== before) this.broadcastPresence(id);
    if (this.hasAnchors()) this.schedule();
    return id;
  }

  leave(connectionId: string): void {
    const member = this.members.get(connectionId);
    if (!member) return;
    const before = this.presenceJson();
    this.members.delete(connectionId);
    this.moved.delete(connectionId);
    this.gone.add(connectionId);
    this.schedule();
    if (this.presenceJson() !== before) this.broadcastPresence();
    if (this.members.size === 0) {
      this.stop();
      this.stopPresence();
    }
  }

  /** `ts` is the sender's clock when it read `a`: kept as server time, so a late message keeps its moment. */
  pointer(connectionId: string, a: PointerAnchor, ts?: number): void {
    const member = this.members.get(connectionId);
    if (!member) return;
    const now = this.now();
    if (now - member.windowStart >= RATE_WINDOW_MS) {
      member.windowStart = now;
      member.inWindow = 0;
    }
    if (++member.inWindow > MAX_POINTER_RATE) return;
    member.anchor = a;
    if (ts === undefined) {
      member.anchorAt = null;
    } else {
      member.skews.push(now - ts);
      if (member.skews.length > SKEW_WINDOW) member.skews.shift();
      member.anchorAt = ts + Math.min(...member.skews);
    }
    this.moved.add(connectionId);
    this.gone.delete(connectionId);
    this.schedule();
  }

  pointerGone(connectionId: string): void {
    const member = this.members.get(connectionId);
    if (!member?.anchor) return;
    member.anchor = null;
    this.moved.delete(connectionId);
    this.gone.add(connectionId);
    this.schedule();
  }

  /** The cards this connection has open. Presence shows the union across an actor's connections. */
  setCards(connectionId: string, cardIds: Id[]): void {
    const member = this.members.get(connectionId);
    if (!member) return;
    const before = this.presenceJson();
    member.cardIds = [...new Set(cardIds)];
    if (this.presenceJson() !== before) this.broadcastPresence();
  }

  openCard(connectionId: string, cardId: Id): void {
    const member = this.members.get(connectionId);
    if (!member || member.cardIds.includes(cardId) || member.cardIds.length >= MAX_OPEN_CARDS) return;
    this.setCards(connectionId, [...member.cardIds, cardId]);
  }

  closeCard(connectionId: string, cardId: Id): void {
    const member = this.members.get(connectionId);
    if (!member?.cardIds.includes(cardId)) return;
    this.setCards(
      connectionId,
      member.cardIds.filter((id) => id !== cardId),
    );
  }

  openCards(connectionId: string): Id[] {
    return [...(this.members.get(connectionId)?.cardIds ?? [])];
  }

  /** Ends every connection, for a server that is stopping. */
  close(): void {
    this.stop();
    this.stopPresence();
    this.stopExpiry();
    this.agents.clear();
    for (const member of [...this.members.values()]) member.peer.close(1001, 'server stopping');
    this.members.clear();
  }

  private presence(): PresenceEntry[] {
    const byKey = new Map<string, PresenceEntry>();
    for (const m of this.members.values()) {
      const entry = byKey.get(m.key);
      if (entry) {
        for (const id of m.cardIds) if (!entry.cardIds.includes(id)) entry.cardIds.push(id);
      } else {
        const kind = m.who.actor.kind;
        byKey.set(m.key, { key: m.key, name: m.who.name, kind, cardIds: [...m.cardIds] });
      }
    }
    for (const [key, agent] of this.agents) {
      const entry = byKey.get(key);
      const ids = [...agent.cards.keys()];
      if (entry) {
        for (const id of ids) if (!entry.cardIds.includes(id)) entry.cardIds.push(id);
        if (agent.doing) entry.doing = agent.doing;
      } else {
        byKey.set(key, {
          key,
          name: agent.name,
          kind: 'agent',
          cardIds: ids,
          ...(agent.doing && { doing: agent.doing }),
        });
      }
    }
    return [...byKey.values()];
  }

  private presenceJson(): string {
    // Sorted, so a different join order of the same people is not a change.
    const entries = this.presence().map((p) => [p.key, p.name, p.kind, p.doing ?? '', [...p.cardIds].sort()]);
    return JSON.stringify(entries.sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  }

  /** At most one message per PRESENCE_INTERVAL_MS: the first change after a quiet period goes at once, the rest wait. */
  private broadcastPresence(except?: string): void {
    if (this.presenceTimer) return; // the trailing message will carry this change too
    const wait = this.presenceSentAt + PRESENCE_INTERVAL_MS - this.now();
    if (wait > 0) {
      this.presenceTimer = this.setTimer(() => {
        this.presenceTimer = null;
        if (this.presenceJson() !== this.presenceSent) this.sendPresence();
      }, wait);
      return;
    }
    this.sendPresence(except);
  }

  private sendPresence(except?: string): void {
    this.presenceSentAt = this.now();
    this.presenceSent = this.presenceJson();
    const message: ServerMessage = { t: 'presence', b: this.boardId, presence: this.presence() };
    for (const m of this.members.values()) if (m.id !== except) send(m.peer, message);
  }

  private hasAnchors(): boolean {
    for (const m of this.members.values()) if (m.anchor) return true;
    return false;
  }

  private schedule(): void {
    if (this.timer || this.members.size === 0) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.flush();
    }, POINTER_INTERVAL_MS);
  }

  private stop(): void {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
  }

  private stopPresence(): void {
    if (this.presenceTimer) this.clearTimer(this.presenceTimer);
    this.presenceTimer = null;
  }

  /** One frame per peer: every pointer that moved since the last tick (all of them for a peer that missed frames). */
  private flush(): void {
    const at = this.now();
    const gone = [...this.gone];
    const movedIds = [...this.moved];
    this.gone.clear();
    this.moved.clear();
    const entry = (m: Member) =>
      m.anchor && {
        id: m.id,
        key: m.key,
        name: m.who.name,
        a: m.anchor,
        ...(m.anchorAt !== null && { at: m.anchorAt }),
      };
    for (const peer of this.members.values()) {
      if (peer.peer.buffered() > STALLED_BYTES) {
        peer.missed = true;
        continue;
      }
      const ids = peer.missed ? [...this.members.keys()] : movedIds;
      peer.missed = false;
      const moved = ids.flatMap((id) => {
        const m = id === peer.id ? undefined : this.members.get(id);
        const e = m && entry(m);
        return e ? [e] : [];
      });
      const mine = gone.filter((id) => id !== peer.id);
      if (moved.length === 0 && mine.length === 0) continue;
      send(peer.peer, { t: 'pointers', b: this.boardId, at, moved, gone: mine });
    }
  }
}

function send(peer: LivePeer, message: ServerMessage): void {
  try {
    peer.send(JSON.stringify(message));
  } catch (e) {
    console.error('could not send to a live peer', e);
  }
}
