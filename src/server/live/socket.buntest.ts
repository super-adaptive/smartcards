import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import type { Role, User } from '../../shared/accounts';
import type { BoardTypeRegistry } from '../../shared/boardTypes/api';
import { stripRegistry } from '../../shared/boardTypes/fixture';
import {
  decodeAck,
  decodeTextFrame,
  encodeTextFrame,
  MAX_FRAME_BYTES,
  type ServerMessage,
  type TextField,
  TextFrame,
  type TextFrameData,
} from '../../shared/live';
import type { Actor } from '../../shared/types';
import { createAuthorize } from '../auth/authorize';
import { type Auth, createAuth } from '../auth/oidc';
import { createSessions, sha256 } from '../auth/sessions';
import { giveRole } from '../auth/testing';
import { createToken } from '../auth/tokens';
import { createGuards } from '../guards';
import { createOrgState, type OrgState, type OrgTimers } from '../org';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { LiveHub, UPGRADED } from './hub';

const NOW = '2026-11-01T06:17:48.551Z';
const ISSUER = 'https://login.example.com/tenant';

let dir: string;
let backend: FileBackend;
let store: BoardStore;
let hub: LiveHub;
let server: ReturnType<typeof Bun.serve>;
let port: number;
let auth: Auth;
let org: OrgState | undefined;
let clockNow = NOW;
const sockets: WebSocket[] = [];

async function start(recheckMs = 50, checkTimeoutMs = 10_000, boardTypes?: BoardTypeRegistry, timers?: OrgTimers) {
  clockNow = NOW;
  dir = await mkdtemp(join(tmpdir(), 'sab-live-'));
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend, { boardTypes });
  await store.canvases.create('cv', 'Canvas', '', SEEDER);
  // Two boards on the canvas the sockets open, and one on another canvas.
  for (const [id, canvasId] of [
    ['b1', 'cv'],
    ['b2', 'cv'],
    ['elsewhere', undefined],
  ] as const) {
    await store.create(id, 'Board', { canvasId });
    await store.apply(id, { type: 'lane.create', lane: { id: 'l1', title: 'Lane' } }, SEEDER);
  }
  auth = createAuth({
    config: {
      host: '127.0.0.1',
      port: 0,
      publicUrl: 'https://board.example.com',
      oidc: { issuer: ISSUER, clientId: 'id', clientSecret: 'secret' },
      storage: `file:${dir}`,
    },
    store,
    now: () => clockNow,
  });
  let live: LiveHub | undefined;
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (req, srv) => {
      const res = await live?.upgrade(req, srv as never);
      return res === UPGRADED ? undefined : (res ?? new Response('not live', { status: 404 }));
    },
    websocket: {
      open: (ws) => live?.websocket.open?.(ws as never),
      message: (ws, m) => live?.websocket.message?.(ws as never, m),
      close: (ws, c, r) => live?.websocket.close?.(ws as never, c, r),
      maxPayloadLength: MAX_FRAME_BYTES,
    },
  });
  port = server.port ?? 0;
  org = await createOrgState(backend.accounts, () => clockNow, timers);
  store.attachOrg(org);
  hub = new LiveHub(store, {
    auth,
    org,
    guards: createGuards({ port }),
    authorize: createAuthorize(store),
    recheckMs,
    checkTimeoutMs,
  });
  live = hub;
}

const origin = () => `http://127.0.0.1:${port}`;
const url = (canvas = 'cv') => `ws://127.0.0.1:${port}/api/canvases/${canvas}/live`;

interface Client {
  ws: WebSocket;
  msgs: ServerMessage[];
  frames: TextFrameData[];
  closed: Promise<number>;
  /** The close code and reason. */
  ended: Promise<{ code: number; reason: string }>;
}

/** Opens a socket (with an Origin, as a browser would) and collects what it receives. */
async function connect(headers: Record<string, string> = { Origin: origin() }, canvas = 'cv'): Promise<Client> {
  const ws = new WebSocket(url(canvas), { headers } as never);
  sockets.push(ws);
  const msgs: ServerMessage[] = [];
  const frames: TextFrameData[] = [];
  ws.binaryType = 'arraybuffer';
  ws.addEventListener('message', (e) => {
    if (typeof e.data === 'string') msgs.push(JSON.parse(e.data));
    else frames.push(decodeTextFrame(new Uint8Array(e.data as ArrayBuffer)) as TextFrameData);
  });
  const ended = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason })),
  );
  const closed = ended.then((e) => e.code);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('socket did not open')));
  });
  return { ws, msgs, frames, closed, ended };
}

async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = read();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const subscribe = (c: Client, boards = ['b1']) => c.ws.send(JSON.stringify({ t: 'subscribe', boards }));
const unsubscribe = (c: Client, boards = ['b1']) => c.ws.send(JSON.stringify({ t: 'unsubscribe', boards }));
/** A hello as the client sent it before sign-in was always on: the server ignores it. */
const hello = (c: Client, id: string, name = id) => {
  const actor: Actor = { kind: 'person', personId: id };
  c.ws.send(JSON.stringify({ t: 'hello', actor, name }));
};
/** Opens a socket under a session and subscribes to the board(s); there is no hello. */
async function signedIn(cookie: string, boards = ['b1']): Promise<Client> {
  const c = await connect({ Origin: origin(), Cookie: cookie });
  subscribe(c, boards);
  return c;
}
const pointerFrom = (c: Client, key: string) =>
  c.msgs.find(
    (m): m is Extract<ServerMessage, { t: 'pointers' }> => m.t === 'pointers' && m.moved.some((p) => p.key === key),
  );

/** The status of an upgrade request that was refused. */
async function refusal(headers: Record<string, string>, path = '/api/canvases/cv/live'): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      ...headers,
    },
  });
  return res.status;
}

const userOf = (role: Role): User => ({
  id: `u-${role}`,
  issuer: ISSUER,
  subject: `sub-${role}`,
  email: null,
  name: `${role} Person`,
  role,
  disabled: false,
  createdAt: NOW,
  lastLoginAt: NOW,
});
async function cookieFor(user: User): Promise<string> {
  await backend.accounts.putUser(user);
  await giveRole(store, user.id, user.role === 'admin' ? 'superadmin' : user.role, 'cv');
  return sessionOf(user);
}
/** A session for a stored user, whatever role they have. */
const sessionOf = async (user: User) =>
  `sab_session=${await createSessions(backend.accounts, () => clockNow).start(user.id)}`;
/** Another user of that stage-2 role, by name. */
const another = (role: Role, name: string): User => ({
  ...userOf(role),
  id: `u-${name}`,
  subject: `sub-${name}`,
  name,
});
const STAMP = { at: NOW, actor: { kind: 'person', personId: 'u-admin' } as const };
/**
 * Opens a socket signed in as a member who edits the boards of canvas `cv`, stored under `id`, without subscribing.
 * The id is who the socket is, in presence keys (`person:<id>`) and on the change log.
 */
async function as(id: string, name = id, canvas = 'cv'): Promise<Client> {
  const user: User = { ...userOf('editor'), id, subject: `sub-${id}`, name };
  await backend.accounts.putUser(user);
  await giveRole(store, id, 'editor', 'cv');
  return connect({ Origin: origin(), Cookie: await sessionOf(user) }, canvas);
}

const SEEDER: Actor = { kind: 'agent', agentId: 'seed', initiative: 'self' };
const createCard = (id = 'c1', title = 'One') =>
  store.apply('b1', { type: 'card.create', card: { id, laneId: 'l1', title } }, SEEDER);
const textOf = (cardId = 'c1') => store.get('b1').cards.find((c) => c.id === cardId);
const framesFor = (c: Client, kind: TextFrameData['kind'], field: TextField) =>
  c.frames.filter((f) => f.kind === kind && f.field === field);

/** A field as a client's document would hold it, from every update the server sent it. */
function textSeenBy(c: Client, field: TextField, cardId = 'c1'): string {
  const doc = new Y.Doc();
  for (const f of c.frames) {
    if (f.field !== field || f.cardId !== cardId) continue;
    if (f.kind === TextFrame.SyncUpdate || f.kind === TextFrame.Update) Y.applyUpdate(doc, f.payload);
  }
  return doc.getText('text').toString();
}

/** Joins a card as a browser would, and returns a typist for one field working from the server's document. */
async function openCard(c: Client, field: TextField, cardId = 'c1', boardId = 'b1') {
  c.ws.send(JSON.stringify({ t: 'text.join', b: boardId, cardId }));
  const seeds = () =>
    framesFor(c, TextFrame.SyncUpdate, field).filter((f) => f.boardId === boardId && f.cardId === cardId);
  await until(() => seeds().length > 0, 'the seed');
  const doc = new Y.Doc();
  for (const f of seeds()) Y.applyUpdate(doc, f.payload);
  return {
    doc,
    insert(at: number, s: string) {
      const before = Y.encodeStateVector(doc);
      doc.getText('text').insert(at, s);
      const payload = Y.encodeStateAsUpdate(doc, before);
      c.ws.send(encodeTextFrame({ kind: TextFrame.Update, field, boardId, cardId, payload }));
    },
  };
}

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  org?.close();
  await hub.close();
  void server.stop(true);
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('live socket', () => {
  beforeEach(() => start());

  test('a pointer reaches a second socket', async () => {
    const a = await as('a', 'Ann');
    const b = await as('b', 'Bo');
    subscribe(a);
    subscribe(b);
    await until(() => b.msgs.find((m) => m.t === 'welcome'), 'welcome');
    await until(() => a.msgs.some((m) => m.t === 'presence' && m.presence.length === 2), 'presence');
    a.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 5, dy: 6 } }));
    const frame = await until(() => pointerFrom(b, 'person:a'), 'a pointer frame');
    expect(frame.moved[0]).toMatchObject({ key: 'person:a', name: 'Ann', a: { laneId: 'l1', x: 5, dy: 6 } });
    expect(pointerFrom(a, 'person:a')).toBeUndefined();
  });

  test('text.join and text.leave put a connection on a card in presence, and only a card of the board', async () => {
    await store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'l1', title: 'One' } },
      { kind: 'agent', agentId: 'seed', initiative: 'self' },
    );
    const a = await as('a', 'Ann');
    const b = await as('b', 'Bo');
    subscribe(a);
    subscribe(b);
    await until(() => b.msgs.find((m) => m.t === 'welcome'), 'welcome');
    const cardsOf = (c: Client, key: string) =>
      c.msgs
        .filter((m): m is Extract<ServerMessage, { t: 'presence' }> => m.t === 'presence')
        .at(-1)
        ?.presence.find((p) => p.key === key)?.cardIds;
    await new Promise((r) => setTimeout(r, 300)); // past the join announcements
    a.ws.send(JSON.stringify({ t: 'text.join', b: 'b1', cardId: 'nope' }));
    a.ws.send(JSON.stringify({ t: 'text.join', b: 'b1', cardId: 'c1' }));
    await until(() => cardsOf(b, 'person:a')?.join() === 'c1', 'a on c1');
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    await until(() => cardsOf(b, 'person:a')?.length === 0, 'a off c1');
  });

  test('a pointer on a lane that is not on the board is ignored, not relayed', async () => {
    const a = await as('a');
    const b = await as('b');
    subscribe(a);
    subscribe(b);
    await until(() => b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    a.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'nope', x: 1, dy: 1 } }));
    await new Promise((r) => setTimeout(r, 250));
    expect(b.msgs.some((m) => m.t === 'pointers')).toBe(false);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a JSON message over 16 KiB closes that connection only', async () => {
    const a = await as('a');
    const b = await as('b');
    subscribe(a);
    subscribe(b);
    await until(() => b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    a.ws.send(JSON.stringify({ t: 'pointerGone', b: 'b1', pad: 'x'.repeat(17 * 1024) }));
    await a.closed;
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a recovery may be larger than other JSON, and answers whoever sent it', async () => {
    await createCard();
    const a = await as('a');
    subscribe(a);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await openCard(a, 'description');
    const text = 'x'.repeat(40_000);
    a.ws.send(JSON.stringify({ t: 'text.recover', b: 'b1', cardId: 'c1', field: 'description', text }));
    const answer = await until(() => a.msgs.find((m) => m.t === 'text.recovered'), 'the answer');
    expect(answer).toEqual({ t: 'text.recovered', b: 'b1', cardId: 'c1', field: 'description', restored: true });
    await until(() => textOf()?.description === text, 'the save');
    await until(() => a.msgs.find((m) => m.t === 'text.saved'), 'hearing of the save');
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('over 16 KiB only what starts as a recovery is read, and it counts against the byte budget', async () => {
    const a = await as('a');
    subscribe(a);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    a.ws.send(
      JSON.stringify({
        pad: 'x'.repeat(17 * 1024),
        t: 'text.recover',
        b: 'b1',
        cardId: 'c1',
        field: 'title',
        text: '',
      }),
    );
    await a.closed;

    // Written to start like one, and ending up as something else.
    const b = await as('b');
    subscribe(b);
    await until(() => b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    b.ws.send(`{"t":"text.recover","pad":"${'x'.repeat(17 * 1024)}","t":"pointerGone"}`);
    await b.closed;

    const c = await as('c');
    subscribe(c);
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const big = JSON.stringify({
      t: 'text.recover',
      b: 'b1',
      cardId: 'nope',
      field: 'title',
      text: 'x'.repeat(1_000_000),
    });
    for (let i = 0; i < 21; i++) c.ws.send(big);
    await c.closed;
  });

  test('a recovery for a card not in the session is answered, and restores nothing', async () => {
    const a = await as('a');
    subscribe(a);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    a.ws.send(JSON.stringify({ t: 'text.recover', b: 'b1', cardId: 'nope', field: 'title', text: 'x' }));
    const answer = await until(() => a.msgs.find((m) => m.t === 'text.recovered'), 'the answer');
    expect(answer).toEqual({ t: 'text.recovered', b: 'b1', cardId: 'nope', field: 'title', restored: false });
  });

  test('a ping is answered with a pong, whoever sends it', async () => {
    const a = await as('a');
    a.ws.send(JSON.stringify({ t: 'ping' }));
    await until(() => a.msgs.find((m) => m.t === 'pong'), 'the pong');
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a foreign Origin is refused on upgrade', async () => {
    expect(await refusal({ Origin: 'https://evil.example.com' })).toBe(403);
  });

  test('a foreign Host is refused on upgrade', async () => {
    expect(await refusal({ Host: 'evil.example.com', Origin: origin() })).toBe(403);
  });

  test('a malformed frame closes that connection only', async () => {
    const a = await as('a');
    const b = await as('b');
    const c = await as('c');
    for (const x of [a, b, c]) subscribe(x);
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    b.ws.send('this is not json');
    await b.closed;
    a.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 1, dy: 1 } }));
    await until(() => pointerFrom(c, 'person:a'), 'a pointer frame');
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a frame over MAX_FRAME_BYTES closes that connection only', async () => {
    const a = await as('a');
    const b = await as('b');
    subscribe(a);
    subscribe(b);
    await until(() => b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    a.ws.send('x'.repeat(MAX_FRAME_BYTES + 10));
    await a.closed;
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('an unknown or deleted canvas is refused with 404, to an organisation admin too', async () => {
    const signed = { Origin: origin(), Cookie: await cookieFor(userOf('admin')) };
    expect(await refusal(signed, '/api/canvases/nope/live')).toBe(404);
    await store.canvases.create('gone', 'Gone', '', SEEDER);
    await store.canvases.apply('gone', { type: 'canvas.delete' }, SEEDER);
    expect(await refusal(signed, '/api/canvases/gone/live')).toBe(404);
    // Without a session nothing is said about the canvas.
    expect(await refusal({ Origin: origin() }, '/api/canvases/nope/live')).toBe(401);
  });

  test('a bad percent-encoding in the canvas id is a JSON 404', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/canvases/%E0%A4%A/live`, {
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', Origin: origin() },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'canvas not found' });
  });

  test('the frame limit is MAX_FRAME_BYTES', () => {
    expect(hub.websocket.maxPayloadLength).toBe(MAX_FRAME_BYTES);
  });

  test('a URL that is not a live URL falls through', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/boards/b1`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('not live');
  });

  test('the board socket URL is gone', async () => {
    expect(await refusal({ Origin: origin() }, '/api/boards/b1/live')).toBe(404);
    const res = await fetch(`http://127.0.0.1:${port}/api/boards/b1/live`);
    expect(await res.text()).toBe('not live');
  });

  test("one socket sees two boards' pointers apart", async () => {
    const watcher = await as('w', 'Wes');
    const peer = await as('p', 'Pat');
    subscribe(watcher, ['b1', 'b2']);
    subscribe(peer, ['b1']);
    await until(() => watcher.msgs.filter((m) => m.t === 'welcome').length === 2, 'two welcomes');
    const welcomes = watcher.msgs.filter((m) => m.t === 'welcome');
    expect(welcomes.map((m) => m.b).sort()).toEqual(['b1', 'b2']);
    await until(() => peer.msgs.some((m) => m.t === 'welcome'), 'the peer welcome');
    peer.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 3, dy: 4 } }));
    const frame = await until(() => pointerFrom(watcher, 'person:p'), 'the peer pointer');
    expect(frame).toMatchObject({ t: 'pointers', b: 'b1' });
    await new Promise((r) => setTimeout(r, 150));
    expect(watcher.msgs.some((m) => m.t === 'pointers' && m.b === 'b2')).toBe(false);
    // Presence is per board too: the peer is on b1 only.
    const presenceOn = (b: string) =>
      watcher.msgs
        .filter((m): m is Extract<ServerMessage, { t: 'presence' }> => m.t === 'presence' && m.b === b)
        .at(-1);
    await until(() => presenceOn('b1')?.presence.some((p) => p.key === 'person:p'), 'the peer on b1');
    expect(hub.presenceOf('b2').map((p) => p.key)).toEqual(['person:w']);
  });

  test('board changes and canvas changes arrive on the socket', async () => {
    const a = await as('a', 'Ann');
    subscribe(a, ['b1']);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const { change } = await createCard('c9');
    const seen = await until(() => a.msgs.find((m) => m.t === 'change'), 'the board change');
    expect(seen).toMatchObject({ t: 'change', b: 'b1', change: { seq: change.seq } });
    // Changes to a board it didn't subscribe to don't come.
    await store.apply('b2', { type: 'card.create', card: { id: 'x', laneId: 'l1', title: 'X' } }, SEEDER);
    await store.canvases.apply('cv', { type: 'canvas.placeBoard', boardId: 'b1', x: 0, y: 0 }, SEEDER);
    const placed = await until(() => a.msgs.find((m) => m.t === 'canvas.change'), 'the canvas change');
    expect(placed).toMatchObject({
      t: 'canvas.change',
      change: { command: { type: 'canvas.placeBoard', boardId: 'b1' } },
    });
    expect(a.msgs.filter((m) => m.t === 'change').map((m) => m.t === 'change' && m.b)).toEqual(['b1']);
  });

  test('a canvas change on another canvas does not arrive', async () => {
    await store.canvases.create('other', 'Other', '', SEEDER);
    const a = await as('a');
    subscribe(a);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await store.canvases.apply('other', { type: 'canvas.update', patch: { name: 'Renamed' } }, SEEDER);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.msgs.some((m) => m.t === 'canvas.change')).toBe(false);
  });

  test('deleting the canvas closes its sockets with 4403', async () => {
    await store.canvases.create('doomed', 'Doomed', '', SEEDER);
    await cookieFor(userOf('admin')); // an organisation admin reads every canvas
    const a = await connect({ Origin: origin(), Cookie: await sessionOf(userOf('admin')) }, 'doomed');
    await store.canvases.apply('doomed', { type: 'canvas.delete' }, SEEDER);
    expect(await a.closed).toBe(4403);
  });

  test("unsubscribe stops a board's messages and leaves its room", async () => {
    const a = await as('a', 'Ann');
    const b = await as('b', 'Bo');
    subscribe(a, ['b1']);
    subscribe(b, ['b1']);
    await until(() => hub.presenceOf('b1').length === 2, 'both on b1');
    unsubscribe(a);
    await until(() => hub.presenceOf('b1').length === 1, 'a gone from b1');
    expect(hub.presenceOf('b1').map((p) => p.key)).toEqual(['person:b']);
    await until(
      () => b.msgs.some((m) => m.t === 'presence' && m.b === 'b1' && m.presence.every((p) => p.key !== 'person:a')),
      'b hearing a left',
    );
    const count = a.msgs.length;
    b.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 1, dy: 1 } }));
    await createCard('c8');
    await new Promise((r) => setTimeout(r, 150));
    expect(a.msgs.slice(count)).toEqual([]);
    // Messages for a board it left are ignored, and the socket stays open.
    a.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 1, dy: 1 } }));
    await new Promise((r) => setTimeout(r, 150));
    expect(pointerFrom(b, 'person:a')).toBeUndefined();
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('denied: a board of another canvas, an unknown board, and the 65th board', async () => {
    const a = await as('a', 'Ann');
    subscribe(a, ['elsewhere', 'nope']);
    const denied = await until(() => {
      const d = a.msgs.filter((m) => m.t === 'denied');
      return d.length === 2 && d;
    }, 'two denials');
    expect(denied.map((m) => m.t === 'denied' && m.b).sort()).toEqual(['elsewhere', 'nope']);
    expect(a.msgs.some((m) => m.t === 'welcome')).toBe(false);
    expect(hub.presenceOf('elsewhere')).toEqual([]);

    const ids = Array.from({ length: 64 }, (_, i) => `m${i}`);
    for (const id of ids) await store.create(id, 'Board', { canvasId: 'cv' });
    const many = await as('m', 'Many');
    subscribe(many, ids.slice(0, 63));
    subscribe(many, ['b1', ids[63] as string]);
    await until(() => many.msgs.filter((m) => m.t === 'welcome').length === 64, '64 welcomes');
    const last = await until(() => many.msgs.find((m) => m.t === 'denied'), 'the 65th denied');
    expect(last).toMatchObject({ t: 'denied', b: ids[63] });
    expect(many.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a reconnect starts with no subscriptions', async () => {
    const peer = await as('p');
    subscribe(peer);
    const first = await as('a');
    subscribe(first);
    await until(() => first.msgs.some((m) => m.t === 'welcome'), 'welcome');
    first.ws.close();
    await first.closed;
    const again = await as('a');
    hello(again, 'a');
    peer.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 1, dy: 1 } }));
    await new Promise((r) => setTimeout(r, 200));
    expect(again.msgs.some((m) => m.t === 'pointers' || m.t === 'welcome')).toBe(false);
    subscribe(again);
    peer.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 2, dy: 1 } }));
    await until(() => pointerFrom(again, 'person:p'), 'the pointer once subscribed');
  });
});

describe('shared text', () => {
  beforeEach(() => start());

  const person = async (id: string, boards = ['b1']) => {
    const c = await as(id);
    subscribe(c, boards);
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    return c;
  };

  test('a text.join for an unknown card is refused: the card is reported closed, no session opens', async () => {
    const a = await person('a');
    a.ws.send(JSON.stringify({ t: 'text.join', b: 'b1', cardId: 'nope' }));
    const closed = await until(() => a.msgs.find((m) => m.t === 'text.closed'), 'text.closed');
    expect(closed).toEqual({ t: 'text.closed', b: 'b1', cardId: 'nope', reason: 'deleted', by: '' });
    expect(a.msgs.some((m) => m.t === 'text.joined')).toBe(false);
    expect(a.frames).toEqual([]);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a card id that fits MAX_ID_LENGTH but not a frame is refused, and nothing throws', async () => {
    const id = '\u00e9'.repeat(200); // 200 UTF-16 units, 400 bytes
    await createCard(id);
    const a = await person('a');
    a.ws.send(JSON.stringify({ t: 'text.join', b: 'b1', cardId: id }));
    await until(() => a.msgs.some((m) => m.t === 'text.error'), 'text.error');
    expect(a.msgs.some((m) => m.t === 'text.joined')).toBe(false);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    await createCard('c2');
    await openCard(a, 'title', 'c2');
  });

  test('typing merges between two people, is acknowledged, and saves as plain text on leaving', async () => {
    await createCard();
    const a = await person('a');
    const b = await person('b');
    const typist = await openCard(a, 'description');
    await openCard(b, 'description');
    typist.insert(0, 'hello');
    await until(() => framesFor(a, TextFrame.Ack, 'description').length === 1, 'the ack');
    expect(decodeAck(framesFor(a, TextFrame.Ack, 'description')[0]?.payload as Uint8Array)).toBe(1);
    await until(() => framesFor(b, TextFrame.Update, 'description').length === 1, 'the relay');
    expect(textOf()?.description).toBe(''); // not per keystroke
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    await until(() => textOf()?.description === 'hello', 'the save');
    const entry = store.changes('b1').at(-1);
    expect(entry?.command).toEqual({ type: 'card.update', cardId: 'c1', patch: { description: 'hello' } });
    expect(entry?.actor).toEqual({ kind: 'person', personId: 'a' });
    expect(entry?.via).toBe('shared-text');
    expect(entry && 'coEditors' in entry).toBe(false);
  });

  test('text frames for one card on two boards stay apart', async () => {
    await createCard();
    await store.apply('b2', { type: 'card.create', card: { id: 'c1', laneId: 'l1', title: 'Two' } }, SEEDER);
    const a = await person('a', ['b1', 'b2']);
    await until(() => a.msgs.filter((m) => m.t === 'welcome').length === 2, 'both welcomes');
    const typist = await openCard(a, 'title', 'c1', 'b1');
    await openCard(a, 'title', 'c1', 'b2');
    expect(a.msgs.filter((m) => m.t === 'text.joined').map((m) => m.t === 'text.joined' && m.b)).toEqual(['b1', 'b2']);
    typist.insert(0, 'x');
    await until(() => framesFor(a, TextFrame.Ack, 'title').length === 1, 'the ack');
    expect(framesFor(a, TextFrame.Ack, 'title')[0]?.boardId).toBe('b1');
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b2', cardId: 'c1' }));
    await until(() => textOf()?.title === 'xOne', 'the save on b1');
    await new Promise((r) => setTimeout(r, 50));
    expect(store.get('b2').cards.find((c) => c.id === 'c1')?.title).toBe('Two');
    expect(store.changes('b2').some((e) => e.via === 'shared-text')).toBe(false);
  });

  test('unsubscribing from a board leaves its text sessions after the queue, and saves what was typed', async () => {
    await createCard();
    const a = await person('a');
    const typist = await openCard(a, 'title');
    typist.insert(0, 'Late ');
    unsubscribe(a);
    await until(() => textOf()?.title === 'Late One', 'the save');
    expect(hub.presenceOf('b1').some((p) => p.key === 'person:a')).toBe(false);
  });

  test('a socket closing mid-session saves what it typed', async () => {
    await createCard();
    const a = await person('a');
    const typist = await openCard(a, 'title');
    typist.insert(0, 'New ');
    await until(() => framesFor(a, TextFrame.Ack, 'title').length === 1, 'the ack');
    a.ws.close();
    await until(() => textOf()?.title === 'New One', 'the save');
  });

  test('two typists: last is the actor, the other a co-editor on the entry', async () => {
    await createCard();
    const a = await person('a');
    const b = await person('b');
    const ta = await openCard(a, 'description');
    const tb = await openCard(b, 'description');
    ta.insert(0, 'x');
    await until(() => framesFor(a, TextFrame.Ack, 'description').length === 1, 'the first ack');
    tb.insert(0, 'y');
    await until(() => framesFor(b, TextFrame.Ack, 'description').length === 1, 'the second ack');
    b.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    await until(() => textOf()?.description.length === 2, 'the save');
    const entry = store.changes('b1').at(-1);
    expect(entry?.actor).toEqual({ kind: 'person', personId: 'b' });
    expect(entry?.coEditors).toEqual([{ kind: 'person', personId: 'a' }]);
  });

  test('a write from outside reaches the document, however it was made', async () => {
    await createCard();
    const a = await person('a');
    const typist = await openCard(a, 'title');
    await store.apply(
      'b1',
      { type: 'batch', commands: [{ type: 'card.update', cardId: 'c1', patch: { title: 'Agent' } }] },
      SEEDER,
    );
    await until(() => framesFor(a, TextFrame.Update, 'title').length === 1, 'the merge');
    Y.applyUpdate(typist.doc, framesFor(a, TextFrame.Update, 'title')[0]?.payload as Uint8Array);
    expect(typist.doc.getText('text').toString()).toBe('Agent');
  });

  test('a save does not echo back to the people in the card as an edit', async () => {
    await createCard();
    const a = await person('a');
    const b = await person('b');
    const typist = await openCard(a, 'title');
    await openCard(b, 'title');
    typist.insert(0, 'x');
    await until(() => framesFor(b, TextFrame.Update, 'title').length === 1, 'the relay');
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    await until(() => textOf()?.title === 'xOne', 'the save');
    await new Promise((r) => setTimeout(r, 50));
    expect(framesFor(b, TextFrame.Update, 'title')).toHaveLength(1);
  });

  test('card.delete sends text.closed with who did it, and drops them from the card in presence', async () => {
    await createCard();
    await store.apply(
      'b1',
      { type: 'config.update', patch: { people: [{ id: 'd', name: 'Dee', initials: 'D' }] } },
      SEEDER,
    );
    const a = await person('a');
    await openCard(a, 'title');
    await store.apply('b1', { type: 'card.delete', cardId: 'c1' }, { kind: 'person', personId: 'd' });
    const closed = await until(() => a.msgs.find((m) => m.t === 'text.closed'), 'text.closed');
    expect(closed).toEqual({ t: 'text.closed', b: 'b1', cardId: 'c1', reason: 'deleted', by: 'Dee' });
    expect(hub.presenceOf('b1').find((p) => p.key === 'person:a')?.cardIds).toEqual([]);
  });

  test('an agent that deletes is named as the board names it', async () => {
    await createCard();
    await store.apply(
      'b1',
      { type: 'config.update', patch: { agents: [...store.get('b1').agents, { id: 'bot', name: 'Robot' }] } },
      SEEDER,
    );
    const a = await person('a');
    await openCard(a, 'title');
    await store.apply(
      'b1',
      { type: 'card.delete', cardId: 'c1' },
      { kind: 'agent', agentId: 'bot', initiative: 'self' },
    );
    const closed = await until(() => a.msgs.find((m) => m.t === 'text.closed'), 'text.closed');
    expect(closed).toMatchObject({ by: 'Robot' });
  });

  test('live.close() saves dirty text before the store closes, in the order main.ts stops them', async () => {
    await createCard();
    const a = await person('a');
    const typist = await openCard(a, 'description');
    typist.insert(0, 'kept');
    await until(() => framesFor(a, TextFrame.Ack, 'description').length === 1, 'the ack');
    await hub.close();
    await store.close();
    const reopened = await BoardStore.open(new FileBackend(dir));
    expect(reopened.get('b1').cards[0]?.description).toBe('kept');
    await reopened.close();
    await a.closed; // sent as 1001; Bun's client reports that as 1000
  });

  test('a save that fails at live.close() does not hang it, and nothing is attempted after', async () => {
    await createCard();
    const a = await person('a');
    const typist = await openCard(a, 'description');
    typist.insert(0, 'x');
    await until(() => framesFor(a, TextFrame.Ack, 'description').length === 1, 'the ack');
    const realApply = store.apply.bind(store);
    let attempts = 0;
    store.apply = (async () => {
      attempts++;
      throw new Error('storage down');
    }) as typeof store.apply;
    const quiet = console.error;
    console.error = () => {};
    const errors: unknown[][] = [];
    console.error = (...args: unknown[]) => void errors.push(args);
    await hub.close();
    const after = attempts;
    expect(after).toBe(3);
    expect(errors.some((e) => String(e[0]).includes('card "c1"') && String(e[0]).includes('shutdown'))).toBe(true);
    await new Promise((r) => setTimeout(r, 1200)); // past the first retry
    expect(attempts).toBe(after);
    console.error = quiet;
    store.apply = realApply;
  });

  test('binary frames beyond 20 MB in a minute close that socket with 1008', async () => {
    const a = await person('a');
    const b = await person('b');
    const warn = console.warn;
    console.warn = () => {};
    const big = encodeTextFrame({
      kind: TextFrame.Update,
      field: 'title',
      boardId: 'b1',
      cardId: 'not-joined',
      payload: new Uint8Array(1_000_000),
    });
    for (let i = 0; i < 22; i++) a.ws.send(big);
    expect(await a.closed).toBe(1008);
    console.warn = warn;
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('close stops listening to the store', async () => {
    const listeners = (store as unknown as { everyBoard: Set<unknown> }).everyBoard;
    const before = listeners.size;
    await hub.close();
    expect(listeners.size).toBe(before - 3);
  });

  test('a malformed binary frame or Yjs update closes that connection only', async () => {
    await createCard();
    const a = await person('a');
    const b = await person('b');
    const c = await person('c');
    await openCard(a, 'title');
    await openCard(b, 'title');
    a.ws.send(new Uint8Array([9, 9, 9]));
    expect(await a.closed).toBe(1008);
    b.ws.send(
      encodeTextFrame({
        kind: TextFrame.Update,
        field: 'title',
        boardId: 'b1',
        cardId: 'c1',
        payload: new Uint8Array([255, 255, 255]),
      }),
    );
    expect(await b.closed).toBe(1008);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    const typist = await openCard(c, 'title');
    typist.insert(0, 'still ');
    await until(() => framesFor(c, TextFrame.Ack, 'title').length === 1, 'the ack');
  });

  test('frames before subscribing or for a card not joined are ignored', async () => {
    await createCard();
    const a = await as('a');
    const payload = Y.encodeStateAsUpdate(new Y.Doc());
    a.ws.send(encodeTextFrame({ kind: TextFrame.Update, field: 'title', boardId: 'b1', cardId: 'c1', payload }));
    subscribe(a);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    a.ws.send(encodeTextFrame({ kind: TextFrame.Update, field: 'title', boardId: 'b1', cardId: 'c1', payload }));
    await new Promise((r) => setTimeout(r, 50));
    expect(a.frames).toEqual([]);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe('live socket: sessions and roles', () => {
  beforeEach(() => start());

  test('a viewer sees typing and is refused', async () => {
    await createCard();
    const editor = userOf('editor');
    const viewerCookie = await cookieFor(userOf('viewer'));
    const editorCookie = await cookieFor(editor);
    const e = await signedIn(editorCookie);
    const v = await signedIn(viewerCookie);
    await until(() => v.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const te = await openCard(e, 'description');
    const tv = await openCard(v, 'description');

    te.insert(0, 'typed');
    await until(() => framesFor(v, TextFrame.Update, 'description').length === 1, 'the relay');
    await until(() => framesFor(e, TextFrame.Ack, 'description').length === 1, 'the ack');

    tv.insert(0, 'nope');
    await until(() => v.msgs.some((m) => m.t === 'text.error'), 'the refusal');
    expect(framesFor(v, TextFrame.Ack, 'description')).toEqual([]);
    expect(framesFor(e, TextFrame.Update, 'description')).toEqual([]);
  });

  test('the upgrade answers 404 for a canvas that is not there; everyone signed in reads the others (R16)', async () => {
    const stranger = another('editor', 'stranger');
    await backend.accounts.putUser(stranger);
    // A member with no list entry anywhere opens the canvas.
    const c = await signedIn(await sessionOf(stranger));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    c.ws.close();
    await c.closed;
    await until(() => (hub as unknown as { signedIn: Set<unknown> }).signedIn.size === 0, 'the close');
    const res = await fetch(`http://127.0.0.1:${port}/api/canvases/nope/live`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        Origin: origin(),
        Cookie: await sessionOf(stranger),
      },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'canvas "nope" not found' });
    // Nothing tracks a socket that never opened.
    expect((hub as unknown as { signedIn: Set<unknown> }).signedIn.size).toBe(0);
  });

  test('a viewer subscribes, points and shows in presence', async () => {
    const editor = await signedIn(await cookieFor(userOf('editor')));
    const viewer = await signedIn(await cookieFor(userOf('viewer')));
    await until(() => viewer.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await until(() => editor.msgs.some((m) => m.t === 'welcome'), 'welcome');
    expect(viewer.msgs.some((m) => m.t === 'denied')).toBe(false);
    viewer.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 10, dy: 5 } }));
    await until(() => pointerFrom(editor, 'person:u-viewer'), 'the viewer pointer');
    expect(hub.presenceOf('b1').map((p) => p.key)).toContain('person:u-viewer');
  });

  test('losing the canvas closes the socket with 4403 access removed: a user disabled, read again', async () => {
    const viewer = userOf('viewer');
    const c = await signedIn(await cookieFor(viewer));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await backend.accounts.changeAccess(viewer.id, { disabled: true }, STAMP);
    auth?.connections.refresh(viewer.id);
    expect(await c.ended).toEqual({ code: 4403, reason: 'access removed' });
  });

  test("a change of a board's access, or of the canvas admins, tells every socket on the canvas", async () => {
    const editor = userOf('editor');
    const c = await signedIn(await cookieFor(editor), []);
    const other = await signedIn(await cookieFor(another('editor', 'other')), []);
    await until(() => c.ws.readyState === WebSocket.OPEN && other.ws.readyState === WebSocket.OPEN, 'open');
    const accessCount = (x: Client) => x.msgs.filter((m) => m.t === 'access').length;
    // Neither is subscribed to b1, and both hear it.
    await store.apply('b1', { type: 'board.addAdmin', userId: 'u-other' }, SEEDER);
    await until(() => accessCount(c) === 1 && accessCount(other) === 1, 'the access messages');
    await store.apply('b2', { type: 'board.setEditing', editing: 'named' }, SEEDER);
    await until(() => accessCount(c) === 2, 'the second access message');
    await store.canvases.apply('cv', { type: 'canvas.addAdmin', userId: editor.id }, SEEDER);
    await until(() => accessCount(c) === 3 && accessCount(other) === 3, 'the canvas admins');
    // A board on another canvas tells nobody here; nor does a card.
    await store.apply('elsewhere', { type: 'board.addAdmin', userId: 'u-other' }, SEEDER);
    await store.apply('b1', { type: 'card.create', card: { id: 'cx', laneId: 'l1', title: 'X' } }, SEEDER);
    await new Promise((r) => setTimeout(r, 50));
    expect([accessCount(c), accessCount(other)]).toEqual([3, 3]);
  });

  test('a text update after a demotion is not merged', async () => {
    await createCard();
    const editor = userOf('editor');
    const e = await signedIn(await cookieFor(editor));
    const other = await signedIn(await cookieFor(another('editor', 'other')));
    await until(() => e.msgs.some((m) => m.t === 'welcome') && other.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const te = await openCard(e, 'description');
    await openCard(other, 'description');
    te.insert(0, 'typed');
    await until(() => framesFor(e, TextFrame.Ack, 'description').length === 1, 'the ack');
    await until(() => textSeenBy(other, 'description') === 'typed', 'the relay');
    // The board is restricted to its named editors, who don't include them: only the board's role drops.
    await store.apply('b1', { type: 'board.addAdmin', userId: 'u-other' }, SEEDER);
    await store.apply('b1', { type: 'board.setEditing', editing: 'named' }, SEEDER);
    te.insert(0, 'more ');
    const refusal = await until(() => e.msgs.find((m) => m.t === 'text.error'), 'the refusal');
    expect(refusal).toMatchObject({ message: 'You can view this board but not edit it' });
    expect(framesFor(e, TextFrame.Ack, 'description')).toHaveLength(1);
    expect(framesFor(other, TextFrame.Update, 'description')).toHaveLength(1);
    const sessions = (hub as unknown as { sessions: Map<string, { connections: string[] }> }).sessions;
    expect(sessions.get('b1/c1')?.connections).toHaveLength(2);
    expect(e.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('text merged from someone who then lost the canvas is put back, not saved, and the card is told', async () => {
    await createCard();
    const editor = userOf('editor'); // disabled, and read again: no role left
    const e = await signedIn(await cookieFor(editor));
    const other = await signedIn(await cookieFor(another('editor', 'other')));
    await until(() => e.msgs.some((m) => m.t === 'welcome') && other.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const te = await openCard(e, 'description');
    await openCard(other, 'description');
    te.insert(0, 'typed');
    await until(() => textSeenBy(other, 'description') === 'typed', 'the relay');
    // Closing the socket leaves the card, which saves at once: as the editor, who no longer may.
    await backend.accounts.changeAccess(editor.id, { disabled: true }, STAMP);
    auth?.connections.refresh(editor.id);
    expect(await e.ended).toEqual({ code: 4403, reason: 'access removed' });
    const told = await until(() => other.msgs.find((m) => m.t === 'text.error'), 'the message');
    expect(told).toMatchObject({
      field: 'description',
      message: 'Not saved: editor Person can no longer edit this board',
    });
    await until(() => textSeenBy(other, 'description') === '', 'the field back');
    expect(textOf()?.description).toBe('');
    expect(store.changes('b1').some((c) => c.via === 'shared-text')).toBe(false);
  });

  test('a flag change pushes access', async () => {
    const editor = userOf('editor');
    const c = await signedIn(await cookieFor(editor));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await backend.accounts.changeAccess(editor.id, { orgAdmin: true }, STAMP);
    auth?.connections.refresh(editor.id);
    await until(() => c.msgs.find((m) => m.t === 'access'), 'the access message');
    expect(c.msgs.filter((m) => m.t === 'access')).toEqual([{ t: 'access', orgAdmin: true }]);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('an override starting and ending pushes access to that user only', async () => {
    const editor = userOf('editor');
    const cookie = await cookieFor(editor);
    // Only an organisation admin may start one: the start reads the account in its turn.
    expect((await backend.accounts.changeAccess(editor.id, { orgAdmin: true }, STAMP)).outcome).toBe('applied');
    const c = await signedIn(cookie);
    const other = await signedIn(await cookieFor(another('editor', 'bystander')));
    await until(() => c.msgs.some((m) => m.t === 'welcome') && other.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await org?.startOverride(editor, 'drill');
    await until(() => c.msgs.find((m) => m.t === 'access'), 'the access message');
    await org?.stopOverride(editor);
    await until(() => c.msgs.filter((m) => m.t === 'access').length === 2, 'the second access message');
    expect(other.msgs.some((m) => m.t === 'access')).toBe(false);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a kind change pushes access both ways, and a viewer kind refuses the next write', async () => {
    await createCard();
    const editor = userOf('editor');
    const c = await signedIn(await cookieFor(editor));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(c, 'description');
    expect((await backend.accounts.setKind(editor.id, 'viewer', STAMP)).outcome).toBe('applied');
    auth?.connections.refresh(editor.id);
    await until(() => c.msgs.find((m) => m.t === 'access'), 'the access message');
    expect(c.msgs.filter((m) => m.t === 'access')).toEqual([{ t: 'access', orgAdmin: false }]);
    typist.insert(0, 'nope');
    await until(() => c.msgs.some((m) => m.t === 'text.error'), 'the refusal');
    expect(framesFor(c, TextFrame.Ack, 'description')).toEqual([]);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);

    expect((await backend.accounts.setKind(editor.id, 'member', STAMP)).outcome).toBe('applied');
    auth?.connections.refresh(editor.id);
    await until(() => c.msgs.filter((m) => m.t === 'access').length === 2, 'the second access message');
  });

  test('a demoted organisation admin keeps the socket, which is told (everyone reads, R16)', async () => {
    await cookieFor(another('admin', 'keeper')); // so the flag isn't the last one
    const admin = userOf('admin');
    const c = await signedIn(await cookieFor(admin));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    expect((await backend.accounts.changeAccess(admin.id, { orgAdmin: false }, STAMP)).outcome).toBe('applied');
    auth?.connections.refresh(admin.id);
    await until(() => c.msgs.find((m) => m.t === 'access'), 'the access message');
    expect(c.msgs.filter((m) => m.t === 'access')).toEqual([{ t: 'access', orgAdmin: false }]);
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('the recheck reads the user again: a user disabled elsewhere loses the socket', async () => {
    const editor = userOf('editor');
    const c = await signedIn(await cookieFor(editor));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await backend.accounts.changeAccess(editor.id, { disabled: true }, STAMP);
    // The recheck finds the session no longer signs anyone in.
    expect(await c.ended).toEqual({ code: 1008, reason: 'signed out' });
  });

  test('a save goes on record as the user, who joins the roster', async () => {
    await createCard();
    const user = userOf('editor');
    const a = await signedIn(await cookieFor(user));
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'title');
    typist.insert(0, 'x');
    await until(() => framesFor(a, TextFrame.Ack, 'title').length === 1, 'the ack');
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    await until(() => textOf()?.title === 'xOne', 'the save');
    const entry = store.changes('b1').at(-1);
    expect(entry?.principal).toBe(user.id);
    expect(entry?.via).toBe('shared-text');
    expect(store.get('b1').people.some((p) => p.id === user.id)).toBe(true);
  });

  test('a text.join queued across an unsubscribe and a new subscribe leaves no member behind', async () => {
    await createCard();
    await createCard('c2', 'Two');
    const a = await signedIn(await cookieFor(userOf('editor')));
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'title');
    const working = (hub as unknown as { working: Set<unknown> }).working;
    await until(() => working.size === 0, 'the join to finish');
    const getUser = backend.accounts.getUser.bind(backend.accounts);
    backend.accounts.getUser = async (id) => {
      await new Promise((r) => setTimeout(r, 50));
      return getUser(id);
    };
    typist.insert(0, 'x'); // a frame whose role check is slow: what follows waits behind it
    a.ws.send(JSON.stringify({ t: 'text.join', b: 'b1', cardId: 'c2' }));
    unsubscribe(a);
    subscribe(a);
    await until(() => a.msgs.filter((m) => m.t === 'welcome').length === 2, 'the new welcome');
    await until(() => working.size === 0, 'the queue to drain');
    a.ws.close();
    await a.closed;
    await until(() => working.size === 0, 'the leave to run');
    const sessions = (hub as unknown as { sessions: Map<string, { connections: string[] }> }).sessions;
    expect(sessions.get('b1/c2')?.connections ?? []).toEqual([]);
    expect(sessions.get('b1/c1')?.connections ?? []).toEqual([]);
  });

  test('a frame still having its role checked when live.close() starts is merged and saved', async () => {
    await createCard();
    const a = await signedIn(await cookieFor(userOf('editor')));
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'description');
    const working = (hub as unknown as { working: Set<unknown> }).working;
    await until(() => working.size === 0, 'the join to finish');
    const getUser = backend.accounts.getUser.bind(backend.accounts);
    backend.accounts.getUser = async (id) => {
      await new Promise((r) => setTimeout(r, 50));
      return getUser(id);
    };
    typist.insert(0, 'late');
    await until(() => working.size > 0, 'the frame to arrive');
    await hub.close();
    expect(textOf()?.description).toBe('late');
    expect(framesFor(a, TextFrame.Ack, 'description')).toHaveLength(1);
  });

  test('more than 1,000 queued frames close that socket with 1008, and what was queued still merges', async () => {
    await createCard();
    const a = await signedIn(await cookieFor(userOf('editor')));
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'description');
    const getUser = backend.accounts.getUser.bind(backend.accounts);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    backend.accounts.getUser = async (id) => {
      await gate;
      return getUser(id);
    };
    const warn = console.warn;
    console.warn = () => {};
    for (let i = 0; i < 1002; i++) typist.insert(0, 'x');
    expect(await a.closed).toBe(1008);
    console.warn = warn;
    release();
    await until(() => (textOf()?.description.length ?? 0) >= 1000, 'the queued frames to merge and save');
  });

  test('a connection without a principal may not write', async () => {
    const check = (
      hub as unknown as { writeCheck: (ws: unknown, boardId: string) => () => Promise<boolean> }
    ).writeCheck.bind(hub);
    expect(await check({ data: {} }, 'b1')()).toBe(false);
  });

  test('a save whose actor is no user is refused, and adds nobody to the roster', async () => {
    await createCard();
    const a = await signedIn(await cookieFor(userOf('editor')));
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'title');
    typist.insert(0, 'x');
    await until(() => framesFor(a, TextFrame.Ack, 'title').length === 1, 'the ack');
    backend.accounts.getUser = async () => null;
    const quiet = console.error;
    console.error = () => {};
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'b1', cardId: 'c1' }));
    await new Promise((r) => setTimeout(r, 50));
    console.error = quiet;
    expect(textOf()?.title).toBe('One');
    expect(store.get('b1').people.some((p) => p.id === 'u-editor')).toBe(false);
  });

  test('the caret carries the login name, whatever the client claims', async () => {
    await createCard();
    const a = await signedIn(await cookieFor(userOf('viewer')));
    const b = await signedIn(await cookieFor(userOf('editor')));
    await until(() => b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await openCard(a, 'title');
    await openCard(b, 'title');
    const doc = new Y.Doc();
    const claimed = new Awareness(doc);
    claimed.setLocalState({ user: { name: 'The Boss', color: '#ff0000' }, cursor: null });
    const payload = encodeAwarenessUpdate(claimed, [claimed.clientID]);
    a.ws.send(encodeTextFrame({ kind: TextFrame.Awareness, field: 'title', boardId: 'b1', cardId: 'c1', payload }));
    const frame = await until(() => framesFor(b, TextFrame.Awareness, 'title')[0], 'the relay');
    const seen = new Awareness(new Y.Doc());
    applyAwarenessUpdate(seen, frame.payload, 'test');
    expect(seen.getStates().get(claimed.clientID)).toMatchObject({ user: { name: 'viewer Person' } });
    claimed.destroy();
    seen.destroy();
  });

  test('a role check that fails closes that connection with 1011', async () => {
    await createCard();
    const a = await signedIn(await cookieFor(userOf('editor')));
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'title');
    backend.accounts.getUser = async () => {
      throw new Error('storage down');
    };
    typist.insert(0, 'x');
    expect(await a.closed).toBe(1011);
  });

  test('a missing Origin is refused', async () => {
    const cookie = await cookieFor(userOf('editor'));
    expect(await refusal({ Cookie: cookie })).toBe(403);
  });

  test('a foreign Origin is refused', async () => {
    const cookie = await cookieFor(userOf('editor'));
    expect(await refusal({ Cookie: cookie, Origin: 'https://evil.example.com' })).toBe(403);
  });

  test('no session is refused, and a personal token is refused', async () => {
    expect(await refusal({ Origin: origin() })).toBe(401);
    const user = userOf('admin');
    await cookieFor(user); // stores the user, enabled
    const { secret } = await createToken(backend.accounts, user.id, 'agent', () => clockNow);
    expect(
      (await auth?.authenticateToken(new Request('http://x/', { headers: { authorization: `Bearer ${secret}` } })))
        ?.user.id,
    ).toBe(user.id);
    expect(await refusal({ Origin: origin(), Authorization: `Bearer ${secret}` })).toBe(401);
  });

  test('a session that must first change its password is refused', async () => {
    const cookie = await cookieFor({ ...userOf('editor'), mustChangePassword: true });
    expect(await refusal({ Cookie: cookie, Origin: origin() })).toBe(403);
  });

  test('a session joins as that user, with no hello', async () => {
    const cookie = await cookieFor(userOf('viewer'));
    const a = await signedIn(cookie);
    const welcome = await until(() => a.msgs.find((m) => m.t === 'welcome'), 'welcome');
    expect(welcome.t === 'welcome' && welcome.presence).toEqual([
      { key: 'person:u-viewer', name: 'viewer Person', kind: 'person', cardIds: [] },
    ]);
  });

  test('hello is refused: the session decides who you are', async () => {
    const cookie = await cookieFor(userOf('editor'));
    const other = await cookieFor({ ...userOf('admin'), id: 'u-other', subject: 'sub-other', name: 'Other' });
    const a = await signedIn(cookie);
    const b = await signedIn(other);
    await until(() => b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    hello(a, 'someone-else', 'Impostor');
    a.ws.send(JSON.stringify({ t: 'pointer', b: 'b1', a: { laneId: 'l1', x: 1, dy: 1 } }));
    const frame = await until(() => pointerFrom(b, 'person:u-editor'), 'a pointer frame');
    expect(frame.moved[0]?.name).toBe('editor Person');
    expect(
      b.msgs.flatMap((m) => (m.t === 'presence' ? m.presence : [])).some((p) => p.key === 'person:someone-else'),
    ).toBe(false);
  });

  test('rechecks never extend a session, and the socket closes at the original expiry', async () => {
    const cookie = await cookieFor(userOf('editor'));
    const secret = cookie.replace('sab_session=', '');
    const stored = async () => (await backend.accounts.getSession(sha256(secret)))?.expiresAt;
    const original = await stored();
    const a = await signedIn(cookie);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    clockNow = '2026-11-01T09:00:00.000Z'; // hours later: a normal request would refresh the expiry now
    await new Promise((r) => setTimeout(r, 300)); // several rechecks
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    expect(await stored()).toBe(original);
    clockNow = '2026-12-05T00:00:00.000Z'; // past the original 30 days
    expect(await a.closed).toBe(1008);
    expect(await stored()).toBe(original);
  });

  test('three failed rechecks in a row close the socket with 1011', async () => {
    const cookie = await cookieFor(userOf('editor'));
    const a = await signedIn(cookie);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    let calls = 0;
    if (auth) {
      auth.isSessionLive = async () => {
        calls++;
        throw new Error('storage down');
      };
    }
    expect(await a.closed).toBe(1011);
    expect(calls).toBe(3);
  });

  test('two failed rechecks then a success keep the socket open', async () => {
    const cookie = await cookieFor(userOf('editor'));
    const a = await signedIn(cookie);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    let calls = 0;
    if (auth) {
      auth.isSessionLive = async () => {
        calls++;
        // fails on calls 1, 2, 4, 5: never three in a row
        if (calls % 3 !== 0) throw new Error('storage down');
        return true;
      };
    }
    await until(() => calls >= 8, 'eight rechecks');
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('a recheck that hangs times out and counts as a failure', async () => {
    const cookie = await cookieFor(userOf('editor'));
    const a = await signedIn(cookie);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    (hub as unknown as { opts: { checkTimeoutMs: number } }).opts.checkTimeoutMs = 20;
    if (auth) auth.isSessionLive = () => new Promise<boolean>(() => {});
    expect(await a.closed).toBe(1011);
  });

  test('a viewer restores nothing and leaves the way open for an editor', async () => {
    await createCard();
    const viewer = await signedIn(await cookieFor(userOf('viewer')));
    await until(() => viewer.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await openCard(viewer, 'description');
    const offer = { t: 'text.recover', b: 'b1', cardId: 'c1', field: 'description', text: 'x' };
    viewer.ws.send(JSON.stringify(offer));
    const answer = await until(() => viewer.msgs.find((m) => m.t === 'text.recovered'), 'the answer');
    expect(answer).toMatchObject({ restored: false, denied: true });
  });

  test('logging out closes the socket', async () => {
    const cookie = await cookieFor(userOf('editor'));
    const a = await signedIn(cookie);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await createSessions(backend.accounts, () => clockNow).end(cookie.replace('sab_session=', ''));
    expect(await a.closed).toBe(1008);
  });

  test('disabling a user closes their socket', async () => {
    const user = userOf('editor');
    const cookie = await cookieFor(user);
    const a = await signedIn(cookie);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    auth?.connections.closeUser(user.id);
    await a.closed;
  });
});

describe('live socket when a password changes', () => {
  // No recheck within the test: whatever closes, closes because it was told to.
  beforeEach(() => start(60_000));

  test("changing your own password closes the other session's socket at once, and leaves this one", async () => {
    const user = userOf('editor');
    const here = await cookieFor(user);
    const elsewhere = await sessionOf(user);
    const a = await signedIn(here);
    const b = await signedIn(elsewhere);
    await until(() => a.msgs.some((m) => m.t === 'welcome') && b.msgs.some((m) => m.t === 'welcome'), 'welcome');
    await auth?.endOtherSessions(user.id, new Request('https://board.example.com/', { headers: { cookie: here } }));
    expect(await b.closed).toBe(1008);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    expect(await auth?.isSessionLive(here)).toBe(true);
    expect(await auth?.isSessionLive(elsewhere)).toBe(false);
  });
});

describe('live socket with a board type', () => {
  beforeEach(async () => {
    await start(50, 10_000, stripRegistry);
    await store.create('strip', 'Strip', { canvasId: 'cv', type: 'test-strip' });
    await store.apply('strip', { type: 'lane.create', lane: { id: 'l1', title: 'Lane' } }, SEEDER);
    await store.apply('strip', { type: 'card.create', card: { id: 'c1', laneId: 'l1', title: 'One' } }, SEEDER);
  });

  // Characterisation: a shared-text save is a required `card.update`, so no type can refuse it; this proves it still lands.
  test('a shared-text save on a strip board lands', async () => {
    const a = await as('a');
    subscribe(a, ['strip']);
    await until(() => a.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const typist = await openCard(a, 'title', 'c1', 'strip');
    typist.insert(0, 'x');
    await until(() => framesFor(a, TextFrame.Ack, 'title').length === 1, 'the ack');
    a.ws.send(JSON.stringify({ t: 'text.leave', b: 'strip', cardId: 'c1' }));
    await until(() => store.get('strip').cards[0]?.title === 'xOne', 'the save');
    expect(store.changes('strip').at(-1)?.via).toBe('shared-text');
  });
});

describe('live socket on a brainstorm board (call 7)', () => {
  const sticky = (id: string, personId: string) =>
    store.apply(
      'ideas',
      { type: 'card.create', card: { id, laneId: 'ideas', title: 'One' } },
      { kind: 'person', personId },
    );
  beforeEach(async () => {
    await start();
    // Editing `named` with nobody named: every member is a board viewer here.
    await store.create('ideas', 'Ideas', { canvasId: 'cv', type: 'brainstorm', admin: 'u-ann' });
    await store.apply('ideas', { type: 'board.setEditing', editing: 'named' }, SEEDER);
    const people = [
      { id: 'carol', name: 'carol', initials: 'C' },
      { id: 'bob', name: 'bob', initials: 'B' },
    ];
    await store.apply('ideas', { type: 'config.update', patch: { people } }, SEEDER);
    await sticky('mine', 'carol');
    await sticky('bobs', 'bob');
  });

  test('shared typing saves on own sticky only', async () => {
    const carol = await as('carol');
    subscribe(carol, ['ideas']);
    await until(() => carol.msgs.some((m) => m.t === 'welcome'), 'welcome');
    const own = await openCard(carol, 'title', 'mine', 'ideas');
    own.insert(0, 'x');
    await until(() => framesFor(carol, TextFrame.Ack, 'title').length === 1, 'the ack');
    carol.ws.send(JSON.stringify({ t: 'text.leave', b: 'ideas', cardId: 'mine' }));
    const card = (id: string) => store.get('ideas').cards.find((c) => c.id === id);
    await until(() => card('mine')?.title === 'xOne', 'the save');
    expect(store.changes('ideas').at(-1)).toMatchObject({ principal: 'carol', via: 'shared-text' });

    const foreign = await openCard(carol, 'title', 'bobs', 'ideas');
    foreign.insert(0, 'y');
    const refusal = await until(() => carol.msgs.find((m) => m.t === 'text.error' && m.cardId === 'bobs'), 'refusal');
    expect(refusal).toMatchObject({ message: 'You can view this board but not edit it' });
    expect(framesFor(carol, TextFrame.Ack, 'title')).toHaveLength(1);
    expect(card('bobs')?.title).toBe('One');
  });
});

describe('live socket when an override ends (Review focus 2)', () => {
  let timers: { fn: () => void; at: number }[] = [];
  const fakeTimers: OrgTimers = {
    set(fn, ms) {
      const t = { fn, at: Date.parse(clockNow) + ms };
      timers.push(t);
      return t;
    },
    clear(handle) {
      timers = timers.filter((t) => t !== handle);
    },
  };
  beforeEach(async () => {
    timers = [];
    await start(60_000, 10_000, undefined, fakeTimers);
  });

  test('the socket is told at 11:00, when the override runs out', async () => {
    await cookieFor(another('admin', 'keeper'));
    const admin = userOf('admin');
    const c = await signedIn(await cookieFor(admin));
    await until(() => c.msgs.some((m) => m.t === 'welcome'), 'welcome');
    clockNow = '2026-11-11T10:00:00.000Z';
    const override = await org?.startOverride(admin, 'rescue');
    expect(override?.until).toBe('2026-11-11T11:00:00.000Z');
    await until(() => c.msgs.filter((m) => m.t === 'access').length === 1, 'the start');
    // 10:59:59: nothing yet.
    clockNow = '2026-11-11T10:59:59.000Z';
    expect(org?.overrideOf(admin.id)?.id).toBe(override?.id);
    expect(c.msgs.filter((m) => m.t === 'access')).toHaveLength(1);
    // 11:00: the expiry timer fires.
    clockNow = '2026-11-11T11:00:00.000Z';
    const due = timers.filter((t) => t.at <= Date.parse(clockNow));
    expect(due).toHaveLength(1);
    for (const t of due) t.fn();
    await until(() => c.msgs.filter((m) => m.t === 'access').length === 2, 'the end');
    expect(org?.overrideOf(admin.id)).toBeNull();
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });
});
