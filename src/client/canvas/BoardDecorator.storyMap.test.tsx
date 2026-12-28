// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EMPTY_FILTER } from '../../shared/defaults';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { BoardRole as EffectiveRole } from '../../shared/roles';
import { makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { ApiError, createStoryMap } from '../api';
import type { StoryMain } from '../storyMap/storyMap';
import { WithSession } from '../testSession';
import { BoardDecorator } from './BoardDecorator';
import { CanvasToolsContext, OverlayHostContext, StoryMainsContext } from './boardContexts';
import type { Roles } from './roles';
import { RolesContext } from './roles';

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  createStoryMap: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** A frame in the pane's view, below the canvas toolbar: its decorator is shown. */
const FRAME = { x: 0, y: 100, w: 1200, h: 600 };
/** The overlay host the decorator is portalled into, as the canvas element is. */
const host = () => {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
};

const toolbar = (board: Board, idle = true) =>
  render(
    <WithSession>
      <ReactFlowProvider initialWidth={1280} initialHeight={720}>
        <OverlayHostContext.Provider value={host()}>
          <BoardDecorator
            board={board}
            frame={FRAME}
            writes={{ run: vi.fn(), setNotice: vi.fn() }}
            checkIn={{ idle, joinable: false, start: vi.fn(), join: vi.fn() }}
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
            setSettingsOpen={vi.fn()}
            settingsButton={{ current: null }}
            addingFirstColumn={{ current: false }}
          />
        </OverlayHostContext.Provider>
      </ReactFlowProvider>
    </WithSession>,
  );

describe('story map toolbar', () => {
  const story = (): Board => ({
    ...makeBoard(),
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: {}, slice: 0 },
  });

  test('a story map hides the controls its type does not allow: check-in, lane and column creation', () => {
    toolbar(story());
    expect(screen.queryByText('+ Lane')).toBeNull();
    expect(screen.queryByTestId('column-add')).toBeNull();
    expect(screen.queryByText(/check-in/i)).toBeNull();
    // What a story map keeps.
    expect(screen.getByText(/^Filters/)).toBeTruthy();
  });

  test('a main board keeps them', () => {
    toolbar(makeBoard());
    expect(screen.getByText('+ Lane')).toBeTruthy();
    expect(screen.getByTestId('column-add')).toBeTruthy();
    expect(screen.getByText(/check-in/i)).toBeTruthy();
  });
});

describe('the Story map action', () => {
  const main = (): Board => ({ ...makeBoard(), id: 'main', title: 'Delivery', canvasId: 'ops' });
  const rolesOf = (...roles: [string, EffectiveRole][]): Roles => ({
    roles: new Map(roles),
    canvas: 'member',
    orgAdmin: false,
    override: null,
    policies: DEFAULT_POLICIES,
  });

  function open(
    board: Board,
    opts: {
      roles?: ReturnType<typeof rolesOf> | null;
      storyMaps?: ReadonlyMap<string, string>;
      mains?: ReadonlyMap<string, StoryMain>;
    } = {},
  ) {
    const showBoard = vi.fn();
    const run = vi.fn();
    const setNotice = vi.fn();
    const ui = (storyMaps: ReadonlyMap<string, string>) => (
      <RolesContext.Provider value={opts.roles === undefined ? null : opts.roles}>
        <StoryMainsContext.Provider value={opts.mains ?? new Map()}>
          <CanvasToolsContext.Provider
            value={{ addArea: null, storyMaps, boardIds: new Set(['main', 'other']), showBoard }}
          >
            <WithSession>
              <ReactFlowProvider initialWidth={1280} initialHeight={720}>
                <OverlayHostContext.Provider value={host()}>
                  <BoardDecorator
                    board={board}
                    frame={FRAME}
                    writes={{ run, setNotice }}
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
                    setSettingsOpen={vi.fn()}
                    settingsButton={{ current: null }}
                    addingFirstColumn={{ current: false }}
                  />
                </OverlayHostContext.Provider>
              </ReactFlowProvider>
            </WithSession>
          </CanvasToolsContext.Provider>
        </StoryMainsContext.Provider>
      </RolesContext.Provider>
    );
    const view = render(ui(opts.storyMaps ?? new Map()));
    return { showBoard, run, setNotice, rerender: (m: ReadonlyMap<string, string>) => view.rerender(ui(m)) };
  }
  const action = () => screen.getByTestId('story-map-open-main') as HTMLButtonElement;

  test('only a main board offers the Story map action: a brainstorm board does not', () => {
    open({ ...main(), type: 'brainstorm' }, { roles: rolesOf(['main', 'admin']) });
    expect(screen.queryByTestId('story-map-open-main')).toBeNull();
    expect(screen.queryByText('Story map')).toBeNull();
  });

  test('the Story map action creates or jumps; + Column asks for the lane (AC 1): an ADMIN who may write main creates once, then fits the view', async () => {
    vi.mocked(createStoryMap).mockResolvedValue({ id: 'main-map' } as never);
    const t = open(main(), { roles: rolesOf(['main', 'admin']) });
    expect(action().disabled).toBe(false);
    fireEvent.click(action());
    await waitFor(() => expect(t.showBoard).toHaveBeenCalledWith('main-map'));
    expect(createStoryMap).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createStoryMap).mock.calls[0]).toEqual([
      expect.objectContaining({ id: 'main', title: 'Delivery', canvasId: 'ops' }),
      new Set(['main', 'other']),
    ]);
    // Once it is on the canvas the same click only jumps to it.
    t.rerender(new Map([['main', 'main-map']]));
    fireEvent.click(action());
    expect(t.showBoard).toHaveBeenLastCalledWith('main-map');
    expect(createStoryMap).toHaveBeenCalledTimes(1);
  });

  test("the Story map action is disabled for someone who can't create it (F9): a reader with no story map yet", () => {
    const t = open(main(), { roles: rolesOf(['main', 'viewer']) });
    expect(action().disabled).toBe(true);
    expect(action().title).toBe('Making a story map needs the right to create boards and to edit this one');
    fireEvent.click(action());
    expect(createStoryMap).not.toHaveBeenCalled();
    expect(t.showBoard).not.toHaveBeenCalled();
  });

  test('creating is decided by createBoard on the canvas and write on the board', () => {
    // A member who only reads the board (a restricted one): the server asks write on it.
    open(main(), { roles: rolesOf(['main', 'viewer']) });
    expect(action().disabled).toBe(true);
    cleanup();
    // A member who may edit it.
    open(main(), { roles: rolesOf(['main', 'editor']) });
    expect(action().disabled).toBe(false);
  });

  test('under createBoard canvasAdmins a member who may edit is refused, a canvas admin is not', () => {
    const strict = { createCanvas: 'orgAdmins', createBoard: 'canvasAdmins' } as const;
    open(main(), { roles: { ...rolesOf(['main', 'editor']), policies: strict } });
    expect(action().disabled).toBe(true);
    cleanup();
    open(main(), { roles: { ...rolesOf(['main', 'editor']), canvas: 'admin', policies: strict } });
    expect(action().disabled).toBe(false);
  });

  test("once a story map exists the same EDITOR's click jumps to it, and a VIEWER may too", () => {
    for (const role of ['editor', 'viewer'] as const) {
      const t = open(main(), { roles: rolesOf(['main', role]), storyMaps: new Map([['main', 'main-map']]) });
      expect(action().disabled).toBe(false);
      fireEvent.click(action());
      expect(t.showBoard).toHaveBeenCalledWith('main-map');
      expect(createStoryMap).not.toHaveBeenCalled();
      cleanup();
    }
  });

  test('login off creates; the action is not on a story map; a refusal is said on the notice line', async () => {
    vi.mocked(createStoryMap).mockRejectedValue(new ApiError(403, 'your role does not allow this'));
    const t = open(main());
    fireEvent.click(action());
    await waitFor(() => expect(t.setNotice).toHaveBeenCalledWith('Your role has changed: this was not saved.'));
    expect(t.showBoard).not.toHaveBeenCalled();
    cleanup();
    open({ ...makeBoard(), id: 'map', type: 'story-map', storyMap: { mainBoardId: 'main', columns: {}, slice: 0 } });
    expect(screen.queryByTestId('story-map-open-map')).toBeNull();
    expect(screen.queryByTestId('story-map-open-main')).toBeNull();
  });

  describe('+ Column on a story map', () => {
    const map = (): Board => ({
      ...makeBoard(),
      id: 'map',
      type: 'story-map',
      storyMap: { mainBoardId: 'main', columns: { must: 'l1' }, slice: 0 },
    });
    const mains = new Map<string, StoryMain>([
      [
        'map',
        {
          title: 'Delivery',
          lanes: [
            { id: 'l1', title: 'Discovery' },
            { id: 'l2', title: 'Build' },
            { id: 'l3', title: 'Run' },
          ],
        },
      ],
    ]);

    test('asks for the main board lane, preselects the first unlinked lane and sends storyMap.addColumn', () => {
      const t = open(map(), { mains });
      fireEvent.click(screen.getByTestId('story-column-add'));
      const select = screen.getByTestId('story-column-lane-select') as HTMLSelectElement;
      expect(select.value).toBe('l2');
      expect([...select.options].map((o) => o.textContent)).toEqual(['Discovery', 'Build', 'Run']);
      fireEvent.change(select, { target: { value: 'l3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add column' }));
      expect(t.run).toHaveBeenCalledWith({
        type: 'storyMap.addColumn',
        column: { name: 'Column 3' },
        laneId: 'l3',
      });
    });

    test('is not offered to someone who may write the story map but only views the main board (F1)', () => {
      open(map(), { mains, roles: rolesOf(['map', 'editor'], ['main', 'viewer']) });
      expect(screen.queryByTestId('story-column-add')).toBeNull();
    });

    test('is offered when both boards can be written', () => {
      open(map(), { mains, roles: rolesOf(['map', 'editor'], ['main', 'editor']) });
      expect(screen.getByTestId('story-column-add')).toBeTruthy();
    });
  });
});
