/**
 * A crowd of simulated users for one board: real sockets to its canvas's `/api/canvases/:id/live`, each subscribed to
 * the board and sending real wire messages (`subscribe`, `pointer`), and real REST commands for the cards the draggers
 * drop. Every user is a real account with a session of its own (R17): the crowd signs in as an admin (the seeded one by
 * default), creates `sim-<n>@example.test` accounts through the admin API when they are missing, and signs each one in,
 * so presence shows N distinct people. It only uses the global `WebSocket` and `fetch`, so it runs under Bun
 * (scripts/simulate.ts) and under Node (Playwright's test process).
 */

import * as Y from 'yjs';
import { canvasOf } from '../src/shared/canvas';
import { boardLayout, cardRect, laneTops } from '../src/shared/layout';
import {
  type ClientMessage,
  decodeTextFrame,
  encodeTextFrame,
  POINTER_INTERVAL_MS,
  type ServerMessage,
  type TextField,
  TextFrame,
  toAnchor,
} from '../src/shared/live';
import type { Actor, Board, Id } from '../src/shared/types';

export interface CrowdOptions {
  baseUrl: string;
  board: Id;
  /** The admin the crowd signs in as to make its accounts and tokens; by default the seeded organisation's. */
  email?: string;
  password?: string;
  /** The canvas whose socket the users open; by default the board's own. */
  canvas?: Id;
  roamers: number; // pointers sweeping across lanes, as someone panning and zooming would
  draggers: number; // pointer carries a card along a path, then POSTs card.move on drop
  /** Pointers wandering near the board's centre that POST a new card (a sticky) there about every DROP_EVERY_MS. */
  adders?: number;
  /** Roamers that also type into one field, about TYPE_RATE characters a second, each with a letter of its own. */
  typists?: { cardId?: Id; field: TextField; count: number }; // no card: the first dragger's
  jitterMs?: number; // random extra send delay
  fixedPath?: { speed: number }; // one straight line at constant board speed (px/s), for the smoothness check
}
export interface Crowd {
  /** The canvas the users' sockets are on. */
  canvas: Id;
  /** The cards the draggers move: the ones nearest the board's centre, where a fitted view looks. */
  draggerCardIds: Id[];
  stop(): Promise<void>;
  stats(): { connected: number; moves: number; writes: number; adds: number; errors: string[] };
  /** What each typist has put into the field so far: its token, and how many times it typed it. */
  typed(): { token: string; count: number }[];
  /** The typists stop typing; the connections stay. */
  stopTyping(): void;
}

const DROP_EVERY_MS = 2000;
const DRAG_STEP = 20; // px a dragged card moves from where it started, within its lane
const TYPE_RATE = 5; // characters a second, one typist
const FIXED_START = { x: 100, dy: 60 }; // where the fixed path starts: in the first lane
const ADD_SPREAD = { x: 600, y: 300 }; // how far from the board's centre an adder puts its cards

const SEED_ADMIN = { email: 'admin@example.test', password: 'meridian-2027!' };
// A new account must change the password it is given (R6): created with the first, signed in with the second.
const SIM_FIRST_PASSWORD = 'sim-start-2027!';
const SIM_PASSWORD = 'sim-crowd-2027!';

const pad = (n: number) => String(n).padStart(2, '0');
const wsUrl = (base: string, canvas: Id) =>
  `${base.replace(/^http/, 'ws')}/api/canvases/${encodeURIComponent(canvas)}/live`;

/** The `sab_session` pair of a response's Set-Cookie headers, as a Cookie header value. */
const sessionCookie = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((l) => l.startsWith('sab_session=') && !/Max-Age=0/.test(l))
    ?.split(';')[0];

/** A JSON POST as a page of the server would send it: with the server's own Origin. */
const post = (base: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', origin: base, ...headers },
    body: JSON.stringify(body),
  });

/** Signs in with a password; the session cookie, and where the server sent the browser next (a change of password?). */
async function passwordSignIn(base: string, email: string, password: string) {
  const res = await post(base, '/auth/password', { email, password, returnTo: '/' });
  const cookie = res.status === 303 ? sessionCookie(res) : undefined;
  return cookie ? { cookie, next: res.headers.get('location') ?? '/' } : null;
}

/**
 * Signs `email` in, making the account first when it is missing (it then has to choose its password once). Returns the
 * session cookie, and the account's id from its own `/api/me`.
 */
async function simSession(base: string, admin: string, email: string, name: string) {
  let signed = await passwordSignIn(base, email, SIM_PASSWORD);
  if (!signed) {
    const made = await post(
      base,
      '/api/admin/users',
      { email, name, password: SIM_FIRST_PASSWORD, kind: 'member' },
      { cookie: admin },
    );
    if (made.status !== 201 && made.status !== 409) throw new Error(`creating ${email} failed: ${made.status}`);
    const first = made.status === 201 ? await passwordSignIn(base, email, SIM_FIRST_PASSWORD) : null;
    if (!first) throw new Error(`${email} could not sign in`);
    const changed = await post(
      base,
      '/auth/change-password',
      { current: SIM_FIRST_PASSWORD, next: SIM_PASSWORD, confirm: SIM_PASSWORD, returnTo: '/' },
      { cookie: first.cookie },
    );
    const cookie = changed.status === 303 ? sessionCookie(changed) : undefined;
    if (!cookie) throw new Error(`${email} could not choose a password: ${changed.status}`);
    signed = { cookie, next: '/' };
  }
  const me = await fetch(`${base}/api/me`, { headers: { cookie: signed.cookie } });
  if (!me.ok) throw new Error(`${email}: /api/me answered ${me.status}`);
  return { cookie: signed.cookie, userId: ((await me.json()) as { user: { id: Id } }).user.id };
}

/**
 * Real sessions for `count` extra people (browser-01 …), made on first use by the seeded admin: for the e2e suites that
 * open one real browser per person. Members read every canvas and write on every board open to everyone, so nothing more
 * is granted. Each cookie is a `sab_session` value to set on the browser's context. `canvas` is kept for its callers.
 */
export async function browserSessions(
  base: string,
  count: number,
  o: { canvas: Id; email?: string; password?: string },
) {
  const root = base.replace(/\/+$/, '');
  const admin = await passwordSignIn(root, o.email ?? SEED_ADMIN.email, o.password ?? SEED_ADMIN.password);
  if (!admin) throw new Error('could not sign in as the admin');
  const sessions: { name: string; value: string }[] = [];
  for (let i = 1; i <= count; i++) {
    const n = pad(i);
    const s = await simSession(root, admin.cookie, `browser-${n}@example.test`, `Browser ${n}`);
    sessions.push({ name: `Browser ${n}`, value: s.cookie.slice(s.cookie.indexOf('=') + 1) });
  }
  return sessions;
}

/** Pseudo-random numbers from a seed, so a run can be repeated. */
function rng(seed: number) {
  let s = seed % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

interface Bot {
  name: string;
  email: string;
  /** The agent a dragger's drops are by. */
  actor: Actor;
  /** Where the pointer is `t` ms into the run, in board coordinates. */
  at(t: number): { x: number; y: number };
  /** Called about every DROP_EVERY_MS (draggers). */
  drop?: (t: number) => Promise<void>;
  /** Typists: takes over the socket's messages once it is open. */
  typing?: {
    token: string;
    count: number;
    attach(ws: WebSocket, schedule: (ms: number, fn: () => void) => void): void;
  };
}

/**
 * One typist's side of the text protocol (src/client/live/textDoc.ts): join once welcomed, answer a SyncVector with a
 * SyncUpdate, take what the server sends, and once it has sent its state, type its letter at the end of the field and
 * send each change as an Update. A new epoch (the server restarted) is not followed: this only runs for a crowd test.
 */
function typeInto(
  ws: WebSocket,
  schedule: (ms: number, fn: () => void) => void,
  typing: { token: string; count: number },
  typingStopped: () => boolean,
  boardId: Id,
  at: { cardId: Id; field: TextField }, // read when used: the card may be settled after the typist is made
  stats: { errors: string[] },
): void {
  const doc = new Y.Doc();
  const text = doc.getText('text');
  const REMOTE = Symbol('remote');
  let synced = false;
  const frame = (kind: 0 | 1 | 2, payload: Uint8Array) =>
    ws.readyState === WebSocket.OPEN &&
    ws.send(encodeTextFrame({ kind, field: at.field, boardId, cardId: at.cardId, payload }));
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE) frame(TextFrame.Update, update);
  });
  const type = () => {
    if (ws.readyState !== WebSocket.OPEN || typingStopped()) return;
    text.insert(text.length, typing.token);
    typing.count++;
    schedule((1000 * typing.token.length) / TYPE_RATE, type);
  };
  ws.addEventListener('message', (e: MessageEvent) => {
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data) as ServerMessage;
      if (m.t === 'welcome' && m.b === boardId) {
        ws.send(JSON.stringify({ t: 'text.join', b: boardId, cardId: at.cardId } satisfies ClientMessage));
      } else if (m.t === 'text.error') stats.errors.push(`typist ${typing.token}: ${m.message}`);
      return;
    }
    const f = decodeTextFrame(new Uint8Array(e.data as ArrayBuffer));
    if (!f || f.boardId !== boardId || f.cardId !== at.cardId || f.field !== at.field) return;
    if (f.kind === TextFrame.SyncVector) frame(TextFrame.SyncUpdate, Y.encodeStateAsUpdate(doc, f.payload));
    else if (f.kind === TextFrame.SyncUpdate || f.kind === TextFrame.Update) {
      Y.applyUpdate(doc, f.payload, REMOTE);
      if (f.kind === TextFrame.SyncUpdate && !synced) {
        synced = true;
        schedule(1000 / TYPE_RATE, type);
      }
    }
  });
}

export async function startCrowd(o: CrowdOptions): Promise<Crowd> {
  const base = o.baseUrl.replace(/\/+$/, '');
  const api = `${base}/api/boards/${encodeURIComponent(o.board)}`;
  const adminEmail = o.email ?? SEED_ADMIN.email;
  const adminSignIn = await passwordSignIn(base, adminEmail, o.password ?? SEED_ADMIN.password);
  if (!adminSignIn) throw new Error(`could not sign in as ${adminEmail}`);
  const adminCookie = adminSignIn.cookie;
  let dropToken = '';
  let dropTokenId = '';
  const board = (await (await fetch(api, { headers: { cookie: adminCookie } })).json()) as Board;
  const canvas = o.canvas ?? canvasOf(board);
  const tops = laneTops(board, new Set());
  const lanes = [...tops.values()];
  const lastLane = lanes.at(-1);
  if (!lastLane) throw new Error(`board ${o.board} has no lanes`);
  const height = lastLane.top + lastLane.height;
  const stats = { connected: 0, moves: 0, writes: 0, adds: 0, errors: [] as string[] };
  const bots: Bot[] = [];
  const next = () => {
    const n = pad(bots.length + 1);
    return {
      name: `Sim ${n}`,
      email: `sim-${n}@example.test`,
      actor: { kind: 'agent', agentId: `sim-${n}`, initiative: 'self' } as Actor,
    };
  };

  const typists = o.typists && { ...o.typists, cardId: o.typists.cardId ?? '' };
  if (typists && typists.count > o.roamers)
    throw new Error('typists are taken from the roamers: count exceeds roamers');
  for (let i = 0; i < o.roamers; i++) {
    const rnd = rng(1000 + i);
    const [px, py] = [rnd() * 2 * Math.PI, rnd() * 2 * Math.PI];
    const [fx, fy] = [0.15 + rnd() * 0.2, 0.08 + rnd() * 0.12]; // Hz
    const typing =
      typists && i < typists.count
        ? {
            token: `~${String.fromCharCode(65 + i)}~`,
            count: 0,
            attach(ws: WebSocket, schedule: (ms: number, fn: () => void) => void) {
              typeInto(ws, schedule, this, () => typingStopped, o.board, typists, stats);
            },
          }
        : undefined;
    bots.push({
      ...next(),
      typing,
      at: (t) => ({
        x: 800 + 700 * Math.sin(px + 2 * Math.PI * fx * (t / 1000)),
        y: height / 2 + (height / 2 - 20) * Math.sin(py + 2 * Math.PI * fy * (t / 1000)),
      }),
    });
  }

  // The cards nearest the board's centre, which is where `Fit board` and the presets look: their drops are visible there.
  const layout = boardLayout(board);
  const centre = { x: (layout.headerWidth + layout.contentWidth) / 2, y: height / 2 };
  const distance = (c: Board['cards'][number]) => {
    const r = cardRect(c, tops, layout);
    return Math.hypot(r.x + r.w / 2 - centre.x, r.y + r.h / 2 - centre.y);
  };
  // A brainstorm's pending proposals keep their members: a drag out of a proposal's outline would take one out of it.
  const proposed = new Set((board.brainstorm?.proposals ?? []).flatMap((p) => p.cardIds));
  const cards = board.cards
    .filter((c) => tops.has(c.laneId) && !proposed.has(c.id))
    .sort((a, b) => distance(a) - distance(b));
  const draggerCardIds: Id[] = [];
  for (let i = 0; i < o.draggers; i++) {
    const card = cards[i];
    const lane = card && tops.get(card.laneId);
    if (!card || !lane) throw new Error(`board ${o.board} has too few cards for ${o.draggers} draggers`);
    draggerCardIds.push(card.id);
    const rnd = rng(5000 + i);
    const who = next();
    let from = { x: card.x, y: card.y };
    let to = from;
    let since = 0;
    const plan = (t: number, start: { x: number; y: number }) => {
      from = start;
      since = t;
      to = {
        x: Math.max(0, card.x + (rnd() * 2 - 1) * DRAG_STEP),
        y: Math.min(Math.max(0, card.y + (rnd() * 2 - 1) * DRAG_STEP), Math.max(0, lane.height - 60)),
      };
    };
    plan(0, from);
    const at = (t: number) => {
      const f = Math.min(1, (t - since) / (DROP_EVERY_MS * 0.8));
      return { x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f };
    };
    bots.push({
      ...who,
      at: (t) => {
        const p = at(t);
        return { x: p.x, y: lane.top + p.y };
      },
      drop: async (t) => {
        const dropped = to;
        const res = await fetch(`${api}/commands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${dropToken}` },
          body: JSON.stringify({
            command: { type: 'card.move', cardId: card.id, laneId: card.laneId, zoneId: card.zoneId, ...dropped },
            // An agent of the admin's token: the pointer is a person with a session, the drop is by an agent.
            actor: who.actor,
          }),
        });
        if (res.ok) stats.writes++;
        else stats.errors.push(`card.move ${card.id}: ${res.status}`);
        plan(t, dropped);
      },
    });
  }

  // Adders put new cards around the board's centre, in the lane there, each where its pointer is when it adds one.
  const centreLane =
    [...tops.entries()].find(([, l]) => centre.y >= l.top && centre.y < l.top + l.height) ?? [...tops.entries()][0]!;
  for (let i = 0; i < (o.adders ?? 0); i++) {
    const rnd = rng(7000 + i);
    const who = next();
    const [laneId, lane] = centreLane;
    const spot = () => ({
      x: Math.round(Math.max(0, centre.x - layout.headerWidth + (rnd() * 2 - 1) * ADD_SPREAD.x)),
      y: Math.round(
        Math.min(Math.max(0, centre.y - lane.top + (rnd() * 2 - 1) * ADD_SPREAD.y), Math.max(0, lane.height - 160)),
      ),
    });
    let from = spot();
    let to = spot();
    let since = 0;
    let added = 0;
    bots.push({
      ...who,
      at: (t) => {
        const f = Math.min(1, (t - since) / (DROP_EVERY_MS * 0.8));
        return { x: layout.headerWidth + from.x + (to.x - from.x) * f, y: lane.top + from.y + (to.y - from.y) * f };
      },
      drop: async (t) => {
        const at = to;
        added++;
        const res = await fetch(`${api}/commands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${dropToken}` },
          body: JSON.stringify({
            command: { type: 'card.create', card: { laneId, title: `${who.name} idea ${added}`, ...at } },
            actor: who.actor,
          }),
        });
        if (res.ok) {
          stats.writes++;
          stats.adds++;
        } else stats.errors.push(`card.create by ${who.name}: ${res.status}`);
        from = at;
        to = spot();
        since = t;
      },
    });
  }

  if (typists && !typists.cardId) {
    const first = draggerCardIds[0];
    if (!first) throw new Error('typists without a card of their own need a dragger to borrow it from');
    typists.cardId = first;
  }

  if (typists?.cardId && !board.cards.some((c) => c.id === typists.cardId)) {
    throw new Error(`there is no card "${typists.cardId}" on board "${o.board}" to type into`);
  }

  if (o.fixedPath) {
    const { speed } = o.fixedPath;
    const top = lanes[0]?.top ?? 0;
    bots.push({ ...next(), at: (t) => ({ x: FIXED_START.x + (speed * t) / 1000, y: top + FIXED_START.dy }) });
  }

  // One session per user, made at once: an account is made (and its password chosen) on the first run only.
  const sessions = await Promise.all(bots.map((b) => simSession(base, adminCookie, b.email, b.name)));
  const asAdmin = { cookie: adminCookie };
  // Every member reads every canvas. Typing needs a right to write: on a board that only named editors write, the
  // typists are named.
  const send = async (command: unknown, what: string) => {
    const res = await post(base, `/api/boards/${encodeURIComponent(o.board)}/commands`, { command }, asAdmin);
    // A conflict says it already holds, as after an earlier run.
    if (res.status !== 200 && res.status !== 409) throw new Error(`${what} failed: ${res.status} ${await res.text()}`);
  };
  if (board.access?.editing === 'named') {
    for (const [i, bot] of bots.entries()) {
      const userId = (sessions[i] as { userId: Id }).userId;
      if (bot.typing) await send({ type: 'board.addEditor', userId }, `making ${bot.email} an editor`);
    }
  }

  const origin = performance.now();
  const jitter = o.jitterMs ?? 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const sockets: WebSocket[] = [];
  let stopped = false;
  let typingStopped = false;
  const later = (ms: number, fn: () => void) => {
    const id = setTimeout(
      () => {
        timers.delete(id);
        fn();
      },
      Math.max(0, ms),
    );
    timers.add(id);
  };

  const connect = (bot: Bot, index: number) =>
    new Promise<void>((resolve) => {
      // The session decides who the user is; a browser would add the Origin the server checks.
      const headers = { cookie: (sessions[index] as { cookie: string }).cookie, origin: base };
      const ws = new WebSocket(wsUrl(base, canvas), { headers } as unknown as string[]);
      ws.binaryType = 'arraybuffer';
      sockets.push(ws);
      const rnd = rng(9000 + index);
      let lastDue = 0; // jittered messages keep their order, as they would on one socket
      const send = (m: ClientMessage) => {
        const due = Math.max(lastDue + 1, performance.now() + rnd() * jitter);
        lastDue = due;
        later(due - performance.now(), () => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
        });
      };
      let nextDrop = DROP_EVERY_MS + ((index * 397) % DROP_EVERY_MS); // draggers do not all drop at the same moment
      const tick = () => {
        if (stopped || ws.readyState !== WebSocket.OPEN) return;
        const t = performance.now() - origin;
        const a = toAnchor(bot.at(t), tops);
        if (a) {
          send({ t: 'pointer', b: o.board, a, ts: performance.now() }); // read now, whenever the jitter sends it
          stats.moves++;
        }
        if (bot.drop && t >= nextDrop) {
          nextDrop += DROP_EVERY_MS;
          bot.drop(t).catch((e) => stats.errors.push(String(e)));
        }
        later(POINTER_INTERVAL_MS, tick);
      };
      let opened = false;
      ws.onopen = () => {
        opened = true;
        stats.connected++;
        ws.send(JSON.stringify({ t: 'subscribe', boards: [o.board] } satisfies ClientMessage));
        tick();
        bot.typing?.attach(ws, later);
        resolve();
      };
      ws.addEventListener('message', (e: MessageEvent) => {
        if (typeof e.data !== 'string') return;
        const m = JSON.parse(e.data) as ServerMessage;
        if (m.t === 'denied') stats.errors.push(`${bot.name}: board "${m.b}" denied: ${m.reason}`);
      });
      ws.onerror = () => {
        stats.errors.push(`${bot.name}: socket failed`);
        resolve();
      };
      ws.onclose = () => {
        if (opened && !stopped) {
          stats.connected--;
          stats.errors.push(`${bot.name}: socket closed unexpectedly`);
        }
      };
    });

  const revokeToken = async () => {
    if (!dropTokenId) return;
    const id = dropTokenId;
    dropTokenId = '';
    await fetch(`${base}/api/tokens/${id}`, {
      method: 'DELETE',
      headers: { cookie: adminCookie, origin: base },
    }).catch(() => {});
  };
  const teardown = async () => {
    stopped = true;
    for (const id of timers) clearTimeout(id);
    timers.clear();
    for (const ws of sockets) ws.close();
    stats.connected = 0;
    await revokeToken();
  };

  try {
    // The draggers' drops and the adders' cards are by agents, which only a token can be: the admin's, made as late as possible and revoked
    // on any failure from here on and when the crowd stops (it never expires by itself).
    if (o.draggers > 0 || (o.adders ?? 0) > 0) {
      const made = await post(base, '/api/tokens', { name: `simulate ${new Date().toISOString()}` }, asAdmin);
      if (made.status !== 201) throw new Error(`creating the drop token failed: ${made.status}`);
      const body = (await made.json()) as { secret: string; token: { id: string } };
      dropToken = body.secret;
      dropTokenId = body.token.id;
    }
    await Promise.all(bots.map(connect));
    if (bots.length > 0 && stats.connected === 0) {
      throw new Error(`no user could connect: ${stats.errors[0] ?? 'unknown error'}`);
    }
  } catch (e) {
    await teardown();
    throw e;
  }
  return {
    canvas,
    draggerCardIds,
    stopTyping() {
      typingStopped = true;
    },
    typed: () => bots.flatMap((b) => (b.typing ? [{ token: b.typing.token, count: b.typing.count }] : [])),
    stats: () => ({ ...stats, errors: [...stats.errors] }),
    async stop() {
      await teardown();
      await new Promise((r) => setTimeout(r, 50));
    },
  };
}
