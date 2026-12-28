import { type Context, Hono, type MiddlewareHandler } from 'hono';
import {
  ACCOUNT_KINDS,
  type AccessPatch,
  type AccountKind,
  accountKindOf,
  isOrgAdmin,
  LOCAL_ISSUER,
  normalEmail,
  passwordProblem,
  publicUser,
  type TokenRecord,
  type User,
} from '../../shared/accounts';
import { CommandError } from '../../shared/commands';
import type { OrgLogDraft } from '../../shared/org';
import { ROLE_DENIED } from '../../shared/permissions';
import type { Actor, Id } from '../../shared/types';
import { body } from '../body';
import { EmailInUseError } from '../storage/backend';
import { userIdFor } from './ids';
import { type Auth, busyRefusal, type Principal, tooMany } from './oidc';
import { hashPassword, verifyPassword } from './passwords';
import { createToken, revokeToken } from './tokens';

/** Never the hash. */
const tokenView = ({ id, name, createdAt, lastUsedAt, revokedAt }: TokenRecord) => ({
  id,
  name,
  createdAt,
  lastUsedAt,
  revokedAt,
});

/**
 * Takes only what `publicUser` lets through (R10), and of that only what the screen needs. The stored stage-2 `role`
 * is left out: nothing reads it any more (design call 12).
 */
const userView = (user: ReturnType<typeof publicUser>) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  orgAdmin: isOrgAdmin(user),
  kind: accountKindOf(user),
  disabled: user.disabled,
  mustChangePassword: user.mustChangePassword === true,
  /** Signs in with a password held here, so an admin may reset it. */
  local: user.issuer === LOCAL_ISSUER,
  lastLoginAt: user.lastLoginAt,
});
const show = (user: User) => userView(publicUser(user));

const personActor = (personId: Id): Actor => ({ kind: 'person', personId });
/** The organisation log line for a password set by `by` (a person) on `userId`. */
const passwordLine = (at: string, by: Id, userId: Id, how: 'self' | 'admin'): OrgLogDraft => ({
  at,
  actor: personActor(by),
  event: { type: 'account.password', userId, by: how },
});

const ORG_ADMIN_VIEWER = "an organisation admin can't be a viewer";
const EMAIL_IN_USE = 'e-mail already in use';
/** Enough to tell an address from a slip; the account is only ever found by it. */
export const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+$/;

function readKind(v: unknown): AccountKind {
  if (!ACCOUNT_KINDS.includes(v as AccountKind)) throw new CommandError('invalid', 'kind must be member or viewer');
  return v as AccountKind;
}

/** A password as a route takes it: a string the rules allow (R9), refused with their text. */
function readPassword(v: unknown, field: string): string {
  if (typeof v !== 'string') throw new CommandError('invalid', `${field} is missing`);
  const problem = passwordProblem(v);
  if (problem) throw new CommandError('invalid', problem);
  return v;
}

/** A role is refused with where it went: the flag for organisation admin, groups for everything else (design call 15). */
function readPatch(raw: Record<string, unknown>): AccessPatch {
  if (Object.hasOwn(raw, 'role')) {
    throw new CommandError('invalid', 'role is no longer used: set orgAdmin, or add the user to a group');
  }
  const keys = Object.keys(raw);
  if (keys.length === 0) throw new CommandError('invalid', 'nothing to change: send orgAdmin, disabled or kind');
  const unknown = keys.find((k) => k !== 'orgAdmin' && k !== 'disabled');
  if (unknown !== undefined) throw new CommandError('invalid', `unknown field "${unknown}"`);
  const { orgAdmin, disabled } = raw;
  if (orgAdmin !== undefined && typeof orgAdmin !== 'boolean') {
    throw new CommandError('invalid', 'orgAdmin must be true or false');
  }
  if (disabled !== undefined && typeof disabled !== 'boolean') {
    throw new CommandError('invalid', 'disabled must be true or false');
  }
  return raw as AccessPatch;
}

/**
 * Kind is its own change with its own storage call: mixed with the others, one could land without the other, and their
 * order would decide whether an organisation admin may become a viewer.
 */
function readKindPatch(raw: Record<string, unknown>): AccountKind | null {
  if (!Object.hasOwn(raw, 'kind')) return null;
  if (Object.keys(raw).length > 1) throw new CommandError('invalid', 'send kind on its own');
  return readKind(raw.kind);
}

export const sessionOnly: MiddlewareHandler = async (c, next) => {
  if (c.get('principal')?.via !== 'session') throw new CommandError('forbidden', 'this needs a browser session');
  await next();
  c.header('Cache-Control', 'no-store');
};
/** `manageUsers` is the organisation admin's, on no canvas in particular: the flag of the account read for this request. */
export const orgAdminOnly: MiddlewareHandler = async (c, next) => {
  const principal = c.get('principal');
  if (!principal || !isOrgAdmin(principal.user)) throw new CommandError('forbidden', ROLE_DENIED);
  await next();
};

/**
 * Mounted at /api, behind sign-in. Every route needs a browser
 * session: a stolen token must not be able to mint replacements that outlive its revocation, or change the flag.
 */
export function createAdminRoutes(
  auth: Auth,
  opts: {
    /** A board the user is the last enabled board admin of, or null; a kind change to viewer is refused for one. */
    lastBoardAdminOf?: (userId: Id) => Promise<Id | null>;
    /** Told of every applied change, with the account as stored: ends an override it can no longer hold (Ruling F-c). */
    accountChanged?: (user: User, actor: Actor) => Promise<void>;
  } = {},
): Hono {
  const { accounts, connections, now, publicUrl, limiter } = auth;
  const routes = new Hono();

  // Not '*': mounted at /api, that would also cover every board route.
  routes.use('/tokens/*', sessionOnly);
  routes.use('/me/password', sessionOnly);
  routes.use('/admin/*', sessionOnly, orgAdminOnly);

  /** The guards above make sure there is one. */
  const me = (c: Context) => (c.get('principal') as Principal).user;

  routes.get('/tokens', async (c) => c.json((await accounts.listTokens(me(c).id)).map(tokenView)));

  routes.post('/tokens', async (c) => {
    const { name } = await body(c);
    if (typeof name !== 'string') throw new CommandError('invalid', 'a token needs a name');
    const { record, secret } = await createToken(accounts, me(c).id, name, now);
    return c.json({ token: tokenView(record), secret, mcpUrl: `${publicUrl}/mcp` }, 201);
  });

  routes.delete('/tokens/:id', async (c) => {
    await revokeToken(accounts, c.req.param('id'), me(c), connections, now);
    return c.body(null, 204);
  });

  /**
   * Your own password (R14): every other session ends, this one and the tokens go on. Counted like a sign-in, so an
   * unattended session can't be used to guess the password (P2).
   */
  routes.post('/me/password', async (c) => {
    const { current, next } = await body(c);
    const fresh = readPassword(next, 'next');
    const user = me(c);
    const key = user.email ?? user.id;
    const ip = auth.clientIp(c);
    // Counted before anything is awaited, as on the sign-in page.
    const allowed = limiter.attempt(key, ip);
    if (!allowed.ok) return c.json({ ok: false, error: tooMany(c, allowed.retryAfterS) }, 429);
    // An over-long password is wrong without hashing it.
    const given = typeof current === 'string' && current.length <= 200 ? current : null;
    let right: boolean;
    try {
      right = await verifyPassword(given ?? '', given === null ? undefined : user.passwordHash);
    } catch (e) {
      return c.json({ ok: false, error: busyRefusal(c, e, limiter, key, ip) }, 503);
    }
    if (!right) {
      throw new CommandError('forbidden', 'current password is wrong');
    }
    limiter.succeed(key, ip);
    const line = passwordLine(now(), user.id, user.id, 'self');
    if (!(await accounts.setPassword(user.id, await hashPassword(fresh), false, line))) {
      throw new CommandError('not_found', `user "${user.id}" not found`);
    }
    await auth.endOtherSessions(user.id, c.req.raw);
    return c.body(null, 204);
  });

  routes.get('/admin/users', async (c) => c.json((await accounts.listUsers()).map(show)));

  /** A local account: it signs in with this password, which it must change at once (R6). */
  routes.post('/admin/users', async (c) => {
    const raw = await body(c);
    const email = typeof raw.email === 'string' ? raw.email.trim() : '';
    if (!LOOKS_LIKE_EMAIL.test(email)) throw new CommandError('invalid', 'an e-mail address is needed');
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (name === '') throw new CommandError('invalid', 'a name is needed');
    const password = readPassword(raw.password, 'password');
    const kind = raw.kind === undefined ? 'member' : readKind(raw.kind);
    const subject = normalEmail(email);
    const id = userIdFor(LOCAL_ISSUER, subject);
    // Checked first for a plain answer; `putUser` refuses an address taken meanwhile all the same.
    if ((await accounts.findUserByEmail(email)) || (await accounts.getUser(id))) {
      throw new CommandError('conflict', EMAIL_IN_USE);
    }
    const at = now();
    // No `orgAdmin` field: the first sign-in migrates the account like any new one, with VIEWER of the default canvas.
    const user: User = {
      id,
      issuer: LOCAL_ISSUER,
      subject,
      email,
      name,
      role: 'viewer',
      disabled: false,
      createdAt: at,
      lastLoginAt: at,
      kind,
      passwordHash: await hashPassword(password),
      mustChangePassword: true,
    };
    try {
      await accounts.putUser(user, [
        { at, actor: personActor(me(c).id), event: { type: 'account.create', userId: id, email, name, kind } },
      ]);
    } catch (e) {
      if (e instanceof EmailInUseError) throw new CommandError('conflict', EMAIL_IN_USE);
      throw e;
    }
    return c.json(show(user), 201);
  });

  /**
   * A password the user must change at their next sign-in; every session of theirs ends now (R14), tokens stay. Only a
   * local account: one that signs in through its provider must not gain a second way in.
   */
  routes.post('/admin/users/:id/password', async (c) => {
    const password = readPassword((await body(c)).password, 'password');
    const id = c.req.param('id');
    const target = await accounts.getUser(id);
    if (!target) throw new CommandError('not_found', `user "${id}" not found`);
    if (target.issuer !== LOCAL_ISSUER)
      throw new CommandError('conflict', 'this account signs in through its provider');
    const line = passwordLine(now(), me(c).id, id, 'admin');
    if (!(await accounts.setPassword(id, await hashPassword(password), true, line))) {
      throw new CommandError('not_found', `user "${id}" not found`);
    }
    await accounts.deleteSessionsFor(id);
    // Their open streams and sockets go with the sessions, without waiting for the next check.
    connections.closeUser(id);
    return c.body(null, 204);
  });

  routes.patch('/admin/users/:id', async (c) => {
    const raw = await body(c);
    const kind = readKindPatch(raw);
    const patch = kind === null ? readPatch(raw) : null;
    const id = c.req.param('id');
    // A viewer has no role on any board, so the last working admin of a board stays a member (R12). Disabling them is
    // allowed (R13): the override rescues such a board.
    if (kind === 'viewer') {
      const boardId = await opts.lastBoardAdminOf?.(id);
      if (boardId) throw new CommandError('conflict', `"${id}" is the last board admin of "${boardId}"`);
    }
    const stamp = { at: now(), actor: personActor(me(c).id) };
    const result =
      kind === null
        ? await accounts.changeAccess(id, patch as AccessPatch, stamp)
        : await accounts.setKind(id, kind, stamp);
    if (result.outcome === 'missing') throw new CommandError('not_found', `user "${id}" not found`);
    if (result.outcome === 'last-admin') {
      throw new CommandError('conflict', 'the last organisation admin cannot be removed or disabled');
    }
    // A viewer-kind account can't be made an organisation admin, nor an organisation admin a viewer.
    if (result.outcome === 'superadmin-viewer') throw new CommandError('conflict', ORG_ADMIN_VIEWER);
    // Before the user's streams check again, so they read the override as over.
    await opts.accountChanged?.(result.user, stamp.actor);
    if (result.user.disabled) connections.closeUser(id);
    // The flag and the kind live in accounts, not in a canvas doc, so the user's open streams are told to check again.
    else if (kind !== null || patch?.orgAdmin !== undefined) connections.refresh(id);
    return c.json(show(result.user));
  });

  routes.get('/admin/users/:id/tokens', async (c) => {
    const id = c.req.param('id');
    if (!(await accounts.getUser(id))) throw new CommandError('not_found', `user "${id}" not found`);
    return c.json((await accounts.listTokens(id)).map(tokenView));
  });

  return routes;
}
