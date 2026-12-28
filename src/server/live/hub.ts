import { accountKindOf, isOrgAdmin, type User } from '../../shared/accounts';
import { stepTypes } from '../../shared/boardTypes/registry';
import { themeLocked } from '../../shared/brainstorm';
import { type CanvasChangeEntry, type CanvasDoc, canvasOf } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import {
  AGENT_SET_TTL_MS,
  AGENT_WRITE_TTL_MS,
  accessMessage,
  actorKey,
  type ClientMessage,
  decodeTextFrame,
  fitsTextFrame,
  MAX_DOING,
  MAX_FRAME_BYTES,
  MAX_ID_LENGTH,
  MAX_NAME,
  MAX_POINTER_RATE,
  MAX_SUBSCRIBED_BOARDS,
  type PresenceEntry,
  parseClientMessage,
  type ServerMessage,
  type TextField,
} from '../../shared/live';
import type { Actor, Board, Id } from '../../shared/types';
import { type Authorize, RoleDenied } from '../auth/authorize';
import { type Auth, mustChangePassword, type Principal } from '../auth/oidc';
import { mayWriteCard } from '../auth/ownSticky';
import { checkAgentPresence, ensureOnRoster, loginWrite } from '../auth/roster';
import type { Guards } from '../guards';
import type { OrgState } from '../org';
import type { ApplyOptions, BoardStore } from '../store';
import { type LivePeer, Room, type RoomOptions, type Who } from './room';
import { BadFrameError, type SaveFn, TextSession } from './textSession';

type AgentActor = Extract<Actor, { kind: 'agent' }>;

const LIVE_PATH = /^\/api\/canvases\/([^/]+)\/live$/;
/** The board commands that change who may do what on a board. */
const BOARD_ACCESS_COMMANDS: ReadonlySet<string> = new Set([
  'board.addAdmin',
  'board.removeAdmin',
  'board.addEditor',
  'board.removeEditor',
  'board.setEditing',
]);
const MAX_JSON_BYTES = 16 * 1024;
/** How the client's `JSON.stringify` starts one. */
const RECOVER_PREFIX = '{"t":"text.recover",';
const RECHECK_MS = 60_000;
const CHECK_TIMEOUT_MS = 10_000;
const MAX_FAILED_ROUNDS = 3;
const GUEST = 'Guest';
const TEXT_FIELDS: TextField[] = ['title', 'description'];
const MAX_QUEUED_FRAMES = 1000;
const MAX_BINARY_BYTES_PER_MINUTE = 20 * 1024 * 1024;
const RATE_WINDOW_MS = 60_000;
const POINTER_WINDOW_MS = 1000;

/** One board this socket is subscribed to: its connection in the board's room, and its feed of the board's changes. */
export interface BoardSubscription {
  connectionId: string;
  off: () => void;
}

export interface LiveSocketData {
  canvasId: Id;
  /** The boards subscribed to, at most MAX_SUBSCRIBED_BOARDS. A new socket has none. */
  boards: Map<Id, BoardSubscription>;
  /** The session that opened this socket decides who it is; set by the upgrade before the socket opens. */
  principal?: Principal;
  /**
   * The user as last read: on the upgrade, then again on each recheck and `connections.refresh`. Their role is worked
   * out from it and the canvas doc whenever either changes; text updates read the user afresh.
   */
  user?: User;
  ws?: Bun.ServerWebSocket<LiveSocketData>;
  /** Access was taken away before the socket finished opening: how it closes once it does. */
  ending?: { code: number; reason: string };
  untrack?: () => void;
  /** The upgrade request's credentials, checked again while the socket is open. */
  cookie?: string;
  /** Consecutive rechecks that errored or timed out. */
  failedChecks?: number;
  /** Who this socket is: the session's user, set when it opens. A hello can't change it. */
  who?: Who;
  /** Stops forwarding the canvas's changes. */
  offCanvas?: () => void;
  /** Pointer messages taken in the current second, across all boards: the client sends one board's at a time. */
  pointers?: number;
  pointerWindowStart?: number;
  /** Its text work, one frame at a time: checking the role of each update waits on storage, and order must hold. */
  queue?: Promise<void>;
  queued?: number;
  /** Binary bytes taken in the current minute. */
  binaryBytes?: number;
  binaryWindowStart?: number;
  /** A frame failed: the socket is closing and the rest of its frames are dropped. */
  failed?: boolean;
  /** The text sessions this connection joined, as `sessionKey(boardId, cardId)`. */
  textCards?: Set<string>;
}

/** What `upgrade` returns once Bun has taken the connection: the caller must return nothing, not fall through to the app. */
export const UPGRADED = Symbol('upgraded');

const fail = (message: string, status: number) => Response.json({ ok: false, error: message }, { status });

/**
 * The WebSocket endpoint, one socket per canvas: refuses what it must at the upgrade, then joins the room of each board
 * the socket subscribes to, relaying pointers, presence and shared text per board, and forwards board and canvas changes.
 */
export class LiveHub {
  private readonly rooms = new Map<Id, Room>();
  /** Open sockets, checked again on one shared timer that runs only while there are some. */
  private readonly signedIn = new Set<Bun.ServerWebSocket<LiveSocketData>>();
  private recheck: ReturnType<typeof setInterval> | null = null;
  private rechecking = false;
  /** Text sessions by board and card. They outlive a room: a session stays through its grace period with nobody in. */
  private readonly sessions = new Map<string, TextSession>();
  /** Text work under way on any connection, which a clean shutdown waits for. */
  private readonly working = new Set<Promise<void>>();
  private closing = false;
  private readonly unsubscribeWrites: () => void;
  private readonly unsubscribeText: () => void;
  private readonly unsubscribeAccess: () => void;
  private readonly unsubscribeOrg: (() => void) | undefined;
  private readonly authorize: Authorize;

  constructor(
    private readonly store: BoardStore,
    private readonly opts: {
      auth: Auth;
      guards: Guards;
      /** The server's one guard, shared with REST and MCP. */
      authorize: Authorize;
      /** Pushes `access` to a user's sockets when their override starts or ends. */
      org?: OrgState;
      recheckMs?: number;
      checkTimeoutMs?: number;
      /** Clock and timers for the rooms (tests). */
      room?: Omit<RoomOptions, 'onIdle' | 'boardId'>;
    },
  ) {
    this.authorize = opts.authorize;
    // Roles read the override on every request, so only the client needs telling: it reads `/api/me` again.
    this.unsubscribeOrg = opts.org?.onChange(({ userId }) => this.pushAccess(userId));
    // An agent that writes shows on the cards it touched, whoever's room is open.
    this.unsubscribeWrites = store.subscribeAll((boardId, { board, change }) => {
      const { actor } = change;
      if (actor.kind !== 'agent' || change.cardIds.length === 0 || actor.agentId.length > MAX_ID_LENGTH) return;
      // A room already full of agents just doesn't show this one.
      this.room(boardId).markAgent(actorKey(actor), agentName(board.agents, actor), change.cardIds, AGENT_WRITE_TTL_MS);
    });
    this.unsubscribeText = store.subscribeAll((boardId, { board, change }) => {
      for (const cardId of change.cardIds) this.onCardChanged(boardId, cardId, board, change.actor);
    });
    // A board's admins, named editors or editing rule changed: everyone on its canvas reads their roles again, whether
    // or not they are subscribed to that board.
    this.unsubscribeAccess = store.subscribeAll((_boardId, { board, change }) => {
      if (!stepTypes(change.command).some((t) => BOARD_ACCESS_COMMANDS.has(t))) return;
      const canvasId = canvasOf(board);
      for (const ws of this.signedIn) {
        if (ws.data.canvasId === canvasId && ws.data.user) this.sendTo(ws, accessMessage(isOrgAdmin(ws.data.user)));
      }
    });
  }

  /** The board's room, made on first use. */
  room(boardId: Id): Room {
    let room = this.rooms.get(boardId);
    if (!room) {
      const made: Room = new Room({
        ...this.opts.room,
        boardId,
        onIdle: () => {
          if (this.rooms.get(boardId) === made && made.size === 0 && !made.hasAgents) this.rooms.delete(boardId);
        },
      });
      room = made;
      this.rooms.set(boardId, room);
    }
    return room;
  }

  /** Everyone on the board right now. */
  presenceOf(boardId: Id): PresenceEntry[] {
    return this.rooms.get(boardId)?.entries() ?? [];
  }

  /**
   * An agent says where it is working: one card (60 s, renewable) or none, which clears it. Never stored.
   * Throws a CommandError for an unknown board or card, a `doing` over 80 characters, or an actor that isn't an agent.
   */
  setAgentPresence(boardId: Id, actor: Actor, cardId: Id | null, doing?: string): void {
    if (actor.kind !== 'agent') throw new CommandError('invalid', 'only an agent can set presence');
    if (actor.agentId.length > MAX_ID_LENGTH) throw new CommandError('invalid', 'agent id is too long');
    if (this.closing) return;
    // One line, so a description can't take over a tooltip's layout.
    const text = doing?.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
    if (text !== undefined && Array.from(text).length > MAX_DOING) {
      throw new CommandError('invalid', `doing is at most ${MAX_DOING} characters`);
    }
    const board = this.store.get(boardId);
    // As for writes: an agent may not show up as a person.
    checkAgentPresence(board, actor);
    if (cardId === null) {
      this.rooms.get(boardId)?.clearAgent(actorKey(actor));
      return;
    }
    if (!board.cards.some((c) => c.id === cardId)) throw new CommandError('not_found', `card "${cardId}" not found`);
    const shown = this.room(boardId).markAgent(
      actorKey(actor),
      agentName(board.agents, actor),
      [cardId],
      AGENT_SET_TTL_MS,
      { replace: true, doing: text || undefined },
    );
    if (!shown) throw new CommandError('conflict', 'too many agents are shown on this board; try again later');
  }

  /** undefined: not a live URL. UPGRADED: the socket is open. A Response: refused. */
  async upgrade(req: Request, server: Bun.Server<LiveSocketData>): Promise<Response | typeof UPGRADED | undefined> {
    try {
      return await this.tryUpgrade(req, server);
    } catch (e) {
      console.error('live upgrade failed', e);
      return fail('internal error', 500);
    }
  }

  private async tryUpgrade(
    req: Request,
    server: Bun.Server<LiveSocketData>,
  ): Promise<Response | typeof UPGRADED | undefined> {
    const rawId = LIVE_PATH.exec(new URL(req.url).pathname)?.[1];
    if (!rawId) return undefined;
    let canvasId: string;
    try {
      canvasId = decodeURIComponent(rawId);
    } catch {
      return fail('canvas not found', 404);
    }
    if (req.method !== 'GET' || req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return fail('expected a WebSocket upgrade', 426);
    }
    const { auth, guards } = this.opts;
    // A browser sends cookies on a cross-site socket, so the upgrade checks Host and Origin itself.
    if (!guards.hostAllowed(req.headers.get('host'))) return fail('forbidden host', 403);
    // A browser always sends an Origin on a socket; one without is not a browser page of ours.
    const origin = req.headers.get('origin');
    if (origin === null || !guards.originAllowed(origin)) return fail('forbidden origin', 403);

    const data: LiveSocketData = { canvasId, boards: new Map(), cookie: req.headers.get('cookie') ?? undefined };
    // Sockets are for browsers: a personal token, which agents use on REST and MCP, doesn't open one.
    const principal = await auth.authenticate(req);
    if (principal?.via !== 'session') return fail('sign in required', 401);
    // As on REST: a session that must first set a new password reads nothing yet (R6).
    if (mustChangePassword(principal)) return fail('password change required', 403);
    data.principal = principal;
    const missing = () => fail(`canvas "${canvasId}" not found`, 404);
    if (!this.store.canvases.has(canvasId)) return missing();
    data.user = principal.user;
    const untrack = auth.connections.track(
      principal.user.id,
      undefined,
      () => this.end(data, 1008, 'access revoked'),
      () => this.refresh(data),
      principal.sessionHash,
    );
    data.untrack = untrack;
    // Someone disabled while this looked them up was not tracked yet, so nothing would close the socket for them.
    const current = await auth.authenticate(req).catch(() => null);
    if (current?.via !== 'session') {
      untrack();
      return fail('sign in required', 401);
    }
    data.user = current.user;
    // No role on the canvas answers as a missing canvas, as REST does.
    if (!this.authorize.may(current.user, { canvasId }, 'read')) {
      untrack();
      return missing();
    }
    if (!server.upgrade(req, { data })) {
      data.untrack?.();
      return fail('could not upgrade', 400);
    }
    return UPGRADED;
  }

  readonly websocket: Bun.WebSocketHandler<LiveSocketData> = {
    maxPayloadLength: MAX_FRAME_BYTES,
    open: (ws) => {
      ws.data.ws = ws;
      const { ending, user } = ws.data;
      if (ending) return ws.close(ending.code, ending.reason);
      // The upgrade set both; a socket without them is refused rather than left anonymous.
      if (!ws.data.principal || !user) return ws.close(1008, 'sign in required');
      this.watch(ws);
      ws.data.who = { actor: { kind: 'person', personId: user.id }, name: cap(user.name) || GUEST };
      // It joins no room until it subscribes.
      try {
        ws.data.offCanvas = this.store.canvases.subscribe(ws.data.canvasId, (a) => this.onCanvasChange(ws, a));
      } catch (e) {
        // Deleted between the upgrade and now.
        if (e instanceof CommandError && e.code === 'not_found') return ws.close(4403, 'canvas not found');
        throw e;
      }
      // A canvas change between the upgrade's check and subscribing to the canvas was not heard.
      this.reevaluate(ws.data);
    },
    message: (ws, message) => {
      if (this.closing) return;
      if (typeof message !== 'string') {
        // Copied: the frame waits in the queue, and `decodeTextFrame` must not end up with a view of Bun's buffer.
        if (!this.admit(ws, message.byteLength)) return;
        const frame = decodeTextFrame(new Uint8Array(message));
        if (!frame) return ws.close(1008, 'malformed message');
        // The connection as it is now: a frame sent before unsubscribing still merges, as the leave queues behind it.
        const id = ws.data.boards.get(frame.boardId)?.connectionId;
        this.enqueue(ws, () =>
          id ? this.sessions.get(sessionKey(frame.boardId, frame.cardId))?.receive(id, frame) : undefined,
        );
        return;
      }
      // JSON messages are small; only binary text frames and a recovery, which carries a field's text, may be larger.
      // A large one has to look like a recovery and fit the connection's budget before it is even parsed.
      const size = Buffer.byteLength(message);
      const large = size > MAX_JSON_BYTES;
      if (large) {
        if (!message.startsWith(RECOVER_PREFIX)) return ws.close(1008, 'malformed message');
        if (!this.admit(ws, size)) return;
      }
      const parsed = parseClientMessage(message);
      if (!parsed || (large && parsed.t !== 'text.recover')) return ws.close(1008, 'malformed message');
      switch (parsed.t) {
        case 'hello':
          // The session decided who this is; a hello can't change that.
          return;
        case 'subscribe':
          for (const boardId of parsed.boards) {
            if (ws.readyState !== WebSocket.OPEN) return;
            this.subscribe(ws, boardId);
          }
          return;
        case 'unsubscribe':
          for (const boardId of parsed.boards) this.unsubscribe(ws, boardId);
          return;
        case 'ping':
          // Outside the text budget: a client asks once in 25 s, and a socket flooding it costs what a pointer does.
          this.sendTo(ws, { t: 'pong' });
          return;
      }
      // About one board: ignored unless the socket is subscribed to it.
      const b = parsed.b;
      const id = ws.data.boards.get(b)?.connectionId;
      const room = this.rooms.get(b);
      switch (parsed.t) {
        case 'pointer':
          // A lane that isn't on the board is never relayed.
          if (id && this.pointerAllowed(ws.data) && this.store.hasLane(b, parsed.a.laneId))
            room?.pointer(id, parsed.a, parsed.ts);
          return;
        case 'pointerGone':
          if (id) room?.pointerGone(id);
          return;
        // Queued with the frames, so a leave can't overtake an update still having its role checked.
        case 'text.join':
          if (id && this.admit(ws, 0)) this.enqueue(ws, () => this.joinText(ws, b, parsed.cardId, id));
          return;
        case 'text.leave':
          if (id && this.admit(ws, 0)) this.enqueue(ws, () => this.leaveText(ws, b, parsed.cardId, id));
          return;
        case 'text.recover':
          if (large || this.admit(ws, size)) this.enqueue(ws, () => this.recoverText(ws, parsed, id));
          return;
      }
    },
    close: (ws) => {
      ws.data.untrack?.();
      this.unwatch(ws);
      ws.data.offCanvas?.();
      for (const [boardId, subscription] of ws.data.boards) this.leaveBoard(ws, boardId, subscription);
      ws.data.boards.clear();
    },
  };

  /**
   * Joins the board's room and starts forwarding its changes; refused with `denied` for a board not on this canvas, one
   * past MAX_SUBSCRIBED_BOARDS, or one the user may not read.
   * Again for a board already subscribed: nothing.
   */
  private subscribe(ws: Bun.ServerWebSocket<LiveSocketData>, boardId: Id): void {
    const { data } = ws;
    const who = data.who;
    if (!who) {
      ws.close(1008, 'hello first');
      return;
    }
    if (data.boards.has(boardId)) return;
    const reason = this.refusal(data, boardId);
    if (reason) {
      this.sendTo(ws, { t: 'denied', b: boardId, reason });
      return;
    }
    const peer: LivePeer = {
      send: (frame) => void ws.send(frame),
      close: (code, reason) => ws.close(code, reason),
      buffered: () => ws.getBufferedAmount(),
    };
    const connectionId = this.room(boardId).join(peer, who);
    const off = this.store.subscribe(boardId, ({ change }) => this.forward(ws, { t: 'change', b: boardId, change }));
    data.boards.set(boardId, { connectionId, off });
  }

  private refusal(data: LiveSocketData, boardId: Id): string | null {
    if (data.boards.size >= MAX_SUBSCRIBED_BOARDS) return `at most ${MAX_SUBSCRIBED_BOARDS} boards per socket`;
    const board = this.store.boardMeta(boardId);
    if (!board || board.canvasId !== data.canvasId) return 'not on this canvas';
    // VIEWER is canvas-wide, so this holds whenever the socket is open; kept as a second guard.
    if (!data.user || !this.authorize.may(data.user, { canvasId: data.canvasId, boardId }, 'read')) {
      return 'no access';
    }
    return null;
  }

  private unsubscribe(ws: Bun.ServerWebSocket<LiveSocketData>, boardId: Id): void {
    const subscription = ws.data.boards.get(boardId);
    if (!subscription) return;
    ws.data.boards.delete(boardId);
    this.leaveBoard(ws, boardId, subscription);
  }

  /** Leaves the room and stops forwarding at once; leaves the board's text sessions after the socket's queue. */
  private leaveBoard(ws: Bun.ServerWebSocket<LiveSocketData>, boardId: Id, { connectionId, off }: BoardSubscription) {
    off();
    const room = this.rooms.get(boardId);
    if (room) {
      room.leave(connectionId);
      if (room.size === 0 && !room.hasAgents) this.rooms.delete(boardId);
    }
    // After its queue, so what it sent before leaving is merged, then saved. Runs even after a failed frame.
    this.enqueue(
      ws,
      () => {
        const prefix = sessionKey(boardId, '');
        for (const key of ws.data.textCards ?? []) {
          if (!key.startsWith(prefix)) continue;
          ws.data.textCards?.delete(key);
          void this.sessions.get(key)?.leave(connectionId);
        }
      },
      { evenAfterFailure: true },
    );
  }

  /** A change the socket must not miss: one it can't take closes it, and the client reconnects and catches up. */
  private forward(ws: Bun.ServerWebSocket<LiveSocketData>, message: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(message)) === 0) ws.close(1013, 'too far behind');
  }

  /**
   * Losing the canvas ends the socket, with a code the client takes as a refusal rather than a reason to retry. Runs in
   * the canvas's queue turn, after the commit: it reads memory and closes sockets, and waits on nothing.
   */
  private onCanvasChange(ws: Bun.ServerWebSocket<LiveSocketData>, a: { doc: CanvasDoc; change: CanvasChangeEntry }) {
    this.forward(ws, { t: 'canvas.change', change: a.change });
    if (a.doc.deleted) {
      ws.close(4403, 'canvas deleted');
      return;
    }
    // Any change of the doc may have taken the socket's role away.
    this.reevaluate(ws.data);
    // The canvas admins changed: the page reads its roles again.
    const { type } = a.change.command;
    if ((type === 'canvas.addAdmin' || type === 'canvas.removeAdmin') && ws.data.user) {
      this.sendTo(ws, accessMessage(isOrgAdmin(ws.data.user)));
    }
  }

  /**
   * Works out the socket's role on its canvas again (design call 10), from memory: the user as last read, or `fresh`, read
   * again from storage (null: gone). No role closes the socket with 4403 `access removed`; a changed organisation admin flag or
   * account kind is pushed as `access`. A board role that dropped keeps the socket: the next text update is refused.
   */
  private reevaluate(data: LiveSocketData, fresh?: User | null): void {
    const before = data.user;
    if (!before) {
      this.end(data, 4403, 'access removed');
      return;
    }
    const user = fresh === undefined ? before : fresh;
    if (user) data.user = user;
    if (!user || !this.authorize.may(user, { canvasId: data.canvasId }, 'read')) {
      this.end(data, 4403, 'access removed');
      return;
    }
    // The kind caps every board role, so a change of it is pushed too: the client reads its roles again.
    const changed = isOrgAdmin(user) !== isOrgAdmin(before) || accountKindOf(user) !== accountKindOf(before);
    if (changed && data.ws) {
      this.sendTo(data.ws, accessMessage(isOrgAdmin(user)));
    }
  }

  /** Tells every open socket of the user that their access changed (an override started or ended). */
  private pushAccess(userId: Id): void {
    for (const ws of this.signedIn) {
      if (ws.data.user?.id === userId) this.sendTo(ws, accessMessage(isOrgAdmin(ws.data.user)));
    }
  }

  /** After an admin changed the user's organisation admin flag (`connections.refresh`): reads them again at once. */
  private async refresh(data: LiveSocketData): Promise<void> {
    if (!data.user) return;
    this.reevaluate(data, await this.opts.auth.accounts.getUser(data.user.id));
  }

  /** Closes the socket, or, before it has opened, has it close as soon as it does. */
  private end(data: LiveSocketData, code: number, reason: string): void {
    if (data.ws) data.ws.close(code, reason);
    else data.ending ??= { code, reason };
  }

  /** At most MAX_POINTER_RATE pointer messages a second per socket, whichever boards they are for. */
  private pointerAllowed(data: LiveSocketData): boolean {
    const now = Date.now();
    if (now - (data.pointerWindowStart ?? 0) >= POINTER_WINDOW_MS) {
      data.pointerWindowStart = now;
      data.pointers = 0;
    }
    data.pointers = (data.pointers ?? 0) + 1;
    return data.pointers <= MAX_POINTER_RATE;
  }

  /**
   * The server is stopping: takes no new frames, merges those already here, saves all text, and only then ends every
   * room's connections. The store must stay open until this resolves; once it has, no session attempts a save.
   */
  async close(): Promise<void> {
    this.closing = true;
    this.unsubscribeWrites();
    this.stopRecheck();
    await this.withTimeout(Promise.allSettled([...this.working])).catch((e) => {
      console.error('live text frames did not finish before shutdown', e);
    });
    await Promise.all([...this.sessions.values()].map((session) => session.finish()));
    this.unsubscribeText();
    this.unsubscribeAccess();
    this.unsubscribeOrg?.();
    for (const room of this.rooms.values()) room.close();
    this.rooms.clear();
  }

  /** Whether a frame is within the connection's bounds. Beyond them the socket closes; what is queued still runs. */
  private admit(ws: Bun.ServerWebSocket<LiveSocketData>, bytes: number): boolean {
    const { data } = ws;
    const now = Date.now();
    if (now - (data.binaryWindowStart ?? 0) >= RATE_WINDOW_MS) {
      data.binaryWindowStart = now;
      data.binaryBytes = 0;
    }
    data.binaryBytes = (data.binaryBytes ?? 0) + bytes;
    const queueFull = (data.queued ?? 0) >= MAX_QUEUED_FRAMES;
    if (!queueFull && data.binaryBytes <= MAX_BINARY_BYTES_PER_MINUTE) return true;
    console.warn(
      `live socket on canvas "${data.canvasId}" closed: ${queueFull ? 'too many queued frames' : 'too many bytes'}`,
    );
    ws.close(1008, 'too many frames');
    return false;
  }

  /** Runs text work after the connection's earlier frames. A failure closes that connection only. */
  private enqueue(
    ws: Bun.ServerWebSocket<LiveSocketData>,
    work: () => Promise<void> | void,
    opts: { evenAfterFailure?: boolean } = {},
  ): void {
    const run: Promise<void> = (ws.data.queue ?? Promise.resolve())
      .then(() => (ws.data.failed && !opts.evenAfterFailure ? undefined : work()))
      .catch((e) => {
        ws.data.failed = true;
        if (e instanceof BadFrameError) return ws.close(1008, 'malformed message');
        console.error('live text frame failed', e);
        ws.close(1011, 'could not handle a frame');
      })
      .finally(() => {
        this.working.delete(run);
        ws.data.queued = (ws.data.queued ?? 1) - 1;
      });
    ws.data.queue = run;
    ws.data.queued = (ws.data.queued ?? 0) + 1;
    this.working.add(run);
  }

  private sendTo(ws: Bun.ServerWebSocket<LiveSocketData>, message: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }

  /**
   * `id` is the connection the join arrived on. If the board was left since, even if subscribed again, the join is
   * dropped: that leave queued behind it would not know of the new connection, and it would stay in the session.
   */
  private joinText(ws: Bun.ServerWebSocket<LiveSocketData>, boardId: Id, cardId: Id, id: string): void {
    const { who } = ws.data;
    const room = this.rooms.get(boardId);
    if (ws.data.boards.get(boardId)?.connectionId !== id || !who || !room) return;
    if (!this.store.hasCard(boardId, cardId)) {
      // Gone by the time they opened it; there is nobody to name.
      this.sendTo(ws, { t: 'text.closed', b: boardId, cardId, reason: 'deleted', by: '' });
      return;
    }
    const fits = fitsTextFrame(boardId, cardId);
    if (fits) room.openCard(id, cardId);
    if (!room.openCards(id).includes(cardId)) {
      const message = fits ? 'Too many cards open for live editing' : 'This card id is too long for live editing';
      for (const field of TEXT_FIELDS) this.sendTo(ws, { t: 'text.error', b: boardId, cardId, field, message });
      return;
    }
    ws.data.textCards ??= new Set();
    ws.data.textCards.add(sessionKey(boardId, cardId));
    const member = { actor: who.actor, name: who.name, canWrite: this.writeCheck(ws, boardId, cardId) };
    this.sessionFor(boardId, cardId).join(id, member, (frame) => {
      // A frame the socket dropped would leave this client's document behind for good; reconnecting resyncs it.
      if (ws.readyState === WebSocket.OPEN && ws.send(frame) === 0) ws.close(1013, 'too far behind');
    });
  }

  private leaveText(ws: Bun.ServerWebSocket<LiveSocketData>, boardId: Id, cardId: Id, id: string): void {
    this.rooms.get(boardId)?.closeCard(id, cardId);
    const key = sessionKey(boardId, cardId);
    ws.data.textCards?.delete(key);
    void this.sessions.get(key)?.leave(id);
  }

  /** Always answered, as the client holds its document back until it knows what this did. */
  private async recoverText(
    ws: Bun.ServerWebSocket<LiveSocketData>,
    { b, cardId, field, text }: Extract<ClientMessage, { t: 'text.recover' }>,
    id: string | undefined,
  ): Promise<void> {
    if (!id) return;
    const session = this.sessions.get(sessionKey(b, cardId));
    const allowed = !!session && (await this.writeCheck(ws, b, cardId)());
    if (session && !allowed) {
      return this.sendTo(ws, { t: 'text.recovered', b, cardId, field, restored: false, denied: true });
    }
    const restored = allowed && !!session?.recover(field, text, id);
    this.sendTo(ws, { t: 'text.recovered', b, cardId, field, restored });
  }

  private sessionFor(boardId: Id, cardId: Id): TextSession {
    const key = sessionKey(boardId, cardId);
    const open = this.sessions.get(key);
    if (open) return open;
    const card = this.store.get(boardId).cards.find((c) => c.id === cardId);
    if (!card) throw new Error(`card "${cardId}" is not on board "${boardId}"`);
    const session: TextSession = new TextSession({
      boardId,
      cardId,
      card,
      save: this.saveText(boardId, cardId),
      onEnd: () => {
        if (this.sessions.get(key) === session) this.sessions.delete(key);
      },
    });
    this.sessions.set(key, session);
    return session;
  }

  /**
   * An edit of this card as the guard judges it (`mayWriteCard`: `write`, the own-sticky rule, a theme's board admin),
   * the user read again for every update, so a demotion or a disabling applies to the next one.
   */
  private writeCheck(ws: Bun.ServerWebSocket<LiveSocketData>, boardId: Id, cardId: Id): () => Promise<boolean> {
    const { auth } = this.opts;
    const signedIn = ws.data.principal?.user.id;
    if (!signedIn) return async () => false;
    const { canvasId } = ws.data;
    return async () => {
      const user = await auth.accounts.getUser(signedIn);
      if (!user) return false;
      // The board must still be on this socket's canvas.
      return (
        this.store.boardMeta(boardId)?.canvasId === canvasId &&
        mayWriteCard(this.authorize, this.store, user, boardId, cardId)
      );
    };
  }

  /**
   * A session's save: a normal `card.update`, on record as whoever typed last. A typist who may no longer write is
   * refused `forbidden` before the roster join, and so is a save the queue turn refused for losing the board or the
   * canvas meanwhile: the session puts the text back rather than retrying it (design call 11).
   */
  private saveText(boardId: Id, cardId: Id): SaveFn {
    return async (patch, actor, coEditors) => {
      const { auth } = this.opts;
      const opts: ApplyOptions = { via: 'shared-text', coEditors: coEditors.length ? coEditors : undefined };
      const user = actor.kind === 'person' ? await auth.accounts.getUser(actor.personId) : null;
      if (!user) throw new CommandError('forbidden', 'shared text is saved as a signed-in user');
      // A board that is gone isn't a matter of roles: that save fails like any other.
      const mayWrite = () =>
        !this.store.boardMeta(boardId) || mayWriteCard(this.authorize, this.store, user, boardId, cardId);
      // A brainstorm theme's text is its board admin's (R14): the refusal names that.
      const refused = () => {
        const held = this.store.peek(boardId)?.board;
        const card = held?.cards.find((c) => c.id === cardId);
        const action = held && card && themeLocked(held, card) ? 'manageBoard' : 'write';
        return new RoleDenied({ action, on: { boardId } });
      };
      if (!mayWrite()) throw refused();
      await ensureOnRoster(this.store, boardId, user);
      try {
        await this.store.apply(boardId, { type: 'card.update', cardId, patch }, actor, {
          ...loginWrite(this.authorize, user),
          ...opts,
        });
      } catch (e) {
        // The queue turn answers no role as a missing board; that is a refusal too.
        if (e instanceof CommandError && e.code !== 'forbidden' && !mayWrite()) throw refused();
        throw e;
      }
    };
  }

  /** Every committed change to a card with a session: it may have been deleted, or written from outside the session. */
  private onCardChanged(boardId: Id, cardId: Id, board: Board, actor: Actor): void {
    const session = this.sessions.get(sessionKey(boardId, cardId));
    if (!session) return;
    const card = board.cards.find((c) => c.id === cardId);
    if (card) {
      session.outsideEdit('title', card.title);
      session.outsideEdit('description', card.description);
      return;
    }
    const room = this.rooms.get(boardId);
    for (const id of session.connections) room?.closeCard(id, cardId);
    session.closeDeleted(actorName(board, actor));
  }

  private watch(ws: Bun.ServerWebSocket<LiveSocketData>): void {
    this.signedIn.add(ws);
    if (this.recheck) return;
    this.recheck = setInterval(() => void this.checkSessions(), this.opts.recheckMs ?? RECHECK_MS);
    this.recheck.unref?.();
  }

  private unwatch(ws: Bun.ServerWebSocket<LiveSocketData>): void {
    this.signedIn.delete(ws);
    if (this.signedIn.size === 0) this.stopRecheck();
  }

  private stopRecheck(): void {
    if (this.recheck) clearInterval(this.recheck);
    this.recheck = null;
  }

  /**
   * A logout or an expired session ends the socket; one outliving its session could still write text. Then the user is
   * read again and their role worked out anew. Reads only, so an idle tab doesn't extend its session. A failing check
   * is forgiven twice, then the socket closes (1011).
   */
  private async checkSessions(): Promise<void> {
    const { auth } = this.opts;
    if (this.rechecking) return;
    this.rechecking = true;
    try {
      for (const ws of [...this.signedIn]) {
        try {
          const live = await this.withTimeout(auth.isSessionLive(ws.data.cookie));
          if (!live) {
            ws.data.failedChecks = 0;
            ws.close(1008, 'signed out');
            continue;
          }
          // The flag and disabled live in accounts, which no canvas change tells about.
          const id = ws.data.user?.id;
          const fresh = id === undefined ? undefined : await this.withTimeout(auth.accounts.getUser(id));
          ws.data.failedChecks = 0;
          if (ws.readyState === WebSocket.OPEN) this.reevaluate(ws.data, fresh);
        } catch (e) {
          ws.data.failedChecks = (ws.data.failedChecks ?? 0) + 1;
          console.error(`could not recheck a live session (${ws.data.failedChecks} in a row)`, e);
          if (ws.data.failedChecks >= MAX_FAILED_ROUNDS) ws.close(1011, 'could not verify the session');
        }
      }
    } finally {
      this.rechecking = false;
    }
  }

  /** So one stuck storage call can't leave the recheck "running" forever. */
  private withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('session check timed out')),
        this.opts.checkTimeoutMs ?? CHECK_TIMEOUT_MS,
      );
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }
}

/** The name the board gives the agent, otherwise its id. */
const agentName = (agents: { id: Id; name: string }[], actor: AgentActor) =>
  Array.from(agents.find((a) => a.id === actor.agentId)?.name ?? actor.agentId)
    .slice(0, MAX_NAME)
    .join('');

/** The name the board gives whoever acted, otherwise their id. */
function actorName(board: Board, actor: Actor): string {
  if (actor.kind === 'agent') return agentName(board.agents, actor);
  return board.people.find((p) => p.id === actor.personId)?.name ?? actor.personId;
}

/** Board ids can't contain "/". */
const sessionKey = (boardId: Id, cardId: Id) => `${boardId}/${cardId}`;

/** A login's display name, at most 80 characters (not UTF-16 units), trimmed. */
const cap = (name: string) => Array.from(name.trim()).slice(0, MAX_NAME).join('');
