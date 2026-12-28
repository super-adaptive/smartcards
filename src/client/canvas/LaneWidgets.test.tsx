// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Burnup } from '../../shared/burnup';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Lane } from '../../shared/types';
import type { Widget } from '../../shared/widgets';
import { BurndownView, BurnupView, LaneWidgets, widgetChoices } from './LaneWidgets';

const fetchBurnup = vi.fn();
vi.mock('../api', () => ({
  fetchBurnup: (...args: unknown[]) => fetchBurnup(...args),
  errorText: (e: unknown) => String(e),
}));

afterEach(cleanup);
beforeEach(() => fetchBurnup.mockReset());

function setup(widgets: Widget[], canWrite = true, mutate: (b: Board) => void = () => {}) {
  const board = makeBoard();
  board.lanes[0]!.valueCards = [{ id: 'v1', title: 'Launch', target: null, achieved: null }];
  board.widgets = widgets;
  mutate(board);
  const send = vi.fn();
  const lane = board.lanes[0] as Lane;
  const view = render(<LaneWidgets board={board} lane={lane} canWrite={canWrite} send={send} />);
  return { board, send, view };
}

const counts: Widget = { id: 'w1', laneId: 'lane-a', kind: 'statusCounts' };
const burn: Widget = { id: 'w2', laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1' };

const data = (over: Partial<Burnup> = {}): Burnup => ({
  valueCardId: 'v1',
  title: 'Launch',
  laneId: 'lane-a',
  now: '2026-11-14T12:00:00.000Z',
  weeks: 4,
  scope: 5,
  done: 2,
  remaining: 3,
  points: [
    { at: '2026-11-01T09:00:00.000Z', scope: 5, remaining: 5 },
    { at: '2026-11-07T09:00:00.000Z', scope: 5, remaining: 3 },
    { at: '2026-11-14T12:00:00.000Z', scope: 5, remaining: 3 },
  ],
  weekly: [2, 0],
  velocity: 1,
  added: 5,
  removed: 0,
  estimate: { at: '2026-12-05T12:00:00.000Z', earliest: '2026-11-25T12:00:00.000Z', latest: null },
  ...over,
});

describe('LaneWidgets', () => {
  test('cards per status counts the lane cards in status order and leaves empty statuses out', () => {
    setup([counts], true, (b) => {
      b.cards = [
        cardFixture({ id: 'a', statusId: 'done' }),
        cardFixture({ id: 'b', statusId: 'not-started' }),
        cardFixture({ id: 'c', statusId: 'done' }),
        cardFixture({ id: 'd', laneId: 'lane-b', statusId: 'blocked' }),
      ];
    });
    const w = screen.getByTestId('widget-w1');
    expect(within(w).getByText('Cards per status')).toBeTruthy();
    expect(
      within(w)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Not started1', 'Done2']);
    expect(within(w).queryByTestId('widget-count-blocked')).toBeNull();
  });

  test('a lane without cards says so; a viewer sees widgets without tools and no add', () => {
    setup([counts], false);
    expect(screen.getByText('No cards')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove widget' })).toBeNull();
    expect(screen.queryByText('+ widget')).toBeNull();
  });

  test('a viewer with no widgets on the lane gets nothing at all', () => {
    const { view } = setup([], false);
    expect(view.container.innerHTML).toBe('');
  });

  test('the tools move, remove and edit one widget at a time', async () => {
    const { send } = setup([counts, { ...counts, id: 'w3' }]);
    const first = screen.getByTestId('widget-w1');
    expect(within(first).queryByRole('button', { name: 'Move widget up' })).toBeNull();
    await userEvent.click(within(first).getByRole('button', { name: 'Move widget down' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'widget.move', widgetId: 'w1', laneId: 'lane-a', index: 1 });
    await userEvent.click(within(first).getByRole('button', { name: 'Remove widget' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'widget.remove', widgetId: 'w1' });
    await userEvent.click(within(first).getByRole('button', { name: 'Edit widget' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Widget title' }), 'Flow');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'widget.update', widgetId: 'w1', patch: { title: 'Flow' } });
  });

  test('+ widget adds a burn-up for the whole lane or for a goal of the lane', async () => {
    const { send } = setup([]);
    await userEvent.click(screen.getByText('+ widget'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Widget kind' }), 'burnup');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'widget.add', widget: { laneId: 'lane-a', kind: 'burnup' } });
    await userEvent.click(screen.getByText('+ widget'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Widget kind' }), 'burnup');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Widget scope' }), 'v1');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(send).toHaveBeenLastCalledWith({
      type: 'widget.add',
      widget: { laneId: 'lane-a', kind: 'burnup', valueCardId: 'v1' },
    });
  });

  test('editing a goal burn-up to the whole lane clears its goal', async () => {
    fetchBurnup.mockResolvedValue(data());
    const { send } = setup([burn]);
    await userEvent.click(screen.getByRole('button', { name: 'Edit widget' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Widget scope' }), '');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'widget.update', widgetId: 'w2', patch: { valueCardId: null } });
  });

  test('a lane burn-up fetches the lane and is named after it', async () => {
    fetchBurnup.mockResolvedValue(data({ valueCardId: null, title: 'Lane A' }));
    setup([{ id: 'w3', laneId: 'lane-a', kind: 'burnup' }]);
    expect(screen.getByText('Burn-up · Lane A')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('widget-done').textContent).toBe('2 of 5 done'));
    expect(fetchBurnup).toHaveBeenCalledWith('b1', { laneId: 'lane-a' }, undefined);
  });

  test('a burn-up fetches its goal and shows what is done and the estimate', async () => {
    fetchBurnup.mockResolvedValue(data());
    setup([{ ...burn, weeks: 2 }]);
    expect(screen.getByText('Burn-up · Launch')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('widget-done').textContent).toBe('2 of 5 done'));
    expect(fetchBurnup).toHaveBeenCalledWith('b1', { valueCardId: 'v1' }, 2);
    expect(screen.getByTestId('widget-estimate').textContent).toBe('Done around 5 Dec (25 Nov – or later)');
    expect(screen.getByTestId('widget-velocity').textContent).toBe('1.0 a week · last 2 wk · scope +5 −0');
    expect(screen.getByRole('img', { name: 'Burn-up chart' })).toBeTruthy();
  });

  test('a burn-up whose goal is gone says so and fetches nothing', () => {
    setup([burn], true, (b) => {
      b.lanes[0]!.valueCards = [];
    });
    expect(screen.getByText('Goal removed')).toBeTruthy();
    expect(fetchBurnup).not.toHaveBeenCalled();
  });
});

describe('BurnupView', () => {
  test('all done, no estimate and no linked cards read in words', () => {
    const { rerender } = render(<BurnupView data={data({ remaining: 0, done: 5, estimate: null })} weeks={4} />);
    expect(screen.getByTestId('widget-estimate').textContent).toBe('All done');
    rerender(<BurnupView data={data({ estimate: null, velocity: 0, weekly: [0, 0] })} weeks={4} />);
    expect(screen.getByTestId('widget-estimate').textContent).toBe('No estimate: nothing done in 2 weeks');
    rerender(<BurnupView data={data({ points: [] })} weeks={4} />);
    expect(screen.getByText('No linked cards yet')).toBeTruthy();
    rerender(<BurnupView data={data({ points: [], valueCardId: null })} weeks={4} />);
    expect(screen.getByText('No cards yet')).toBeTruthy();
  });
});

test('widgetChoices offers cards per status, then a burn-up and a burn-down of the lane and of each goal', () => {
  const lane = makeBoard().lanes[0]!;
  lane.valueCards = [{ id: 'v1', title: 'Launch', target: null, achieved: null }];
  expect(widgetChoices(lane).map((c) => c.label)).toEqual([
    'Cards per status',
    'Burn-up · whole lane',
    'Burn-up · Launch',
    'Burn-down · whole lane',
    'Burn-down · Launch',
  ]);
});

/** A burn-up series of one point a day at noon UTC, from day 0 to the last; `now` is the last day. */
function daily(rows: [scope: number, remaining: number][], over: Partial<Burnup> = {}): Burnup {
  const at = (d: number) => new Date(Date.parse('2026-11-01T12:00:00.000Z') + d * 864e5).toISOString();
  const [scope, remaining] = rows.at(-1)!;
  return data({
    points: rows.map(([s, r], d) => ({ at: at(d), scope: s, remaining: r })),
    now: at(rows.length - 1),
    scope,
    remaining,
    done: scope - remaining,
    ...over,
  });
}

describe('BurndownView', () => {
  test('a burn-down draws one bar per day, two trend lines and its estimate', () => {
    const { container } = render(
      <BurndownView
        data={daily([
          [4, 4],
          [5, 4],
          [5, 3],
          [5, 3],
          [5, 2],
        ])}
      />,
    );
    const chart = screen.getByRole('img', { name: 'Burn-down chart' });
    expect(chart.querySelectorAll('rect.lw-bar')).toHaveLength(5);
    expect(container.querySelectorAll('line.lw-trend')).toHaveLength(2);
    expect(screen.getByTestId('widget-left').textContent).toBe('2 left · +1 added since day one');
    expect(screen.getByTestId('widget-estimate').textContent).toMatch(/^Done around \d+ [A-Z][a-z]{2}$/);
  });

  test('added since day one reads a minus when scope shrank', () => {
    render(
      <BurndownView
        data={daily([
          [5, 5],
          [4, 1],
        ])}
      />,
    );
    expect(screen.getByTestId('widget-left').textContent).toBe('1 left · −1 added since day one');
  });

  test('stalled, no end, too short, all done and nothing yet read in words', () => {
    const { rerender } = render(
      <BurndownView
        data={daily([
          [5, 5],
          [5, 5],
        ])}
      />,
    );
    expect(screen.getByTestId('widget-estimate').textContent).toBe('No estimate: nothing done in 2 days');
    rerender(
      <BurndownView
        data={daily([
          [5, 5],
          [6, 5],
          [7, 5],
        ])}
      />,
    );
    expect(screen.getByTestId('widget-estimate').textContent).toBe(
      'No end in sight: scope grows as fast as work gets done',
    );
    rerender(<BurndownView data={daily([[3, 3]])} />);
    expect(screen.getByTestId('widget-estimate').textContent).toBe('No estimate yet: less than two days of history');
    rerender(
      <BurndownView
        data={daily([
          [3, 3],
          [3, 0],
        ])}
      />,
    );
    expect(screen.getByTestId('widget-estimate').textContent).toBe('All done');
    rerender(<BurndownView data={data({ points: [], valueCardId: null })} />);
    expect(screen.getByText('No cards yet')).toBeTruthy();
  });
});

describe('a burn-down widget', () => {
  test('+ widget adds a burn-down of the whole lane, named after the lane, drawn from the burn-up fetch', async () => {
    const { send } = setup([]);
    await userEvent.click(screen.getByText('+ widget'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Widget kind' }), 'burndown');
    expect(screen.getByRole('combobox', { name: 'Widget scope' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'widget.add', widget: { laneId: 'lane-a', kind: 'burndown' } });
    cleanup();
    fetchBurnup.mockResolvedValue(
      daily([
        [4, 4],
        [4, 3],
      ]),
    );
    setup([{ id: 'w4', laneId: 'lane-a', kind: 'burndown' }]);
    expect(screen.getByText('Burn-down · Lane A')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('img', { name: 'Burn-down chart' })).toBeTruthy());
    expect(fetchBurnup).toHaveBeenCalledWith('b1', { laneId: 'lane-a' }, undefined);
  });
});
