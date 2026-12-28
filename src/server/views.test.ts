import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { User } from '../shared/accounts';
import type { CanvasCommand } from '../shared/canvas';
import { normalizeFilter } from '../shared/filters';
import { MAX_PERSONAL_VIEWS, type PersonalView } from '../shared/views';
import { createApp } from './app';
import { createAuth } from './auth/oidc';
import { createSessions } from './auth/sessions';
import { giveRole, signIn } from './auth/testing';
import { createToken } from './auth/tokens';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const T1 = '2026-11-07T09:00:00.000Z';
const T2 = '2026-11-07T09:05:00.000Z';
const VIEWS = '/api/canvases/main/my-views';
const HERE = { kind: 'viewport', x: 10, y: 20, zoom: 1 };

let dir: string;
let backend: FileBackend;
let store: BoardStore;
let app: Hono;
let clock: string;
let ids: number;
let as: Record<'vic' | 'erin' | 'stranger' | 'orgAdmin', string>;

const userNamed = (name: string, orgAdmin = false): User => ({
  id: `u-${name}`,
  issuer: 'https://login.example.com/tenant',
  subject: `sub-${name}`,
  email: null,
  name,
  role: 'viewer',
  disabled: false,
  createdAt: T1,
  lastLoginAt: T1,
  orgAdmin,
});

const onMain = (cmd: CanvasCommand) => store.canvases.apply('main', cmd, MIGRATION_ACTOR);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-views-'));
  backend = new FileBackend(dir);
  clock = T1;
  ids = 0;
  store = await BoardStore.open(backend, { now: () => clock, newId: () => `id-${++ids}` });
  const auth = createAuth({
    config: {
      host: '127.0.0.1',
      port: 4020,
      publicUrl: PUBLIC_URL,
      oidc: { issuer: 'https://login.example.com/tenant', clientId: 'id', clientSecret: 'secret' },
      storage: `file:${dir}`,
    },
    store,
    now: () => clock,
  });
  app = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, auth });
  const sessions = createSessions(backend.accounts, () => clock);

  await store.canvases.create('main', 'Main', '', MIGRATION_ACTOR);
  await store.canvases.create('ops', 'Ops', '', MIGRATION_ACTOR);
  await onMain({ type: 'area.add', area: { id: 'ar', title: 'Area', x: 0, y: 0, width: 1900, height: 1100 } });
  await store.create('ba', 'Board A', { canvasId: 'main' });
  await store.apply('ba', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, MIGRATION_ACTOR);
  await store.create('bo', 'Board on Ops', { canvasId: 'ops' });

  as = {
    vic: await signIn(store, sessions, userNamed('vic')),
    erin: await signIn(store, sessions, userNamed('erin')),
    stranger: await signIn(store, sessions, userNamed('stranger')),
    orgAdmin: await signIn(store, sessions, userNamed('superadmin', true)),
  };
  await giveRole(store, 'u-vic', 'viewer', 'main');
  await giveRole(store, 'u-vic', 'viewer', 'ops');
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const call = (method: string, path: string, credential: string | undefined, body?: unknown) => {
  const auth: Record<string, string> = credential?.startsWith('sat_')
    ? { authorization: `Bearer ${credential}` }
    : { cookie: credential ?? '' };
  return app.request(`${PUBLIC_URL}${path}`, {
    method,
    headers: { host: HOST, ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};
const outcome = async (res: Response) => [res.status, ((await res.json()) as { error?: string }).error];
const create = async (who: string, body: object, path = VIEWS) => {
  const res = await call('POST', path, who, body);
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  return (await res.json()) as PersonalView;
};
const list = async (who: string, path = VIEWS) => (await (await call('GET', path, who)).json()) as PersonalView[];

describe('personal views over REST', () => {
  test("personal views are their owner's only", async () => {
    const mine = await create(as.vic, { name: 'Mine', target: HERE });
    expect(await list(as.erin)).toEqual([]);
    const notFound = [404, `view "${mine.id}" not found`];
    expect(await outcome(await call('PATCH', `${VIEWS}/${mine.id}`, as.erin, { name: 'Taken' }))).toEqual(notFound);
    expect(await outcome(await call('DELETE', `${VIEWS}/${mine.id}`, as.erin))).toEqual(notFound);
    // An organisation admin reads every canvas, and still only their own views on it.
    expect(await list(as.orgAdmin)).toEqual([]);
    expect(await outcome(await call('DELETE', `${VIEWS}/${mine.id}`, as.orgAdmin))).toEqual(notFound);
    // Nothing in the request names an owner: one sent in the body is not who it is saved for.
    const sent = await create(as.erin, { name: 'Erin’s', target: HERE, ownerId: 'u-vic', id: 'chosen' });
    expect([sent.ownerId, sent.id === 'chosen']).toEqual(['u-erin', false]);

    const { secret } = await createToken(backend.accounts, 'u-vic', 'my agent');
    expect(await list(secret)).toEqual([mine]);
    expect(await list(as.vic)).toEqual([mine]);
  });

  test('a view is reached only through its own canvas', async () => {
    const onOps = await create(as.vic, { name: 'Ops', target: HERE }, '/api/canvases/ops/my-views');
    expect(await list(as.vic)).toEqual([]);
    const notFound = [404, `view "${onOps.id}" not found`];
    expect(await outcome(await call('PATCH', `${VIEWS}/${onOps.id}`, as.vic, { name: 'Moved' }))).toEqual(notFound);
    expect(await outcome(await call('DELETE', `${VIEWS}/${onOps.id}`, as.vic))).toEqual(notFound);
    expect(await list(as.vic, '/api/canvases/ops/my-views')).toEqual([onOps]);
  });

  test('a canvas that does not exist gets 404 from every my-views route', async () => {
    const mine = await create(as.vic, { name: 'Mine', target: HERE });
    const gone = [404, 'canvas "nowhere" not found'];
    const NOWHERE = '/api/canvases/nowhere/my-views';
    expect(await outcome(await call('GET', NOWHERE, as.stranger))).toEqual(gone);
    expect(await outcome(await call('POST', NOWHERE, as.stranger, { name: 'X', target: HERE }))).toEqual(gone);
    expect(await outcome(await call('PATCH', `${NOWHERE}/${mine.id}`, as.stranger, { name: 'X' }))).toEqual(gone);
    expect(await outcome(await call('DELETE', `${NOWHERE}/${mine.id}`, as.stranger))).toEqual(gone);
    // A malformed body changes nothing about that answer.
    expect(await outcome(await call('POST', NOWHERE, as.stranger, { name: 7 }))).toEqual(gone);
    // Missing for an organisation admin too.
    const nowhere = [404, 'canvas "nowhere" not found'];
    expect(await outcome(await call('GET', '/api/canvases/nowhere/my-views', as.orgAdmin))).toEqual(nowhere);
    const post = await call('POST', '/api/canvases/nowhere/my-views', as.orgAdmin, { name: 'X', target: HERE });
    expect(await outcome(post)).toEqual(nowhere);
    expect(await backend.accounts.listViews('u-superadmin', 'nowhere')).toEqual([]);
    expect(await list(as.vic)).toEqual([mine]);
  });

  test('a viewer may create, rename, re-target and delete', async () => {
    const filter = { board: { boardId: 'ba', state: normalizeFilter({ hiddenStatusIds: ['done'] }) } };
    const made = await create(as.vic, { name: '  Standup  ', target: { ...HERE, extra: 1 }, filter });
    expect(made).toEqual({
      id: 'id-1',
      ownerId: 'u-vic',
      canvasId: 'main',
      name: 'Standup',
      target: HERE,
      filter,
      updatedAt: T1,
    });

    clock = T2;
    const renamed = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { name: 'Daily' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ ...made, name: 'Daily', updatedAt: T2 });

    const lane = { kind: 'lane', boardId: 'ba', laneId: 'lane-a' };
    const retargeted = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { target: lane, filter: null });
    expect(await retargeted.json()).toEqual({ ...made, name: 'Daily', target: lane, filter: null, updatedAt: T2 });
    const toArea = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { target: { kind: 'area', id: 'ar' } });
    expect(toArea.status).toBe(200);
    expect(await list(as.vic)).toEqual([
      { ...made, name: 'Daily', target: { kind: 'area', id: 'ar' }, filter: null, updatedAt: T2 },
    ]);

    const deleted = await call('DELETE', `${VIEWS}/${made.id}`, as.vic);
    expect([deleted.status, await deleted.text()]).toEqual([204, '']);
    expect(await list(as.vic)).toEqual([]);
    expect(await outcome(await call('DELETE', `${VIEWS}/${made.id}`, as.vic))).toEqual([
      404,
      `view "${made.id}" not found`,
    ]);
    // Personal views are not board data: nothing of them is in the canvas log.
    expect(store.canvases.changes('main').filter((e) => e.command.type.startsWith('view.'))).toEqual([]);
  });

  test('a change and a delete at once never bring the view back', async () => {
    const made = await create(as.vic, { name: 'Here', target: HERE });
    const [patched, deleted] = await Promise.all([
      call('PATCH', `${VIEWS}/${made.id}`, as.vic, { name: 'Renamed' }),
      call('DELETE', `${VIEWS}/${made.id}`, as.vic),
    ]);
    // Whichever goes first, the delete is the last word: a change after it finds no view.
    expect([
      [200, 204],
      [404, 204],
    ]).toContainEqual([patched.status, deleted.status]);
    expect(await list(as.vic)).toEqual([]);
  });

  test("a target that doesn't exist is refused with the design's phrase", async () => {
    const refusals: [object, string][] = [
      [{ kind: 'board', id: 'gone' }, 'view target: board "gone" is not on canvas "main"'],
      [{ kind: 'board', id: 'bo' }, 'view target: board "bo" is not on canvas "main"'],
      [{ kind: 'area', id: 'nope' }, 'view target: area "nope" is not on canvas "main"'],
      [{ kind: 'lane', boardId: 'ba', laneId: 'nope' }, 'view target: lane "nope" is not on board "ba"'],
      [{ kind: 'lane', boardId: 'bo', laneId: 'x' }, 'view target: board "bo" is not on canvas "main"'],
    ];
    for (const [target, error] of refusals) {
      expect(await outcome(await call('POST', VIEWS, as.vic, { name: 'X', target }))).toEqual([404, error]);
    }
    const made = await create(as.vic, { name: 'Here', target: HERE });
    for (const [target, error] of refusals) {
      expect(await outcome(await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { target }))).toEqual([404, error]);
    }
    expect(await list(as.vic)).toEqual([made]);
  });

  test('the 51st is refused', async () => {
    for (let n = 1; n <= MAX_PERSONAL_VIEWS; n++) await create(as.vic, { name: `View ${n}`, target: HERE });
    expect(await outcome(await call('POST', VIEWS, as.vic, { name: 'One more', target: HERE }))).toEqual([
      400,
      'you keep at most 50 views per canvas',
    ]);
    expect(await list(as.vic)).toHaveLength(MAX_PERSONAL_VIEWS);
    // The cap is per person and per canvas.
    await create(as.erin, { name: 'Erin’s', target: HERE });
    await create(as.vic, { name: 'On ops', target: HERE }, '/api/canvases/ops/my-views');
  });

  test('a filter string longer than 255 characters is refused', async () => {
    const filter = { board: { boardId: 'ba', state: { ...normalizeFilter({}), ownerIds: ['a'.repeat(256)] } } };
    expect(await outcome(await call('POST', VIEWS, as.vic, { name: 'X', target: HERE, filter }))).toEqual([
      400,
      expect.stringContaining('255'),
    ]);
    expect(await list(as.vic)).toEqual([]);
  });

  test('a request body over the limit is refused', async () => {
    const res = await call('POST', VIEWS, as.vic, { name: 'X', target: HERE, pad: 'a'.repeat(300_000) });
    expect(res.status).toBe(413);
  });

  test('a bad name or filter is refused', async () => {
    const name = 'view name must be 1 to 80 characters';
    const posts: [unknown, string][] = [
      [{ target: HERE }, name],
      [{ name: '   ', target: HERE }, name],
      [{ name: 'x'.repeat(81), target: HERE }, name],
      [{ name: 7, target: HERE }, name],
      [{ name: 'X' }, 'view target must be an object'],
      [{ name: 'X', target: { kind: 'viewport', x: 0, y: 0, zoom: 9 } }, 'view target: zoom must be within 0.05 and 2'],
      [{ name: 'X', target: HERE, filter: 'all' }, 'view filter must be an object or null'],
      [
        { name: 'X', target: HERE, filter: { board: { boardId: 'ba', state: { ...normalizeFilter({}), mode: 'x' } } } },
        'view filter: filter mode must be "hide" or "dim"',
      ],
      [
        {
          name: 'X',
          target: HERE,
          filter: {
            board: { boardId: 'ba', state: { ...normalizeFilter({}), hiddenStatusIds: Array(501).fill('s') } },
          },
        },
        'view filter: filter hiddenStatusIds holds at most 500 values',
      ],
    ];
    for (const [body, error] of posts) {
      expect(await outcome(await call('POST', VIEWS, as.vic, body)), JSON.stringify(body)).toEqual([400, error]);
    }
    expect(await list(as.vic)).toEqual([]);

    const made = await create(as.vic, { name: 'Here', target: HERE });
    const patches: [unknown, string][] = [
      [{ name: '' }, name],
      [{ filter: 'all' }, 'view filter must be an object or null'],
      [{}, 'view patch needs at least one of name, target, filter, level'],
      [{ ownerId: 'u-erin' }, 'view field "ownerId" cannot be patched'],
      [{ name: 'Fine', canvasId: 'ops' }, 'view field "canvasId" cannot be patched'],
    ];
    for (const [body, error] of patches) {
      const res = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, body);
      expect(await outcome(res), JSON.stringify(body)).toEqual([400, error]);
    }
    expect(await outcome(await call('POST', VIEWS, as.vic, [1]))).toEqual([400, 'request body must be a JSON object']);
    expect(await list(as.vic)).toEqual([made]);
  });

  test('without credentials every route answers 401', async () => {
    const answer = [401, 'sign in required'];
    for (const [method, path, body] of [
      ['GET', VIEWS, undefined],
      ['POST', VIEWS, { name: 'X', target: HERE }],
      ['PATCH', `${VIEWS}/v1`, { name: 'X' }],
      ['DELETE', `${VIEWS}/v1`, undefined],
    ] as const) {
      const res = await app.request(`${PUBLIC_URL}${path}`, {
        method,
        headers: { host: HOST, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect([method, ...(await outcome(res))]).toEqual([method, ...answer]);
    }
  });
});

describe('personal view levels', () => {
  const ROLL = { kind: 'rollUp', depth: 1 };

  test('a personal view carries its level through create, patch and list', async () => {
    const made = await create(as.vic, { name: 'Depts', target: HERE, level: { ...ROLL, junk: 1 } });
    expect(made.level).toEqual(ROLL);
    expect(await list(as.vic)).toEqual([made]);
    const plain = await create(as.vic, { name: 'Plain', target: HERE });
    expect(Object.hasOwn(plain, 'level')).toBe(false);

    const patched = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { level: { kind: 'boards' } });
    expect(((await patched.json()) as PersonalView).level).toEqual({ kind: 'boards' });
    // A rename alone keeps the level; a patch of the level alone keeps the name.
    const renamed = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { name: 'Renamed' });
    expect(((await renamed.json()) as PersonalView).level).toEqual({ kind: 'boards' });
    const back = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { level: ROLL });
    expect(((await back.json()) as PersonalView).name).toBe('Renamed');
    expect((await list(as.vic)).find((v) => v.id === made.id)?.level).toEqual(ROLL);
  });

  test('a malformed level is refused on create and patch', async () => {
    const BAD = 'view level must be { kind: "boards" }, { kind: "boardTiles" } or { kind: "rollUp", depth }';
    const DEPTH = 'view level: depth must be a whole number from 0 to 199';
    expect(
      await outcome(await call('POST', VIEWS, as.vic, { name: 'X', target: HERE, level: { kind: 'zoom' } })),
    ).toEqual([400, BAD]);
    expect(
      await outcome(
        await call('POST', VIEWS, as.vic, { name: 'X', target: HERE, level: { kind: 'rollUp', depth: 200 } }),
      ),
    ).toEqual([400, DEPTH]);
    const made = await create(as.vic, { name: 'Here', target: HERE, level: ROLL });
    expect(await outcome(await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { level: 'boards' }))).toEqual([400, BAD]);
    expect(
      await outcome(await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { level: { kind: 'rollUp', depth: -1 } })),
    ).toEqual([400, DEPTH]);
    expect(await list(as.vic)).toEqual([made]);
  });

  test('a create with level: null stores no level', async () => {
    const made = await create(as.vic, { name: 'Plain', target: HERE, level: null });
    expect(Object.hasOwn(made, 'level')).toBe(false);
    expect(Object.hasOwn((await list(as.vic))[0]!, 'level')).toBe(false);
  });

  test('a level: null patch removes it', async () => {
    const made = await create(as.vic, { name: 'Depts', target: HERE, level: ROLL });
    const res = await call('PATCH', `${VIEWS}/${made.id}`, as.vic, { level: null });
    expect(res.status).toBe(200);
    const patched = (await res.json()) as PersonalView;
    expect(Object.hasOwn(patched, 'level')).toBe(false);
    const stored = (await list(as.vic))[0]!;
    expect(Object.hasOwn(stored, 'level')).toBe(false);
    expect(stored).toEqual({ ...made, level: undefined, updatedAt: stored.updatedAt });
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
  });
});

describe("a view's level needs the view's scope", () => {
  const ROLL = { kind: 'rollUp', depth: 1 };
  const command = (cmd: CanvasCommand, cookie: string) =>
    call('POST', '/api/canvases/main/commands', cookie, { command: cmd });
  const patchLevel = {
    type: 'view.update',
    viewId: 'cv',
    scope: { kind: 'canvas' },
    patch: { level: ROLL },
  };

  test('a level patch on a canvas view is 403 for a member, and lands for a canvas admin with actor and principal', async () => {
    await onMain({ type: 'canvas.addAdmin', userId: 'u-stranger' });
    const add = {
      type: 'view.add',
      view: { id: 'cv', name: 'Team', target: HERE, scope: { kind: 'canvas' } },
    } as CanvasCommand;
    expect((await command(add, as.stranger)).status).toBe(200);

    const refused = await command(patchLevel as CanvasCommand, as.erin);
    expect(refused.status).toBe(403);
    expect(store.canvases.get('main').views[0]!.level).toBeUndefined();

    const landed = await command(patchLevel as CanvasCommand, as.stranger);
    expect(landed.status).toBe(200);
    expect(store.canvases.get('main').views[0]!.level).toEqual(ROLL);
    const logged = store.canvases.changes('main').at(-1)!;
    expect(logged.command).toEqual(patchLevel);
    expect(logged.actor).toEqual({ kind: 'person', personId: 'u-stranger' });
    expect(logged.principal).toBeDefined();
    // The same refusal for a level removal.
    const remove = { ...patchLevel, patch: { level: null } } as CanvasCommand;
    expect((await command(remove, as.erin)).status).toBe(403);
    expect(store.canvases.get('main').views[0]!.level).toEqual(ROLL);
  });
});
