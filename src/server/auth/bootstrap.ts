// The first admin, made at start (R12): sign-in is always on, so a store nobody can sign in to must not start.

import { randomInt } from 'node:crypto';
import {
  accountKindOf,
  isOrgAdmin,
  LOCAL_ISSUER,
  normalEmail,
  passwordProblem,
  type User,
} from '../../shared/accounts';
import type { Actor } from '../../shared/types';
import type { BoardStore } from '../store';
import { LOOKS_LIKE_EMAIL } from './admin-routes';
import { userIdFor } from './ids';
import { hashPassword } from './passwords';

export const NO_ONE_CAN_SIGN_IN = 'No one can sign in: start with --admin <email> or set SMARTCARDS_ADMIN';
/** Members may still sign in, so this warns rather than refuses (R12 follow-up). */
export const NO_ADMIN_PASSWORD =
  'warning: no organisation admin can sign in with a password; set the OIDC variables or start with --admin <email> and SMARTCARDS_ADMIN_PASSWORD';
/** As at an OIDC sign-in that matches the admin setting, so the history reads the same whichever made the admin. */
const PROMOTED = 'orgAdmin off -> on (SMARTCARDS_ADMIN)';
/** Who the log says made the change: the server at start, not a person. */
const BY: Actor = { kind: 'agent', agentId: 'bootstrap', initiative: 'self' };
const GENERATED_LENGTH = 20;
/** No look-alikes (0/O, 1/l/I), so the printed password can be typed from a screen. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

const generated = () => Array.from({ length: GENERATED_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/**
 * While no admin can administer: `admin` names the account to make one. An existing account with that e-mail is
 * promoted (never a viewer); otherwise a local member account is made, with `password` or a generated one-time one
 * printed once. Without `admin`, a store with no accounts starts only with OIDC on, whose first sign-in makes one.
 * Throws a message for the console when nobody could sign in. Without OIDC, then sees that an admin can sign in with a
 * password (`checkAdminPassword`).
 */
export async function bootstrapAdmin(
  store: BoardStore,
  opts: { admin?: string; password?: string; oidc: boolean; print: (line: string) => void },
): Promise<void> {
  await makeFirstAdmin(store, opts);
  if (!opts.oidc) await checkAdminPassword(store, opts);
}

/**
 * Without OIDC an admin signs in only with a password. `--admin` with SMARTCARDS_ADMIN_PASSWORD gives the matched
 * local admin account its first password (never replacing one, never for a non-admin); then, if still no admin who can administer has one, one
 * warning line is printed.
 */
async function checkAdminPassword(
  store: BoardStore,
  opts: { admin?: string; password?: string; print: (line: string) => void },
): Promise<void> {
  const { accounts } = store;
  const admin = opts.admin?.trim();
  if (admin && opts.password !== undefined) {
    const found = await accounts.findUserByEmail(admin);
    if (found && isOrgAdmin(found) && found.issuer === LOCAL_ISSUER && !found.passwordHash && !found.disabled) {
      const problem = passwordProblem(opts.password);
      if (problem) throw new Error(`SMARTCARDS_ADMIN_PASSWORD: ${problem}`);
      await accounts.setPassword(found.id, await hashPassword(opts.password), false, {
        at: store.now(),
        actor: BY,
        event: { type: 'account.password', userId: found.id, by: 'bootstrap' },
      });
    }
  }
  const users = await accounts.listUsers();
  if (!users.some((u) => isOrgAdmin(u) && !u.disabled && u.passwordHash)) opts.print(NO_ADMIN_PASSWORD);
}

async function makeFirstAdmin(
  store: BoardStore,
  opts: { admin?: string; password?: string; oidc: boolean; print: (line: string) => void },
): Promise<void> {
  const { accounts } = store;
  if ((await accounts.countAdmins()) > 0) return;
  const admin = opts.admin?.trim();
  if (!admin) {
    if (!opts.oidc && (await accounts.listUsers()).length === 0) throw new Error(NO_ONE_CAN_SIGN_IN);
    return;
  }
  const at = store.now();
  const found = await accounts.findUserByEmail(admin);
  if (found) {
    if (accountKindOf(found) === 'viewer')
      throw new Error(`--admin ${admin} is a viewer account; make it a member first`);
    const promoted = await accounts.promoteFirstAdmin(found.id, [
      { at, actor: BY, event: { type: 'account.change', userId: found.id, change: PROMOTED } },
    ]);
    if (!promoted) throw new Error(`--admin ${admin} is a disabled account`);
    return;
  }
  if (!LOOKS_LIKE_EMAIL.test(admin)) {
    // An OIDC username: the sign-in that matches it makes the admin (the OIDC sign-in's `--admin` match).
    if (opts.oidc) return;
    throw new Error(NO_ONE_CAN_SIGN_IN);
  }
  if (opts.password !== undefined) {
    const problem = passwordProblem(opts.password);
    if (problem) throw new Error(`SMARTCARDS_ADMIN_PASSWORD: ${problem}`);
  }
  const password = opts.password ?? generated();
  const subject = normalEmail(admin);
  const user: User = {
    id: userIdFor(LOCAL_ISSUER, subject),
    issuer: LOCAL_ISSUER,
    subject,
    email: admin,
    name: admin,
    role: 'admin',
    orgAdmin: true,
    disabled: false,
    createdAt: at,
    lastLoginAt: at,
    kind: 'member',
    passwordHash: await hashPassword(password),
    // A password someone was shown is used once (R6); one the operator chose is not.
    ...(opts.password === undefined && { mustChangePassword: true }),
  };
  await accounts.putUser(user, [
    { at, actor: BY, event: { type: 'account.create', userId: user.id, email: admin, name: admin, kind: 'member' } },
    { at, actor: BY, event: { type: 'account.change', userId: user.id, change: PROMOTED } },
  ]);
  if (opts.password === undefined) {
    opts.print(`First admin ${admin} created; sign in once with this one-time password: ${password}`);
  }
}
