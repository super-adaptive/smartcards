import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../shared/accounts';
import { stripRegistry } from '../shared/boardTypes/fixture';
import type { LayoutProblem } from '../shared/layout';
import { asAgentSelf, asPerson } from '../shared/testing';
import type { Board, ChangeEntry, Command } from '../shared/types';
import { createApp } from './app';
import { ensureOnRoster } from './auth/roster';
import type { LiveHub } from './live/hub';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { type SignedInApp, type SignedInAppOptions, signedInApp, TEST_USER_ID } from './testing/auth';

const PORT = 4020;
let dir: string;
let app: Hono;
let hub: LiveHub;
let store: BoardStore;
let signed: SignedInApp;

/** Another app on a store of this test's, signed in the same way; its `bearer` header acts as the agent's token. */
async function appOn(s: BoardStore, opts: SignedInAppOptions['app'] = {}) {
  const other = await signedInApp({ store: s, port: PORT, app: opts });
  return { ...other, bearer: { authorization: `Bearer ${other.token}` } };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-app-'));
  store = await BoardStore.open(new FileBackend(dir));
  signed = await signedInApp({ store, port: PORT });
  app = signed.app;
  hub = signed.live;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const url = (path: string) => `http://127.0.0.1:${PORT}${path}`;
/** An agent's token: body actors that are agents are kept, with the token's owner as who asked. */
const bearer = () => ({ authorization: `Bearer ${signed.token}` });
const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(url(path), { headers: { host: `127.0.0.1:${PORT}`, ...bearer(), ...headers } });
const send = (path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  app.request(url(path), {
    method,
    headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', ...bearer(), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const command = (id: string, cmd: Command, actor: unknown = asAgentSelf) =>
  send(`/api/boards/${id}/commands`, { command: cmd, actor });
const createLane = (id: string) => command(id, { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } });
const createBoard = (id = 'b1') => send('/api/boards', { id, title: 'Board' });

describe('write warnings (#47)', () => {
  type Warned = { warnings?: LayoutProblem[]; warnings_truncated?: number };
  const warned = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as Warned;
  };
  const kinds = (w: Warned) => w.warnings?.map((p) => [p.kind, p.cardId]);
  const card = (id: string, x: number, y: number, laneId = 'lane-a'): Command => ({
    type: 'card.create',
    card: { id, laneId, title: id, x, y },
  });

  test('a write answers with the layout problems it added, and only those', async () => {
    await createBoard();
    await createLane('b1');
    expect(kinds(await warned(await command('b1', card('c1', 20, 20))))).toBeUndefined();
    await command('b1', card('c2', 300, 100));
    const shrunk = await warned(await command('b1', { type: 'lane.update', laneId: 'lane-a', patch: { height: 160 } }));
    expect(kinds(shrunk)).toEqual([['cutOff', 'c2']]);
    expect(shrunk.warnings?.[0]?.message).toContain('is cut off: bottom 230 > lane "Lane A" height 160');
    // The board still has that problem; a write that adds none answers with none.
    const renamed = await warned(await command('b1', { type: 'card.update', cardId: 'c1', patch: { title: 'R' } }));
    expect(renamed.warnings).toBeUndefined();
    // Two columns, then a move that files a card under the one it doesn't stand in.
    await command('b1', { type: 'zone.add', zone: { id: 'z1', name: 'One' } });
    await command('b1', { type: 'zone.add', zone: { id: 'z2', name: 'Two' } });
    const moved = await warned(
      await command('b1', { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'z2', x: 20, y: 20 }),
    );
    expect(kinds(moved)).toEqual([['wrongColumn', 'c1']]);
  });

  test('more than 20 new problems: 20 listed and the total', async () => {
    await createBoard();
    await command('b1', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } });
    const cards = Array.from({ length: 25 }, (_, i) =>
      card(`k${i}`, 20 + (i % 5) * 220, 200 + Math.floor(i / 5) * 150, 'lane-b'),
    );
    await command('b1', { type: 'batch', commands: cards });
    const shrunk = await warned(await command('b1', { type: 'lane.update', laneId: 'lane-b', patch: { height: 160 } }));
    expect(shrunk.warnings).toHaveLength(20);
    expect(shrunk.warnings_truncated).toBe(25);
  });
});

describe('REST API', () => {
  test('GET /api/me says who is signed in, uncached, with no auth mode left to report (R13)', async () => {
    const res = await get('/api/me', { authorization: '', cookie: signed.cookie });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      user: {
        id: TEST_USER_ID,
        name: 'tester',
        email: `${TEST_USER_ID}@example.com`,
        orgAdmin: true,
        kind: 'member',
        mustChangePassword: false,
        hasPassword: false,
      },
      oidc: null,
      policies: { createCanvas: 'orgAdmins', createBoard: 'members' },
      // The fixture's organisation admin works with the override on.
      override: { id: expect.stringMatching(/^ov-/), until: expect.any(String) },
    });
    // With a canvas: its role, and a role per board (R14).
    await createBoard();
    const onCanvas = await get('/api/me?canvas=default', { authorization: '', cookie: signed.cookie });
    expect(await onCanvas.json()).toMatchObject({ canvas: { role: 'admin' }, roles: { b1: 'admin' } });
  });

  test('without a cookie or a token every API route is 401', async () => {
    await createBoard();
    const none = { authorization: '' };
    for (const path of ['/api/boards', '/api/me', '/api/canvases', '/api/boards/b1', '/api/boards/b1/events']) {
      const res = await get(path, none);
      expect(res.status, path).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: 'sign in required' });
    }
    expect((await send('/api/boards', { id: 'b2', title: 'T' }, none)).status).toBe(401);
    expect((await command('b1', { type: 'lane.create', lane: { title: 'L' } })).status).toBe(200);
    expect(
      (await send('/api/boards/b1/commands', { command: { type: 'lane.create', lane: { title: 'L' } } }, none)).status,
    ).toBe(401);
    // A token that isn't one is no better than none.
    expect((await get('/api/boards', { authorization: 'Bearer sat_nope' })).status).toBe(401);
  });

  test("a body's person actor is ignored: the change is the signed-in user's", async () => {
    await createBoard();
    const res = await send(
      '/api/boards/b1/commands',
      {
        command: { type: 'lane.create', lane: { id: 'lane-a', title: 'A' } },
        actor: { kind: 'person', personId: 'p-x' },
      },
      { authorization: '', cookie: signed.cookie },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { change: ChangeEntry }).change.actor).toEqual({
      kind: 'person',
      personId: TEST_USER_ID,
    });
    // A session can't speak for an agent either.
    const agent = await send(
      '/api/boards/b1/commands',
      { command: { type: 'lane.create', lane: { title: 'B' } }, actor: asAgentSelf },
      { authorization: '', cookie: signed.cookie },
    );
    expect(((await agent.json()) as { change: ChangeEntry }).change.actor).toEqual({
      kind: 'person',
      personId: TEST_USER_ID,
    });
  });

  test('POST command returns the change and GET board reflects it', async () => {
    expect((await createBoard()).status).toBe(201);
    const res = await createLane('b1');
    expect(res.status).toBe(200);
    const applied = (await res.json()) as { board: Board; change: ChangeEntry };
    // The token's first write put its owner on the board's roster (change 1).
    expect(applied.change.seq).toBe(2);
    expect(applied.change.actor).toEqual(asAgentSelf);
    expect(applied.board.lanes.map((l) => l.id)).toContain('lane-a');

    const board = (await (await get('/api/boards/b1')).json()) as Board;
    expect(board.version).toBe(2);
    expect(board.lanes.map((l) => l.id)).toContain('lane-a');
    const list = (await (await get('/api/boards')).json()) as { id: string; lanes: number }[];
    expect(list).toEqual([expect.objectContaining({ id: 'b1', lanes: 1 })]);
  });

  test('command errors map to 400/404/409 with { ok:false, error }', async () => {
    await createBoard();
    await createLane('b1');
    const cases: [Promise<Response> | Response, number][] = [
      [createBoard('Bad Id'), 400],
      [createBoard('b1'), 409],
      [get('/api/boards/nope'), 404],
      [command('nope', { type: 'card.delete', cardId: 'x' }), 404],
      [command('b1', { type: 'card.delete', cardId: 'missing' }), 404],
      [command('b1', { type: 'card.create', card: { laneId: 'nowhere', title: 'x' } }), 404],
      [command('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'dup' } }), 409],
      [
        send('/api/boards/b1/commands', { command: { type: 'card.delete' }, actor: { kind: 'agent', agentId: '' } }),
        400,
      ],
      [send('/api/boards/b1/commands', { command: 'card.delete', actor: asAgentSelf }), 400],
      [send('/api/boards/b1/commands', { command: { type: 1 }, actor: asAgentSelf }), 400],
      [send('/api/boards/b1/commands', { command: { type: 'batch', commands: [null] }, actor: asAgentSelf }), 400],
      [send('/api/boards/b1/commands', { command: { type: 'batch', commands: [7] }, actor: asAgentSelf }), 400],
      [send('/api/boards/b1/commands', '{not json'), 400],
      [get('/api/boards/b1/snapshots/nope'), 404],
      [get('/api/boards/b1/changes?afterSeq=abc'), 400],
      [get('/api/boards/b1/changes?since=yesterday'), 400],
      [get('/api/unknown'), 404],
    ];
    for (const [pending, status] of cases) {
      const res = await pending;
      expect(res.status).toBe(status);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(typeof body.error).toBe('string');
    }
  });

  test('a config.update setting views is refused, in a batch too, and writes nothing', async () => {
    await createBoard();
    const views = [{ id: 'sv-a', name: 'Mine', filter: {}, viewport: null }];
    for (const cmd of [
      { type: 'config.update', patch: { views } },
      { type: 'batch', commands: [{ type: 'config.update', patch: { title: 'T', views } }] },
    ] as Command[]) {
      const res = await command('b1', cmd);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'saved views are canvas views now: use view.add' });
    }
    const untouched = (await (await get('/api/boards/b1')).json()) as Board;
    // The only change is the token's owner joining the roster, before the refused command was checked.
    expect([untouched.version, untouched.views]).toEqual([1, []]);
    const changes = (await (await get('/api/boards/b1/changes')).json()) as ChangeEntry[];
    expect(changes.map((c) => c.actor)).toEqual([{ kind: 'person', personId: TEST_USER_ID }]);
    expect((await command('b1', { type: 'config.update', patch: { views: [] } })).status).toBe(200);
    expect(((await (await get('/api/boards/b1')).json()) as Board).views).toEqual([]);
  });

  test('stores a canonical actor and rejects blank ids', async () => {
    await createBoard();
    const res = await command(
      'b1',
      { type: 'lane.create', lane: { id: 'lane-a', title: 'A' } },
      { kind: 'agent', agentId: 'a-bot', initiative: 'self', onBehalfOf: 'p-x', personId: 'p-y', extra: 1 },
    );
    expect(res.status).toBe(200);
    const applied = (await res.json()) as { change: ChangeEntry };
    expect(applied.change.actor).toEqual({ kind: 'agent', agentId: 'a-bot', initiative: 'self' });
    const log = (await (await get('/api/boards/b1/changes')).json()) as ChangeEntry[];
    expect(log.at(-1)?.actor).toEqual({ kind: 'agent', agentId: 'a-bot', initiative: 'self' });
    // A person actor isn't read at all (the token's owner is the person), nor is who an agent says asked.
    for (const bad of [
      { kind: 'agent', agentId: '', initiative: 'self' },
      { kind: 'agent', agentId: '  ', initiative: 'self' },
      { kind: 'agent', agentId: 'a-bot', initiative: 'sometimes' },
    ]) {
      const r = await command('b1', { type: 'lane.create', lane: { title: 'B' } }, bad);
      expect(r.status).toBe(400);
    }
  });

  test('accepts well-formed agent actors', async () => {
    await createBoard();
    const self = await createLane('b1');
    expect(self.status).toBe(200);
    await command('b1', {
      type: 'config.update',
      patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] },
    });
    const res = await command(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'x' } },
      { kind: 'agent', agentId: 'a-bot', initiative: 'request', onBehalfOf: 'p-dylan' },
    );
    expect(res.status).toBe(200);
  });

  test('unexpected store failures return 500 without leaking details', async () => {
    const broken = createApp(
      {
        list: () => {
          throw new Error('disk on fire');
        },
      } as unknown as BoardStore,
      { port: PORT, auth: signed.auth, authorize: signed.authorize },
    );
    const log = console.error;
    console.error = () => {};
    try {
      const res = await broken.request(url('/api/boards'), { headers: { host: `127.0.0.1:${PORT}`, ...bearer() } });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ ok: false, error: 'internal error' });
    } finally {
      console.error = log;
    }
  });

  test('/healthz answers a probe that calls by IP and has no account', async () => {
    const res = await app.request('http://10.0.0.7:4020/healthz', { headers: { host: '10.0.0.7:4020' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test('a public URL adds its host and origin to the guard', async () => {
    const dir2 = await mkdtemp(join(tmpdir(), 'sab-app-'));
    try {
      const store = await BoardStore.open(new FileBackend(dir2));
      const pub = await signedInApp({ store, port: PORT, publicUrl: 'https://Board.Example.com' });
      const headers = {
        host: 'board.example.com',
        origin: 'https://board.example.com',
        'content-type': 'application/json',
        authorization: `Bearer ${pub.token}`,
      };
      expect((await pub.app.request(url('/api/boards'), { headers })).status).toBe(200);
      const post = await pub.app.request(url('/api/boards'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'pub', title: 'x' }),
      });
      expect(post.status).toBe(201);
      expect((await pub.app.request(url('/api/boards'), { headers: { host: 'evil.example.com' } })).status).toBe(403);
      const foreign = await pub.app.request(url('/api/boards'), {
        method: 'POST',
        headers: { ...headers, origin: 'https://evil.example.com' },
        body: '{}',
      });
      expect(foreign.status).toBe(403);
    } finally {
      await rm(dir2, { recursive: true, force: true });
    }
  });

  test('rejects a foreign Host (403), a foreign Origin on POST (403) and non-JSON bodies (415)', async () => {
    expect((await get('/api/boards', { host: 'evil.example' })).status).toBe(403);
    expect((await get('/api/boards', { host: `127.0.0.1:${PORT + 1}` })).status).toBe(403);
    for (const host of ['localhost:4020', 'localhost:5173', '127.0.0.1:5174']) {
      expect((await get('/api/boards', { host })).status).toBe(200);
    }
    expect((await createBoard()).status).toBe(201);

    const foreign = await send('/api/boards', { id: 'b2', title: 'x' }, { origin: 'http://evil.example' });
    expect(foreign.status).toBe(403);
    const ok = await send('/api/boards', { id: 'b2', title: 'x' }, { origin: 'http://localhost:5173' });
    expect(ok.status).toBe(201);
    // Origin is only checked on writes
    expect((await get('/api/boards', { origin: 'http://evil.example' })).status).toBe(200);

    const text = await send('/api/boards', 'id=b3', { 'content-type': 'text/plain' });
    expect(text.status).toBe(415);
    expect(((await text.json()) as { ok: boolean }).ok).toBe(false);
    const none = await app.request(url('/api/boards'), {
      method: 'POST',
      headers: { host: `127.0.0.1:${PORT}`, ...bearer() },
    });
    expect(none.status).toBe(415);
  });

  test('events stream emits a change event after a command', async () => {
    await createBoard();
    const res = await get('/api/boards/b1/events');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    await createLane('b1');

    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('\n\n', text.indexOf('event: change') + 1) || !text.includes('event: change')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    await reader.cancel();
    expect(text).toContain('event: change');
    const data = text.split('\n').find((l) => l.startsWith('data: '));
    expect((JSON.parse((data as string).slice(6)) as ChangeEntry).seq).toBe(1);
  });

  test('events for an unknown board are 404', async () => {
    expect((await get('/api/boards/nope/events')).status).toBe(404);
  });

  test('card history: newest first, a deleted card still has one, an unknown id is 404, no session is 401', async () => {
    await createBoard();
    await createLane('b1');
    await command('b1', { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'x' } });
    await command('b1', { type: 'card.update', cardId: 'c1', patch: { title: 'y' } });
    const res = await get('/api/boards/b1/cards/c1/history');
    expect(res.status).toBe(200);
    const items = (await res.json()) as { log: string; seq: number; lines: string[] }[];
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.every((i) => i.log === 'board')).toBe(true);
    expect(items.map((i) => i.seq)).toEqual([...items.map((i) => i.seq)].sort((a, b) => b - a));
    await command('b1', { type: 'card.delete', cardId: 'c1' });
    const deleted = await get('/api/boards/b1/cards/c1/history');
    expect(deleted.status).toBe(200);
    expect(((await deleted.json()) as unknown[]).length).toBeGreaterThan(items.length);
    const missing = await get('/api/boards/b1/cards/nope/history');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: 'no card "nope" on board "b1"' });
    expect((await get('/api/boards/zzz/cards/c1/history')).status).toBe(404);
    expect((await get('/api/boards/b1/cards/c1/history', { authorization: '' })).status).toBe(401);
  });

  test('changes endpoint honours afterSeq and since', async () => {
    await createBoard();
    await createLane('b1');
    await new Promise((r) => setTimeout(r, 15));
    const mid = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 15));
    await command('b1', { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'x' } });
    await command('b1', { type: 'card.create', card: { id: 'c2', laneId: 'lane-a', title: 'y' } });

    const seqs = async (q: string) =>
      ((await (await get(`/api/boards/b1/changes${q}`)).json()) as ChangeEntry[]).map((c) => c.seq);
    // 1 is the token's owner joining the roster.
    expect(await seqs('')).toEqual([1, 2, 3, 4]);
    expect(await seqs('?afterSeq=2')).toEqual([3, 4]);
    expect(await seqs(`?since=${encodeURIComponent(mid)}`)).toEqual([3, 4]);
    expect(await seqs(`?afterSeq=3&since=${encodeURIComponent(mid)}`)).toEqual([4]);
  });

  test('snapshots are served after a check-in ends', async () => {
    await createBoard();
    await createLane('b1');
    await command('b1', { type: 'checkIn.start', id: 'ci1', baseline: { kind: 'lastCheckIn' } });
    await command('b1', { type: 'checkIn.end' });
    const res = await get('/api/boards/b1/snapshots/ci1');
    expect(res.status).toBe(200);
    expect(((await res.json()) as Board).id).toBe('b1');
  });

  test('/mcp is handed to the mcp option, behind the same guards', async () => {
    const {
      app: mcpApp,
      bearer: agent,
      cookie,
    } = await appOn(await BoardStore.open(new FileBackend(dir)), {
      mcp: async (req) => new Response(`mcp ${req.method}`),
    });
    const headers = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' };
    const res = await mcpApp.request(url('/mcp'), { method: 'POST', headers: { ...headers, ...agent }, body: '{}' });
    expect(await res.text()).toBe('mcp POST');
    const foreign = await mcpApp.request(url('/mcp'), {
      method: 'POST',
      headers: { ...headers, ...agent, host: 'evil.example' },
    });
    expect(foreign.status).toBe(403);
    // Only a token opens it: no credentials, or a browser session, is 401 before the handler runs.
    for (const creds of [{}, { cookie }] as Record<string, string>[]) {
      const refused = await mcpApp.request(url('/mcp'), {
        method: 'POST',
        headers: { ...headers, ...creds },
        body: '{}',
      });
      expect(refused.status).toBe(401);
      expect(refused.headers.get('www-authenticate')).toBe('Bearer');
    }
    expect(
      (await app.request(url('/mcp'), { method: 'POST', headers: { ...headers, ...bearer() }, body: '{}' })).status,
    ).toBe(404);
  });

  test('cancelling the events stream removes the store subscription', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    await store.create('b1', 'Board');
    let live = 0;
    const real = store.subscribe.bind(store);
    store.subscribe = (id, fn) => {
      live++;
      const off = real(id, fn);
      return () => {
        live--;
        off();
      };
    };
    const { app: local, bearer: agent } = await appOn(store);
    const res = await local.request(url('/api/boards/b1/events'), { headers: { host: `127.0.0.1:${PORT}`, ...agent } });
    expect(live).toBe(1);
    await (res.body as ReadableStream<Uint8Array>).cancel();
    await vi.waitFor(() => expect(live).toBe(0));
  });

  test('/mcp answers every method', async () => {
    const { app: mcpApp, bearer: agent } = await appOn(await BoardStore.open(new FileBackend(dir)), {
      mcp: async (req) => new Response(req.method, { status: req.method === 'GET' ? 405 : 200 }),
    });
    const host = { host: `127.0.0.1:${PORT}`, ...agent };
    expect((await mcpApp.request(url('/mcp'), { headers: host })).status).toBe(405);
    expect(await (await mcpApp.request(url('/mcp'), { method: 'DELETE', headers: host })).text()).toBe('DELETE');
  });

  test('the built client is served behind the Host guard, API paths stay JSON', async () => {
    const clientDir = join(dir, 'dist');
    await mkdir(clientDir);
    await writeFile(join(clientDir, 'index.html'), '<html>shell</html>');
    const { app: withClient, bearer: agent } = await appOn(await BoardStore.open(new FileBackend(dir)), { clientDir });
    const host = { host: `127.0.0.1:${PORT}`, ...agent };
    expect(await (await withClient.request(url('/'), { headers: host })).text()).toBe('<html>shell</html>');
    expect(await (await withClient.request(url('/some/route'), { headers: host })).text()).toBe('<html>shell</html>');
    expect((await withClient.request(url('/'), { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await withClient.request(url('/api/nope'), { headers: host })).status).toBe(404);
    expect((await withClient.request(url('/mcp'), { headers: host })).status).toBe(404);
    // An MCP client probes these for OAuth after a 401; the shell's HTML would read as a broken JSON answer.
    for (const path of [
      '/.well-known',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const res = await withClient.request(url(path), { headers: { host: host.host } });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });
});

describe('POST /api/boards/:id/presence', () => {
  const card = { id: 'c1', laneId: 'lane-a', title: 'One' };
  const setup = async () => {
    await createBoard();
    await createLane('b1');
    await command('b1', { type: 'card.create', card });
  };
  const presence = (body: unknown) => send('/api/boards/b1/presence', body);
  const here = () => hub.presenceOf('b1').filter((p) => p.key === 'agent:a-bot');

  test('an agent shows on a card, with what it is doing, and null clears it', async () => {
    await setup();
    await command('b1', { type: 'lane.create', lane: { id: 'lane-b', title: 'B' } });
    hub.room('b1').clearAgent('agent:a-bot'); // the writes above marked it already
    const res = await presence({ actor: asAgentSelf, cardId: 'c1', doing: 'Reading' });
    expect(res.status).toBe(200);
    expect(here()).toEqual([expect.objectContaining({ cardIds: ['c1'], doing: 'Reading' })]);
    expect((await presence({ actor: asAgentSelf, cardId: null })).status).toBe(200);
    expect(here()).toEqual([]);
  });

  test('a person actor, or none, is refused as invalid', async () => {
    await setup();
    expect((await presence({ actor: { kind: 'person', personId: 'p-dylan' }, cardId: 'c1' })).status).toBe(400);
    expect((await presence({ cardId: 'c1' })).status).toBe(400);
  });

  test('doing over 80 characters is 400, an unknown card 404, a malformed body 400', async () => {
    await setup();
    expect((await presence({ actor: asAgentSelf, cardId: 'c1', doing: 'x'.repeat(81) })).status).toBe(400);
    expect((await presence({ actor: asAgentSelf, cardId: 'nope' })).status).toBe(404);
    expect((await presence({ actor: asAgentSelf, cardId: 7 })).status).toBe(400);
    expect((await presence({ actor: asAgentSelf, cardId: 'c1', doing: 7 })).status).toBe(400);
  });

  test('nothing about presence reaches the change log', async () => {
    await setup();
    const before = ((await (await get('/api/boards/b1/changes')).json()) as unknown[]).length;
    await presence({ actor: asAgentSelf, cardId: 'c1', doing: 'Reading' });
    expect(((await (await get('/api/boards/b1/changes')).json()) as unknown[]).length).toBe(before);
  });
});

describe('value-card links', () => {
  test('undo of a value card removal restores links and the achieve (checkRestore accepts the batch)', async () => {
    await createBoard();
    await createLane('b1');
    await command('b1', { type: 'valueCard.add', laneId: 'lane-a', valueCard: { id: 'v1', title: 'Goal' } });
    await command('b1', {
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-a', title: 'One', valueCardIds: ['v1'] },
    });
    const done = (await (await command('b1', { type: 'card.toggleDone', cardId: 'c1' })).json()) as {
      board: Board;
      change: ChangeEntry;
    };
    expect(done.change.command.type).toBe('batch');
    expect(done.board.lanes[0]!.valueCards[0]!.achieved).not.toBeNull();
    const removed = (await (
      await command('b1', { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' })
    ).json()) as { change: ChangeEntry };
    expect(removed.change.command.type).toBe('batch');
    const undo = await command('b1', removed.change.inverse!);
    expect(undo.status).toBe(200);
    const board = ((await undo.json()) as { board: Board }).board;
    expect(board.cards[0]!.valueCardIds).toEqual(['v1']);
    expect(board.lanes[0]!.valueCards[0]!.achieved).not.toBeNull();
    expect(board.lanes[0]!.valueCards[0]!.auto).toBe(true);
    // A link across lanes is refused.
    await command('b1', { type: 'lane.create', lane: { id: 'lane-b', title: 'B' } });
    await command('b1', { type: 'card.create', card: { id: 'c2', laneId: 'lane-b', title: 'Two' } });
    const bad = await command('b1', { type: 'card.update', cardId: 'c2', patch: { valueCardIds: ['v1'] } });
    expect(bad.status).toBe(400);
  });
});

describe('lane widgets', () => {
  test('widgets go through the command route, and a goal burn-up is read per request', async () => {
    await createBoard();
    await createLane('b1');
    await command('b1', { type: 'valueCard.add', laneId: 'lane-a', valueCard: { id: 'v1', title: 'Goal' } });
    const added = await command('b1', {
      type: 'widget.add',
      widget: { id: 'w1', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1' },
    });
    expect(added.status).toBe(200);
    expect(((await added.json()) as { board: Board }).board.widgets).toHaveLength(1);
    for (const id of ['c1', 'c2']) {
      await command('b1', { type: 'card.create', card: { id, laneId: 'lane-a', title: id, valueCardIds: ['v1'] } });
    }
    await command('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' });
    const res = await get('/api/boards/b1/value-cards/v1/burnup?weeks=2');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scope: number; remaining: number; weeks: number; weekly: number[] };
    expect(body).toMatchObject({ scope: 2, remaining: 1, weeks: 2, weekly: [1] });
    expect((await get('/api/boards/b1/value-cards/v1/burnup?weeks=x')).status).toBe(400);
    expect((await get('/api/boards/zzz/value-cards/v1/burnup')).status).toBe(404);
    expect((await get('/api/boards/b1/value-cards/v1/burnup', { authorization: '' })).status).toBe(401);
    await command('b1', { type: 'card.create', card: { id: 'c3', laneId: 'lane-a', title: 'c3' } });
    const lane = (await (await get('/api/boards/b1/lanes/lane-a/burnup')).json()) as Record<string, unknown>;
    expect(lane).toMatchObject({ valueCardId: null, laneId: 'lane-a', scope: 3, remaining: 2 });
    expect((await get('/api/boards/b1/lanes/lane-a/burnup?weeks=x')).status).toBe(400);
  });
});

describe('canvases', () => {
  const canvasCommand = (id: string, cmd: unknown, actor: unknown = asAgentSelf) =>
    send(`/api/canvases/${id}/commands`, { command: cmd, actor });
  const createCanvas = (id = 'ops', name = 'Ops') => send('/api/canvases', { id, name });

  test('canvases list, create, read, rename', async () => {
    const list = (await (await get('/api/canvases')).json()) as { id: string }[];
    expect(list.map((c) => c.id)).toEqual(['default']);
    const created = await createCanvas();
    expect(created.status).toBe(201);
    expect(((await created.json()) as { id: string }).id).toBe('ops');
    expect(((await (await get('/api/canvases/ops')).json()) as { name: string }).name).toBe('Ops');

    const renamed = await canvasCommand('ops', { type: 'canvas.update', patch: { name: 'Operations' } });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as { change: { seq: number } }).change.seq).toBe(1);
    const changes = (await (await get('/api/canvases/ops/changes')).json()) as { actor: unknown }[];
    expect(changes).toHaveLength(1);
    expect(changes[0]!.actor).toEqual(asAgentSelf);
    expect(await (await get('/api/canvases/ops/changes?afterSeq=1')).json()).toEqual([]);
    expect((await get('/api/canvases/ops/changes?afterSeq=x')).status).toBe(400);
  });

  test('a board is created on a canvas and filtered by it', async () => {
    await createCanvas();
    expect((await send('/api/boards', { id: 'b2', title: 'T', canvasId: 'ops' })).status).toBe(201);
    await send('/api/boards', { id: 'b1', title: 'One' });
    const onOps = (await (await get('/api/boards?canvas=ops')).json()) as { id: string; canvasId: string }[];
    expect(onOps.map((b) => b.id)).toEqual(['b2']);
    expect(onOps[0]!.canvasId).toBe('ops');
    expect(((await (await get('/api/boards?canvas=default')).json()) as { id: string }[]).map((b) => b.id)).toEqual([
      'b1',
    ]);
    expect((await get('/api/boards?canvas=nope')).status).toBe(404);
    expect((await send('/api/boards', { id: 'b3', title: 'T', canvasId: 'nope' })).status).toBe(404);
  });

  test('POST /api/boards places the board, logged as the creator', async () => {
    await createCanvas();
    // A person named in the body is not who did it: the token's owner is.
    const actor = { kind: 'person', personId: TEST_USER_ID };
    const named = { kind: 'person', personId: 'p-sanne' };
    expect((await send('/api/boards', { id: 'b2', title: 'T', canvasId: 'ops', actor: named })).status).toBe(201);
    const changes = (await (await get('/api/canvases/ops/changes')).json()) as {
      actor: unknown;
      command: { type: string; boardId: string; x: number; y: number };
    }[];
    expect(changes).toHaveLength(1);
    expect(changes[0]!.actor).toEqual(actor);
    expect(changes[0]!.command).toMatchObject({ type: 'canvas.placeBoard', boardId: 'b2', x: 0, y: 0 });
    const doc = (await (await get('/api/canvases/ops')).json()) as { placements: Record<string, unknown> };
    expect(doc.placements.b2).toEqual({ x: 0, y: 0, areaId: null });
    // An omitted actor is the token's owner too; an agent keeps its name, acting for the owner.
    await send('/api/boards', { id: 'b3', title: 'T', canvasId: 'ops' });
    await send('/api/boards', { id: 'b4', title: 'T', canvasId: 'ops', actor: asAgentSelf });
    const again = (await (await get('/api/canvases/ops/changes')).json()) as { actor: unknown }[];
    expect(again[1]!.actor).toEqual(actor);
    expect(again[2]!.actor).toEqual(asAgentSelf);
  });

  test('POST /api/boards with at places the board there; a taken at uses the unplaced row', async () => {
    await createCanvas();
    const made = await send('/api/boards', { id: 'b1', title: 'One', canvasId: 'ops', at: { x: 5000.4, y: -200 } });
    expect(made.status).toBe(201);
    const placements = async () =>
      ((await (await get('/api/canvases/ops')).json()) as { placements: Record<string, unknown> }).placements;
    expect((await placements()).b1).toEqual({ x: 5000, y: -200, areaId: null });
    // The corner lands inside b1's frame: the board takes the row slot instead, which is not on top of it.
    const taken = await send('/api/boards', { id: 'b2', title: 'Two', canvasId: 'ops', at: { x: 5100, y: -100 } });
    expect(taken.status).toBe(201);
    // The row starts one gap right of b1's frame (1756 wide: two margins, the header and the content), top-aligned with it.
    expect((await placements()).b2).toEqual({ x: 5000 + 1756 + 400, y: -200, areaId: null });
  });

  test('POST /api/boards with an at the placement rules refuse takes the row slot, not a bare 201', async () => {
    await createCanvas();
    const area = { id: 'ar', title: 'Area', x: 1000, y: 0, width: 2000, height: 900 };
    expect((await canvasCommand('ops', { type: 'area.add', area, boardIds: [] })).status).toBe(200);
    const placements = async () =>
      ((await (await get('/api/canvases/ops')).json()) as { placements: Record<string, unknown> }).placements;
    // A corner just left of the area, with a frame that reaches into it.
    const near = await send('/api/boards', { id: 'b1', title: 'One', canvasId: 'ops', at: { x: 500, y: 100 } });
    expect(near.status).toBe(201);
    // A corner beyond the placement range.
    const far = await send('/api/boards', { id: 'b2', title: 'Two', canvasId: 'ops', at: { x: 5_000_000, y: 0 } });
    expect(far.status).toBe(201);
    const placed = await placements();
    // Both are placed in the row right of the area (3000 + gap), none where it was asked.
    expect(placed.b1).toEqual({ x: 3400, y: 0, areaId: null });
    expect(placed.b2).toEqual({ x: 3400 + 1756 + 400, y: 0, areaId: null });
  });

  test('POST /api/boards with at inside an area names the area', async () => {
    await createCanvas();
    const area = { id: 'ar', title: 'Area', x: 0, y: 0, width: 6000, height: 3000 };
    expect((await canvasCommand('ops', { type: 'area.add', area, boardIds: [] })).status).toBe(200);
    await send('/api/boards', { id: 'b1', title: 'One', canvasId: 'ops', at: { x: 100, y: 100 } });
    const doc = (await (await get('/api/canvases/ops')).json()) as { placements: Record<string, unknown> };
    expect(doc.placements.b1).toEqual({ x: 100, y: 100, areaId: 'ar' });
  });

  test('POST /api/boards: at must be two finite numbers', async () => {
    await createCanvas();
    for (const at of [null, 'x', {}, { x: 1 }, { x: 'a', y: 2 }, { x: 1, y: null }, [1, 2]]) {
      const res = await send('/api/boards', { id: 'b9', title: 'T', canvasId: 'ops', at });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('at must be { x, y } numbers');
    }
  });

  test('GET /api/canvases carries changedAt: null when fresh, the latest board write after', async () => {
    await createCanvas();
    const changedAt = async () =>
      ((await (await get('/api/canvases')).json()) as { id: string; changedAt: string | null }[]).find(
        (c) => c.id === 'ops',
      )!.changedAt;
    expect(await changedAt()).toBeNull();
    await send('/api/boards', { id: 'b1', title: 'One', canvasId: 'ops' });
    const afterPlacing = await changedAt();
    expect(afterPlacing).toEqual(expect.any(String));
    await new Promise((r) => setTimeout(r, 5));
    await command('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } });
    const afterWrite = await changedAt();
    expect(Date.parse(afterWrite!)).toBeGreaterThan(Date.parse(afterPlacing!));
  });

  test('the undo of a view.remove restores createdBy; nothing else may send it', async () => {
    await createCanvas();
    const scope = { kind: 'canvas' };
    const view = { id: 'v1', name: 'Here', target: { kind: 'viewport', x: 1, y: 2, zoom: 1 }, scope };
    expect((await canvasCommand('ops', { type: 'view.add', view })).status).toBe(200);
    const removed = await canvasCommand('ops', { type: 'view.remove', viewId: 'v1', scope }, asPerson);
    const { change } = (await removed.json()) as { change: { inverse: { view: Record<string, unknown> } } };
    const stored = { ...view, filter: null, createdBy: { by: asAgentSelf, at: expect.any(String) } };
    expect(change.inverse).toEqual({ type: 'view.add', view: stored });
    const undo = (command: unknown) => send('/api/canvases/ops/commands', { command, actor: asPerson, undo: true });
    const refusal = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];

    // Sent without `undo`, the inverse is refused.
    expect(await refusal(await canvasCommand('ops', change.inverse, asPerson))).toEqual([
      400,
      'createdBy may be sent only by the undo of a removal of view "v1"',
    ]);
    // With `undo`, a createdBy of a view the log never removed is refused: `undo` alone is the client's word.
    const forged = { type: 'view.add', view: { ...view, id: 'v2', createdBy: { by: asPerson, at: 'then' } } };
    expect(await refusal(await undo(forged))).toEqual([
      400,
      'createdBy may be sent only by the undo of a removal of view "v2"',
    ]);
    // A removed id with another createdBy than the removed view had is refused too.
    const mismatched = { type: 'view.add', view: { ...change.inverse.view, createdBy: { by: asPerson, at: 'then' } } };
    expect(await refusal(await undo(mismatched))).toEqual([
      400,
      'createdBy may be sent only by the undo of a removal of view "v1"',
    ]);

    // The removed view's id and stamp with other content is refused: a scope, name or target of the sender's choosing.
    for (const over of [
      { scope: { kind: 'area', areaId: 'a1' } },
      { name: 'Not theirs' },
      { target: { kind: 'viewport', x: 9, y: 9, zoom: 1 } },
    ]) {
      const reworked = { type: 'view.add', view: { ...change.inverse.view, ...over } };
      expect(await refusal(await undo(reworked)), JSON.stringify(over)).toEqual([
        400,
        'createdBy may be sent only by the undo of a removal of view "v1"',
      ]);
    }

    expect((await undo(change.inverse)).status).toBe(200);
    const doc = (await (await get('/api/canvases/ops')).json()) as { views: unknown[] };
    expect(doc.views).toEqual([stored]);
  });

  test('a canvas command that overlaps answers 400', async () => {
    await createCanvas();
    await send('/api/boards', { id: 'b1', title: 'One', canvasId: 'ops' });
    await send('/api/boards', { id: 'b2', title: 'Two', canvasId: 'ops' });
    const res = await canvasCommand('ops', { type: 'canvas.placeBoard', boardId: 'b2', x: 10, y: 10 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('overlap');
  });

  // Characterisation tests: the canvas commands route already carries any canvas command, so these pass at once.
  describe('areas', () => {
    type CanvasView = {
      version: number;
      areas: { id: string; title: string; x: number; y: number; width: number; height: number }[];
      placements: Record<string, { x: number; y: number; areaId: string | null }>;
    };
    const canvasView = async () => (await (await get('/api/canvases/ops')).json()) as CanvasView;
    const setUp = async () => {
      await createCanvas();
      await send('/api/boards', { id: 'b1', title: 'One', canvasId: 'ops' });
      await send('/api/boards', { id: 'b2', title: 'Two', canvasId: 'ops' });
    };

    test('area commands go through the canvas commands route and are logged', async () => {
      await setUp();
      const add = await canvasCommand('ops', {
        type: 'area.add',
        area: { id: 'pay', title: 'Payments', x: -100, y: -200, width: 480, height: 320 },
        boardIds: ['b1'],
      });
      expect(add.status).toBe(200);
      expect((await canvasView()).placements.b1!.areaId).toBe('pay');
      expect((await canvasCommand('ops', { type: 'area.update', areaId: 'pay', patch: { title: 'Pay' } })).status).toBe(
        200,
      );
      const before = (await canvasView()).areas[0]!;
      expect(before.title).toBe('Pay');
      const moved = await canvasCommand('ops', { type: 'area.move', areaId: 'pay', x: before.x, y: before.y - 2000 });
      expect(moved.status).toBe(200);
      const after = await canvasView();
      expect(after.areas[0]!.y).toBe(before.y - 2000);
      expect(after.placements.b1!.y).toBe(-2000);
      expect((await canvasCommand('ops', { type: 'area.remove', areaId: 'pay' })).status).toBe(200);
      const end = await canvasView();
      expect(end.areas).toEqual([]);
      expect(end.placements.b1!.areaId).toBeNull();
      const log = (await (await get('/api/canvases/ops/changes')).json()) as {
        actor: unknown;
        command: { type: string };
      }[];
      const areaEntries = log.filter((e) => e.command.type.startsWith('area.'));
      expect(areaEntries.map((e) => e.command.type)).toEqual(['area.add', 'area.update', 'area.move', 'area.remove']);
      for (const e of areaEntries) expect(e.actor).toEqual(asAgentSelf);
    });

    test('an area over a loose board answers 400', async () => {
      await setUp();
      const res = await canvasCommand('ops', {
        type: 'area.add',
        area: { title: 'Over', x: -100, y: -100, width: 600, height: 600 },
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('would overlap board');
      expect((await canvasView()).areas).toEqual([]);
    });

    test('a stale drop after an area move answers 400 and changes nothing', async () => {
      await setUp();
      await canvasCommand('ops', {
        type: 'area.add',
        area: { id: 'far', title: 'Far', x: 5000, y: 5000, width: 480, height: 320 },
      });
      // Client A takes the area away; client B's drop was worked out from the old place.
      await canvasCommand('ops', { type: 'area.move', areaId: 'far', x: 5000, y: 9000 });
      const version = (await canvasView()).version;
      const stale = await canvasCommand('ops', {
        type: 'canvas.placeBoard',
        boardId: 'b2',
        x: 5100,
        y: 5100,
        areaId: 'far',
      });
      expect(stale.status).toBe(400);
      expect(((await stale.json()) as { error: string }).error).toContain('is not inside area');
      const view = await canvasView();
      expect(view.version).toBe(version);
      expect(view.placements.b2!.areaId).toBeNull();
    });
  });

  test('deleted canvases answer 404 and restore', async () => {
    await createCanvas();
    expect((await canvasCommand('ops', { type: 'canvas.delete' })).status).toBe(200);
    expect((await get('/api/canvases/ops')).status).toBe(404);
    expect((await canvasCommand('ops', { type: 'canvas.update', patch: { name: 'X' } })).status).toBe(404);
    expect((await canvasCommand('ops', { type: 'canvas.restore' })).status).toBe(200);
    expect((await get('/api/canvases/ops')).status).toBe(200);
  });

  test('bad input', async () => {
    expect((await createCanvas('_accounts')).status).toBe(400);
    await createCanvas();
    expect((await createCanvas()).status).toBe(409);
    expect((await canvasCommand('default', { type: 'canvas.delete' })).status).toBe(400);
    expect((await canvasCommand('ops', { type: 5 })).status).toBe(400);
    expect((await canvasCommand('ops', { type: 'canvas.delete' }, { kind: 'agent', agentId: '' })).status).toBe(400);
    expect((await send('/api/canvases', '{}', {}, 'POST')).status).toBe(400);
    const res = await app.request(url('/api/canvases'), {
      method: 'POST',
      headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'text/plain', ...bearer() },
      body: 'x',
    });
    expect(res.status).toBe(415);
  });
});

describe('groups are gone', () => {
  test('a group, access or owner command answers 400 and writes nothing', async () => {
    await createBoard();
    const logged = store.canvases.changes('default').length;
    const canvasCommand = (cmd: unknown) =>
      send('/api/canvases/default/commands', { command: cmd, actor: asAgentSelf });
    for (const cmd of [
      { type: 'group.add', group: { name: 'Payments' } },
      { type: 'access.grant', userId: 'u-ann' },
    ]) {
      const res = await canvasCommand(cmd);
      expect(res.status, cmd.type).toBe(400);
    }
    const owner = { type: 'board.setCluster', clusterId: 'payments' } as unknown as Command;
    expect((await command('b1', owner)).status).toBe(400);
    expect(store.canvases.changes('default')).toHaveLength(logged);
    expect(store.changes('b1').some((e) => (e.command.type as string) === 'board.setCluster')).toBe(false);
  });

  test('a board list carries no owning group, and creating a board ignores one', async () => {
    expect((await send('/api/boards', { id: 'b1', title: 'Board', clusterId: 'payments' })).status).toBe(201);
    const list = (await (await get('/api/boards')).json()) as Record<string, unknown>[];
    expect(list.map((b) => Object.keys(b).filter((k) => k.toLowerCase().includes('cluster')))).toEqual([[]]);
    expect(Object.keys(store.get('b1')).filter((k) => k.toLowerCase().includes('cluster'))).toEqual([]);
  });
});

describe('REST API with a board type', () => {
  let stripDir: string;
  let stripStore: BoardStore;
  let stripApp: Hono;
  let stripAgent: Record<string, string>;

  beforeEach(async () => {
    stripDir = await mkdtemp(join(tmpdir(), 'sab-app-strip-'));
    stripStore = await BoardStore.open(new FileBackend(stripDir), { boardTypes: stripRegistry });
    const signedIn = await appOn(stripStore);
    stripApp = signedIn.app;
    stripAgent = signedIn.bearer;
  });
  afterEach(async () => {
    await stripStore.close();
    await rm(stripDir, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown) =>
    stripApp.request(url(path), {
      method: 'POST',
      headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', ...stripAgent },
      body: JSON.stringify(body),
    });
  const make = (type?: unknown) =>
    post('/api/boards', { id: 'strip', title: 'Strip', ...(type !== undefined && { type }) });
  const run = (cmd: Command, undo = false) =>
    post('/api/boards/strip/commands', { command: cmd, actor: asAgentSelf, ...(undo && { undo: true }) });
  const cardAt = (id: string): Command => ({
    type: 'card.create',
    card: { id, laneId: 'l1', title: id, x: 500, y: 0 },
  });

  test('POST /api/boards with type creates a strip board', async () => {
    const res = await make('test-strip');
    expect(res.status).toBe(201);
    expect(((await res.json()) as Board).type).toBe('test-strip');
    expect(stripStore.get('strip').type).toBe('test-strip');
  });

  test('an unknown type is refused', async () => {
    const res = await make('nope');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('board type "nope" is not known');
    expect(stripStore.list()).toEqual([]);
  });

  test('a type that is not a string is refused', async () => {
    const res = await make(7);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('type must be a string');
  });

  test('REST refuses a command the type does not allow', async () => {
    await make('test-strip');
    await run({ type: 'lane.create', lane: { id: 'l1', title: 'Lane' } });
    await run(cardAt('a'));
    await run(cardAt('b'));
    const version = stripStore.get('strip').version;
    for (const [cmd, name] of [
      [{ type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' } }, 'relation.add'],
      [{ type: 'checkIn.start' }, 'checkIn.start'],
    ] as [Command, string][]) {
      const res = await run(cmd);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        `board "strip" is a "test-strip" board, which does not allow "${name}"`,
      );
    }
    expect(stripStore.get('strip').version).toBe(version);
  });

  test('undo and redo of a strip change', async () => {
    await make('test-strip');
    await run({ type: 'lane.create', lane: { id: 'l1', title: 'Lane' } });
    await run(cardAt('a'));
    await run(cardAt('b'));
    const packed = () => stripStore.get('strip').cards.map((c) => [c.id, c.x, c.y]);
    const before = packed();
    const moved = (await (
      await run({ type: 'card.move', cardId: 'a', laneId: 'l1', zoneId: null, x: 900, y: 0 })
    ).json()) as { change: ChangeEntry };
    const after = packed();
    expect(after).not.toEqual(before);
    const undone = await run(moved.change.inverse as Command, true);
    expect(undone.status).toBe(200);
    expect(packed()).toEqual(before);
    const { change } = (await undone.json()) as { change: ChangeEntry };
    const redone = await run(change.inverse as Command, true);
    expect(redone.status).toBe(200);
    expect(packed()).toEqual(after);
  });
});

describe('REST API: a brainstorm board carries no status', () => {
  let d: string;
  let st: BoardStore;
  let a: Hono;
  let agent: Record<string, string>;

  beforeEach(async () => {
    d = await mkdtemp(join(tmpdir(), 'sab-app-brainstorm-status-'));
    st = await BoardStore.open(new FileBackend(d));
    const signedIn = await appOn(st);
    a = signedIn.app;
    agent = signedIn.bearer;
  });
  afterEach(async () => {
    await st.close();
    await rm(d, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown) =>
    a.request(url(path), {
      method: 'POST',
      headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', ...agent },
      body: JSON.stringify(body),
    });

  test('card.setStatus and card.toggleDone are refused for a board admin, and nothing is written', async () => {
    expect((await post('/api/boards', { id: 'bs', title: 'Ideas', type: 'brainstorm' })).status).toBe(201);
    const made = await post('/api/boards/bs/commands', {
      command: { type: 'card.create', card: { id: 's1', laneId: 'ideas', title: 'Idea', x: 100, y: 100 } },
      actor: asAgentSelf,
    });
    expect(made.status).toBe(200);
    const version = st.get('bs').version;
    for (const type of ['card.setStatus', 'card.toggleDone'] as const) {
      const command = type === 'card.setStatus' ? { type, cardId: 's1', statusId: 'done' } : { type, cardId: 's1' };
      const res = await post('/api/boards/bs/commands', { command, actor: asAgentSelf });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(
        `board "bs" is a "brainstorm" board, which does not allow "${type}"`,
      );
    }
    expect(st.get('bs').version).toBe(version);
  });
});

describe('REST API: undo is checked by the type, and main boards store no type', () => {
  let d: string;
  let st: BoardStore;
  let a: Hono;
  let agent: Record<string, string>;
  let owner: User;

  beforeEach(async () => {
    d = await mkdtemp(join(tmpdir(), 'sab-app-undo-'));
    st = await BoardStore.open(new FileBackend(d), { boardTypes: stripRegistry });
    const signedIn = await appOn(st);
    a = signedIn.app;
    agent = signedIn.bearer;
    owner = signedIn.user;
  });
  afterEach(async () => {
    await st.close();
    await rm(d, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown) =>
    a.request(url(path), {
      method: 'POST',
      headers: { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json', ...agent },
      body: JSON.stringify(body),
    });

  test('an undo carrying a command the type disallows is refused and writes nothing', async () => {
    await post('/api/boards', { id: 'strip', title: 'Strip', type: 'test-strip' });
    // On the roster first, so the refused write is the only one asked for.
    await ensureOnRoster(st, 'strip', owner);
    const version = st.get('strip').version;
    const changes = st.changes('strip').length;
    const res = await post('/api/boards/strip/commands', {
      command: { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' } },
      actor: asAgentSelf,
      undo: true,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      'board "strip" is a "test-strip" board, which does not allow "relation.add"',
    );
    expect(st.get('strip').version).toBe(version);
    expect(st.changes('strip')).toHaveLength(changes);
  });

  test('creating with type main, or with no type, stores no type', async () => {
    for (const [id, extra] of [
      ['m1', { type: 'main' }],
      ['m2', {}],
    ] as const) {
      const res = await post('/api/boards', { id, title: id, ...extra });
      expect(res.status).toBe(201);
      expect('type' in ((await res.json()) as Board)).toBe(false);
      expect('type' in st.get(id)).toBe(false);
    }
  });
});

describe('the organisation routes', () => {
  // An organisation admin without the override, so the organisation log holds only what these tests write.
  beforeEach(async () => {
    await signed.close();
    dir = await mkdtemp(join(tmpdir(), 'sab-app-'));
    store = await BoardStore.open(new FileBackend(dir));
    signed = await signedInApp({ store, port: PORT, role: 'superadmin' });
    app = signed.app;
    hub = signed.live;
  });
  const org = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(url(path), {
      method,
      headers: {
        host: `127.0.0.1:${PORT}`,
        'content-type': 'application/json',
        authorization: '',
        cookie: signed.cookie,
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  const asMember = async () => ({
    authorization: '',
    cookie: await signed.signIn({
      ...signed.user,
      id: 'u-member',
      email: 'm@example.com',
      subject: 'm@example.com',
      orgAdmin: false,
    }),
  });
  const orgLog = async (type: string) => (await store.accounts.listOrgLog()).filter((e) => e.event.type === type);

  test('a member gets 403 on all three', async () => {
    const member = await asMember();
    const put = await org('PUT', '/api/org/policies', { policy: 'createBoard', value: 'canvasAdmins' }, member);
    const post = await org('POST', '/api/org/override', { reason: 'fire' }, member);
    const del = await org('DELETE', '/api/org/override', undefined, member);
    expect([put.status, post.status, del.status]).toEqual([403, 403, 403]);
    expect(((await post.json()) as { error: string }).error).toBe('your role does not allow this');
    expect(await orgLog('policy.set')).toHaveLength(0);
    expect(await orgLog('override.start')).toHaveLength(0);
  });

  test("an organisation admin's personal token gets 403 on all three, and nothing is written", async () => {
    const token = bearer();
    const put = await org('PUT', '/api/org/policies', { policy: 'createBoard', value: 'canvasAdmins' }, token);
    const post = await org('POST', '/api/org/override', { reason: 'fire' }, token);
    const del = await org('DELETE', '/api/org/override', undefined, token);
    expect([put.status, post.status, del.status]).toEqual([403, 403, 403]);
    expect(((await post.json()) as { error: string }).error).toBe('this needs a browser session');
    expect(await orgLog('policy.set')).toHaveLength(0);
    expect(await orgLog('override.start')).toHaveLength(0);
  });

  describe('GET /api/audit', () => {
    const audit = (query = '', headers: Record<string, string> = {}) =>
      org('GET', `/api/audit${query}`, undefined, headers);
    const lines = async (res: Response) =>
      (await res.text())
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { log: string });

    test('an organisation admin session streams ndjson lines, uncached', async () => {
      await createBoard('b1');
      const res = await audit();
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/x-ndjson');
      expect(res.headers.get('cache-control')).toBe('no-store');
      const all = await lines(res);
      expect(new Set(all.map((l) => l.log))).toEqual(new Set(['org', 'canvas']));
      const scoped = await lines(await audit('?board=b1'));
      expect(scoped.every((l) => l.log === 'board')).toBe(true);
    });

    test('a client that goes away mid-download is not logged as a failure', async () => {
      for (let i = 0; i < 40; i++) await createBoard(`gone${i}`);
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const res = await audit();
        const reader = res.body!.getReader();
        await reader.read();
        await reader.cancel();
        await new Promise((r) => setTimeout(r, 50));
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test("an organisation admin's personal token gets the lines too", async () => {
      await createBoard('b1');
      const res = await audit('', { ...bearer(), cookie: '' });
      expect(res.status).toBe(200);
      expect((await lines(res)).length).toBeGreaterThan(0);
    });

    test('a member and a viewer get 403 ROLE_DENIED', async () => {
      const member = await asMember();
      const viewer = {
        authorization: '',
        cookie: await signed.signIn({
          ...signed.user,
          id: 'u-viewer',
          email: 'v@example.com',
          subject: 'v@example.com',
          orgAdmin: false,
          kind: 'viewer',
        }),
      };
      for (const who of [member, viewer]) {
        const res = await audit('', who);
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: string }).error).toBe('your role does not allow this');
      }
    });

    test('no credentials is 401', async () => {
      expect((await audit('', { authorization: '', cookie: '' })).status).toBe(401);
    });

    test('an unknown board is 404 and a bad date is 400, before any line', async () => {
      expect((await audit('?board=nope')).status).toBe(404);
      const bad = await audit('?since=x');
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe('"since" is not a date');
    });
  });

  test('the answers are never cached', async () => {
    const res = await org('PUT', '/api/org/policies', { policy: 'createBoard', value: 'canvasAdmins' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  test('an organisation admin sets a policy: 200, the new policies, one policy.set line', async () => {
    const res = await org('PUT', '/api/org/policies', { policy: 'createBoard', value: 'canvasAdmins' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ createCanvas: 'orgAdmins', createBoard: 'canvasAdmins' });
    expect(await orgLog('policy.set')).toHaveLength(1);
    const me = (await (await get('/api/me')).json()) as { policies: unknown };
    expect(me.policies).toEqual({ createCanvas: 'orgAdmins', createBoard: 'canvasAdmins' });
  });

  test('a bad policy or value is 400', async () => {
    for (const body of [
      { policy: 'createBoard', value: 'nobody' },
      { policy: 'nope', value: 'members' },
      { policy: 'createBoard' },
      { policy: '__proto__', value: 'members' },
    ]) {
      expect((await org('PUT', '/api/org/policies', body)).status).toBe(400);
    }
    expect(await orgLog('policy.set')).toHaveLength(0);
  });

  test('an override: blank reason is 400, start is 201, a second start is 409, /api/me shows it, Stop is 204', async () => {
    const message = 'give a reason of 1 to 500 characters';
    const blank = await org('POST', '/api/org/override', { reason: '  ' });
    expect(blank.status).toBe(400);
    expect(((await blank.json()) as { error: string }).error).toBe(message);
    expect((await org('POST', '/api/org/override', { reason: 'x'.repeat(501) })).status).toBe(400);
    expect((await org('POST', '/api/org/override', {})).status).toBe(400);

    const started = await org('POST', '/api/org/override', { reason: 'Payroll is stuck' });
    expect(started.status).toBe(201);
    const override = (await started.json()) as { id: string; until: string; reason: string };
    expect(override.reason).toBe('Payroll is stuck');
    const again = await org('POST', '/api/org/override', { reason: 'again' });
    expect(again.status).toBe(409);
    const d = new Date(override.until);
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    expect(((await again.json()) as { error: string }).error).toBe(`an override is already on until ${hhmm}`);

    const me = (await (await get('/api/me')).json()) as { override: unknown };
    expect(me.override).toEqual({ id: override.id, until: override.until });
    const other = await (await get('/api/me', await asMember())).json();
    expect((other as { override: unknown }).override).toBeNull();

    expect((await org('DELETE', '/api/org/override')).status).toBe(204);
    expect(((await (await get('/api/me')).json()) as { override: unknown }).override).toBeNull();
    expect(await orgLog('override.start')).toHaveLength(1);
    expect(await orgLog('override.end')).toHaveLength(1);
  });

  describe("an account change that takes the flag away ends the user's override (Ruling F-c)", () => {
    const chief = async () => ({
      authorization: '',
      cookie: await signed.signIn({
        ...signed.user,
        id: 'u-chief',
        email: 'c@example.com',
        subject: 'c@example.com',
        orgAdmin: true,
      }),
    });
    const mine = () => ({ authorization: '', cookie: signed.cookie });
    const meOverride = async () => ((await (await get('/api/me', mine())).json()) as { override: unknown }).override;
    const lane = async (id: string) => {
      const res = await send(
        '/api/boards/b-open/commands',
        { command: { type: 'lane.create', lane: { id, title: id } } },
        mine(),
      );
      expect(res.status).toBe(200);
      return store.changes('b-open').at(-1)!;
    };
    const patch = async (body: unknown, as: Record<string, string>) =>
      send(`/api/admin/users/${signed.user.id}`, body, as, 'PATCH');
    const ends = async () => (await orgLog('override.end')).map((e) => [e.event, e.actor]);

    beforeEach(async () => {
      // Open to every member, so the user may still write once the override is over.
      await store.create('b-open', 'Open');
    });

    test('removing orgAdmin: its own end line, no banner, no stamp, Stop refused, and the flag back brings no override', async () => {
      const admin = await chief();
      const started = (await (await org('POST', '/api/org/override', { reason: 'fire' })).json()) as { id: string };
      expect((await lane('l1')).override).toBe(started.id);

      expect((await patch({ orgAdmin: false }, admin)).status).toBe(200);
      expect(await ends()).toEqual([
        [
          { type: 'override.end', overrideId: started.id, why: 'admin-removed' },
          { kind: 'person', personId: 'u-chief' },
        ],
      ]);
      expect(await meOverride()).toBeNull();
      expect(signed.org.overrideOf(signed.user.id)).toBeNull();
      expect('override' in (await lane('l2'))).toBe(false);
      expect((await org('DELETE', '/api/org/override')).status).toBe(403);

      expect((await patch({ orgAdmin: true }, admin)).status).toBe(200);
      expect(await meOverride()).toBeNull();
      expect('override' in (await lane('l3'))).toBe(false);
      expect(await orgLog('override.end')).toHaveLength(1);
    });

    test('disabling: its own end line naming the cause, and enabling again brings no override', async () => {
      const admin = await chief();
      const started = (await (await org('POST', '/api/org/override', { reason: 'fire' })).json()) as { id: string };
      expect((await patch({ disabled: true }, admin)).status).toBe(200);
      expect(await ends()).toEqual([
        [
          { type: 'override.end', overrideId: started.id, why: 'disabled' },
          { kind: 'person', personId: 'u-chief' },
        ],
      ]);
      expect(signed.org.overrideOf(signed.user.id)).toBeNull();
      expect((await patch({ disabled: false }, admin)).status).toBe(200);
      expect(signed.org.overrideOf(signed.user.id)).toBeNull();
    });

    test('a kind change refused for an organisation admin leaves the override on', async () => {
      const admin = await chief();
      await org('POST', '/api/org/override', { reason: 'fire' });
      expect((await patch({ kind: 'viewer' }, admin)).status).toBe(409);
      expect(signed.org.overrideOf(signed.user.id)).not.toBeNull();
      expect(await orgLog('override.end')).toHaveLength(0);
    });

    test("another account's change leaves the override on", async () => {
      const admin = await chief();
      await org('POST', '/api/org/override', { reason: 'fire' });
      const res = await send('/api/admin/users/u-chief', { orgAdmin: false }, mine(), 'PATCH');
      expect(res.status).toBe(200);
      expect(signed.org.overrideOf(signed.user.id)).not.toBeNull();
      expect(admin.cookie).toBeTruthy();
      expect(await orgLog('override.end')).toHaveLength(0);
    });
  });
});

describe('creating a board from a template', () => {
  const lanesOf = async (id: string) =>
    ((await (await get(`/api/boards/${id}`)).json()) as Board).lanes.map((l) => l.title);

  test('a built-in template makes the board, and its creator is board admin', async () => {
    const res = await send('/api/boards', { id: 'ar', title: 'AR', template: 'builtin-act-and-respond' });
    expect(res.status).toBe(201);
    const board = (await res.json()) as Board;
    expect(board.template).toMatchObject({ id: 'builtin-act-and-respond', version: 1 });
    const titles = await lanesOf('ar');
    expect(titles[0]).toBe('Inbox');
    expect(titles.at(-1)).toBe('Retro');
    expect(board.access?.admins).toContain(TEST_USER_ID);
  });

  test('an unknown template is a 404 and no board is made', async () => {
    const res = await send('/api/boards', { id: 'ar', title: 'AR', template: 'tpl-gone' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('template "tpl-gone" not found');
    expect((await get('/api/boards/ar')).status).toBe(404);
  });

  test('a template and another board type do not mix', async () => {
    const res = await send('/api/boards', {
      id: 'ar',
      title: 'AR',
      template: 'builtin-act-and-respond',
      type: 'brainstorm',
    });
    expect(res.status).toBe(400);
    expect((await get('/api/boards/ar')).status).toBe(404);
  });

  test('a stored template made invalid is refused and leaves no board', async () => {
    await createBoard('src');
    const saved = (await (await send('/api/templates', { fromBoard: 'src', name: 'Mine' })).json()) as {
      id: string;
      setup: { statuses: unknown[] };
    };
    const t = (await store.accounts.getTemplate(saved.id)) as NonNullable<
      Awaited<ReturnType<typeof store.accounts.getTemplate>>
    >;
    t.setup.statuses = [];
    await store.accounts.putTemplate(t, {
      at: '2026-11-16T09:00:00.000Z',
      actor: { kind: 'person', personId: TEST_USER_ID },
      event: { type: 'template.set', templateId: t.id, name: t.name, version: t.version },
    });
    const res = await send('/api/boards', { id: 'bad', title: 'Bad', template: saved.id });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('template "Mine" is invalid');
    expect((await get('/api/boards/bad')).status).toBe(404);
  });

  test('replacing a template leaves boards made from it as they were', async () => {
    await createBoard('src');
    await command('src', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } });
    const saved = (await (await send('/api/templates', { fromBoard: 'src', name: 'Mine' })).json()) as { id: string };
    await send('/api/boards', { id: 'made', title: 'Made', template: saved.id });
    await command('src', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } });
    await send(`/api/templates/${saved.id}`, { fromBoard: 'src' }, {}, 'PUT');
    expect(await lanesOf('made')).toEqual(['Lane A']);
    const board = (await (await get('/api/boards/made')).json()) as Board;
    expect(board.template?.version).toBe(1);
  });
});
