import type { OrgEvent, OrgLogEntry, OrgStamp, Policies } from './org';
import type { BoardTemplate } from './templates/model';
import type { TrackerConnection } from './trackers';
import type { Id } from './types';
import { type PersonalView, storedFilter, VIEW_ID, viewShapeErrors } from './views';

export type Role = 'viewer' | 'editor' | 'admin';
export const ROLES: readonly Role[] = ['viewer', 'editor', 'admin'];

/** A viewer-kind account never holds more than VIEWER, whatever its groups say. */
export type AccountKind = 'member' | 'viewer';
export const ACCOUNT_KINDS: readonly AccountKind[] = ['member', 'viewer'];

/** The issuer of accounts that sign in with a password held here rather than with an identity provider. */
export const LOCAL_ISSUER = 'local';

export interface User {
  id: Id;
  issuer: string;
  subject: string;
  email: string | null;
  name: string;
  role: Role;
  /**
   * Missing on a stage-2 account until the roles migration writes it; only `true` makes an organisation admin. A stored
   * `superadmin` (the name before R7) reads as this field.
   */
  orgAdmin?: boolean;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string;
  /** Missing reads as `member`. */
  kind?: AccountKind;
  /** The hash of a local password; never leaves the server (see `publicUser`). */
  passwordHash?: string;
  /** The next sign-in must set a new password first. */
  mustChangePassword?: boolean;
}

/** The kind of an account; a missing one is a member. */
export function accountKindOf(user: Pick<User, 'kind'>): AccountKind {
  return user.kind ?? 'member';
}

/** E-mail addresses match without regard to case or surrounding spaces. */
export function normalEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The key e-mail uniqueness is judged by: the normalised address, or null for an account without one. */
export function emailKey(user: Pick<User, 'email'>): string | null {
  return user.email === null ? null : normalEmail(user.email);
}

/** Earlier account first: createdAt, then id. */
export function byEarliest(a: Pick<User, 'createdAt' | 'id'>, b: Pick<User, 'createdAt' | 'id'>): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Who is indexed under each e-mail key. Data from before e-mails were unique may hold several accounts for one
 * address; only the earliest is findable by it, the others keep their address but are not indexed.
 */
export function emailOwners(users: User[]): Map<string, Id> {
  const owners = new Map<string, User>();
  for (const u of users) {
    const key = emailKey(u);
    const held = key === null ? undefined : owners.get(key);
    if (key !== null && (!held || byEarliest(u, held) < 0)) owners.set(key, u);
  }
  return new Map([...owners].map(([key, u]) => [key, u.id]));
}

/** A user as the API may show it: everything but the password hash. */
export function publicUser(user: User): Omit<User, 'passwordHash'> {
  const { passwordHash: _hash, ...rest } = user;
  return rest;
}

/** Why a password is refused, or null when it is fine. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return 'Use at least 10 characters.';
  if (pw.length > 200) return 'Use at most 200 characters.';
  return null;
}

/**
 * Whether the account is an organisation admin; a missing flag is not, and neither is a viewer-kind account whatever its flag
 * says (one stored by hand or from before kinds), so every check agrees that an organisation admin is never a viewer.
 */
export function isOrgAdmin(user: Pick<User, 'orgAdmin' | 'kind'>): boolean {
  return user.orgAdmin === true && accountKindOf(user) !== 'viewer';
}

/** What each sign-in refreshes on a user; a role and disabled state never come from a login. */
export type LoginFields = Pick<User, 'email' | 'name' | 'lastLoginAt'>;

/** What an organisation admin changes on a user on the users screen; the stage-2 `role` is never changed again. */
export type AccessPatch = Partial<Pick<User, 'orgAdmin' | 'disabled'>>;

/** Who makes an access change and when, for its organisation log line. */
export type AccessStamp = OrgStamp;

export type AccessChange =
  | { outcome: 'applied'; user: User }
  | { outcome: 'missing' }
  | { outcome: 'last-admin' }
  | { outcome: 'superadmin-viewer' };

/** What a backend has to write for an applied change, in one unit; no `event` means nothing changed. */
export type AccessDecision =
  | { outcome: 'applied'; user: User; event: OrgEvent | null; endsAccess: boolean }
  | { outcome: 'missing' }
  | { outcome: 'last-admin' }
  | { outcome: 'superadmin-viewer' };

const canAdminister = (user: User) => isOrgAdmin(user) && !user.disabled;

/** The organisation log text for what changed, or null when nothing did. */
export function describeChange(before: User, after: User): string | null {
  const parts: string[] = [];
  if (before.role !== after.role) parts.push(`role ${before.role} -> ${after.role}`);
  if (isOrgAdmin(before) !== isOrgAdmin(after))
    parts.push(`orgAdmin ${isOrgAdmin(before) ? 'on -> off' : 'off -> on'}`);
  if (accountKindOf(before) !== accountKindOf(after))
    parts.push(`kind ${accountKindOf(before)} -> ${accountKindOf(after)}`);
  if (before.disabled !== after.disabled) parts.push(after.disabled ? 'disabled' : 'enabled');
  return parts.length ? parts.join(', ') : null;
}

/**
 * What a patch does given everyone as stored; every backend decides with this, inside its own unit of work. Sessions
 * end and tokens are revoked when disabled flips either way: on disabling, so a leaked token can't work again once the
 * user is back; on enabling, so that one made during the disabling doesn't come back with them.
 */
export function decideAccess(users: User[], id: Id, patch: AccessPatch): AccessDecision {
  const before = users.find((u) => u.id === id);
  if (!before) return { outcome: 'missing' };
  if (patch.orgAdmin === true && accountKindOf(before) === 'viewer') return { outcome: 'superadmin-viewer' };
  const user = { ...before, ...patch };
  const removesAdmin = canAdminister(before) && !canAdminister(user);
  if (removesAdmin && !users.some((u) => u.id !== id && canAdminister(u))) return { outcome: 'last-admin' };
  const change = describeChange(before, user);
  return {
    outcome: 'applied',
    user,
    event: change === null ? null : { type: 'account.change', userId: id, change },
    endsAccess: before.disabled !== user.disabled,
  };
}

/**
 * What `promoteFirstAdmin` stores given everyone as stored, or null when nothing changes: the user is missing,
 * disabled or a viewer, or an organisation admin can already administer. Every backend decides with this, inside its own unit.
 */
export function decidePromotion(users: User[], id: Id): User | null {
  const user = users.find((u) => u.id === id);
  if (!user || user.disabled || accountKindOf(user) === 'viewer' || users.some(canAdminister)) return null;
  return { ...user, orgAdmin: true, role: 'admin' };
}

/** What `setKind` does given everyone as stored; an organisation admin can't be made a viewer. */
export function decideKind(users: User[], id: Id, kind: AccountKind): AccessDecision {
  const before = users.find((u) => u.id === id);
  if (!before) return { outcome: 'missing' };
  if (kind === 'viewer' && isOrgAdmin(before)) return { outcome: 'superadmin-viewer' };
  const user = { ...before, kind };
  const change = describeChange(before, user);
  return {
    outcome: 'applied',
    user,
    event: change === null ? null : { type: 'account.change', userId: id, change },
    endsAccess: false,
  };
}

/**
 * What `markMigrated` writes, or null when the user already has the field: the flag and a `migrated: …` log event,
 * which a backend stores as one unit so the role migration can't overwrite a later change.
 */
export function decideMigration(user: User, orgAdmin: boolean): { user: User; event: OrgEvent } | null {
  if (user.orgAdmin !== undefined) return null;
  return {
    user: { ...user, orgAdmin },
    event: {
      type: 'account.change',
      userId: user.id,
      change: `migrated: role ${user.role}, orgAdmin ${orgAdmin ? 'on' : 'off'}`,
    },
  };
}

/** An agent token. Only the hash is stored; the secret is shown once when the token is made. */
export interface TokenRecord {
  id: Id;
  userId: Id;
  name: string;
  hash: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** A browser session. Only the hash of the session secret is stored. */
export interface SessionRecord {
  hash: string;
  userId: Id;
  expiresAt: string;
}

/** A line of the stage-2 role history; only read, to copy into the organisation log once (see `OrgEvent` `legacy`). */
export interface RoleChange {
  at: string;
  by: Id;
  userId: Id;
  change: string;
}

/** Everything a migration carries over: sessions are left behind, so everyone signs in again. */
export interface AccountsExport {
  users: User[];
  tokens: TokenRecord[];
  /** The organisation log, oldest first. */
  orgLog: OrgLogEntry[];
  policies: Policies;
  /** Personal views ordered by owner, then id; an export from before they existed has none and reads as `[]`. */
  views: PersonalView[];
  /** Tracker connections by board id, secrets included (they stay server-side); an export from before them reads as `[]`. */
  trackers?: TrackerConnection[];
  /** Organisation board templates by id; an export from before them reads as `[]`. */
  templates?: BoardTemplate[];
}

type Shape = Record<string, 'string' | 'string?' | 'boolean'>;

function check<T>(value: unknown, shape: Shape, what: string): T {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`);
  const record = value as Record<string, unknown>;
  for (const [key, type] of Object.entries(shape)) {
    const v = record[key];
    const ok =
      type === 'boolean' ? typeof v === 'boolean' : typeof v === 'string' || (type === 'string?' && v === null);
    if (!ok) throw new Error(`${what} has an invalid "${key}"`);
  }
  return value as T;
}

/** The parsers throw with a message naming the record; storage lets that refuse `open()` rather than skip the record. */
export function parseUser(value: unknown, what = 'user'): User {
  const user = check<User>(
    value,
    {
      id: 'string',
      issuer: 'string',
      subject: 'string',
      email: 'string?',
      name: 'string',
      role: 'string',
      disabled: 'boolean',
      createdAt: 'string',
      lastLoginAt: 'string',
    },
    what,
  );
  if (!ROLES.includes(user.role)) throw new Error(`${what} has an unknown role "${String(user.role)}"`);
  // R7: a stored `superadmin` is the flag under its old name, read as `orgAdmin` until the account is next written.
  const { superadmin, ...rest } = user as User & { superadmin?: unknown };
  const parsed: User = rest;
  if (superadmin !== undefined && parsed.orgAdmin === undefined) {
    if (typeof superadmin !== 'boolean') throw new Error(`${what} has an invalid "superadmin"`);
    parsed.orgAdmin = superadmin;
  }
  if (parsed.orgAdmin !== undefined && typeof parsed.orgAdmin !== 'boolean') {
    throw new Error(`${what} has an invalid "orgAdmin"`);
  }
  if (parsed.kind !== undefined && !ACCOUNT_KINDS.includes(parsed.kind)) {
    throw new Error(`${what} has an unknown kind "${String(parsed.kind)}"`);
  }
  if (parsed.passwordHash !== undefined && typeof parsed.passwordHash !== 'string') {
    throw new Error(`${what} has an invalid "passwordHash"`);
  }
  if (parsed.mustChangePassword !== undefined && typeof parsed.mustChangePassword !== 'boolean') {
    throw new Error(`${what} has an invalid "mustChangePassword"`);
  }
  return parsed;
}

export function parseToken(value: unknown, what = 'token'): TokenRecord {
  return check<TokenRecord>(
    value,
    {
      id: 'string',
      userId: 'string',
      name: 'string',
      hash: 'string',
      createdAt: 'string',
      lastUsedAt: 'string?',
      revokedAt: 'string?',
    },
    what,
  );
}

export function parseSession(value: unknown, what = 'session'): SessionRecord {
  return check<SessionRecord>(value, { hash: 'string', userId: 'string', expiresAt: 'string' }, what);
}

export function parseRoleChange(value: unknown, what = 'role change'): RoleChange {
  return check<RoleChange>(value, { at: 'string', by: 'string', userId: 'string', change: 'string' }, what);
}

/**
 * A stored personal view: the record's own strings, then the name, target, filter and level exactly as a view is checked.
 * A filter's cluster part, which a view saved before phase 3b may hold, is dropped first (`storedFilter`).
 */
export function parsePersonalView(value: unknown, what = 'personal view'): PersonalView {
  const view = check<PersonalView>(
    value,
    { id: 'string', ownerId: 'string', canvasId: 'string', updatedAt: 'string' },
    what,
  );
  if (Object.hasOwn(view, 'filter')) view.filter = storedFilter(view.filter) as PersonalView['filter'];
  if (!VIEW_ID.test(view.id)) throw new Error(`${what} has an invalid "id"`);
  const problems = viewShapeErrors(view);
  if (problems.length) throw new Error(`${what} is invalid: ${problems.join('; ')}`);
  return view;
}
