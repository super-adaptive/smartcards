// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { PriorityBadge } from './PriorityBadge';

afterEach(cleanup);

test.each([
  [1, 4],
  [2, 3],
  [3, 2],
  [4, 1],
] as const)('P%i is labelled "Priority %i" with %i of 4 bars lit', (level, lit) => {
  render(<PriorityBadge priority={level} />);
  const badge = screen.getByRole('img', { name: `Priority ${level}` });
  expect(badge.textContent).toBe(`P${level}`);
  expect(badge.dataset.level).toBe(String(level));
  expect(badge.querySelectorAll('.prio-bar')).toHaveLength(4);
  expect(badge.querySelectorAll('.prio-bar.lit')).toHaveLength(lit);
});

test('no priority renders nothing', () => {
  const { container } = render(<PriorityBadge priority={null} />);
  expect(container.innerHTML).toBe('');
});
