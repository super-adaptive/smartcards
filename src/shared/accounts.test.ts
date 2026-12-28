import { describe, expect, test } from 'vitest';
import {
  accountKindOf,
  describeChange,
  isOrgAdmin,
  normalEmail,
  parsePersonalView,
  parseUser,
  passwordProblem,
  publicUser,
} from './accounts';

const stage2 = {
  id: 'u1',
  issuer: 'https://idp.example',
  subject: 's1',
  email: null,
  name: 'Uma',
  role: 'editor',
  disabled: false,
  createdAt: '2026-11-01T09:00:00.000Z',
  lastLoginAt: '2026-11-01T09:00:00.000Z',
};

describe('parseUser', () => {
  test('reads a stage-2 user without the flag and refuses a non-boolean flag', () => {
    expect(parseUser(stage2)).toEqual(stage2);
    expect(parseUser({ ...stage2, orgAdmin: true }).orgAdmin).toBe(true);
    expect(parseUser({ ...stage2, orgAdmin: false }).orgAdmin).toBe(false);
    for (const orgAdmin of ['true', 1, null, {}]) {
      expect(() => parseUser({ ...stage2, orgAdmin })).toThrow('user has an invalid "orgAdmin"');
    }
  });

  test('reads a stored superadmin as orgAdmin, unless orgAdmin is there', () => {
    const read = parseUser({ ...stage2, superadmin: true });
    expect(read.orgAdmin).toBe(true);
    expect(read).not.toHaveProperty('superadmin');
    expect(parseUser({ ...stage2, superadmin: true, orgAdmin: false }).orgAdmin).toBe(false);
    expect(() => parseUser({ ...stage2, superadmin: 'yes' })).toThrow('user has an invalid "superadmin"');
  });
});

describe('isOrgAdmin', () => {
  test('is true only for true', () => {
    expect(isOrgAdmin({ orgAdmin: true })).toBe(true);
    expect(isOrgAdmin({ orgAdmin: false })).toBe(false);
    expect(isOrgAdmin({})).toBe(false);
    expect(isOrgAdmin({ orgAdmin: 'true' } as unknown as { orgAdmin?: boolean })).toBe(false);
  });

  test('a viewer-kind account is never one, whatever its flag says', () => {
    expect(isOrgAdmin({ orgAdmin: true, kind: 'viewer' })).toBe(false);
    expect(isOrgAdmin({ orgAdmin: true, kind: 'member' })).toBe(true);
  });
});

describe('describeChange', () => {
  const user = {
    id: 'u',
    issuer: 'i',
    subject: 's',
    email: null,
    name: 'N',
    role: 'viewer',
    disabled: false,
    createdAt: 'x',
    lastLoginAt: 'x',
  } as const;
  test('describeChange words the flag', () => {
    expect(describeChange(user, { ...user, orgAdmin: true })).toBe('orgAdmin off -> on');
    expect(describeChange({ ...user, orgAdmin: true }, { ...user, orgAdmin: false })).toBe('orgAdmin on -> off');
    expect(describeChange({ ...user, orgAdmin: true }, { ...user, orgAdmin: true, disabled: true })).toBe('disabled');
    expect(describeChange(user, { ...user })).toBeNull();
  });
});

describe('parsePersonalView level', () => {
  const stored = {
    id: 'v-1',
    ownerId: 'u1',
    canvasId: 'main',
    name: 'Departments',
    target: { kind: 'area', id: 'ar' },
    filter: null,
    updatedAt: '2026-11-10T09:00:00.000Z',
  };

  test('a stored personal view with a malformed level is refused on read', () => {
    expect(parsePersonalView(stored)).toEqual(stored);
    for (const level of [{ kind: 'boards' }, { kind: 'rollUp', depth: 0 }, { kind: 'rollUp', depth: 199 }]) {
      expect(parsePersonalView({ ...stored, level })).toEqual({ ...stored, level });
    }
    expect(() => parsePersonalView({ ...stored, level: { kind: 'zoom' } }, 'a stored personal view')).toThrow(
      'a stored personal view is invalid: view level must be { kind: "boards" }, { kind: "boardTiles" } or { kind: "rollUp", depth }',
    );
    expect(() => parsePersonalView({ ...stored, level: { kind: 'rollUp', depth: 200 } })).toThrow(
      'personal view is invalid: view level: depth must be a whole number from 0 to 199',
    );
    expect(() => parsePersonalView({ ...stored, level: null })).toThrow('personal view is invalid: view level');
  });
});

describe('account kinds, passwords and e-mail', () => {
  const base = {
    id: 'u-1',
    issuer: 'local',
    subject: 'ann',
    email: 'ann@example.test',
    name: 'Ann',
    role: 'viewer',
    disabled: false,
    createdAt: '2026-11-10T08:00:00.000Z',
    lastLoginAt: '2026-11-10T08:00:00.000Z',
  };

  test('parseUser accepts kind, passwordHash and mustChangePassword, and refuses an unknown kind', () => {
    const user = parseUser({ ...base, kind: 'viewer', passwordHash: 'h', mustChangePassword: true });
    expect(user).toMatchObject({ kind: 'viewer', passwordHash: 'h', mustChangePassword: true });
    expect(() => parseUser({ ...base, kind: 'guest' })).toThrow('user has an unknown kind "guest"');
    expect(() => parseUser({ ...base, passwordHash: 3 })).toThrow('invalid "passwordHash"');
    expect(() => parseUser({ ...base, mustChangePassword: 'yes' })).toThrow('invalid "mustChangePassword"');
  });

  test('a missing kind reads as member', () => {
    expect(accountKindOf({})).toBe('member');
    expect(accountKindOf({ kind: 'viewer' })).toBe('viewer');
  });

  test('describeChange words a kind change', () => {
    const before = parseUser(base);
    expect(describeChange(before, { ...before, kind: 'viewer' })).toBe('kind member -> viewer');
    expect(describeChange(before, { ...before, kind: 'member' })).toBeNull();
  });

  test('normalEmail trims and lowers', () => {
    expect(normalEmail('  Ann@Example.TEST ')).toBe('ann@example.test');
  });

  test('publicUser drops the password hash only', () => {
    const user = parseUser({ ...base, passwordHash: 'h', mustChangePassword: false });
    const shown = publicUser(user);
    expect('passwordHash' in shown).toBe(false);
    expect(shown.mustChangePassword).toBe(false);
  });

  test('passwordProblem', () => {
    expect(passwordProblem('x'.repeat(9))).toBe('Use at least 10 characters.');
    expect(passwordProblem('x'.repeat(10))).toBeNull();
    expect(passwordProblem('x'.repeat(200))).toBeNull();
    expect(passwordProblem('x'.repeat(201))).toBe('Use at most 200 characters.');
  });
});
