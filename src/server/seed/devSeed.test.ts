import { describe, expect, test } from 'vitest';
import { schemeOf, shouldAutoSeed } from './devSeed';

describe('shouldAutoSeed', () => {
  test('seeds an empty local store', () => {
    expect(shouldAutoSeed('file:./data', false)).toBe(true);
    expect(shouldAutoSeed('sqlite:./boards.db', false)).toBe(true);
  });
  test('never seeds a store that has accounts', () => {
    expect(shouldAutoSeed('file:./data', true)).toBe(false);
  });
  test('never seeds a shared database by itself', () => {
    expect(shouldAutoSeed('postgres://u:p@host/db', false)).toBe(false);
    expect(shouldAutoSeed('supabase://u:p@host/db', false)).toBe(false);
  });
  test('prints only the scheme', () => {
    expect(schemeOf('postgres://u:secret@host/db')).toBe('postgres');
  });
});
