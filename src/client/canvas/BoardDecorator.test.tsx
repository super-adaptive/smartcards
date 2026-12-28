// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, expect, test, vi } from 'vitest';
import { EMPTY_FILTER } from '../../shared/defaults';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { BoardRole } from '../../shared/roles';
import { makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { WithSession } from '../testSession';
import { BoardDecorator } from './BoardDecorator';
import { CanvasToolsContext, OverlayHostContext } from './boardContexts';
import { LodContext } from './CardNode';
import { useFlowTestStore } from './flowStoreTesting';
import { type Roles, RolesContext } from './roles';
import type { Lod } from './zoom';

afterEach(cleanup);

const rolesOf = (role: BoardRole): Roles => ({
  roles: new Map([['b1', role]]),
  canvas: 'member',
  orgAdmin: false,
  override: null,
  policies: DEFAULT_POLICIES,
});

let store: ReturnType<typeof useFlowTestStore> | null = null;
function GrabStore() {
  store = useFlowTestStore();
  return null;
}

function show(
  opts: { board?: Board; lod?: Lod; roles?: Roles | null; frame?: { x: number; y: number; w: number; h: number } } = {},
) {
  const host = document.createElement('div');
  document.body.append(host);
  const toggleBoardViews = vi.fn();
  const setSettingsOpen = vi.fn();
  render(
    <WithSession>
      <RolesContext.Provider value={opts.roles ?? null}>
        <CanvasToolsContext.Provider
          value={{ addArea: null, toggleBoardViews, boardViewsOf: null, showBoard: vi.fn() }}
        >
          <ReactFlowProvider initialWidth={1280} initialHeight={720}>
            <GrabStore />
            <OverlayHostContext.Provider value={host}>
              <LodContext.Provider value={opts.lod ?? 'close'}>
                <BoardDecorator
                  board={opts.board ?? { ...makeBoard(), id: 'b1' }}
                  frame={opts.frame ?? { x: 0, y: 100, w: 1200, h: 600 }}
                  writes={{ run: vi.fn(), setNotice: vi.fn() }}
                  checkIn={{ idle: true, joinable: false, start: vi.fn(), join: vi.fn() }}
                  prefs={
                    {
                      filter: EMPTY_FILTER,
                      setFilter: vi.fn(),
                      baseline: { kind: 'last-check-in' },
                      setBaseline: vi.fn(),
                    } as never
                  }
                  filtersOpen={false}
                  setFiltersOpen={vi.fn()}
                  settingsOpen={false}
                  setSettingsOpen={setSettingsOpen}
                  settingsButton={{ current: null }}
                  addingFirstColumn={{ current: false }}
                />
              </LodContext.Provider>
            </OverlayHostContext.Provider>
          </ReactFlowProvider>
        </CanvasToolsContext.Provider>
      </RolesContext.Provider>
    </WithSession>,
  );
  return { host, toggleBoardViews, setSettingsOpen };
}

const decorator = () => screen.getByTestId('board-decorator');

test('BoardDecorator renders nothing at Far', () => {
  show({ lod: 'far' });
  expect(screen.queryByTestId('board-decorator')).toBeNull();
  expect(screen.queryByText('+ Lane')).toBeNull();
});

test('renders the board items in the overlay host, on the frame', () => {
  const { host, toggleBoardViews, setSettingsOpen } = show();
  const bar = decorator();
  expect(host.contains(bar)).toBe(true);
  expect(bar.dataset.board).toBe('b1');
  for (const label of ['+ Lane', '+ Column', 'Story map', 'Filters', 'Settings', '▶ Start check-in', 'Board views'])
    expect(screen.getByRole('button', { name: label }), label).toBeTruthy();
  // None of the canvas's: those are on the canvas toolbar.
  expect(screen.queryByTestId('views-button')).toBeNull();
  expect(screen.queryByText(/^Animations/)).toBeNull();
  fireEvent.click(screen.getByTestId('board-views-button'));
  expect(toggleBoardViews).toHaveBeenCalledWith('b1');
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(setSettingsOpen).toHaveBeenCalledWith(true);
});

test('hides what the role refuses', () => {
  show({ roles: rolesOf('viewer') });
  expect(screen.queryByText('+ Lane')).toBeNull();
  expect(screen.queryByTestId('column-add')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  expect(screen.queryByText(/Start check-in/)).toBeNull();
  // A reader still filters and jumps.
  expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
  expect(screen.getByTestId('board-views-button')).toBeTruthy();
  cleanup();
  show({ roles: rolesOf('editor') });
  expect(screen.getByText('+ Lane')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
});

test('hides what the board type refuses (boardAllows)', () => {
  show({
    board: { ...makeBoard(), id: 'b1', type: 'story-map', storyMap: { mainBoardId: 'm', columns: {}, slice: 0 } },
  });
  expect(screen.queryByText('+ Lane')).toBeNull();
  expect(screen.queryByTestId('column-add')).toBeNull();
  expect(screen.queryByText(/check-in/i)).toBeNull();
});

/** The bar's width as the browser would lay it out (jsdom lays out nothing). */
function barWidth(px: number) {
  const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'board-decorator' ? px : 0;
  });
  return () => spy.mockRestore();
}

test("sits just above the frame, left-aligned, follows the camera and never leaves the frame's width; waits under the toolbar while the frame top is up, hidden while the frame is off the pane", () => {
  const restore = barWidth(300);
  show({ frame: { x: 100, y: 200, w: 800, h: 600 } });
  const bar = decorator();
  expect(bar.style.display).toBe('');
  // Zoom 1: the bar's bottom on the frame's top (200 less its 28 px), its left on the frame's left.
  expect(bar.style.transform).toBe('translate(100px, 172px)');
  // At zoom 0.25 the frame's top (50) is under the toolbar: the bar waits below it (56); the view moved 40 px right.
  act(() => store?.setState({ transform: [40, 0, 0.25] }));
  expect(bar.style.transform).toBe('translate(65px, 56px)');
  // The frame's top scrolled up off the pane, the frame still on it: the bar waits under the toolbar.
  act(() => store?.setState({ transform: [0, -400, 1] }));
  expect(bar.style.display).toBe('');
  expect(bar.style.transform).toBe('translate(100px, 56px)');
  // A frame running off the left: the bar waits 8 px from the pane's edge, on the frame.
  act(() => store?.setState({ transform: [-500, 0, 1] }));
  expect(bar.style.transform).toBe('translate(8px, 172px)');
  // Less of the frame on the pane than the bar is wide (its right at 200): the bar leaves with it, never past its right.
  act(() => store?.setState({ transform: [-700, 0, 1] }));
  expect(bar.style.transform).toBe(`translate(${200 - 300}px, 172px)`);
  // A frame far to the right: the bar stays on its frame's left, cut off by the pane, never over a neighbour.
  act(() => store?.setState({ transform: [1100, 0, 1] }));
  expect(bar.style.transform).toBe('translate(1200px, 172px)');
  // The frame off the pane, above or to the right: not shown.
  act(() => store?.setState({ transform: [0, -800, 1] }));
  expect(bar.style.display).toBe('none');
  act(() => store?.setState({ transform: [2000, 0, 1] }));
  expect(bar.style.display).toBe('none');
  act(() => store?.setState({ transform: [0, 0, 1] }));
  expect(bar.style.display).toBe('');
  restore();
});

test("docks under the canvas toolbar's measured bottom, so a toolbar that wraps never covers it", () => {
  show({ frame: { x: 100, y: 200, w: 800, h: 600 } });
  const flow = document.createElement('div');
  const toolbar = document.createElement('div');
  toolbar.setAttribute('data-canvas-toolbar', '');
  flow.append(toolbar);
  document.body.append(flow);
  vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 10,
    right: 900,
    bottom: 94,
    width: 900,
    height: 84,
    x: 0,
    y: 10,
    toJSON() {},
  });
  // A wrapped toolbar is two rows tall: 94 px from the pane's top. It is read when the pane is resized.
  act(() => store?.setState({ domNode: flow as HTMLDivElement, width: 1200 }));
  act(() => store?.setState({ transform: [0, -400, 1] }));
  expect(decorator().style.transform).toBe('translate(100px, 94px)');
});

test('a wheel over the bar goes on to the pane, so the canvas scrolls under it', () => {
  show();
  const flow = document.createElement('div');
  const pane = document.createElement('div');
  pane.className = 'react-flow__pane';
  flow.append(pane);
  document.body.append(flow);
  act(() => store?.setState({ domNode: flow as HTMLDivElement }));
  const seen: WheelEvent[] = [];
  pane.addEventListener('wheel', (e) => seen.push(e));
  const wheel = new WheelEvent('wheel', { deltaY: 40, clientX: 5, clientY: 6, bubbles: true, cancelable: true });
  screen.getByRole('button', { name: 'Filters' }).dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ deltaY: 40, clientX: 5, clientY: 6 });
});
