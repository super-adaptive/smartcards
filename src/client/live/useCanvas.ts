import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BRAINSTORM_TYPE } from '../../shared/brainstorm';
import { applyCanvasCommand, type CanvasChangeEntry, type CanvasCommand, type CanvasDoc } from '../../shared/canvas';
import { noNewId } from '../../shared/ids';
import { sameValue } from '../../shared/json';
import { actorKey, type ServerMessage } from '../../shared/live';
import type { Actor, Id } from '../../shared/types';
import {
  ApiError,
  fetchBoard,
  fetchCanvas,
  fetchCanvasBoards,
  fetchChanges,
  fetchMe,
  type SendOptions,
  sendCanvasCommand,
} from '../api';
import { BoardFeed, LOST } from './boardFeed';
import { LiveConnection, liveUrl } from './connection';
import { SubscriptionTracker } from './subscriptions';
import { boardLive, type LiveHandle } from './useLive';

/** A dropped socket doesn't say why; at most this often, /api/me tells whether the session is gone. */
const SESSION_CHECK_MS = 5000;

export interface CanvasLive {
  connection: LiveConnection;
  /** The live side of one board: the same handle for as long as the socket lives. */
  board(boardId: Id): LiveHandle;
}

/** The board commands that change who may do what on the board. */
const ACCESS_COMMANDS: ReadonlySet<string> = new Set([
  'board.addAdmin',
  'board.removeAdmin',
  'board.addEditor',
  'board.removeEditor',
  'board.setEditing',
]);

/** A board of the canvas as its board list names it, held or not: what a roll-up knows of a board not loaded yet. */
export interface KnownBoard {
  id: Id;
  title: string;
  /** A brainstorm board: it adds no row to a roll-up, held or not (call 13). */
  brainstorm?: true;
}

export interface CanvasState {
  doc: CanvasDoc | null;
  /** Every board of the canvas, loaded over REST. A new map when a board is added. */
  boards: ReadonlyMap<Id, BoardFeed>;
  /** Bumped when any board or the doc changes (for rendering). */
  version: number;
  /** About the canvas or the socket; a board's own failure is in `boardErrors`. */
  error: string | null;
  /** The server answered 404 for the canvas itself: it never existed or is deleted. */
  missing: boolean;
  /** Each board's own trouble (failed to load, or its catch-up failed), so it never replaces another board's view. */
  boardErrors: ReadonlyMap<Id, string>;
  /** The list of the canvas's boards has arrived (each board may still be loading). */
  listed: boolean;
  /** The canvas's board list (id, title, owner), the same array while it is the same by value. */
  known: readonly KnownBoard[];
  /**
   * The boards live now: the subscription tracker's set (boards waiting out their linger included) without the boards
   * the server refused. A new set only when its members change.
   */
  subscribed: ReadonlySet<Id>;
  /**
   * Whether something reads `subscribed` now (a roll-up level shown or fading). Only then does a change of the set
   * render the canvas again; otherwise the set is picked up by the next render that happens anyway (final review I2).
   */
  watchSubscribed(on: boolean): void;
  /**
   * Moves whenever a role may have changed: a canvas change (membership, access), an owner change of a board, the
   * socket's `access` message, a reconnect. `useRoles` reads the roles again on each.
   */
  accessVersion: number;
  /** Why the server closed the socket for good (4403: no access to the canvas any more; 1008); null while it hasn't. */
  canvasLost: string | null;
  /** Loads the doc and the board list again, and every board whose load failed. */
  retry(): void;
  /** Null until the socket exists; the boards work over REST without it. */
  live: CanvasLive | null;
  /** The boards in or near the view: they are subscribed, and unsubscribed a while after they leave it. */
  setInView(ids: Id[]): void;
  sendCanvas(command: CanvasCommand, actor: Actor, opts?: SendOptions): Promise<CanvasChangeEntry>;
}

const placedBoard = (command: CanvasCommand): Id | null =>
  command.type === 'canvas.placeBoard' || command.type === 'canvas.unplaceBoard' ? command.boardId : null;

/** A canvas's doc, boards and socket, outside React: the hook renders it again on every `onUpdate`. */
class CanvasClient {
  doc: CanvasDoc | null = null;
  feeds: ReadonlyMap<Id, BoardFeed> = new Map();
  listed = false;
  known: readonly KnownBoard[] = NO_KNOWN;
  live: CanvasLive | null = null;
  accessVersion = 0;
  canvasLost: string | null = null;
  private docError: string | null = null;
  /** The canvas read answered 404 (missing or deleted). */
  docMissing = false;
  private listError: string | null = null;
  /** Replaced, never mutated, so a render can tell it changed. */
  private feedErrors: ReadonlyMap<Id, string> = new Map();
  /** Boards the server refused to subscribe (`denied`), kept apart so a feed's load or catch-up never clears them. */
  private notLive: ReadonlyMap<Id, string> = new Map();
  private shownErrors: {
    feed: ReadonlyMap<Id, string>;
    notLive: ReadonlyMap<Id, string>;
    all: ReadonlyMap<Id, string>;
  } | null = null;
  private tracked: ReadonlySet<Id> = NO_IDS;
  /** Something reads `subscribed()`: a tracker change renders again only then. */
  private watching = false;
  private shownSubscribed: {
    tracked: ReadonlySet<Id>;
    notLive: ReadonlyMap<Id, string>;
    set: ReadonlySet<Id>;
  } | null = null;
  private lost = false;
  private connection: LiveConnection | null = null;
  private lives = new Map<Id, ReturnType<typeof boardLive>>();
  /** Owners being caught up after a `clone.noted`: the newest seq asked for, so one more run covers what came meanwhile. */
  private catchingUp = new Map<Id, number>();
  private readonly tracker: SubscriptionTracker;
  private disposed = false;

  constructor(
    private readonly canvasId: Id,
    private readonly onUpdate: () => void,
  ) {
    this.tracker = new SubscriptionTracker({
      onChange: (current) => {
        this.tracked = current;
        if (this.watching) this.onUpdate();
      },
      subscribe: (ids) => this.connection?.subscribe(ids),
      unsubscribe: (ids) => {
        this.connection?.unsubscribe(ids);
        for (const id of ids) this.lives.get(id)?.reset();
        // Out of view, a refused board is no longer expected to be live; coming back, it is asked for again.
        this.setNotLive(ids, null);
      },
    });
  }

  /** Loads the doc and every board of the canvas; again, for what failed. */
  start(): void {
    void this.refreshDoc();
    void this.refreshBoards();
  }

  error(): string | null {
    if (this.docError) return this.docError;
    if (this.listError) return this.listError;
    if (this.lost) return LOST;
    return null;
  }

  /** The feeds' own errors, and `Not live: <reason>` for a board the server refused; the same map until one changes. */
  boardErrors(): ReadonlyMap<Id, string> {
    if (this.notLive.size === 0) return this.feedErrors;
    const shown = this.shownErrors;
    if (shown && shown.feed === this.feedErrors && shown.notLive === this.notLive) return shown.all;
    const all = new Map(this.notLive);
    for (const [id, message] of this.feedErrors) all.set(id, message);
    this.shownErrors = { feed: this.feedErrors, notLive: this.notLive, all };
    return all;
  }

  /** Subscribed and not refused; the same set until a member changes. */
  subscribed(): ReadonlySet<Id> {
    const was = this.shownSubscribed;
    if (was && was.tracked === this.tracked && was.notLive === this.notLive) return was.set;
    const set = new Set([...this.tracked].filter((id) => !this.notLive.has(id)));
    const kept = was && set.size === was.set.size && [...set].every((id) => was.set.has(id)) ? was.set : set;
    this.shownSubscribed = { tracked: this.tracked, notLive: this.notLive, set: kept };
    return kept;
  }

  setInView(ids: Id[]): void {
    this.tracker.setRegion(ids);
  }

  /** Turned on, one render picks up what changed while nobody read the set. */
  watchSubscribed(on: boolean): void {
    if (on === this.watching) return;
    this.watching = on;
    if (on && !this.disposed) this.onUpdate();
  }

  /**
   * Opens the canvas socket. The server knows who it is from the session; `me` only tells my own messages from
   * others'.
   */
  connect(me: Actor): () => void {
    const connection = new LiveConnection({ url: liveUrl(this.canvasId) });
    const ownKey = actorKey(me);
    const lives = new Map<Id, ReturnType<typeof boardLive>>();
    const liveOf = (boardId: Id) => {
      let live = lives.get(boardId);
      if (!live) {
        live = boardLive(connection, boardId, ownKey);
        lives.set(boardId, live);
      }
      return live;
    };
    this.connection = connection;
    this.lives = lives;
    connection.subscribe(this.tracker.subscribed());
    let opened = false;
    let checkedAt = 0;
    const offMessage = connection.on('message', (m) => this.receive(m, liveOf));
    const offState = connection.on('state', (s) => {
      if (s === 'open') {
        // A socket that had been open came back: what changed on the canvas meanwhile came with no message.
        if (opened) {
          this.accessVersion++;
          void this.refreshDoc();
          void this.refreshBoards();
        }
        opened = true;
        this.lost = false;
      } else {
        for (const live of lives.values()) live.reset();
        if (opened) this.lost = true;
        if (Date.now() - checkedAt >= SESSION_CHECK_MS) {
          checkedAt = Date.now();
          fetchMe().catch(() => {}); // a 401 sends the browser to sign in; anything else is the connection, which retries
        }
      }
      this.onUpdate();
    });
    const offRefused = connection.on('refused', ({ reason }) => {
      this.canvasLost = reason || 'access removed';
      this.onUpdate();
    });
    this.live = { connection, board: (boardId) => liveOf(boardId).handle };
    this.onUpdate();
    return () => {
      offMessage();
      offState();
      offRefused();
      connection.close();
      if (this.connection === connection) {
        this.connection = null;
        this.live = null;
        this.lost = false;
        this.lives = new Map();
      }
      if (!this.disposed) this.onUpdate();
    };
  }

  async sendCanvas(command: CanvasCommand, actor: Actor, opts?: SendOptions): Promise<CanvasChangeEntry> {
    const { doc, change } = await sendCanvasCommand(this.canvasId, command, actor, opts);
    // The socket's echo of this change is deduped by seq.
    if (!this.disposed && (!this.doc || doc.version > this.doc.version)) this.doc = doc;
    this.accessVersion++;
    this.addIfUnknown(placedBoard(change.command));
    if (!this.disposed) this.onUpdate();
    return change;
  }

  dispose(): void {
    this.disposed = true;
    this.tracker.dispose();
    for (const feed of this.feeds.values()) feed.dispose();
  }

  private receive(m: ServerMessage, liveOf: (boardId: Id) => ReturnType<typeof boardLive>): void {
    switch (m.t) {
      case 'change':
        // An access change the feed applies (or finds in a refetch) bumps `accessVersion` through `onAccessChange`; one
        // for a board that hasn't loaded yet is counted here, since its first load doesn't.
        if (!this.feeds.get(m.b)?.board() && ACCESS_COMMANDS.has(m.change.command.type)) this.onRolesMayChange();
        this.feeds.get(m.b)?.receive(m.change, true, true);
        if (m.change.command.type === 'clone.noted') this.ownerChanged(m.change.command.owner);
        return;
      case 'access':
        // The organisation admin flag changed: every role on the canvas with it.
        this.accessVersion++;
        this.onUpdate();
        return;
      case 'welcome':
        this.setNotLive([m.b], null);
        liveOf(m.b).receive(m);
        // Subscribed now: from here on its changes come over the socket, so catching up from its version misses none.
        void this.feeds.get(m.b)?.catchUp();
        return;
      case 'presence':
      case 'pointers':
        liveOf(m.b).receive(m);
        return;
      case 'canvas.change':
        this.onCanvasChange(m.change);
        return;
      case 'denied':
        // Not subscribed on the server: forgotten here too, or it would wait for a welcome that never comes.
        this.connection?.forget(m.b);
        this.setNotLive([m.b], `Not live: ${m.reason}`);
        return;
    }
  }

  /**
   * A host says its clone's owner changed at `owner.seq`. If the owner's feed has not applied that yet (its socket entry
   * is missing: out of the subscription cap, or still to come), it is caught up from its applied version. That is
   * `version()`, never the shown board, which lags it by a frame (F6). One catch-up per owner runs at a time; a newer seq
   * noted meanwhile makes it run once more afterwards.
   */
  private ownerChanged(owner: { boardId: Id; seq: number }): void {
    const feed = this.feeds.get(owner.boardId);
    const applied = feed?.version();
    if (!feed || applied === null || applied === undefined || applied >= owner.seq) return;
    const running = this.catchingUp.has(owner.boardId);
    this.catchingUp.set(owner.boardId, Math.max(this.catchingUp.get(owner.boardId) ?? 0, owner.seq));
    if (!running) void this.catchUpOwner(owner.boardId, feed);
  }

  private async catchUpOwner(boardId: Id, feed: BoardFeed): Promise<void> {
    try {
      for (;;) {
        const before = feed.version();
        await feed.catchUp();
        const now = feed.version();
        const wanted = this.catchingUp.get(boardId) ?? 0;
        // Done when the feed has what was asked for, or a run brought nothing new (offline: the next note retries).
        if (this.disposed || now === null || now >= wanted || now === before) return;
      }
    } finally {
      this.catchingUp.delete(boardId);
    }
  }

  private onRolesMayChange(): void {
    if (this.disposed) return;
    this.accessVersion++;
    this.onUpdate();
  }

  private setNotLive(ids: Id[], message: string | null): void {
    const changed = ids.filter((id) => (this.notLive.get(id) ?? null) !== message);
    if (changed.length === 0) return;
    const next = new Map(this.notLive);
    for (const id of changed) {
      if (message === null) next.delete(id);
      else next.set(id, message);
    }
    this.notLive = next;
    this.onUpdate();
  }

  private onCanvasChange(change: CanvasChangeEntry): void {
    // Membership and access live in the doc: any change of it may change a role. A link step changes none (F29).
    if (!change.command.type.startsWith('link.')) this.accessVersion++;
    const doc = this.doc;
    if (doc && change.seq === doc.version + 1) {
      try {
        const ctx = {
          actor: change.actor,
          now: change.at,
          boardCount: 0,
          boards: [],
          lanesOf: () => null,
          replay: true,
          newId: noNewId,
        };
        this.doc = { ...applyCanvasCommand(doc, change.command, ctx).doc, version: change.seq };
      } catch {
        void this.refreshDoc();
      }
    } else if (doc && change.seq > doc.version) void this.refreshDoc();
    const placed = placedBoard(change.command);
    this.addIfUnknown(placed);
    // A board placed that the list doesn't name (a restored one, §9): the list is read again for its title and type.
    if (placed !== null && this.listed && !this.known.some((k) => k.id === placed)) void this.refreshBoards();
    this.onUpdate();
  }

  private async refreshDoc(): Promise<void> {
    try {
      const doc = await fetchCanvas(this.canvasId);
      if (this.disposed) return;
      if (!this.doc || doc.version > this.doc.version) this.doc = doc;
      this.docError = null;
      this.docMissing = false;
    } catch (e) {
      if (this.disposed) return;
      if (!this.doc) {
        this.docError = (e as Error).message;
        this.docMissing = e instanceof ApiError && e.status === 404;
      }
    }
    this.onUpdate();
  }

  private async refreshBoards(): Promise<void> {
    try {
      const summaries = await fetchCanvasBoards(this.canvasId);
      if (this.disposed) return;
      this.listError = null;
      this.listed = true;
      // Archived boards never reach the canvas: no feed, no placement, no subscription, no roll-up (§9).
      const live = summaries.filter((b) => !b.archived);
      const known = live.map(
        (b): KnownBoard => ({
          id: b.id,
          title: b.title,
          ...(b.type === BRAINSTORM_TYPE ? { brainstorm: true as const } : {}),
        }),
      );
      if (!sameValue(known, this.known)) this.known = known;
      for (const { id } of live) this.addIfUnknown(id);
      this.onUpdate();
    } catch (e) {
      if (this.disposed) return;
      if (!this.listed) this.listError = (e as Error).message;
      this.onUpdate();
    }
  }

  /**
   * A board this client doesn't hold yet (made or placed since it loaded): fetched, and added. One it holds whose first
   * load failed is loaded again.
   */
  private addIfUnknown(boardId: Id | null): void {
    if (boardId === null || this.disposed) return;
    const held = this.feeds.get(boardId);
    if (held) {
      if (!held.board() && this.feedErrors.has(boardId)) void held.load();
      return;
    }
    const feed = new BoardFeed(boardId, {
      fetchBoard,
      fetchChanges,
      onUpdate: () => {
        // Archived (§9) or deleted: the board leaves the canvas, for everyone who holds it, as the change arrives.
        if (feed.board()?.archived || feed.board()?.deleted) this.dropArchived(boardId);
        this.onUpdate();
      },
      onAccessChange: () => this.onRolesMayChange(),
      onError: (message) => {
        if ((this.feedErrors.get(boardId) ?? null) === message) return;
        const next = new Map(this.feedErrors);
        if (message === null) next.delete(boardId);
        else next.set(boardId, message);
        this.feedErrors = next;
        this.onUpdate();
      },
    });
    this.feeds = new Map(this.feeds).set(boardId, feed);
    void feed.load();
    this.onUpdate();
  }

  /** An archived board is not drawn (§9): its feed goes, and it leaves the board list; the tracker lets it go. */
  private dropArchived(boardId: Id): void {
    const feed = this.feeds.get(boardId);
    if (!feed) return;
    feed.dispose();
    const feeds = new Map(this.feeds);
    feeds.delete(boardId);
    this.feeds = feeds;
    if (this.known.some((k) => k.id === boardId)) this.known = this.known.filter((k) => k.id !== boardId);
  }
}

/**
 * A canvas: its doc and every one of its boards over REST, and one live socket that keeps the boards in view live.
 * `me` null opens no socket (the canvas is not ready yet).
 */
export function useCanvas(canvasId: Id, me: Actor | null): CanvasState {
  const [client, setClient] = useState<CanvasClient | null>(null);
  const [version, setVersion] = useState(0);
  // What is in view, kept here too: it can be set before the client exists, or across a new one.
  const inView = useRef<Id[]>([]);
  const watching = useRef(false);
  useEffect(() => {
    const made = new CanvasClient(canvasId, () => setVersion((v) => v + 1));
    made.setInView(inView.current);
    made.watchSubscribed(watching.current);
    made.start();
    setClient(made);
    return () => {
      made.dispose();
      setClient(null);
    };
  }, [canvasId]);

  const meKey = me ? actorKey(me) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `me` is read when the socket is made; the same key must not reconnect
  useEffect(() => {
    if (!client || !me) return;
    return client.connect(me);
  }, [client, meKey]);

  const setInView = useCallback(
    (ids: Id[]) => {
      inView.current = ids;
      client?.setInView(ids);
    },
    [client],
  );
  const watchSubscribed = useCallback(
    (on: boolean) => {
      watching.current = on;
      client?.watchSubscribed(on);
    },
    [client],
  );
  const retry = useCallback(() => client?.start(), [client]);
  const sendCanvas = useCallback(
    (command: CanvasCommand, actor: Actor, opts?: SendOptions) => {
      if (!client) return Promise.reject(new Error('the canvas is not loaded yet'));
      return client.sendCanvas(command, actor, opts);
    },
    [client],
  );

  // `version` is what says the client changed.
  return useMemo(
    () => ({
      doc: client?.doc ?? null,
      boards: client?.feeds ?? NO_BOARDS,
      version,
      error: client?.error() ?? null,
      missing: client?.docMissing ?? false,
      boardErrors: client?.boardErrors() ?? NO_ERRORS,
      listed: client?.listed ?? false,
      known: client?.known ?? NO_KNOWN,
      subscribed: client?.subscribed() ?? NO_IDS,
      accessVersion: client?.accessVersion ?? 0,
      canvasLost: client?.canvasLost ?? null,
      retry,
      live: client?.live ?? null,
      setInView,
      watchSubscribed,
      sendCanvas,
    }),
    [client, version, setInView, watchSubscribed, sendCanvas, retry],
  );
}
const NO_KNOWN: readonly KnownBoard[] = [];
const NO_IDS: ReadonlySet<Id> = new Set();
const NO_BOARDS: ReadonlyMap<Id, BoardFeed> = new Map();
const NO_ERRORS: ReadonlyMap<Id, string> = new Map();
