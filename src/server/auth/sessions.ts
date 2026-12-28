import { createHash, randomBytes } from 'node:crypto';
import type { User } from '../../shared/accounts';
import type { Id } from '../../shared/types';
import type { AccountStorage } from '../storage/backend';

export const SESSION_COOKIE = 'sab_session';
/**
 * The stored expiry is what ends a session; the cookie only has to outlive it. Nothing can reissue the cookie on a plain
 * read, so a 30-day cookie would end a session in daily use. 400 days is the most browsers accept.
 */
export const SESSION_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const REFRESH_MS = 60 * 60 * 1000;

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** How a session was opened: by a password held here, or through the identity provider. */
export type SignInMethod = 'password' | 'oidc';

/**
 * An OIDC session's secret starts with this mark ('.' is never in base64url). The stored hash covers the whole secret,
 * so the mark can't be added or removed without losing the session; a secret without it, older ones included, is a
 * password session.
 */
const OIDC_MARK = 'o.';

export const signInMethodOf = (secret: string): SignInMethod => (secret.startsWith(OIDC_MARK) ? 'oidc' : 'password');

/** Whether the user may use a session opened this way: a forced password change holds up password sessions only (R6). */
export const mustChangeFirst = (user: Pick<User, 'mustChangePassword'>, method: SignInMethod) =>
  method === 'password' && user.mustChangePassword === true;

/** Browser sessions: the raw secret goes only to the browser, storage holds its SHA-256. */
export function createSessions(accounts: AccountStorage, now: () => string) {
  const expiry = () => new Date(Date.parse(now()) + SESSION_MS).toISOString();

  return {
    /** Starts a session and returns the secret for the cookie; without a method, a password session. */
    async start(userId: Id, method: SignInMethod = 'password'): Promise<string> {
      const secret = `${method === 'oidc' ? OIDC_MARK : ''}${randomBytes(32).toString('base64url')}`;
      await accounts.putSession({ hash: sha256(secret), userId, expiresAt: expiry() });
      return secret;
    },

    /** The session's user, or null; refreshes the expiry at most once an hour to avoid a write per request. */
    async resolve(secret: string): Promise<User | null> {
      const hash = sha256(secret);
      const session = await accounts.getSession(hash);
      if (!session) return null;
      if (Date.parse(session.expiresAt) <= Date.parse(now())) {
        await accounts.deleteSession(hash);
        return null;
      }
      const user = await accounts.getUser(session.userId);
      if (!user || user.disabled) {
        await accounts.deleteSession(hash);
        return null;
      }
      const expiresAt = expiry();
      if (Date.parse(expiresAt) - Date.parse(session.expiresAt) >= REFRESH_MS) {
        // Best effort: the next request tries again, and the session is still good until the old expiry.
        await accounts
          .touchSession(hash, expiresAt)
          .catch((e) => console.error(`could not refresh a session of user ${user.id}`, e));
      }
      return user;
    },

    /**
     * Whether the session is still good, by reading alone: no expiry refresh, and nothing deleted. For re-checks of open
     * sockets, so a password session of an account that must change its password first is not good either.
     */
    async isLive(secret: string): Promise<boolean> {
      const session = await accounts.getSession(sha256(secret));
      if (!session || Date.parse(session.expiresAt) <= Date.parse(now())) return false;
      const user = await accounts.getUser(session.userId);
      return !!user && !user.disabled && !mustChangeFirst(user, signInMethodOf(secret));
    },

    /** Ends every session of the user but this one, which goes on unchanged (R14). */
    async endOthers(userId: Id, secret: string | undefined): Promise<void> {
      const kept = secret === undefined ? null : await accounts.getSession(sha256(secret));
      await accounts.deleteSessionsFor(userId);
      if (kept?.userId === userId) await accounts.putSession(kept);
    },

    end: (secret: string) => accounts.deleteSession(sha256(secret)),
  };
}
