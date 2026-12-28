import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { LOCAL_ISSUER, normalEmail, type User } from '../../shared/accounts';
import { createApp } from '../app';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { userIdFor } from './ids';
import { type Auth, createAuth } from './oidc';
import { hashPassword, verifyPassword } from './passwords';
import { createToken } from './tokens';

const NOW = '2026-11-10T08:00:00.000Z';
const PASSWORD = 'correct horse battery';
const NEW_PASSWORD = 'a brand new password';

let dir: string;
let store: BoardStore;
let auth: Auth;
let app: Hono;
let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-accounts-'));
  store = await BoardStore.open(new FileBackend(dir));
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => app.fetch(req, srv) });
  base = `http://127.0.0.1:${server.port}`;
  auth = createAuth({
    config: { host: '127.0.0.1', port: server.port as number, publicUrl: base, storage: `file:${dir}` },
    store,
    now: () => NOW,
  });
  app = createApp(store, { port: server.port as number, auth });
});
afterEach(async () => {
  server.stop(true);
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

async function localUser(email: string, over: Partial<User> = {}): Promise<User> {
  const subject = normalEmail(email);
  const user: User = {
    id: userIdFor(LOCAL_ISSUER, subject),
    issuer: LOCAL_ISSUER,
    subject,
    email,
    name: email.split('@')[0] as string,
    role: 'viewer',
    orgAdmin: false,
    disabled: false,
    createdAt: NOW,
    lastLoginAt: NOW,
    kind: 'member',
    passwordHash: await hashPassword(PASSWORD),
    ...over,
  };
  await store.accounts.putUser(user);
  return user;
}

const sessionCookie = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((l) => l.startsWith('sab_session=') && !/Max-Age=0/.test(l))
    ?.split(';')[0];

async function signIn(email: string, password = PASSWORD): Promise<string> {
  const res = await fetch(`${base}/auth/password`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(303);
  return sessionCookie(res) as string;
}

const call = (method: string, path: string, cookie: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

let admin: User;
let adminCookie: string;
beforeEach(async () => {
  admin = await localUser('root@example.test', { orgAdmin: true, name: 'Root' });
  adminCookie = await signIn('root@example.test');
});

describe('the organisation log', () => {
  test('creating, resetting and changing a password each write a line, by whoever did it', async () => {
    const created = await call('POST', '/api/admin/users', adminCookie, {
      email: 'ann@example.test',
      name: 'Ann',
      password: PASSWORD,
      kind: 'viewer',
    });
    const ann = (await created.json()) as { id: string };
    await call('POST', `/api/admin/users/${ann.id}/password`, adminCookie, { password: NEW_PASSWORD });
    const bob = await localUser('bob@example.test');
    const bobCookie = await signIn('bob@example.test');
    expect((await call('POST', '/api/me/password', bobCookie, { current: PASSWORD, next: NEW_PASSWORD })).status).toBe(
      204,
    );
    const lines = (await store.accounts.listOrgLog()).map(({ actor, event }) => ({ actor, event }));
    expect(lines).toEqual([
      {
        actor: { kind: 'person', personId: admin.id },
        event: { type: 'account.create', userId: ann.id, email: 'ann@example.test', name: 'Ann', kind: 'viewer' },
      },
      {
        actor: { kind: 'person', personId: admin.id },
        event: { type: 'account.password', userId: ann.id, by: 'admin' },
      },
      {
        actor: { kind: 'person', personId: bob.id },
        event: { type: 'account.password', userId: bob.id, by: 'self' },
      },
    ]);
  });

  test('the forced change on the change page writes the line too', async () => {
    const ann = await localUser('ann@example.test', { mustChangePassword: true });
    const res = await fetch(`${base}/auth/password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ann@example.test', password: PASSWORD }),
    });
    const cookie = sessionCookie(res) as string;
    const done = await fetch(`${base}/auth/change-password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ current: PASSWORD, next: NEW_PASSWORD, confirm: NEW_PASSWORD }),
    });
    expect(done.status).toBe(303);
    expect((await store.accounts.listOrgLog()).at(-1)).toMatchObject({
      actor: { kind: 'person', personId: ann.id },
      event: { type: 'account.password', userId: ann.id, by: 'self' },
    });
  });
});

describe('creating a user', () => {
  const create = (fields: Record<string, unknown>, cookie = adminCookie) =>
    call('POST', '/api/admin/users', cookie, fields);

  test('makes a local account that must change its password, and its password signs in', async () => {
    const res = await create({ email: 'Ann@Example.test', name: '  Ann  ', password: PASSWORD, kind: 'viewer' });
    expect(res.status).toBe(201);
    const row = (await res.json()) as Record<string, unknown>;
    expect(row).toMatchObject({
      name: 'Ann',
      email: 'Ann@Example.test',
      kind: 'viewer',
      orgAdmin: false,
      disabled: false,
      mustChangePassword: true,
      local: true,
    });
    expect(row).not.toHaveProperty('passwordHash');
    const stored = (await store.accounts.getUser(row.id as string)) as User;
    expect(stored).toMatchObject({ issuer: LOCAL_ISSUER, subject: 'ann@example.test', mustChangePassword: true });
    expect(await verifyPassword(PASSWORD, stored.passwordHash)).toBe(true);
    const signedIn = await fetch(`${base}/auth/password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ann@example.test', password: PASSWORD }),
    });
    expect(signedIn.headers.get('location')).toBe('/auth/change-password?returnTo=%2F');
  });

  test('a member is the default kind', async () => {
    const res = await create({ email: 'bob@example.test', name: 'Bob', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { kind: string }).kind).toBe('member');
  });

  test('a bad password gives the password problem', async () => {
    const short = await create({ email: 'ann@example.test', name: 'Ann', password: 'short', kind: 'member' });
    expect(short.status).toBe(400);
    expect(await errorOf(short)).toBe('Use at least 10 characters.');
    const long = await create({ email: 'ann@example.test', name: 'Ann', password: 'x'.repeat(201), kind: 'member' });
    expect(long.status).toBe(400);
    expect(await errorOf(long)).toBe('Use at most 200 characters.');
    expect(await store.accounts.findUserByEmail('ann@example.test')).toBeNull();
  });

  test('a missing e-mail, name or unknown kind is refused', async () => {
    for (const fields of [
      { name: 'Ann', password: PASSWORD },
      { email: 'not an address', name: 'Ann', password: PASSWORD },
      { email: 'ann@example.test', name: '   ', password: PASSWORD },
      { email: 'ann@example.test', name: 'Ann', password: PASSWORD, kind: 'admin' },
      { email: 'ann@example.test', name: 'Ann' },
    ]) {
      expect((await create(fields)).status).toBe(400);
    }
  });

  test('an e-mail in use, in any case, is refused', async () => {
    await localUser('ann@example.test');
    const res = await create({ email: 'Ann@Example.test', name: 'Ann', password: PASSWORD, kind: 'member' });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('e-mail already in use');
    // Held by an OIDC account too.
    const { passwordHash: _hash, ...plain } = admin;
    await store.accounts.putUser({
      ...plain,
      id: 'u-oidc',
      issuer: 'https://idp.example',
      subject: 'sub-1',
      email: 'cy@example.test',
      orgAdmin: false,
    });
    const taken = await create({ email: ' CY@example.test ', name: 'Cy', password: PASSWORD, kind: 'member' });
    expect(taken.status).toBe(409);
  });

  test('only an organisation admin, and only with a browser session', async () => {
    await localUser('ann@example.test');
    const ann = await signIn('ann@example.test');
    expect((await create({ email: 'b@example.test', name: 'B', password: PASSWORD }, ann)).status).toBe(403);
    const { secret } = await createToken(store.accounts, admin.id, 'agent', () => NOW);
    const viaToken = await fetch(`${base}/api/admin/users`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'b@example.test', name: 'B', password: PASSWORD }),
    });
    expect(viaToken.status).toBe(403);
  });
});

describe('resetting a password', () => {
  test('sets the password and the flag, ends every session of the user and closes their streams', async () => {
    const ann = await localUser('ann@example.test');
    const first = await signIn('ann@example.test');
    const second = await signIn('ann@example.test');
    let closed = 0;
    auth.connections.track(ann.id, undefined, () => closed++);
    const res = await call('POST', `/api/admin/users/${ann.id}/password`, adminCookie, { password: NEW_PASSWORD });
    expect(res.status).toBe(204);
    expect(closed).toBe(1);
    expect((await call('GET', '/api/me', first)).status).toBe(401);
    expect((await call('GET', '/api/me', second)).status).toBe(401);
    expect(await auth.isSessionLive(first)).toBe(false);
    const stored = (await store.accounts.getUser(ann.id)) as User;
    expect(stored.mustChangePassword).toBe(true);
    expect(await verifyPassword(NEW_PASSWORD, stored.passwordHash)).toBe(true);
  });

  test('a password session of a flagged account is not live, so the socket check ends it', async () => {
    const ann = await localUser('ann@example.test');
    const cookie = await signIn('ann@example.test');
    expect(await auth.isSessionLive(cookie)).toBe(true);
    await store.accounts.setPassword(ann.id, ann.passwordHash as string, true);
    expect(await auth.isSessionLive(cookie)).toBe(false);
  });

  test('an account that signs in through its provider is refused, and nothing changes', async () => {
    const { passwordHash: _hash, ...plain } = admin;
    const oidc: User = {
      ...plain,
      id: 'u-oidc',
      issuer: 'https://idp.example',
      subject: 'sub-1',
      email: 'cy@example.test',
      orgAdmin: false,
    };
    await store.accounts.putUser(oidc);
    const before = (await store.accounts.listOrgLog()).length;
    const res = await call('POST', '/api/admin/users/u-oidc/password', adminCookie, { password: NEW_PASSWORD });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe('this account signs in through its provider');
    expect(await store.accounts.getUser('u-oidc')).toEqual(oidc);
    expect(await store.accounts.listOrgLog()).toHaveLength(before);
    const list = (await (await call('GET', '/api/admin/users', adminCookie)).json()) as {
      id: string;
      local: boolean;
    }[];
    expect(list.find((u) => u.id === 'u-oidc')?.local).toBe(false);
    expect(list.find((u) => u.id === admin.id)?.local).toBe(true);
  });

  test('leaves the user’s tokens working', async () => {
    const ann = await localUser('ann@example.test');
    const { secret } = await createToken(store.accounts, ann.id, 'agent', () => NOW);
    await call('POST', `/api/admin/users/${ann.id}/password`, adminCookie, { password: NEW_PASSWORD });
    expect((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(200);
  });

  test('a bad password, an unknown user and a non-admin are refused', async () => {
    const ann = await localUser('ann@example.test');
    const short = await call('POST', `/api/admin/users/${ann.id}/password`, adminCookie, { password: 'short' });
    expect(short.status).toBe(400);
    expect(await errorOf(short)).toBe('Use at least 10 characters.');
    const missing = await call('POST', '/api/admin/users/u-none/password', adminCookie, { password: NEW_PASSWORD });
    expect(missing.status).toBe(404);
    const annCookie = await signIn('ann@example.test');
    const own = await call('POST', `/api/admin/users/${admin.id}/password`, annCookie, { password: NEW_PASSWORD });
    expect(own.status).toBe(403);
  });
});

describe('the account kind', () => {
  test('PATCH takes kind, and an organisation admin cannot be a viewer', async () => {
    const ann = await localUser('ann@example.test');
    const res = await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { kind: 'viewer' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { kind: string }).kind).toBe('viewer');
    const history = await store.accounts.listOrgLog();
    expect(history.at(-1)).toMatchObject({
      actor: { kind: 'person', personId: admin.id },
      event: { type: 'account.change', userId: ann.id, change: 'kind member -> viewer' },
    });

    const refused = await call('PATCH', `/api/admin/users/${admin.id}`, adminCookie, { kind: 'viewer' });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("an organisation admin can't be a viewer");
    const flag = await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { orgAdmin: true });
    expect(flag.status).toBe(409);
    expect(await errorOf(flag)).toBe("an organisation admin can't be a viewer");
  });

  test('an unknown kind, or kind mixed with another change, is refused', async () => {
    const ann = await localUser('ann@example.test');
    expect((await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { kind: 'guest' })).status).toBe(400);
    const mixed = await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { kind: 'member', disabled: true });
    expect(mixed.status).toBe(400);
    expect(await errorOf(mixed)).toBe('send kind on its own');
  });
});

describe('a password and its log line are one write', () => {
  const failWrite = () => {
    store.accounts.setPassword = async () => {
      throw new Error('storage is down');
    };
  };
  const quiet = () => {
    const error = console.error;
    console.error = () => {};
    return () => {
      console.error = error;
    };
  };

  test('a reset whose write fails changes nothing: the sessions and the streams stay', async () => {
    const ann = await localUser('ann@example.test');
    const cookie = await signIn('ann@example.test');
    let closed = 0;
    auth.connections.track(ann.id, undefined, () => closed++, undefined, 'some session');
    failWrite();
    const restore = quiet();
    const res = await call('POST', `/api/admin/users/${ann.id}/password`, adminCookie, { password: NEW_PASSWORD });
    restore();
    expect(res.status).toBe(500);
    expect(closed).toBe(0);
    expect((await call('GET', '/api/me', cookie)).status).toBe(200);
  });

  test('a self-change whose write fails changes nothing: the other sessions stay', async () => {
    await localUser('ann@example.test');
    const here = await signIn('ann@example.test');
    const elsewhere = await signIn('ann@example.test');
    failWrite();
    const restore = quiet();
    const res = await call('POST', '/api/me/password', here, { current: PASSWORD, next: NEW_PASSWORD });
    restore();
    expect(res.status).toBe(500);
    expect((await call('GET', '/api/me', elsewhere)).status).toBe(200);
    expect((await call('GET', '/api/me', here)).status).toBe(200);
  });
});

describe('changing your own password closes the other sessions’ streams', () => {
  test("the other session's board stream ends, this one's and a token's go on", async () => {
    const ann = await localUser('ann@example.test', { orgAdmin: true });
    await store.create('b1', 'Board');
    const here = await signIn('ann@example.test');
    const elsewhere = await signIn('ann@example.test');
    const { secret } = await createToken(store.accounts, ann.id, 'agent', () => NOW);
    const open = async (headers: Record<string, string>) => {
      // In process: open streams over the network would hold up the client's next requests to this server.
      const res = await app.request(`${base}/api/boards/b1/events`, {
        headers: { host: new URL(base).host, ...headers },
      });
      expect(res.status).toBe(200);
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      let ended = false;
      const done = (async () => {
        while (!(await reader.read()).done) {}
        ended = true;
      })().catch(() => {
        ended = true;
      });
      return { done, ended: () => ended, cancel: () => reader.cancel().catch(() => {}) };
    };
    const mine = await open({ cookie: here });
    const theirs = await open({ cookie: elsewhere });
    const agent = await open({ authorization: `Bearer ${secret}` });
    const res = await call('POST', '/api/me/password', here, { current: PASSWORD, next: NEW_PASSWORD });
    expect(res.status).toBe(204);
    await theirs.done;
    await Bun.sleep(100);
    expect(mine.ended()).toBe(false);
    expect(agent.ended()).toBe(false);
    await mine.cancel();
    await agent.cancel();
  });
});

describe('changing your own password', () => {
  const change = (cookie: string, fields: Record<string, unknown>) => call('POST', '/api/me/password', cookie, fields);

  test('keeps this session, ends the others, leaves tokens alone', async () => {
    const ann = await localUser('ann@example.test');
    const here = await signIn('ann@example.test');
    const elsewhere = await signIn('ann@example.test');
    const { secret } = await createToken(store.accounts, ann.id, 'agent', () => NOW);
    const res = await change(here, { current: PASSWORD, next: NEW_PASSWORD });
    expect(res.status).toBe(204);
    expect((await call('GET', '/api/me', here)).status).toBe(200);
    expect((await call('GET', '/api/me', elsewhere)).status).toBe(401);
    expect((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(200);
    const stored = (await store.accounts.getUser(ann.id)) as User;
    expect(stored.mustChangePassword).toBe(false);
    expect(await verifyPassword(NEW_PASSWORD, stored.passwordHash)).toBe(true);
  });

  test('a wrong current password is refused and counts against the limiter', async () => {
    await localUser('ann@example.test');
    const cookie = await signIn('ann@example.test');
    const wrong = await change(cookie, { current: 'not it at all', next: NEW_PASSWORD });
    expect(wrong.status).toBe(403);
    expect(await errorOf(wrong)).toBe('current password is wrong');
    for (let i = 0; i < 9; i++) await change(cookie, { current: `wrong ${i} password`, next: NEW_PASSWORD });
    const limited = await change(cookie, { current: PASSWORD, next: NEW_PASSWORD });
    expect(limited.status).toBe(429);
    expect(await errorOf(limited)).toMatch(/^Too many failed sign-ins\. Try again in \d+ minutes?\.$/);
    const retryAfter = Number(limited.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(15 * 60);
  });

  test('a bad new password gives the password problem', async () => {
    await localUser('ann@example.test');
    const cookie = await signIn('ann@example.test');
    const res = await change(cookie, { current: PASSWORD, next: 'short' });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe('Use at least 10 characters.');
  });

  test('needs a browser session', async () => {
    const { secret } = await createToken(store.accounts, admin.id, 'agent', () => NOW);
    const res = await fetch(`${base}/api/me/password`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ current: PASSWORD, next: NEW_PASSWORD }),
    });
    expect(res.status).toBe(403);
  });
});

describe('/api/me', () => {
  test('carries e-mail, kind, the must-change flag and the OIDC label', async () => {
    const res = await call('GET', '/api/me', adminCookie);
    expect(await res.json()).toEqual({
      user: {
        id: admin.id,
        name: 'Root',
        email: 'root@example.test',
        orgAdmin: true,
        kind: 'member',
        mustChangePassword: false,
        hasPassword: true,
      },
      oidc: null,
      policies: { createCanvas: 'orgAdmins', createBoard: 'members' },
      override: null,
    });
  });
});

describe('no route gives out a password hash (Review Focus 1)', () => {
  test('every user-returning route', async () => {
    const ann = await localUser('ann@example.test');
    const answers: Response[] = [
      await call('GET', '/api/me', adminCookie),
      await call('GET', '/api/me?canvas=default', adminCookie),
      await call('GET', '/api/admin/users', adminCookie),
      await call('POST', '/api/admin/users', adminCookie, {
        email: 'new@example.test',
        name: 'New',
        password: PASSWORD,
        kind: 'member',
      }),
      await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { disabled: true }),
      await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { disabled: false }),
      await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { kind: 'viewer' }),
      await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { kind: 'member' }),
      await call('PATCH', `/api/admin/users/${ann.id}`, adminCookie, { orgAdmin: true }),
      await call('GET', '/api/people', adminCookie),
    ];
    for (const res of answers) {
      expect(res.status).toBeLessThan(300);
      const text = await res.text();
      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain('$argon2');
    }
  });
});
