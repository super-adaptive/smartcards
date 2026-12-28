// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { closedLaneIds } from '../../shared/derive';
import { laneTops } from '../../shared/layout';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Lane } from '../../shared/types';
import { LaneHeader } from './LaneHeader';

afterEach(cleanup);

function setup(mutate: (board: Board) => void = () => {}) {
  const board = makeBoard();
  board.lanes[0] = {
    ...(board.lanes[0] as Lane),
    valueCards: [
      { id: 'v1', title: 'Goal one', target: null, achieved: null },
      { id: 'v2', title: 'Errors', target: { current: 5, target: 10, unit: '%' }, achieved: null },
    ],
  };
  mutate(board);
  const send = vi.fn();
  const lane = board.lanes[0] as Lane;
  render(
    <LaneHeader
      board={board}
      lane={lane}
      closed={false}
      tops={laneTops(board, closedLaneIds(board))}
      me={asPerson}
      send={send}
    />,
  );
  return { board, send };
}

test('progress bar width reflects current/target, clamped to 100%', () => {
  setup();
  expect(screen.getByTestId('vc-progress-v2').style.width).toBe('50%');
  cleanup();
  setup((b) => {
    (b.lanes[0] as Lane).valueCards[1]!.target = { current: 30, target: 10, unit: '%' };
  });
  expect(screen.getByTestId('vc-progress-v2').style.width).toBe('100%');
});

test('Mark achieved sends setAchieved for that value card only', async () => {
  const { send } = setup();
  const card = screen.getByTestId('vc-v2');
  await userEvent.click(within(card).getByRole('button', { name: 'Mark achieved' }));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    type: 'valueCard.setAchieved',
    laneId: 'lane-a',
    valueCardId: 'v2',
    achieved: true,
  });
});

test('an achieved value card shows who and when, and Undo achieved reverts it', async () => {
  const { send } = setup((b) => {
    (b.lanes[0] as Lane).valueCards[0]!.achieved = { by: asPerson, at: '2026-10-28T21:42:00' };
  });
  const card = screen.getByTestId('vc-v1');
  expect(card.textContent).toContain('✓ Achieved by Dylan · 28 Oct 21:42');
  await userEvent.click(within(card).getByRole('button', { name: 'Undo achieved' }));
  expect(send).toHaveBeenCalledWith({
    type: 'valueCard.setAchieved',
    laneId: 'lane-a',
    valueCardId: 'v1',
    achieved: false,
  });
});

test('ready-to-close hint shows when all cards are closed and goals are not achieved', () => {
  setup((b) => {
    b.cards = [cardFixture({ id: 'c1', statusId: 'done' }), cardFixture({ id: 'c2', statusId: 'done' })];
  });
  expect(screen.getByText('Ready to close?')).toBeTruthy();
  cleanup();
  setup((b) => {
    b.cards = [cardFixture({ id: 'c1', statusId: 'done' }), cardFixture({ id: 'c2', statusId: 'in-progress' })];
  });
  expect(screen.queryByText('Ready to close?')).toBeNull();
});

test('Tidy up moves only cards whose position changes', async () => {
  const { send } = setup((b) => {
    b.cards = [
      cardFixture({ id: 'ok', title: 'A', statusId: 'blocked', x: 20, y: 20 }),
      cardFixture({ id: 'moves', title: 'B', statusId: 'in-progress', x: 500, y: 100 }),
    ];
  });
  await userEvent.click(screen.getByRole('button', { name: 'Tidy up' }));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'card.move', cardId: 'moves', laneId: 'lane-a' }));
});

test('Tidy up of several cards is one batch, so one ⌘Z undoes it (#49)', async () => {
  const { send } = setup((b) => {
    b.cards = [
      cardFixture({ id: 'one', title: 'A', statusId: 'in-progress', x: 700, y: 40 }),
      cardFixture({ id: 'two', title: 'B', statusId: 'in-progress', x: 500, y: 100 }),
    ];
  });
  await userEvent.click(screen.getByRole('button', { name: 'Tidy up' }));
  expect(send).toHaveBeenCalledTimes(1);
  const sent = send.mock.calls[0]![0] as { type: string; commands: { cardId: string }[] };
  expect(sent.type).toBe('batch');
  expect(sent.commands.map((c) => c.cardId)).toEqual(['one', 'two']);
});

test('delete lane needs an inline confirm and only shows for an empty lane', async () => {
  const board = makeBoard();
  const send = vi.fn();
  render(
    <LaneHeader
      board={board}
      lane={board.lanes[1] as Lane}
      closed={false}
      tops={laneTops(board, closedLaneIds(board))}
      me={asPerson}
      send={send}
    />,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Delete lane' }));
  expect(send).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
  expect(send).toHaveBeenCalledWith({ type: 'lane.delete', laneId: 'lane-b' });
  cleanup();
  setup((b) => {
    b.cards = [cardFixture()];
  });
  expect(screen.queryByRole('button', { name: 'Delete lane' })).toBeNull();
});

test('Enter on the Cancel button cancels the edit instead of saving', async () => {
  const { send } = setup();
  await userEvent.click(within(screen.getByTestId('vc-v1')).getByRole('button', { name: 'Edit' }));
  await userEvent.type(screen.getByLabelText('Value card title'), ' changed');
  screen.getByRole('button', { name: 'Cancel' }).focus();
  await userEvent.keyboard('{Enter}');
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Value card title')).toBeNull();
});

test('Enter in the title input saves the edit', async () => {
  const { send } = setup();
  await userEvent.click(within(screen.getByTestId('vc-v1')).getByRole('button', { name: 'Edit' }));
  await userEvent.type(screen.getByLabelText('Value card title'), '!{Enter}');
  expect(send).toHaveBeenCalledWith({
    type: 'valueCard.update',
    laneId: 'lane-a',
    valueCardId: 'v1',
    patch: { title: 'Goal one!' },
  });
});

function closedLane(expanded: boolean) {
  const board = makeBoard();
  const stamp = { by: asPerson, at: '2026-10-28T21:00:00.000Z' };
  board.lanes[0] = {
    ...(board.lanes[0] as Lane),
    valueCards: [{ id: 'v1', title: 'Goal one', target: null, achieved: stamp }],
  };
  const send = vi.fn();
  const onToggle = vi.fn();
  const lane = board.lanes[0] as Lane;
  render(
    <LaneHeader
      board={board}
      lane={lane}
      closed={!expanded}
      fold={{ expanded, onToggle }}
      tops={laneTops(board, expanded ? new Set() : closedLaneIds(board))}
      me={asPerson}
      send={send}
    />,
  );
  return { send, onToggle };
}

test('a closed lane title is a fold toggle: a click toggles, Enter and Space too, F2 renames', async () => {
  const { onToggle, send } = closedLane(false);
  const title = screen.getByTestId('lane-title');
  expect(title.getAttribute('aria-expanded')).toBe('false');
  expect(title.textContent).toContain('▸');
  await userEvent.click(title);
  expect(onToggle).toHaveBeenCalledTimes(1);
  title.focus();
  await userEvent.keyboard('{Enter}');
  await userEvent.keyboard(' ');
  expect(onToggle).toHaveBeenCalledTimes(3);
  await userEvent.keyboard('{F2}');
  const input = screen.getByRole('textbox', { name: 'Lane title' });
  await userEvent.clear(input);
  await userEvent.type(input, 'Renamed{Enter}');
  expect(send).toHaveBeenCalledWith({ type: 'lane.update', laneId: 'lane-a', patch: { title: 'Renamed' } });
});

/** A closed lane whose fold state lives in the test, as it does in the canvas. */
function StatefulClosedLane({ unfolded = false, send = vi.fn() }: { unfolded?: boolean; send?: () => void }) {
  const board = makeBoard();
  board.lanes[0] = {
    ...(board.lanes[0] as Lane),
    valueCards: [{ id: 'v1', title: 'Goal one', target: null, achieved: { by: asPerson, at: '2026-10-28T21:00:00Z' } }],
  };
  const [expanded, setExpanded] = useState(unfolded);
  return (
    <LaneHeader
      board={board}
      lane={board.lanes[0] as Lane}
      closed={!expanded}
      fold={{ expanded, onToggle: () => setExpanded((x) => !x) }}
      tops={laneTops(board, expanded ? new Set() : closedLaneIds(board))}
      me={asPerson}
      send={send}
    />
  );
}

test('after a pointer fold, the rest of a double-click on what moved under the pointer renames, never un-achieves', () => {
  const send = vi.fn();
  render(<StatefulClosedLane unfolded send={send} />);
  const title = () => screen.getByTestId('lane-title');
  fireEvent.click(title(), { detail: 1 });
  expect(title().getAttribute('aria-expanded')).toBe('false');
  // The folded head is shorter: the second click lands on compact row 1's Undo achieved.
  const undo = screen.getByRole('button', { name: 'Undo achieved: Goal one' });
  fireEvent.click(undo, { detail: 2 });
  fireEvent.doubleClick(undo, { detail: 2 });
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Lane title' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Lane title' }), { key: 'Escape' });
  expect(title().getAttribute('aria-expanded')).toBe('true');
});

test('the fold guard only covers the double-click: later clicks and single clicks go through', async () => {
  const send = vi.fn();
  render(<StatefulClosedLane unfolded send={send} />);
  fireEvent.click(screen.getByTestId('lane-title'), { detail: 1 });
  const undo = screen.getByRole('button', { name: 'Undo achieved: Goal one' });
  // A deliberate single click on a control is never swallowed.
  fireEvent.click(undo, { detail: 1 });
  expect(send).toHaveBeenCalledTimes(1);
  await new Promise((r) => setTimeout(r, 650));
  fireEvent.click(undo, { detail: 2 });
  expect(send).toHaveBeenCalledTimes(2);
});

test('a keyboard fold toggles exactly once and arms no guard', () => {
  const send = vi.fn();
  render(<StatefulClosedLane unfolded send={send} />);
  fireEvent.click(screen.getByTestId('lane-title'), { detail: 0 });
  expect(screen.getByTestId('lane-title').getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Undo achieved: Goal one' }), { detail: 2 });
  expect(send).toHaveBeenCalledTimes(1);
});

test('a single click toggles at once, with no wait', () => {
  render(<StatefulClosedLane />);
  fireEvent.click(screen.getByTestId('lane-title'), { detail: 1 });
  expect(screen.getByTestId('lane-title').getAttribute('aria-expanded')).toBe('true');
});

test('a double-click on a closed lane title renames it and leaves the fold as it was', async () => {
  render(<StatefulClosedLane />);
  await userEvent.dblClick(screen.getByTestId('lane-title'));
  expect(screen.getByRole('textbox', { name: 'Lane title' })).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  expect(screen.getByTestId('lane-title').getAttribute('aria-expanded')).toBe('false');
});

test('a slow double-click (clicks 400 ms apart, still one double-click to the OS) renames without folding', async () => {
  render(<StatefulClosedLane />);
  const title = () => screen.getByTestId('lane-title');
  fireEvent.click(title(), { detail: 1 });
  // The first click has already unfolded the lane; nothing is pending.
  expect(title().getAttribute('aria-expanded')).toBe('true');
  await new Promise((r) => setTimeout(r, 400));
  fireEvent.click(title(), { detail: 2 });
  expect(title().getAttribute('aria-expanded')).toBe('true');
  fireEvent.doubleClick(title(), { detail: 2 });
  // The dblclick undid the first click's toggle and opened the editor.
  expect(screen.getByRole('textbox', { name: 'Lane title' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Lane title' }), { key: 'Escape' });
  expect(title().getAttribute('aria-expanded')).toBe('false');
});

test('two clicks further apart than a double-click are two toggles', async () => {
  render(<StatefulClosedLane />);
  fireEvent.click(screen.getByTestId('lane-title'), { detail: 1 });
  fireEvent.click(screen.getByTestId('lane-title'), { detail: 1 });
  expect(screen.getByTestId('lane-title').getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('textbox', { name: 'Lane title' })).toBeNull();
});

test('the rename keys are exposed: aria-keyshortcuts F2 and a description outside the name', () => {
  closedLane(false);
  const title = screen.getByRole('button', { name: 'Lane A', expanded: false });
  expect(title.getAttribute('aria-keyshortcuts')).toBe('F2');
  expect(document.getElementById(title.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    'Double-click or F2 to rename',
  );
});

test('an unfolded closed lane shows full value cards with Undo achieved, and no + value card', () => {
  closedLane(true);
  expect(screen.getByTestId('lane-title').getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByTestId('lane-title').textContent).toContain('▾');
  const vc = screen.getByTestId('vc-v1');
  expect(vc.className).toContain('vcard');
  expect(vc.className).not.toContain('vcard-compact');
  expect(within(vc).getByRole('button', { name: 'Undo achieved' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '+ value card' })).toBeNull();
});

test('an open lane title still edits on a single click', async () => {
  setup();
  const title = screen.getByTestId('lane-title');
  expect(title.hasAttribute('aria-expanded')).toBe(false);
  await userEvent.click(title);
  expect(screen.getByRole('textbox', { name: 'Lane title' })).toBeTruthy();
});

test('linked bar reads "3/4 cards" and replaces the target bar', () => {
  setup((b) => {
    b.statuses.push({ id: 'dropped', name: 'Dropped', color: '#999999', badge: '-', key: '6', role: 'dropped' });
    const mk = (id: string, statusId: string, v: string) => cardFixture({ id, statusId, valueCardIds: [v] });
    b.cards = [
      mk('a', 'done', 'v2'),
      mk('b', 'done', 'v2'),
      mk('c', 'done', 'v2'),
      mk('d', 'dropped', 'v2'),
      mk('e', 'not-started', 'v2'),
    ];
  });
  expect(screen.getByTestId('vc-linked-v2').textContent).toBe('3/4 cards');
  expect(screen.getByTestId('vc-progress-v2').style.width).toBe('75%');
  expect(screen.queryByText(/5 → 10/)).toBeNull();
});

test('the target bar shows without links', () => {
  setup();
  expect(screen.queryByTestId('vc-linked-v2')).toBeNull();
  expect(screen.getByText(/5 → 10/)).toBeTruthy();
});

describe('story map lane header', () => {
  const storyBoard = (): Board => {
    const board = makeBoard();
    board.type = 'story-map';
    board.storyMap = { mainBoardId: 'main', columns: {}, slice: 0 };
    board.lanes = [
      {
        id: 'story',
        title: 'Story map',
        height: 600,
        valueCards: [{ id: 'v1', title: 'Goal one', target: null, achieved: null }],
      },
    ];
    board.cards = [cardFixture({ id: 's1', laneId: 'story' })];
    return board;
  };
  const draw = (board: Board) =>
    render(
      <LaneHeader
        board={board}
        lane={board.lanes[0] as Lane}
        closed={false}
        tops={laneTops(board, closedLaneIds(board))}
        me={asPerson}
        send={vi.fn()}
      />,
    );

  test('a story map hides value cards, their add button and the lane deletion its type does not allow', () => {
    draw(storyBoard());
    expect(screen.queryByTestId('vc-v1')).toBeNull();
    expect(screen.queryByText('+ value card')).toBeNull();
    expect(screen.queryByText('Delete lane')).toBeNull();
    expect(screen.queryByTestId('lane-drag')).toBeNull();
    // What the type does allow stays: renaming the lane and tidying its cards.
    expect(screen.getByTestId('lane-title').textContent).toBe('Story map');
    expect(screen.getByText('Tidy up')).toBeTruthy();
  });

  test('a main board with the same lane keeps all of them', () => {
    const board = storyBoard();
    board.type = undefined;
    board.storyMap = undefined;
    board.cards = [];
    draw(board);
    expect(screen.getByTestId('vc-v1')).toBeTruthy();
    expect(screen.getByText('+ value card')).toBeTruthy();
    expect(screen.getByTestId('lane-drag')).toBeTruthy();
  });
});
