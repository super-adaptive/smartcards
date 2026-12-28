import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LOCAL_ISSUER, type User } from '../../shared/accounts';
import type { Actor } from '../../shared/types';
import { createApp } from '../app';
import type { ServerConfig } from '../config';
import { changeLines } from '../storage/accounts-contract';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { type FakeProvider, type FakeSignIn, type Outage, startFakeProvider } from './fake-provider';
import { type Auth, createAuth } from './oidc';
import { sha256 } from './sessions';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const START = '2026-10-31T06:17:48.551Z';
const DAY_MS = 24 * 60 * 60 * 1000;
const later = (ms: number) => new Date(Date.parse(START) + ms).toISOString();

let dir: string;
let provider: FakeProvider;
let backend: FileBackend;
let store: BoardStore;
let auth: Auth;
let app: Hono;
let clock: string;
let warn: ReturnType<typeof vi.spyOn>;

function build(over: Partial<ServerConfig> = {}, clientDir?: string) {
  const publicUrl = over.publicUrl ?? PUBLIC_URL;
  const config: ServerConfig = {
    host: '127.0.0.1',
    port: 4020,
    publicUrl,
    oidc: provider.oidc,
    storage: `file:${dir}`,
    ...over,
  };
  auth = createAuth({ config, store, now: () => clock });
  app = createApp(store, { port: 4020, publicUrl, auth, clientDir });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-oidc-'));
  provider = await startFakeProvider();
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend);
  clock = START;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  build();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await provider.close();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const get = (path: string, cookie?: string, host = HOST) =>
  app.request(`${PUBLIC_URL}${path}`, { headers: { host, ...(cookie ? { cookie } : {}) } });

/** One Set-Cookie line by cookie name; deletions (Max-Age=0) included. */
const setCookie = (res: Response, name: string) =>
  res.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
const cookiePair = (line: string | undefined) => (line ?? '').split(';')[0] as string;
/** The pending-login cookie is named after the login's state, so two tabs don't overwrite each other. */
const pendingCookie = (res: Response) => res.headers.getSetCookie().find((line) => line.startsWith('sab_login_'));

/** Starts a login and walks through the provider, stopping at the URL the provider sends the browser back to. */
async function throughProvider(path = '/auth/oidc') {
  const login = await get(path);
  expect(login.status).toBe(302);
  const authorize = new URL(login.headers.get('location') as string);
  const back = await fetch(authorize, { redirect: 'manual' });
  return {
    login,
    authorize,
    back: new URL(back.headers.get('location') as string),
    loginCookie: cookiePair(pendingCookie(login)),
  };
}

async function signIn(claims?: Record<string, unknown>, path?: string) {
  if (claims) provider.next = { claims };
  const { back, loginCookie } = await throughProvider(path);
  return get(`${back.pathname}${back.search}`, loginCookie);
}

/** Signs in and returns the session cookie pair, ready for a `cookie` header. */
async function session(claims?: Record<string, unknown>) {
  const res = await signIn(claims);
  expect(res.status).toBe(302);
  return cookiePair(setCookie(res, 'sab_session'));
}

const present = (cookie: string) => new Request(`${PUBLIC_URL}/api/boards`, { headers: { cookie } });
const users = () => backend.accounts.listUsers();
const sessionHash = (cookie: string) => sha256(cookie.slice('sab_session='.length));
const setRole = (user: User, role: User['role']) => backend.accounts.putUser({ ...user, role });

describe('login', () => {
  test('login redirects with PKCE, state and nonce; the callback creates a viewer and sets a cookie', async () => {
    const { login, authorize, back, loginCookie } = await throughProvider();
    const q = authorize.searchParams;
    expect(authorize.href.startsWith(`${provider.oidc.issuer}/authorize`)).toBe(true);
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe(provider.oidc.clientId);
    expect(q.get('redirect_uri')).toBe(`${PUBLIC_URL}/auth/callback`);
    expect(q.get('scope')?.split(' ')).toEqual(expect.arrayContaining(['openid', 'email', 'profile']));
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toBeTruthy();
    expect(q.get('state')).toBeTruthy();
    expect(q.get('nonce')).toBeTruthy();
    const pending = pendingCookie(login) as string;
    expect(pending.startsWith(`sab_login_${q.get('state')}=`)).toBe(true);
    expect(pending).toMatch(/HttpOnly/);
    expect(pending).toMatch(/SameSite=Lax/);
    expect(pending).toMatch(/Secure/);
    expect(pending).toMatch(/Max-Age=600/);

    const res = await get(`${back.pathname}${back.search}`, loginCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    const cookie = setCookie(res, 'sab_session') as string;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/Path=\//);
    expect(pendingCookie(res)).toMatch(/Max-Age=0/);

    const [user] = await users();
    expect(user).toMatchObject({
      issuer: provider.oidc.issuer,
      subject: 'sub-1',
      email: 'ada@example.com',
      name: 'Ada',
      role: 'viewer',
      disabled: false,
      createdAt: START,
      lastLoginAt: START,
    });
    const principal = await auth.authenticate(present(cookiePair(cookie)));
    expect(principal).toEqual({ user, via: 'session', signIn: 'oidc', sessionHash: sessionHash(cookiePair(cookie)) });
  });

  test('cookies are not Secure on a plain http public URL', async () => {
    build({ publicUrl: 'http://127.0.0.1:4020' });
    const login = await app.request('http://127.0.0.1:4020/auth/oidc', { headers: { host: '127.0.0.1:4020' } });
    expect(pendingCookie(login)).not.toMatch(/Secure/);
    const authorize = new URL(login.headers.get('location') as string);
    expect(authorize.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:4020/auth/callback');
    const back = new URL((await fetch(authorize, { redirect: 'manual' })).headers.get('location') as string);
    const res = await app.request(back.href, {
      headers: { host: '127.0.0.1:4020', cookie: cookiePair(pendingCookie(login)) },
    });
    expect(setCookie(res, 'sab_session')).not.toMatch(/Secure/);
    expect(setCookie(res, 'sab_session')).toMatch(/HttpOnly/);
  });

  test('a wrong state or nonce is refused and creates nothing', async () => {
    const { back, loginCookie } = await throughProvider();
    back.searchParams.set('state', 'not-the-state');
    const wrongState = await get(`${back.pathname}${back.search}`, loginCookie);
    expect(wrongState.status).toBe(400);
    expect(setCookie(wrongState, 'sab_session')).toBeUndefined();

    const wrongNonce = await signIn({ sub: 'sub-1', nonce: 'not-the-nonce' });
    expect(wrongNonce.status).toBe(400);
    expect(setCookie(wrongNonce, 'sab_session')).toBeUndefined();
    expect(await users()).toEqual([]);
  });

  test('a callback without the login cookie, or with a mangled one, is refused', async () => {
    const { back, loginCookie } = await throughProvider();
    const name = loginCookie.split('=')[0];
    for (const cookie of [undefined, `${name}=garbage`, `${name}=e30`]) {
      const res = await get(`${back.pathname}${back.search}`, cookie);
      expect(res.status).toBe(400);
      expect(setCookie(res, 'sab_session')).toBeUndefined();
    }
    expect(await users()).toEqual([]);
  });

  test('a PKCE verifier that does not match is refused', async () => {
    const { back, loginCookie } = await throughProvider();
    const [name, value] = loginCookie.split('=') as [string, string];
    const pending = JSON.parse(Buffer.from(value, 'base64url').toString());
    const tampered = Buffer.from(JSON.stringify({ ...pending, verifier: 'x'.repeat(43) })).toString('base64url');
    const res = await get(`${back.pathname}${back.search}`, `${name}=${tampered}`);
    expect(res.status).toBe(400);
    expect(await users()).toEqual([]);
  });

  test.each<[string, FakeSignIn]>([
    ['a forged signature', { forged: true, claims: {} }],
    ['a wrong issuer', { claims: { iss: 'https://other.example' } }],
    ['a wrong audience', { claims: { aud: 'another-client' } }],
    ['an expired token', { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }],
  ])('an ID token with %s is refused', async (_name, next) => {
    provider.next = { forged: next.forged, claims: { sub: 'sub-1', ...next.claims } };
    const { back, loginCookie } = await throughProvider();
    const res = await get(`${back.pathname}${back.search}`, loginCookie);
    expect(res.status).toBe(400);
    expect(setCookie(res, 'sab_session')).toBeUndefined();
    expect(await users()).toEqual([]);
  });

  test('a refused provider response says only what the person can act on, and logs no secrets', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { back, loginCookie } = await throughProvider();
    const code = back.searchParams.get('code') as string;
    back.searchParams.set('state', 'not-the-state');
    const res = await get(`${back.pathname}${back.search}`, loginCookie);
    const page = await res.text();
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(page).toContain('/auth/login');
    expect(page).not.toMatch(/state|nonce|token/i);
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(loginCookie.split('=')[1]);
    expect(logged).not.toContain(provider.oidc.clientSecret);
  });

  test('a provider that cannot be reached gets a plain page, and the next try works', async () => {
    const reachable = provider.oidc;
    build({ oidc: { ...reachable, issuer: 'http://127.0.0.1:9' } });
    const down = await get('/auth/oidc');
    expect(down.status).toBe(503);
    expect(await down.text()).toMatch(/try again/i);
    expect(pendingCookie(down)).toBeUndefined();

    build();
    expect((await get('/auth/oidc')).status).toBe(302);
  });

  test('two logins at once both complete, whichever comes back first', async () => {
    const first = await throughProvider('/auth/oidc?returnTo=/first');
    const second = await throughProvider('/auth/oidc?returnTo=/second');
    const both = `${first.loginCookie}; ${second.loginCookie}`;

    const winner = await get(`${second.back.pathname}${second.back.search}`, both);
    expect(winner.headers.get('location')).toBe('/second');
    expect(pendingCookie(winner)?.startsWith(second.loginCookie.split('=')[0] as string)).toBe(true);
    expect(pendingCookie(winner)).toMatch(/Max-Age=0/);

    const other = await get(`${first.back.pathname}${first.back.search}`, first.loginCookie);
    expect(other.headers.get('location')).toBe('/first');
    expect(setCookie(other, 'sab_session')).toBeTruthy();
  });

  test('a callback with a stale state leaves the login in progress alone', async () => {
    const stale = await throughProvider();
    const current = await throughProvider();
    const res = await get(`${stale.back.pathname}${stale.back.search}`, current.loginCookie);
    expect(res.status).toBe(400);
    expect(pendingCookie(res)).toBeUndefined();
    const done = await get(`${current.back.pathname}${current.back.search}`, current.loginCookie);
    expect(setCookie(done, 'sab_session')).toBeTruthy();
  });

  test('signing in again ends the session the browser came with', async () => {
    const old = await session();
    const { back, loginCookie } = await throughProvider();
    const res = await get(`${back.pathname}${back.search}`, `${old}; ${loginCookie}`);
    const fresh = cookiePair(setCookie(res, 'sab_session'));
    expect(fresh).not.toBe(old);
    expect(await backend.accounts.getSession(sessionHash(old))).toBeNull();
    expect(await auth.authenticate(present(old))).toBeNull();
    expect(await auth.authenticate(present(fresh))).not.toBeNull();
  });

  test('a refused sign-in leaves the session the browser came with', async () => {
    const old = await session();
    const { back, loginCookie } = await throughProvider();
    back.searchParams.set('code', 'not-the-code');
    const res = await get(`${back.pathname}${back.search}`, `${old}; ${loginCookie}`);
    expect(res.status).toBe(400);
    expect(await auth.authenticate(present(old))).not.toBeNull();
  });

  test('every /auth response says not to store it', async () => {
    const { login, back, loginCookie } = await throughProvider();
    expect(login.headers.get('cache-control')).toBe('no-store');
    const done = await get(`${back.pathname}${back.search}`, loginCookie);
    expect(done.headers.get('cache-control')).toBe('no-store');
    const refused = await get('/auth/callback?code=x&state=y');
    expect(refused.headers.get('cache-control')).toBe('no-store');
    const out = await app.request(`${PUBLIC_URL}/auth/logout`, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(out.headers.get('cache-control')).toBe('no-store');
  });

  test.each<[string, Outage]>([
    ['a token endpoint answering 500', { at: 'token', how: 'status' }],
    ['a token endpoint reporting a server error', { at: 'token', how: 'body' }],
    ['a token endpoint dropping the connection', { at: 'token', how: 'socket' }],
    ['a key endpoint answering 500', { at: 'jwks', how: 'status' }],
    ['a key endpoint dropping the connection', { at: 'jwks', how: 'socket' }],
  ])('%s gets the outage page, not "sign in again"', async (_name, outage) => {
    const { back, loginCookie } = await throughProvider();
    provider.outage = outage;
    const res = await get(`${back.pathname}${back.search}`, loginCookie);
    expect(res.status).toBe(503);
    expect(await res.text()).toMatch(/cannot be reached/);
    expect(setCookie(res, 'sab_session')).toBeUndefined();
    expect(await users()).toEqual([]);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(back.searchParams.get('code'));
    expect(logged).not.toContain(provider.oidc.clientSecret);
  });

  test('the same subject signing in again keeps the same user id and role', async () => {
    await session();
    const [first] = (await users()) as [User];
    await setRole(first, 'editor');

    clock = later(DAY_MS);
    await session({ sub: 'sub-1', email: 'ada@new.example', email_verified: true, name: 'Ada L.', role: 'admin' });
    const [again, ...rest] = (await users()) as [User];
    expect(rest).toEqual([]);
    expect(again).toEqual({
      ...first,
      role: 'editor',
      email: 'ada@new.example',
      name: 'Ada L.',
      lastLoginAt: later(DAY_MS),
    });
  });

  test('a disable or role change that lands during a sign-in survives it', async () => {
    await session();
    const [user] = (await users()) as [User];
    const find = backend.accounts.findUserBySubject.bind(backend.accounts);
    vi.spyOn(backend.accounts, 'findUserBySubject').mockImplementationOnce(async (issuer, subject) => {
      const read = await find(issuer, subject);
      await backend.accounts.putUser({ ...user, role: 'editor', disabled: true });
      return read;
    });
    clock = later(DAY_MS);
    const res = await signIn();
    expect(res.status).toBe(403);
    expect(setCookie(res, 'sab_session')).toBeUndefined();
    expect(await users()).toEqual([{ ...user, role: 'editor', disabled: true }]);
  });

  test("another subject's verified e-mail never signs into an OIDC account: it makes its own, without the address", async () => {
    const ada = await session({ sub: 'sub-1', email: 'a@x.test', email_verified: true, name: 'Ada' });
    const other = await session({ sub: 'sub-2', email: 'A@x.test', email_verified: true, name: 'Other' });
    const whose = async (cookie: string) => (await auth.authenticate(present(cookie)))?.user;
    expect((await whose(other))?.id).not.toBe((await whose(ada))?.id);
    const bySubject = new Map((await users()).map((u) => [u.subject, u.email]));
    expect(bySubject).toEqual(
      new Map([
        ['sub-1', 'a@x.test'],
        ['sub-2', null],
      ]),
    );
  });

  test('a verified e-mail another account holds is stored as none, and the sign-in goes ahead', async () => {
    await session({ sub: 'sub-1', email: 'ada@example.com', email_verified: true, name: 'Ada' });
    await session({ sub: 'sub-2', email: 'ada.two@example.com', email_verified: true, name: 'Ada' });
    // sub-2 is found by its subject first, so the address sub-1 holds can't be moved onto it.
    const res = await signIn({ sub: 'sub-2', email: 'ADA@example.com', email_verified: true, name: 'Ada' });
    expect(res.status).toBe(302);
    const byId = new Map((await users()).map((u) => [u.subject, u.email]));
    expect(byId).toEqual(
      new Map([
        ['sub-1', 'ada@example.com'],
        ['sub-2', null],
      ]),
    );
  });

  test('an e-mail the provider does not vouch for is never stored', async () => {
    await session({ sub: 'sub-1', email: 'ada@example.com', name: 'Ada' });
    await session({ sub: 'sub-2', email: 'grace@example.com', email_verified: false, name: 'Grace' });
    expect((await users()).map((u) => u.email)).toEqual([null, null]);
    // A verified sign-in stores it.
    await session({ sub: 'sub-1', email: 'ada@example.com', email_verified: true, name: 'Ada' });
    expect((await users()).find((u) => u.subject === 'sub-1')?.email).toBe('ada@example.com');
  });

  test('an unverified sign-in keeps the stored e-mail as it is', async () => {
    await session({ sub: 'sub-1', email: 'x@y.test', email_verified: true, name: 'Ada' });
    for (const claims of [
      { email: 'other@y.test', email_verified: 'true' },
      { email: 'other@y.test', email_verified: false },
      {},
    ]) {
      await session({ sub: 'sub-1', name: 'Ada', ...claims });
      expect((await users()).find((u) => u.subject === 'sub-1')?.email).toBe('x@y.test');
    }
  });

  test('a person without an email or name claim still gets a usable record', async () => {
    await session({ sub: 'sub-9', preferred_username: 'grace@example.com' });
    expect((await users())[0]).toMatchObject({ email: null, name: 'grace@example.com' });
    await session({ sub: 'sub-10' });
    expect((await users()).find((u) => u.subject === 'sub-10')).toMatchObject({ email: null, name: 'Unnamed user' });
  });

  test('a blank name claim falls back to the email, then to a fixed label, never a blank roster entry', async () => {
    await session({ sub: 'sub-11', name: '   ', email: 'ada@example.com', email_verified: true });
    expect((await users()).find((u) => u.subject === 'sub-11')).toMatchObject({ name: 'ada@example.com' });
    await session({ sub: 'sub-12', name: ' \t ', preferred_username: '  ', email: '  ' });
    expect((await users()).find((u) => u.subject === 'sub-12')).toMatchObject({ email: null, name: 'Unnamed user' });
    await session({ sub: 'sub-13', name: '  Ada L.  ' });
    expect((await users()).find((u) => u.subject === 'sub-13')).toMatchObject({ name: 'Ada L.' });
  });

  test('an unverified e-mail is never the name either', async () => {
    await session({ sub: 'sub-14', email: 'boss@example.com', email_verified: false });
    expect((await users()).find((u) => u.subject === 'sub-14')).toMatchObject({ email: null, name: 'Unnamed user' });
    await session({ sub: 'sub-15', email: 'boss@example.com', preferred_username: 'grace' });
    expect((await users()).find((u) => u.subject === 'sub-15')).toMatchObject({ name: 'grace' });
  });

  test('a disabled user is refused at callback with a plain message', async () => {
    build({ admin: 'ada@example.com' });
    await session();
    const [user] = (await users()) as [User];
    const disabled = { ...user, role: 'viewer' as const, disabled: true };
    await backend.accounts.putUser(disabled);

    clock = later(DAY_MS);
    const res = await signIn();
    expect(res.status).toBe(403);
    expect(setCookie(res, 'sab_session')).toBeUndefined();
    expect(await res.text()).toMatch(/administrator/i);
    expect(await users()).toEqual([disabled]);
  });
});

describe('/api/me of an OIDC-only account', () => {
  test('has no password to change, and names the provider', async () => {
    const cookie = await session({ sub: 'sub-1', email: 'ada@example.com', email_verified: true, name: 'Ada' });
    const me = (await (await get('/api/me', cookie)).json()) as {
      user: { hasPassword: boolean };
      oidc: { label: string } | null;
    };
    expect(me.user.hasPassword).toBe(false);
    expect(me.oidc).toEqual({ label: new URL(provider.oidc.issuer).host });
    expect(JSON.stringify(me)).not.toContain('passwordHash');
  });
});

describe('a local account met through OIDC', () => {
  const local = async (email: string, over: Partial<User> = {}): Promise<User> => {
    const user: User = {
      id: 'u-local-ann',
      issuer: LOCAL_ISSUER,
      subject: email.toLowerCase(),
      email,
      name: 'Ann Local',
      role: 'viewer',
      disabled: false,
      createdAt: START,
      lastLoginAt: START,
      kind: 'member',
      passwordHash: '$argon2id$v=19$m=65536,t=2,p=1$c2FsdA$aGFzaA',
      ...over,
    };
    await backend.accounts.putUser(user);
    return user;
  };
  const whose = async (cookie: string) => (await auth.authenticate(present(cookie)))?.user;

  test('a verified e-mail equal to it in another case signs into it, and it stays local', async () => {
    const ann = await local('ann@example.test');
    clock = later(DAY_MS);
    const cookie = await session({ sub: 'sub-ann', email: 'Ann@Example.test', email_verified: true, name: 'Ann O.' });
    expect((await whose(cookie))?.id).toBe(ann.id);
    const all = await users();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      issuer: LOCAL_ISSUER,
      subject: 'ann@example.test',
      email: 'ann@example.test',
      name: 'Ann Local',
      lastLoginAt: later(DAY_MS),
    });
  });

  test('a verified e-mail equal to a local organisation admin does not sign into it: a new member, no address', async () => {
    const admin = await local('ann@example.test', { orgAdmin: true, role: 'admin' });
    const cookie = await session({ sub: 'sub-ann', email: 'ann@example.test', email_verified: true, name: 'Ann' });
    const user = await whose(cookie);
    expect(user?.id).not.toBe(admin.id);
    expect(user).toMatchObject({ issuer: provider.oidc.issuer, subject: 'sub-ann', email: null, kind: 'member' });
    expect(user?.orgAdmin).not.toBe(true);
    expect(await backend.accounts.getUser(admin.id)).toEqual(admin);
    // The same sign-in onto a local member still links.
    const bob = await local('bob@example.test', { id: 'u-local-bob', name: 'Bob Local' });
    const again = await session({ sub: 'sub-bob', email: 'bob@example.test', email_verified: true, name: 'Bob' });
    expect((await whose(again))?.id).toBe(bob.id);
  });

  test.each([
    ['no verification claim', {}],
    ['email_verified false', { email_verified: false }],
    ['email_verified as a string', { email_verified: 'true' }],
  ])('an unverified e-mail (%s) makes a separate member without an address', async (_name, verified) => {
    const ann = await local('ann@example.test');
    const cookie = await session({ sub: 'sub-ann', email: 'ann@example.test', name: 'Ann', ...verified });
    const user = await whose(cookie);
    expect(user?.id).not.toBe(ann.id);
    expect(user).toMatchObject({ issuer: provider.oidc.issuer, subject: 'sub-ann', email: null, kind: 'member' });
    expect(await backend.accounts.getUser(ann.id)).toEqual(ann);
  });

  test('a disabled local account matched by e-mail is refused', async () => {
    await local('ann@example.test', { disabled: true });
    const res = await signIn({ sub: 'sub-ann', email: 'ann@example.test', email_verified: true });
    expect(res.status).toBe(403);
    expect(setCookie(res, 'sab_session')).toBeUndefined();
  });

  test('an account that must change its password is not held up when it signs in through OIDC', async () => {
    const ann = await local('ann@example.test', { mustChangePassword: true });
    const res = await signIn(
      { sub: 'sub-ann', email: 'ann@example.test', email_verified: true },
      '/auth/oidc?returnTo=/b',
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/b');
    const cookie = cookiePair(setCookie(res, 'sab_session'));
    expect((await get('/api/me', cookie)).status).toBe(200);
    expect(await auth.isSessionLive(cookie)).toBe(true);
    // The flag stays until a password sign-in changes it.
    expect((await backend.accounts.getUser(ann.id))?.mustChangePassword).toBe(true);
  });

  test('a password session cannot pass for an OIDC one', async () => {
    const ann = await local('ann@example.test', { mustChangePassword: true });
    const cookie = await session({ sub: 'sub-ann', email: 'ann@example.test', email_verified: true });
    const secret = cookie.slice('sab_session='.length);
    // The mark is covered by the stored hash: taking it off an OIDC session's secret finds no session.
    expect((await get('/api/me', `sab_session=${secret.slice(2)}`)).status).toBe(401);
    // A password session (no mark) of the flagged account is held up, and adding the mark finds no session either.
    const password = 'password-session-secret';
    await backend.accounts.putSession({ hash: sha256(password), userId: ann.id, expiresAt: later(DAY_MS) });
    expect((await get('/api/me', `sab_session=${password}`)).status).toBe(403);
    expect(await auth.isSessionLive(`sab_session=${password}`)).toBe(false);
    expect((await get('/api/me', `sab_session=o.${password}`)).status).toBe(401);
  });
});

describe('the admin setting', () => {
  /** The organisation log without the `migrated: …` lines every new sign-in writes. */
  const promotions = async () =>
    (await backend.accounts.listOrgLog()).filter((l) => 'change' in l.event && !l.event.change.startsWith('migrated:'));

  test('the admin setting promotes only while no admin exists', async () => {
    build({ admin: 'Ada@Example.com' });
    await session();
    const [ada] = (await users()) as [User];
    expect(ada).toMatchObject({ role: 'admin', orgAdmin: true });
    expect(await promotions()).toEqual([
      expect.objectContaining({
        at: START,
        actor: { kind: 'person', personId: ada.id },
        event: expect.objectContaining({ userId: ada.id }),
      }),
    ]);

    await session({ sub: 'sub-2', email: 'grace@example.com', name: 'Grace' });
    const grace = (await users()).find((u) => u.subject === 'sub-2') as User;
    expect(grace.orgAdmin).toBe(false);
    await backend.accounts.putUser({ ...grace, orgAdmin: true });
    await backend.accounts.putUser({ ...ada, orgAdmin: false });

    await session();
    expect((await users()).find((u) => u.id === ada.id)?.orgAdmin).toBe(false);
    expect(await promotions()).toHaveLength(1);
  });

  test('a promotion is logged without the claim values', async () => {
    build({ admin: 'ada@example.com' });
    await session({ sub: 'sub-1', email: 'ada@example.com', email_verified: true, name: 'Ada' });
    const lines = warn.mock.calls.map((call: unknown[]) => call.join(' ')).filter((l: string) => /admin/i.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/ada@|sub-1/i);
    await session();
    expect(warn.mock.calls.filter((call: unknown[]) => /admin/i.test(call.join(' ')))).toHaveLength(1);
  });

  test('a user the setting matches, disabled during the sign-in, is not promoted', async () => {
    build({ admin: 'ada@example.com' });
    await session({ sub: 'sub-1', email: 'someone@example.com', name: 'Ada' });
    const [ada] = (await users()) as [User];
    const record = backend.accounts.recordLogin.bind(backend.accounts);
    vi.spyOn(backend.accounts, 'recordLogin').mockImplementationOnce(async (id, fields) => {
      const stored = await record(id, fields);
      await backend.accounts.putUser({ ...(stored as User), disabled: true });
      return stored;
    });
    await signIn({ sub: 'sub-1', email: 'ada@example.com', name: 'Ada' });
    expect(await backend.accounts.getUser(ada.id)).toMatchObject({ role: 'viewer', orgAdmin: false, disabled: true });
    expect(await promotions()).toEqual([]);
  });

  test('it matches preferred_username too, and nobody else', async () => {
    build({ admin: 'ada@example.com' });
    await session({ sub: 'sub-1', email: 'someone@example.com', preferred_username: 'someone@example.com' });
    expect((await users())[0]?.role).toBe('viewer');
    await session({ sub: 'sub-2', preferred_username: 'ADA@example.com' });
    expect((await users()).find((u) => u.subject === 'sub-2')?.role).toBe('admin');
  });

  test('an email the provider says is unverified does not count', async () => {
    build({ admin: 'ada@example.com' });
    await session({ sub: 'sub-1', email: 'ada@example.com', email_verified: false });
    expect((await users())[0]?.role).toBe('viewer');
    await session({ sub: 'sub-2', email: 'ada.two@example.com', email_verified: 'false' });
    expect((await users()).find((u) => u.subject === 'sub-2')?.role).toBe('viewer');
    // Only a claim of exactly true vouches for the address.
    await session({ sub: 'sub-3', email: 'ada@example.com' });
    expect((await users()).find((u) => u.subject === 'sub-3')?.role).toBe('viewer');
  });

  test('without the setting nobody is promoted', async () => {
    await session();
    expect((await users())[0]?.role).toBe('viewer');
  });
});

describe('roles on sign-in', () => {
  const SIGN_IN: Actor = { kind: 'agent', agentId: 'sign-in', initiative: 'self' };
  const kindOf = async (id: string) => (await backend.accounts.getUser(id))?.kind ?? 'member';

  test('a new sign-in is a member and writes no canvas entry', async () => {
    await session();
    const [ada] = (await users()) as [User];
    expect(ada).toMatchObject({ role: 'viewer', orgAdmin: false, kind: 'member' });
    expect(store.canvases.changes('default')).toEqual([]);
    await session();
    expect(store.canvases.changes('default')).toEqual([]);
    expect(changeLines(await backend.accounts.listOrgLog()).map(([, text]) => text)).toEqual([
      'migrated: role viewer, orgAdmin off',
    ]);
  });

  test('the --admin user becomes organisation admin', async () => {
    build({ admin: 'ada@example.com' });
    await session();
    const [ada] = (await users()) as [User];
    expect(ada.orgAdmin).toBe(true);
    expect(changeLines(await backend.accounts.listOrgLog()).map(([, text]) => text)).toEqual([
      'migrated: role viewer, orgAdmin off',
      'orgAdmin off -> on (SMARTCARDS_ADMIN)',
    ]);
  });

  test('a user lacking the flag is migrated on sign-in: a stage-2 editor gets nothing, a stage-2 viewer is a viewer', async () => {
    const ADA = { sub: 'sub-1', email: 'ada@example.com', name: 'Ada' };
    const BEA = { sub: 'sub-2', email: 'bea@example.com', name: 'Bea' };
    await session(ADA);
    await session(BEA);
    const all = await users();
    const ada = all.find((u) => u.subject === 'sub-1')!;
    const bea = all.find((u) => u.subject === 'sub-2')!;
    // As stage-2 accounts that never signed in since the upgrade would be, had the open not migrated them yet.
    const { orgAdmin: _a, kind: _ak, ...editor } = ada;
    const { orgAdmin: _b, kind: _bk, ...viewer } = bea;
    await backend.accounts.putUser({ ...editor, role: 'editor' });
    await backend.accounts.putUser({ ...viewer, role: 'viewer' });
    clock = later(DAY_MS);
    await session(ADA);
    await session(BEA);
    expect((await backend.accounts.getUser(ada.id))?.orgAdmin).toBe(false);
    expect((await backend.accounts.getUser(bea.id))?.orgAdmin).toBe(false);
    expect(await kindOf(ada.id)).toBe('member');
    expect(await kindOf(bea.id)).toBe('viewer');
    expect(store.canvases.changes('default')).toEqual([]);
    const lines = await backend.accounts.listOrgLog();
    expect(lines.find((e) => 'change' in e.event && e.event.change === 'kind member -> viewer')?.actor).toEqual(
      SIGN_IN,
    );
  });

  test('a stage-2 admin store: a new sign-in after open is not promoted, and the migrated admin is the last organisation admin', async () => {
    // Grace was the stage-2 admin; the --admin setting names Ada, who signs in for the first time after the upgrade.
    const grace: User = {
      id: 'u-grace',
      issuer: provider.oidc.issuer,
      subject: 'sub-grace',
      email: 'grace@example.com',
      name: 'Grace',
      role: 'admin',
      disabled: false,
      createdAt: START,
      lastLoginAt: START,
    };
    await backend.accounts.putUser(grace);
    await store.close();
    backend = new FileBackend(dir);
    store = await BoardStore.open(backend);
    build({ admin: 'ada@example.com' });

    await session();
    const ada = (await users()).find((u) => u.subject === 'sub-1') as User;
    expect(ada).toMatchObject({ role: 'viewer', orgAdmin: false });
    expect(await backend.accounts.getUser(grace.id)).toMatchObject({ orgAdmin: true });
    const stamp = { at: START, actor: { kind: 'person', personId: grace.id } as const };
    expect(await backend.accounts.changeAccess(grace.id, { orgAdmin: false }, stamp)).toEqual({
      outcome: 'last-admin',
    });
    expect(await backend.accounts.changeAccess(grace.id, { disabled: true }, stamp)).toEqual({
      outcome: 'last-admin',
    });
  });
});

describe('sessions', () => {
  test('a session lasts 30 days, refreshes on use, and an expired one gives null', async () => {
    const cookie = await session();
    const hash = sessionHash(cookie);
    expect((await backend.accounts.getSession(hash))?.expiresAt).toBe(later(30 * DAY_MS));

    clock = later(29 * DAY_MS);
    expect(await auth.authenticate(present(cookie))).not.toBeNull();
    expect((await backend.accounts.getSession(hash))?.expiresAt).toBe(later(59 * DAY_MS));

    clock = later(59 * DAY_MS - 1);
    expect(await auth.authenticate(present(cookie))).not.toBeNull();

    clock = later(89 * DAY_MS);
    expect(await auth.authenticate(present(cookie))).toBeNull();
    expect(await backend.accounts.getSession(hash)).toBeNull();
  });

  test('the cookie outlives the stored expiry, so refreshing on use is not cut short by the browser', async () => {
    const res = await signIn();
    const maxAge = Number(/Max-Age=(\d+)/.exec(setCookie(res, 'sab_session') as string)?.[1]);
    expect(maxAge).toBeGreaterThan(30 * 24 * 60 * 60);
  });

  test('a refresh writes at most once an hour', async () => {
    const cookie = await session();
    const put = vi.spyOn(backend.accounts, 'touchSession');

    clock = later(59 * 60 * 1000);
    await auth.authenticate(present(cookie));
    expect(put).not.toHaveBeenCalled();

    clock = later(60 * 60 * 1000);
    await auth.authenticate(present(cookie));
    await auth.authenticate(present(cookie));
    expect(put).toHaveBeenCalledTimes(1);
  });

  test('a refresh does not bring back a session ended while it ran', async () => {
    const cookie = await session();
    const hash = sessionHash(cookie);
    const getUser = backend.accounts.getUser.bind(backend.accounts);
    vi.spyOn(backend.accounts, 'getUser').mockImplementationOnce(async (id) => {
      const read = await getUser(id);
      await backend.accounts.deleteSession(hash);
      return read;
    });
    clock = later(DAY_MS);
    await auth.authenticate(present(cookie));
    expect(await backend.accounts.getSession(hash)).toBeNull();
  });

  test('sessions are stored hashed', async () => {
    const cookie = await session();
    const secret = cookie.slice('sab_session='.length);
    // An OIDC session's secret carries the mark of how it was opened; the hash covers it.
    expect(secret.startsWith('o.')).toBe(true);
    expect(Buffer.from(secret.slice(2), 'base64url')).toHaveLength(32);
    expect(await backend.accounts.getSession(secret)).toBeNull();
    expect(await backend.accounts.getSession(sessionHash(cookie))).not.toBeNull();
    const stored = await readFile(join(dir, '_accounts', 'sessions.json'), 'utf8');
    expect(stored).not.toContain(secret);
    expect(stored).toContain(sessionHash(cookie));
  });

  test('no cookie, an unknown cookie, and a disabled user all give null', async () => {
    expect(await auth.authenticate(new Request(`${PUBLIC_URL}/`))).toBeNull();
    expect(await auth.authenticate(present('sab_session=unknown'))).toBeNull();
    const cookie = await session();
    const [user] = (await users()) as [User];
    await backend.accounts.putUser({ ...user, disabled: true });
    expect(await auth.authenticate(present(cookie))).toBeNull();
  });

  test('logout deletes the session', async () => {
    const cookie = await session();
    const res = await app.request(`${PUBLIC_URL}/auth/logout`, {
      method: 'POST',
      headers: { host: HOST, origin: PUBLIC_URL, 'content-type': 'application/json', cookie },
      body: '{}',
    });
    expect(res.status).toBe(204);
    expect(setCookie(res, 'sab_session')).toMatch(/Max-Age=0/);
    expect(await backend.accounts.getSession(sessionHash(cookie))).toBeNull();
    expect(await auth.authenticate(present(cookie))).toBeNull();
  });

  test('the signed-out page needs no session, does not redirect, and links to sign-in', async () => {
    const res = await app.request(`${PUBLIC_URL}/auth/signed-out`, { headers: { host: HOST, accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('You are signed out');
    expect(html).toContain('href="/auth/login"');
  });
});

describe('guards', () => {
  test('the Origin and content-type guards cover logout', async () => {
    const cookie = await session();
    const post = (headers: Record<string, string>) =>
      app.request(`${PUBLIC_URL}/auth/logout`, { method: 'POST', headers: { host: HOST, cookie, ...headers } });
    expect((await post({ origin: 'https://evil.example', 'content-type': 'application/json' })).status).toBe(403);
    expect((await post({ origin: PUBLIC_URL, 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
    expect(await backend.accounts.getSession(sessionHash(cookie))).not.toBeNull();
  });

  test('the sign-in page offers the provider by its host', async () => {
    const res = await get(`/auth/login?returnTo=${encodeURIComponent('/boards/b1')}`);
    expect(res.status).toBe(200);
    const host = new URL(provider.oidc.issuer).host;
    expect(auth.oidcLabel).toBe(host);
    expect(await res.text()).toContain(
      `<a href="/auth/oidc?returnTo=${encodeURIComponent('/boards/b1')}">Sign in with ${host}</a>`,
    );
  });

  test('the login routes work behind the Host guard, and only there', async () => {
    expect((await get('/auth/oidc')).status).toBe(302);
    expect((await get('/auth/oidc', undefined, 'evil.example')).status).toBe(403);
    expect((await get('/auth/callback?code=x&state=y', undefined, 'evil.example')).status).toBe(403);
  });

  test('the built client never answers for an /auth path', async () => {
    const clientDir = join(dir, 'dist');
    await mkdir(clientDir);
    await writeFile(join(clientDir, 'index.html'), '<html>client</html>');
    build({}, clientDir);
    expect((await get('/auth/nothing-here')).status).toBe(404);
    expect((await get('/auth')).status).toBe(404);
    expect((await get('/boards/b1')).status).toBe(200);
  });
});

describe('the return target', () => {
  test('a same-origin path is where the callback lands', async () => {
    const target = '/boards/b1?view=mine#card-1';
    const res = await signIn(undefined, `/auth/oidc?returnTo=${encodeURIComponent(target)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(target);
  });

  test.each([
    '//evil.com',
    'https://evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    'evil.com',
    'javascript:alert(1)',
    '/auth/login',
    '/auth/oidc',
    '/auth/callback?code=x',
  ])('%j is replaced by the root', async (target) => {
    const res = await signIn(undefined, `/auth/oidc?returnTo=${encodeURIComponent(target)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
  });

  test('a path that normalises to a double slash still lands on this origin', async () => {
    const res = await signIn(undefined, `/auth/oidc?returnTo=${encodeURIComponent('/.//evil.com')}`);
    expect(new URL(res.headers.get('location') as string, PUBLIC_URL).origin).toBe(PUBLIC_URL);
  });

  test('a target tampered with in the login cookie is checked again', async () => {
    const { back, loginCookie } = await throughProvider();
    const [name, value] = loginCookie.split('=') as [string, string];
    const pending = JSON.parse(Buffer.from(value, 'base64url').toString());
    const tampered = Buffer.from(JSON.stringify({ ...pending, returnTo: '//evil.com' })).toString('base64url');
    const res = await get(`${back.pathname}${back.search}`, `${name}=${tampered}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
  });
});
