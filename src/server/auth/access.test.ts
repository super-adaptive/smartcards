import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Role, User } from '../../shared/accounts';
import { stripRegistry } from '../../shared/boardTypes/fixture';
import type { CanvasCommand } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import { ROLE_DENIED } from '../../shared/permissions';
import type { Board, ChangeEntry, Command, Person } from '../../shared/types';
import { createApp } from '../app';
import { migrateGroups } from '../migrateGroups';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { createOrgState, type OrgState } from '../org';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { Connections } from './connections';
import { type Auth, createAuth } from './oidc';
import { ensureOnRoster } from './roster';
import { createSessions } from './sessions';
import { giveRole, signIn } from './testing';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const NOW = '2026-10-31T06:17:48.551Z';
const LANE: Command = { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } };

let dir: string;
let backend: FileBackend;
let store: BoardStore;
let auth: Auth;
let connections: Connections;
let app: Hono;
let mcp: ReturnType<typeof vi.fn<(req: Request) => Promise<Response>>>;
let sessions: ReturnType<typeof createSessions>;

const loginOn = (on: BoardStore) =>
  createAuth({
    config: {
      host: '127.0.0.1',
      port: 4020,
      publicUrl: PUBLIC_URL,
      oidc: { issuer: 'https://login.example.com/tenant', clientId: 'id', clientSecret: 'secret' },
      storage: `file:${dir}`,
    },
    store: on,
    now: () => NOW,
  });

function build(clientDir?: string) {
  app = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, auth, clientDir, mcp });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-access-'));
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend);
  auth = loginOn(store);
  sessions = createSessions(backend.accounts, () => NOW);
  connections = auth.connections;
  mcp = vi.fn(async () => new Response('mcp'));
  build();
  await store.create('b1', 'Board');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const userOf = (role: Role, name = `${role} Person`): User => ({
  id: `u-${role}`,
  issuer: 'https://login.example.com/tenant',
  subject: `sub-${role}`,
  email: null,
  name,
  role,
  disabled: false,
  createdAt: NOW,
  lastLoginAt: NOW,
});

/** A stored user with a real session; the returned value is their Cookie header. */
async function signedIn(user: User): Promise<string> {
  const cookie = await signIn(store, sessions, user);
  await giveRole(store, user.id, user.role === 'admin' ? 'superadmin' : user.role);
  return cookie;
}
const as = (role: Role) => signedIn(userOf(role));

const get = (path: string, cookie?: string, headers: Record<string, string> = {}) =>
  app.request(`${PUBLIC_URL}${path}`, { headers: { host: HOST, ...(cookie ? { cookie } : {}), ...headers } });
const send = (path: string, body: unknown, cookie?: string, type = 'application/json') =>
  app.request(`${PUBLIC_URL}${path}`, {
    method: 'POST',
    headers: { host: HOST, 'content-type': type, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const command = (cookie: string | undefined, cmd: Command = LANE, extra: object = {}) =>
  send('/api/boards/b1/commands', { command: cmd, ...extra }, cookie);
const retitle = (title: string): Command => ({ type: 'config.update', patch: { title } });
const createCard = (id: string): Command => ({ type: 'card.create', card: { id, title: id, laneId: 'lane-a' } });
const peopleIds = () => store.get('b1').people.map((p) => p.id);
const rosterChanges = () =>
  store.changes('b1').filter((e) => e.command.type === 'config.update' && e.command.patch.people);
const fails = async (res: Response, status: number) => {
  expect(res.status).toBe(status);
  const body = (await res.json()) as { ok: boolean; error: unknown };
  expect(body.ok).toBe(false);
  expect(typeof body.error).toBe('string');
};

/** Reads until the stream ends, failing rather than hanging when it never does. */
async function untilEnd(res: Response): Promise<string> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), deadline - Date.now()));
    const next = await Promise.race([reader.read(), timeout]);
    if (next === 'timeout') break;
    if (next.done) return text;
    text += decoder.decode(next.value);
  }
  throw new Error(`the stream did not end; so far: ${text}`);
}

/** Counts what subscribes and unsubscribes on the store, so a leaked listener shows. */
function countListeners() {
  const count = { open: 0 };
  const subscribe = store.subscribe.bind(store);
  vi.spyOn(store, 'subscribe').mockImplementation((boardId, fn) => {
    const off = subscribe(boardId, fn);
    count.open++;
    return () => {
      count.open--;
      off();
    };
  });
  return count;
}

describe('GET /api/me', () => {
  test('tells who is signed in and whether they are an organisation admin now, and is never cached', async () => {
    const cookie = await as('editor');
    const res = await get('/api/me', cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      user: {
        id: 'u-editor',
        name: 'editor Person',
        email: null,
        orgAdmin: false,
        kind: 'member',
        mustChangePassword: false,
        hasPassword: false,
      },
      oidc: { label: expect.any(String) },
      policies: { createCanvas: 'orgAdmins', createBoard: 'members' },
      override: null,
    });
    await backend.accounts.putUser({ ...userOf('editor'), orgAdmin: true });
    const again = (await (await get('/api/me', cookie)).json()) as { user: { orgAdmin: boolean } };
    expect(again.user.orgAdmin).toBe(true);
  });

  test('is a 401 without a session', async () => {
    await fails(await get('/api/me'), 401);
  });
});

describe('without a session', () => {
  test.each([
    ['GET', '/api/boards'],
    ['POST', '/api/boards'],
    ['GET', '/api/boards/b1'],
    ['POST', '/api/boards/b1/commands'],
    ['GET', '/api/boards/b1/changes'],
    ['GET', '/api/boards/b1/snapshots/x'],
    ['GET', '/api/boards/b1/events'],
    ['GET', '/api'],
    ['GET', '/api/nothing-here'],
    ['GET', '/api/boards/not-a-board'],
  ])('%s %s gives 401', async (method, path) => {
    await fails(method === 'GET' ? await get(path) : await send(path, {}), 401);
  });

  test('a write in any content type gives 401', async () => {
    await fails(await send('/api/boards', {}, undefined, 'text/plain'), 401);
  });

  test('a session cookie that names no session gives 401', async () => {
    await fails(await get('/api/boards', 'sab_session=nonsense'), 401);
  });

  test('the /auth routes are not behind it', async () => {
    expect((await send('/auth/logout', {})).status).toBe(204);
    expect((await get('/auth/callback')).status).toBe(400);
  });
});

describe('/mcp', () => {
  test.each(['GET', 'POST', 'DELETE'])('%s gives 401, with or without a session', async (method) => {
    const cookie = await as('admin');
    for (const c of [undefined, cookie]) {
      const res = await app.request(`${PUBLIC_URL}/mcp`, {
        method,
        headers: { host: HOST, 'content-type': 'application/json', ...(c ? { cookie: c } : {}) },
        body: method === 'POST' ? '{}' : undefined,
      });
      await fails(res, 401);
    }
    expect(mcp).not.toHaveBeenCalled();
  });

  test('a non-JSON POST gives 401 too', async () => {
    await fails(await send('/mcp', {}, await as('admin'), 'text/plain'), 401);
    expect(mcp).not.toHaveBeenCalled();
  });
});

describe('the client', () => {
  const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

  beforeEach(async () => {
    const clientDir = join(dir, 'dist');
    await mkdir(join(clientDir, 'assets'), { recursive: true });
    await writeFile(join(clientDir, 'index.html'), '<html>client</html>');
    await writeFile(join(clientDir, 'assets', 'app.js'), 'console.log(1)');
    build(clientDir);
  });

  test('an unauthenticated browser goes to login and keeps where it was going', async () => {
    const root = await get('/', undefined, HTML);
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/auth/login?returnTo=%2F');
    const deep = await get('/boards/b1?view=mine', undefined, HTML);
    expect(deep.status).toBe(302);
    expect(deep.headers.get('location')).toBe(`/auth/login?returnTo=${encodeURIComponent('/boards/b1?view=mine')}`);
    expect((await get('/index.html', undefined, HTML)).status).toBe(302);
  });

  test('a signed-in browser gets the page', async () => {
    const res = await get('/', await as('viewer'), HTML);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<html>client</html>');
  });

  test('a stale session goes to login too', async () => {
    expect((await get('/', 'sab_session=nonsense', HTML)).status).toBe(302);
  });

  test('assets stay public, even when opened as a page', async () => {
    for (const headers of [{ accept: '*/*' }, HTML]) {
      const res = await get('/assets/app.js', undefined, headers);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('console.log(1)');
    }
  });

  test('an API call that accepts HTML still gets 401, not a redirect', async () => {
    await fails(await get('/api/boards', undefined, HTML), 401);
  });
});

describe('a viewer', () => {
  test('can read and watch', async () => {
    const cookie = await as('viewer');
    expect((await get('/api/boards', cookie)).status).toBe(200);
    expect((await get('/api/boards/b1', cookie)).status).toBe(200);
    expect((await get('/api/boards/b1/changes', cookie)).status).toBe(200);
    const events = await get('/api/boards/b1/events', cookie);
    expect(events.status).toBe(200);
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    await events.body?.cancel();
  });

  test('cannot write or create boards', async () => {
    const cookie = await as('viewer');
    await fails(await command(cookie), 403);
    await fails(await send('/api/boards', { id: 'b2', title: 'Two' }, cookie), 403);
    expect(store.changes('b1')).toEqual([]);
    expect(store.list().map((b) => b.id)).toEqual(['b1']);
  });

  test('is never added to the roster', async () => {
    const cookie = await as('viewer');
    await get('/api/boards/b1', cookie);
    await fails(await command(cookie), 403);
    expect(peopleIds()).not.toContain('u-viewer');
    expect(store.changes('b1')).toEqual([]);
  });

  test('cannot undo: an inverse is refused like any other write', async () => {
    const editor = await as('editor');
    const { change } = (await (await command(editor)).json()) as { change: ChangeEntry };
    await fails(await command(await as('viewer'), change.inverse as Command), 403);
    expect((await command(editor, change.inverse as Command)).status).toBe(200);
  });
});

describe('canvases under login', () => {
  const rename = { command: { type: 'canvas.update', patch: { name: 'Renamed' } } };

  test('a viewer and an editor read them but cannot create or change them', async () => {
    for (const role of ['viewer', 'editor'] as const) {
      const cookie = await as(role);
      expect((await get('/api/canvases', cookie)).status).toBe(200);
      const created = await send('/api/canvases', { id: 'ops', name: 'Ops' }, cookie);
      expect(created.status).toBe(403);
      expect(((await created.json()) as { error: string }).error).toBe(ROLE_DENIED);
      await fails(await send('/api/canvases/default/commands', rename, cookie), 403);
    }
    expect(store.canvases.list().map((c) => c.id)).toEqual(['default']);
    // Only the migration's grants of their roles.
    expect(store.canvases.changes('default').filter((c) => c.actor.kind === 'person')).toEqual([]);
  });

  test('an admin creates and renames, recorded as that person', async () => {
    const user = userOf('admin');
    const cookie = await signedIn(user);
    expect((await send('/api/canvases', { id: 'ops', name: 'Ops' }, cookie)).status).toBe(201);
    const res = await send('/api/canvases/ops/commands', rename, cookie);
    expect(res.status).toBe(200);
    expect(store.canvases.changes('ops')[0]!.actor).toEqual({ kind: 'person', personId: user.id });
  });

  // Characterisation tests: the canvas commands route already requires manageCanvas for every command.
  test('under login only an admin may change areas', async () => {
    const area = { type: 'area.add', area: { id: 'a1', title: 'Area', x: 0, y: 0, width: 480, height: 320 } };
    const refused = await send('/api/canvases/default/commands', { command: area }, await as('editor'));
    await fails(refused, 403);
    expect(store.canvases.get('default').areas).toEqual([]);
    const admin = userOf('admin');
    const ok = await send('/api/canvases/default/commands', { command: area }, await signedIn(admin));
    expect(ok.status).toBe(200);
    expect(store.canvases.changes('default').at(-1)!.actor).toEqual({ kind: 'person', personId: admin.id });
  });

  test('a placement with hand-made areaRects needs manageCanvas, so an editor is refused', async () => {
    const actor = { kind: 'person' as const, personId: 'u-admin' };
    await store.canvases.apply(
      'default',
      { type: 'area.add', area: { id: 'a1', title: 'Area', x: 0, y: 0, width: 480, height: 320 } },
      actor,
    );
    const editor = await as('editor');
    const version = store.canvases.get('default').version;
    const grow = {
      type: 'canvas.placeBoard',
      boardId: 'b1',
      x: 10,
      y: 10,
      areaId: 'a1',
      areaRects: [{ areaId: 'a1', x: 0, y: 0, width: 4000, height: 4000 }],
    };
    await fails(await send('/api/canvases/default/commands', { command: grow }, editor), 403);
    expect(store.canvases.get('default').version).toBe(version);
    expect(store.canvases.get('default').areas[0]!.width).toBe(480);
  });
});

describe('an editor', () => {
  test('a member writes on an open board and creates boards, but does not change its settings', async () => {
    const cookie = await as('editor');
    expect((await command(cookie)).status).toBe(200);
    // Board settings are the board admin's, refused inside the board's queue turn.
    await fails(await command(cookie, retitle('Renamed')), 403);
    expect(store.get('b1').title).toBe('Board');
    expect((await send('/api/boards', { id: 'b2', title: 'Two' }, cookie)).status).toBe(201);
  });

  test('a demotion applies on the next request', async () => {
    const cookie = await as('editor');
    await giveRole(store, 'u-editor', 'admin');
    expect((await command(cookie, retitle('Yes'))).status).toBe(200);
    // Someone else stays admin, so the editor's removal isn't the last one.
    await as('admin');
    await store.apply('b1', { type: 'board.removeAdmin', userId: 'u-editor' }, MIGRATION_ACTOR);
    await fails(await command(cookie, retitle('Nope')), 403);
    expect(store.get('b1').title).toBe('Yes');
  });
});

describe('an admin', () => {
  test('can create boards, and can write', async () => {
    const cookie = await as('admin');
    const res = await send('/api/boards', { id: 'b2', title: 'Two' }, cookie);
    expect(res.status).toBe(201);
    expect(store.get('b2').title).toBe('Two');
    expect((await command(cookie)).status).toBe(200);
  });
});

describe('actors', () => {
  test('a body naming another actor is ignored', async () => {
    const res = await command(await as('editor'), LANE, { actor: { kind: 'person', personId: 'p-someone-else' } });
    expect(res.status).toBe(200);
    const { change } = (await res.json()) as { change: ChangeEntry };
    expect(change.actor).toEqual({ kind: 'person', personId: 'u-editor' });
    expect(change.principal).toBe('u-editor');
    expect(JSON.stringify(store.changes('b1'))).not.toContain('p-someone-else');
  });

  test('a malformed actor is not an error, and neither is none at all', async () => {
    const cookie = await as('editor');
    expect((await command(cookie, LANE, { actor: 'not an actor' })).status).toBe(200);
    expect((await command(cookie, { type: 'lane.create', lane: { id: 'lane-b', title: 'B' } })).status).toBe(200);
  });

  test('a malformed command is still refused, and writes nothing', async () => {
    const cookie = await as('editor');
    await fails(await send('/api/boards/b1/commands', { command: 'nope' }, cookie), 400);
    expect(store.changes('b1')).toEqual([]);
  });

  test('a write to a board that does not exist gives 404', async () => {
    await fails(await send('/api/boards/nope/commands', { command: LANE }, await as('editor')), 404);
  });
});

describe('the roster', () => {
  test('an editor opening a board is added once, as a logged change by themselves', async () => {
    const cookie = await signedIn(userOf('editor', 'Ada Lovelace'));
    const res = await get('/api/boards/b1', cookie);
    expect(res.status).toBe(200);
    const board = (await res.json()) as Board;
    expect(board.people).toContainEqual({ id: 'u-editor', name: 'Ada Lovelace', initials: 'AL' });

    await get('/api/boards/b1', cookie);
    const [change, ...rest] = rosterChanges();
    expect(rest).toEqual([]);
    expect(change?.actor).toEqual({ kind: 'person', personId: 'u-editor' });
    expect(change?.principal).toBe('u-editor');
  });

  test('an admin is added the same way', async () => {
    await get('/api/boards/b1', await as('admin'));
    expect(peopleIds()).toContain('u-admin');
  });

  test('a first write without an open adds them before the write', async () => {
    expect((await command(await as('editor'))).status).toBe(200);
    expect(peopleIds()).toContain('u-editor');
    expect(store.changes('b1').map((e) => e.command.type)).toEqual(['config.update', 'lane.create']);
  });

  test('parallel opens by one person add them once', async () => {
    const cookie = await as('editor');
    await Promise.all([1, 2, 3, 4, 5].map(() => get('/api/boards/b1', cookie)));
    expect(peopleIds().filter((id) => id === 'u-editor')).toHaveLength(1);
    expect(rosterChanges()).toHaveLength(1);
  });

  test('a whole room opening at once keeps everyone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = peopleIds();
    const users = Array.from({ length: 20 }, (_, i) => ({
      ...userOf('editor', `Editor ${i}`),
      id: `u-${i}`,
      subject: `s-${i}`,
    }));
    const cookies = await Promise.all(users.map(signedIn));
    const results = await Promise.all(cookies.map((cookie) => get('/api/boards/b1', cookie)));
    expect(results.map((r) => r.status)).toEqual(users.map(() => 200));
    expect(error).not.toHaveBeenCalled();
    expect(new Set(peopleIds())).toEqual(new Set([...before, ...users.map((u) => u.id)]));
    expect(rosterChanges()).toHaveLength(20);
  });

  test('opening a board that does not exist gives 404 and logs nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await fails(await get('/api/boards/nope', await as('editor')), 404);
    expect(error).not.toHaveBeenCalled();
  });

  test('someone removed through board settings comes back on their next open', async () => {
    const cookie = await as('editor');
    await get('/api/boards/b1', cookie);
    const admin = await as('admin');
    await get('/api/boards/b1', admin);
    const without = store.get('b1').people.filter((p) => p.id !== 'u-editor');
    expect((await command(admin, { type: 'config.update', patch: { people: without } })).status).toBe(200);
    expect(peopleIds()).not.toContain('u-editor');
    await get('/api/boards/b1', cookie);
    expect(peopleIds()).toContain('u-editor');
  });

  test('a roster failure on open is logged and the board is still served', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cookie = await as('editor');
    vi.spyOn(store, 'apply').mockRejectedValueOnce(new Error('disk full'));
    const res = await get('/api/boards/b1', cookie);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Board).people.map((p) => p.id)).not.toContain('u-editor');
    expect(error).toHaveBeenCalledTimes(1);
    // The next open tries again.
    await get('/api/boards/b1', cookie);
    expect(peopleIds()).toContain('u-editor');
  });

  test('a roster failure on a write fails the write', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cookie = await as('editor');
    vi.spyOn(store, 'apply').mockRejectedValueOnce(new Error('disk full'));
    await fails(await command(cookie), 500);
    expect(error).toHaveBeenCalledTimes(1);
    expect(store.changes('b1')).toEqual([]);
  });
});

describe("a person's name comes from their login", () => {
  const people = (entries: Person[]): Command => ({ type: 'config.update', patch: { people: entries } });
  const batch = (...commands: Command[]): Command => ({ type: 'batch', commands });
  const roster = () => store.get('b1').people;
  const renamed = (id: string) => roster().map((p) => (p.id === id ? { ...p, name: 'Forged' } : p));
  const reinitialled = (id: string) => roster().map((p) => (p.id === id ? { ...p, initials: 'ZZ' } : p));
  const planted: Person = { id: 'u-planted', name: 'Planted', initials: 'PL' };
  let editor: string;

  beforeEach(async () => {
    editor = await as('editor');
    // Board settings are a board ADMIN's: these tests are about what such a user may write to the roster.
    await giveRole(store, 'u-editor', 'admin');
    await get('/api/boards/b1', editor);
    await get('/api/boards/b1', await as('admin'));
  });

  const refused = async (cookie: string, cmd: Command) => {
    const before = store.get('b1');
    await fails(await command(cookie, cmd), 403);
    expect(store.get('b1')).toEqual(before);
  };

  test.each([
    ['the name of another user', () => renamed('u-admin')],
    ['the initials of another user', () => reinitialled('u-admin')],
    ['their own name', () => renamed('u-editor')],
    ['their own initials', () => reinitialled('u-editor')],
    ['a new entry for someone else', () => [...roster(), planted]],
  ])('%s is refused', async (_, entries) => {
    await refused(editor, people(entries()));
    await refused(editor, batch(retitle('T'), people(entries())));
  });

  test('an admin is held to the same rule', async () => {
    await refused(await as('admin'), people(renamed('u-editor')));
  });

  test('removing and adding back in one batch cannot rename', async () => {
    const without = (id: string) => roster().filter((p) => p.id !== id);
    await refused(editor, batch(people(without('u-admin')), people(renamed('u-admin'))));
    await refused(editor, batch(people(without('u-editor')), people(renamed('u-editor'))));
  });

  test('removing yourself and coming back under another name is refused', async () => {
    const forged = renamed('u-editor').find((p) => p.id === 'u-editor') as Person;
    const without = roster().filter((p) => p.id !== 'u-editor');
    expect((await command(editor, people(without))).status).toBe(200);
    // The write itself rejoins them first, so this is an ordinary rename by then.
    await fails(await command(editor, people([...without, forged])), 403);
    expect(roster().find((p) => p.id === 'u-editor')?.name).toBe('editor Person');
  });

  test('a malformed roster change is still a 400', async () => {
    const malformed = { type: 'config.update', patch: { people: [null] } } as unknown as Command;
    expect((await command(editor, batch(malformed))).status).toBe(400);
    expect((await command(editor, malformed)).status).toBe(400);
  });

  test('removing someone else stays allowed, and they rejoin on their next open', async () => {
    const admin = await as('admin');
    const without = roster().filter((p) => p.id !== 'u-admin');
    expect((await command(editor, people(without))).status).toBe(200);
    expect(peopleIds()).not.toContain('u-admin');
    await get('/api/boards/b1', admin);
    expect(peopleIds()).toContain('u-admin');
  });

  test('other changes to the list keep working, with users left as they are', async () => {
    const res = await command(editor, people([...roster(), { id: 'p-new', name: 'New', initials: 'NE' }]));
    expect(res.status).toBe(200);
    expect(peopleIds()).toContain('p-new');
  });

  test('an entry without the user prefix behaves as today', async () => {
    await command(editor, people([...roster(), { id: 'p-old', name: 'Old', initials: 'OL' }]));
    expect((await command(editor, people(renamed('p-old')))).status).toBe(200);
    expect(roster().find((p) => p.id === 'p-old')?.name).toBe('Forged');
  });

  test('a normal join still works', async () => {
    const res = await get(
      '/api/boards/b1',
      await signedIn({ ...userOf('editor', 'New Joiner'), id: 'u-joiner', subject: 's-j' }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as Board).people).toContainEqual({ id: 'u-joiner', name: 'New Joiner', initials: 'NJ' });
  });
});

describe('HEAD', () => {
  const head = (path: string, cookie?: string) =>
    app.request(`${PUBLIC_URL}${path}`, { method: 'HEAD', headers: { host: HOST, ...(cookie ? { cookie } : {}) } });

  test('on the event stream answers with headers only and leaves no listener', async () => {
    const count = countListeners();
    const res = await head('/api/boards/b1/events', await as('viewer'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.body).toBeNull();
    expect(store.subscribe).not.toHaveBeenCalled();
    expect(count.open).toBe(0);
  });

  test('on the event stream still answers like GET when refused', async () => {
    expect((await head('/api/boards/b1/events')).status).toBe(401);
    expect((await head('/api/boards/nope/events', await as('viewer'))).status).toBe(404);
  });

  test('on a board does not add an editor to the roster', async () => {
    expect((await head('/api/boards/b1', await as('editor'))).status).toBe(200);
    expect(store.changes('b1')).toEqual([]);
  });
});

describe('ensureOnRoster', () => {
  const user = userOf('editor', 'Ada');

  test('retries a conflict against the current list', async () => {
    const apply = store.apply.bind(store);
    const spy = vi.spyOn(store, 'apply');
    spy.mockImplementationOnce(async (...args) => {
      // Someone else joins between the read and this write, which makes the patch stale.
      const people = [...store.get('b1').people, { id: 'p-x', name: 'X', initials: 'X' }];
      await apply('b1', { type: 'config.update', patch: { people } }, { kind: 'person', personId: 'p-x' });
      return apply(...args);
    });
    await ensureOnRoster(store, 'b1', user);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(peopleIds()).toEqual(expect.arrayContaining(['p-x', user.id]));
  });

  test('gives up on a conflict that does not clear', async () => {
    vi.spyOn(store, 'apply').mockRejectedValue(new CommandError('conflict', 'people changed; refetch and retry'));
    await expect(ensureOnRoster(store, 'b1', user)).rejects.toThrow('people changed');
  });

  test('does not retry anything else, and a failure does not block the next join', async () => {
    const spy = vi.spyOn(store, 'apply').mockRejectedValueOnce(new Error('disk full'));
    await expect(ensureOnRoster(store, 'b1', user)).rejects.toThrow('disk full');
    expect(spy).toHaveBeenCalledTimes(1);
    await ensureOnRoster(store, 'b1', user);
    expect(peopleIds()).toContain(user.id);
  });

  test('writes nothing for someone already on it', async () => {
    await ensureOnRoster(store, 'b1', user);
    const version = store.get('b1').version;
    await ensureOnRoster(store, 'b1', user);
    expect(store.get('b1').version).toBe(version);
  });

  test.each([
    ['Ada Lovelace', 'AL'],
    ['Ada', 'AD'],
    ['ada byron king', 'AB'],
  ])('the initials of %s are %s', async (name, initials) => {
    await ensureOnRoster(store, 'b1', { ...user, name });
    expect(store.get('b1').people.find((p) => p.id === user.id)?.initials).toBe(initials);
  });
});

describe('a write with a non-JSON content type', () => {
  test.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'])(
    '%s is refused',
    async (type) => {
      await fails(await send('/api/boards/b1/commands', { command: LANE }, await as('editor'), type), 415);
      await fails(await send('/api/boards', { id: 'b2', title: 'Two' }, await as('admin'), type), 415);
      // Only the fixture's own entry: the admin's role.
      expect(store.changes('b1').map((c) => c.command.type)).toEqual(['board.addAdmin']);
      expect(store.list().map((b) => b.id)).toEqual(['b1']);
    },
  );
});

describe('the change log', () => {
  test('replay ignores principal: a stale board.json catches up from a log that carries it', async () => {
    const cookie = await as('editor');
    await command(cookie);
    // What the reopen would migrate is migrated now, so the reopen only replays.
    await migrateGroups(store);
    const stale = await readFile(join(dir, 'b1', 'board.json'), 'utf8');
    await command(cookie, retitle('Newer'));
    const board = store.get('b1');
    const changes = store.changes('b1');
    await store.close();
    await writeFile(join(dir, 'b1', 'board.json'), stale);
    store = await BoardStore.open(new FileBackend(dir));
    expect(store.get('b1')).toEqual(board);
    expect(store.changes('b1')).toEqual(changes);
    const asked = changes.filter((e) => e.actor.kind === 'person');
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.every((e) => e.principal === 'u-editor')).toBe(true);
  });
});

describe('open streams', () => {
  test('disabling a user closes their open SSE stream', async () => {
    const count = countListeners();
    const user = userOf('viewer');
    const cookie = await signedIn(user);
    const res = await get('/api/boards/b1/events', cookie);
    expect(count.open).toBe(1);

    await backend.accounts.putUser({ ...user, disabled: true });
    connections.closeUser(user.id);
    await untilEnd(res);
    expect(count.open).toBe(0);
    await fails(await get('/api/boards', cookie), 401);
  });

  test("another user's stream stays open", async () => {
    const mine = await get('/api/boards/b1/events', await as('viewer'));
    const editor = await as('editor');
    const theirs = await get('/api/boards/b1/events', editor);
    connections.closeUser('u-viewer');
    await untilEnd(mine);

    await command(editor);
    const reader = (theirs.body as ReadableStream<Uint8Array>).getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('event: change');
    await reader.cancel();
  });

  test('a client that stopped reading is closed as well', async () => {
    const count = countListeners();
    const res = await get('/api/boards/b1/events', await as('viewer'));
    const editor = await as('editor');
    for (let i = 0; i < 3; i++) await command(editor, retitle(`T${i}`));
    connections.closeUser('u-viewer');
    expect(count.open).toBe(0);
    await untilEnd(res);
  });

  test('a client hanging up is forgotten: no listener left, and a later close does nothing', async () => {
    const count = countListeners();
    const res = await get('/api/boards/b1/events', await as('viewer'));
    await res.body?.cancel();
    await vi.waitFor(() => expect(count.open).toBe(0));
    expect(() => connections.closeUser('u-viewer')).not.toThrow();
    expect(count.open).toBe(0);
  });

  test('a user disabled while connecting does not keep a stream', async () => {
    const count = countListeners();
    const cookie = await as('viewer');
    const authenticate = auth.authenticate.bind(auth);
    vi.spyOn(auth, 'authenticate').mockImplementationOnce(authenticate).mockResolvedValueOnce(null);
    await fails(await get('/api/boards/b1/events', cookie), 401);
    expect(count.open).toBe(0);
  });

  test('a failure while connecting leaves nothing behind', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = countListeners();
    const cookie = await as('viewer');
    const authenticate = auth.authenticate.bind(auth);
    vi.spyOn(auth, 'authenticate')
      .mockImplementationOnce(authenticate)
      .mockRejectedValueOnce(new Error('storage down'));
    await fails(await get('/api/boards/b1/events', cookie), 500);
    expect(count.open).toBe(0);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test('a refresh that cannot read the user closes the stream, so the client reconnects and is checked again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const count = countListeners();
    const res = await get('/api/boards/b1/events', await as('viewer'));
    expect(count.open).toBe(1);
    vi.spyOn(auth.accounts, 'getUser').mockRejectedValueOnce(new Error('storage down'));
    connections.refresh('u-viewer');
    await untilEnd(res);
    expect(count.open).toBe(0);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test('an unknown board tracks nothing', async () => {
    const track = vi.spyOn(connections, 'track');
    await fails(await get('/api/boards/nope/events', await as('viewer')), 404);
    expect(track).not.toHaveBeenCalled();
  });
});

describe('Connections', () => {
  test('closeUser closes every stream of that user, tokens included, and only theirs', () => {
    const open = new Connections();
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    open.track('u1', undefined, a);
    open.track('u1', 't1', b);
    open.track('u2', undefined, c);
    open.closeUser('u1');
    expect(a).toHaveBeenCalledOnce();
    expect(b).toHaveBeenCalledOnce();
    expect(c).not.toHaveBeenCalled();
  });

  test('closeToken closes only that token', () => {
    const open = new Connections();
    const [a, b, c] = [vi.fn(), vi.fn(), vi.fn()];
    open.track('u1', undefined, a);
    open.track('u1', 't1', b);
    open.track('u1', 't2', c);
    open.closeToken('t1');
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledOnce();
    expect(c).not.toHaveBeenCalled();
  });

  test('a close that throws is logged and does not stop the rest', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const open = new Connections();
    const after = vi.fn();
    open.track('u1', undefined, () => {
      throw new Error('boom');
    });
    open.track('u1', undefined, after);
    open.closeUser('u1');
    expect(after).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(1);
  });

  test('refresh asks every stream of that user to check again, closes none, and skips those without a check', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const open = new Connections();
    const [close, mine, failing, theirs] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    open.track('u1', undefined, close, mine);
    open.track('u1', 't1', close, () => {
      failing();
      throw new Error('boom');
    });
    open.track('u1', undefined, close);
    open.track('u2', undefined, close, theirs);
    open.refresh('u1');
    expect(mine).toHaveBeenCalledOnce();
    expect(failing).toHaveBeenCalledOnce();
    expect(theirs).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    open.closeUser('u1');
    open.refresh('u1');
    expect(mine).toHaveBeenCalledOnce();
  });

  test('closes once, and not at all after untrack', () => {
    const open = new Connections();
    const [a, b] = [vi.fn(), vi.fn()];
    open.track('u1', undefined, a);
    open.track('u1', undefined, b)();
    open.closeUser('u1');
    open.closeUser('u1');
    expect(a).toHaveBeenCalledOnce();
    expect(b).not.toHaveBeenCalled();
  });
});

describe('roles over REST (R14 to R19)', () => {
  const MIGRATION = { kind: 'agent', agentId: 'migration', initiative: 'self' } as const;
  const onObeya = (cmd: CanvasCommand) => store.canvases.apply('obeya', cmd, MIGRATION);
  const onBoard = (boardId: string, cmd: Command) => store.apply(boardId, cmd, MIGRATION);
  /** A stored member account with a session; an organisation admin or a viewer only when asked. */
  const person = (name: string, over: Partial<User> = {}): Promise<string> =>
    signIn(store, sessions, {
      ...userOf('viewer', name),
      id: `u-${name}`,
      subject: `sub-${name}`,
      kind: 'member',
      orgAdmin: false,
      ...over,
    });
  const boardCommand = (boardId: string, cmd: Command, cookie: string) =>
    send(`/api/boards/${boardId}/commands`, { command: cmd }, cookie);
  const canvasCommand = (cmd: CanvasCommand, cookie: string) =>
    send('/api/canvases/obeya/commands', { command: cmd }, cookie);
  const outcome = async (res: Response) => [res.status, ((await res.json()) as { error?: string }).error];
  const patchUser = (id: string, body: unknown, cookie: string) =>
    app.request(`${PUBLIC_URL}/api/admin/users/${id}`, {
      method: 'PATCH',
      headers: { host: HOST, 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    });

  let org: OrgState;
  let as: Record<'ann' | 'bob' | 'carol' | 'frank' | 'dana' | 'root' | 'vic', string>;
  beforeEach(async () => {
    org = await createOrgState(store.accounts, () => NOW);
    store.attachOrg(org);
    app = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, auth, mcp, org });
    as = {
      ann: await person('ann'),
      bob: await person('bob'),
      carol: await person('carol'),
      frank: await person('frank'),
      dana: await person('dana'),
      root: await person('root', { orgAdmin: true }),
      vic: await person('vic', { kind: 'viewer' }),
    };
    await store.canvases.create('obeya', 'Obeya', '', MIGRATION, { admin: 'u-dana' });
    // customer-experience is open (Ann's); network-fleet is Bob's, restricted to its named editor Carol.
    for (const [id, admin] of [
      ['customer-experience', 'u-ann'],
      ['network-fleet', 'u-bob'],
    ] as const) {
      await store.create(id, id, { canvasId: 'obeya' });
      await onBoard(id, LANE);
      await onBoard(id, { type: 'board.addAdmin', userId: admin });
    }
    await onBoard('network-fleet', { type: 'board.setEditing', editing: 'named' });
    await onBoard('network-fleet', { type: 'board.addEditor', userId: 'u-carol' });
  });
  afterEach(() => org.close());

  test('everyone signed in reads every canvas and board; only what is missing is 404', async () => {
    for (const cookie of [as.frank, as.vic]) {
      expect((await get('/api/canvases/obeya', cookie)).status).toBe(200);
      expect((await get('/api/boards/network-fleet', cookie)).status).toBe(200);
      const canvases = (await (await get('/api/canvases', cookie)).json()) as { id: string }[];
      expect(canvases.map((c) => c.id)).toEqual(['default', 'obeya']);
    }
    expect(await outcome(await get('/api/canvases/nope', as.frank))).toEqual([404, 'canvas "nope" not found']);
    expect(await outcome(await get('/api/boards/nope', as.frank))).toEqual([404, 'board "nope" not found']);
    expect(await outcome(await get('/api/me?canvas=nope', as.root))).toEqual([404, 'canvas "nope" not found']);
  });

  test('a member edits an open board and gets 403 on a named one; its named editor gets 200', async () => {
    expect((await boardCommand('customer-experience', createCard('c1'), as.frank)).status).toBe(200);
    expect(await outcome(await boardCommand('network-fleet', createCard('c2'), as.frank))).toEqual([403, ROLE_DENIED]);
    expect((await boardCommand('network-fleet', createCard('c3'), as.carol)).status).toBe(200);
    expect(store.get('network-fleet').cards.map((c) => c.id)).toEqual(['c3']);
  });

  test('a viewer-kind account on the access lists still gets 403 (Review focus 3)', async () => {
    await store.accounts.setKind('u-carol', 'viewer', { at: NOW, actor: MIGRATION });
    expect(await outcome(await boardCommand('network-fleet', createCard('c1'), as.carol))).toEqual([403, ROLE_DENIED]);
    expect(await outcome(await boardCommand('customer-experience', createCard('c1'), as.vic))).toEqual([
      403,
      ROLE_DENIED,
    ]);
    // REST keeps the one text whatever the reason (Ruling T4-b is MCP's wording).
    expect(await outcome(await canvasCommand({ type: 'canvas.update', patch: { name: 'X' } }, as.vic))).toEqual([
      403,
      ROLE_DENIED,
    ]);
    expect(await outcome(await send('/api/boards', { id: 'vb', title: 'V', canvasId: 'obeya' }, as.vic))).toEqual([
      403,
      ROLE_DENIED,
    ]);
  });

  test('a canvas admin is refused board settings, and arranges boards and the canvas', async () => {
    expect(await outcome(await boardCommand('customer-experience', retitle('No'), as.dana))).toEqual([
      403,
      ROLE_DENIED,
    ]);
    expect((await boardCommand('customer-experience', retitle('By Ann'), as.ann)).status).toBe(200);
    const rename: CanvasCommand = { type: 'canvas.update', patch: { name: 'Renamed' } };
    expect(await outcome(await canvasCommand(rename, as.ann))).toEqual([403, ROLE_DENIED]);
    expect((await canvasCommand(rename, as.dana)).status).toBe(200);
    const place = (boardId: string, y = boardId === 'network-fleet' ? 5000 : 9000): CanvasCommand => ({
      type: 'canvas.placeBoard',
      boardId,
      x: 0,
      y,
    });
    expect((await canvasCommand(place('network-fleet'), as.dana)).status).toBe(200);
    expect((await canvasCommand(place('customer-experience'), as.ann)).status).toBe(200);
    expect(await outcome(await canvasCommand(place('network-fleet'), as.ann))).toEqual([403, ROLE_DENIED]);
  });

  test('an organisation admin gets 403 on config.update without the override and 200 with it, marked in the log', async () => {
    expect(await outcome(await boardCommand('network-fleet', retitle('No'), as.root))).toEqual([403, ROLE_DENIED]);
    const override = await org.startOverride({ id: 'u-root' }, 'Bob is away');
    expect((await boardCommand('network-fleet', retitle('Rescued'), as.root)).status).toBe(200);
    expect(store.changes('network-fleet').at(-1)).toMatchObject({
      actor: { kind: 'person', personId: 'u-root' },
      principal: 'u-root',
      override: override.id,
    });
    expect((await canvasCommand({ type: 'canvas.update', patch: { name: 'X' } }, as.root)).status).toBe(200);
    expect(store.canvases.changes('obeya').at(-1)?.override).toBe(override.id);
    await org.stopOverride({ id: 'u-root' });
    expect(await outcome(await boardCommand('network-fleet', retitle('Again'), as.root))).toEqual([403, ROLE_DENIED]);
  });

  test('board access is changed by its board admin, with the account checks in the turn (R12)', async () => {
    const add = (userId: string): Command => ({ type: 'board.addEditor', userId });
    expect(await outcome(await boardCommand('network-fleet', add('u-frank'), as.carol))).toEqual([403, ROLE_DENIED]);
    expect((await boardCommand('network-fleet', add('u-frank'), as.bob)).status).toBe(200);
    expect(await outcome(await boardCommand('network-fleet', add('u-nobody'), as.bob))).toEqual([
      400,
      'no user "u-nobody"',
    ]);
    expect(await outcome(await boardCommand('network-fleet', add('u-vic'), as.bob))).toEqual([
      400,
      "a viewer can't be a named editor",
    ]);
    expect(
      await outcome(await boardCommand('network-fleet', { type: 'board.addAdmin', userId: 'u-vic' }, as.bob)),
    ).toEqual([400, "a viewer can't be a board admin"]);
    const canvasAdmin = (userId: string): CanvasCommand => ({ type: 'canvas.addAdmin', userId });
    expect(await outcome(await canvasCommand(canvasAdmin('u-vic'), as.dana))).toEqual([
      400,
      "a viewer can't be a canvas admin",
    ]);
    expect(await outcome(await canvasCommand(canvasAdmin('u-nobody'), as.dana))).toEqual([400, 'no user "u-nobody"']);
    expect(await outcome(await canvasCommand(canvasAdmin('u-frank'), as.bob))).toEqual([403, ROLE_DENIED]);
    expect((await canvasCommand(canvasAdmin('u-frank'), as.dana)).status).toBe(200);
    expect(store.canvases.get('obeya').admins).toEqual(['u-dana', 'u-frank']);
  });

  test('POST /api/boards makes the creator its only admin, under the createBoard policy (R17)', async () => {
    const create = (id: string, cookie: string) =>
      send('/api/boards', { id, title: `Board ${id}`, canvasId: 'obeya' }, cookie);
    expect((await create('frank-board', as.frank)).status).toBe(201);
    expect(store.get('frank-board').access).toEqual({ admins: ['u-frank'], editors: [], editing: 'everyone' });
    expect(await outcome(await create('vic-board', as.vic))).toEqual([403, ROLE_DENIED]);
    await org.setPolicy({ id: 'u-root' }, 'createBoard', 'canvasAdmins');
    expect(await outcome(await create('frank-two', as.frank))).toEqual([403, ROLE_DENIED]);
    expect((await create('dana-board', as.dana)).status).toBe(201);
    expect(store.get('dana-board').access?.admins).toEqual(['u-dana']);
    expect(store.list().map((b) => b.id)).not.toContain('frank-two');
  });

  describe('a brainstorm board', () => {
    const create = (id: string, cookie: string) =>
      send('/api/boards', { id, title: 'Ideas', canvasId: 'obeya', type: 'brainstorm' }, cookie);

    test('a member creates a brainstorm board and is its board admin', async () => {
      expect((await create('ideas', as.ann)).status).toBe(201);
      expect(store.get('ideas').type).toBe('brainstorm');
      expect(store.get('ideas').access).toEqual({ admins: ['u-ann'], editors: [], editing: 'everyone' });
    });

    test('under createBoard canvasAdmins a member is refused', async () => {
      await org.setPolicy({ id: 'u-root' }, 'createBoard', 'canvasAdmins');
      expect(await outcome(await create('ideas', as.ann))).toEqual([403, ROLE_DENIED]);
      expect(store.list().map((b) => b.id)).not.toContain('ideas');
    });

    test("restoring a rejected proposal is the facilitator's, a withdrawn one an editor's", async () => {
      expect((await create('ideas', as.ann)).status).toBe(201);
      const on = (cmd: Command, cookie: string, extra: object = {}) =>
        send('/api/boards/ideas/commands', { command: cmd, ...extra }, cookie);
      for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) {
        const card = { id, laneId: 'ideas', title: id, x: 100 + i * 300, y: 100 };
        expect((await on({ type: 'card.create', card }, as.frank)).status).toBe(200);
      }
      const proposeOf = async (cardIds: string[]) => {
        const res = await on({ type: 'brainstorm.propose', title: 'T', description: '', cardIds }, as.frank);
        expect(res.status).toBe(200);
        return ((await res.json()) as { change: ChangeEntry }).change.command as { proposalId: string };
      };
      const changeOf = async (res: Response) => {
        expect(res.status).toBe(200);
        return ((await res.json()) as { change: ChangeEntry }).change;
      };
      const rejected = await changeOf(
        await on({ type: 'brainstorm.reject', proposalId: (await proposeOf(['a', 'b'])).proposalId }, as.ann),
      );
      const withdrawn = await changeOf(
        await on({ type: 'brainstorm.withdraw', proposalId: (await proposeOf(['c', 'd'])).proposalId }, as.frank),
      );
      const undo = (change: ChangeEntry, cookie: string) => on(change.inverse as Command, cookie, { undo: true });
      expect(await outcome(await undo(rejected, as.frank))).toEqual([403, ROLE_DENIED]);
      expect((await undo(withdrawn, as.frank)).status).toBe(200);
      expect((await undo(rejected, as.ann)).status).toBe(200);
      expect(store.get('ideas').brainstorm?.proposals.map((p) => p.cardIds)).toEqual([
        ['c', 'd'],
        ['a', 'b'],
      ]);
    });
  });

  test("a story map copies its main board's access and adds its creator as admin", async () => {
    const res = await send(
      '/api/boards',
      { id: 'nf-map', title: 'Map', canvasId: 'obeya', type: 'story-map', mainBoardId: 'network-fleet' },
      as.carol,
    );
    expect(res.status).toBe(201);
    expect(store.get('nf-map').access).toEqual({
      admins: ['u-bob', 'u-carol'],
      editors: ['u-carol'],
      editing: 'named',
    });
    // Frank may not edit the main board, so he may not make its story map.
    const frank = await send(
      '/api/boards',
      { id: 'nf-map-2', title: 'Map', canvasId: 'obeya', type: 'story-map', mainBoardId: 'network-fleet' },
      as.frank,
    );
    expect(await outcome(frank)).toEqual([403, ROLE_DENIED]);
  });

  test('POST /api/canvases follows the createCanvas policy and makes the creator its only canvas admin', async () => {
    expect(await outcome(await send('/api/canvases', { id: 'ops', name: 'Ops' }, as.frank))).toEqual([
      403,
      ROLE_DENIED,
    ]);
    expect((await send('/api/canvases', { id: 'ops', name: 'Ops' }, as.root)).status).toBe(201);
    expect(store.canvases.get('ops').admins).toEqual(['u-root']);
    await org.setPolicy({ id: 'u-root' }, 'createCanvas', 'members');
    expect((await send('/api/canvases', { id: 'lab', name: 'Lab' }, as.frank)).status).toBe(201);
    expect(store.canvases.get('lab').admins).toEqual(['u-frank']);
    expect(await outcome(await send('/api/canvases', { id: 'vic', name: 'Vic' }, as.vic))).toEqual([403, ROLE_DENIED]);
  });

  test("the last board admin can't become a viewer, and can be disabled (R12, R13)", async () => {
    expect(await outcome(await patchUser('u-bob', { kind: 'viewer' }, as.root))).toEqual([
      409,
      '"u-bob" is the last board admin of "network-fleet"',
    ]);
    expect((await store.accounts.getUser('u-bob'))?.kind).not.toBe('viewer');
    // A second admin who is enabled lets the kind change through.
    await onBoard('network-fleet', { type: 'board.addAdmin', userId: 'u-carol' });
    expect((await patchUser('u-carol', { disabled: true }, as.root)).status).toBe(200);
    expect(await outcome(await patchUser('u-bob', { kind: 'viewer' }, as.root))).toEqual([
      409,
      '"u-bob" is the last board admin of "network-fleet"',
    ]);
    expect((await patchUser('u-bob', { disabled: true }, as.root)).status).toBe(200);
    expect(store.get('network-fleet').access?.admins).toEqual(['u-bob', 'u-carol']);
    // Frank admins nothing, so he may become a viewer.
    expect((await patchUser('u-frank', { kind: 'viewer' }, as.root)).status).toBe(200);
  });

  test('view.* over REST: board views are its board admin’s, area and canvas views the canvas admin’s', async () => {
    await onObeya({ type: 'area.add', area: { id: 'ar', title: 'Area', x: 0, y: 0, width: 1900, height: 1100 } });
    const target = { kind: 'viewport', x: 0, y: 0, zoom: 1 };
    const add = (id: string, scope: object): CanvasCommand =>
      ({ type: 'view.add', view: { id, name: id, target, scope } }) as CanvasCommand;
    const board = { kind: 'board', boardId: 'network-fleet' };
    const area = { kind: 'area', areaId: 'ar' };
    const canvas = { kind: 'canvas' };
    expect(await outcome(await canvasCommand(add('by-carol', board), as.carol))).toEqual([403, ROLE_DENIED]);
    expect(await outcome(await canvasCommand(add('dana-board', board), as.dana))).toEqual([403, ROLE_DENIED]);
    expect((await canvasCommand(add('bob-board', board), as.bob)).status).toBe(200);
    expect(await outcome(await canvasCommand(add('bob-area', area), as.bob))).toEqual([403, ROLE_DENIED]);
    expect(await outcome(await canvasCommand(add('bob-canvas', canvas), as.bob))).toEqual([403, ROLE_DENIED]);
    expect((await canvasCommand(add('dana-area', area), as.dana)).status).toBe(200);
    expect((await canvasCommand(add('dana-canvas', canvas), as.dana)).status).toBe(200);
    expect(store.canvases.get('obeya').views.map((v) => v.id)).toEqual(['bob-board', 'dana-area', 'dana-canvas']);
  });

  test("a board-scope view whose board left the canvas: a canvas admin removes it over REST, a board admin can't", async () => {
    // No flow moves or deletes a board, so the view comes from a stored entry (its board never on this canvas) and the
    // store is reopened on it, as a canvas whose board has gone would be read.
    const doc = store.canvases.get('obeya');
    const view = {
      id: 'gone-view',
      name: 'Gone',
      target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
      filter: null,
      scope: { kind: 'board', boardId: 'gone' },
      createdBy: { by: MIGRATION, at: NOW },
    } as const;
    const command = { type: 'view.add', view } as CanvasCommand;
    const seq = store.canvases.changes('obeya').length + 1;
    await backend.commitCanvas(
      'obeya',
      { seq, at: NOW, actor: MIGRATION, command, inverse: null },
      { ...doc, version: doc.version + 1, views: [...doc.views, view] },
    );
    org.close();
    await store.close();
    backend = new FileBackend(dir);
    store = await BoardStore.open(backend);
    auth = loginOn(store);
    org = await createOrgState(store.accounts, () => NOW);
    store.attachOrg(org);
    build();
    expect(store.canvases.get('obeya').views.map((v) => v.id)).toEqual(['gone-view']);

    const remove: CanvasCommand = { type: 'view.remove', viewId: 'gone-view', scope: view.scope };
    expect(await outcome(await canvasCommand(remove, as.bob))).toEqual([403, ROLE_DENIED]);
    expect(store.canvases.get('obeya').views.map((v) => v.id)).toEqual(['gone-view']);
    expect((await canvasCommand(remove, as.dana)).status).toBe(200);
    expect(store.canvases.get('obeya').views).toEqual([]);
    expect(store.canvases.changes('obeya').at(-1)?.actor).toEqual({ kind: 'person', personId: 'u-dana' });
  });

  test('/api/me?canvas= gives the canvas role and a role per board', async () => {
    const me = async (cookie: string, query = '?canvas=obeya') => (await get(`/api/me${query}`, cookie)).json();
    expect(await me(as.frank, '')).toEqual({
      user: {
        id: 'u-frank',
        name: 'frank',
        email: null,
        orgAdmin: false,
        kind: 'member',
        mustChangePassword: false,
        hasPassword: false,
      },
      oidc: { label: expect.any(String) },
      policies: { createCanvas: 'orgAdmins', createBoard: 'members' },
      override: null,
    });
    expect(await me(as.frank)).toMatchObject({
      canvas: { role: 'member' },
      roles: { 'customer-experience': 'editor', 'network-fleet': 'viewer' },
    });
    expect(await me(as.carol)).toMatchObject({ roles: { 'network-fleet': 'editor' } });
    expect(await me(as.bob)).toMatchObject({ roles: { 'customer-experience': 'editor', 'network-fleet': 'admin' } });
    expect(await me(as.dana)).toMatchObject({
      canvas: { role: 'admin' },
      roles: { 'customer-experience': 'editor', 'network-fleet': 'viewer' },
    });
    expect(await me(as.vic)).toMatchObject({
      canvas: { role: 'viewer' },
      roles: { 'customer-experience': 'viewer', 'network-fleet': 'viewer' },
    });
    expect(await me(as.root)).toMatchObject({ user: { orgAdmin: true }, canvas: { role: 'member' } });
    const override = await org.startOverride({ id: 'u-root' }, 'rescue');
    expect(await me(as.root)).toMatchObject({
      override: { id: override.id, until: override.until },
      canvas: { role: 'admin' },
      roles: { 'customer-experience': 'admin', 'network-fleet': 'admin' },
    });
  });

  test('GET /api/people lists every account to anyone signed in (R19)', async () => {
    for (const cookie of [as.frank, as.vic]) {
      const res = await get('/api/people', cookie);
      expect(res.status).toBe(200);
      const people = (await res.json()) as Record<string, unknown>[];
      expect(people.map((p) => p.id).sort()).toEqual(
        ['u-ann', 'u-bob', 'u-carol', 'u-dana', 'u-frank', 'u-root', 'u-vic'].sort(),
      );
      expect(people.find((p) => p.id === 'u-vic')).toEqual({
        id: 'u-vic',
        name: 'vic',
        email: null,
        kind: 'viewer',
        disabled: false,
      });
    }
    expect((await get('/api/canvases/obeya/people', as.root)).status).toBe(404);
  });

  test('an event stream stays open through a change of board access: everyone reads (R16)', async () => {
    const stream = await get('/api/boards/network-fleet/events', as.carol);
    expect(stream.status).toBe(200);
    await onBoard('network-fleet', { type: 'board.removeEditor', userId: 'u-carol' });
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: change');
    await reader.cancel();
  });
});

describe('the role check and the board type', () => {
  test('the role check answers before the type', async () => {
    // Its own store: the shared one knows only the built-in types.
    await store.close();
    await rm(dir, { recursive: true, force: true });
    dir = await mkdtemp(join(tmpdir(), 'sab-access-strip-'));
    backend = new FileBackend(dir);
    store = await BoardStore.open(backend, { boardTypes: stripRegistry });
    auth = loginOn(store);
    sessions = createSessions(backend.accounts, () => NOW);
    connections = auth.connections;
    build();
    const seed = { kind: 'agent', agentId: 'migration', initiative: 'self' } as const;
    await store.canvases.create('main', 'Main', '', seed);
    await store.create('strip', 'Strip', { canvasId: 'main', type: 'test-strip' });
    const who = (name: string) => ({ ...userOf('viewer', name), id: `u-${name}`, subject: `sub-${name}` });
    const viewer = await signIn(store, sessions, { ...who('viewer'), kind: 'viewer' });
    const relation: Command = { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' } };
    const outcome = async (res: Response) => [res.status, ((await res.json()) as { error?: string }).error];
    const post = (cookie: string) => send('/api/boards/strip/commands', { command: relation }, cookie);
    expect(await outcome(await post(viewer))).toEqual([403, ROLE_DENIED]);
    expect(await outcome(await send('/api/boards/nope/commands', { command: relation }, viewer))).toEqual([
      404,
      'board "nope" not found',
    ]);
    // Someone who may write hears the type's refusal.
    await store.accounts.setKind('u-viewer', 'member', { at: NOW, actor: seed });
    expect(await outcome(await post(viewer))).toEqual([
      400,
      'board "strip" is a "test-strip" board, which does not allow "relation.add"',
    ]);
  });
});

describe('the own-sticky rule on a brainstorm board (call 7)', () => {
  const who = (name: string, extra: Partial<User> = {}): User => ({
    ...userOf('viewer', name),
    id: `u-${name}`,
    subject: `sub-${name}`,
    kind: 'member',
    ...extra,
  });
  const people = { ann: who('ann'), erin: who('erin'), carol: who('carol'), hannah: who('hannah', { kind: 'viewer' }) };
  let cookies: Record<keyof typeof people, string>;
  const on = (boardId: string, cookie: string, cmd: Command, extra: object = {}) =>
    send(`/api/boards/${boardId}/commands`, { command: cmd, ...extra }, cookie);
  const sticky = (id: string): Command => ({ type: 'card.create', card: { id, laneId: 'ideas', title: id } });
  const move = (cardId: string, x = 300): Command => ({
    type: 'card.move',
    cardId,
    laneId: 'ideas',
    zoneId: null,
    x,
    y: 40,
  });
  const cardOn = (id: string) => store.get('ideas').cards.find((c) => c.id === id);
  const rosterOf = (boardId: string) => store.get(boardId).people.map((p) => p.id);

  beforeEach(async () => {
    cookies = {} as typeof cookies;
    for (const [key, user] of Object.entries(people)) {
      cookies[key as keyof typeof people] = await signIn(store, sessions, user);
    }
    // Ann facilitates; editing is `named`, Erin its one named editor; Carol is an unlisted member, a board viewer.
    await store.create('ideas', 'Ideas', { type: 'brainstorm', admin: people.ann.id });
    await store.apply('ideas', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    await store.apply('ideas', { type: 'board.addEditor', userId: people.erin.id }, MIGRATION_ACTOR);
    expect((await on('ideas', cookies.erin, sticky('erins'))).status).toBe(200);
  });

  test('a board viewer member may create, edit, move, delete and restore own stickies', async () => {
    expect((await on('ideas', cookies.carol, sticky('mine'))).status).toBe(200);
    expect(cardOn('mine')?.createdBy.by).toEqual({ kind: 'person', personId: people.carol.id });
    const edit: Command = { type: 'card.update', cardId: 'mine', patch: { title: 'Better', description: 'Why' } };
    expect((await on('ideas', cookies.carol, edit)).status).toBe(200);
    expect((await on('ideas', cookies.carol, move('mine'))).status).toBe(200);
    expect(cardOn('mine')).toMatchObject({ title: 'Better', x: 300 });
    const deleted = await on('ideas', cookies.carol, { type: 'card.delete', cardId: 'mine' });
    expect(deleted.status).toBe(200);
    expect(cardOn('mine')).toBeUndefined();
    const { change } = (await deleted.json()) as { change: ChangeEntry };
    expect((await on('ideas', cookies.carol, change.inverse as Command, { undo: true })).status).toBe(200);
    expect(cardOn('mine')?.title).toBe('Better');
    expect(store.changes('ideas').at(-1)?.principal).toBe(people.carol.id);
  });

  test('a board viewer who writes joins the roster', async () => {
    expect(rosterOf('ideas')).not.toContain(people.carol.id);
    expect((await on('ideas', cookies.carol, sticky('mine'))).status).toBe(200);
    expect(rosterOf('ideas')).toContain(people.carol.id);
  });

  test("a board viewer is refused on someone else's sticky", async () => {
    const before = cardOn('erins');
    const refused: Command[] = [
      move('erins'),
      { type: 'card.update', cardId: 'erins', patch: { title: 'Mine now' } },
      { type: 'card.delete', cardId: 'erins' },
    ];
    for (const cmd of refused) await fails(await on('ideas', cookies.carol, cmd), 403);
    expect(cardOn('erins')).toEqual(before);
    // Refused before the roster join.
    expect(rosterOf('ideas')).not.toContain(people.carol.id);
  });

  test('on their own sticky a board viewer changes only its text and place (R6)', async () => {
    expect((await on('ideas', cookies.carol, sticky('mine'))).status).toBe(200);
    const update = (patch: object): Command => ({ type: 'card.update', cardId: 'mine', patch }) as Command;
    for (const patch of [{ owner: null }, { link: 'https://example.com' }, { typeId: 'risk' }]) {
      await fails(await on('ideas', cookies.carol, update(patch)), 403);
    }
    expect((await on('ideas', cookies.carol, update({ title: 'T', description: 'D' }))).status).toBe(200);
    expect(cardOn('mine')).toMatchObject({ title: 'T', description: 'D' });
    expect(cardOn('mine')?.typeId).toBeNull();
    const prioritised = { type: 'card.create', card: { id: 'p', laneId: 'ideas', title: 'P', priority: 1 } };
    await fails(await on('ideas', cookies.carol, prioritised as Command), 403);
    expect(cardOn('p')).toBeUndefined();
    await fails(await on('ideas', cookies.carol, { ...move('mine'), laneId: 'elsewhere' } as Command), 403);
  });

  test('a batch with one foreign step is refused', async () => {
    expect((await on('ideas', cookies.carol, sticky('mine'))).status).toBe(200);
    await fails(await on('ideas', cookies.carol, { type: 'batch', commands: [move('mine', 500), move('erins')] }), 403);
    expect(cardOn('mine')?.x).not.toBe(500);
    // Every step their own goes through, a sticky made earlier in the batch included.
    const own: Command = { type: 'batch', commands: [sticky('two'), move('two', 600), move('mine', 500)] };
    expect((await on('ideas', cookies.carol, own)).status).toBe(200);
    expect([cardOn('two')?.x, cardOn('mine')?.x]).toEqual([600, 500]);
  });

  test("a board viewer can't propose, accept or touch the lane", async () => {
    expect((await on('ideas', cookies.carol, sticky('mine'))).status).toBe(200);
    const propose: Command = { type: 'brainstorm.propose', title: 'T', description: '', cardIds: ['mine', 'erins'] };
    await fails(await on('ideas', cookies.carol, propose), 403);
    await fails(await on('ideas', cookies.carol, { type: 'lane.update', laneId: 'ideas', patch: { title: 'X' } }), 403);
    await fails(await on('ideas', cookies.carol, { type: 'brainstorm.accept', proposalId: 'p1' }), 403);
    await fails(await on('ideas', cookies.carol, { type: 'card.toggleDone', cardId: 'mine' }), 403);
    // The named editor proposes.
    expect((await on('ideas', cookies.erin, propose)).status).toBe(200);
  });

  test("Hannah can't create a sticky: viewer accounts change nothing", async () => {
    const res = await on('ideas', cookies.hannah, sticky('hers'));
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([403, ROLE_DENIED]);
    expect(cardOn('hers')).toBeUndefined();
    expect(rosterOf('ideas')).not.toContain(people.hannah.id);
  });

  test("the rule is the brainstorm board's only", async () => {
    await store.apply('b1', LANE, MIGRATION_ACTOR);
    await store.apply('b1', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    await fails(await on('b1', cookies.carol, createCard('c1')), 403);
    expect(store.get('b1').cards).toEqual([]);
    expect(rosterOf('b1')).not.toContain(people.carol.id);
  });
});
