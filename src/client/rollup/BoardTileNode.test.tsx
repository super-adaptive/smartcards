// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type NodeProps, ReactFlowProvider } from '@xyflow/react';
import { type ReactNode, useLayoutEffect } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { type BoardTileFigures, ZERO_FIGURES } from '../../shared/rollup';
import { PeopleContext } from '../canvas/boardContexts';
import { type FlowTestState, useFlowTestStore } from '../canvas/flowStoreTesting';
import { type BoardTileFlowNode, BoardTileNode } from './BoardTileNode';
import { type BoardFitContent, boardLayoutSize, pickBoardLayout, ROW_PX, ROW_TEXT } from './fit';
import { RollUpJumpContext } from './RollUpNode';
import type { BoardTile } from './useRollUps';

afterEach(cleanup);

const row = (id: string, name: string, count: number, pct: number) => ({ id, name, color: '#123456', count, pct });

const FIGURES: BoardTileFigures = {
  figures: { ...ZERO_FIGURES, cards: 10, open: 6, done: 4, blocked: 2, goalsOpen: 3, goalsAchieved: 1 },
  topGoals: [{ laneId: 'l1', valueCardId: 'g1', title: 'Goal one' }],
  storyMap: null,
  statuses: [row('todo', 'To do', 6, 60), row('done', 'Done', 4, 40), row('stuck', 'Stuck', 0, 0)],
  internal: { total: 4, types: [row('blocks', 'Blocks', 3, 75), row('relates-to', 'Relates to', 1, 25)] },
  external: {
    total: 3,
    out: [row('blocks', 'Blocks', 2, 67)],
    in: [row('blocks', 'Blocked by', 1, 33)],
  },
};

const EMPTY: BoardTileFigures = {
  ...FIGURES,
  statuses: [],
  internal: { total: 0, types: [] },
  external: { total: 0, out: [], in: [] },
  topGoals: [],
};

const STORY: BoardTileFigures = { ...FIGURES, storyMap: { stories: 7, released: 2 } };

/** What the tile measures `FIGURES` with. */
const CONTENT: BoardFitContent = {
  loaded: true,
  story: false,
  topGoals: 1,
  statuses: 3,
  externalRows: 2,
  internalRows: 2,
};

/** A tile of `w` x `h` flow units; at zoom 1 on the 1000 x 800 pane, any tile up to 982 x 678 is laid out whole. */
const tile = (over: Partial<BoardTile> = {}, w = 800, h = 600): BoardTile => ({
  boardId: 'b1',
  rect: { x: 0, y: 0, w, h },
  title: 'Checkout',
  figures: FIGURES,
  admins: [],
  notLive: false,
  look: 'shown',
  fading: null,
  ...over,
});

const people = new Map([
  ['u1', { id: 'u1', name: 'Ann', email: null, kind: 'member' as const, disabled: false }],
  ['u2', { id: 'u2', name: 'Bob', email: null, kind: 'member' as const, disabled: false }],
]);

/** Sets any state of the React Flow store it sits in; starts at zoom 1 on a 1000 x 800 pane. */
const view = { set: (_s: FlowTestState) => {} };
function View() {
  const store = useFlowTestStore();
  useLayoutEffect(() => {
    view.set = (st) => store.setState(st);
    store.setState({ transform: [0, 0, 1], width: 1000, height: 800 });
  }, [store]);
  return null;
}

function mount(t: BoardTile, jump: (r: unknown) => void = () => {}, children?: ReactNode) {
  return render(
    <PeopleContext.Provider value={people}>
      <RollUpJumpContext.Provider value={jump}>
        <ReactFlowProvider>
          <View />
          <BoardTileNode {...({ id: 'x', data: { tile: t } } as unknown as NodeProps<BoardTileFlowNode>)} />
          {children}
        </ReactFlowProvider>
      </RollUpJumpContext.Provider>
    </PeopleContext.Provider>,
  );
}

const root = () => screen.getByTestId('board-tile-b1');
const layoutOf = () => root().dataset.layout;
const box = () => root().querySelector<HTMLElement>('.rollup-fit') as HTMLElement;
const sectionTitles = () => [...root().querySelectorAll('.share-title')].map((e) => e.textContent);
const px = (v: string) => Number.parseFloat(v);

/** An element's drawn height: its own `height` style, or (a section) the stack of its children, which has no gap. */
function drawnHeight(el: HTMLElement): number {
  if (el.style.height) return px(el.style.height);
  return [...el.children].reduce((s, c) => s + drawnHeight(c as HTMLElement), 0);
}

describe('BoardTileNode lays out what fits its box', () => {
  test('carries the layout picked for its box', () => {
    mount(tile());
    expect(layoutOf()).toBe(pickBoardLayout(CONTENT, { w: 794, h: 594 }));
    expect(layoutOf()).toBe('full');
  });

  test('full: head, summary and bar, top goals, Statuses, External (Out, In), Internal, the chart', () => {
    mount(tile({ admins: ['u1'], notLive: true }));
    expect(sectionTitles()).toEqual(['Top goals', 'Statuses', 'External', 'Internal']);
    const order = [...root().querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(order).toEqual([
      'board-tile-head-b1',
      'board-tile-admin-b1',
      'board-tile-not-live-b1',
      'board-tile-summary-b1',
      'board-tile-blocked-b1',
      'board-tile-goals-b1',
      'board-tile-goal-b1-g1',
      'board-tile-status-b1-todo',
      'board-tile-status-b1-done',
      'board-tile-status-b1-stuck',
      'board-tile-out-b1-blocks',
      'board-tile-in-b1-blocks',
      'board-tile-internal-b1-blocks',
      'board-tile-internal-b1-relates-to',
      'board-tile-chart-b1',
    ]);
    expect(screen.getByTestId('board-tile-summary-b1').textContent).toBe(
      '40% done · 2 blocked · goals 3 open, 1 achieved',
    );
    expect(screen.getByTestId('board-tile-blocked-b1').dataset.count).toBe('2');
    expect(screen.getByTestId('board-tile-goals-b1').dataset).toMatchObject({ open: '3', achieved: '1' });
    expect(root().querySelectorAll('.rollup-bar')).toHaveLength(1);
    expect(screen.getByTestId('board-tile-status-b1-todo').dataset).toMatchObject({ count: '6', pct: '60' });
    expect(screen.getByTestId('board-tile-status-b1-stuck').dataset.count).toBe('0');
    expect(screen.getByTestId('board-tile-internal-b1-blocks').dataset).toMatchObject({ count: '3', pct: '75' });
    const out = screen.getByTestId('board-tile-out-b1-blocks');
    expect(out.textContent).toContain('Out');
    expect(out.querySelector('.share-name')?.textContent).toBe('Blocks');
    const inn = screen.getByTestId('board-tile-in-b1-blocks');
    expect(inn.textContent).toContain('In');
    expect(inn.querySelector('.share-name')?.textContent).toBe('Blocked by');
    expect(screen.getByTestId('board-tile-goal-b1-g1').textContent).toBe('Goal one');
    expect(screen.getByTestId('board-tile-chart-b1').getAttribute('aria-hidden')).toBe('true');
  });

  test('a board with no counted card reads – done', () => {
    const none = { ...FIGURES, figures: { ...ZERO_FIGURES, cards: 2, dropped: 2 } };
    mount(tile({ figures: none }));
    expect(screen.getByTestId('board-tile-summary-b1').textContent).toMatch(/^– done · 0 blocked/);
  });

  test('every row of a full tile is as tall as the layout measured it, in flow units', () => {
    mount(tile());
    const fit = box();
    const rows = [...fit.children] as HTMLElement[];
    const pad = ROW_PX.pad;
    expect(px(fit.style.padding)).toBe(pad);
    expect(px(fit.style.gap)).toBe(ROW_PX.gap);
    const stacked = rows.reduce((s, el) => s + drawnHeight(el), 0) + ROW_PX.gap * (rows.length - 1) + 2 * pad;
    expect(stacked).toBe(boardLayoutSize('full', CONTENT).h);

    const head = screen.getByTestId('board-tile-head-b1').parentElement as HTMLElement;
    expect(head.style).toMatchObject({ height: '22px', fontSize: '15px', lineHeight: '1.25' });
    expect(screen.getByTestId('board-tile-summary-b1').style).toMatchObject({
      height: `${ROW_PX.summary}px`,
      fontSize: `${ROW_TEXT.summary.fontPx}px`,
      lineHeight: `${ROW_TEXT.summary.lineHeight}`,
    });
    // The goals take only what is left: sharing the shrinking with them cut the % done by a hair, to "43% do…".
    expect(screen.getByTestId('board-tile-goals-b1').style).toMatchObject({ flexGrow: '1', flexBasis: '0px' });
    for (const title of root().querySelectorAll<HTMLElement>('.share-title'))
      expect(title.style).toMatchObject({ height: '18px', fontSize: '12px', lineHeight: '1.3' });
    expect(screen.getByTestId('board-tile-goal-b1-g1').style).toMatchObject({ height: '20px', fontSize: '14px' });
    for (const id of ['status-b1-todo', 'status-b1-stuck', 'out-b1-blocks', 'in-b1-blocks', 'internal-b1-blocks'])
      expect(screen.getByTestId(`board-tile-${id}`).style).toMatchObject({ height: '18px', fontSize: '12px' });
    expect(screen.getByTestId('board-tile-chart-b1').style.height).toBe('96px');
  });

  test('rows are written in flow units at the stepped zoom', () => {
    mount(tile({}, 1600, 1200));
    act(() => view.set({ transform: [0, 0, 0.5] }));
    const z = 1.05 ** Math.round(Math.log(0.5) / Math.log(1.05));
    expect(px(screen.getByTestId('board-tile-summary-b1').style.height)).toBeCloseTo(ROW_PX.summary / z, 3);
    expect(px(screen.getByTestId('board-tile-summary-b1').style.fontSize)).toBeCloseTo(12 / z, 3);
  });

  test('empty sections are left out', () => {
    mount(tile({ figures: EMPTY }));
    expect(layoutOf()).toBe('full');
    expect(sectionTitles()).toEqual([]);
    expect(screen.getByTestId('board-tile-chart-b1')).toBeTruthy();
  });

  test('summary: only the head, the summary line and the bar', () => {
    mount(tile({}, 300, 86));
    expect(layoutOf()).toBe(pickBoardLayout(CONTENT, { w: 294, h: 80 }));
    expect(layoutOf()).toBe('summary');
    expect(screen.getByTestId('board-tile-head-b1').textContent).toBe('Checkout');
    expect(screen.getByTestId('board-tile-summary-b1')).toBeTruthy();
    expect(root().querySelectorAll('.rollup-bar')).toHaveLength(1);
    expect(sectionTitles()).toEqual([]);
    expect(screen.queryByTestId('board-tile-goal-b1-g1')).toBeNull();
    expect(screen.queryByTestId('board-tile-chart-b1')).toBeNull();
  });

  test('goals: the summary and the top goals, no statuses', () => {
    mount(tile({}, 300, 130));
    expect(layoutOf()).toBe('goals');
    expect(sectionTitles()).toEqual(['Top goals']);
  });

  test('compact: the title, the bar and a red count dot', () => {
    mount(tile({}, 120, 60));
    expect(layoutOf()).toBe('compact');
    expect(screen.getByTestId('board-tile-head-b1').textContent).toBe('Checkout');
    expect(root().querySelector('.rollup-dot')?.textContent).toBe('2');
    expect(root().querySelectorAll('.rollup-bar')).toHaveLength(1);
    expect(screen.queryByTestId('board-tile-summary-b1')).toBeNull();
    cleanup();
    mount(tile({ figures: { ...FIGURES, figures: { ...FIGURES.figures, blocked: 0 } } }, 120, 60));
    expect(root().querySelector('.rollup-dot')).toBeNull();
  });

  test('bar: the bar and a red dot when blocked, still a jump to the board', async () => {
    const jump = vi.fn();
    mount(tile({}, 50, 40), jump);
    expect(layoutOf()).toBe('bar');
    expect(root().querySelectorAll('.rollup-bar')).toHaveLength(1);
    expect(root().querySelector('.rollup-dot')).toBeTruthy();
    expect(root().textContent).not.toContain('Checkout');
    await userEvent.click(screen.getByTestId('board-tile-head-b1'));
    expect(jump).toHaveBeenLastCalledWith({ kind: 'boardTile', boardId: 'b1' });
  });

  test('bar: the button holding only the bar is named by the board, in every case', () => {
    for (const figures of [FIGURES, STORY, null]) {
      mount(tile({ figures }, 50, 40));
      expect(layoutOf()).toBe('bar');
      const button = screen.getByTestId('board-tile-head-b1');
      expect(button.getAttribute('aria-label')).toBe('Checkout');
      expect(button.getAttribute('title')).toBe('Checkout');
      cleanup();
    }
  });

  test('bar in a box too small for it: the padding, then the bar give way, so nothing passes the border', () => {
    for (const [figures, h] of [
      [FIGURES, 10],
      [FIGURES, 18],
      [STORY, 12],
      [null, 9],
    ] as const) {
      mount(tile({ figures }, 800, h));
      expect(layoutOf()).toBe('bar');
      const inner = h - 6;
      const bar = screen.getByTestId('board-tile-head-b1');
      const drawn = 2 * px(box().style.paddingTop) + px(bar.style.height);
      expect(drawn).toBeLessThanOrEqual(inner + 1e-9);
      expect(px(box().style.height)).toBe(inner);
      for (const el of bar.querySelectorAll<HTMLElement>('.rollup-barline, .rollup-bar'))
        expect(px(el.style.height)).toBeLessThanOrEqual(px(bar.style.height));
      cleanup();
    }
  });

  test('a long title is cut with an ellipsis; the Not live badge stays whole', () => {
    const long = 'X'.repeat(80);
    mount(tile({ title: long, notLive: true }, 200, 200));
    const name = screen.getByText(long);
    expect(name.style).toMatchObject({ textOverflow: 'ellipsis', whiteSpace: 'nowrap', overflow: 'hidden' });
    expect(screen.getByTestId('board-tile-not-live-b1').style.flex).toBe('0 0 auto');
  });
});

describe('BoardTileNode story maps and boards not held', () => {
  test('story-full: the head, stories and released', () => {
    mount(tile({ figures: STORY }, 300, 200));
    expect(layoutOf()).toBe('story-full');
    expect(screen.getByTestId('board-tile-stories-b1').dataset.count).toBe('7');
    expect(screen.getByTestId('board-tile-stories-b1').textContent).toContain('7');
    expect(screen.getByTestId('board-tile-released-b1').dataset.count).toBe('2');
    expect(screen.queryByText('Internal')).toBeNull();
    expect(screen.queryByTestId('board-tile-blocked-b1')).toBeNull();
  });

  test('story-line: the head and R/S released', () => {
    mount(tile({ figures: STORY }, 300, 75));
    expect(layoutOf()).toBe('story-line');
    expect(screen.getByTestId('board-tile-released-b1').textContent).toBe('2/7 released');
    expect(screen.queryByTestId('board-tile-stories-b1')).toBeNull();
  });

  test('story-title: the title alone', () => {
    mount(tile({ figures: STORY }, 300, 45));
    expect(layoutOf()).toBe('story-title');
    expect(screen.getByTestId('board-tile-head-b1').textContent).toBe('Checkout');
    expect(screen.queryByTestId('board-tile-released-b1')).toBeNull();
  });

  test('a board that is not held says Not loaded and has no figure rows', () => {
    mount(tile({ figures: null }));
    expect(layoutOf()).toBe('not-loaded');
    expect(screen.getByTestId('board-tile-not-loaded-b1').textContent).toBe('Not loaded');
    expect(document.querySelectorAll('.share-row')).toHaveLength(0);
    expect(screen.getByTestId('board-tile-head-b1').textContent).toBe('Checkout');
  });
});

describe('BoardTileNode head, placement and jumps', () => {
  test('the admin chip reads the first name and +N; none without admins', () => {
    mount(tile({ admins: ['u1', 'u2'] }));
    expect(screen.getByTestId('board-tile-admin-b1').textContent).toBe('Ann +1');
    cleanup();
    mount(tile({ admins: [] }));
    expect(screen.queryByTestId('board-tile-admin-b1')).toBeNull();
  });

  test('the title and the admin chip share the head row, ahead of the first section', () => {
    mount(tile({ admins: ['u1'] }));
    const head = screen.getByTestId('board-tile-head-b1').parentElement as HTMLElement;
    expect(head.className).toContain('board-tile-head-row');
    expect(head.contains(screen.getByTestId('board-tile-admin-b1'))).toBe(true);
    const statuses = screen.getByText('Statuses');
    expect(head.compareDocumentPosition(statuses) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(head.contains(statuses)).toBe(false);
  });

  test('a board that is not subscribed says Not live', () => {
    mount(tile({ notLive: true }));
    expect(screen.getByTestId('board-tile-not-live-b1').textContent).toBe('Not live');
    cleanup();
    mount(tile());
    expect(screen.queryByTestId('board-tile-not-live-b1')).toBeNull();
  });

  test('a tile larger than the pane: the box is the pane minus its insets, placed in the rect inside the border', () => {
    mount(tile({}, 3000, 3000));
    // The pane's inset corner (12, 56) less the 3 px border, from the inner corner of the tile.
    expect(box().style.transform).toBe('translate(9px, 53px)');
    expect(box().style.width).toBe('976px');
    expect(box().style.height).toBe('672px');
  });

  test('the head, the summary and the rows jump to the board, a goal to its lane, a modifier click to nothing', async () => {
    const jump = vi.fn();
    mount(tile(), jump);
    const user = userEvent.setup();
    const board = { kind: 'boardTile', boardId: 'b1' };
    for (const id of [
      'head-b1',
      'summary-b1',
      'status-b1-todo',
      'out-b1-blocks',
      'in-b1-blocks',
      'internal-b1-blocks',
    ]) {
      jump.mockClear();
      await user.click(screen.getByTestId(`board-tile-${id}`));
      expect(jump).toHaveBeenLastCalledWith(board);
    }
    await user.click(screen.getByTestId('board-tile-goal-b1-g1'));
    expect(jump).toHaveBeenLastCalledWith({ kind: 'goal', boardId: 'b1', laneId: 'l1' });
    jump.mockClear();
    await user.keyboard('{Meta>}');
    await user.click(screen.getByTestId('board-tile-status-b1-todo'));
    await user.keyboard('{/Meta}');
    expect(jump).not.toHaveBeenCalled();
  });
});
