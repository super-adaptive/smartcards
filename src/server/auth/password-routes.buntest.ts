import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { LOCAL_ISSUER, type User } from '../../shared/accounts';
import { createApp } from '../app';
import { SEED_PASSWORD } from '../seed/meridian';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { parseRanges } from './address';
import { userIdFor } from './ids';
import { type Auth, createAuth } from './oidc';
import {
  defaultPasswordConcurrency,
  hashPassword,
  passwordGate,
  setPasswordConcurrency,
  verifyPassword,
} from './passwords';
import { createToken } from './tokens';

const NOW = '2026-11-10T08:00:00.000Z';
const PASSWORD = 'correct horse battery';
const WRONG = 'E-mail or password is wrong.';

let dir: string;
let store: BoardStore;
let auth: Auth;
let app: Hono;
let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-password-'));
  store = await BoardStore.open(new FileBackend(dir));
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => app.fetch(req, srv) });
  base = `http://127.0.0.1:${server.port}`;
  // No OIDC settings: password sign-in stands alone.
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

async function localUser(email: string, over: Partial<User> = {}, password: string | null = PASSWORD): Promise<User> {
  const subject = email.toLowerCase();
  const user: User = {
    id: userIdFor(LOCAL_ISSUER, subject),
    issuer: LOCAL_ISSUER,
    subject,
    email,
    name: email.split('@')[0] as string,
    role: 'viewer',
    disabled: false,
    createdAt: NOW,
    lastLoginAt: NOW,
    kind: 'member',
    ...(password === null ? {} : { passwordHash: await hashPassword(password) }),
    ...over,
  };
  await store.accounts.putUser(user);
  return user;
}

const signIn = (fields: Record<string, string>) =>
  fetch(`${base}/auth/password`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(fields),
  });

const sessionCookie = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((l) => l.startsWith('sab_session=') && !/Max-Age=0/.test(l))
    ?.split(';')[0];

const me = (cookie: string) => fetch(`${base}/api/me`, { headers: { cookie } });

/** The error line of a re-rendered page. */
const alertOf = (html: string) => /<p role="alert">([^<]*)<\/p>/.exec(html)?.[1];

describe('the sign-in page', () => {
  test('shows e-mail, password and Sign in, and no provider link without OIDC', async () => {
    const res = await fetch(`${base}/auth/login?returnTo=${encodeURIComponent('/boards/b1')}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
    expect(html).toContain('>Sign in</button>');
    expect(html).toContain('value="/boards/b1"');
    expect(html).not.toContain('Sign in with');
    expect(auth.oidcLabel).toBeNull();
    expect((await fetch(`${base}/auth/oidc`, { redirect: 'manual' })).status).toBe(404);
  });

  test('the sign-in and change-password pages refuse to be framed', async () => {
    const ada = await localUser('ada@example.test', { mustChangePassword: true });
    const cookie = sessionCookie(await signIn({ email: ada.email as string, password: PASSWORD })) as string;
    const pages = [
      await fetch(`${base}/auth/login`),
      await fetch(`${base}/auth/change-password`, { headers: { cookie } }),
      await fetch(`${base}/auth/change-password`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ current: 'wrong', next: 'x', confirm: 'y' }),
      }),
    ];
    for (const res of pages) {
      expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    }
    expect(pages[1]?.status).toBe(200);
  });

  test('a returnTo that is not a path here is not echoed into the page', async () => {
    const html = await (
      await fetch(`${base}/auth/login?returnTo=${encodeURIComponent('"><script>x</script>')}`)
    ).text();
    expect(html).not.toContain('<script>');
    expect(html).toContain('name="returnTo" value="/"');
  });
});

describe('password sign-in', () => {
  test('the right password starts a session that /api/me accepts', async () => {
    const ada = await localUser('ada@example.test');
    const res = await signIn({ email: 'ADA@example.test', password: PASSWORD, returnTo: '/boards/b1?view=x' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/boards/b1?view=x');
    const line = res.headers.getSetCookie().find((l) => l.startsWith('sab_session=')) as string;
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/SameSite=Lax/);
    const cookie = sessionCookie(res) as string;
    const answer = await me(cookie);
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { user: { id: string } }).user.id).toBe(ada.id);
  });

  test('a plain HTML form post works from this origin, and is refused without an Origin', async () => {
    await localUser('ada@example.test');
    const form = new URLSearchParams({ email: 'ada@example.test', password: PASSWORD, returnTo: '/' });
    const post = (headers: Record<string, string>) =>
      fetch(`${base}/auth/password`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: form.toString(),
      });
    const ok = await post({ origin: base });
    expect(ok.status).toBe(303);
    expect(sessionCookie(ok)).toBeDefined();
    expect((await post({})).status).toBe(403);
    expect((await post({ origin: 'https://evil.test' })).status).toBe(403);
  });

  test('a wrong password, an unknown e-mail and an account without a password all read the same', async () => {
    await localUser('ada@example.test');
    await localUser('oidc@example.test', { issuer: 'https://login.example.test', subject: 'sub-1' }, null);
    for (const fields of [
      { email: 'ada@example.test', password: 'not the password' },
      { email: 'nobody@example.test', password: PASSWORD },
      { email: 'oidc@example.test', password: PASSWORD },
    ]) {
      const res = await signIn(fields);
      expect(res.status).toBe(401);
      expect(sessionCookie(res)).toBeUndefined();
      expect(alertOf(await res.text())).toBe(WRONG);
    }
  });

  test('a disabled account sees the disabled page, but only after the right password', async () => {
    await localUser('ada@example.test', { disabled: true });
    const wrong = await signIn({ email: 'ada@example.test', password: 'not the password' });
    expect(wrong.status).toBe(401);
    expect(alertOf(await wrong.text())).toBe(WRONG);
    const right = await signIn({ email: 'ada@example.test', password: PASSWORD });
    expect(right.status).toBe(403);
    expect(sessionCookie(right)).toBeUndefined();
    expect(await right.text()).toContain('Your access is turned off');
  });

  test.each(['//evil.test', 'https://evil.test', '/\\evil.test', '/auth/login'])(
    'returnTo %j lands on the root',
    async (returnTo) => {
      await localUser('ada@example.test');
      const res = await signIn({ email: 'ada@example.test', password: PASSWORD, returnTo });
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/');
    },
  );

  test('after ten failures the eleventh attempt is refused, even with the right password', async () => {
    await localUser('ada@example.test');
    for (let i = 0; i < 10; i++) {
      expect((await signIn({ email: 'ada@example.test', password: `wrong password ${i}` })).status).toBe(401);
    }
    const res = await signIn({ email: 'ada@example.test', password: PASSWORD });
    expect(res.status).toBe(429);
    expect(sessionCookie(res)).toBeUndefined();
    expect(alertOf(await res.text())).toBe('Too many failed sign-ins. Try again in 15 minutes.');
    // The oldest of the ten failures leaves the 15-minute window in 15 minutes (the clock stands still here).
    expect(res.headers.get('retry-after')).toBe(String(15 * 60));
  });

  test('twenty concurrent wrong attempts: ten are verified, the rest refused', async () => {
    await localUser('ada@example.test');
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => signIn({ email: 'ada@example.test', password: `wrong password ${i}` })),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
  });

  test('a right password clears the count for the e-mail', async () => {
    await localUser('ada@example.test');
    for (let i = 0; i < 9; i++) await signIn({ email: 'ada@example.test', password: `wrong password ${i}` });
    expect((await signIn({ email: 'ada@example.test', password: PASSWORD })).status).toBe(303);
    for (let i = 0; i < 9; i++) {
      expect((await signIn({ email: 'ada@example.test', password: `wrong again ${i}` })).status).toBe(401);
    }
  });

  test('a password over 200 characters is wrong without being hashed', async () => {
    await localUser('ada@example.test');
    const res = await signIn({ email: 'ada@example.test', password: 'x'.repeat(201) });
    expect(res.status).toBe(401);
  });

  test('signing in again replaces the previous session', async () => {
    await localUser('ada@example.test');
    const first = sessionCookie(await signIn({ email: 'ada@example.test', password: PASSWORD })) as string;
    const second = await fetch(`${base}/auth/password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie: first },
      body: JSON.stringify({ email: 'ada@example.test', password: PASSWORD }),
    });
    expect(second.status).toBe(303);
    expect((await me(first)).status).toBe(401);
    expect((await me(sessionCookie(second) as string)).status).toBe(200);
  });
});

describe('behind a proxy', () => {
  /** Rebuilds the app with these trusted proxies; the test server's peer is always 127.0.0.1. */
  const trusting = (list: string) => {
    auth = createAuth({
      config: {
        host: '127.0.0.1',
        port: server.port as number,
        publicUrl: base,
        storage: `file:${dir}`,
        trustedProxies: parseRanges(list),
      },
      store,
      now: () => NOW,
    });
    app = createApp(store, { port: server.port as number, auth });
  };
  const from = (forwarded: string, email: string) =>
    fetch(`${base}/auth/password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': forwarded },
      body: JSON.stringify({ email, password: 'wrong password!' }),
    });

  test('from a trusted proxy, failures count per forwarded address', async () => {
    trusting('127.0.0.1');
    for (let i = 0; i < 10; i++) expect((await from('198.51.100.1', `user${i}@example.test`)).status).toBe(401);
    const refused = await from('198.51.100.1', 'someone@example.test');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(15 * 60));
    expect((await from('198.51.100.2', 'someone@example.test')).status).toBe(401);
  });

  test('a client cannot pick its address by writing the header itself', async () => {
    trusting('127.0.0.1');
    // The proxy appends the peer it saw; whatever the client wrote stays to its left.
    for (let i = 0; i < 10; i++) await from(`10.9.9.${i}, 198.51.100.1`, `user${i}@example.test`);
    expect((await from('10.9.9.99, 198.51.100.1', 'someone@example.test')).status).toBe(429);
  });

  test('IPv6 clients count per /64', async () => {
    trusting('127.0.0.1');
    for (let i = 0; i < 10; i++) await from(`2001:db8:5:6::${i + 1}`, `user${i}@example.test`);
    expect((await from('2001:db8:5:6:ffff::1', 'someone@example.test')).status).toBe(429);
    expect((await from('2001:db8:5:7::1', 'someone@example.test')).status).toBe(401);
  });

  test('from a peer that is not trusted, the header is ignored', async () => {
    trusting('10.0.0.0/8');
    // The peer (loopback) is the client, and a loopback client counts by e-mail only.
    for (let i = 0; i < 10; i++) await from('198.51.100.1', `user${i}@example.test`);
    expect((await from('198.51.100.1', 'someone@example.test')).status).toBe(401);
  });

  test('without the setting, a loopback peer still counts by e-mail only', async () => {
    for (let i = 0; i < 10; i++) await from('198.51.100.1', `user${i}@example.test`);
    expect((await from('198.51.100.1', 'someone@example.test')).status).toBe(401);
  });
});

describe('dev quick sign-in', () => {
  const quickOn = () => {
    auth = createAuth({
      config: {
        host: '127.0.0.1',
        port: server.port as number,
        publicUrl: base,
        storage: `file:${dir}`,
        devQuickSignIn: true,
      },
      store,
      now: () => NOW,
    });
    app = createApp(store, { port: server.port as number, auth });
  };
  /** The hidden fields of each quick sign-in form, in page order. */
  const quickForms = (html: string) =>
    [...(html.split('class="quick"')[1] ?? '').matchAll(/<form[^>]*>(.*?)<\/form>/g)].map((m) =>
      Object.fromEntries([...(m[1] as string).matchAll(/name="(\w+)" value="([^"]*)"/g)].map((f) => [f[1], f[2]])),
    );

  test('is off unless the server was started for it', async () => {
    await localUser('ann@example.test', {}, SEED_PASSWORD);
    expect(await (await fetch(`${base}/auth/login`)).text()).not.toContain('Quick sign-in');
  });

  test('offers the seeded accounts that exist, and one click signs in through the password route', async () => {
    const ann = await localUser('ann@example.test', {}, SEED_PASSWORD);
    quickOn();
    const html = await (await fetch(`${base}/auth/login?returnTo=${encodeURIComponent('/boards/b1')}`)).text();
    expect(html).toContain('Quick sign-in (development)');
    const forms = quickForms(html);
    expect(forms).toEqual([{ returnTo: '/boards/b1', email: 'ann@example.test', password: SEED_PASSWORD }]);
    const res = await fetch(`${base}/auth/password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
      body: new URLSearchParams(forms[0]).toString(),
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/boards/b1');
    const answer = await me(sessionCookie(res) as string);
    expect(((await answer.json()) as { user: { id: string } }).user.id).toBe(ann.id);
  });

  test('is still offered after a failed sign-in', async () => {
    await localUser('ann@example.test', {}, SEED_PASSWORD);
    quickOn();
    const res = await signIn({ email: 'ann@example.test', password: 'not the password' });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('Quick sign-in (development)');
  });
});

describe('too many password checks at once', () => {
  afterEach(() => setPasswordConcurrency(defaultPasswordConcurrency()));

  test('a sign-in past the queue answers 503 with Retry-After, and is not counted', async () => {
    await localUser('ada@example.test');
    setPasswordConcurrency(1);
    const gate = passwordGate();
    let release = () => {};
    const hold = new Promise<void>((r) => (release = r));
    // One check running and the queue (sixteen per slot) full.
    const held = Array.from({ length: 17 }, () => gate.run(() => hold));
    expect(gate.waiting).toBe(16);
    for (let i = 0; i < 10; i++) {
      const res = await signIn({ email: 'ada@example.test', password: PASSWORD });
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('5');
      expect(sessionCookie(res)).toBeUndefined();
    }
    release();
    await Promise.all(held);
    // The ten refused attempts were taken back, so the right password still signs in.
    expect((await signIn({ email: 'ada@example.test', password: PASSWORD })).status).toBe(303);
  });
});

describe('the forced password change', () => {
  const change = (cookie: string, fields: Record<string, string>) =>
    fetch(`${base}/auth/change-password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(fields),
    });

  test('a flagged account lands on the change page, and /api waits for the new password', async () => {
    const ada = await localUser('ada@example.test', { mustChangePassword: true });
    const res = await signIn({ email: 'ada@example.test', password: PASSWORD, returnTo: '/boards/b1' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/auth/change-password?returnTo=${encodeURIComponent('/boards/b1')}`);
    const cookie = sessionCookie(res) as string;

    const blocked = await me(cookie);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ ok: false, error: 'password change required' });
    expect((await fetch(`${base}/api/canvases`, { headers: { cookie } })).status).toBe(403);

    const page = await fetch(`${base}/auth/change-password?returnTo=${encodeURIComponent('/boards/b1')}`, {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    for (const field of ['current', 'next', 'confirm']) expect(html).toContain(`name="${field}"`);
    expect(html).toContain('value="/boards/b1"');

    const next = 'a brand new password';
    const wrongCurrent = await change(cookie, { current: 'not it at all', next, confirm: next });
    expect(wrongCurrent.status).toBe(403);
    expect(alertOf(await wrongCurrent.text())).toBe('The current password is wrong.');
    const mismatch = await change(cookie, { current: PASSWORD, next, confirm: `${next}!` });
    expect(mismatch.status).toBe(400);
    expect(alertOf(await mismatch.text())).toBe('The new passwords do not match.');
    const short = await change(cookie, { current: PASSWORD, next: 'short', confirm: 'short' });
    expect(short.status).toBe(400);
    expect(alertOf(await short.text())).toBe('Use at least 10 characters.');
    const same = await change(cookie, { current: PASSWORD, next: PASSWORD, confirm: PASSWORD });
    expect(same.status).toBe(400);
    expect(alertOf(await same.text())).toBe('Choose a password other than the current one.');
    expect((await me(cookie)).status).toBe(403);

    const done = await change(cookie, { current: PASSWORD, next, confirm: next, returnTo: '/boards/b1' });
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('/boards/b1');
    // Every session of the account ends with the change (R14); this browser goes on in a new one.
    expect((await me(cookie)).status).toBe(401);
    expect((await me(sessionCookie(done) as string)).status).toBe(200);
    const stored = (await store.accounts.getUser(ada.id)) as User;
    expect(stored.mustChangePassword).toBe(false);
    expect(await verifyPassword(next, stored.passwordHash)).toBe(true);
    expect((await signIn({ email: 'ada@example.test', password: PASSWORD })).status).toBe(401);
    expect((await signIn({ email: 'ada@example.test', password: next })).status).toBe(303);
  });

  test('a page of the client under a flagged session goes to the change page', async () => {
    const clientDir = join(dir, 'dist');
    await mkdir(clientDir);
    await writeFile(join(clientDir, 'index.html'), '<html>client</html>');
    app = createApp(store, { port: server.port as number, auth, clientDir });
    await localUser('ada@example.test', { mustChangePassword: true });
    const cookie = sessionCookie(await signIn({ email: 'ada@example.test', password: PASSWORD })) as string;
    const page = await fetch(`${base}/boards/b1?x=1`, { redirect: 'manual', headers: { cookie, accept: 'text/html' } });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe(`/auth/change-password?returnTo=${encodeURIComponent('/boards/b1?x=1')}`);
  });

  test('the change page needs a session', async () => {
    const page = await fetch(`${base}/auth/change-password`, { redirect: 'manual' });
    expect(page.status).toBe(303);
    expect(page.headers.get('location')).toBe('/auth/login');
    const post = await fetch(`${base}/auth/change-password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ current: PASSWORD, next: 'whatever it is', confirm: 'whatever it is' }),
    });
    expect(post.status).toBe(303);
    expect(post.headers.get('location')).toBe('/auth/login');
  });

  test('wrong current passwords count against the limiter', async () => {
    await localUser('ada@example.test', { mustChangePassword: true });
    const cookie = sessionCookie(await signIn({ email: 'ada@example.test', password: PASSWORD })) as string;
    const next = 'a brand new password';
    for (let i = 0; i < 10; i++) {
      expect((await change(cookie, { current: `wrong ${i} password`, next, confirm: next })).status).toBe(403);
    }
    const res = await change(cookie, { current: PASSWORD, next, confirm: next });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  test('a token of a flagged account still works: agents are not held up', async () => {
    const ada = await localUser('ada@example.test', { mustChangePassword: true });
    const { secret } = await createToken(store.accounts, ada.id, 'agent', () => NOW);
    expect((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(200);
  });
});
