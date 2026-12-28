import { expect, test } from 'vitest';
import { retypeVia } from './linkAccess';
import { rolesOf, testLink } from './linkTesting';

test('retypeVia is the end the viewer may write; when both, the end the link was asked from', () => {
  const link = testLink('l1', { askedFrom: 'to' });
  expect(retypeVia(rolesOf({ a: 'editor', b: 'editor' }), link)).toBe('to');
  expect(retypeVia(rolesOf({ a: 'editor', b: 'viewer' }), link)).toBe('from');
  expect(retypeVia(rolesOf({ a: 'viewer', b: 'editor' }), link)).toBe('to');
  expect(retypeVia(rolesOf({ a: 'viewer', b: 'viewer' }), link)).toBeNull();
  expect(retypeVia(null, link)).toBe('to');
});
