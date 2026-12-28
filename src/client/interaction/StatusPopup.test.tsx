// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { makeBoard } from '../../shared/testing';
import { StatusPopup } from './StatusPopup';

afterEach(cleanup);

function setup() {
  const board = makeBoard();
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <StatusPopup
      board={board}
      at={{ x: 10, y: 20 }}
      current={board.statuses[0]!.id}
      onPick={onPick}
      onClose={onClose}
    />,
  );
  return { board, onPick, onClose };
}

test('StatusPopup: pressing "3" picks blocked; Esc closes without picking', async () => {
  const { board, onPick, onClose } = setup();
  const blocked = board.statuses.find((s) => s.key === '3');
  expect(blocked?.id).toBe('blocked');
  await userEvent.keyboard('3');
  expect(onPick).toHaveBeenCalledWith('blocked');

  onPick.mockClear();
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalled();
  expect(onPick).not.toHaveBeenCalled();
});

test('StatusPopup lists every status with its key and picks on click', async () => {
  const { board, onPick } = setup();
  for (const s of board.statuses) expect(screen.getByRole('button', { name: new RegExp(s.name) })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: /Done/ }));
  expect(onPick).toHaveBeenCalledWith('done');
});

test('StatusPopup closes on an outside click', async () => {
  const { onClose } = setup();
  await userEvent.click(document.body);
  expect(onClose).toHaveBeenCalled();
});

test('StatusPopup ignores keys typed into an input', async () => {
  const { onPick } = setup();
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  await userEvent.keyboard('3');
  expect(onPick).not.toHaveBeenCalled();
  input.remove();
});
