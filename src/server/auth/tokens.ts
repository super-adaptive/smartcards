import { randomBytes, randomUUID } from 'node:crypto';
import { isOrgAdmin, type TokenRecord, type User } from '../../shared/accounts';
import { CommandError } from '../../shared/commands';
import type { Id } from '../../shared/types';
import type { AccountStorage } from '../storage/backend';
import type { Connections } from './connections';
import { sha256 } from './sessions';

const SECRET = /^sat_[\w-]{43}$/;
const USED_EVERY_MS = 60 * 1000;
const NAME_MAX = 100;

const isoNow = () => new Date().toISOString();

/** Makes a token for a user; this is the only time the secret exists outside the caller's hands. */
export async function createToken(
  accounts: AccountStorage,
  userId: Id,
  name: string,
  now: () => string = isoNow,
): Promise<{ record: TokenRecord; secret: string }> {
  const trimmed = name.trim();
  if (trimmed === '') throw new CommandError('invalid', 'a token needs a name');
  if (trimmed.length > NAME_MAX) throw new CommandError('invalid', `a token name has at most ${NAME_MAX} characters`);
  const owner = await accounts.getUser(userId);
  if (!owner) throw new CommandError('not_found', `user "${userId}" not found`);
  if (owner.disabled) throw new CommandError('forbidden', 'a disabled user cannot get a token');
  const secret = `sat_${randomBytes(32).toString('base64url')}`;
  const record: TokenRecord = {
    id: `t-${randomUUID()}`,
    userId,
    name: trimmed,
    hash: sha256(secret),
    createdAt: now(),
    lastUsedAt: null,
    revokedAt: null,
  };
  await accounts.putToken(record);
  return { record, secret };
}

/** Only the owner or an organisation admin (`manageUsers`); open streams of the token end with it. Revoking twice keeps the first time. */
export async function revokeToken(
  accounts: AccountStorage,
  tokenId: Id,
  by: User,
  connections: Connections,
  now: () => string = isoNow,
): Promise<void> {
  const token = await accounts.getToken(tokenId);
  if (!token) throw new CommandError('not_found', `token "${tokenId}" not found`);
  if (token.userId !== by.id && !isOrgAdmin(by)) {
    throw new CommandError('forbidden', "only a token's owner or an organisation admin may revoke it");
  }
  if (!token.revokedAt) await accounts.putToken({ ...token, revokedAt: now() });
  connections.closeToken(tokenId);
}

/**
 * The token and its owner behind a secret, or null. Reads the token and the owner every time, so revoking, disabling
 * and role changes apply on the next request. Marks it used at most once a minute to avoid a write per request.
 */
export async function resolveToken(
  accounts: AccountStorage,
  secret: string,
  now: () => string,
): Promise<{ token: TokenRecord; user: User } | null> {
  if (!SECRET.test(secret)) return null;
  const token = await accounts.getTokenByHash(sha256(secret));
  if (!token || token.revokedAt) return null;
  const user = await accounts.getUser(token.userId);
  if (!user || user.disabled) return null;
  const at = now();
  if (!token.lastUsedAt || Date.parse(at) - Date.parse(token.lastUsedAt) >= USED_EVERY_MS) {
    // Best effort: a record of use is not worth refusing the request for.
    await accounts.touchToken(token.id, at).catch((e) => console.error(`could not mark token ${token.id} as used`, e));
  }
  return { token, user };
}
