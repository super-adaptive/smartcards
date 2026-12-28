import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOrgAdmin, LOCAL_ISSUER, type User } from '../../shared/accounts';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { bootstrapAdmin, NO_ADMIN_PASSWORD, NO_ONE_CAN_SIGN_IN } from './bootstrap';
import { verifyPassword } from './passwords';

const T = '2026-11-10T09:00:00.000Z';
let dir: string;
let store: BoardStore;
let printed: string[];
const print = (line: string) => printed.push(line);

const existing = (over: Partial<User> = {}): User => ({
  id: 'u-ann',
  issuer: 'https://login.example.com/tenant',
  subject: 'sub-ann',
  email: 'Ann@Example.com',
  name: 'Ann',
  role: 'viewer',
  disabled: false,
  createdAt: T,
  lastLoginAt: T,
  orgAdmin: false,
  ...over,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-bootstrap-'));
  store = await BoardStore.open(new FileBackend(dir), { now: () => T });
  printed = [];
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('bootstrapAdmin', () => {
  test('creates a local member admin with the password from the environment, and no must-change flag', async () => {
    await bootstrapAdmin(store, { admin: 'admin@example.com', password: 'a long password', oidc: false, print });
    const [user] = await store.accounts.listUsers();
    expect(user).toMatchObject({
      issuer: LOCAL_ISSUER,
      email: 'admin@example.com',
      kind: 'member',
      disabled: false,
      orgAdmin: true,
    });
    expect(user?.mustChangePassword).toBeUndefined();
    expect(await verifyPassword('a long password', user?.passwordHash)).toBe(true);
    // The password was given, so nothing is printed that holds it.
    expect(printed.join('\n')).not.toContain('a long password');
    const history = await store.accounts.listOrgLog();
    expect(history.map((h) => h.event.type)).toEqual(['account.create', 'account.change']);
  });

  test('without a password prints exactly one line with a generated 20-character one-time password', async () => {
    await bootstrapAdmin(store, { admin: 'admin@example.com', oidc: false, print });
    expect(printed).toHaveLength(1);
    const password = /: (\S{20})$/.exec(printed[0] as string)?.[1];
    expect(password).toHaveLength(20);
    expect(printed[0]).toContain('admin@example.com');
    const [user] = await store.accounts.listUsers();
    expect(user?.mustChangePassword).toBe(true);
    expect(isOrgAdmin(user as User)).toBe(true);
    expect(await verifyPassword(password as string, user?.passwordHash)).toBe(true);
  });

  test('a password from the environment that is too short stops the start', async () => {
    await expect(
      bootstrapAdmin(store, { admin: 'admin@example.com', password: 'short', oidc: false, print }),
    ).rejects.toThrow(/SMARTCARDS_ADMIN_PASSWORD/);
    expect(await store.accounts.listUsers()).toEqual([]);
  });

  test('promotes an existing account matched by e-mail in another case, with an organisation log line', async () => {
    await store.accounts.putUser(existing());
    await bootstrapAdmin(store, { admin: '  ann@EXAMPLE.com ', oidc: true, print });
    const users = await store.accounts.listUsers();
    expect(users).toHaveLength(1);
    expect(isOrgAdmin(users[0] as User)).toBe(true);
    expect(users[0]?.passwordHash).toBeUndefined();
    const history = await store.accounts.listOrgLog();
    expect(history).toEqual([
      expect.objectContaining({
        event: expect.objectContaining({ userId: 'u-ann', change: expect.stringContaining('orgAdmin') }),
      }),
    ]);
    expect(printed).toEqual([]);
  });

  test('never promotes a viewer account', async () => {
    await store.accounts.putUser(existing({ kind: 'viewer' }));
    await expect(bootstrapAdmin(store, { admin: 'ann@example.com', oidc: false, print })).rejects.toThrow(
      '--admin ann@example.com is a viewer account; make it a member first',
    );
    expect(isOrgAdmin((await store.accounts.getUser('u-ann')) as User)).toBe(false);
  });

  test('does nothing when a orgAdmin exists', async () => {
    await store.accounts.putUser(existing({ orgAdmin: true })); // an OIDC admin, so OIDC is on
    await bootstrapAdmin(store, { admin: 'someone@example.com', oidc: true, print });
    expect((await store.accounts.listUsers()).map((u) => u.id)).toEqual(['u-ann']);
    expect(await store.accounts.listOrgLog()).toEqual([]);
    expect(printed).toEqual([]);
  });

  test('refuses an empty store without --admin or OIDC', async () => {
    await expect(bootstrapAdmin(store, { oidc: false, print })).rejects.toThrow(NO_ONE_CAN_SIGN_IN);
    expect(NO_ONE_CAN_SIGN_IN).toBe('No one can sign in: start with --admin <email> or set SMARTCARDS_ADMIN');
  });

  test('an empty store with OIDC and no --admin starts: the first sign-in makes an account', async () => {
    await bootstrapAdmin(store, { oidc: true, print });
    expect(await store.accounts.listUsers()).toEqual([]);
  });

  test('with OIDC, an --admin that is a username and no account yet is left to the sign-in match', async () => {
    await bootstrapAdmin(store, { admin: 'ann', oidc: true, print });
    expect(await store.accounts.listUsers()).toEqual([]);
    await expect(bootstrapAdmin(store, { admin: 'ann', oidc: false, print })).rejects.toThrow(NO_ONE_CAN_SIGN_IN);
  });

  describe('without OIDC, an admin who can sign in with a password', () => {
    const local = (over: Partial<User> = {}) =>
      existing({ issuer: LOCAL_ISSUER, subject: 'ann@example.com', orgAdmin: true, ...over });

    test('none: one warning line at start, and the start goes on', async () => {
      await store.accounts.putUser(existing({ orgAdmin: true })); // an OIDC-only admin
      await bootstrapAdmin(store, { oidc: false, print });
      expect(printed).toEqual([NO_ADMIN_PASSWORD]);
      expect(NO_ADMIN_PASSWORD).toBe(
        'warning: no organisation admin can sign in with a password; set the OIDC variables or start with --admin <email> and SMARTCARDS_ADMIN_PASSWORD',
      );
    });

    test('an --admin naming an OIDC-only admin only warns, even with a password', async () => {
      await store.accounts.putUser(existing({ orgAdmin: true }));
      await bootstrapAdmin(store, { admin: 'ann@example.com', password: 'a long password', oidc: false, print });
      expect(printed).toEqual([NO_ADMIN_PASSWORD]);
      expect((await store.accounts.getUser('u-ann'))?.passwordHash).toBeUndefined();
    });

    test('--admin with the password sets it on a local admin that has none, and nothing is printed', async () => {
      await store.accounts.putUser(local());
      await bootstrapAdmin(store, { admin: 'ann@example.com', password: 'a long password', oidc: false, print });
      const ann = await store.accounts.getUser('u-ann');
      expect(await verifyPassword('a long password', ann?.passwordHash)).toBe(true);
      expect(ann?.mustChangePassword).toBeFalsy();
      expect(printed).toEqual([]);
    });

    test('a local account promoted at start gets the password too', async () => {
      await store.accounts.putUser(local({ orgAdmin: false }));
      await bootstrapAdmin(store, { admin: 'ann@example.com', password: 'a long password', oidc: false, print });
      const ann = (await store.accounts.getUser('u-ann')) as User;
      expect(isOrgAdmin(ann)).toBe(true);
      expect(await verifyPassword('a long password', ann.passwordHash)).toBe(true);
      expect(printed).toEqual([]);
    });

    test('a password already there is never replaced, and a member is never given one', async () => {
      const hash = await Bun.password.hash('the first password');
      await store.accounts.putUser(local({ passwordHash: hash }));
      await store.accounts.putUser(
        existing({ id: 'u-bob', issuer: LOCAL_ISSUER, subject: 'bob@example.com', email: 'bob@example.com' }),
      );
      await bootstrapAdmin(store, { admin: 'ann@example.com', password: 'a long password', oidc: false, print });
      await bootstrapAdmin(store, { admin: 'bob@example.com', password: 'a long password', oidc: false, print });
      expect((await store.accounts.getUser('u-ann'))?.passwordHash).toBe(hash);
      expect((await store.accounts.getUser('u-bob'))?.passwordHash).toBeUndefined();
      expect(printed).toEqual([]);
    });

    test('with OIDC on there is no warning', async () => {
      await store.accounts.putUser(existing({ orgAdmin: true }));
      await bootstrapAdmin(store, { oidc: true, print });
      expect(printed).toEqual([]);
    });
  });
});
