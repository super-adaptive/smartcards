import { expect, test } from 'vitest';
import { safeHref } from './safeHref';

test('safeHref passes http(s) URLs only', () => {
  expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
  expect(safeHref('http://example.com')).toBe('http://example.com');
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', '/rel', 'nope', '', null, 4]) {
    expect(safeHref(bad)).toBeNull();
  }
});
