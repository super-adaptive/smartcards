// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { COMMON_COLUMN_ICONS } from '../../shared/columns';

const api = vi.hoisted(() => ({
  searchIconPacks: vi.fn(async (_q: string, _pack?: string, _signal?: AbortSignal) => ({
    ids: [] as string[],
    more: 0,
  })),
}));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { DEFAULT_POLICIES } from '../../shared/org';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Command, ZoneDef } from '../../shared/types';
import type { StoryMain } from '../storyMap/storyMap';
import { storyMapFixture } from '../storyMap/storyMapTesting';
import { StoryMainsContext } from './boardContexts';
import { addColumn, ColumnEditor, ColumnHeaders, StoryColumnAdder } from './ColumnHeaders';
import { COLUMN_ICON_COMPONENTS } from './columnIcon';
import { RolesContext } from './roles';

afterEach(cleanup);
beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {};
});

const lastSent = (send: ReturnType<typeof vi.fn>) => send.mock.calls.at(-1)?.[0] as Command;

function setup(mutate: (b: Board) => void = () => {}, viewer = false) {
  const board = makeBoard(); // must (0, 900) and nice (900, 500)
  mutate(board);
  const send = vi.fn();
  const ui = <ColumnHeaders board={board} headerWidth={260} contentWidth={1400} total={480} send={send} />;
  render(
    viewer ? (
      <RolesContext.Provider
        value={{
          roles: new Map([[board.id, 'viewer']]),
          canvas: null,
          orgAdmin: false,
          override: null,
          policies: DEFAULT_POLICIES,
        }}
      >
        {ui}
      </RolesContext.Provider>
    ) : (
      ui
    ),
  );
  return { board, send };
}

test('each column shows its name, description, icon or logo and tint', () => {
  setup((b) => {
    b.zones[0] = { ...(b.zones[0] as ZoneDef), icon: 'Users', color: 'teal', description: 'Payments team' };
    b.zones[1] = { ...(b.zones[1] as ZoneDef), image: 'data:image/png;base64,iVBORw0KGgo=' };
  });
  const must = screen.getByTestId('column-head-must');
  expect(must.textContent).toContain('Must');
  expect(must.title).toBe('Payments team');
  expect(must.querySelector('[data-icon="Users"]')).not.toBeNull();
  expect(screen.getByTestId('column-tint-must').className).toContain('tint-teal');
  expect(screen.getByTestId('column-head-nice').querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png/);
  expect(screen.queryByTestId('column-tint-nice')).toBeNull();
});

test('a board without columns draws no header row', () => {
  setup((b) => {
    b.zones = [];
  });
  expect(document.querySelector('.column-head')).toBeNull();
});

test('"+ Column" asks the server for a column named after the count (the server places it)', () => {
  expect(addColumn(makeBoard())).toEqual({ type: 'zone.add', zone: { name: 'Column 3' } });
});

test('viewers see the headers but cannot edit or resize', () => {
  setup(() => {}, true);
  expect(screen.getByTestId('column-head-must').textContent).toContain('Must');
  expect(screen.queryByRole('button', { name: /Column Must/ })).toBeNull();
  expect(screen.queryByTestId('column-resize-must')).toBeNull();
});

test('dragging a column edge resizes it and moves the next column along', () => {
  const { send } = setup();
  const handle = screen.getByTestId('column-resize-must');
  fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: 200, pointerId: 1 });
  expect(screen.getByTestId('column-resize-guide')).toBeTruthy();
  fireEvent.pointerUp(handle, { clientX: 200, pointerId: 1 });
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { width: 1000 } });
});

test("the last column reaches the lanes' right edge, so no strip belongs to no column", () => {
  setup((b) => {
    b.zones = [
      { id: 'must', name: 'Must', x: 0, width: 400 },
      { id: 'nice', name: 'Nice', x: 400, width: 300 },
    ];
  });
  expect(screen.getByTestId('column-head-nice').style.width).toBe('1000px');
});

test('narrowing the last column narrows the lanes with it, in one step', () => {
  const { send } = setup(); // nice: 900..1400, the lanes' edge
  const handle = screen.getByTestId('column-resize-nice');
  fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
  fireEvent.pointerUp(handle, { clientX: 400, pointerId: 1 });
  expect(lastSent(send)).toEqual({
    type: 'batch',
    commands: [
      { type: 'zone.update', zoneId: 'nice', patch: { width: 400 } },
      { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 1300 } } },
    ],
  });
});

test('a column never shrinks past one of its cards', () => {
  const { send } = setup((b) => {
    b.cards = [cardFixture({ zoneId: 'must', x: 300 })]; // right edge 300 + 200 + 20 gap
  });
  const handle = screen.getByTestId('column-resize-must');
  fireEvent.pointerDown(handle, { clientX: 1000, pointerId: 1 });
  fireEvent.pointerUp(handle, { clientX: 0, pointerId: 1 });
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { width: 520 } });
});

function editor(mutate: (b: Board) => void = () => {}) {
  const board = makeBoard();
  mutate(board);
  const send = vi.fn();
  const onClose = vi.fn();
  render(
    <ColumnEditor
      board={board}
      zone={board.zones[0] as ZoneDef}
      anchor={{ left: 10, bottom: 10 }}
      send={send}
      onClose={onClose}
    />,
  );
  return { send, onClose };
}

test('the editor renames, picks an icon and a tint', () => {
  const { send } = editor();
  const name = screen.getByRole('textbox', { name: 'Column name' });
  fireEvent.change(name, { target: { value: 'Team Payments' } });
  fireEvent.blur(name);
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { name: 'Team Payments' } });
  fireEvent.click(screen.getByRole('button', { name: 'Icon Rocket' }));
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { icon: 'Rocket' } });
  fireEvent.click(screen.getByRole('button', { name: 'Violet' }));
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { color: 'violet' } });
  fireEvent.click(screen.getByRole('button', { name: 'No colour' }));
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { color: null } });
});

test('the icon search narrows the grid', () => {
  editor();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'chart' } });
  const titles = screen.getAllByRole('button', { name: /^Icon / }).map((b) => b.title);
  expect(titles.slice(0, 3)).toEqual(['ChartBar', 'ChartLine', 'ChartPie']);
  expect(titles.every((t) => t.toLowerCase().includes('chart'))).toBe(true);
});

test('moving a column right swaps it with its neighbour', () => {
  const { send } = editor();
  expect(screen.getByRole('button', { name: 'Move column left' })).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('button', { name: 'Move column right' }));
  expect(lastSent(send)).toEqual({ type: 'zone.move', zoneId: 'must', step: 1 });
});

test('deleting a column that still holds cards explains why and sends nothing', () => {
  const { send } = editor((b) => {
    b.cards = [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2' }), cardFixture({ id: 'c3' })];
  });
  fireEvent.click(screen.getByRole('button', { name: 'Delete column' }));
  expect(screen.getByRole('status').textContent).toBe('Move its 3 cards out first.');
  expect(send).not.toHaveBeenCalled();
});

test('every common icon draws without loading', () => {
  expect(Object.keys(COLUMN_ICON_COMPONENTS).sort()).toEqual([...COMMON_COLUMN_ICONS].sort());
});

test('a column with an icon outside the common set draws it once loaded', async () => {
  setup((b) => {
    b.zones[0] = { ...(b.zones[0] as ZoneDef), icon: 'Store' };
  });
  const must = screen.getByTestId('column-head-must');
  await waitFor(() => expect(must.querySelector('svg[data-icon="Store"]')).not.toBeNull());
});

test('the icon search finds any Lucide icon, and picking it sends its name', () => {
  const { send } = editor();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'store' } });
  fireEvent.click(screen.getByRole('button', { name: 'Icon Store' }));
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { icon: 'Store' } });
});

test('a broad icon search shows the first 120 and says how many more there are', () => {
  editor();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'a' } });
  expect(screen.getAllByRole('button', { name: /^Icon / })).toHaveLength(120);
  expect(screen.getByText(/^\d+ more, narrow the search$/)).toBeTruthy();
});

test('a pack search asks the server after a pause and offers its icons', async () => {
  api.searchIconPacks.mockResolvedValueOnce({ ids: ['tabler:building-store', 'tabler:shopping-bag'], more: 3 });
  const { send } = editor();
  fireEvent.change(screen.getByRole('combobox', { name: 'Icon pack' }), { target: { value: 'tabler' } });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'store' } });
  const pick = await screen.findByRole('button', { name: 'Icon tabler:building-store' });
  expect(api.searchIconPacks).toHaveBeenLastCalledWith('store', 'tabler', expect.any(AbortSignal));
  // One pack chosen: no Lucide icons beside its own.
  expect(screen.getAllByRole('button', { name: /^Icon / }).map((b) => b.title)).toEqual([
    'tabler:building-store',
    'tabler:shopping-bag',
  ]);
  expect(screen.getByText('3 more, narrow the search')).toBeTruthy();
  const badge = pick.querySelector('[data-icon="tabler:building-store"]') as HTMLElement;
  expect(badge.style.maskImage || badge.style.getPropertyValue('-webkit-mask-image')).toContain(
    '/api/icons/tabler/building-store.svg',
  );
  fireEvent.click(pick);
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { icon: 'tabler:building-store' } });
});

test('with all packs a search shows Lucide matches first, then the packs', async () => {
  api.searchIconPacks.mockResolvedValueOnce({ ids: ['mdi:store'], more: 0 });
  editor();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'store' } });
  expect(screen.getByRole('button', { name: 'Icon Store' })).toBeTruthy();
  await screen.findByRole('button', { name: 'Icon mdi:store' });
  const titles = screen.getAllByRole('button', { name: /^Icon / }).map((b) => b.title);
  expect(titles.at(-1)).toBe('mdi:store');
  expect(titles.indexOf('Store')).toBeLessThan(titles.indexOf('mdi:store'));
  expect(api.searchIconPacks).toHaveBeenLastCalledWith('store', undefined, expect.any(AbortSignal));
});

test('Lucide alone never asks the server; a pack with nothing typed lists that pack', async () => {
  api.searchIconPacks.mockClear();
  editor();
  fireEvent.change(screen.getByRole('combobox', { name: 'Icon pack' }), { target: { value: 'lucide' } });
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: 'store' } });
  await new Promise((r) => setTimeout(r, 250));
  expect(api.searchIconPacks).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), { target: { value: '' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Icon pack' }), { target: { value: 'simple-icons' } });
  await waitFor(() => expect(api.searchIconPacks).toHaveBeenCalledWith('', 'simple-icons', expect.any(AbortSignal)));
});

test('before a search the grid shows the common icons, and the chosen one when it is not common', () => {
  editor((b) => {
    b.zones[0] = { ...(b.zones[0] as ZoneDef), icon: 'Store' };
  });
  const titles = screen.getAllByRole('button', { name: /^Icon / }).map((b) => b.title);
  expect(titles).toEqual(['Store', ...COMMON_COLUMN_ICONS]);
});

test('closing with Escape saves the name being typed', () => {
  const { send, onClose } = editor();
  const name = screen.getByRole('textbox', { name: 'Column name' });
  name.focus();
  fireEvent.change(name, { target: { value: 'Typed' } });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(lastSent(send)).toEqual({ type: 'zone.update', zoneId: 'must', patch: { name: 'Typed' } });
  expect(onClose).toHaveBeenCalled();
});

test('closing without typing never writes back a name someone else changed meanwhile', () => {
  const board = makeBoard();
  const send = vi.fn();
  const onClose = vi.fn();
  const ui = (zone: ZoneDef) => (
    <ColumnEditor board={board} zone={zone} anchor={{ left: 10, bottom: 10 }} send={send} onClose={onClose} />
  );
  const { rerender } = render(ui(board.zones[0] as ZoneDef));
  screen.getByRole('textbox', { name: 'Column name' }).focus();
  rerender(ui({ ...(board.zones[0] as ZoneDef), name: 'Renamed by B' }));
  expect(screen.getByRole('textbox', { name: 'Column name' })).toHaveProperty('value', 'Renamed by B');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(send).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

describe('story map columns', () => {
  const mapBoard = (): Board => {
    const board = makeBoard();
    board.id = 'map';
    board.type = 'story-map';
    board.storyMap = { mainBoardId: 'main', columns: { must: 'l1' }, slice: 0 };
    return board;
  };
  const mains = (lane: string): ReadonlyMap<string, StoryMain> =>
    new Map([['map', { title: 'Delivery', lanes: [{ id: 'l1', title: lane }] }]]);
  const draw = (board: Board, m: ReadonlyMap<string, StoryMain>) => (
    <StoryMainsContext.Provider value={m}>
      <ColumnHeaders board={board} headerWidth={260} contentWidth={1400} total={480} send={vi.fn()} />
    </StoryMainsContext.Provider>
  );

  test("a column header shows its main board lane, live with the lane's title", () => {
    const board = mapBoard();
    const view = render(draw(board, mains('Search')));
    expect(screen.getByTestId('story-column-lane-must').textContent).toBe('→ Search');
    // A column that feeds no lane (or one whose main board hasn't loaded) says nothing.
    expect(screen.queryByTestId('story-column-lane-nice')).toBeNull();
    view.rerender(draw(board, mains('Reports')));
    expect(screen.getByTestId('story-column-lane-must').textContent).toBe('→ Reports');
    view.rerender(draw(board, new Map()));
    expect(screen.queryByTestId('story-column-lane-must')).toBeNull();
  });

  test('a main board has no lane chip on its columns', () => {
    render(draw(makeBoard(), mains('Search')));
    expect(document.querySelector('[data-testid^="story-column-lane-"]')).toBeNull();
  });

  test("a column's editor on a story map has no Delete column (the type refuses zone.remove)", () => {
    render(
      <ColumnEditor
        board={mapBoard()}
        zone={mapBoard().zones[0]!}
        anchor={{ left: 0, bottom: 0 }}
        send={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText('Delete column')).toBeNull();
    cleanup();
    render(
      <ColumnEditor
        board={makeBoard()}
        zone={makeBoard().zones[0]!}
        anchor={{ left: 0, bottom: 0 }}
        send={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Delete column')).toBeTruthy();
  });
});

describe('story map column editing', () => {
  const anchor = { left: 0, bottom: 0 };

  test('Remove column on a story map sends storyMap.removeColumn, not zone.remove', () => {
    const board = storyMapFixture();
    const send = vi.fn();
    const onClose = vi.fn();
    render(<ColumnEditor board={board} zone={board.zones[0]!} anchor={anchor} send={send} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove column' }));
    expect(send).toHaveBeenCalledWith({ type: 'storyMap.removeColumn', zoneId: 'a' });
    expect(onClose).toHaveBeenCalled();
  });

  test('a column that still holds a card or a released item is not removed: it says why and sends nothing', () => {
    const board = storyMapFixture({ s1: ['a', 0] });
    const send = vi.fn();
    render(<ColumnEditor board={board} zone={board.zones[0]!} anchor={anchor} send={send} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove column' }));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('Move its 1 item out first.');
  });

  test("a main board's editor keeps Delete column and gains no Remove column", () => {
    render(
      <ColumnEditor
        board={makeBoard()}
        zone={makeBoard().zones[0]!}
        anchor={anchor}
        send={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Remove column' })).toBeNull();
    expect(screen.getByText('Delete column')).toBeTruthy();
  });
});

describe('StoryColumnAdder', () => {
  const main: StoryMain = {
    title: 'Delivery',
    lanes: [
      { id: 'l1', title: 'Discovery' },
      { id: 'l2', title: 'Build' },
    ],
  };
  const adder = (board: Board, send = vi.fn(), onClose = vi.fn()) => {
    render(
      <StoryColumnAdder board={board} main={main} anchor={{ left: 0, bottom: 0 }} send={send} onClose={onClose} />,
    );
    return { send, onClose };
  };

  test('preselects the first lane no column feeds; when every lane has one it offers the first (lanes may have several)', () => {
    const board = { ...storyMapFixture(), storyMap: { mainBoardId: 'main', columns: { a: 'l1' }, slice: 0 } };
    adder(board);
    expect((screen.getByTestId('story-column-lane-select') as HTMLSelectElement).value).toBe('l2');
    cleanup();
    adder(storyMapFixture()); // both lanes already feed a column
    expect((screen.getByTestId('story-column-lane-select') as HTMLSelectElement).value).toBe('l1');
    expect((screen.getByRole('button', { name: 'Add column' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a main board with no lanes has nothing to feed: Add waits and says why', () => {
    render(
      <StoryColumnAdder
        board={storyMapFixture()}
        main={{ title: 'Delivery', lanes: [] }}
        anchor={{ left: 0, bottom: 0 }}
        send={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect((screen.getByRole('button', { name: 'Add column' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('Delivery has no lanes to feed yet.');
  });

  test('Add sends storyMap.addColumn with the name typed and the lane chosen, then closes', () => {
    const board = { ...storyMapFixture(), storyMap: { mainBoardId: 'main', columns: { a: 'l1' }, slice: 0 } };
    const { send, onClose } = adder(board);
    expect((screen.getByTestId('story-column-lane-select') as HTMLSelectElement).value).toBe('l2');
    fireEvent.change(screen.getByLabelText('Column name'), { target: { value: ' Checkout ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add column' }));
    expect(send).toHaveBeenCalledWith({ type: 'storyMap.addColumn', column: { name: 'Checkout' }, laneId: 'l2' });
    expect(onClose).toHaveBeenCalled();
  });

  test('Escape closes it without sending', () => {
    const board = { ...storyMapFixture(), storyMap: { mainBoardId: 'main', columns: {}, slice: 0 } };
    const { send, onClose } = adder(board);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
