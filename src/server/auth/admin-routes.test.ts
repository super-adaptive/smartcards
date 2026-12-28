import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../../shared/accounts';
import { createApp } from '../app';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { type Auth, createAuth } from './oidc';
import { createSessions, SESSION_COOKIE } from './sessions';

import { createToken } from './tokens';

// Bun.password does not exist under Vitest on Node; these tests care about the log, not the hash.
vi.mock('./passwords', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./passwords')>()),
  hashPassword: async (pw: string) => `hash:${pw}`,
}));

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const NOW = '2026-10-31T06:17:48.551Z';

let dir: string;
let backend: FileBackend;
let store: BoardStore;
let auth: Auth;
let app: Hono;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-admin-'));
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend);
  auth = createAuth({
    config: {
      host: '127.0.0.1',
      port: 4020,
      publicUrl: PUBLIC_URL,
      oidc: { issuer: 'https://login.example.com/tenant', clientId: 'id', clientSecret: 'secret' },
      storage: `file:${dir}`,
    },
    store,
    now: () => NOW,
  });
  app = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, auth });
  await store.create('b1', 'Board');
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

type Given = 'superadmin' | 'admin' | 'editor' | 'viewer';

/** A stored, migrated user with a browser session: an organisation admin, or else a member. */
async function signedIn(name: string, role: Given, over: Partial<User> = {}) {
  const user: User = {
    id: `u-${name}`,
    issuer: 'https://login.example.com/tenant',
    subject: `sub-${name}`,
    email: `${name}@example.com`,
    name,
    role: 'viewer',
    orgAdmin: role === 'superadmin',
    disabled: false,
    createdAt: NOW,
    lastLoginAt: NOW,
    ...over,
  };
  await backend.accounts.putUser(user);
  // Every other role is a plain member here: these routes ask for the organisation admin flag alone.
  const secret = await createSessions(backend.accounts, () => NOW).start(user.id);
  return { user, headers: { cookie: `${SESSION_COOKIE}=${secret}` } };
}

type Headers = Record<string, string>;
const send = (method: string, path: string, headers: Headers = {}, body?: unknown) =>
  app.request(`${PUBLIC_URL}${path}`, {
    method,
    headers: { host: HOST, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
const patch = (id: string, headers: Headers, body: unknown) => send('PATCH', `/api/admin/users/${id}`, headers, body);

const personOf = (id: string) => ({ kind: 'person', personId: id }) as const;
/** An `account.change` line as the log keeps it, by a person, at the fixed clock. */
const changeEntry = (by: string, userId: string, change: string, seq?: number) => ({
  ...(seq === undefined ? {} : { seq }),
  at: NOW,
  actor: personOf(by),
  event: { type: 'account.change', userId, change },
});
/** The log without its numbers, so a test names only what it cares about. */
const changesOf = async () => (await backend.accounts.listOrgLog()).map(({ seq: _seq, ...rest }) => rest);

/** Reads until the stream ends, failing rather than hanging when it never does. */
async function untilEnd(res: Response): Promise<void> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), deadline - Date.now()));
    const read = await Promise.race([reader.read(), timeout]);
    if (read !== 'timeout' && read.done) return;
  }
  throw new Error('the stream did not end');
}

describe('who gets in', () => {
  const ADMIN_ROUTES = [
    ['GET', '/api/admin/users'],
    ['PATCH', '/api/admin/users/u-x'],
    ['GET', '/api/admin/users/u-x/tokens'],
  ] as const;
  const bodyFor = (method: string) => (method === 'GET' ? undefined : { disabled: false });

  test.each(['viewer', 'editor', 'admin'] as const)(
    'only organisation admins reach /api/admin/*: a %s gets a 403',
    async (role) => {
      const { headers } = await signedIn('sam', role);
      for (const [method, path] of ADMIN_ROUTES) {
        expect((await send(method, path, headers, bodyFor(method))).status).toBe(403);
      }
    },
  );

  test('a stage-2 admin role without the flag is no organisation admin', async () => {
    const { headers } = await signedIn('old', 'viewer', { role: 'admin' });
    for (const [method, path] of ADMIN_ROUTES) {
      expect((await send(method, path, headers, bodyFor(method))).status).toBe(403);
    }
  });

  test('a viewer-kind account stored with the flag is no organisation admin: no admin routes, no new canvas', async () => {
    const { headers } = await signedIn('vic', 'superadmin', { kind: 'viewer' });
    for (const [method, path] of ADMIN_ROUTES) {
      expect((await send(method, path, headers, bodyFor(method))).status).toBe(403);
    }
    expect((await send('POST', '/api/canvases', headers, { id: 'ops', name: 'Ops' })).status).toBe(403);
    const me = (await (await send('GET', '/api/me', headers)).json()) as { user: { orgAdmin: boolean } };
    expect(me.user.orgAdmin).toBe(false);
  });

  test('nobody signed in gets a 401 everywhere', async () => {
    for (const [method, path] of [...ADMIN_ROUTES, ['GET', '/api/tokens'], ['POST', '/api/tokens']] as const) {
      expect((await send(method, path, {}, bodyFor(method))).status).toBe(401);
    }
  });

  test('a token gets a 403 on every route here, even an organisation admin token', async () => {
    const { user } = await signedIn('ann', 'superadmin');
    const { record, secret } = await createToken(backend.accounts, user.id, 'agent');
    const routes = [
      ...ADMIN_ROUTES,
      ['GET', '/api/tokens'],
      ['POST', '/api/tokens'],
      ['DELETE', `/api/tokens/${record.id}`],
    ] as const;
    for (const [method, path] of routes) {
      const body = method === 'POST' ? { name: 'replacement' } : method === 'DELETE' ? undefined : bodyFor(method);
      expect((await send(method, path, bearer(secret), body)).status).toBe(403);
    }
    const tokens = await backend.accounts.listTokens(user.id);
    expect(tokens.map((t) => [t.id, t.revokedAt])).toEqual([[record.id, null]]);
  });

  test('a session and a bearer token together count as the token', async () => {
    const { user, headers } = await signedIn('ann', 'superadmin');
    const { secret } = await createToken(backend.accounts, user.id, 'agent');
    expect((await send('GET', '/api/admin/users', { ...headers, ...bearer(secret) })).status).toBe(403);
  });

  test('without credentials every route is 401', async () => {
    for (const [method, path] of [...ADMIN_ROUTES, ['GET', '/api/tokens'], ['POST', '/api/tokens']] as const) {
      const body = bodyFor(method);
      const res = await send(method, path, {}, body);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  test('the routes leave the rest of /api to its own rules', async () => {
    const { user } = await signedIn('ann', 'superadmin');
    const { secret } = await createToken(backend.accounts, user.id, 'agent');
    expect((await send('GET', '/api/boards', bearer(secret))).status).toBe(200);
  });

  test('the origin guard and the JSON check cover the writes', async () => {
    const { user, headers } = await signedIn('ann', 'superadmin');
    const { record } = await createToken(backend.accounts, user.id, 'agent');
    const foreign = { ...headers, origin: 'https://evil.example' };
    expect((await send('POST', '/api/tokens', foreign, { name: 'x' })).status).toBe(403);
    expect((await patch(user.id, foreign, { orgAdmin: false })).status).toBe(403);
    expect((await send('DELETE', `/api/tokens/${record.id}`, foreign)).status).toBe(403);
    const plain = { ...headers, 'content-type': 'text/plain' };
    expect((await send('POST', '/api/tokens', plain, { name: 'x' })).status).toBe(415);
    expect((await patch(user.id, plain, { orgAdmin: false })).status).toBe(415);
    expect(await backend.accounts.getToken(record.id)).toEqual(record);
    expect(await backend.accounts.listTokens(user.id)).toHaveLength(1);
    expect((await backend.accounts.getUser(user.id))?.orgAdmin).toBe(true);
  });
});

describe('users', () => {
  test('the list holds what the screen needs and nothing more', async () => {
    const { user, headers } = await signedIn('ann', 'superadmin');
    const res = await send('GET', '/api/admin/users', headers);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual([
      {
        id: user.id,
        name: 'ann',
        email: 'ann@example.com',
        orgAdmin: true,
        kind: 'member',
        disabled: false,
        mustChangePassword: false,
        local: false,
        lastLoginAt: NOW,
      },
    ]);
  });

  test.each([
    ['an empty patch', {}],
    ['an unknown field', { orgAdmin: true, name: 'Other' }],
    ['a orgAdmin of the wrong type', { orgAdmin: 'yes' }],
    ['a disabled of the wrong type', { disabled: 'yes' }],
  ])('PATCH refuses %s', async (_, body) => {
    const { user, headers } = await signedIn('ann', 'superadmin');
    const { user: other } = await signedIn('bob', 'viewer');
    expect((await patch(other.id, headers, body)).status).toBe(400);
    expect(await backend.accounts.getUser(other.id)).toEqual(other);
    expect(await backend.accounts.getUser(user.id)).toEqual(user);
  });

  test('creating a user writes an account.create line, a reset an account.password line by the admin', async () => {
    const { user: admin, headers } = await signedIn('ann', 'superadmin');
    const created = await send('POST', '/api/admin/users', headers, {
      email: 'new@example.com',
      name: 'New',
      password: 'a-long-enough-password',
      kind: 'viewer',
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(
      (await send('POST', `/api/admin/users/${id}/password`, headers, { password: 'another-long-password' })).status,
    ).toBe(204);
    expect(await backend.accounts.listOrgLog()).toEqual([
      {
        seq: 1,
        at: NOW,
        actor: personOf(admin.id),
        event: { type: 'account.create', userId: id, email: 'new@example.com', name: 'New', kind: 'viewer' },
      },
      {
        seq: 2,
        at: NOW,
        actor: personOf(admin.id),
        event: { type: 'account.password', userId: id, by: 'admin' },
      },
    ]);
  });

  test('PATCH on an unknown user gives a 404', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    expect((await patch('u-nobody', headers, { orgAdmin: true })).status).toBe(404);
  });

  test.each([
    ['disabling', { disabled: true }],
    ['unflagging', { orgAdmin: false }],
    ['unflagging and disabling', { orgAdmin: false, disabled: true }],
  ])('%s the last organisation admin gives 409', async (_, body) => {
    const { user, headers } = await signedIn('ann', 'superadmin');
    const res = await patch(user.id, headers, body);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      'the last organisation admin cannot be removed or disabled',
    );
    expect(await backend.accounts.getUser(user.id)).toEqual(user);
    expect(await backend.accounts.listOrgLog()).toEqual([]);
    expect((await send('GET', '/api/me', headers)).status).toBe(200);
  });

  test.each([
    ['disablings', { disabled: true }],
    ['unflaggings', { orgAdmin: false }],
  ])('two concurrent %s of the last two superadmins leave one', async (_, body) => {
    const ann = await signedIn('ann', 'superadmin');
    const bob = await signedIn('bob', 'superadmin');
    const results = await Promise.all([patch(bob.user.id, ann.headers, body), patch(ann.user.id, bob.headers, body)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await backend.accounts.countAdmins()).toBe(1);
  });

  test('a orgAdmin may unflag themselves while another remains, effective on the next request', async () => {
    const { user, headers } = await signedIn('ann', 'superadmin');
    await signedIn('bob', 'superadmin');
    const res = await patch(user.id, headers, { orgAdmin: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: user.id, orgAdmin: false });
    expect((await send('GET', '/api/admin/users', headers)).status).toBe(403);
  });

  test('the flag is set and cleared, logged, and the last organisation admin is refused', async () => {
    const { user: admin, headers } = await signedIn('ann', 'superadmin');
    const { user } = await signedIn('bob', 'viewer');
    const res = await patch(user.id, headers, { orgAdmin: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ id: user.id, orgAdmin: true, disabled: false });
    expect(body).not.toHaveProperty('subject');
    expect(body).not.toHaveProperty('role');
    expect((await patch(user.id, headers, { orgAdmin: false })).status).toBe(200);
    const refused = await patch(admin.id, headers, { orgAdmin: false });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(
      'the last organisation admin cannot be removed or disabled',
    );
    expect(await changesOf()).toEqual([
      changeEntry(admin.id, user.id, 'orgAdmin off -> on'),
      changeEntry(admin.id, user.id, 'orgAdmin on -> off'),
    ]);
    expect((await backend.accounts.getUser(admin.id))?.orgAdmin).toBe(true);
  });

  test.each([
    ['a role', { role: 'editor' }],
    ['a role beside the flag', { role: 'admin', orgAdmin: true }],
    ['a role beside disabled', { role: 'viewer', disabled: true }],
  ])('a role patch is refused with the pointer to the flag: %s', async (_, body) => {
    const { headers } = await signedIn('ann', 'superadmin');
    const { user } = await signedIn('bob', 'viewer');
    const res = await patch(user.id, headers, body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      'role is no longer used: set orgAdmin, or add the user to a group',
    );
    expect(await backend.accounts.getUser(user.id)).toEqual(user);
    expect(await backend.accounts.listOrgLog()).toEqual([]);
  });

  test('a flag change refreshes the user’s connections', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    const bob = await signedIn('bob', 'viewer');
    await signedIn('cy', 'viewer');
    await store.canvases.create('ops', 'Ops', '', { kind: 'person', personId: 'u-ann' });
    await store.create('b-ops', 'Ops board', { canvasId: 'ops' });
    const refresh = vi.spyOn(auth.connections, 'refresh');
    expect((await patch(bob.user.id, headers, { orgAdmin: true })).status).toBe(200);
    expect(refresh).toHaveBeenCalledWith(bob.user.id);
    const stream = await send('GET', '/api/boards/b-ops/events', bob.headers);
    expect(stream.status).toBe(200);
    const ended = untilEnd(stream);
    refresh.mockClear();
    expect((await patch('u-cy', headers, { disabled: true })).status).toBe(200);
    expect(refresh).not.toHaveBeenCalled();
    // Everyone signed in reads every board (R16), so losing the flag keeps the stream; disabling ends it.
    expect((await patch(bob.user.id, headers, { orgAdmin: false })).status).toBe(200);
    expect(refresh).toHaveBeenCalledWith(bob.user.id);
    expect((await patch(bob.user.id, headers, { disabled: true })).status).toBe(200);
    await ended;
  });

  test('disabling and enabling write history, a change that changes nothing does not', async () => {
    const { user: admin, headers } = await signedIn('ann', 'superadmin');
    const { user } = await signedIn('bob', 'viewer');
    await patch(user.id, headers, { orgAdmin: false });
    await patch(user.id, headers, { disabled: false });
    expect(await backend.accounts.listOrgLog()).toEqual([]);
    await patch(user.id, headers, { orgAdmin: true, disabled: true });
    await patch(user.id, headers, { disabled: false });
    const entry = (change: string) => changeEntry(admin.id, user.id, change);
    expect(await changesOf()).toEqual([entry('orgAdmin off -> on, disabled'), entry('enabled')]);
  });

  test('disabling ends sessions and closes streams', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    const bob = await signedIn('bob', 'editor');
    const stream = await send('GET', '/api/boards/b1/events', bob.headers);
    expect(stream.status).toBe(200);
    const ended = untilEnd(stream);

    expect((await patch(bob.user.id, headers, { disabled: true })).status).toBe(200);

    await ended;
    expect((await backend.accounts.exportAll()).users.find((u) => u.id === bob.user.id)?.disabled).toBe(true);
    expect((await send('GET', '/api/me', bob.headers)).status).toBe(401);
  });

  test('disabling ends tokens and sessions for good: enabling brings neither back', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    const bob = await signedIn('bob', 'editor');
    const { record, secret } = await createToken(backend.accounts, bob.user.id, 'agent');
    expect((await send('GET', '/api/boards', bearer(secret))).status).toBe(200);
    const stream = await send('GET', '/api/boards/b1/events', bearer(secret));
    const ended = untilEnd(stream);
    await patch(bob.user.id, headers, { disabled: true });
    await ended;
    expect((await send('GET', '/api/boards', bearer(secret))).status).toBe(401);
    await patch(bob.user.id, headers, { disabled: false });
    expect((await send('GET', '/api/boards', bearer(secret))).status).toBe(401);
    expect((await send('GET', '/api/me', bob.headers)).status).toBe(401);
    // Kept for the list, as revoked.
    const listed = await send('GET', `/api/admin/users/${bob.user.id}/tokens`, headers);
    expect(await listed.json()).toMatchObject([{ id: record.id, revokedAt: NOW }]);
  });

  test('a session started during the disabling does not come back with the enabling', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    const { user } = await signedIn('bob', 'editor');
    await patch(user.id, headers, { disabled: true });
    // A sign-in that had already passed the disabled check when the disabling ran.
    const late = await createSessions(backend.accounts, () => NOW).start(user.id);
    await patch(user.id, headers, { disabled: false });
    expect((await send('GET', '/api/me', { cookie: `${SESSION_COOKIE}=${late}` })).status).toBe(401);
  });

  describe('when the organisation log cannot be written', () => {
    const historyFile = () => join(dir, '_accounts', 'org-log.jsonl');
    // A directory in its place makes the append fail, and is what a retry finds gone.
    const repairHistory = () => rm(historyFile(), { recursive: true, force: true });
    const breakHistory = async () => {
      await repairHistory();
      await mkdir(join(historyFile(), 'in-the-way'), { recursive: true });
    };

    test('the change is not applied, and the retry applies and logs it', async () => {
      const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { user: admin, headers } = await signedIn('ann', 'superadmin');
      const { user } = await signedIn('bob', 'viewer');
      await breakHistory();
      expect((await patch(user.id, headers, { orgAdmin: true })).status).toBe(500);
      expect(await backend.accounts.getUser(user.id)).toEqual(user);
      await repairHistory();
      expect((await patch(user.id, headers, { orgAdmin: true })).status).toBe(200);
      expect(await changesOf()).toEqual([changeEntry(admin.id, user.id, 'orgAdmin off -> on')]);
      expect(failure).toHaveBeenCalledTimes(1);
      failure.mockRestore();
    });

    test('a late session does not revive through a failed enable and its retry', async () => {
      const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { headers } = await signedIn('ann', 'superadmin');
      const { user } = await signedIn('bob', 'editor');
      await patch(user.id, headers, { disabled: true });
      const late = await createSessions(backend.accounts, () => NOW).start(user.id);
      await breakHistory();
      expect((await patch(user.id, headers, { disabled: false })).status).toBe(500);
      expect((await backend.accounts.getUser(user.id))?.disabled).toBe(true);
      await repairHistory();
      expect((await patch(user.id, headers, { disabled: false })).status).toBe(200);
      expect((await send('GET', '/api/me', { cookie: `${SESSION_COOKIE}=${late}` })).status).toBe(401);
      failure.mockRestore();
    });
  });

  test('a flag change keeps sessions', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    const bob = await signedIn('bob', 'editor');
    await patch(bob.user.id, headers, { orgAdmin: true });
    expect(await (await send('GET', '/api/me', bob.headers)).json()).toMatchObject({ user: { orgAdmin: true } });
  });
});

describe('tokens', () => {
  test('a token secret is only in the create response', async () => {
    const { user, headers } = await signedIn('sam', 'viewer');
    const res = await send('POST', '/api/tokens', headers, { name: '  my agent  ' });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const created = (await res.json()) as { secret: string; mcpUrl: string; token: Record<string, unknown> };
    expect(created.secret).toMatch(/^sat_/);
    expect(created.mcpUrl).toBe(`${PUBLIC_URL}/mcp`);
    expect(created.token).toEqual({
      id: expect.any(String),
      name: 'my agent',
      createdAt: NOW,
      lastUsedAt: null,
      revokedAt: null,
    });
    const listed = await send('GET', '/api/tokens', headers);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect(await listed.json()).toEqual([created.token]);
    const stored = (await backend.accounts.listTokens(user.id))[0];
    expect(JSON.stringify(created)).not.toContain(stored?.hash);
    // The secret works, and was not kept anywhere that reads back.
    expect((await send('GET', '/api/boards', bearer(created.secret))).status).toBe(200);
    expect(JSON.stringify(await backend.accounts.exportAll())).not.toContain(created.secret);
  });

  test.each([
    ['no name', {}],
    ['a name of the wrong type', { name: 1 }],
    ['a blank name', { name: '   ' }],
    ['a name over 100 characters', { name: 'x'.repeat(101) }],
  ])('POST refuses %s', async (_, body) => {
    const { user, headers } = await signedIn('sam', 'editor');
    expect((await send('POST', '/api/tokens', headers, body)).status).toBe(400);
    expect(await backend.accounts.listTokens(user.id)).toEqual([]);
  });

  test('the list shows only your own tokens', async () => {
    const sam = await signedIn('sam', 'editor');
    const bob = await signedIn('bob', 'editor');
    const { record } = await createToken(backend.accounts, sam.user.id, 'mine');
    await createToken(backend.accounts, bob.user.id, 'theirs');
    const listed = (await (await send('GET', '/api/tokens', sam.headers)).json()) as { id: string }[];
    expect(listed.map((t) => t.id)).toEqual([record.id]);
  });

  test('an owner revokes their own token, and not someone else’s', async () => {
    const sam = await signedIn('sam', 'editor');
    const bob = await signedIn('bob', 'editor');
    const mine = await createToken(backend.accounts, sam.user.id, 'mine');
    const theirs = await createToken(backend.accounts, bob.user.id, 'theirs');
    expect((await send('DELETE', `/api/tokens/${mine.record.id}`, sam.headers)).status).toBe(204);
    expect((await send('GET', '/api/boards', bearer(mine.secret))).status).toBe(401);
    expect((await send('DELETE', `/api/tokens/${theirs.record.id}`, sam.headers)).status).toBe(403);
    expect((await send('GET', '/api/boards', bearer(theirs.secret))).status).toBe(200);
    expect((await send('DELETE', '/api/tokens/t-nobody', sam.headers)).status).toBe(404);
  });

  test('a orgAdmin can revoke another user’s token', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    const bob = await signedIn('bob', 'viewer');
    const { record, secret } = await createToken(backend.accounts, bob.user.id, 'agent');
    const stream = await send('GET', '/api/boards/b1/events', bearer(secret));
    const ended = untilEnd(stream);
    const listed = await send('GET', `/api/admin/users/${bob.user.id}/tokens`, headers);
    expect(await listed.json()).toEqual([
      { id: record.id, name: 'agent', createdAt: record.createdAt, lastUsedAt: NOW, revokedAt: null },
    ]);
    expect((await send('DELETE', `/api/tokens/${record.id}`, headers)).status).toBe(204);
    await ended;
    expect((await send('GET', '/api/boards', bearer(secret))).status).toBe(401);
    const after = (await (await send('GET', `/api/admin/users/${bob.user.id}/tokens`, headers)).json()) as {
      revokedAt: string;
    }[];
    expect(after[0]?.revokedAt).toBe(NOW);
  });

  test('a orgAdmin asking for the tokens of an unknown user gets a 404', async () => {
    const { headers } = await signedIn('ann', 'superadmin');
    expect((await send('GET', '/api/admin/users/u-nobody/tokens', headers)).status).toBe(404);
  });
});
