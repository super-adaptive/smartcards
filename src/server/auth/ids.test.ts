import { describe, expect, test } from 'vitest';
import { userIdFor } from './ids';

describe('userIdFor', () => {
  test('is stable for a fixed input', () => {
    // sha256("https://idp.example\nabc-123"), first 32 hex characters
    expect(userIdFor('https://idp.example', 'abc-123')).toBe('u-8af8fc1644b48574d60767fa94e60657');
    expect(userIdFor('https://idp.example', 'abc-123')).toBe(userIdFor('https://idp.example', 'abc-123'));
  });

  test('differs across issuers and subjects, and the separator keeps them apart', () => {
    const base = userIdFor('https://a.example', 'sub');
    expect(userIdFor('https://b.example', 'sub')).not.toBe(base);
    expect(userIdFor('https://a.example', 'other')).not.toBe(base);
    expect(userIdFor('ab', 'c')).not.toBe(userIdFor('a', 'bc'));
    expect(base).toMatch(/^u-[0-9a-f]{32}$/);
  });
});
