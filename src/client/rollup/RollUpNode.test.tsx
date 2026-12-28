// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type NodeProps, ReactFlowProvider } from '@xyflow/react';
import { Profiler, type ReactNode, useLayoutEffect } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { addFigures, type Figures, type RollUpRow, ZERO_FIGURES } from '../../shared/rollup';
import { type FlowTestState, useFlowTestStore } from '../canvas/flowStoreTesting';
import { RolesContext } from '../canvas/roles';
import { MIN_W, pickAreaLayout } from './fit';
import { BORDER_PX, type RollUpFlowNode, RollUpJumpContext, RollUpNode } from './RollUpNode';
import type { RollUpTile } from './useRollUps';

afterEach(cleanup);

const fig = (over: Partial<Figures>): Figures => ({ ...ZERO_FIGURES, ...over });
const boardRow = (id: string, over: Partial<Figures> = {}, title = `Board ${id}`): RollUpRow => ({
  kind: 'board',
  boardId: id,
  title,
  figures: fig({
    cards: 10,
    open: 4,
    attention: 2,
    done: 3,
    dropped: 1,
    blocked: 1,
    goalsOpen: 3,
    goalsAchieved: 2,
    ...over,
  }),
  topGoals: [],
});
const storyRow = (id: string, title = 'Map'): RollUpRow => ({
  kind: 'storyMap',
  boardId: id,
  title,
  stories: 6,
  released: 2,
});

/** A tile of `w` x `h` screen px at zoom 1 (the pane is 1000 x 800, so any tile up to 976 x 672 is laid out whole). */
function makeTile(rows: RollUpRow[], over: Partial<RollUpTile> = {}, w = 600, h = 450): RollUpTile {
  const totals = rows.reduce((sum, r) => (r.kind === 'board' ? addFigures(sum, r.figures) : sum), ZERO_FIGURES);
  return {
    areaId: 'product',
    rect: { x: 0, y: 0, w, h },
    color: null,
    rollUp: {
      areaId: 'product',
      name: 'Product',
      boardIds: rows.map((r) => r.boardId),
      rows,
      totals,
      missing: rows.filter((r) => r.kind === 'missing').length,
      figures: null,
    },
    notLive: 0,
    notLiveIds: [],
    look: 'shown',
    fading: null,
    ...over,
  };
}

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
const InFlow = ({ children }: { children: ReactNode }) => (
  <ReactFlowProvider>
    <View />
    {children}
  </ReactFlowProvider>
);

const props = (tile: RollUpTile) =>
  ({ id: `rollup:${tile.areaId}`, data: { tile } }) as unknown as NodeProps<RollUpFlowNode>;
const mount = (tile: RollUpTile) =>
  render(
    <InFlow>
      <RollUpNode {...props(tile)} />
    </InFlow>,
  );
const layoutOf = () => screen.getByTestId('rollup-tile-product').dataset.layout;
const rowIds = () => screen.queryAllByTestId(/^rollup-row-board-/).map((el) => el.dataset.testid);

const attrs = (el: HTMLElement) => Object.fromEntries(Object.entries(el.dataset));

/** Four boards in title order (as `rollUp` gives them) and a story map: 8 blocked, 8 done of 38 counted (21 %). */
const FOUR = [
  boardRow('alpha', { cards: 10, done: 2, dropped: 0, blocked: 0 }, 'Alpha'),
  boardRow('beta', { cards: 10, done: 2, dropped: 1, blocked: 2 }, 'Beta'),
  boardRow('delta', { cards: 10, done: 2, dropped: 1, blocked: 4 }, 'Delta'),
  boardRow('gamma', { cards: 10, done: 2, dropped: 0, blocked: 2 }, 'Gamma'),
  storyRow('map'),
];

describe('RollUpNode lays out what fits its box', () => {
  test('carries the layout picked for its box', () => {
    mount(makeTile(FOUR));
    const picked = pickAreaLayout({ boards: 4, storyMaps: 1, linkRows: 0, solo: false }, { w: 594, h: 444 });
    expect(layoutOf()).toBe(picked.layout);
    expect(layoutOf()).toBe('full');
  });

  test('full: the area total, then the boards most blocked first then by title, the story map last', () => {
    mount(makeTile(FOUR));
    const totals = screen.getByTestId('rollup-totals-product');
    expect(totals.textContent).toContain('21% done');
    expect(totals.textContent).toContain('8 blocked');
    expect(attrs(totals)).toMatchObject({ cards: '40', done: '8', dropped: '2', blocked: '8' });
    expect(rowIds()).toEqual([
      'rollup-row-board-delta',
      'rollup-row-board-beta',
      'rollup-row-board-gamma',
      'rollup-row-board-alpha',
      'rollup-row-board-map',
    ]);
    const delta = screen.getByTestId('rollup-row-board-delta');
    expect(delta.textContent).toContain('Delta');
    expect(delta.textContent).toContain('4 blocked');
    expect(delta.textContent).toContain('22% done');
    expect(attrs(delta)).toMatchObject({ cards: '10', done: '2', dropped: '1', blocked: '4' });
    expect(screen.getByTestId('rollup-row-board-map').textContent).toContain('2 of 6 stories released');
    expect(attrs(screen.getByTestId('rollup-row-board-map'))).toMatchObject({ stories: '6', released: '2' });
  });

  test('every row is as tall as the layout measured it, in flow units', () => {
    mount(makeTile(FOUR));
    const head = screen.getByTestId('rollup-totals-product');
    expect(head.style.height).toBe('22px');
    expect(head.style.fontSize).toBe('15px');
  });

  test('bars: one bar per board and no board titles', () => {
    mount(makeTile(FOUR, {}, 106, 156));
    expect(layoutOf()).toBe('bars');
    const tile = screen.getByTestId('rollup-tile-product');
    for (const title of ['Alpha', 'Beta', 'Delta', 'Gamma', 'Map']) expect(tile.textContent).not.toContain(title);
    expect(rowIds()).toHaveLength(4);
  });

  test('a solo area’s row shows no numbers of its own', () => {
    mount(makeTile([boardRow('b1', { blocked: 3 })]));
    expect(layoutOf()).toBe('full');
    expect(screen.getByTestId('rollup-row-board-b1').textContent).not.toContain('blocked');
    expect(screen.getByTestId('rollup-row-board-b1').textContent).not.toContain('%');
  });

  test('a long name without spaces is truncated with an ellipsis and changes no layout', () => {
    const long = 'X'.repeat(60);
    mount(makeTile([boardRow('b1'), boardRow('b2')], {}, 200, 200));
    const plain = layoutOf();
    cleanup();
    mount(makeTile([boardRow('b1', {}, long), boardRow('b2')], {}, 200, 200));
    const name = screen.getByText(long);
    expect(name.style.textOverflow).toBe('ellipsis');
    expect(name.style.whiteSpace).toBe('nowrap');
    expect(name.style.overflow).toBe('hidden');
    expect(layoutOf()).toBe(plain);
  });

  test('the area’s title stands above the tile, outside its box', () => {
    mount(makeTile(FOUR));
    const title = screen.getByTestId('rollup-area-title-product');
    expect(title.textContent).toBe('Product');
    expect(title.closest('.rollup-fit')).toBeNull();
    expect(screen.getByTestId('rollup-totals-product').textContent).not.toContain('Product');
  });

  test('the border is the area’s colour', () => {
    mount(makeTile(FOUR, { color: 'teal' }));
    expect(screen.getByTestId('rollup-tile-product').style.borderColor).toBe('rgb(20, 184, 166)');
  });

  test('an area whose boards have only dropped cards shows – for its percentage', () => {
    mount(makeTile([boardRow('b1', { cards: 3, open: 0, attention: 0, done: 0, dropped: 3, blocked: 0 })]));
    const totals = screen.getByTestId('rollup-totals-product');
    expect(totals.textContent).toContain('–');
    expect(totals.textContent).not.toContain('%');
  });

  test('bar: the button holding only the bar is named by the area', () => {
    mount(makeTile(FOUR, {}, 300, 16));
    expect(layoutOf()).toBe('bar');
    const total = screen.getByTestId('rollup-totals-product');
    expect(total.getAttribute('aria-label')).toBe('Product');
    expect(total.getAttribute('title')).toBe('Product');
  });

  test('bar in a box too small for it: the padding, then the bar give way, so nothing passes the border', () => {
    for (const h of [10, 16, 22]) {
      mount(makeTile(FOUR, {}, 300, h));
      expect(layoutOf()).toBe('bar');
      const fit = screen.getByTestId('rollup-tile-product').querySelector<HTMLElement>('.rollup-fit') as HTMLElement;
      const total = screen.getByTestId('rollup-totals-product');
      const barline = total.querySelector<HTMLElement>('.rollup-barline') as HTMLElement;
      expect(2 * Number.parseFloat(fit.style.paddingTop) + Number.parseFloat(barline.style.height)).toBeLessThanOrEqual(
        h - 6 + 1e-9,
      );
      for (const el of total.querySelectorAll<HTMLElement>('.rollup-bar, .rollup-dot'))
        expect(Number.parseFloat(el.style.height)).toBeLessThanOrEqual(Number.parseFloat(barline.style.height));
      cleanup();
    }
  });

  test('cuts rows it can’t fit, then + n more', () => {
    const rows = Array.from({ length: 15 }, (_, i) => boardRow(`b${String(i).padStart(2, '0')}`));
    mount(makeTile(rows, {}, 306, 356));
    expect(layoutOf()).toBe('full');
    expect(rowIds()).toHaveLength(5);
    expect(screen.getByTestId('rollup-row-more-product').textContent).toBe('+ 10 more');
  });

  for (const [layout, w, h] of [
    ['full', 600, 450],
    ['line', 210, 150],
  ] as const)
    test(`${layout}: not-live boards are counted in the header${layout === 'full' ? ' and marked' : ''}; a board not held says Not loaded`, () => {
      const rows: RollUpRow[] = [boardRow('b1'), boardRow('b2'), { kind: 'missing', boardId: 'gone', title: 'Gone' }];
      mount(makeTile(rows, { notLive: 1, notLiveIds: ['b2'] }, w, h));
      expect(layoutOf()).toBe(layout);
      expect(screen.getByTestId('rollup-totals-product').textContent).toContain('1 board not live');
      // The one-line row has no room for the mark beside its figures: the header's count says it.
      if (layout === 'full')
        expect(within(screen.getByTestId('rollup-row-board-b2')).getByTestId('rollup-not-live-b2')).toBeTruthy();
      else expect(screen.queryByTestId('rollup-not-live-b2')).toBeNull();
      expect(screen.queryByTestId('rollup-not-live-b1')).toBeNull();
      expect(screen.getByTestId('rollup-row-board-gone').textContent).toContain('Not loaded');
    });

  test('line at its least width, worst case: % done is never the thing cut, the not-live count gives way first', () => {
    // Not live, a three-digit blocked count and a share on every row; the header holds the count and the pill too.
    const rows = [
      boardRow('b1', { cards: 200, done: 37, dropped: 0, blocked: 123 }),
      boardRow('b2', { cards: 200, done: 90, dropped: 0, blocked: 12 }),
      boardRow('b3', { cards: 200, done: 200, dropped: 0, blocked: 0 }),
    ];
    mount(makeTile(rows, { notLive: 3, notLiveIds: ['b1', 'b2', 'b3'] }, MIN_W.line + 2 * BORDER_PX, 160));
    expect(layoutOf()).toBe('line');
    // The rows carry name, blocked and %, and no mark that would push the % out.
    for (const id of ['b1', 'b2', 'b3']) expect(screen.queryByTestId(`rollup-not-live-${id}`)).toBeNull();
    expect(screen.getByTestId('rollup-row-board-b1').textContent).toContain('123 blocked');
    expect(screen.getByTestId('rollup-row-board-b1').textContent).toContain('18%');
    // In the header the % keeps its width; the not-live count truncates.
    const head = screen.getByTestId('rollup-totals-product');
    const pct = within(head).getByText('done', { exact: false });
    expect(pct.style.flex).toBe('0 0 auto');
    const count = within(head).getByText('3 boards not live');
    expect(count.style.flex).toBe('0 1 auto');
    expect(count.style.minWidth).toBe('0px');
  });

  test('says nothing about liveness when every board is live', () => {
    mount(makeTile([boardRow('b1')]));
    expect(screen.getByTestId('rollup-totals-product').textContent).not.toContain('not live');
  });
});

describe('RollUpNode type figures', () => {
  const share = (id: string, name: string, count: number, pct: number) => ({ id, name, color: '#000', count, pct });
  test('the summed Internal and External rows', () => {
    mount(
      makeTile([boardRow('b1'), boardRow('b2')], {
        rollUp: {
          ...makeTile([boardRow('b1'), boardRow('b2')]).rollUp,
          figures: {
            internal: { total: 5, types: [share('blocks', 'Blocks', 5, 100)] },
            external: {
              total: 3,
              out: [share('needs', 'Needs', 2, 67)],
              in: [share('needs', 'Needed by', 1, 33)],
            },
          },
        },
      }),
    );
    expect(layoutOf()).toBe('full-links');
    expect(screen.getByTestId('rollup-internal-product-blocks').dataset).toMatchObject({ count: '5', pct: '100' });
    expect(screen.getByTestId('rollup-out-product-needs').dataset).toMatchObject({ count: '2', pct: '67' });
    expect(screen.getByTestId('rollup-in-product-needs').textContent).toContain('Needed by');
  });

  test('none of it while the area has no figures', () => {
    mount(makeTile([boardRow('b1')]));
    expect(screen.queryByText('Internal')).toBeNull();
  });
});

describe('RollUpNode is read-only and never stops the canvas moving', () => {
  const roles = (orgAdmin: boolean, group: 'admin' | 'editor' | 'viewer') => ({
    roles: new Map(),
    groups: new Map([['product', group]]),
    orgAdmin,
  });
  for (const [label, value] of [
    ['login off', null],
    ['viewer', roles(false, 'viewer')],
    ['editor', roles(false, 'editor')],
    ['admin', roles(false, 'admin')],
    ['superadmin', roles(true, 'admin')],
  ] as const) {
    test(`a tile has no write affordance for ${label}`, () => {
      const rows = Array.from({ length: 14 }, (_, i) => boardRow(`x${String(i).padStart(2, '0')}`));
      const { container } = render(
        <RolesContext.Provider value={value as never}>
          <InFlow>
            <RollUpNode {...props(makeTile(rows))} />
          </InFlow>
        </RolesContext.Provider>,
      );
      expect(container.querySelectorAll('input, textarea, select, [contenteditable], [draggable="true"]')).toHaveLength(
        0,
      );
      const ids = [...container.querySelectorAll('button')].map((b) => b.getAttribute('data-testid') ?? '');
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) expect(id).toMatch(/^rollup-(totals|row-board|row-more)-/);
    });
  }

  test('never carries a nopan, nodrag or nowheel class', () => {
    const { container } = mount(makeTile([boardRow('b1'), boardRow('b2')]));
    expect(container.querySelectorAll('.nopan, .nodrag, .nowheel')).toHaveLength(0);
  });
});

describe('the rows follow the zoom in 5 % steps', () => {
  test('a render counter changes once while the zoom moves within one step', () => {
    let renders = 0;
    const tile = makeTile([boardRow('b1')], {}, 6000, 4500);
    render(
      <InFlow>
        <Profiler id="node" onRender={() => renders++}>
          <RollUpNode {...props(tile)} />
        </Profiler>
      </InFlow>,
    );
    const head = () => screen.getByTestId('rollup-totals-product');
    const fontAt = (z: number) => {
      act(() => view.set({ transform: [0, 0, z] }));
      return head().style.fontSize;
    };
    fontAt(0.1);
    const settled = renders;
    const first = head().style.fontSize;
    for (const z of [0.1005, 0.101, 0.1015, 0.102]) expect(fontAt(z)).toBe(first);
    expect(renders).toBe(settled);
    // A zoom a few steps away changes the font.
    expect(fontAt(0.06)).not.toBe(first);
    expect(renders).toBeGreaterThan(settled);
  });
});

describe('jumping from a tile (PR11-RF6)', () => {
  const manyRows = Array.from({ length: 14 }, (_, i) => boardRow(`m${String(i).padStart(2, '0')}`));
  const mountWithJump = (tile: RollUpTile) => {
    const jump = vi.fn();
    render(
      <InFlow>
        <RollUpJumpContext.Provider value={jump}>
          <RollUpNode {...props(tile)} />
        </RollUpJumpContext.Provider>
      </InFlow>,
    );
    return jump;
  };

  test('a row, the header and "+ n more" each jump to their own source', async () => {
    const jump = mountWithJump(makeTile([boardRow('b1', { blocked: 9 }), ...manyRows]));
    await userEvent.click(screen.getByTestId('rollup-row-board-b1'));
    expect(jump).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'board', boardId: 'b1' }));
    await userEvent.click(screen.getByTestId('rollup-totals-product'));
    expect(jump).toHaveBeenLastCalledWith({ kind: 'tile', areaId: 'product' });
    await userEvent.click(screen.getByTestId('rollup-row-more-product'));
    expect(jump).toHaveBeenLastCalledWith({ kind: 'tile', areaId: 'product' });
    expect(jump).toHaveBeenCalledTimes(3);
  });

  test('a modified click on a tile does nothing (⌥, ⌃, ⇧, ⌘)', async () => {
    const jump = mountWithJump(makeTile([boardRow('b1', { blocked: 9 }), ...manyRows]));
    const ids = ['rollup-row-board-b1', 'rollup-totals-product', 'rollup-row-more-product'];
    for (const id of ids)
      for (const mod of ['altKey', 'ctrlKey', 'shiftKey', 'metaKey'] as const)
        await act(async () => {
          screen.getByTestId(id).dispatchEvent(new MouseEvent('click', { bubbles: true, [mod]: true }));
        });
    expect(jump).not.toHaveBeenCalled();
  });

  test('rows answer Enter and Space as they answer a click', async () => {
    const jump = mountWithJump(makeTile([boardRow('b1')]));
    screen.getByTestId('rollup-row-board-b1').focus();
    await userEvent.keyboard('{Enter}');
    expect(jump).toHaveBeenCalledTimes(1);
    await userEvent.keyboard(' ');
    expect(jump).toHaveBeenCalledTimes(2);
  });

  test('without a canvas around it a click is harmless', async () => {
    mount(makeTile([boardRow('b1')]));
    await userEvent.click(screen.getByTestId('rollup-row-board-b1'));
  });
});

describe('the box stays in view while its tile does', () => {
  test('follows the viewport without a render, and is the pane minus its insets', () => {
    let renders = 0;
    const tile = makeTile([boardRow('b1')], {}, 20000, 20000);
    const { container } = render(
      <InFlow>
        <Profiler id="n" onRender={() => renders++}>
          <RollUpNode {...props(tile)} />
        </Profiler>
      </InFlow>,
    );
    act(() => view.set({ transform: [0, 0, 0.5] }));
    const box = () => container.querySelector<HTMLElement>('.rollup-fit');
    const z = 1.05 ** Math.round(Math.log(0.5) / Math.log(1.05));
    // Offsets are measured from inside the tile's border: 3 px at the zoom step nearest 0.5.
    const border = 3 / z;
    const offset = () => (box()?.style.transform.match(/-?[\d.]+/g) ?? []).map(Number);
    expect(offset()[0]).toBeCloseTo(24 - border, 3);
    expect(offset()[1]).toBeCloseTo(112 - border, 3);
    expect(Number.parseFloat(box()?.style.width ?? '')).toBeCloseTo(976 / z, 1);
    expect(Number.parseFloat(box()?.style.height ?? '')).toBeCloseTo(672 / z, 1);
    const settled = renders;
    // Panned so flow x 3000, y 2000 is at the corner: the box moves there, and nothing renders.
    act(() => view.set({ transform: [-1500, -1000, 0.5] }));
    expect(offset()[0]).toBeCloseTo(3024 - border, 3);
    expect(offset()[1]).toBeCloseTo(2112 - border, 3);
    expect(renders).toBe(settled);
  });
});
