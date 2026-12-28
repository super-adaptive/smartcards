// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LevelChip } from './LevelChip';

afterEach(cleanup);

describe('LevelChip (PR11-RF4, F16)', () => {
  test('unpinned: says the level shown, with a Pin button that is one click', async () => {
    const onPin = vi.fn();
    render(<LevelChip label="Areas" depth={1} pinned={false} onPin={onPin} onUnpin={vi.fn()} />);
    const chip = screen.getByTestId('rollup-level');
    expect(chip.dataset.depth).toBe('1');
    expect(chip.textContent).toContain('Areas');
    expect(chip.textContent).not.toContain('Pinned');
    expect(screen.queryByTestId('rollup-unpin')).toBeNull();
    await userEvent.click(screen.getByTestId('rollup-pin'));
    expect(onPin).toHaveBeenCalledTimes(1);
  });

  test('pinned: reads "Pinned: <label>" with an unpin that is one click', async () => {
    const onUnpin = vi.fn();
    render(<LevelChip label="Areas" depth={1} pinned onPin={vi.fn()} onUnpin={onUnpin} />);
    expect(screen.getByTestId('rollup-level').textContent).toContain('Pinned: Areas');
    expect(screen.queryByTestId('rollup-pin')).toBeNull();
    await userEvent.click(screen.getByTestId('rollup-unpin'));
    expect(onUnpin).toHaveBeenCalledTimes(1);
  });

  test('boards carry no depth', () => {
    render(<LevelChip label="Boards" depth={null} pinned={false} onPin={vi.fn()} onUnpin={vi.fn()} />);
    expect(screen.getByTestId('rollup-level').hasAttribute('data-depth')).toBe(false);
    expect(screen.getByTestId('rollup-level').textContent).toContain('Boards');
  });
});
