import type { AccessStamp, User } from '../shared/accounts';
import type { Actor } from '../shared/types';
import type { BoardStore } from './store';

/** Who writes what the migrations at open carry across: stage-2 roles, saved views, groups. */
export const MIGRATION_ACTOR: Actor = { kind: 'agent', agentId: 'migration', initiative: 'self' };
/** Who writes the access a new account gets, at its first sign-in. */
export const SIGN_IN_ACTOR: Actor = { kind: 'agent', agentId: 'sign-in', initiative: 'self' };

/**
 * Gives a user without the `orgAdmin` flag what their stage-2 role means now, then writes the flag (design, The
 * migration; phase 3b). A stage-2 editor gets nothing: members edit every open board. A stage-2 viewer becomes a
 * viewer-kind account, logged in the organisation log; only a stored stage-2 account has no kind, so an account made
 * since (a first sign-in, whose stage-2 role is a default) keeps its own. The flag comes last, so a crash part way
 * repeats only the kind change, which writes nothing the second time. A user who has the flag is returned as is.
 */
export async function migrateUser(store: BoardStore, user: User, actor: Actor): Promise<User> {
  if (user.orgAdmin !== undefined) return user;
  const stamp: AccessStamp = { at: store.now(), actor };
  if (user.role === 'viewer' && user.kind === undefined) {
    const change = await store.accounts.setKind(user.id, 'viewer', stamp);
    if (change.outcome === 'missing') throw new Error(`user "${user.id}" disappeared during the role migration`);
  }
  const migrated = await store.accounts.markMigrated(user.id, user.role === 'admin', stamp);
  if (!migrated) throw new Error(`user "${user.id}" disappeared during the role migration`);
  return migrated;
}

/** Migrates every account still without the flag, in id order, disabled ones included. A second run writes nothing. */
export async function migrateRoles(store: BoardStore): Promise<void> {
  for (const user of await store.accounts.listUsers()) {
    if (user.orgAdmin === undefined) await migrateUser(store, user, MIGRATION_ACTOR);
  }
}
