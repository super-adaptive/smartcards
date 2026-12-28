import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { parse as parseCookies } from 'hono/utils/cookie';
import * as client from 'openid-client';
import { isOrgAdmin, LOCAL_ISSUER, passwordProblem, type User } from '../../shared/accounts';
import type { Id } from '../../shared/types';
import type { ServerConfig } from '../config';
import { migrateUser, SIGN_IN_ACTOR } from '../migrateRoles';
import { quickSignIns } from '../seed/quickSignIn';
import { type AccountStorage, EmailInUseError } from '../storage/backend';
import type { BoardStore } from '../store';
import { clientAddress } from './address';
import { Connections } from './connections';
import { GateBusy } from './gate';
import { userIdFor } from './ids';
import { createSignInLimiter, hashPassword, type SignInLimiter, verifyPassword } from './passwords';
import {
  createSessions,
  mustChangeFirst,
  SESSION_COOKIE,
  SESSION_COOKIE_MAX_AGE_S,
  type SignInMethod,
  sha256,
  signInMethodOf,
} from './sessions';
import { changePasswordPage, signInPage } from './signInPage';
import { resolveToken } from './tokens';

export interface Principal {
  user: User;
  via: 'session' | 'token';
  tokenId?: Id;
  /** How a session was opened; only on `via: 'session'`. */
  signIn?: SignInMethod;
  /** The stored hash of the session; only on `via: 'session'`. */
  sessionHash?: string;
}

/** A browser session that must first set a new password (R6): a password session of a flagged account. Tokens go on. */
export const mustChangePassword = (p: Principal) =>
  p.via === 'session' && mustChangeFirst(p.user, p.signIn ?? 'password');

export interface Auth {
  /**
   * Mounted at /auth: GET /login (the sign-in page), POST /password, GET|POST /change-password, POST /logout,
   * GET /signed-out, and with OIDC on GET /oidc and GET /callback.
   */
  routes: Hono;
  /** A `Bearer` credential decides alone, whatever else the request carries; anything else goes by the session cookie. */
  authenticate(req: Request): Promise<Principal | null>;
  /** By `Authorization: Bearer` alone: agents' way in, which a browser session doesn't open. */
  authenticateToken(req: Request): Promise<Principal | null>;
  /**
   * Whether this Cookie header holds a good session. Reads only: it never extends the session, so an idle tab can't keep
   * one alive. A password session of an account that must change its password is not good.
   */
  isSessionLive(cookieHeader: string | undefined): Promise<boolean>;
  /** Ends every session of the user but the one this request came with, which goes on unchanged (R14). */
  endOtherSessions(userId: Id, req: Request): Promise<void>;
  /** Open live-update streams by owner, for whatever takes away someone's access. */
  connections: Connections;
  /** What the account routes work on. */
  accounts: AccountStorage;
  now: () => string;
  publicUrl: string;
  /** The OIDC issuer's host, for "Sign in with …"; null when OIDC is off. */
  oidcLabel: string | null;
  /** The one password-guessing limit of this process (R7), shared by every route that checks a password. */
  limiter: SignInLimiter;
  /** The client's address: the peer, or behind a trusted proxy the address it forwards (`clientAddress`). */
  clientIp(c: Context): string | undefined;
}

/** What a login has to remember until the provider sends the browser back. */
interface PendingLogin {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
}

/** Named after the login's state, so a second tab's login doesn't overwrite or clear the first's. */
const loginCookie = (state: string) => `sab_login_${state}`;
const LOGIN_COOKIE_PATH = '/auth';
const LOGIN_MAX_AGE_S = 600;
const SCOPE = 'openid profile email';

const asString = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
const trimmed = (v: unknown) => asString(typeof v === 'string' ? v.trim() : null);
/** A login without a name or an email; the subject would be a meaningless id on a board. */
const UNNAMED = 'Unnamed user';

/** Only a path on this server may follow a login. Tabs and newlines are refused because browsers strip them, turning `/\t/x` into `//x`. */
function safeReturnTo(target: string | undefined): string {
  if (!target?.startsWith('/') || target.startsWith('//')) return '/';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses
  if (/[\\\u0000-\u001f\u007f]/.test(target)) return '/';
  if (target === '/auth' || target.startsWith('/auth/') || target.startsWith('/auth?')) return '/';
  return target;
}

function readPending(raw: string | undefined): PendingLogin | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString()) as Partial<PendingLogin>;
    const { state, nonce, verifier, returnTo } = value;
    if (!asString(state) || !asString(nonce) || !asString(verifier)) return null;
    return { state, nonce, verifier, returnTo: safeReturnTo(asString(returnTo) ?? undefined) } as PendingLogin;
  } catch {
    return null;
  }
}

/** A short, loggable reason. Library messages and causes can quote responses, so only machine-readable names get through. */
function reasonFor(e: unknown): string {
  const { error, code, name } = (e ?? {}) as { error?: unknown; code?: unknown; name?: unknown };
  const found = [error, code, name].find((v) => typeof v === 'string' && /^[\w.-]{1,64}$/.test(v));
  return (found as string | undefined) ?? 'unknown';
}

/** Whether a failure means the provider can't be used right now, rather than that this sign-in is wrong. */
function isOutage(e: unknown): boolean {
  if (e instanceof client.ResponseBodyError) return e.status >= 500;
  // A failed fetch: a TypeError on Node; on Bun it reaches the library's catch-all, a ClientError without a code.
  if (!(e instanceof TypeError || e instanceof client.ClientError)) return false;
  const { code, cause } = e as { code?: unknown; cause?: unknown };
  if (code === undefined || code === 'OAUTH_TIMEOUT' || code === 'OAUTH_ABORT') return true;
  return code === 'OAUTH_RESPONSE_IS_NOT_CONFORM' && cause instanceof Response && cause.status >= 500;
}

const page = (title: string, message: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${message}</p></body></html>`;
const REFUSED = page('Sign-in did not complete', 'Please <a href="/auth/login">sign in again</a>.');
const DISABLED = page(
  'Your access is turned off',
  'Ask an administrator of this board if you think this is a mistake.',
);
const WRONG_PASSWORD = 'E-mail or password is wrong.';
const MAX_PASSWORD = 200;
/** The refusal of a limited attempt; sets `Retry-After` to the seconds it says, which the page rounds up to minutes. */
export function tooMany(c: Context, seconds: number): string {
  c.header('Retry-After', String(seconds));
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `Too many failed sign-ins. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

/**
 * When a password check was refused for want of a turn (`GateBusy`): the attempt is taken back off the limiter, since no
 * password was checked, and `Retry-After` is set. Anything else is thrown on.
 */
export function busyRefusal(
  c: Context,
  e: unknown,
  limiter: SignInLimiter,
  key: string,
  ip: string | undefined,
): string {
  if (!(e instanceof GateBusy)) throw e;
  limiter.refund(key, ip);
  c.header('Retry-After', String(e.retryAfterS));
  return 'The server is busy checking other passwords. Try again in a few seconds.';
}

/** The form fields of a sign-in page post, or the same names in a JSON body; anything not a string reads as ''. */
async function readFields<K extends string>(c: Context, names: readonly K[]): Promise<Record<K, string>> {
  const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  let raw: Record<string, unknown> = {};
  try {
    raw =
      type === 'application/x-www-form-urlencoded'
        ? Object.fromEntries(new URLSearchParams(await c.req.text()))
        : ((await c.req.json()) as Record<string, unknown>);
  } catch {
    // An unreadable body is a sign-in with empty fields: it fails like any other.
  }
  const fields = {} as Record<K, string>;
  for (const name of names) {
    const v = raw && typeof raw === 'object' ? raw[name] : undefined;
    fields[name] = typeof v === 'string' ? v : '';
  }
  return fields;
}

/**
 * The client's address: the peer from Bun's server (the app's env), or, when the peer is a trusted proxy, the address
 * it forwards. Unknown under `app.request`, where only the e-mail counts.
 */
export function clientIp(c: Context, trusted: ServerConfig['trustedProxies'] = []): string | undefined {
  const server = c.env as { requestIP?: (req: Request) => { address: string } | null } | undefined;
  return clientAddress(server?.requestIP?.(c.req.raw)?.address, c.req.header('x-forwarded-for'), trusted);
}

const SIGNED_OUT = page('You are signed out', '<a href="/auth/login">Sign in</a> again when you need to.');
const UNAVAILABLE = page(
  'Sign-in is not available right now',
  'The sign-in service cannot be reached. Please <a href="/auth/login">try again</a> in a moment.',
);

/** OIDC login and browser sessions. The ID token's validated claims are the only source of who someone is. */
export function createAuth(opts: { config: ServerConfig; store: BoardStore; now?: () => string }): Auth {
  const { config, store } = opts;
  const { accounts } = store;
  const { oidc, publicUrl, admin } = config;
  const now = opts.now ?? (() => new Date().toISOString());
  const sessions = createSessions(accounts, now);
  const limiter = createSignInLimiter(() => Date.parse(now()));
  const ipOf = (c: Context) => clientIp(c, config.trustedProxies);
  const connections = new Connections();
  const oidcLabel = oidc ? new URL(oidc.issuer).host : null;
  const quick = config.devQuickSignIn ? quickSignIns() : undefined;
  /** The quick sign-ins whose account exists, so a store not seeded with Meridian Freight shows none. */
  const presentQuickSignIns = async () => {
    if (!quick) return undefined;
    const found = await Promise.all(quick.map((q) => accounts.findUserByEmail(q.email)));
    return quick.filter((_, i) => found[i]);
  };
  const redirectUri = `${publicUrl}/auth/callback`;
  const secure = publicUrl.startsWith('https:');

  let discovered: Promise<client.Configuration> | null = null;
  /** Looked up on first use and kept; a failure is not kept, so the server recovers once the provider is back. */
  const discover = (): Promise<client.Configuration> => {
    if (!oidc) throw new Error('OIDC is off');
    discovered ??= client
      .discovery(
        new URL(oidc.issuer),
        oidc.clientId,
        oidc.clientSecret,
        undefined,
        // Config only lets a loopback issuer use http.
        oidc.issuer.startsWith('http:') ? { execute: [client.allowInsecureRequests] } : undefined,
      )
      .then((found) => {
        // Without this the library takes the ID token's signature on trust, since it came straight from the token endpoint.
        client.enableNonRepudiationChecks(found);
        return found;
      })
      .catch((e) => {
        discovered = null;
        throw e;
      });
    return discovered;
  };

  const isAdminSetting = (claims: client.IDToken) => {
    if (!admin) return false;
    const wanted = admin.toLowerCase();
    const email = claims.email_verified === true ? asString(claims.email) : null;
    return [email, asString(claims.preferred_username)].some((v) => v?.toLowerCase() === wanted);
  };

  /**
   * Creates or updates the user; null when they are disabled. A role only ever comes from storage, the role migration
   * (a new user, or one still without the flag, gets VIEWER of the default canvas) or the bootstrap below.
   */
  async function signIn(claims: client.IDToken): Promise<User | null> {
    const at = now();
    // Only an address the provider vouches for is stored or matched: an unverified one could claim someone's account.
    const email = claims.email_verified === true ? trimmed(claims.email) : null;
    // An unverified address is not shown as the name either: it could be anyone's.
    const name = trimmed(claims.name) ?? trimmed(claims.preferred_username) ?? email ?? UNNAMED;
    const bySubject = await accounts.findUserBySubject(claims.iss, claims.sub);
    // A verified e-mail links only onto a local account: another subject's OIDC account is never taken over by it, and
    // neither is an organisation admin (a provider account with that address must not gain the admin's rights). Either
    // way the sign-in makes a new member, stored without the address (R4).
    const byEmail = bySubject || email === null ? null : await accounts.findUserByEmail(email);
    const linkable = byEmail?.issuer === LOCAL_ISSUER && !isOrgAdmin(byEmail) ? byEmail : null;
    const existing = bySubject ?? linkable;
    /** An address another account holds is stored as null (R4) rather than refusing the sign-in. */
    const orNoEmail = async <T>(write: (email: string | null) => Promise<T>): Promise<T> => {
      try {
        return await write(email);
      } catch (e) {
        if (!(e instanceof EmailInUseError)) throw e;
        return write(null);
      }
    };
    let user: User | null;
    if (bySubject) {
      // An unverified sign-in neither sets nor erases an address: the stored one stays as it is.
      user =
        email === null
          ? await accounts.recordLogin(bySubject.id, { email: bySubject.email, name, lastLoginAt: at })
          : await orNoEmail((email) => accounts.recordLogin(bySubject.id, { email, name, lastLoginAt: at }));
      if (!user) return null;
    } else if (existing) {
      // Matched by its verified e-mail: the account keeps its own issuer, address and name; only the sign-in is noted.
      user = await accounts.recordLogin(existing.id, { email: existing.email, name: existing.name, lastLoginAt: at });
      if (!user) return null;
    } else {
      const fresh: User = {
        id: userIdFor(claims.iss, claims.sub),
        issuer: claims.iss,
        subject: claims.sub,
        email,
        name,
        role: 'viewer',
        disabled: false,
        createdAt: at,
        lastLoginAt: at,
        kind: 'member',
      };
      user = await orNoEmail(async (email) => {
        const stored = { ...fresh, email };
        await accounts.putUser(stored);
        return stored;
      });
    }
    user = await migrateUser(store, user, SIGN_IN_ACTOR);
    if (isOrgAdmin(user) || !isAdminSetting(claims)) return user;
    const promoted = await accounts.promoteFirstAdmin(user.id, [
      {
        at,
        actor: { kind: 'person', personId: user.id },
        event: { type: 'account.change', userId: user.id, change: 'orgAdmin off -> on (SMARTCARDS_ADMIN)' },
      },
    ]);
    if (!promoted) return user;
    console.warn(`First admin set from the admin setting: user ${user.id}`);
    return promoted;
  }

  const routes = new Hono();

  routes.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    // The sign-in and password pages are never shown inside another site's frame (no clickjacking of a password form).
    c.header('Content-Security-Policy', "frame-ancestors 'none'");
    c.header('X-Frame-Options', 'DENY');
  });

  /** Ends the browser's previous session, if any, and starts one for the user in its place. */
  async function startSession(c: Context, userId: string, method: SignInMethod): Promise<void> {
    const previous = getCookie(c, SESSION_COOKIE);
    if (previous) await sessions.end(previous);
    setCookie(c, SESSION_COOKIE, await sessions.start(userId, method), {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure,
      maxAge: SESSION_COOKIE_MAX_AGE_S,
    });
  }

  /**
   * Where a sign-in goes: the target, or first the password change when the account must make one (R6). Only a password
   * sign-in is held up: the flag is about a password someone else chose, which an OIDC sign-in didn't use.
   */
  const afterSignIn = (user: User, method: SignInMethod, returnTo: string) =>
    mustChangeFirst(user, method) ? `/auth/change-password?returnTo=${encodeURIComponent(returnTo)}` : returnTo;

  /** The session's user, read the same way `/api` does. */
  const sessionUser = (c: Context) => {
    const secret = getCookie(c, SESSION_COOKIE);
    return secret ? sessions.resolve(secret) : Promise.resolve(null);
  };

  const signInAgain = (returnTo: string) =>
    returnTo === '/' ? '/auth/login' : `/auth/login?returnTo=${encodeURIComponent(returnTo)}`;

  routes.get('/login', async (c) =>
    c.html(
      signInPage({
        returnTo: safeReturnTo(c.req.query('returnTo')),
        oidcLabel,
        quickSignIns: await presentQuickSignIns(),
      }),
    ),
  );

  routes.post('/password', async (c) => {
    const { email, password, returnTo: rawReturnTo } = await readFields(c, ['email', 'password', 'returnTo']);
    const returnTo = safeReturnTo(rawReturnTo);
    const again = async (status: 401 | 429 | 503, alert: string) =>
      c.html(signInPage({ returnTo, email, alert, oidcLabel, quickSignIns: await presentQuickSignIns() }), status);
    const ip = ipOf(c);
    // Counted before anything is awaited, so concurrent guesses can't all slip in under the limit.
    const allowed = limiter.attempt(email, ip);
    if (!allowed.ok) return again(429, tooMany(c, allowed.retryAfterS));
    // An over-long password is wrong without hashing it, and so is an account found by an empty e-mail (none is).
    const user = email.trim() === '' ? null : await accounts.findUserByEmail(email);
    const tooLong = password.length > MAX_PASSWORD;
    let right: boolean;
    try {
      right = await verifyPassword(tooLong ? '' : password, tooLong ? undefined : user?.passwordHash);
    } catch (e) {
      return again(503, busyRefusal(c, e, limiter, email, ip));
    }
    if (!right || !user) return again(401, WRONG_PASSWORD);
    // Only now, after the right password, may the answer say anything about the account (R8).
    const signedIn = await accounts.recordLogin(user.id, {
      email: user.email,
      name: user.name,
      lastLoginAt: now(),
    });
    if (!signedIn) return c.html(DISABLED, 403);
    limiter.succeed(email, ip);
    const migrated = await migrateUser(store, signedIn, SIGN_IN_ACTOR);
    await startSession(c, migrated.id, 'password');
    return c.redirect(afterSignIn(migrated, 'password', returnTo), 303);
  });

  routes.get('/change-password', async (c) => {
    const returnTo = safeReturnTo(c.req.query('returnTo'));
    if (!(await sessionUser(c))) return c.redirect(signInAgain(returnTo), 303);
    return c.html(changePasswordPage({ returnTo }));
  });

  routes.post('/change-password', async (c) => {
    const fields = await readFields(c, ['current', 'next', 'confirm', 'returnTo']);
    const returnTo = safeReturnTo(fields.returnTo);
    const user = await sessionUser(c);
    if (!user) return c.redirect(signInAgain(returnTo), 303);
    const again = (status: 400 | 403 | 429 | 503, alert: string) =>
      c.html(changePasswordPage({ returnTo, alert }), status);
    // Counted like a sign-in, so a session left open can't be used to guess the password.
    const key = user.email ?? user.id;
    const ip = ipOf(c);
    const allowed = limiter.attempt(key, ip);
    if (!allowed.ok) return again(429, tooMany(c, allowed.retryAfterS));
    const { current, next, confirm } = fields;
    const tooLong = current.length > MAX_PASSWORD;
    let right: boolean;
    try {
      right = await verifyPassword(tooLong ? '' : current, tooLong ? undefined : user.passwordHash);
    } catch (e) {
      return again(503, busyRefusal(c, e, limiter, key, ip));
    }
    if (!right) return again(403, 'The current password is wrong.');
    limiter.succeed(key, ip);
    if (next !== confirm) return again(400, 'The new passwords do not match.');
    const problem = passwordProblem(next);
    if (problem) return again(400, problem);
    // A password someone else chose stays usable only once (R6).
    if (next === current) return again(400, 'Choose a password other than the current one.');
    let hash: string;
    try {
      hash = await hashPassword(next);
    } catch (e) {
      if (!(e instanceof GateBusy)) throw e;
      c.header('Retry-After', String(e.retryAfterS));
      return again(503, 'The server is busy checking other passwords. Try again in a few seconds.');
    }
    const changed = await accounts.setPassword(user.id, hash, false, {
      at: now(),
      actor: { kind: 'person', personId: user.id },
      event: { type: 'account.password', userId: user.id, by: 'self' },
    });
    if (!changed) return c.redirect(signInAgain(returnTo), 303);
    // As any change of one's own password (R14): every other session ends, with its streams and sockets; this browser
    // goes on in a new one.
    await accounts.deleteSessionsFor(user.id);
    connections.closeUser(user.id, { except: '' });
    await startSession(c, user.id, signInMethodOf(getCookie(c, SESSION_COOKIE) ?? ''));
    return c.redirect(returnTo, 303);
  });

  routes.get('/oidc', async (c) => {
    if (!oidc) return c.notFound();
    let found: client.Configuration;
    try {
      found = await discover();
    } catch (e) {
      console.warn(`Sign-in service unreachable: ${reasonFor(e)}`);
      return c.html(UNAVAILABLE, 503);
    }
    const pending: PendingLogin = {
      state: client.randomState(),
      nonce: client.randomNonce(),
      verifier: client.randomPKCECodeVerifier(),
      returnTo: safeReturnTo(c.req.query('returnTo')),
    };
    const url = client.buildAuthorizationUrl(found, {
      redirect_uri: redirectUri,
      scope: SCOPE,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(pending.verifier),
      code_challenge_method: 'S256',
    });
    setCookie(c, loginCookie(pending.state), Buffer.from(JSON.stringify(pending)).toString('base64url'), {
      path: LOGIN_COOKIE_PATH,
      httpOnly: true,
      sameSite: 'Lax',
      secure,
      maxAge: LOGIN_MAX_AGE_S,
    });
    return c.redirect(url.href);
  });

  routes.get('/callback', async (c) => {
    if (!oidc) return c.notFound();
    const name = loginCookie(c.req.query('state') ?? '');
    const raw = getCookie(c, name);
    // No cookie for this state: a stale or forged callback, which must not disturb a login in progress.
    if (raw === undefined) return c.html(REFUSED, 400);
    deleteCookie(c, name, { path: LOGIN_COOKIE_PATH, httpOnly: true, sameSite: 'Lax', secure });
    const pending = readPending(raw);
    if (!pending) return c.html(REFUSED, 400);
    let found: client.Configuration;
    try {
      found = await discover();
    } catch (e) {
      console.warn(`Sign-in service unreachable: ${reasonFor(e)}`);
      return c.html(UNAVAILABLE, 503);
    }
    let claims: client.IDToken | undefined;
    try {
      // Built from the public URL, since the request's own may be a proxy's view of it; this is also the redirect_uri sent.
      const current = new URL(`${redirectUri}${new URL(c.req.url).search}`);
      const tokens = await client.authorizationCodeGrant(found, current, {
        pkceCodeVerifier: pending.verifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
      claims = tokens.claims();
    } catch (e) {
      if (isOutage(e)) {
        console.warn(`Sign-in service unreachable: ${reasonFor(e)}`);
        return c.html(UNAVAILABLE, 503);
      }
      console.warn(`Sign-in refused: ${reasonFor(e)}`);
      return c.html(REFUSED, 400);
    }
    if (!claims) return c.html(REFUSED, 400);
    const user = await signIn(claims);
    if (!user) return c.html(DISABLED, 403);
    await startSession(c, user.id, 'oidc');
    return c.redirect(afterSignIn(user, 'oidc', pending.returnTo));
  });

  routes.post('/logout', async (c) => {
    const secret = getCookie(c, SESSION_COOKIE);
    if (secret) await sessions.end(secret);
    deleteCookie(c, SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'Lax', secure });
    return c.body(null, 204);
  });

  // Where signing out ends, and never a redirect: with a provider that remembers the browser, going to the login from
  // here would sign straight back in, and on a shared laptop that looks signed out when it isn't.
  routes.get('/signed-out', (c) => c.html(SIGNED_OUT));

  async function authenticateToken(req: Request): Promise<Principal | null> {
    const secret = /^Bearer +(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!secret) return null;
    const found = await resolveToken(accounts, secret, now);
    return found && { user: found.user, via: 'token', tokenId: found.token.id };
  }

  return {
    routes,
    connections,
    accounts,
    now,
    publicUrl,
    oidcLabel,
    limiter,
    clientIp: ipOf,
    authenticateToken,
    async isSessionLive(cookieHeader) {
      const secret = parseCookies(cookieHeader ?? '', SESSION_COOKIE)[SESSION_COOKIE];
      return !!secret && (await sessions.isLive(secret));
    },
    async endOtherSessions(userId, req) {
      const secret = parseCookies(req.headers.get('cookie') ?? '', SESSION_COOKIE)[SESSION_COOKIE];
      await sessions.endOthers(userId, secret);
      // Their open streams and sockets too, at once: a leaked session must stop working, not only its record (R14).
      connections.closeUser(userId, { except: secret === undefined ? '' : sha256(secret) });
    },
    async authenticate(req) {
      if (/^bearer(\s|$)/i.test(req.headers.get('authorization') ?? '')) return authenticateToken(req);
      const secret = parseCookies(req.headers.get('cookie') ?? '', SESSION_COOKIE)[SESSION_COOKIE];
      if (!secret) return null;
      const user = await sessions.resolve(secret);
      return user ? { user, via: 'session', signIn: signInMethodOf(secret), sessionHash: sha256(secret) } : null;
    },
  };
}
