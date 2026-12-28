// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HistoryItem } from '../../shared/history';
import { cardFixture, makeBoard } from '../../shared/testing';

const fetchCardHistory = vi.hoisted(() => vi.fn());
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), fetchCardHistory }));

import { CardEditor } from './CardEditor';
import { CardHistory } from './CardHistory';

const item = (over: Partial<HistoryItem> = {}): HistoryItem =>
  ({
    log: 'board',
    boardId: 'b1',
    boardTitle: 'Board',
    seq: 1,
    at: '2026-11-02T09:00:00.000Z',
    actor: { type: 'person', id: 'u1' },
    by: 'Ann Visser',
    lines: ['Moved to Doing'],
    ...over,
  }) as HistoryItem;

beforeEach(() => fetchCardHistory.mockReset());
afterEach(cleanup);

test('lists items with who, when and a line each', async () => {
  fetchCardHistory.mockResolvedValue([item()]);
  render(<CardHistory boardId="b1" cardId="c1" version={1} />);
  expect(screen.getByText('Loading history…')).toBeTruthy();
  expect(await screen.findByText('Moved to Doing')).toBeTruthy();
  expect(screen.getByText(/^Ann Visser · /)).toBeTruthy();
  expect(fetchCardHistory).toHaveBeenCalledWith('b1', 'c1');
});

test('an item from another board and an override say so', async () => {
  fetchCardHistory.mockResolvedValue([item({ boardId: 'b2', boardTitle: 'Partner Ecosystem', override: 'o1' })]);
  render(<CardHistory boardId="b1" cardId="c1" version={1} />);
  expect(await screen.findByText(/· on Partner Ecosystem · under emergency override$/)).toBeTruthy();
});

test('empty and failing histories are said', async () => {
  fetchCardHistory.mockResolvedValueOnce([]);
  const { unmount } = render(<CardHistory boardId="b1" cardId="c1" version={1} />);
  expect(await screen.findByText('No history yet.')).toBeTruthy();
  unmount();
  fetchCardHistory.mockRejectedValueOnce(new Error('boom'));
  render(<CardHistory boardId="b1" cardId="c1" version={1} />);
  expect(await screen.findByText(/boom/)).toBeTruthy();
});

test('a version bump refetches', async () => {
  fetchCardHistory.mockResolvedValue([item()]);
  const { rerender } = render(<CardHistory boardId="b1" cardId="c1" version={1} />);
  await screen.findByText('Moved to Doing');
  rerender(<CardHistory boardId="b1" cardId="c1" version={2} />);
  await waitFor(() => expect(fetchCardHistory).toHaveBeenCalledTimes(2));
});

test('a change of the canvas links refetches', async () => {
  fetchCardHistory.mockResolvedValue([item()]);
  const { rerender } = render(<CardHistory boardId="b1" cardId="c1" version={1} linksKey="[]" />);
  await screen.findByText('Moved to Doing');
  rerender(<CardHistory boardId="b1" cardId="c1" version={1} linksKey='[{"id":"l1"}]' />);
  await waitFor(() => expect(fetchCardHistory).toHaveBeenCalledTimes(2));
});

test('the editor has a History tab that swaps the body and hides Delete', async () => {
  fetchCardHistory.mockResolvedValue([item()]);
  const board = makeBoard();
  const card = cardFixture({ title: 'Old' });
  board.cards = [card];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} />);
  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
  expect(fetchCardHistory).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  await userEvent.click(screen.getByRole('tab', { name: 'History' }));
  expect(await screen.findByText('Moved to Doing')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(screen.getByText('Activity').closest('[hidden]')).not.toBeNull();
});

test('the Details body stays mounted across a look at History', async () => {
  fetchCardHistory.mockResolvedValue([item()]);
  const board = makeBoard();
  const card = cardFixture({ title: 'Old' });
  board.cards = [card];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} />);
  const activity = screen.getByText('Activity');
  await userEvent.click(screen.getByRole('tab', { name: 'History' }));
  await screen.findByText('Moved to Doing');
  await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
  expect(screen.getByText('Activity')).toBe(activity);
  expect(activity.closest('[hidden]')).toBeNull();
  expect(screen.queryByText('Moved to Doing')).toBeNull();
});

test('another card opens on Details', async () => {
  fetchCardHistory.mockResolvedValue([item()]);
  const board = makeBoard();
  const a = cardFixture({ title: 'A' });
  const b = cardFixture({ id: 'c2', title: 'B' });
  board.cards = [a, b];
  const { rerender } = render(<CardEditor card={a} board={board} onCommand={vi.fn()} />);
  await userEvent.click(screen.getByRole('tab', { name: 'History' }));
  expect(screen.getByRole('tab', { name: 'History' }).getAttribute('aria-selected')).toBe('true');
  rerender(<CardEditor card={b} board={board} onCommand={vi.fn()} />);
  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
});
