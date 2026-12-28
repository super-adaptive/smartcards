import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { RoleChange, SessionRecord, TokenRecord, User } from '../../shared/accounts';
import { EMPTY_FILTER } from '../../shared/defaults';
import { DEFAULT_POLICIES, type OrgLogDraft, type OrgLogEntry, type Policies } from '../../shared/org';
import { ACT_AND_RESPOND } from '../../shared/templates/actAndRespond';
import type { BoardTemplate } from '../../shared/templates/model';
import { EMPTY_MAPPING, type TrackerConnection } from '../../shared/trackers';
import type { Actor } from '../../shared/types';
import { MAX_PERSONAL_VIEWS, type PersonalView } from '../../shared/views';
import { userIdFor } from '../auth/ids';
import { EmailInUseError, type StorageBackend } from './backend';
import type { BackendEnv } from './contract';

export const makeUser = (n: number, over: Partial<User> = {}): User => ({
  id: userIdFor('https://idp.example', `sub-${n}`),
  issuer: 'https://idp.example',
  subject: `sub-${n}`,
  email: `user${n}@example.com`,
  name: `User ${n}`,
  role: 'viewer',
  disabled: false,
  createdAt: '2026-10-31T06:17:48.551Z',
  lastLoginAt: '2026-10-31T06:17:48.551Z',
  ...over,
});

export const makeToken = (n: number, userId: string, over: Partial<TokenRecord> = {}): TokenRecord => ({
  id: `t-${n}`,
  userId,
  name: `Token ${n}`,
  hash: `hash-token-${n}`,
  createdAt: `2026-10-31T09:00:0${n}.000Z`,
  lastUsedAt: null,
  revokedAt: null,
  ...over,
});

export const makeSession = (n: number, userId: string): SessionRecord => ({
  hash: `hash-session-${n}`,
  userId,
  expiresAt: '2026-11-30T09:49:29.000Z',
});

export const makeRoleChange = (n: number, userId: string): RoleChange => ({
  at: `2026-10-31T10:00:0${n}.000Z`,
  by: 'u-admin',
  userId,
  change: `viewer -> editor (${n})`,
});

export const ADMIN: Actor = { kind: 'person', personId: 'u-admin' };

/** A log line as a caller offers it; `n` makes the time and the text differ. */
export const makeOrgDraft = (n: number, userId: string): OrgLogDraft => ({
  at: `2026-10-31T10:00:0${n}.000Z`,
  actor: ADMIN,
  event: { type: 'account.change', userId, change: `viewer -> editor (${n})` },
});

/** The `[userId, change]` of every log line that carries a change text, in order. */
export const changeLines = (entries: OrgLogEntry[]): [string, string][] =>
  entries.flatMap((e): [string, string][] => ('change' in e.event ? [[e.event.userId, e.event.change]] : []));

export const makePersonalView = (n: number, ownerId: string, over: Partial<PersonalView> = {}): PersonalView => ({
  id: `v-${String(n).padStart(3, '0')}`,
  ownerId,
  canvasId: 'main',
  name: `View ${n}`,
  target: { kind: 'viewport', x: 10 * n, y: 20, zoom: 1 },
  filter: null,
  updatedAt: '2026-11-07T08:00:00.000Z',
  ...over,
});

const STAMP = { at: '2026-10-31T06:47:24.536Z', actor: ADMIN };
const AT = STAMP.at;

export const makeConnection = (boardId: string, over: Partial<TrackerConnection> = {}): TrackerConnection => ({
  boardId,
  provider: 'github',
  target: 'acme/web',
  mapping: { ...EMPTY_MAPPING, statuses: [{ statusId: 'done', state: 'closed', label: null }] },
  secret: `ghp_${boardId}_secret`,
  updatedAt: '2026-11-14T09:00:00.000Z',
  updatedBy: 'u-admin',
  ...over,
});

const trackerLine = (c: TrackerConnection, secret: 'set' | 'kept' = 'set'): OrgLogDraft => ({
  at: c.updatedAt,
  actor: ADMIN,
  event: { type: 'tracker.set', boardId: c.boardId, provider: c.provider, target: c.target, secret },
});

export const makeTemplate = (id: string, over: Partial<BoardTemplate> = {}): BoardTemplate => {
  const { builtIn: _builtIn, ...base } = structuredClone(ACT_AND_RESPOND);
  return { ...base, id, name: `Template ${id}`, version: 1, updatedAt: '2026-11-16T09:00:00.000Z', ...over };
};

const templateLine = (t: BoardTemplate): OrgLogDraft => ({
  at: t.updatedAt ?? AT,
  actor: ADMIN,
  event: { type: 'template.set', templateId: t.id, name: t.name, version: t.version },
});

export interface AccountsEnv extends BackendEnv {
  /** Makes every later write of an organisation log line fail, with the backend open. */
  breakHistory: () => Promise<void>;
  /** Before the first open: makes the storage look like one from before the organisation log, holding these role-change lines. */
  seedLegacy: (changes: RoleChange[]) => Promise<void>;
}

/** The behaviour every backend's account storage must show. Each backend's test file calls this once. */
export function describeAccountsContract(name: string, makeBackend: () => Promise<AccountsEnv>) {
  describe(`${name} accounts contract`, () => {
    let env: AccountsEnv;
    let opened: StorageBackend[];

    beforeEach(async () => {
      env = await makeBackend();
      opened = [];
    });
    afterEach(async () => {
      for (const backend of opened) await backend.close();
      await env.cleanup();
    });

    /** The events of the organisation log, oldest first. */
    const events = async (accounts: { listOrgLog: () => Promise<OrgLogEntry[]> }) =>
      (await accounts.listOrgLog()).map((e) => e.event);

    const open = async () => {
      const backend = env.backend();
      await backend.open();
      opened.push(backend);
      return backend;
    };
    const reopen = async (backend: StorageBackend) => {
      opened.splice(opened.indexOf(backend), 1);
      await backend.close();
      return open();
    };

    test('users round trip by id and by issuer and subject', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { role: 'admin' });
      const bob = makeUser(2, { email: null });
      await accounts.putUser(bob);
      await accounts.putUser(ann);
      expect(await accounts.getUser(ann.id)).toEqual(ann);
      expect(await accounts.getUser(bob.id)).toEqual(bob);
      expect(await accounts.getUser('u-nobody')).toBeNull();
      expect(await accounts.findUserBySubject(ann.issuer, ann.subject)).toEqual(ann);
      expect(await accounts.findUserBySubject('https://other.example', ann.subject)).toBeNull();
      expect((await accounts.listUsers()).map((u) => u.id)).toEqual([ann.id, bob.id].sort());
    });

    test('putUser replaces by id, and refuses a second user for the same issuer and subject', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      await accounts.putUser({ ...ann, role: 'editor', disabled: true });
      expect(await accounts.getUser(ann.id)).toMatchObject({ role: 'editor', disabled: true });
      expect(await accounts.listUsers()).toHaveLength(1);
      await expect(accounts.putUser({ ...ann, id: 'u-impostor' })).rejects.toThrow(/already exists/);
      expect(await accounts.getUser('u-impostor')).toBeNull();
    });

    const login = { email: 'new@example.com', name: 'New Name', lastLoginAt: '2026-10-31T12:13:00.376Z' };

    test('recordLogin updates only the login fields and returns the stored user', async () => {
      const backend = await open();
      const ann = makeUser(1, { role: 'editor' });
      await backend.accounts.putUser(ann);
      const expected = { ...ann, ...login };
      expect(await backend.accounts.recordLogin(ann.id, login)).toEqual(expected);
      expect(await (await reopen(backend)).accounts.getUser(ann.id)).toEqual(expected);
    });

    test('recordLogin keeps a role and disabled change made after the caller read the user', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { role: 'admin' });
      await accounts.putUser(ann);
      const read = (await accounts.getUser(ann.id)) as User;
      await accounts.putUser({ ...read, role: 'viewer' });
      expect(await accounts.recordLogin(read.id, login)).toMatchObject({ role: 'viewer', disabled: false });
      await accounts.putUser({ ...read, role: 'editor', disabled: true });
      expect(await accounts.recordLogin(read.id, login)).toBeNull();
      expect(await accounts.getUser(read.id)).toEqual({ ...read, role: 'editor', disabled: true });
    });

    test('recordLogin gives null for a missing user and creates nothing', async () => {
      const { accounts } = await open();
      expect(await accounts.recordLogin('u-nobody', login)).toBeNull();
      expect(await accounts.listUsers()).toEqual([]);
    });

    test('promoteFirstAdmin promotes only while no admin can administer', async () => {
      const backend = await open();
      const { accounts } = backend;
      const ann = makeUser(1);
      await accounts.putUser(ann);
      await accounts.putUser(makeUser(2, { orgAdmin: true, disabled: true }));
      expect(await accounts.promoteFirstAdmin(ann.id)).toEqual({ ...ann, orgAdmin: true, role: 'admin' });
      expect(await (await reopen(backend)).accounts.getUser(ann.id)).toEqual({
        ...ann,
        orgAdmin: true,
        role: 'admin',
      });
    });

    test('promoteFirstAdmin refuses when an admin exists, and a disabled or missing user', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      const off = makeUser(2, { disabled: true });
      await accounts.putUser(ann);
      await accounts.putUser(off);
      expect(await accounts.promoteFirstAdmin(off.id)).toBeNull();
      expect(await accounts.promoteFirstAdmin('u-nobody')).toBeNull();
      expect(await accounts.getUser(off.id)).toEqual(off);
      await accounts.putUser(makeUser(3, { orgAdmin: true }));
      expect(await accounts.promoteFirstAdmin(ann.id)).toBeNull();
      expect(await accounts.getUser(ann.id)).toEqual(ann);
    });

    test('promoteFirstAdmin refuses a viewer-kind account, and a viewer flagged orgAdmin is no admin', async () => {
      const { accounts } = await open();
      const vic = makeUser(1, { kind: 'viewer' });
      await accounts.putUser(vic);
      expect(await accounts.promoteFirstAdmin(vic.id)).toBeNull();
      expect(await accounts.getUser(vic.id)).toEqual(vic);
      // Stored by hand with the flag: still not an organisation admin, so a member can still become the first one.
      await accounts.putUser(makeUser(2, { kind: 'viewer', orgAdmin: true }));
      expect(await accounts.countAdmins()).toBe(0);
      const ann = makeUser(3, { kind: 'member' });
      await accounts.putUser(ann);
      expect(await accounts.promoteFirstAdmin(ann.id)).toEqual({ ...ann, orgAdmin: true, role: 'admin' });
      expect(await accounts.countAdmins()).toBe(1);
    });

    test('countAdmins counts admins that are not disabled', async () => {
      const { accounts } = await open();
      expect(await accounts.countAdmins()).toBe(0);
      await accounts.putUser(makeUser(1, { orgAdmin: true }));
      await accounts.putUser(makeUser(2, { orgAdmin: true, disabled: true }));
      await accounts.putUser(makeUser(3, { role: 'editor' }));
      expect(await accounts.countAdmins()).toBe(1);
    });

    test('changeAccess changes only these fields, as one unit, and keeps them over a reopen', async () => {
      const backend = await open();
      const ann = makeUser(1);
      await backend.accounts.putUser(ann);
      const result = await backend.accounts.changeAccess(ann.id, { orgAdmin: true, disabled: true }, STAMP);
      const expected = { ...ann, orgAdmin: true, disabled: true };
      const history = { type: 'account.change', userId: ann.id, change: 'orgAdmin off -> on, disabled' };
      expect(result).toEqual({ outcome: 'applied', user: expected });
      const { accounts } = await reopen(backend);
      expect(await accounts.getUser(ann.id)).toEqual(expected);
      expect(await events(accounts)).toEqual([history]);
    });

    test('changeAccess logs enabling, and a change that changes nothing writes nothing', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { orgAdmin: false, disabled: true });
      await accounts.putUser(ann);
      await accounts.putSession(makeSession(1, ann.id));
      await accounts.changeAccess(ann.id, { orgAdmin: false, disabled: true }, STAMP);
      expect(await accounts.listOrgLog()).toEqual([]);
      expect(await accounts.getSession('hash-session-1')).not.toBeNull();
      await accounts.changeAccess(ann.id, { disabled: false }, STAMP);
      expect(await events(accounts)).toEqual([{ type: 'account.change', userId: ann.id, change: 'enabled' }]);
    });

    test('changeAccess ends the user’s sessions when disabled flips either way, and only then', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      // Another organisation admin, so ann may be flagged and then disabled.
      await accounts.putUser(makeUser(9, { orgAdmin: true }));
      await accounts.putSession(makeSession(1, ann.id));
      await accounts.putSession(makeSession(2, 'u-other'));
      await accounts.changeAccess(ann.id, { orgAdmin: true }, STAMP);
      expect(await accounts.getSession('hash-session-1')).not.toBeNull();
      await accounts.changeAccess(ann.id, { disabled: true }, STAMP);
      expect(await accounts.getSession('hash-session-1')).toBeNull();
      // A sign-in that had passed the disabled check when the disabling ran.
      await accounts.putSession(makeSession(3, ann.id));
      await accounts.changeAccess(ann.id, { disabled: false }, STAMP);
      expect(await accounts.getSession('hash-session-3')).toBeNull();
      expect(await accounts.getSession('hash-session-2')).not.toBeNull();
    });

    test('disabling revokes the user’s tokens for good, keeping the records and earlier revocations', async () => {
      const backend = await open();
      const ann = makeUser(1);
      const live = makeToken(1, ann.id, { lastUsedAt: '2026-10-31T06:40:00.540Z' });
      const old = makeToken(2, ann.id, { revokedAt: '2026-10-31T06:32:36.543Z' });
      const other = makeToken(3, 'u-other');
      await backend.accounts.putUser(ann);
      for (const token of [live, old, other]) await backend.accounts.putToken(token);

      await backend.accounts.changeAccess(ann.id, { disabled: true }, STAMP);
      const revoked = { ...live, revokedAt: STAMP.at };
      expect(await backend.accounts.listTokens(ann.id)).toEqual([revoked, old]);
      expect(await backend.accounts.getToken(other.id)).toEqual(other);

      await backend.accounts.changeAccess(ann.id, { disabled: false }, STAMP);
      const { accounts } = await reopen(backend);
      expect(await accounts.getTokenByHash(live.hash)).toEqual(revoked);
      expect(await accounts.listTokens(ann.id)).toEqual([revoked, old]);
    });

    test('enabling revokes a token made while the disabling ran', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { disabled: true });
      await accounts.putUser(ann);
      const late = makeToken(1, ann.id);
      await accounts.putToken(late);
      await accounts.changeAccess(ann.id, { disabled: false }, STAMP);
      expect(await accounts.getToken(late.id)).toEqual({ ...late, revokedAt: STAMP.at });
    });

    test('a flag change leaves tokens alone', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      const token = makeToken(1, ann.id);
      await accounts.putUser(ann);
      await accounts.putToken(token);
      await accounts.changeAccess(ann.id, { orgAdmin: true }, STAMP);
      expect(await accounts.getToken(token.id)).toEqual(token);
    });

    test('a refused changeAccess logs nothing and keeps sessions and tokens', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { orgAdmin: true });
      const token = makeToken(1, ann.id);
      await accounts.putUser(ann);
      await accounts.putSession(makeSession(1, ann.id));
      await accounts.putToken(token);
      expect(await accounts.changeAccess(ann.id, { disabled: true }, STAMP)).toEqual({ outcome: 'last-admin' });
      expect(await accounts.listOrgLog()).toEqual([]);
      expect(await accounts.getSession('hash-session-1')).not.toBeNull();
      expect(await accounts.getToken(token.id)).toEqual(token);
    });

    test('a failed history write leaves the access change unapplied', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      await accounts.putSession(makeSession(1, ann.id));
      const token = makeToken(1, ann.id);
      await accounts.putToken(token);
      await env.breakHistory();
      await expect(accounts.changeAccess(ann.id, { orgAdmin: true, disabled: true }, STAMP)).rejects.toThrow();
      expect(await accounts.getUser(ann.id)).toEqual(ann);
      expect(await accounts.getSession('hash-session-1')).not.toBeNull();
      expect(await accounts.getToken(token.id)).toEqual(token);
      expect(await accounts.listOrgLog()).toEqual([]);
    });

    test('changeAccess keeps a login recorded after the caller read the user', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      await accounts.recordLogin(ann.id, login);
      await accounts.changeAccess(ann.id, { orgAdmin: true }, STAMP);
      expect(await accounts.getUser(ann.id)).toEqual({ ...ann, ...login, orgAdmin: true });
    });

    test('changeAccess reports a missing user and creates nothing', async () => {
      const { accounts } = await open();
      expect(await accounts.changeAccess('u-nobody', { orgAdmin: true }, STAMP)).toEqual({ outcome: 'missing' });
      expect(await accounts.listUsers()).toEqual([]);
    });

    test.each([
      ['unflagging', { orgAdmin: false }],
      ['disabling', { disabled: true }],
      ['unflagging and disabling', { orgAdmin: false, disabled: true }],
    ] as const)('changeAccess refuses %s the last admin, and writes nothing', async (_, patch) => {
      const { accounts } = await open();
      const ann = makeUser(1, { orgAdmin: true });
      await accounts.putUser(ann);
      await accounts.putUser(makeUser(2, { orgAdmin: true, disabled: true }));
      expect(await accounts.changeAccess(ann.id, patch, STAMP)).toEqual({ outcome: 'last-admin' });
      expect(await accounts.getUser(ann.id)).toEqual(ann);
    });

    test('changeAccess lets an admin go while another can still administer, and leaves other users alone', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { orgAdmin: true });
      const off = makeUser(2, { orgAdmin: true, disabled: true });
      const bob = makeUser(3, { orgAdmin: true });
      for (const user of [ann, off, bob]) await accounts.putUser(user);
      expect(await accounts.changeAccess(ann.id, { orgAdmin: false }, STAMP)).toMatchObject({ outcome: 'applied' });
      // Neither of these takes away someone who can administer.
      expect(await accounts.changeAccess(off.id, { orgAdmin: false }, STAMP)).toMatchObject({ outcome: 'applied' });
      expect(await accounts.changeAccess(bob.id, { orgAdmin: true, disabled: false }, STAMP)).toMatchObject({
        outcome: 'applied',
      });
      expect(await accounts.countAdmins()).toBe(1);
    });

    test('changeAccess lets a disabled admin come back', async () => {
      const { accounts } = await open();
      const off = makeUser(1, { orgAdmin: true, disabled: true });
      await accounts.putUser(off);
      await accounts.changeAccess(off.id, { disabled: false }, STAMP);
      expect(await accounts.countAdmins()).toBe(1);
    });

    test.each([
      ['unflaggings', { orgAdmin: false }, { orgAdmin: false }],
      ['disablings', { disabled: true }, { disabled: true }],
      ['an unflagging and a disabling', { orgAdmin: false }, { disabled: true }],
    ] as const)('two concurrent %s of the last two admins leave one', async (_, first, second) => {
      const { accounts } = await open();
      const ann = makeUser(1, { orgAdmin: true });
      const bob = makeUser(2, { orgAdmin: true });
      await accounts.putUser(ann);
      await accounts.putUser(bob);
      const results = await Promise.all([
        accounts.changeAccess(ann.id, first, STAMP),
        accounts.changeAccess(bob.id, second, STAMP),
      ]);
      expect(results.map((r) => r.outcome).sort()).toEqual(['applied', 'last-admin']);
      expect(await accounts.countAdmins()).toBe(1);
    });

    test('orgAdmin survives put and reopen', async () => {
      const backend = await open();
      const ann = makeUser(1, { orgAdmin: true });
      const bob = makeUser(2);
      await backend.accounts.putUser(ann);
      await backend.accounts.putUser(bob);
      const { accounts } = await reopen(backend);
      expect(await accounts.getUser(ann.id)).toEqual(ann);
      expect(await accounts.getUser(bob.id)).toEqual(bob);
      expect((await accounts.getUser(bob.id))?.orgAdmin).toBeUndefined();
    });

    test('the last organisation admin can’t be unflagged or disabled, and the flag is logged', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { orgAdmin: true });
      const bob = makeUser(2, { orgAdmin: true });
      await accounts.putUser(ann);
      expect(await accounts.changeAccess(ann.id, { orgAdmin: false }, STAMP)).toEqual({ outcome: 'last-admin' });
      expect(await accounts.changeAccess(ann.id, { disabled: true }, STAMP)).toEqual({ outcome: 'last-admin' });
      expect(await accounts.listOrgLog()).toEqual([]);
      await accounts.putUser(bob);
      expect(await accounts.changeAccess(ann.id, { orgAdmin: false }, STAMP)).toMatchObject({ outcome: 'applied' });
      expect(await accounts.getUser(ann.id)).toEqual({ ...ann, orgAdmin: false });
      expect(await accounts.changeAccess(ann.id, { orgAdmin: true }, STAMP)).toMatchObject({ outcome: 'applied' });
      expect((await accounts.listOrgLog()).map((e) => ('change' in e.event ? e.event.change : null))).toEqual([
        'orgAdmin on -> off',
        'orgAdmin off -> on',
      ]);
    });

    test('promoteFirstAdmin sets the flag only while no orgAdmin can administer', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      const bob = makeUser(2);
      await accounts.putUser(ann);
      await accounts.putUser(bob);
      await accounts.putUser(makeUser(3, { orgAdmin: true, disabled: true }));
      expect(await accounts.promoteFirstAdmin(ann.id)).toMatchObject({ orgAdmin: true });
      expect(await accounts.promoteFirstAdmin(bob.id)).toBeNull();
      expect((await accounts.getUser(bob.id))?.orgAdmin).toBeUndefined();
    });

    test('markMigrated writes once', async () => {
      const backend = await open();
      const ann = makeUser(1);
      await backend.accounts.putUser(ann);
      const first = await backend.accounts.markMigrated(ann.id, true, STAMP);
      expect(first).toEqual({ ...ann, orgAdmin: true });
      const second = await backend.accounts.markMigrated(ann.id, false, { ...STAMP, at: '2026-11-08T00:00:00.000Z' });
      expect(second).toEqual({ ...ann, orgAdmin: true });
      const { accounts } = await reopen(backend);
      expect(await accounts.getUser(ann.id)).toEqual({ ...ann, orgAdmin: true });
      const lines = await accounts.listOrgLog();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        seq: 1,
        at: AT,
        actor: ADMIN,
        event: { type: 'account.change', userId: ann.id },
      });
      expect(changeLines(lines)[0]?.[1]).toMatch(/^migrated: /);
    });

    test('markMigrated records a false flag too, and a missing user gives null', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      expect(await accounts.markMigrated(ann.id, false, STAMP)).toEqual({ ...ann, orgAdmin: false });
      expect(await accounts.markMigrated('u-nobody', true, STAMP)).toBeNull();
      expect(await accounts.listUsers()).toEqual([{ ...ann, orgAdmin: false }]);
    });

    test('exportAll and importAll carry the flag', async () => {
      const first = await open();
      await first.accounts.putUser(makeUser(1, { orgAdmin: true }));
      await first.accounts.putUser(makeUser(2, { orgAdmin: false }));
      await first.accounts.putUser(makeUser(3));
      const data = await first.accounts.exportAll();
      await first.close();
      opened.pop();
      await env.cleanup();
      env = await makeBackend();
      const { accounts } = await open();
      await accounts.importAll(data);
      const users = (await accounts.exportAll()).users;
      expect(users.map((u) => u.orgAdmin).sort()).toEqual([false, true, undefined]);
    });

    test('findUserByEmail matches without regard to case, and putUser refuses a taken e-mail', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { email: 'ann@example.test' });
      await accounts.putUser(ann);
      expect(await accounts.findUserByEmail('ANN@example.test')).toEqual(ann);
      expect(await accounts.findUserByEmail('  ann@Example.test ')).toEqual(ann);
      expect(await accounts.findUserByEmail('bob@example.test')).toBeNull();
      await expect(accounts.putUser(makeUser(2, { email: 'Ann@example.test' }))).rejects.toBeInstanceOf(
        EmailInUseError,
      );
      expect(await accounts.getUser(makeUser(2).id)).toBeNull();
      // The same user may be stored again, and changing the address frees the old one.
      await accounts.putUser({ ...ann, email: 'ann2@example.test' });
      expect(await accounts.findUserByEmail('ann@example.test')).toBeNull();
      await accounts.putUser(makeUser(2, { email: 'ann@example.test' }));
      await accounts.putUser(makeUser(3, { email: null }));
      await accounts.putUser(makeUser(4, { email: null }));
      expect(await accounts.listUsers()).toHaveLength(4);
    });

    test('recordLogin refuses an address another account holds, and leaves the account unchanged', async () => {
      const { accounts } = await open();
      const a = makeUser(1, { email: 'a@x.test' });
      const b = makeUser(2, { email: 'b@x.test' });
      await accounts.putUser(a);
      await accounts.putUser(b);
      await expect(
        accounts.recordLogin(b.id, { email: 'A@x.test', name: 'Bee', lastLoginAt: '2026-11-10T09:00:00.000Z' }),
      ).rejects.toBeInstanceOf(EmailInUseError);
      expect(await accounts.getUser(b.id)).toEqual(b);
      expect((await accounts.findUserByEmail('b@x.test'))?.id).toBe(b.id);
      // A free address is taken over, and the old one is freed.
      await accounts.recordLogin(b.id, { email: 'B2@x.test', name: 'Bee', lastLoginAt: '2026-11-10T09:00:00.000Z' });
      expect((await accounts.findUserByEmail('b2@x.test'))?.id).toBe(b.id);
      expect(await accounts.findUserByEmail('b@x.test')).toBeNull();
    });

    test('setPassword round trips the hash and the must-change flag over a reopen', async () => {
      const first = await open();
      const ann = makeUser(1);
      await first.accounts.putUser(ann);
      expect(await first.accounts.setPassword('u-nobody', 'h', false)).toBeNull();
      const stored = await first.accounts.setPassword(ann.id, 'hash-1', true);
      expect(stored).toEqual({ ...ann, passwordHash: 'hash-1', mustChangePassword: true });
      const { accounts } = await reopen(first);
      expect(await accounts.getUser(ann.id)).toEqual({ ...ann, passwordHash: 'hash-1', mustChangePassword: true });
      await accounts.setPassword(ann.id, 'hash-2', false);
      expect((await accounts.getUser(ann.id))?.mustChangePassword).toBe(false);
    });

    test('setKind logs the change, writes nothing when nothing changes, and refuses an organisation admin', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      const sam = makeUser(2, { orgAdmin: true });
      await accounts.putUser(ann);
      await accounts.putUser(sam);
      const done = await accounts.setKind(ann.id, 'viewer', STAMP);
      expect(done).toEqual({ outcome: 'applied', user: { ...ann, kind: 'viewer' } });
      expect((await accounts.getUser(ann.id))?.kind).toBe('viewer');
      expect(await events(accounts)).toEqual([
        { type: 'account.change', userId: ann.id, change: 'kind member -> viewer' },
      ]);
      await accounts.setKind(ann.id, 'viewer', STAMP);
      expect(await accounts.listOrgLog()).toHaveLength(1);
      expect(await accounts.setKind(sam.id, 'viewer', STAMP)).toEqual({ outcome: 'superadmin-viewer' });
      expect(await accounts.setKind('u-nobody', 'member', STAMP)).toEqual({ outcome: 'missing' });
      expect(await accounts.listOrgLog()).toHaveLength(1);
    });

    test('changeAccess refuses to make a viewer-kind account an organisation admin, and logs nothing', async () => {
      const { accounts } = await open();
      const ann = makeUser(1, { kind: 'viewer' });
      await accounts.putUser(ann);
      expect(await accounts.changeAccess(ann.id, { orgAdmin: true }, STAMP)).toEqual({
        outcome: 'superadmin-viewer',
      });
      expect(await accounts.getUser(ann.id)).toEqual(ann);
      expect(await accounts.listOrgLog()).toEqual([]);
      // Other changes to a viewer still go through, and a member can be promoted.
      expect((await accounts.changeAccess(ann.id, { disabled: true }, STAMP)).outcome).toBe('applied');
      const bob = makeUser(2);
      await accounts.putUser(bob);
      expect((await accounts.changeAccess(bob.id, { orgAdmin: true }, STAMP)).outcome).toBe('applied');
    });

    test('accounts that share an e-mail from before it was unique open; the earliest is the one found', async () => {
      const first = await open();
      const early = makeUser(1, { email: 'a@x.test', createdAt: '2026-01-01T00:00:00.000Z' });
      const late = makeUser(2, { email: 'A@x.test', createdAt: '2026-02-01T00:00:00.000Z' });
      await first.accounts.importAll({
        users: [late, early],
        tokens: [],
        orgLog: [],
        policies: DEFAULT_POLICIES,
        views: [],
      });
      const { accounts } = await reopen(first);
      expect((await accounts.findUserByEmail('a@X.test'))?.id).toBe(early.id);
      expect((await accounts.getUser(late.id))?.email).toBe('A@x.test');
      // The later account can still sign in and be changed without clashing; new writes still refuse the address.
      expect(
        await accounts.recordLogin(late.id, { email: late.email, name: 'Late', lastLoginAt: late.lastLoginAt }),
      ).not.toBeNull();
      expect((await accounts.findUserByEmail('a@x.test'))?.id).toBe(early.id);
      // Storing either of them again with its address unchanged (a role or disabled edit) never throws.
      await accounts.putUser({ ...early, role: 'editor' });
      await accounts.putUser({ ...late, disabled: true });
      expect((await accounts.getUser(early.id))?.role).toBe('editor');
      expect((await accounts.getUser(late.id))?.disabled).toBe(true);
      expect((await accounts.findUserByEmail('a@x.test'))?.id).toBe(early.id);
      // A stored account changing to a taken address is still refused.
      const other = makeUser(4, { email: 'other@x.test' });
      await accounts.putUser(other);
      await expect(accounts.putUser({ ...other, email: 'A@x.test' })).rejects.toBeInstanceOf(EmailInUseError);
      await expect(accounts.putUser(makeUser(3, { email: 'a@x.test' }))).rejects.toBeInstanceOf(EmailInUseError);
    });

    test('exportAll and importAll carry the kind, the password hash and the must-change flag', async () => {
      const first = await open();
      await first.accounts.putUser(makeUser(1, { kind: 'viewer', passwordHash: 'h1', mustChangePassword: true }));
      await first.accounts.putUser(makeUser(2));
      const data = await first.accounts.exportAll();
      await first.close();
      opened.pop();
      await env.cleanup();
      env = await makeBackend();
      const { accounts } = await open();
      await accounts.importAll(data);
      expect(await accounts.exportAll()).toEqual(data);
      const ann = await accounts.getUser(makeUser(1).id);
      expect(ann).toMatchObject({ kind: 'viewer', passwordHash: 'h1', mustChangePassword: true });
      expect((await accounts.findUserByEmail('USER1@example.com'))?.id).toBe(makeUser(1).id);
    });

    test('sessions round trip and delete one by one', async () => {
      const { accounts } = await open();
      const one = makeSession(1, 'u-a');
      await accounts.putSession(one);
      await accounts.putSession(makeSession(2, 'u-a'));
      expect(await accounts.getSession(one.hash)).toEqual(one);
      expect(await accounts.getSession('hash-nothing')).toBeNull();
      await accounts.deleteSession(one.hash);
      expect(await accounts.getSession(one.hash)).toBeNull();
      expect(await accounts.getSession('hash-session-2')).not.toBeNull();
      await accounts.deleteSession(one.hash); // already gone: no error
    });

    test('deleteSessionsFor removes only that user’s sessions', async () => {
      const { accounts } = await open();
      await accounts.putSession(makeSession(1, 'u-a'));
      await accounts.putSession(makeSession(2, 'u-a'));
      await accounts.putSession(makeSession(3, 'u-b'));
      await accounts.deleteSessionsFor('u-a');
      expect(await accounts.getSession('hash-session-1')).toBeNull();
      expect(await accounts.getSession('hash-session-2')).toBeNull();
      expect(await accounts.getSession('hash-session-3')).not.toBeNull();
    });

    test('touchSession moves the expiry of a session that exists', async () => {
      const backend = await open();
      const one = makeSession(1, 'u-a');
      await backend.accounts.putSession(one);
      await backend.accounts.putSession(makeSession(2, 'u-a'));
      const expiresAt = '2026-12-30T09:49:29.000Z';
      await backend.accounts.touchSession(one.hash, expiresAt);
      const reopened = (await reopen(backend)).accounts;
      expect(await reopened.getSession(one.hash)).toEqual({ ...one, expiresAt });
      expect(await reopened.getSession('hash-session-2')).toEqual(makeSession(2, 'u-a'));
    });

    test('touchSession does not recreate a deleted session', async () => {
      const { accounts } = await open();
      const one = makeSession(1, 'u-a');
      await accounts.putSession(one);
      await accounts.deleteSession(one.hash);
      await accounts.touchSession(one.hash, '2026-12-30T09:49:29.000Z');
      expect(await accounts.getSession(one.hash)).toBeNull();
      await accounts.putSession(makeSession(2, 'u-b'));
      await accounts.deleteSessionsFor('u-b');
      await accounts.touchSession('hash-session-2', '2026-12-30T09:49:29.000Z');
      expect(await accounts.getSession('hash-session-2')).toBeNull();
    });

    test('tokens round trip; getTokenByHash finds only the matching hash', async () => {
      const { accounts } = await open();
      const one = makeToken(1, 'u-a');
      const two = makeToken(2, 'u-a');
      await accounts.putToken(two);
      await accounts.putToken(one);
      expect(await accounts.getTokenByHash(one.hash)).toEqual(one);
      expect(await accounts.getTokenByHash(two.hash)).toEqual(two);
      expect(await accounts.getTokenByHash('hash-token-3')).toBeNull();
      expect(await accounts.getTokenByHash(`${one.hash}x`)).toBeNull();
    });

    test('putToken replaces by id (use and revoke), and refuses a hash held by another token', async () => {
      const { accounts } = await open();
      const one = makeToken(1, 'u-a');
      await accounts.putToken(one);
      const used = { ...one, lastUsedAt: '2026-10-31T06:47:24.536Z', revokedAt: '2026-10-31T07:02:12.529Z' };
      await accounts.putToken(used);
      expect(await accounts.getTokenByHash(one.hash)).toEqual(used);
      await expect(accounts.putToken(makeToken(2, 'u-a', { hash: one.hash }))).rejects.toThrow(/already exists/);
    });

    test('getToken finds a token by id', async () => {
      const { accounts } = await open();
      const one = makeToken(1, 'u-a');
      await accounts.putToken(one);
      expect(await accounts.getToken(one.id)).toEqual(one);
      expect(await accounts.getToken('t-nobody')).toBeNull();
    });

    test('touchToken moves only lastUsedAt, and creates nothing', async () => {
      const { accounts } = await open();
      const one = makeToken(1, 'u-a');
      await accounts.putToken(one);
      const revoked = { ...one, revokedAt: '2026-10-31T07:02:12.529Z' };
      await accounts.putToken(revoked);
      await accounts.touchToken(one.id, '2026-10-31T07:17:00.522Z');
      expect(await accounts.getTokenByHash(one.hash)).toEqual({ ...revoked, lastUsedAt: '2026-10-31T07:17:00.522Z' });
      await accounts.touchToken('t-nobody', '2026-10-31T07:17:00.522Z');
      expect(await accounts.getToken('t-nobody')).toBeNull();
    });

    test('listTokens returns one user’s tokens, oldest first', async () => {
      const { accounts } = await open();
      await accounts.putToken(makeToken(3, 'u-a'));
      await accounts.putToken(makeToken(1, 'u-a'));
      await accounts.putToken(makeToken(2, 'u-b'));
      expect((await accounts.listTokens('u-a')).map((t) => t.id)).toEqual(['t-1', 't-3']);
      expect(await accounts.listTokens('u-nobody')).toEqual([]);
    });

    test('appendOrgLog numbers lines 1, 2, 3 and listOrgLog gives them oldest first, filtered by time', async () => {
      const { accounts } = await open();
      const drafts = [makeOrgDraft(2, 'u-a'), makeOrgDraft(1, 'u-b'), makeOrgDraft(3, 'u-a')];
      const written: OrgLogEntry[] = [];
      for (const draft of drafts) written.push(await accounts.appendOrgLog(draft));
      expect(written.map((e) => e.seq)).toEqual([1, 2, 3]);
      const all = drafts.map((d, i) => ({ seq: i + 1, ...d }));
      expect(written).toEqual(all);
      expect(await accounts.listOrgLog()).toEqual(all);
      expect(await accounts.listOrgLog({ since: drafts[0]?.at })).toEqual([all[0], all[2]]);
      expect(await accounts.listOrgLog({ until: drafts[0]?.at })).toEqual([all[1]]);
      expect(await accounts.listOrgLog({ since: drafts[1]?.at, until: drafts[2]?.at })).toEqual([all[0], all[1]]);
    });

    test('policies are the defaults on a new store; writePolicies stores them with their line, over a reopen', async () => {
      const backend = await open();
      expect(await backend.accounts.readPolicies()).toEqual(DEFAULT_POLICIES);
      const next: Policies = { createCanvas: 'members', createBoard: 'canvasAdmins' };
      const line: OrgLogDraft = {
        at: AT,
        actor: ADMIN,
        event: { type: 'policy.set', policy: 'createCanvas', from: 'orgAdmins', to: 'members' },
      };
      await backend.accounts.writePolicies(next, line);
      expect(await backend.accounts.readPolicies()).toEqual(next);
      expect((await backend.accounts.listOrgLog()).at(-1)).toEqual({ seq: 1, ...line });
      const { accounts } = await reopen(backend);
      expect(await accounts.readPolicies()).toEqual(next);
      expect(await accounts.listOrgLog()).toEqual([{ seq: 1, ...line }]);
    });

    test('a failed log write leaves the policies as they were', async () => {
      const { accounts } = await open();
      await env.breakHistory();
      await expect(
        accounts.writePolicies(
          { createCanvas: 'members', createBoard: 'members' },
          {
            at: AT,
            actor: ADMIN,
            event: { type: 'policy.set', policy: 'createCanvas', from: 'orgAdmins', to: 'members' },
          },
        ),
      ).rejects.toThrow();
      expect(await accounts.readPolicies()).toEqual(DEFAULT_POLICIES);
    });

    test('putUser writes its log lines with the user, and a refused user writes none', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      const line: OrgLogDraft = {
        at: AT,
        actor: ADMIN,
        event: { type: 'account.create', userId: ann.id, email: ann.email, name: ann.name, kind: 'member' },
      };
      await accounts.putUser(ann, [line]);
      expect(await accounts.listOrgLog()).toEqual([{ seq: 1, ...line }]);
      await expect(accounts.putUser({ ...ann, id: 'u-impostor' }, [line])).rejects.toThrow(/already exists/);
      expect(await accounts.listOrgLog()).toHaveLength(1);
    });

    test('setPassword writes its line with the change, and a missing user writes none', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      const line: OrgLogDraft = {
        at: AT,
        actor: ADMIN,
        event: { type: 'account.password', userId: ann.id, by: 'admin' },
      };
      await accounts.setPassword(ann.id, 'hash-1', true, line);
      expect(await accounts.setPassword('u-nobody', 'hash-2', true, line)).toBeNull();
      expect(await accounts.listOrgLog()).toEqual([{ seq: 1, ...line }]);
    });

    test('promoteFirstAdmin writes its lines only when it promotes', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      const bob = makeUser(2);
      await accounts.putUser(ann);
      await accounts.putUser(bob);
      const line = (userId: string): OrgLogDraft => ({
        at: AT,
        actor: ADMIN,
        event: { type: 'account.change', userId, change: 'orgAdmin off -> on' },
      });
      expect(await accounts.promoteFirstAdmin(ann.id, [line(ann.id)])).toMatchObject({ orgAdmin: true });
      expect(await accounts.promoteFirstAdmin(bob.id, [line(bob.id)])).toBeNull();
      expect(await accounts.listOrgLog()).toEqual([{ seq: 1, ...line(ann.id) }]);
    });

    test('a stored superadmin reads back as orgAdmin', async () => {
      const backend = await open();
      const ann = makeUser(1);
      await backend.accounts.putUser({ ...ann, superadmin: true } as User);
      const { accounts } = await reopen(backend);
      expect(await accounts.getUser(ann.id)).toEqual({ ...ann, orgAdmin: true });
      expect(await accounts.countAdmins()).toBe(1);
    });

    test('a store with role-change lines opens with them as legacy events, in order, and a second open adds none', async () => {
      const changes = [makeRoleChange(1, 'u-a'), makeRoleChange(2, 'u-b'), makeRoleChange(3, 'u-a')];
      await env.seedLegacy(changes);
      const backend = await open();
      const expected: OrgLogEntry[] = changes.map((c, i) => ({
        seq: i + 1,
        at: c.at,
        actor: { kind: 'person', personId: c.by },
        event: { type: 'legacy', userId: c.userId, change: c.change },
      }));
      expect(await backend.accounts.listOrgLog()).toEqual(expected);
      const second = await reopen(backend);
      expect(await second.accounts.listOrgLog()).toEqual(expected);
      await second.accounts.appendOrgLog(makeOrgDraft(4, 'u-c'));
      const third = await reopen(second);
      expect((await third.accounts.listOrgLog()).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    });

    test('a legacy line keeps a person actor only for a user id; a bootstrap, migration or sign-in writer is an agent', async () => {
      const by = ['u-admin', 'bootstrap', 'migration', 'sign-in'];
      const changes = by.map((b, i) => ({ ...makeRoleChange(i + 1, 'u-a'), by: b }));
      await env.seedLegacy(changes);
      const backend = await open();
      expect((await backend.accounts.listOrgLog()).map((e) => e.actor)).toEqual([
        { kind: 'person', personId: 'u-admin' },
        { kind: 'agent', agentId: 'bootstrap', initiative: 'self' },
        { kind: 'agent', agentId: 'migration', initiative: 'self' },
        { kind: 'agent', agentId: 'sign-in', initiative: 'self' },
      ]);
    });

    test('setKind writes exactly one account.change line', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      await accounts.putUser(ann);
      await accounts.setKind(ann.id, 'viewer', STAMP);
      expect(await accounts.listOrgLog()).toEqual([
        {
          seq: 1,
          at: AT,
          actor: ADMIN,
          event: { type: 'account.change', userId: ann.id, change: 'kind member -> viewer' },
        },
      ]);
    });

    test('accounts survive a reopen', async () => {
      const first = await open();
      const ann = makeUser(1, { role: 'admin', orgAdmin: true });
      await first.accounts.putUser(ann);
      await first.accounts.putToken(makeToken(1, ann.id));
      await first.accounts.putSession(makeSession(1, ann.id));
      await first.accounts.appendOrgLog(makeOrgDraft(1, ann.id));
      const { accounts } = await reopen(first);
      expect(await accounts.getUser(ann.id)).toEqual(ann);
      expect(await accounts.getTokenByHash('hash-token-1')).toEqual(makeToken(1, ann.id));
      expect(await accounts.getSession('hash-session-1')).toEqual(makeSession(1, ann.id));
      expect(await accounts.listOrgLog()).toEqual([{ seq: 1, ...makeOrgDraft(1, ann.id) }]);
    });

    test('concurrent writes are all kept', async () => {
      const first = await open();
      const users = Array.from({ length: 12 }, (_, i) => makeUser(i));
      await Promise.all([
        ...users.map((u) => first.accounts.putUser(u)),
        ...users.map((u, i) => first.accounts.putToken(makeToken(i % 9, u.id, { id: `t-${i}`, hash: `h-${i}` }))),
        ...users.map((u, i) => first.accounts.appendOrgLog(makeOrgDraft(i % 9, u.id))),
      ]);
      const { accounts } = await reopen(first);
      expect(await accounts.listUsers()).toHaveLength(12);
      expect((await accounts.exportAll()).tokens).toHaveLength(12);
      const log = await accounts.listOrgLog();
      expect(log).toHaveLength(12);
      expect(log.map((e) => e.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    });

    test('exportAll leaves sessions out and importAll restores the rest into empty storage', async () => {
      const first = await open();
      const ann = makeUser(1, { role: 'admin', orgAdmin: true });
      await first.accounts.putUser(ann);
      await first.accounts.putUser(makeUser(2));
      await first.accounts.putToken(makeToken(1, ann.id));
      await first.accounts.putSession(makeSession(1, ann.id));
      await first.accounts.appendOrgLog(makeOrgDraft(1, ann.id));
      await first.accounts.writePolicies({ createCanvas: 'members', createBoard: 'members' }, makeOrgDraft(2, ann.id));
      const data = await first.accounts.exportAll();
      expect(data.users).toHaveLength(2);
      expect(data.tokens).toEqual([makeToken(1, ann.id)]);
      expect(data.orgLog).toEqual([
        { seq: 1, ...makeOrgDraft(1, ann.id) },
        { seq: 2, ...makeOrgDraft(2, ann.id) },
      ]);
      expect(data.policies).toEqual({ createCanvas: 'members', createBoard: 'members' });
      expect(data).not.toHaveProperty('sessions');
      await first.close();
      opened.pop();
      await env.cleanup();

      env = await makeBackend();
      const { accounts } = await open();
      await accounts.importAll(data);
      expect(await accounts.exportAll()).toEqual(data);
      expect(await accounts.getSession('hash-session-1')).toBeNull();
      await expect(accounts.importAll(data)).rejects.toThrow(/already/);
    });

    test('a failed importAll leaves nothing behind', async () => {
      const { accounts } = await open();
      const ann = makeUser(1);
      // The second token repeats the first one's hash, so the import cannot complete.
      const data = {
        users: [ann],
        tokens: [makeToken(1, ann.id), makeToken(2, ann.id, { hash: 'hash-token-1' })],
        orgLog: [{ seq: 1, ...makeOrgDraft(1, ann.id) }],
        policies: DEFAULT_POLICIES,
        views: [makePersonalView(1, ann.id)],
      };
      await expect(accounts.importAll(data)).rejects.toThrow();
      expect(await accounts.exportAll()).toEqual({
        users: [],
        tokens: [],
        orgLog: [],
        policies: DEFAULT_POLICIES,
        views: [],
        trackers: [],
        templates: [],
      });
    });

    describe('tracker connections', () => {
      test('put, get, list and replace by board id, each with its log line', async () => {
        const { accounts } = await open();
        const b2 = makeConnection('b2');
        const b1 = makeConnection('b1');
        await accounts.putTrackerConnection(b2, trackerLine(b2));
        await accounts.putTrackerConnection(b1, trackerLine(b1));
        expect(await accounts.getTrackerConnection('b1')).toEqual(b1);
        expect(await accounts.getTrackerConnection('nope')).toBeNull();
        expect((await accounts.listTrackerConnections()).map((c) => c.boardId)).toEqual(['b1', 'b2']);
        const moved = makeConnection('b1', { target: 'acme/api', updatedAt: '2026-11-14T10:00:00.000Z' });
        await accounts.putTrackerConnection(moved, trackerLine(moved, 'kept'));
        expect(await accounts.getTrackerConnection('b1')).toEqual(moved);
        const lines = (await accounts.listOrgLog()).map((e) => e.event);
        expect(lines).toEqual([trackerLine(b2).event, trackerLine(b1).event, trackerLine(moved, 'kept').event]);
        // The secret is never in a log line.
        expect(JSON.stringify(lines)).not.toContain('secret_');
      });

      test('delete answers whether it removed one, and logs only then', async () => {
        const { accounts } = await open();
        const c = makeConnection('b1');
        await accounts.putTrackerConnection(c, trackerLine(c));
        const line: OrgLogDraft = { at: c.updatedAt, actor: ADMIN, event: { type: 'tracker.remove', boardId: 'b1' } };
        expect(await accounts.deleteTrackerConnection('b1', line)).toBe(true);
        expect(await accounts.deleteTrackerConnection('b1', line)).toBe(false);
        expect(await accounts.getTrackerConnection('b1')).toBeNull();
        expect((await events(accounts)).map((e) => e.type)).toEqual(['tracker.set', 'tracker.remove']);
      });

      test('a failed log line leaves the connection unchanged', async () => {
        const { accounts } = await open();
        const c = makeConnection('b1');
        await env.breakHistory();
        await expect(accounts.putTrackerConnection(c, trackerLine(c))).rejects.toThrow();
        expect(await accounts.getTrackerConnection('b1')).toBeNull();
      });

      test('connections survive reopen and travel with exportAll and importAll', async () => {
        const first = await open();
        await first.accounts.putUser(makeUser(1));
        const c = makeConnection('b1');
        await first.accounts.putTrackerConnection(c, trackerLine(c));
        const { accounts } = await reopen(first);
        expect(await accounts.getTrackerConnection('b1')).toEqual(c);
        const data = await accounts.exportAll();
        expect(data.trackers).toEqual([c]);
        await opened.pop()?.close();
        await env.cleanup();

        env = await makeBackend();
        const fresh = await open();
        await fresh.accounts.importAll(data);
        expect(await fresh.accounts.getTrackerConnection('b1')).toEqual(c);
        expect(await fresh.accounts.exportAll()).toEqual(data);
      });
    });

    describe('board templates', () => {
      test('put, get and list by name, case-insensitively, ties by id', async () => {
        const { accounts } = await open();
        const b = makeTemplate('b', { name: 'banana' });
        const a = makeTemplate('a', { name: 'Cherry' });
        const c = makeTemplate('c', { name: 'Apple' });
        const d = makeTemplate('d', { name: 'apple' });
        for (const t of [b, a, d, c]) await accounts.putTemplate(t, templateLine(t));
        expect(await accounts.getTemplate('b')).toEqual(b);
        expect(await accounts.getTemplate('nope')).toBeNull();
        expect((await accounts.listTemplates()).map((t) => t.id)).toEqual(['c', 'd', 'b', 'a']);
      });

      test('put again replaces it and writes a second template.set line', async () => {
        const { accounts } = await open();
        const v1 = makeTemplate('t1');
        await accounts.putTemplate(v1, templateLine(v1));
        const v2 = makeTemplate('t1', { version: 2, name: 'Renamed' });
        await accounts.putTemplate(v2, templateLine(v2));
        expect(await accounts.getTemplate('t1')).toEqual(v2);
        expect(await accounts.listTemplates()).toEqual([v2]);
        expect((await accounts.listOrgLog()).map((e) => e.event)).toEqual([
          templateLine(v1).event,
          templateLine(v2).event,
        ]);
      });

      test('builtIn is never kept or returned', async () => {
        const { accounts } = await open();
        const t = { ...makeTemplate('t1'), builtIn: true } as BoardTemplate;
        await accounts.putTemplate(t, templateLine(t));
        expect(await accounts.getTemplate('t1')).toEqual(makeTemplate('t1'));
        expect((await accounts.exportAll()).templates?.[0]).not.toHaveProperty('builtIn');
      });

      test('delete answers whether it removed one, and logs only then', async () => {
        const { accounts } = await open();
        const t = makeTemplate('t1');
        await accounts.putTemplate(t, templateLine(t));
        const line: OrgLogDraft = {
          at: AT,
          actor: ADMIN,
          event: { type: 'template.remove', templateId: 't1', name: t.name },
        };
        expect(await accounts.deleteTemplate('t1', line)).toBe(true);
        expect(await accounts.deleteTemplate('t1', line)).toBe(false);
        expect(await accounts.getTemplate('t1')).toBeNull();
        expect((await events(accounts)).map((e) => e.type)).toEqual(['template.set', 'template.remove']);
      });

      test('a failed log line leaves the template unchanged', async () => {
        const { accounts } = await open();
        const t = makeTemplate('t1');
        await env.breakHistory();
        await expect(accounts.putTemplate(t, templateLine(t))).rejects.toThrow();
        expect(await accounts.getTemplate('t1')).toBeNull();
      });

      test('templates survive reopen and travel with exportAll and importAll', async () => {
        const first = await open();
        await first.accounts.putUser(makeUser(1));
        const t = makeTemplate('t1');
        await first.accounts.putTemplate(t, templateLine(t));
        const { accounts } = await reopen(first);
        expect(await accounts.getTemplate('t1')).toEqual(t);
        const data = await accounts.exportAll();
        expect(data.templates).toEqual([t]);
        await opened.pop()?.close();
        await env.cleanup();

        env = await makeBackend();
        const fresh = await open();
        await fresh.accounts.importAll(data);
        expect(await fresh.accounts.getTemplate('t1')).toEqual(t);
        expect(await fresh.accounts.exportAll()).toEqual(data);
      });
    });

    describe('personal view levels', () => {
      const lena = makeUser(7).id;
      const lvl = (n: number, level: PersonalView['level']) =>
        makePersonalView(n + 300, lena, { canvasId: 'lvl', level });

      test('a personal view keeps its level on every backend', async () => {
        const first = await open();
        const pinned = lvl(1, { kind: 'rollUp', depth: 2 });
        const boards = lvl(2, { kind: 'boards' });
        const plain = makePersonalView(303, lena, { canvasId: 'lvl' });
        for (const v of [pinned, boards, plain]) await first.accounts.putView(v);
        const read = await first.accounts.listViews(lena, 'lvl');
        expect(read).toEqual([pinned, boards, plain]);
        expect(Object.hasOwn(read[2]!, 'level')).toBe(false);
        const { accounts } = await reopen(first);
        expect(await accounts.listViews(lena, 'lvl')).toEqual([pinned, boards, plain]);
        // Replacing it without a level removes the key.
        const { level: _gone, ...without } = pinned;
        await accounts.putView(without);
        const after = (await accounts.listViews(lena, 'lvl')).find((v) => v.id === pinned.id)!;
        expect(Object.hasOwn(after, 'level')).toBe(false);
        // exportAll and importAll carry it.
        const data = await accounts.exportAll();
        expect(data.views.find((v) => v.id === boards.id)?.level).toEqual({ kind: 'boards' });
      });
    });

    describe('personal views', () => {
      const ann = makeUser(1).id;
      const bob = makeUser(2).id;

      test('putView creates and replaces by owner and id', async () => {
        const { accounts } = await open();
        await accounts.putView(makePersonalView(1, ann));
        await accounts.putView(makePersonalView(1, bob, { name: 'Bob’s' }));
        const renamed = makePersonalView(1, ann, { name: 'Renamed', updatedAt: '2026-11-07T09:00:00.000Z' });
        await accounts.putView(renamed);
        expect(await accounts.listViews(ann, 'main')).toEqual([renamed]);
        expect((await accounts.listViews(bob, 'main')).map((v) => v.name)).toEqual(['Bob’s']);
      });

      test('listViews returns one owner’s views of one canvas, by id', async () => {
        const { accounts } = await open();
        await accounts.putView(makePersonalView(3, ann));
        await accounts.putView(makePersonalView(1, ann));
        await accounts.putView(makePersonalView(2, ann, { canvasId: 'ops' }));
        await accounts.putView(makePersonalView(4, bob));
        expect((await accounts.listViews(ann, 'main')).map((v) => v.id)).toEqual(['v-001', 'v-003']);
        expect((await accounts.listViews(ann, 'ops')).map((v) => v.id)).toEqual(['v-002']);
        expect(await accounts.listViews(ann, 'nowhere')).toEqual([]);
      });

      test('the 51st view of an owner on a canvas is refused and nothing is written', async () => {
        const { accounts } = await open();
        for (let n = 1; n <= MAX_PERSONAL_VIEWS; n++) await accounts.putView(makePersonalView(n, ann));
        await expect(accounts.putView(makePersonalView(51, ann))).rejects.toMatchObject({
          code: 'invalid',
          message: 'you keep at most 50 views per canvas',
        });
        const kept = await accounts.listViews(ann, 'main');
        expect(kept).toHaveLength(MAX_PERSONAL_VIEWS);
        expect(kept.map((v) => v.id)).not.toContain('v-051');
        // Replacing one of the 50 is not a 51st.
        await accounts.putView(makePersonalView(7, ann, { name: 'Still fine' }));
        expect((await accounts.listViews(ann, 'main')).find((v) => v.id === 'v-007')?.name).toBe('Still fine');
      });

      test('another canvas or owner has its own 50', async () => {
        const { accounts } = await open();
        for (let n = 1; n <= MAX_PERSONAL_VIEWS; n++) await accounts.putView(makePersonalView(n, ann));
        await accounts.putView(makePersonalView(51, ann, { canvasId: 'ops' }));
        await accounts.putView(makePersonalView(51, bob));
        expect(await accounts.listViews(ann, 'ops')).toHaveLength(1);
        expect(await accounts.listViews(bob, 'main')).toHaveLength(1);
      });

      test('a changed canvasId is refused', async () => {
        const { accounts } = await open();
        const view = makePersonalView(1, ann);
        await accounts.putView(view);
        await expect(accounts.putView({ ...view, canvasId: 'ops' })).rejects.toMatchObject({ code: 'conflict' });
        expect(await accounts.listViews(ann, 'main')).toEqual([view]);
        expect(await accounts.listViews(ann, 'ops')).toEqual([]);
      });

      test('deleteView answers whether it removed one', async () => {
        const { accounts } = await open();
        await accounts.putView(makePersonalView(1, ann));
        await accounts.putView(makePersonalView(1, bob));
        expect(await accounts.deleteView(ann, 'v-001')).toBe(true);
        expect(await accounts.deleteView(ann, 'v-001')).toBe(false);
        expect(await accounts.deleteView(ann, 'v-404')).toBe(false);
        expect(await accounts.listViews(ann, 'main')).toEqual([]);
        expect(await accounts.listViews(bob, 'main')).toHaveLength(1);
      });

      test('views survive reopen, with their filter and target intact', async () => {
        const first = await open();
        const view = makePersonalView(1, ann, {
          target: { kind: 'lane', boardId: 'b1', laneId: 'l1' },
          filter: { board: { boardId: 'b1', state: EMPTY_FILTER } },
        });
        await first.accounts.putView(view);
        const { accounts } = await reopen(first);
        expect(await accounts.listViews(ann, 'main')).toEqual([view]);
      });

      test('a view saved with a cluster filter before phase 3b reads without its cluster part (T6-a)', async () => {
        const first = await open();
        const board = { boardId: 'b1', state: EMPTY_FILTER };
        const legacy = (n: number, filter: unknown) =>
          makePersonalView(n, ann, { filter: filter as PersonalView['filter'] });
        await first.accounts.putView(legacy(1, { cluster: { mode: 'dim' } }));
        await first.accounts.putView(legacy(2, { board, cluster: { mode: 'hide' } }));
        const { accounts } = await reopen(first);
        expect((await accounts.listViews(ann, 'main')).map((v) => v.filter)).toEqual([null, { board }]);
      });

      test('exportAll and importAll carry views, by owner then id, and an export without views reads as none', async () => {
        const first = await open();
        await first.accounts.putUser(makeUser(1));
        await first.accounts.putUser(makeUser(2));
        await first.accounts.putView(makePersonalView(2, bob));
        await first.accounts.putView(makePersonalView(2, ann));
        await first.accounts.putView(makePersonalView(1, ann, { canvasId: 'ops' }));
        const data = await first.accounts.exportAll();
        const keys = data.views.map((v) => `${v.ownerId} ${v.id}`);
        expect(keys).toHaveLength(3);
        expect(keys).toEqual([...keys].sort());
        await first.close();
        opened.pop();
        await env.cleanup();

        env = await makeBackend();
        const { accounts } = await open();
        await accounts.importAll(data);
        expect(await accounts.exportAll()).toEqual(data);
        expect(await accounts.listViews(ann, 'main')).toHaveLength(1);
        await accounts.putView(makePersonalView(9, ann));
        expect(await accounts.listViews(ann, 'main')).toHaveLength(2);

        await opened.pop()?.close();
        await env.cleanup();
        env = await makeBackend();
        const bare = await open();
        const { views: _omitted, ...withoutViews } = data;
        await bare.accounts.importAll(withoutViews as typeof data);
        expect((await bare.accounts.exportAll()).views).toEqual([]);
      });
    });
  });
}
