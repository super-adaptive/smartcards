// @vitest-environment jsdom
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { EMPTY_FILTER } from '../../shared/defaults';
import { NO_OWNER, NO_ZONE } from '../../shared/filters';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Baseline, ChangeEntry, FilterState } from '../../shared/types';
import * as api from '../api';
import { activeFilterCount, FilterBar } from './FilterBar';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubFetch(body: unknown) {
  const spy = vi.fn(async (_url: string) => new Response(JSON.stringify(body)));
  vi.stubGlobal('fetch', spy);
  return spy;
}
const lastUrl = (spy: ReturnType<typeof stubFetch>) => spy.mock.calls.at(-1)?.[0];

test('toggling the Done chip adds done to hiddenStatusIds', async () => {
  const onFilter = vi.fn();
  const baseline: Baseline = { kind: 'lastCheckIn' };
  render(
    <FilterBar
      board={makeBoard()}
      filter={EMPTY_FILTER}
      onFilter={onFilter}
      baseline={baseline}
      onBaseline={() => {}}
    />,
  );
  const done = screen.getByRole('button', { name: /Done/ });
  expect(done.getAttribute('aria-pressed')).toBe('true');
  await userEvent.click(done);
  expect(onFilter).toHaveBeenCalledWith({ ...EMPTY_FILTER, hiddenStatusIds: ['done'] });
});

test('the Group section lists the board groups and filters to the ones left on (#50)', async () => {
  const onFilter = vi.fn();
  const board = makeBoard();
  board.cards = [cardFixture({ id: 'a', group: 'Calendar' }), cardFixture({ id: 'b', group: 'Search', y: 200 })];
  render(
    <FilterBar
      board={board}
      onFilter={onFilter}
      baseline={{ kind: 'lastCheckIn' } as Baseline}
      onBaseline={() => {}}
      filter={EMPTY_FILTER}
    />,
  );
  expect(screen.getByRole('button', { name: 'No group' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, groups: ['Calendar', ''] });
  expect(activeFilterCount({ ...EMPTY_FILTER, groups: ['Calendar'] })).toBe(1);
});

test('"Impacted by a block" switches blockedOnly and counts as one filter', async () => {
  const onFilter = vi.fn();
  const props = { board: makeBoard(), onFilter, baseline: { kind: 'lastCheckIn' } as Baseline, onBaseline: () => {} };
  const { rerender } = render(<FilterBar {...props} filter={EMPTY_FILTER} />);
  const chip = screen.getByRole('button', { name: 'Impacted by a block' });
  expect(chip.getAttribute('aria-pressed')).toBe('false');
  await userEvent.click(chip);
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, blockedOnly: true });
  rerender(<FilterBar {...props} filter={{ ...EMPTY_FILTER, blockedOnly: true }} />);
  expect(screen.getByRole('button', { name: 'Impacted by a block' }).getAttribute('aria-pressed')).toBe('true');
  expect(activeFilterCount({ ...EMPTY_FILTER, blockedOnly: true })).toBe(1);
  expect(activeFilterCount(EMPTY_FILTER)).toBe(0);
});

test('baseline change refetches changes with the new since', async () => {
  const onBaseline = vi.fn();
  render(
    <FilterBar
      board={makeBoard()}
      filter={EMPTY_FILTER}
      onFilter={() => {}}
      baseline={{ kind: 'lastCheckIn' }}
      onBaseline={onBaseline}
    />,
  );
  await userEvent.selectOptions(screen.getByLabelText('Changed since'), 'window:24');
  expect(onBaseline).toHaveBeenCalledWith({ kind: 'window', hours: 24 });

  const spy = stubFetch([]);
  const { rerender } = renderHook(({ since }) => api.useChangedIds('b1', since, [], 0), {
    initialProps: { since: '2026-10-28T19:00:00.000Z' as string | null },
  });
  await waitFor(() =>
    expect(lastUrl(spy)).toBe(`/api/boards/b1/changes?since=${encodeURIComponent('2026-10-28T19:00:00.000Z')}`),
  );
  rerender({ since: '2026-10-27T19:00:00.000Z' });
  await waitFor(() =>
    expect(lastUrl(spy)).toBe(`/api/boards/b1/changes?since=${encodeURIComponent('2026-10-27T19:00:00.000Z')}`),
  );
  expect(spy).toHaveBeenCalledTimes(2);
});

test('useChangedIds merges fetched and live changes after the baseline', async () => {
  const entry = (seq: number, at: string, cardIds: string[]) =>
    ({
      seq,
      at,
      cardIds,
      actor: { kind: 'person', personId: 'p' },
      checkInId: null,
      command: {},
      inverse: null,
    }) as unknown as ChangeEntry;
  stubFetch([entry(1, '2026-10-28T20:00:00.000Z', ['a'])]);
  const { result } = renderHook(() =>
    api.useChangedIds('b1', '2026-10-28T19:00:00.000Z', [entry(2, '2026-10-28T21:00:00.000Z', ['b'])], 0),
  );
  await waitFor(() => expect([...result.current].sort()).toEqual(['a', 'b']));
});

function bar(onFilter: (f: FilterState) => void, filter: FilterState = EMPTY_FILTER) {
  render(
    <FilterBar
      board={makeBoard()}
      filter={filter}
      onFilter={onFilter}
      baseline={{ kind: 'lastCheckIn' }}
      onBaseline={() => {}}
    />,
  );
}

test('turning off P4 keeps the cards without a priority; None, Nobody and No column chips exist', async () => {
  const onFilter = vi.fn();
  bar(onFilter);
  await userEvent.click(screen.getByRole('button', { name: 'P4' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, priorities: [1, 2, 3, null] });
  await userEvent.click(screen.getByRole('button', { name: 'None' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, priorities: [1, 2, 3, 4] });
});

test('turning off an owner or a zone keeps the unowned / zoneless cards', async () => {
  const onFilter = vi.fn();
  bar(onFilter);
  await userEvent.click(screen.getByRole('button', { name: 'Dylan' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, ownerIds: ['a-bot', NO_OWNER] });
  await userEvent.click(screen.getByRole('button', { name: 'Must' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, zoneIds: ['nice', NO_ZONE] });
  await userEvent.click(screen.getByRole('button', { name: 'Nobody' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, ownerIds: ['p-dylan', 'a-bot'] });
  await userEvent.click(screen.getByRole('button', { name: 'No column' }));
  expect(onFilter).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, zoneIds: ['must', 'nice'] });
});
