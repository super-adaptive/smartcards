import { Panel, useReactFlowStoreApi } from '@xyflow/react';
import { type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BRAINSTORM_TYPE, boardTypeOf, MAIN_BOARD_TYPE } from '../../shared/boardTypes/registry';
import { archivedOf, unsentOf } from '../../shared/brainstorm';
import type { Rect } from '../../shared/layout';
import { can } from '../../shared/permissions';
import type { Baseline, Board, Command } from '../../shared/types';
import { createStoryMap, errorText } from '../api';
import { CheckInStart } from '../checkin/CheckInBar';
import type { useCheckIn } from '../checkin/useCheckIn';
import { ImportButton } from '../import/ImportDocument';
import { activeFilterCount, FilterBar, type useFilterPrefs } from '../toolbar/FilterBar';
import { boardAllows } from './boardAllows';
import {
  CanvasToolsContext,
  DECORATOR_H,
  LinksContext,
  OverlayHostContext,
  StoryMainsContext,
  TOOLBAR_BOTTOM,
} from './boardContexts';
import { LodContext } from './CardNode';
import { addColumn, StoryColumnAdder } from './ColumnHeaders';
import { LinkRequests } from './LinkRequests';
import { linkRequests } from './links';
import { frameId } from './nodeIds';
import { createsBoard, RolesContext, useBoardAccess } from './roles';
import type { BoardWrites } from './useBoardWrites';
import './BoardDecorator.css';

/** The bar's height: its buttons keep their size at every zoom. */
const BAR_H = DECORATOR_H;
/** Room kept free at the pane's edges when the frame runs past them. */
const EDGE = 8;

interface Props {
  board: Board;
  /** The board's frame on the canvas, in flow coordinates: the decorator sits just above it. */
  frame: Rect;
  writes: Pick<BoardWrites, 'run' | 'setNotice'>;
  checkIn: Pick<ReturnType<typeof useCheckIn>, 'idle' | 'joinable' | 'start' | 'join'>;
  /** The viewer's filter and baseline for this board. */
  prefs: ReturnType<typeof useFilterPrefs>;
  filtersOpen: boolean;
  setFiltersOpen: (open: boolean) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  settingsButton: React.RefObject<HTMLButtonElement | null>;
  /** Set when "+ Column" gives the board its first column, so the view can make room for the header row. */
  addingFirstColumn: { current: boolean };
  /** A document import into this board wrote a change (#54): it joins the undo stack. */
  onImported?: (boardId: string, change: { seq: number; inverse: Command | null } | null) => void;
}

/**
 * "Requests (N)": the links waiting on this board and those it sent, in a popover mounted only while open. Shown when
 * there is something to list; N counts those waiting on this board.
 */
export function RequestsButton({ boardId }: { boardId: string }) {
  const { links } = useContext(LinksContext);
  const { asked, sent } = useMemo(() => linkRequests(links, boardId), [links, boardId]);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // Focus moves into the popover when it opens and back to the button when it closes; Escape and a press outside
  // close it, and Escape goes no further (the canvas would take it for its own).
  useEffect(() => {
    if (!open) return;
    pop.current?.focus();
    const close = () => {
      setOpen(false);
      button.current?.focus();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !button.current?.contains(t)) close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);
  if (!open && asked.length + sent.length === 0) return null;
  return (
    <span className="link-requests-anchor">
      <button
        type="button"
        ref={button}
        data-testid="link-requests-button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Links asked of this board and sent from it"
        onClick={() => setOpen(!open)}
      >
        {`Requests${asked.length ? ` (${asked.length})` : ''}`}
      </button>
      {open && (
        <div
          ref={pop}
          className="link-requests-pop"
          role="dialog"
          aria-label="Link requests"
          tabIndex={-1}
          data-no-shortcuts=""
        >
          <LinkRequests boardId={boardId} />
        </div>
      )}
    </span>
  );
}

/**
 * "Story map" on a main board: fits the view to the board's story map, or makes it first. Making one needs the right to
 * create a board on the canvas (`createBoard`: its policy and your canvas role) and write on the board (F9); for anyone else, with no story map yet, the action says so
 * and waits. Jumping to an existing one is anyone's. No dialog.
 */
export function StoryMapButton({ board, setNotice }: { board: Board; setNotice: (message: string | null) => void }) {
  const { storyMaps, boardIds, showBoard } = useContext(CanvasToolsContext);
  const roles = useContext(RolesContext);
  const [making, setMaking] = useState(false);
  // A story map feeds a main board, so only a main board offers one (the server refuses any other type).
  if (!showBoard || boardTypeOf(board) !== MAIN_BOARD_TYPE) return null;
  const existing = storyMaps?.get(board.id);
  // The server asks `createBoard` on the canvas (by policy: a member or a canvas admin), and `write` on the board.
  const canCreate = createsBoard(roles) && (!roles || can(roles.roles.get(board.id) ?? null, 'write'));
  const make = () => {
    if (existing !== undefined) return showBoard(existing);
    setNotice(null);
    setMaking(true);
    createStoryMap(board, boardIds ?? new Set())
      .then((made) => showBoard(made.id))
      .catch((e: Error) => setNotice(errorText(e)))
      .finally(() => setMaking(false));
  };
  return (
    <button
      type="button"
      data-testid={`story-map-open-${board.id}`}
      disabled={making || (existing === undefined && !canCreate)}
      title={
        existing !== undefined
          ? "Go to this board's story map"
          : canCreate
            ? 'Make a story map for this board'
            : 'Making a story map needs the right to create boards and to edit this one'
      }
      onClick={make}
    >
      Story map
    </button>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * "Close session" on a live brainstorm board, for its board admin (§9): a popover, never a dialog, that lists what is
 * still on the board unsent (stickies, themes and pending proposals, each with a count) and "Archive with N unsent". N
 * counts the cards left behind (stickies and themes, `unsentOf().total`, as MCP `close_session` says it); pending
 * proposals are withdrawn by the archive and their stickies are already among the stickies, so they are listed, not
 * added. One click archives; ⌘Z undoes it (the archive goes on the undo stack as any command `run` sends).
 */
export function CloseSessionButton({ board, run }: { board: Board; run: BoardWrites['run'] }) {
  const { canManageBoard } = useBoardAccess(board.id);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    pop.current?.focus();
    const close = () => {
      setOpen(false);
      button.current?.focus();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !button.current?.contains(t)) close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);
  if (boardTypeOf(board) !== BRAINSTORM_TYPE || archivedOf(board) || !canManageBoard) return null;
  const unsent = unsentOf(board);
  const archive = () => {
    setOpen(false);
    run({ type: 'brainstorm.archive' });
  };
  return (
    <span className="link-requests-anchor">
      <button
        type="button"
        ref={button}
        data-testid="close-session"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Close the session: see what is unsent, then archive the board"
        onClick={() => setOpen(!open)}
      >
        Close session
      </button>
      {open && (
        <div
          ref={pop}
          className="link-requests-pop close-session-pop"
          role="dialog"
          aria-label="Close session"
          tabIndex={-1}
          data-no-shortcuts=""
        >
          <h4>Still on the board, unsent</h4>
          <ul>
            <li data-testid="unsent-stickies">{plural(unsent.stickies, 'sticky', 'stickies')}</li>
            <li data-testid="unsent-themes">{plural(unsent.themes, 'theme')}</li>
            <li data-testid="unsent-proposals">{`${plural(unsent.proposals, 'pending proposal')} (withdrawn)`}</li>
          </ul>
          <p>Send what should go on first, or archive the board as it is. ⌘Z brings it back.</p>
          <button type="button" className="danger" onClick={archive}>
            {`Archive with ${unsent.total} unsent`}
          </button>
        </div>
      )}
    </span>
  );
}

/** "+ Column" on a story map: opens the popover that asks which main board lane the column feeds. */
function StoryColumnButton({ board, run }: { board: Board; run: BoardWrites['run'] }) {
  const mainId = board.storyMap?.mainBoardId ?? board.id;
  // Adding a column links it to a lane of the main board: the main board's editors only (F1).
  const canWriteMain = useBoardAccess(mainId).canWrite;
  const main = useContext(StoryMainsContext).get(board.id);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  if (!canWriteMain || !boardAllows(board, 'storyMap.addColumn')) return null;
  return (
    <>
      <button
        type="button"
        data-testid="story-column-add"
        disabled={!main}
        title={main ? 'Add a column that feeds a lane of the main board' : 'The main board is still loading'}
        onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
      >
        + Column
      </button>
      {anchor && main && (
        <StoryColumnAdder board={board} main={main} anchor={anchor} send={run} onClose={() => setAnchor(null)} />
      )}
    </>
  );
}

/** "Board views": the view picker with this board's own views (board scope); it rests during a walk, as Views does. */
function BoardViewsButton({ boardId }: { boardId: string }) {
  const { toggleBoardViews, boardViewsOf, walking } = useContext(CanvasToolsContext);
  if (!toggleBoardViews) return null;
  return (
    <button
      type="button"
      data-testid="board-views-button"
      data-views-toggle=""
      aria-haspopup="dialog"
      aria-expanded={boardViewsOf === boardId}
      disabled={walking}
      title={walking ? 'Views rest during a check-in walk' : "Jump to one of this board's views"}
      onClick={() => toggleBoardViews(boardId)}
    >
      Board views
    </button>
  );
}

/** "+ Lane": a lane named after its place. Shared with the frame's context menu. */
export const addLaneTo = (board: Board, run: BoardWrites['run']) =>
  run({ type: 'lane.create', lane: { title: `Lane ${board.lanes.length + 1}` } });

/** "+ Column": the first one asks the view to make room for the header row. Shared with the frame's context menu. */
export function addColumnTo(board: Board, run: BoardWrites['run'], addingFirstColumn: { current: boolean }) {
  if (board.zones.length === 0) addingFirstColumn.current = true;
  return run(addColumn(board));
}

/**
 * Puts its bar just above the frame, its bottom on the frame's top edge and its left on the frame's left edge, in
 * screen space: the buttons keep their size at every zoom. The bar never leaves its frame's width: it slides along the
 * frame's top while the frame runs past the pane's left edge, as a sticky header does. It follows the
 * camera, and the frame while it or its area is dragged, by writing its own style, never by a render. While the
 * frame's top is under the canvas toolbar (its measured bottom, and the Filters bar's when that is open) or above the
 * pane, the bar waits just below them; while the frame is off the pane it is not shown.
 */
function DecoratorPlacement({
  frame,
  boardId,
  filtersOpen,
  children,
}: {
  frame: Rect;
  boardId: string;
  /** The Filters bar is open under the canvas toolbar: the bar docks under it too. */
  filtersOpen: boolean;
  children: ReactNode;
}) {
  const host = useContext(OverlayHostContext);
  const store = useReactFlowStoreApi();
  const ref = useRef<HTMLDivElement>(null);
  const { x, y, w, h } = frame;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the Filters bar comes and goes (`filtersOpen`), so it is measured and observed again
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !host) return;
    // Where the pane sits in the host and where the canvas toolbar (and an open Filters bar under it) ends in the pane:
    // read again when the pane or either of them is resized (a toolbar that wraps grows taller), never on a move of the
    // view.
    let offset = { x: 0, y: 0 };
    let toolbarBottom = TOOLBAR_BOTTOM;
    const toolbars = () => [
      ...(store.optionsStore.getState().domNode?.querySelectorAll<HTMLElement>('[data-canvas-toolbar]') ?? []),
    ];
    const measure = () => {
      const pane = store.optionsStore.getState().domNode?.getBoundingClientRect();
      const box = host.getBoundingClientRect();
      offset = pane ? { x: pane.left - box.left, y: pane.top - box.top } : { x: 0, y: 0 };
      const bottoms = toolbars()
        .map((t) => t.getBoundingClientRect())
        .filter((r) => r.height > 0)
        .map((r) => r.bottom);
      toolbarBottom = pane && bottoms.length > 0 ? Math.round(Math.max(...bottoms) - pane.top) : TOOLBAR_BOTTOM;
    };
    // The bar's own width, for keeping it inside the pane: read once when first shown, then kept by the observer below.
    let barW = 0;
    let last = '';
    const node = frameId(boardId);
    const place = () => {
      const {
        transform: [tx, ty, zoom],
        width,
        height,
      } = store.viewportStore.getState();
      // Where the frame is drawn now: while the frame, or the area it is a child of, is dragged React Flow holds it away
      // from its placement, and the bar goes with it (a child's absolute position follows its parent).
      const pos = store.nodesStore.getState().nodeLookup.get(node)?.internals.positionAbsolute ?? { x, y };
      // The frame's corners in the pane: `flowToScreenPosition` less the pane's own place on the screen, worked out
      // from the transform so that a move of the view reads no layout.
      const left = pos.x * zoom + tx;
      const top = pos.y * zoom + ty;
      const at = Math.max(top - BAR_H, toolbarBottom);
      // Shown while the frame is on the pane below the toolbar: a frame whose top scrolled up under the toolbar or off
      // the pane leaves the bar waiting under the toolbar, as a sticky header does, so the board's actions stay at hand.
      const shown = top < height && left + w * zoom > 0 && left < width && top + h * zoom >= at + BAR_H;
      if (shown && barW === 0) barW = el.offsetWidth;
      // Off the pane's left edge while the frame runs past it, but never past its own frame, as a sticky header stays
      // in its box: once less of the frame is on the pane than the bar is wide, the bar leaves with the frame instead of
      // covering its neighbours. A frame near the pane's right edge cuts the bar off there, for the same reason.
      const px = Math.max(left, Math.min(Math.max(EDGE, left), left + w * zoom - barW));
      const next = shown ? `${Math.round(px + offset.x)}|${Math.round(at + offset.y)}` : 'hidden';
      if (next === last) return;
      last = next;
      if (!shown) {
        el.style.display = 'none';
        return;
      }
      const [lx, ly] = next.split('|');
      el.style.display = '';
      el.style.transform = `translate(${lx}px, ${ly}px)`;
    };
    measure();
    place();
    const offViewport = store.viewportStore.subscribe((s, prev) => {
      const resized = s.width !== prev.width || s.height !== prev.height;
      if (resized) measure();
      if (resized || s.transform !== prev.transform) place();
    });
    const offNodes = store.nodesStore.subscribe((s, prev) => {
      if (s.nodeLookup !== prev.nodeLookup || s.nodes !== prev.nodes) place();
    });
    const unsubscribe = () => {
      offViewport();
      offNodes();
    };
    if (typeof ResizeObserver === 'undefined') return unsubscribe;
    const sizes = new ResizeObserver(() => {
      measure();
      // A hidden bar measures 0: keep the width it had.
      if (el.offsetWidth > 0) barW = el.offsetWidth;
      last = '';
      place();
    });
    sizes.observe(el);
    for (const t of toolbars()) sizes.observe(t);
    return () => {
      unsubscribe();
      sizes.disconnect();
    };
  }, [host, store, boardId, x, y, w, h, filtersOpen]);
  // The bar rides on the canvas but sits outside React Flow: a wheel over it goes on to the pane, so scrolling the
  // canvas never stops on a board's actions. (⇧-wheel is panned by the canvas before it gets here.)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the bar is only there once the host is
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const pane = store.optionsStore.getState().domNode?.querySelector('.react-flow__pane');
      if (!pane) return;
      e.preventDefault();
      e.stopPropagation();
      pane.dispatchEvent(new WheelEvent('wheel', e));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [store, host]);
  if (!host) return null;
  return createPortal(
    <div
      ref={ref}
      className="board-decorator"
      data-testid="board-decorator"
      data-board={boardId}
      style={{ display: 'none' }}
    >
      {children}
    </div>,
    host,
  );
}

/**
 * The focused board's actions, on its frame: + Lane, + Column, the story map's column, Story map, Filters, Settings,
 * Requests, Check-in and Board views, each only where the role and the board's type allow it. Not shown at Far, where
 * the board's context menu is the way in. The Filters bar stays a panel under the canvas toolbar.
 */
export function BoardDecorator({
  board,
  frame,
  writes: { run, setNotice },
  checkIn,
  prefs: { filter: savedFilter, setFilter, baseline, setBaseline },
  filtersOpen,
  setFiltersOpen,
  settingsOpen,
  setSettingsOpen,
  settingsButton,
  addingFirstColumn,
  onImported,
}: Props) {
  const { canWrite, canManageBoard } = useBoardAccess(board.id);
  const lod = useContext(LodContext);
  const activeCount = activeFilterCount(savedFilter);
  const startCheckIn = (b: Baseline) => {
    setNotice(null);
    checkIn.start(b).catch((e: Error) => setNotice(errorText(e)));
  };
  return (
    <>
      {filtersOpen && (
        <Panel position="top-left" className="filterbar-panel" id="filterbar" data-canvas-toolbar="">
          <FilterBar
            board={board}
            filter={savedFilter}
            onFilter={setFilter}
            baseline={baseline}
            onBaseline={setBaseline}
          />
        </Panel>
      )}
      {lod !== 'far' && (
        <DecoratorPlacement frame={frame} boardId={board.id} filtersOpen={filtersOpen}>
          {canWrite && boardAllows(board, 'lane.create') && (
            <button type="button" onClick={() => addLaneTo(board, run)}>
              + Lane
            </button>
          )}
          {canWrite && boardAllows(board, 'zone.add') && (
            <button
              type="button"
              data-testid="column-add"
              title={
                board.zones.length
                  ? 'Add a column at the right'
                  : 'Split the board into columns, e.g. per team, domain or phase'
              }
              onClick={() => addColumnTo(board, run, addingFirstColumn)}
            >
              + Column
            </button>
          )}
          {canWrite && board.storyMap && <StoryColumnButton board={board} run={run} />}
          {canWrite && onImported && boardTypeOf(board) === MAIN_BOARD_TYPE && (
            <ImportButton board={board} onApplied={onImported} />
          )}
          <StoryMapButton board={board} setNotice={setNotice} />
          <CloseSessionButton board={board} run={run} />
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="filterbar"
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            {`Filters${activeCount ? ` (${activeCount})` : ''}`}
          </button>
          {canManageBoard && (
            <button
              type="button"
              ref={settingsButton}
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              aria-controls="board-settings"
              title="Board settings (⌘,)"
              onClick={() => setSettingsOpen(true)}
            >
              Settings
            </button>
          )}
          <RequestsButton boardId={board.id} />
          {checkIn.idle && boardAllows(board, 'checkIn.start') && (
            <CheckInStart
              board={board}
              canStart={canWrite}
              joinable={checkIn.joinable}
              onStart={startCheckIn}
              onJoin={checkIn.join}
            />
          )}
          <BoardViewsButton boardId={board.id} />
        </DecoratorPlacement>
      )}
    </>
  );
}
