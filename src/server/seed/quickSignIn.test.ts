import { describe, expect, test } from 'vitest';
import { SEED_PASSWORD, USERS } from './meridian';
import { quickSignIns } from './quickSignIn';

describe('quickSignIns', () => {
  const byEmail = new Map(quickSignIns().map((q) => [q.email, q]));

  test('offers every seeded account with the seed password', () => {
    expect([...byEmail.keys()]).toEqual(USERS.map((u) => u.email));
    for (const q of byEmail.values()) expect(q.password).toBe(SEED_PASSWORD);
  });

  test('labels each account with what it may do', () => {
    expect(byEmail.get('admin@example.test')?.role).toBe('Organisation admin');
    expect(byEmail.get('viewer@example.test')?.role).toBe('Viewer (read only)');
    expect(byEmail.get('dana@example.test')?.role).toMatch(/^Canvas admin: Obeya 2027 · Board admin: /);
    expect(byEmail.get('ann@example.test')?.role).toContain('Customer Experience 2027: story map');
    expect(byEmail.get('carol@example.test')?.role).toMatch(/^Named editor: /);
    expect(byEmail.get('grace@example.test')?.role).toBe('Member');
  });
});
