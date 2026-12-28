// @vitest-environment jsdom
// The card editor under a sync from the tracker (T2): the fields the sync owns are read-only with the reason.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { PublicConnection } from '../../shared/trackers';

const api = vi.hoisted(() => ({ fetchTracker: vi.fn() }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { CardEditor } from './CardEditor';
import { forgetSyncLock } from './useSyncLock';

afterEach(() => {
  cleanup();
  forgetSyncLock('b1');
});

const connection = (direction: 'in' | 'out'): PublicConnection => ({
  boardId: 'b1',
  provider: 'github',
  target: 'acme/web',
  mapping: { laneId: null, statuses: [], types: [{ typeId: 't', label: 'bug' }], people: [] },
  sync: { direction, everyMinutes: 5 },
  hasSecret: true,
  updatedAt: '2026-11-14T09:00:00.000Z',
  updatedBy: 'u-1',
});

function show(linked: boolean) {
  const board = makeBoard();
  board.id = 'b1';
  const card = cardFixture({
    title: 'Synced',
    ...(linked
      ? {
          external: {
            provider: 'github',
            key: 'acme/web#3',
            url: 'https://github.com/acme/web/issues/3',
            importedVersion: 'v1',
            exportedVersion: null,
            syncedAt: '2026-11-14T09:00:00.000Z',
          },
        }
      : {}),
  });
  board.cards = [card];
  render(<CardEditor card={card} board={board} onCommand={vi.fn()} />);
}

test('a linked card under a sync in shows its synced fields read-only, the rest editable', async () => {
  api.fetchTracker.mockResolvedValue({ connection: connection('in'), health: null });
  show(true);
  expect((await screen.findByTestId('cm-synced')).textContent).toBe(
    'Title, Description, Status, Type synced from GitHub: change them there.',
  );
  expect((screen.getByLabelText('Title') as HTMLTextAreaElement).readOnly).toBe(true);
  expect((screen.getByLabelText('Description') as HTMLTextAreaElement).readOnly).toBe(true);
  expect((screen.getByLabelText('Type') as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByLabelText('Priority') as HTMLSelectElement).disabled).toBe(false);
  expect((screen.getByLabelText('Owner') as HTMLSelectElement).disabled).toBe(false);
});

test('opening the history of a flagged card clears its sync marks, once; a viewer clears nothing', async () => {
  const board = makeBoard();
  const card = cardFixture({ syncMarks: [{ kind: 'conflict', field: 'title', at: '2026-11-14T09:00:00.000Z' }] });
  board.cards = [card];
  const onCommand = vi.fn();
  render(<CardEditor card={card} board={board} onCommand={onCommand} initialTab="history" readOnly />);
  expect(onCommand).not.toHaveBeenCalled();
  cleanup();
  render(<CardEditor card={card} board={board} onCommand={onCommand} />);
  expect(onCommand).not.toHaveBeenCalled();
  cleanup();
  render(<CardEditor card={card} board={board} onCommand={onCommand} initialTab="history" />);
  expect(onCommand).toHaveBeenCalledTimes(1);
  expect(onCommand).toHaveBeenCalledWith({ type: 'card.syncMarks', cardId: card.id, marks: null });
});

test('a sync out locks nothing, and an unlinked card never asks', async () => {
  api.fetchTracker.mockResolvedValue({ connection: connection('out'), health: null });
  show(true);
  await vi.waitFor(() => expect(api.fetchTracker).toHaveBeenCalled());
  expect(screen.queryByTestId('cm-synced')).toBeNull();
  expect((screen.getByLabelText('Title') as HTMLTextAreaElement).readOnly).toBe(false);
  cleanup();
  forgetSyncLock('b1');
  api.fetchTracker.mockClear();
  show(false);
  expect(api.fetchTracker).not.toHaveBeenCalled();
});
