// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { LiveConnection } from '../live/connection';
import { CardEditor } from './CardEditor';

const mock = vi.hoisted(() => ({ mounted: 0, becomesReady: false }));

// Stands in for the lazy chunk: it shows its fallback, and is ready only when told to be.
vi.mock('./SharedField', () => ({
  default: function MockField({ fallback, onReady }: { fallback: ReactNode; onReady: () => void }) {
    useEffect(() => {
      mock.mounted++;
      if (mock.becomesReady) onReady();
    }, [onReady]);
    return <>{fallback}</>;
  },
}));

const INDICATOR = 'Live editing unavailable';

function setup(state: LiveConnection['state'] = 'open') {
  const board = makeBoard();
  const card = cardFixture({ title: 'Old' });
  board.cards = [card];
  const connection = { state } as LiveConnection;
  const sharedText = { connection, boardId: board.id, me: { name: 'Dylan', color: '#2b6cb0' } };
  const ui = () => <CardEditor card={card} board={board} onCommand={() => {}} sharedText={sharedText} />;
  const { rerender } = render(ui());
  return { connection, rerender: () => rerender(ui()) };
}

const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  mock.mounted = 0;
  mock.becomesReady = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test('the stand-in shows busy and can be neither tabbed to nor taken for a field', async () => {
  setup();
  await waitFor(() => expect(mock.mounted).toBeGreaterThan(0));
  const standIns = document.querySelectorAll('[data-shared-fallback]');
  expect(standIns).toHaveLength(2);
  for (const standIn of standIns) {
    expect(standIn.getAttribute('aria-busy')).toBe('true');
    const textarea = standIn.querySelector('textarea');
    expect(textarea?.getAttribute('tabindex')).toBe('-1');
    expect(textarea?.readOnly).toBe(true);
  }
  for (let i = 0; i < 12; i++) {
    await userEvent.tab();
    expect((document.activeElement as HTMLElement).closest('[data-shared-fallback]')).toBeNull();
  }
});

test('no live text within 5 s of opening goes solo, and the fields can be edited', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  setup();
  await settle();
  expect(mock.mounted).toBeGreaterThan(0);
  await act(() => vi.advanceTimersByTimeAsync(4999));
  expect(screen.queryByText(INDICATOR)).toBeNull();
  expect(document.querySelector('[data-shared-fallback]')).not.toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText(INDICATOR)).toBeTruthy();
  expect(document.querySelector('[data-shared-fallback]')).toBeNull();
  expect((screen.getByLabelText('Title') as HTMLTextAreaElement).readOnly).toBe(false);
});

test('the wait ends when the text is there', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mock.becomesReady = true;
  setup();
  await settle();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.queryByText(INDICATOR)).toBeNull();
});

test('a socket arriving later does not switch an open solo card', async () => {
  const { connection, rerender } = setup('connecting');
  expect(screen.getByText(INDICATOR)).toBeTruthy();
  connection.state = 'open';
  rerender();
  await act(() => vi.dynamicImportSettled());
  expect(screen.getByText(INDICATOR)).toBeTruthy();
  expect(mock.mounted).toBe(0);
  expect((screen.getByLabelText('Description') as HTMLTextAreaElement).readOnly).toBe(false);
});
