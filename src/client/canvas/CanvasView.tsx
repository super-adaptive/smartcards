import {
  Background,
  type Connection,
  Controls,
  type Edge,
  type FinalConnectionState,
  getViewportForBounds,
  type NodeChangeset,
  type OnConnectStartParams,
  type OnNodeDrag,
  Panel,
  PanOnScrollMode,
  ReactFlow,
  ReactFlowProvider,
  useOptionsStore,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
  type Viewport,
} from '@xyflow/react';
import {
  type ContextType,
  type Dispatch,
  memo,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { AREA_TITLE_H, areaMembers } from '../../shared/areas';
import { authorLabel } from '../../shared/authors';
import { boardTypeOf, frameSizeOf, MAIN_BOARD_TYPE } from '../../shared/boardTypes/registry';
import { BRAINSTORM_TYPE, brainstormOf } from '../../shared/brainstorm';
import { type CanvasCommand, placementOf } from '../../shared/canvas';
import { cardIndex } from '../../shared/cardIndex';
import { closedLaneIds } from '../../shared/derive';
import type { BoardPlacement } from '../../shared/framePlacement';
import { sameValue } from '../../shared/json';
import { boardLayout, boardOrigin, boardTop, CARD_H, CARD_W, type Rect } from '../../shared/layout';
import { type CanvasLink, isSymmetric, LINK_TYPES, linkEnd } from '../../shared/links';
import type { Actor, Board, Command, Id } from '../../shared/types';
import { type PersonalView, VIEW_MAX_ZOOM, VIEW_MIN_ZOOM, type View } from '../../shared/views';
import type { ImportTarget } from '../api';
import { errorText, sendCommand } from '../api';
import { ArchivedBoards } from '../brainstorm/ArchivedBoards';
import { proposalKeysLive, proposalOrder, stepProposal, tabWalksProposals } from '../brainstorm/brainstorm';
import { type ProposalActions, ProposalContext } from '../brainstorm/ProposalContext';
import { prefersReducedMotion } from '../effects/useCelebrations';
import { ShortcutLegend, ShortcutLegendButton, useLegendKey } from '../help/ShortcutLegend';
import { escapeClosesLegend } from '../help/shortcuts';
import { ImportDocument } from '../import/ImportDocument';
import { ContextMenuContext, ContextMenuHost } from '../interaction/ContextMenu';
import { movesBoards, type Send, UndoStack, type UndoTarget } from '../interaction/undo';
import { useShortcuts } from '../interaction/useShortcuts';
import { usePresenceCards } from '../live/CardPresence';
import type { PresenceStore } from '../live/PresenceStore';
import { boardsInView } from '../live/subscriptions';
import { useCanvas } from '../live/useCanvas';
import { BlockingLines } from '../rollup/BlockingLines';
import { type BoardTileFlowNode, BoardTileNode } from '../rollup/BoardTileNode';
import { drawnRects, type FitLevels } from '../rollup/canvasFit';
import { LevelChip } from '../rollup/LevelChip';
import { levelFor, levelLabel, ROLLUP_BELOW, ROLLUP_EXIT_ZOOM } from '../rollup/levels';
import type { LineNames } from '../rollup/lines';
import { type Pin, pinAfterJump, pinOneIn, shownLevel, shownLevelNumber } from '../rollup/pin';
import { type RollUpFlowNode, RollUpJumpContext, RollUpNode } from '../rollup/RollUpNode';
import { type JumpRow, rowTarget, tileMates } from '../rollup/tiles';
import { useRollUps } from '../rollup/useRollUps';
import { useMe } from '../session';
import { CanvasAdmins } from '../settings/CanvasAdmins';
import { usePeople } from '../settings/PeoplePicker';
import { slotTargetFor, storyMains, storyMapsOf } from '../storyMap/storyMap';
import { CanvasToolbar } from '../toolbar/CanvasToolbar';
import { CanvasListContext, useCanvasList } from '../toolbar/canvasList';
import { activeFilterCount } from '../toolbar/FilterBar';
import { NewBoardAtPoint } from '../toolbar/NewBoardButton';
import { useStableSet } from '../useStableSet';
import { AreaEditor } from './AreaEditor';
import { AreaNode, AreasContext } from './AreaNode';
import { canvasUndoNotice } from './areaDrag';
import { AREA_MINIMAP_COLORS, type AreaDataCache, type AreaFlowNode, areaFlowNodes, nestFrames } from './areaNodes';
import { BoardController } from './BoardController';
import { BoardFrame, type BoardFrameNode } from './BoardFrame';
import { BlockImpactContext, BlockImpactStore } from './blockImpactStore';
import { boardAllows } from './boardAllows';
import {
  AreaEditorContext,
  CanvasToolsContext,
  ChainContext,
  ClonedOnContext,
  CloneViewsContext,
  DanglingContext,
  DECORATOR_H,
  FocusedNoticeContext,
  FrameRenameContext,
  LinksContext,
  type LinksValue,
  NO_DANGLING,
  NO_OWNER_LOOKUPS,
  OverlayHostContext,
  OwnerLookupsContext,
  PeopleContext,
  SlotTargetContext,
  StoryMainsContext,
  TOOLBAR_BOTTOM,
  UpdateCardsContext,
} from './boardContexts';
import { type BoardLook, nodeLook } from './boardLook';
import { CanvasMinimap } from './CanvasMinimap';
import { type CardFlowNode, type CardLookups, CardNode, LodContext } from './CardNode';
import { ChainChipPanel, sortRootRefs } from './ChainChip';
import { CreationToolbar } from './CreationToolbar';
import { CardJumpContext, type CardJumpOptions, type CardTarget, planCardJump } from './cardJump';
import { type ChainPick, chainModeFor, clickedChainMode } from './chainMode';
import { type DropOffer, dropAcross, dropChoices, letGo } from './cloneActing';
import { type CloneBoards, clonedOn, cloneOwners, cloneViews, NO_CLONED_ON, NO_VIEWS } from './clones';
import { useCreationTool } from './creationTool';
import { DropChoice } from './DropChoice';
import { AltDrag } from './dragMode';
import { type FarBoard, FarLayer } from './FarLayer';
import { focusTarget } from './focusTarget';
import { LinkEdge } from './LinkEdge';
import { createLineReveal, LineRevealContext } from './lineReveal';
import { decideAccess, removeVia, retypeVia, reverseVia } from './linkAccess';
import {
  type ClientLinkBoard,
  type Drawable,
  danglingCards,
  drawableLinks,
  type FarLink,
  type LinkFlowEdge,
  type LinkLook,
  linkDangling,
  linkEdgeId,
  linkEdges,
  parseLinkEdgeId,
  farLinks as toFarLinks,
} from './links';
import { areaMenu, canvasMenu, edgeMenu, frameMenu, proposalMenu } from './menus';
import { addNewArea, fitCommand, newAreaSpot, obstacleFrames, revealMove } from './newArea';
import { boardTileId, frameId, nodeId, parseNodeId, rollupId } from './nodeIds';
import { RelationEdge, type RelationFlowEdge } from './RelationEdge';
import { RelationPicker } from './RelationPicker';
import { reconcile } from './reconcile';
import { arrangesBoard, boardAccess, RolesContext, useCanvasAccess, useRoles } from './roles';
import { type BoardScope, type Point, ScopeRegistry, ScopeRegistryContext } from './scopes';
import { textUnchanged } from './useBoardWrites';
import { useCanvasChain } from './useCanvasChain';
import { useCanvasMoves } from './useCanvasMoves';
import { useLinkActions } from './useLinkActions';
import { useSameValue } from './useSameValue';
import { useSlotTarget } from './useSlotTarget';
import { CanvasViewPicker, trackedViewSend, type ViewHere } from './ViewPicker';
import { useViewMotion } from './viewMotion';
import { type Camera, cameraFor, captureFilter, captureViewport, planJump, VIEW_JUMP_MS, viewGeometry } from './views';
import { type CanvasNav, fitCanvasTo, fitFrames, laneBounds, PADDING, useLod, ZoomControls } from './ZoomControls';
import { MIN_ZOOM } from './zoom';

type FlowNode = CardFlowNode | BoardFrameNode | AreaFlowNode;
type FlowState = { derived: FlowNode[]; nodes: FlowNode[] };
/** How a filter, focus mode or a check-in walk draws a card. */
type Look = 'focus' | 'hidden' | 'dimmed' | 'chain-root' | 'chain-impacted';

const nodeTypes = { card: CardNode, board: BoardFrame, area: AreaNode, rollup: RollUpNode, boardTile: BoardTileNode };
const edgeTypes = { relation: RelationEdge, link: LinkEdge };
const NO_LINKS: CanvasLink[] = [];
const NO_LINK_EDGES: LinkFlowEdge[] = [];
const NO_DRAWABLES: Drawable[] = [];
const NO_FAR_LINKS: FarLink[] = [];
const MAX_ZOOM = 2;
/** Above the frames, the areas and every card. */
const ROLLUP_Z = 6;
/**
 * A tile node says it has no handles and gives its size as measured: React Flow then never renders an off-screen tile to
 * measure it. Without both, every new node object of a tile (a fade ending, a figure changing) came without measurements,
 * so React Flow mounted it once even far off screen and culled it in the next frame.
 */
const NO_HANDLES: [] = [];
const FRAME_COLOR = '#d5d9e0';
const NO_POINT = { x: 0, y: 0 };
const FRAME_STYLE = { pointerEvents: 'none' as const };
const NO_LOOKS: ReadonlyMap<Id, BoardLook> = new Map();
const NO_TILE_RECTS: ReadonlyMap<string, Rect> = new Map();
const NO_TILE_OF: ReadonlyMap<Id, string> = new Map();
const NONE_HIDDEN: ReadonlySet<Id> = new Set();
/** Board views on a board's decorator: that board's own shared views. */
const boardViewsOnly =
  (boardId: Id) =>
  (view: View): boolean =>
    view.scope.kind === 'board' && view.scope.boardId === boardId;

/**
 * Where a board opens: its top left under the toolbar, with room for the column header row, as one board always did,
 * and below the decorator docked under the toolbar, so it covers none of the lanes' titles.
 */
const openingViewport = (board: Board | null, origin: Point) => ({
  x: 16 - origin.x * 0.7,
  y: TOOLBAR_BOTTOM + DECORATOR_H - (origin.y + (board ? boardTop(board) : 0)) * 0.7,
  zoom: 0.7,
});

/** The card under a screen point: React Flow marks every card node with its id. */
function cardUnder(x: number, y: number): { boardId: Id; id: Id } | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('.react-flow__node-card');
  return el?.dataset.id ? parseNodeId(el.dataset.id) : null;
}

/** A press that moved further than this (in screen pixels) was a drag, not a creation click. */
const DRAG_PX = 4;
/** Clicks the Card tool leaves alone: toolbars and panels, menus, dialogs, and controls of their own. */
const NOT_A_CREATION_CLICK =
  '.react-flow__panel, .react-flow__minimap, .react-flow__node-toolbar, [role="menu"], [role="dialog"], [data-no-shortcuts], button, a, input, textarea, select';
const inside = (r: Rect, p: Point) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;

/** The same array as last time while its items are the same ones, so it can be a dependency. */
function useSame<T>(list: T[]): T[] {
  const last = useRef(list);
  const was = last.current;
  if (was !== list && (was.length !== list.length || was.some((x, i) => x !== list[i]))) last.current = list;
  return last.current;
}

type MenuApi = NonNullable<ContextType<typeof ContextMenuContext>>;

/** Hands the context menu's API to the canvas, which renders the menu's host and so is outside its context. */
function MenuBridge({ apiRef }: { apiRef: { current: MenuApi | null } }) {
  const api = useContext(ContextMenuContext);
  useEffect(() => {
    apiRef.current = api;
    return () => {
      apiRef.current = null;
    };
  }, [api, apiRef]);
  return null;
}

/**
 * A canvas of boards: one React Flow canvas with every loaded board in its frame.
 * `boardId` is the `?board=` board: it is focused and opens where a single board always opened.
 */
export function CanvasView({ canvasId, boardId, startPin }: { canvasId: Id; boardId?: Id; startPin?: Pin }) {
  // The signed-in account is who I am; the same object until the account changes, so the commands built on it are not
  // rebuilt with every change to a board.
  const { user } = useMe();
  const me = useMemo<Actor>(() => ({ kind: 'person', personId: user.id }), [user.id]);
  const name = user.name;
  // The socket opens once the canvas is ready.
  const [socketMe, setSocketMe] = useState<Actor | null>(null);
  const canvas = useCanvas(canvasId, socketMe);
  const roles = useRoles(canvasId, canvas.accessVersion);
  const feed = boardId ? canvas.boards.get(boardId) : undefined;
  const settled = [...canvas.boards].every(([id, f]) => f.board() || canvas.boardErrors.has(id));
  const opening = boardId ? feed?.board() : null;
  // With `?canvas=` the board list must have arrived: an empty canvas is only empty once the server says so. The roles
  // too, or an editor would see a viewer's board for a moment.
  const ready = !!canvas.doc && roles.ready && (boardId ? !!opening : canvas.listed && settled);
  // Once open, the canvas stays open while a board that arrives later (one just made with + Board) loads: going back to
  // "Loading…" would unmount it, ending a check-in walk's camera and the jump to the new frame.
  const openedFor = useRef<Id | null>(null);
  if (ready) openedFor.current = canvasId;
  const opened = openedFor.current === canvasId;
  useEffect(() => {
    if (ready) setSocketMe(me);
  }, [ready, me]);

  const { boards: feeds } = canvas;
  // The boards loaded so far, in id order: what the canvas is rendered again for when a board arrives.
  const loadedIds = [...feeds.values()]
    .filter((f) => f.board())
    .map((f) => f.boardId)
    .sort()
    .join('\n');
  if (canvas.canvasLost)
    return (
      <main className="picker">
        <p data-testid="canvas-lost">You no longer have access to this canvas.</p>
        <p className="muted">The server closed the connection: {canvas.canvasLost}.</p>
        <a href="/">Other canvases</a>
      </main>
    );
  if (canvas.missing)
    return (
      <main className="picker">
        <p data-testid="canvas-not-found">Canvas not found</p>
        <p className="muted">It never existed or has been deleted.</p>
        <a href="/">Back to the Overview</a>
      </main>
    );
  const failed = canvas.error ?? (boardId ? canvas.boardErrors.get(boardId) : undefined);
  if (!ready && (failed || !opened))
    return (
      <main className="picker">
        {failed ? (
          <>
            <p className="error">{failed}</p>
            <button type="button" onClick={canvas.retry}>
              Retry
            </button>
          </>
        ) : (
          <p>Loading…</p>
        )}
      </main>
    );
  return (
    <ReactFlowProvider>
      <RolesContext.Provider value={roles.value}>
        <Canvas
          doc={canvas.doc}
          feeds={feeds}
          loadedIds={loadedIds}
          live={canvas.live}
          boardErrors={canvas.boardErrors}
          error={canvas.error}
          rolesError={roles.error}
          setInView={canvas.setInView}
          sendCanvas={canvas.sendCanvas}
          known={canvas.known}
          subscribed={canvas.subscribed}
          watchSubscribed={canvas.watchSubscribed}
          startPin={startPin}
          me={me}
          name={name}
          openBoardId={boardId}
        />
      </RolesContext.Provider>
    </ReactFlowProvider>
  );
}

/** What the cards of a board read about other boards: dangling links, its linked clones, where its cards are cloned. */
function LinkedCardContexts({
  dangling,
  clones,
  clonedOn: cloned,
  ownerLookups,
  storyMains,
  children,
}: {
  dangling: ContextType<typeof DanglingContext>;
  clones: ContextType<typeof CloneViewsContext>;
  clonedOn: ContextType<typeof ClonedOnContext>;
  ownerLookups: ContextType<typeof OwnerLookupsContext>;
  storyMains: ContextType<typeof StoryMainsContext>;
  children: ReactNode;
}) {
  return (
    <DanglingContext.Provider value={dangling}>
      <CloneViewsContext.Provider value={clones}>
        <ClonedOnContext.Provider value={cloned}>
          <OwnerLookupsContext.Provider value={ownerLookups}>
            <StoryMainsContext.Provider value={storyMains}>{children}</StoryMainsContext.Provider>
          </OwnerLookupsContext.Provider>
        </ClonedOnContext.Provider>
      </CloneViewsContext.Provider>
    </DanglingContext.Provider>
  );
}

type CanvasState = ReturnType<typeof useCanvas>;

/**
 * Memoised, and given the parts of the canvas state it reads rather than the whole: that state is new on every change
 * to any board, and a board's change already renders the canvas once, when its controller publishes its scope. A
 * second render per change, with a crowd on the board, was enough to push frames over the budget.
 */
const Canvas = memo(function Canvas({
  doc,
  feeds,
  loadedIds,
  live,
  boardErrors,
  error,
  rolesError,
  setInView,
  sendCanvas,
  known,
  subscribed,
  watchSubscribed,
  startPin,
  me,
  name,
  openBoardId,
}: Pick<
  CanvasState,
  'doc' | 'live' | 'boardErrors' | 'error' | 'setInView' | 'sendCanvas' | 'known' | 'subscribed' | 'watchSubscribed'
> & {
  /** The roll-up level this tab starts on (a pin); null follows the zoom. Tests start pinned with it. */
  startPin?: Pin;
  feeds: CanvasState['boards'];
  /** The loaded boards' ids in id order, one per line. */
  loadedIds: string;
  /** Why the roles are unknown while a read of them is retried: the controls may be fewer than the role allows. */
  rolesError: string | null;
  me: Actor;
  name: string;
  openBoardId?: Id;
}) {
  // Per board: dragging a frame (placing it) is its admin's; the canvas's areas and admins are the canvas admin's.
  const roles = useContext(RolesContext);
  const { canManageCanvas, canCreateBoard } = useCanvasAccess();
  const rolesRef = useRef(roles);
  rolesRef.current = roles;
  const rf = useReactFlow();
  const store = useReactFlowStoreApi();
  const lod = useLod();
  const [registry] = useState(() => new ScopeRegistry());
  // Renders again whenever a board publishes its scope.
  useSyncExternalStore(registry.subscribeAll, registry.version);
  // For the breadcrumb's list of canvases: asked for once, not on every change of focus.
  const canvasList = useCanvasList(doc?.id ?? '');

  // The loaded boards, in id order.
  const loaded = useMemo(
    () => (loadedIds ? loadedIds.split('\n').flatMap((id) => feeds.get(id) ?? []) : []),
    [loadedIds, feeds],
  );
  const [focusedId, setFocusedId] = useState<Id | null>(() => openBoardId ?? loaded[0]?.boardId ?? null);
  // The Filters popover belongs to the canvas, so it stays open when the focus moves to another board.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // The view picker belongs to the canvas too; it is mounted only while open, with every view or one board's own.
  const [views, setViews] = useState<{ boardId: Id | null } | null>(null);
  const viewsOpen = views !== null && views.boardId === null;
  // The focused board's notice, as its controller tells it: the canvas toolbar shows it.
  const [shownNotice, setShownNotice] = useState<string | null>(null);
  const focusedRef = useRef(focusedId);
  focusedRef.current = focusedId;

  const links = useSameValue(doc?.links ?? NO_LINKS);

  // Placements: the doc's, and a row for the boards never placed. Sizes as stored (closed lanes collapsed), as the
  // server checks overlaps with.
  const shownBoards = useSame(loaded.map((f) => f.board() as Board));
  const sizes = useMemo(
    () => shownBoards.map((b) => ({ id: b.id, ...frameSizeOf(b, closedLaneIds(b)) })),
    [shownBoards],
  );
  // --- linked clones: what each host draws, where each card is shown, and the owners' lookups --------------------
  // Every LISTED board goes in, 'loading' for the ones still coming: a clone of a board that has not loaded yet draws
  // nothing, where one missing from the map would draw a "board gone" placeholder it must not.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shownBoards` stands for the boards `feeds` hold
  const cloneBoards = useMemo<CloneBoards>(
    () => new Map([...feeds].map(([id, feed]) => [id, feed.board() ?? 'loading'] as const)),
    [feeds, shownBoards],
  );
  const cloneBoardsRef = useRef(cloneBoards);
  cloneBoardsRef.current = cloneBoards;
  // All three keep their identity while equal by value (the feed makes every board new on every change, F5), and are
  // constants on a canvas without clones. Worked out here, once per change of the boards, never per frame (F22).
  const cloneViewsRef = useRef(NO_VIEWS);
  const cloneViewMap = useMemo(() => {
    cloneViewsRef.current = cloneViews(cloneBoards, cloneViewsRef.current);
    return cloneViewsRef.current;
  }, [cloneBoards]);
  const clonedOnRef = useRef(NO_CLONED_ON);
  const clonedOnMap = useMemo(() => {
    clonedOnRef.current = clonedOn(cloneBoards, clonedOnRef.current);
    return clonedOnRef.current;
  }, [cloneBoards]);
  const ownerLookupsRef = useRef(NO_OWNER_LOOKUPS);
  const ownerLookups = useMemo(() => {
    const was = ownerLookupsRef.current;
    const next = new Map<Id, CardLookups>();
    let same = true;
    for (const ownerId of clonedOnMap.keys()) {
      const owner = cloneBoards.get(ownerId);
      if (!owner || owner === 'loading') continue;
      const lookups = { statuses: owner.statuses, types: owner.types, people: owner.people, agents: owner.agents };
      const before = was.get(ownerId);
      const kept = before && sameValue(before, lookups) ? before : lookups;
      if (kept !== before) same = false;
      next.set(ownerId, kept);
    }
    ownerLookupsRef.current = same && was.size === next.size ? was : next;
    return ownerLookupsRef.current;
  }, [clonedOnMap, cloneBoards]);
  // Each story map's main board (title and lanes) for its frame and column headers: by value, one constant without any.
  const storyMainsRef = useRef(storyMains(new Map()));
  const storyMainMap = useMemo(() => {
    storyMainsRef.current = storyMains(cloneBoards, storyMainsRef.current);
    return storyMainsRef.current;
  }, [cloneBoards]);
  const storyMapsRef = useRef<ReturnType<typeof storyMapsOf>>(storyMapsOf(new Map()));
  const storyMaps = useMemo(() => {
    storyMapsRef.current = storyMapsOf(cloneBoards, storyMapsRef.current);
    return storyMapsRef.current;
  }, [cloneBoards]);
  const canvasBoardIds = useStableSet(new Set(feeds.keys()));

  // --- undo: one stack for the canvas view; each step goes back to its own board (or the canvas) ---------------
  const meRef = useRef(me);
  meRef.current = me;
  // The canvas notice comes from the moves below, which take the stack.
  const sayCanvas = useRef<(m: string | null) => void>(() => {});
  const [undo] = useState(
    () =>
      new UndoStack(
        // A refused canvas step is said on the canvas, in the canvas's words; a board's in the focused board's toolbar.
        (message, failure) => {
          if (failure.target.kind !== 'canvas') return registry.get(focusedRef.current ?? '')?.handlers.notice(message);
          const command = failure.command as CanvasCommand;
          sayCanvas.current(
            failure.reason === undefined ? message : canvasUndoNotice(failure.verb, failure.reason, command),
          );
        },
        (target, command) =>
          target.kind === 'board' && 'type' in command && command.type === 'card.update'
            ? textUnchanged(registry.get(target.boardId)?.boardRef ?? { current: null }, command)
            : undefined,
      ),
  );

  // --- moving a board: one canvas.placeBoard, one undo step --------------------------------------------------------
  // The frame nodes and the flow state come after the placements, which follow the moves: the moves reach them through
  // these, once a frame is let go of.
  const frameNodesRef = useRef<BoardFrameNode[]>([]);
  const setFlowRef = useRef<Dispatch<SetStateAction<FlowState>>>(() => {});
  const setFlowLater = useCallback<Dispatch<SetStateAction<FlowState>>>((a) => setFlowRef.current(a), []);
  const {
    shown,
    dropFrame,
    dropArea,
    dropTargetFor,
    notice: canvasNotice,
    say: setCanvasNotice,
  } = useCanvasMoves({ doc, sizes, sendCanvas, undo, meRef, frameNodesRef, setFlow: setFlowLater });
  sayCanvas.current = setCanvasNotice;
  // Where the boards are drawn: as the canvas has them, with my drops still waiting on the server in (`shown`).
  const placements = useMemo(() => (shown ? placementOf(shown, sizes) : new Map<Id, BoardPlacement>()), [shown, sizes]);
  // One origin object per board while it stays put: the board's controller is rendered again only when it moves.
  const originCache = useRef(new Map<Id, Point>());
  const origins = useMemo(() => {
    const next = new Map<Id, Point>();
    for (const f of loaded) {
      const p = placements.get(f.boardId);
      const b = f.board();
      if (!p || !b) continue;
      const o = boardOrigin(p, b);
      const was = originCache.current.get(f.boardId);
      next.set(f.boardId, was && was.x === o.x && was.y === o.y ? was : o);
    }
    originCache.current = next;
    return next;
  }, [loaded, placements]);

  // One list (and one map) while what the roll-ups read stays. What they read of the areas: their ids, titles and colours, and each board's area. Both keep one value while those
  // stay, so moving or resizing an area or a board renders no tile again.
  const docAreas = doc?.areas;
  const areasKey = useMemo(
    () => JSON.stringify((docAreas ?? []).map((a) => [a.id, a.title, a.color ?? null])),
    [docAreas],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `areasKey` stands for the parts of `docAreas` read here
  const rollUpAreas = useMemo(
    () => (docAreas ?? []).map((a) => ({ id: a.id, title: a.title, color: a.color })),
    [areasKey],
  );
  const areaOfKey = useMemo(
    () =>
      Object.entries(shown?.placements ?? {})
        .flatMap(([id, p]) => (p.areaId ? [`${id}\t${p.areaId}`] : []))
        .sort()
        .join('\n'),
    [shown],
  );
  const areaOf = useMemo(
    () => new Map(areaOfKey ? areaOfKey.split('\n').map((line) => line.split('\t') as [Id, Id]) : []),
    [areaOfKey],
  );

  // What the boards published.
  const scopes = useSame(loaded.map((f) => registry.get(f.boardId)).filter((s): s is BoardScope => !!s));
  const frames = useMemo(() => {
    const out = new Map<Id, Rect>();
    for (const s of scopes) {
      const p = placements.get(s.board.id);
      if (!p) continue;
      const size = frameSizeOf(s.board, s.collapsed);
      out.set(s.board.id, { x: p.x, y: p.y, w: size.width, h: size.height });
    }
    return out;
  }, [scopes, placements]);
  // While any board walks a check-in, no board moves: the walk's camera stops are worked out from where boards are.
  const anyWalking = scopes.some((s) => s.walking);
  // --- roll-ups: past a zoom threshold boards give way to tiles -----------------------------------------------------
  // The level the zoom is at, with hysteresis; the canvas's levels cap it (`useRollUps`).
  // Capped at the canvas's levels (the last render's; both tile levels until known), so a canvas with none never renders
  // again for crossing a threshold. The selector is new on every render, so a change of the cap is picked up at once.
  const zoomLevelRef = useRef(0);
  const levelsRef = useRef(ROLLUP_BELOW.length);
  const zoomLevel = useViewportStore(
    (st) => (zoomLevelRef.current = levelFor(st.transform[2], zoomLevelRef.current, levelsRef.current)),
  );
  // The level this tab pinned, from the level chip or a view; never stored. `startPin` is where a test starts.
  const [pin, setPin] = useState<Pin>(startPin ?? null);
  const rollUps = useRollUps({
    boards: shownBoards,
    known,
    areas: rollUpAreas,
    areasKey,
    areaOf,
    links,
    frames,
    zoomLevel,
    pin,
    walking: anyWalking,
    subscribed,
  });
  levelsRef.current = rollUps.levels;
  // Only tiles read the subscribed set (Not live): without them a change of it renders nothing (final review I2).
  // A layout effect: the render that re-reads the set at watch start comes before the first tiles are painted.
  const readsSubscribed = rollUps.level !== 0 || rollUps.tiles.length > 0;
  useLayoutEffect(() => watchSubscribed(readsSubscribed), [watchSubscribed, readsSubscribed]);
  // What a blocking line's hover card reads: tile, board and card titles, and which boards aren't live.
  const lineNames = useMemo<LineNames>(() => {
    const held = new Map(shownBoards.map((b) => [b.id, b]));
    const boardTitle = (id: Id) => held.get(id)?.title ?? known.find((k) => k.id === id)?.title ?? id;
    const boardTilePrefix = boardTileId('');
    return {
      // An area tile goes by its area's title, a board tile by its board's.
      tile: (tileId) =>
        rollUpAreas.find((a) => rollupId(a.id) === tileId)?.title ??
        (tileId.startsWith(boardTilePrefix) ? boardTitle(tileId.slice(boardTilePrefix.length)) : tileId),
      tileOf: (boardId) => rollUps.replaced.get(boardId),
      board: boardTitle,
      card: (boardId, cardId) => {
        const board = held.get(boardId);
        return (board && cardIndex(board).get(cardId)?.title) || cardId;
      },
      notLive: (boardId) => !subscribed.has(boardId),
    };
  }, [shownBoards, known, rollUpAreas, rollUps.replaced, subscribed]);
  // A replaced board is hidden, once its tile has finished fading in.
  const { replacedNow, areasReplacedNow } = rollUps;
  const looks = useMemo(() => {
    if (replacedNow.size === 0) return NO_LOOKS;
    const merged = new Map<Id, BoardLook>();
    for (const id of replacedNow) merged.set(id, 'hidden');
    return merged;
  }, [replacedNow]);
  const hiddenBoards = useMemo(() => (looks === NO_LOOKS ? NONE_HIDDEN : new Set(replacedNow)), [looks, replacedNow]);
  // With no board focused (a canvas just opened), the focus goes to the board most in view.
  useEffect(() => {
    if (focusedId !== null) return;
    const { width: w, height: h } = store.viewportStore.getState();
    const vp = rf.getViewport();
    const next = focusTarget(frames, NONE_HIDDEN, {
      x: -vp.x / vp.zoom,
      y: -vp.y / vp.zoom,
      w: w / vp.zoom,
      h: h / vp.zoom,
    });
    if (next !== focusedId) setFocusedId(next);
  }, [focusedId, frames, rf, store]);
  const frameData = useRef(new Map<Id, BoardFrameNode['data']>());
  const frameNodes = useMemo<BoardFrameNode[]>(
    () =>
      [...frames].map(([id, f]) => {
        let data = frameData.current.get(id);
        if (!data) {
          data = { boardId: id };
          frameData.current.set(id, data);
        }
        return {
          id: frameId(id),
          type: 'board',
          position: { x: f.x, y: f.y },
          width: f.w,
          height: f.h,
          // Sized and handle-less up front, like the tiles (NO_HANDLES): a new frame off screen (a board someone else
          // made, landing in the unplaced row) is then never mounted once to be measured and culled in the next frame.
          measured: { width: f.w, height: f.h },
          handles: NO_HANDLES,
          data,
          // The title bar moves the board, for its board admin or a canvas admin (`arrangeBoard`).
          draggable: arrangesBoard(roles, id) && !anyWalking,
          dragHandle: '.board-frame-title',
          selectable: false,
          focusable: false,
          // Only the title bar and the lanes' controls take the pointer: a press on a lane or the margin pans.
          style: FRAME_STYLE,
        };
      }),
    [frames, roles, anyWalking],
  );
  frameNodesRef.current = frameNodes;
  // Each area is drawn round its boards' frames as they are now; its member frames are its children. Its title band
  // moves it, for those who may arrange the canvas and never during a walk, as with the frames.
  const [dropTarget, setDropTarget] = useState<Id | null>(null);
  const areaData = useRef<AreaDataCache>(new Map());
  const areaNodes = useMemo(
    () =>
      shown
        ? areaFlowNodes(shown, frames, {
            draggable: canManageCanvas && !anyWalking,
            dropTarget,
            cache: areaData.current,
          })
        : [],
    [shown, frames, canManageCanvas, anyWalking, dropTarget],
  );
  const nestedFrames = useMemo(() => (shown ? nestFrames(frameNodes, shown) : frameNodes), [frameNodes, shown]);
  // Parents first: React Flow needs a parent before its children (areas, then frames, then cards).
  const derived = useMemo<FlowNode[]>(
    () => [...areaNodes, ...nestedFrames, ...scopes.flatMap((s) => (frames.has(s.board.id) ? s.nodes : []))],
    [areaNodes, nestedFrames, scopes, frames],
  );
  const areasById = useMemo(() => new Map((doc?.areas ?? []).map((a) => [a.id, a])), [doc]);
  // What Fit canvas and the `?canvas=` open fit: what each level draws, never the hidden frames. An area's tile is 4:3
  // about its boards, so it can lie far from the area's frames; `planFit` fits the level the fit lands at.
  const drawnAreas = useMemo(
    () =>
      areaNodes.map((n) => ({
        areaId: n.data.areaId,
        rect: { x: n.position.x, y: n.position.y, w: n.width ?? 0, h: n.height ?? 0 },
      })),
    [areaNodes],
  );
  const boardsDrawn = useMemo(
    () => drawnRects({ frames, areas: drawnAreas, tileRects: NO_TILE_RECTS, replaced: NO_TILE_OF }),
    [frames, drawnAreas],
  );
  const { boardTileLevel, areaLevel, levels: rollUpLevels, level: rollUpLevel } = rollUps;
  const boardTilesDrawn = useMemo(
    () =>
      boardTileLevel
        ? drawnRects({
            frames,
            areas: drawnAreas,
            tileRects: boardTileLevel.tileRects,
            replaced: boardTileLevel.replaced,
          })
        : boardsDrawn,
    [frames, drawnAreas, boardTileLevel, boardsDrawn],
  );
  const areasDrawn = useMemo(
    () =>
      areaLevel
        ? drawnRects({ frames, areas: drawnAreas, tileRects: areaLevel.tileRects, replaced: areaLevel.replaced })
        : boardsDrawn,
    [frames, drawnAreas, areaLevel, boardsDrawn],
  );
  const fitLevels = useMemo<FitLevels>(
    () => ({
      level: rollUpLevel,
      pinned: pin !== null,
      rectsAt: (level) => (level === 2 ? areasDrawn : level === 1 ? boardTilesDrawn : boardsDrawn),
      levelAt: (zoom) =>
        shownLevelNumber(rollUpLevels, levelFor(zoom, zoomLevelRef.current, rollUpLevels), pin, anyWalking),
    }),
    [rollUpLevel, rollUpLevels, pin, anyWalking, areasDrawn, boardTilesDrawn, boardsDrawn],
  );
  // The minimap reads where each area is from React Flow, so its tint follows an area being dragged.
  const minimapAreas = useMemo(
    () => (doc?.areas ?? []).map((a) => ({ id: a.id, color: AREA_MINIMAP_COLORS[a.color ?? 'none'] })),
    [doc],
  );
  const [flow, setFlow] = useState<FlowState>({ derived, nodes: derived });
  setFlowRef.current = setFlow;
  let flowNodes = flow.nodes;
  if (flow.derived !== derived) {
    // A board change rebuilds its nodes. Selection and measurements carry over, and a card being dragged keeps
    // following the pointer instead of jumping to where the board says it is.
    flowNodes = reconcile(flow.nodes, derived);
    setFlow({ derived, nodes: flowNodes });
  }
  // A board's own changes to React Flow's state (a selection dropped, cards snapped back), made on the canvas's copy:
  // `rf.setNodes` would replace every node with React Flow's, which may be a render behind.
  const updateCards = useCallback(
    (fn: (n: CardFlowNode) => CardFlowNode) =>
      setFlow((f) => {
        let changed = false;
        const next = f.nodes.map((n) => {
          if (n.type !== 'card') return n;
          const m = fn(n);
          if (m !== n) changed = true;
          return m;
        });
        return changed ? { ...f, nodes: next } : f;
      }),
    [],
  );
  // Selecting a card lets go of a selected link: Delete is then the card's.
  const selectLinkRef = useRef<(id: Id | null) => void>(() => {});
  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    if (changes.getByType('select').some((c) => c.selected)) selectLinkRef.current(null);
    setFlow((f) => ({ ...f, nodes: changes.applyTo(f.nodes) }));
  }, []);
  const farNodes = useRef(new WeakMap<FlowNode, { at: Point; node: FlowNode }>());
  const decorated = useRef(new WeakMap<FlowNode, { look: Look; node: FlowNode }>());
  const hiddenAreas = useRef(new WeakMap<FlowNode, FlowNode>());
  const lookedFrames = useRef(new WeakMap<FlowNode, { look: BoardLook; node: FlowNode }>());
  const nodes = useMemo(() => {
    // A frame of a board that is dimmed or hidden: one node object per look, as the cards.
    const lookFrame = (n: FlowNode): FlowNode => {
      // An area under a finished tile is hidden: the tile draws its colour and title.
      if (n.type === 'area') {
        if (!areasReplacedNow.has(n.data.areaId)) return n;
        const was = hiddenAreas.current.get(n);
        if (was) return was;
        const node: FlowNode = { ...n, hidden: true };
        hiddenAreas.current.set(n, node);
        return node;
      }
      const look = n.type === 'board' ? looks.get(n.data.boardId) : undefined;
      if (!look) return n;
      const was = lookedFrames.current.get(n);
      if (was?.look === look) return was.node;
      const node: FlowNode = look === 'hidden' ? { ...n, hidden: true } : { ...n, className: 'dimmed' };
      lookedFrames.current.set(n, { look, node });
      return node;
    };
    // Far zoom draws the cards on the far canvas, and the minimap draws them from the boards (CanvasMinimap). The
    // card nodes stay in the list, hidden: no DOM, so swapping between Far and Mid mounts only the cards in view, not
    // every card of every board. They are not their frame's children there, but placed where the frame is stored, and
    // the same object while that stays: dragging a frame then moves one node, not a thousand.
    if (lod === 'far')
      return flowNodes.map((n) => {
        if (n.type !== 'card') return lookFrame(n);
        const at = frames.get(n.data.boardId);
        if (!at) return n;
        const was = farNodes.current.get(n);
        if (was && was.at.x === at.x && was.at.y === at.y) return was.node;
        const node: FlowNode = {
          ...n,
          parentId: undefined,
          position: { x: n.position.x + at.x, y: n.position.y + at.y },
          draggable: false,
          selectable: false,
          hidden: true,
        };
        farNodes.current.set(n, { at: { x: at.x, y: at.y }, node });
        return node;
      });
    if (
      looks.size === 0 &&
      areasReplacedNow.size === 0 &&
      !scopes.some(({ decor: d }) => d.dimmed || d.hidden || d.focusCardId || d.roots || d.impacted)
    )
      return flowNodes;
    const decorOf = new Map(scopes.map((s) => [s.board.id, s.decor]));
    // Hidden cards stay in the list (same identity, measurements kept); React Flow just does not render them.
    // A decorated node is the same object while its node and its look stay: with one card selected nearly every card
    // is dimmed, and new copies on every change (a drag step, a remote drop) would make React Flow take in, and the
    // minimap draw, every card again.
    return flowNodes.map((n) => {
      if (n.type !== 'card') return lookFrame(n);
      const look: Look | null = nodeLook(n.data.card.id, decorOf.get(n.data.boardId), looks.get(n.data.boardId));
      if (!look) return n;
      const was = decorated.current.get(n);
      if (was?.look === look) return was.node;
      const node: FlowNode =
        look === 'focus'
          ? { ...n, className: 'checkin-focus', zIndex: 5 } // drawn above its neighbours
          : look === 'hidden'
            ? { ...n, hidden: true }
            : { ...n, className: look }; // dimmed, chain-root or chain-impacted
      decorated.current.set(n, { look, node });
      return node;
    });
  }, [flowNodes, lod, scopes, frames, looks, areasReplacedNow]);
  // A roll-up tile is a plain node sized to its rect, culled like a frame; one object per tile while the tile is the same.
  const rollupNodeCache = useRef(new WeakMap<object, RollUpFlowNode>());
  const rollupNodes = useMemo<RollUpFlowNode[]>(
    () =>
      rollUps.tiles.map((tile) => {
        let node = rollupNodeCache.current.get(tile);
        if (!node) {
          node = {
            id: rollupId(tile.areaId),
            type: 'rollup',
            position: { x: tile.rect.x, y: tile.rect.y },
            width: tile.rect.w,
            height: tile.rect.h,
            measured: { width: tile.rect.w, height: tile.rect.h },
            handles: NO_HANDLES,
            data: { tile },
            draggable: false,
            selectable: false,
            connectable: false,
            focusable: false,
            zIndex: ROLLUP_Z,
          };
          rollupNodeCache.current.set(tile, node);
        }
        return node;
      }),
    [rollUps.tiles],
  );
  // A board tile is the same: one node per tile object, on its board's frame.
  const boardTileNodeCache = useRef(new WeakMap<object, BoardTileFlowNode>());
  const boardTileNodes = useMemo<BoardTileFlowNode[]>(
    () =>
      rollUps.boardTiles.map((tile) => {
        let node = boardTileNodeCache.current.get(tile);
        if (!node) {
          node = {
            id: boardTileId(tile.boardId),
            type: 'boardTile',
            position: { x: tile.rect.x, y: tile.rect.y },
            width: tile.rect.w,
            height: tile.rect.h,
            measured: { width: tile.rect.w, height: tile.rect.h },
            handles: NO_HANDLES,
            data: { tile },
            draggable: false,
            selectable: false,
            connectable: false,
            focusable: false,
            zIndex: ROLLUP_Z,
          };
          boardTileNodeCache.current.set(tile, node);
        }
        return node;
      }),
    [rollUps.boardTiles],
  );
  // The same array as the nodes themselves while there are no tiles: a canvas without levels is drawn as it always was.
  // (Tile nodes are not in `FlowNode`: no handler of the canvas takes one, they are drawn and nothing more.)
  const allNodes = useMemo(
    () =>
      rollupNodes.length === 0 && boardTileNodes.length === 0
        ? nodes
        : ([...nodes, ...rollupNodes, ...boardTileNodes] as unknown as FlowNode[]),
    [nodes, rollupNodes, boardTileNodes],
  );
  // Lines are drawn above the frames, under the cards.
  const edgeLists = useSame(scopes.map((s) => s.edges));
  const edgeBoards = useSame(scopes.map((s) => s.board.id));
  const edges = useMemo<RelationFlowEdge[]>(
    () =>
      edgeLists.flatMap((list, i) =>
        hiddenBoards.has(edgeBoards[i] ?? '') ? [] : list.map((e) => (e.zIndex === 1 ? e : { ...e, zIndex: 1 })),
      ),
    [edgeLists, edgeBoards, hiddenBoards],
  );

  const boardIds = useMemo(() => loaded.map((f) => f.boardId), [loaded]);

  // --- the subscriptions: the frames in or near the view, and any board with a card open -----------------------
  // At a roll-up level every board of a tile meeting the region stays subscribed: its row's numbers are live (a board
  // tile holds its board alone). `replaced` maps a board to its tile's node id, so this groups the boards by tile.
  // Keyed on `replaced`, which keeps its identity by value: a tile's numbers changing leaves the owners alone.
  const { replaced } = rollUps;
  const tileBoards = useMemo(() => {
    const out = new Map<string, Id[]>();
    for (const [id, group] of replaced) {
      const ids = out.get(group);
      if (ids) ids.push(id);
      else out.set(group, [id]);
    }
    return out;
  }, [replaced]);
  const ownersOf = useCallback(
    (hostIds: readonly Id[]) => [
      ...cloneOwners(hostIds, cloneBoardsRef.current),
      ...(replaced.size ? tileMates(hostIds, replaced, tileBoards) : []),
    ],
    [replaced, tileBoards],
  );
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const regionKey = useRef('');
  const openCards = scopes.filter((s) => s.openCardId).map((s) => s.openCardBoardId ?? s.board.id);
  const openCardKey = openCards.join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `clonedOnMap` changes with the clones, which decide the owners kept
  const updateRegion = useCallback(
    (vp: Viewport) => {
      const { width: w, height: h } = store.viewportStore.getState();
      const list = boardsInView(
        vp,
        { width: w, height: h },
        frames,
        openCardKey ? openCardKey.split('\n') : [],
        undefined,
        ownersOf,
      );
      const key = list.join('\n');
      if (key === regionKey.current) return;
      regionKey.current = key;
      setInView(list);
    },
    [store, frames, openCardKey, setInView, ownersOf, clonedOnMap, rollUps.level],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pane's size changes the region
  useEffect(() => updateRegion(rf.getViewport()), [updateRegion, rf, width, height]);

  // Undo and redo send each step to its own board (or the canvas).
  const sendUndo = useCallback<Send>(
    (target: UndoTarget, command, opts) => {
      if (target.kind === 'canvas') return sendCanvas(command as CanvasCommand, meRef.current, opts);
      const scope = registry.get(target.boardId);
      // An archived or deleted board has left the canvas, so the undo of its archive or deletion goes to the server
      // directly; the server places the board again and the canvas change brings it back (§9).
      if (!scope && 'type' in command && (command.type === 'brainstorm.restore' || command.type === 'board.restore')) {
        return sendCommand(target.boardId, command as Command, meRef.current, opts).then((r) => r.change);
      }
      if (!scope) return Promise.reject(new Error('that board is not on this canvas any more'));
      return scope.handlers.send(command as Command, opts);
    },
    [registry, sendCanvas],
  );

  // --- focus and the pointer --------------------------------------------------------------------------------------
  const pointer = useRef<Point | null>(null);
  /** Focuses a board; false when the focus stays elsewhere (a check-in walk keeps it on its board). */
  const focus = useCallback(
    (boardId: Id): boolean => {
      if (boardId === focusedRef.current) return true;
      if (registry.get(focusedRef.current ?? '')?.walking) return false;
      focusedRef.current = boardId;
      setFocusedId(boardId);
      return true;
    },
    [registry],
  );
  const focusedNotice = useCallback(
    (message: string | null) => registry.get(focusedRef.current ?? '')?.handlers.notice(message),
    [registry],
  );
  const boardAt = useCallback(
    (client: Point): Id | null => {
      const p = rf.screenToFlowPosition(client);
      for (const [id, f] of frames) if (!hiddenBoards.has(id) && inside(f, p)) return id;
      return null;
    },
    [rf, frames, hiddenBoards],
  );
  const focused = focusedId ? registry.get(focusedId) : undefined;

  // --- links between boards: lines, the selected chain, marks for cards whose link lost its other end --------------
  const linkBoardOf = useCallback(
    (id: Id): ClientLinkBoard => registry.get(id)?.board ?? (feeds.has(id) ? 'loading' : undefined),
    [registry, feeds],
  );
  // The focused board's one selected card, as the board itself publishes it (never while walking, never hidden). Its
  // chain, for one board or many, is worked out here only; the boards go in canvas order (the chip's root order).
  const chainRoot = focused?.focusRoot ? { boardId: focused.board.id, cardId: focused.focusRoot } : null;
  // The mode a click chose, kept next to the card it chose it for: another root shows the full chain (S1).
  const [chainPick, setChainPick] = useState<ChainPick | null>(null);
  const chainBoards = useSame(scopes.map((s) => s.board));
  const chain = useCanvasChain(chainBoards, links, chainRoot, chainModeFor(chainPick, chainRoot));
  // "Impacted by a block": one answer for the canvas, worked out only when a board's filter asks for it.
  const [impactStore] = useState(() => new BlockImpactStore());
  impactStore.update(chainBoards, links);
  useEffect(() => impactStore.flush());
  // The chip visits the roots top to bottom, left to right by board, then by card; the marks themselves stay as they are.
  const chipChain = useMemo(
    () =>
      chain && chain.rootRefs.length > 1
        ? {
            ...chain,
            rootRefs: sortRootRefs(chain.rootRefs, frames, new Map(scopes.map((s) => [s.board.id, s.board]))),
          }
        : chain,
    [chain, frames, scopes],
  );
  // Both are the constants of a canvas without links; with links they keep their identity while equal.
  const danglingRef = useRef<ReturnType<typeof danglingCards> | typeof NO_DANGLING>(NO_DANGLING);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `scopes` stands for the boards the marks read
  const dangling = useMemo(() => {
    const next = links.length ? danglingCards(links, linkBoardOf, danglingRef.current) : NO_DANGLING;
    danglingRef.current = next;
    return next;
  }, [links, linkBoardOf, scopes]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `scopes` stands for the decor the look reads
  const drawables = useMemo(() => {
    if (!links.length) return NO_DRAWABLES;
    const look: LinkLook = {
      hidden: (ref) => hiddenBoards.has(ref.boardId) || !!registry.get(ref.boardId)?.decor.hidden?.has(ref.cardId),
      dimmed: (ref) =>
        looks.get(ref.boardId) === 'dimmed' || !!registry.get(ref.boardId)?.decor.dimmed?.has(ref.cardId),
      typeHidden: (boardId, typeId) => !!registry.get(boardId)?.hiddenTypeIds.includes(typeId),
      chain,
    };
    return drawableLinks(links, linkBoardOf, look);
  }, [links, linkBoardOf, registry, scopes, hiddenBoards, looks, chain]);
  const previousLinkEdges = useRef<ReadonlyMap<Id, LinkFlowEdge>>(new Map());
  const builtLinkEdges = useMemo(() => {
    if (lod === 'far' || drawables.length === 0) {
      previousLinkEdges.current = new Map();
      return NO_LINK_EDGES;
    }
    const built = linkEdges(drawables, previousLinkEdges.current);
    previousLinkEdges.current = built.byId;
    return built.edges;
  }, [drawables, lod]);
  const linkEdgeList = useSame(builtLinkEdges);
  const allEdges = useMemo<(RelationFlowEdge | LinkFlowEdge)[]>(
    () => (linkEdgeList.length ? [...edges, ...linkEdgeList] : edges),
    [edges, linkEdgeList],
  );
  const linkActions = useLinkActions({
    sendCanvas,
    undo,
    meRef,
    roles,
    links,
    boardOf: (id) => registry.get(id)?.board,
    say: setCanvasNotice,
  });
  selectLinkRef.current = linkActions.select;
  const { selectedId: selectedLinkId, select: selectLink } = linkActions;
  // At Far no link is drawn, so none stays selected.
  useEffect(() => {
    if (lod === 'far') selectLink(null);
  }, [lod, selectLink]);
  const shownEdges = useMemo(
    () =>
      selectedLinkId
        ? allEdges.map((e) => (e.id === linkEdgeId(selectedLinkId) ? { ...e, selected: true } : e))
        : allEdges,
    [allEdges, selectedLinkId],
  );
  // Lines draw only for the cards one looks at (lineReveal): hovered, selected, the walk's card, or the chain shown.
  const [lineReveal] = useState(createLineReveal);
  const selectedKey = useMemo(
    () =>
      nodes
        .filter((n) => n.selected)
        .map((n) => n.id)
        .join('\n'),
    [nodes],
  );
  const focusKey = scopes
    .flatMap((s) => (s.decor.focusCardId ? [nodeId(s.board.id, s.decor.focusCardId)] : []))
    .join('\n');
  const litNodes = useMemo(
    () => new Set([...(selectedKey ? selectedKey.split('\n') : []), ...(focusKey ? focusKey.split('\n') : [])]),
    [selectedKey, focusKey],
  );
  const chainNodes = useMemo(() => {
    if (!chain) return null;
    const out = new Set<string>();
    for (const [boardId, ids] of chain.cards) for (const id of ids) out.add(nodeId(boardId, id));
    return out;
  }, [chain]);
  useEffect(() => lineReveal.light(litNodes, chainNodes), [lineReveal, litNodes, chainNodes]);
  // Only a card starts a hover; a frame, an area or a tile under the pointer ends one, after the linger.
  const onNodeMouseEnter = useCallback(
    (_e: React.MouseEvent, n: FlowNode) => (n.type === 'card' ? lineReveal.hover(n.id) : lineReveal.leave()),
    [lineReveal],
  );
  // Also on empty canvas and off the canvas: a card swapped out under a still pointer (a zoom, a cull) never tells its leave.
  const endHover = useCallback(() => lineReveal.leave(), [lineReveal]);
  // The pane holds the nodes, so its pointer moves include theirs: only a move on the pane itself is empty canvas.
  const onPaneMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === e.currentTarget) lineReveal.leave();
    },
    [lineReveal],
  );
  const onEdgeMouseEnter = useCallback(() => lineReveal.hold(), [lineReveal]);
  // The screens that list links see them with their titles; the value follows the links and the board titles only.
  const titlesKey = useMemo(() => scopes.map((s) => `${s.board.id}\t${s.board.title}`).join('\n'), [scopes]);
  const { sendLink } = linkActions;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `titlesKey` stands for the board titles the callbacks read
  const linksValue = useMemo<LinksValue>(
    () => ({
      links,
      sendLink,
      boardTitleOf: (id) => registry.get(id)?.board.title ?? id,
      endOf: (ref) => {
        const end = linkEnd(ref, (id) => registry.get(id)?.board);
        if (end.kind === 'card') return { boardTitle: end.board.title, cardTitle: end.card.title, gone: null };
        const boardTitle = registry.get(ref.boardId)?.board.title ?? ref.boardId;
        // A board still loading is not gone.
        const gone = end.kind === 'board-gone' ? (linkBoardOf(ref.boardId) === 'loading' ? null : 'board') : 'card';
        return { boardTitle, cardTitle: ref.cardId, gone };
      },
      actorLabel: (boardId, actor) => {
        const board = registry.get(boardId)?.board;
        return board ? authorLabel(board, actor) : actor.kind === 'person' ? actor.personId : actor.agentId;
      },
    }),
    [links, sendLink, registry, linkBoardOf, titlesKey],
  );
  const farLinkList = useMemo(
    () => (lod === 'far' && drawables.length ? toFarLinks(drawables) : NO_FAR_LINKS),
    [lod, drawables],
  );

  const lanesOf = useCallback(
    (id: Id) => {
      const s = registry.get(id);
      const o = origins.get(id);
      return s && o ? laneBounds(s.board, s.collapsed, o) : null;
    },
    [registry, origins],
  );
  const nav = useMemo<CanvasNav>(() => ({ fit: fitLevels, lanesOf }), [fitLevels, lanesOf]);
  const liveOf = useCallback((id: Id) => live?.board(id) ?? null, [live]);
  const writesOf = useCallback((id: Id) => registry.get(id)?.writes.current ?? null, [registry]);
  const boardUnderPointer = useCallback(() => (pointer.current ? boardAt(pointer.current) : null), [boardAt]);
  // --- the creation toolbar's Card tool: a click on a lane makes a card there, by the N path -------------------------
  // No cards at Far or during a walk; no tools at all where the focused board takes no writes from you.
  const cardDisabled = lod === 'far' || anyWalking;
  const focusedAccess = focusedId ? boardAccess(roles, focusedId, focused?.board) : null;
  const cardHidden = !focusedAccess || !(focusedAccess.canWrite || focusedAccess.canWriteOwn);
  const creation = useCreationTool({ disabled: cardDisabled || cardHidden });
  const creating = creation.tool === 'card';
  const downAt = useRef<Point | null>(null);
  // `?canvas=` opens as Fit canvas fits, at once, when every frame is known and the pane has its size: at the level the
  // fit lands on, its tiles fitted.
  const fitted = useRef(!!openBoardId);
  const panZoomReady = useOptionsStore((s) => s.panZoom !== null);
  useEffect(() => {
    if (fitted.current || !panZoomReady || width === 0 || height === 0) return;
    if (loaded.length === 0 || frames.size < loaded.length) return;
    fitted.current = true;
    fitCanvasTo(rf, store, nav, 0);
  }, [panZoomReady, width, height, loaded, frames, nav, rf, store]);
  const scopeOf = (id: Id | undefined) => (id ? registry.get(id) : undefined);
  const focusedScope = () => scopeOf(focusedRef.current ?? undefined);
  const unlessBusy = (fn: () => void) => () => {
    if (!focusedScope()?.busy) fn();
  };
  // A board's place is a canvas step: during a walk, as with a drag, no board moves, and the step waits on the stack.
  const walkingRef = useRef(anyWalking);
  walkingRef.current = anyWalking;
  // The step is decided once my changes in flight have their answers: the walk is read then, not at the keypress.
  const undoStep = (verb: 'undo' | 'redo') => {
    focusedScope()?.handlers.notice(null);
    void undo[verb](sendUndo, (target, command) => {
      if (!walkingRef.current || !movesBoards(target, command)) return false;
      setCanvasNotice("Boards don't move during a check-in");
      return true;
    });
  };
  // A cross-board drop's choices (M10), open at the drop point until one is picked or it is cancelled.
  const [dropOffer, setDropOffer] = useState<(DropOffer & { at: Point }) | null>(null);
  const closeDropOffer = useCallback(() => setDropOffer(null), []);
  // --- brainstorm: the selected proposal has the keyboard (Enter accepts, Esc rejects, Tab walks the pending ones) ---
  const [proposalSel, setProposalSel] = useState<{ boardId: Id; proposalId: Id } | null>(null);
  const selectedProposal =
    proposalSel &&
    brainstormOf(registry.get(proposalSel.boardId)?.board ?? {})?.proposals.some((p) => p.id === proposalSel.proposalId)
      ? proposalSel
      : null;
  const proposalActions = useMemo<ProposalActions>(() => {
    const act = (verb: 'accept' | 'reject', boardId: Id, proposalId: Id) => {
      setProposalSel(null);
      registry.get(boardId)?.handlers.brainstorm[verb](proposalId);
    };
    return {
      selected: selectedProposal,
      select: (boardId, proposalId) => {
        if (proposalId === null) return setProposalSel(null);
        focus(boardId);
        setProposalSel({ boardId, proposalId });
      },
      accept: (boardId, proposalId) => act('accept', boardId, proposalId),
      reject: (boardId, proposalId) => act('reject', boardId, proposalId),
      menu: (e, boardId, proposalId) =>
        menuApi.current?.open(
          { x: e.clientX, y: e.clientY },
          'Proposal',
          proposalMenu(
            { canManageBoard: boardAccess(rolesRef.current, boardId).canManageBoard },
            { accept: () => act('accept', boardId, proposalId), reject: () => act('reject', boardId, proposalId) },
          ),
        ),
    };
  }, [selectedProposal, registry, focus]);
  const proposalKeys = () => {
    const sel = selectedProposal;
    if (
      !sel ||
      creating || // while the tool is armed Esc disarms it (onEscape), it does not reject the proposal
      !proposalKeysLive({
        selected: true,
        canManage: boardAccess(rolesRef.current, sel.boardId).canManageBoard,
        legendOpen: legendShown,
        dropOpen: !!dropOffer,
        busy: !!focusedScope()?.busy,
      })
    )
      return {};
    return {
      onAccept: () => proposalActions.accept(sel.boardId, sel.proposalId),
      onReject: () => proposalActions.reject(sel.boardId, sel.proposalId),
    };
  };
  const cycleProposals = (dir: 1 | -1): boolean => {
    // Only while a proposal is selected or the canvas pane has the focus: from the page or the toolbar Tab is the browser's.
    if (!tabWalksProposals(!!selectedProposal, document.activeElement)) return false;
    const scope = focusedScope();
    const origin = scope && origins.get(scope.board.id);
    const pending = scope ? (brainstormOf(scope.board)?.proposals ?? []) : [];
    if (!scope || !origin || pending.length === 0) return false;
    const centre = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const { headerWidth } = boardLayout(scope.board);
    const order = proposalOrder(
      pending.map((p) => ({
        id: p.id,
        x: origin.x + headerWidth + p.at.x + CARD_W / 2,
        y: origin.y + p.at.y + CARD_H / 2,
      })),
      centre,
    );
    const now = selectedProposal?.boardId === scope.board.id ? selectedProposal.proposalId : null;
    const next = stepProposal(order, now, dir);
    if (next) setProposalSel({ boardId: scope.board.id, proposalId: next });
    return !!next;
  };
  const cyclable =
    !anyWalking &&
    !dropOffer &&
    !focused?.busy &&
    !!focused &&
    (brainstormOf(focused.board)?.proposals.length ?? 0) > 0;

  // The shortcut legend: hidden (not closed) while a card modal or the settings dialog is open.
  const [legendOpen, setLegendOpen] = useState(false);
  const legendShown = legendOpen && !focused?.zoomLocked;
  // Not while a pop-up, picker, summary, modal or the settings dialog owns the keyboard.
  useLegendKey(() => setLegendOpen((o) => !o), !!focused?.busy);
  useShortcuts({
    onNewCard: unlessBusy(() => {
      const at = pointer.current;
      const id = at ? boardAt(at) : null;
      if (!at || !id) return;
      focus(id); // the new card's title, and any error, belong to that board's toolbar
      scopeOf(id)?.handlers.newCardAt(at);
    }),
    onFlip: unlessBusy(() => focusedScope()?.handlers.keys.flip()),
    onGesture: (key) => {
      if (focusedScope()?.busy || !pointer.current) return false;
      const card = cardUnder(pointer.current.x, pointer.current.y);
      const scope = scopeOf(card?.boardId);
      if (!card || !scope) return false;
      focus(card.boardId);
      return scope.handlers.gesture(card.id, key);
    },
    onUndo: unlessBusy(() => undoStep('undo')),
    onRedo: unlessBusy(() => undoStep('redo')),
    // Each board decides for itself: a VIEWER board's N, gestures, Delete and Settings do nothing (design call 25).
    onSettings: unlessBusy(() => focusedScope()?.handlers.keys.settings?.()),
    ...proposalKeys(),
    onCycle: cyclable ? cycleProposals : undefined,
    onEscape: () => {
      if (escapeClosesLegend(legendShown, () => setLegendOpen(false))) return; // the legend closes first, the selection stays
      if (creation.escape()) return; // then an armed tool (a title being typed took the first Esc itself)
      setProposalSel(null);
      selectLink(null);
      focusedScope()?.handlers.keys.escape();
    },
    onNext: focused?.handlers.keys.next ? () => focusedScope()?.handlers.keys.next?.() : undefined,
    onPrev: focused?.handlers.keys.prev ? () => focusedScope()?.handlers.keys.prev?.() : undefined,
    onDelete: () => linkActions.removeSelected() || focusedScope()?.handlers.keys.delete(),
    onViews: anyWalking ? undefined : unlessBusy(() => setViews({ boardId: null })),
  });

  // --- showing a board: the toolbar's "Story map" fits the view to one, once its frame is drawn (a new one's is not yet)
  const [showing, setShowing] = useState<Id | null>(null);
  const showBoard = useCallback((boardId: Id) => setShowing(boardId), []);
  useEffect(() => {
    const frame = showing === null ? undefined : frames.get(showing);
    if (showing === null || !frame) return;
    setShowing(null);
    fitFrames(rf, [frame], prefersReducedMotion() ? 0 : VIEW_JUMP_MS);
    focus(showing);
  }, [showing, frames, rf, focus]);
  /** The breadcrumb's board segment: fits the focused board, as a jump does (a pinned tile over it is lifted). */
  const fitBoardById = useCallback(
    (id: Id) => {
      if (walkingRef.current) return;
      setPin((was) => pinAfterJump(was, { kind: 'board', id }, (b) => rollUps.replaced.has(b)));
      showBoard(id);
    },
    [showBoard, rollUps.replaced],
  );
  const fitFocused = useCallback(() => {
    const id = focusedRef.current;
    if (id) fitBoardById(id);
  }, [fitBoardById]);
  /**
   * "+ Board" and "New board here": the new board is the focused one (if focus may move), and the view goes to its frame
   * once it is drawn, except during a check-in walk, which owns the camera.
   */
  const boardCreated = useCallback(
    (board: Board) => {
      focus(board.id);
      if (!walkingRef.current) showBoard(board.id);
    },
    [focus, showBoard],
  );

  // --- views: the jump -------------------------------------------------------------------------------------------
  const jumpLatest = useRef({ frames });
  jumpLatest.current = { frames };
  /** Where things are as this viewer draws them now: boards with their folds, and the areas. */
  const drawnGeometry = () => {
    const areaRects = new Map(
      areaNodes.map((n) => [
        n.data.areaId,
        { x: n.position.x, y: n.position.y, width: n.width ?? 0, height: n.height ?? 0 },
      ]),
    );
    return viewGeometry(
      (id) => {
        const s = registry.get(id);
        const origin = origins.get(id);
        return s && origin ? { board: s.board, collapsed: s.collapsed, origin } : null;
      },
      (id) => areaRects.get(id) ?? null,
    );
  };
  /** Filter first, then the camera, then the focus (views design, The jump); nothing during a walk or to what is gone. */
  const jumpTo = (view: View | PersonalView) => {
    const geometry = drawnGeometry();
    const { width: w, height: h } = store.viewportStore.getState();
    const plan = planJump(view, {
      walking: walkingRef.current,
      boards: scopes.map((s) => s.board),
      geometry,
      screen: { width: w, height: h },
      levels: rollUps.levels,
      replacedAt: rollUps.replacedAt,
    });
    if (!plan) return;
    // A view without a level leaves the pin, unless its target is under a pinned tile: a jump never lands under one.
    if (!plan.some((step) => step.kind === 'level'))
      setPin((was) => pinAfterJump(was, view.target, (id) => rollUps.replaced.has(id)));
    let settled: Promise<unknown> = Promise.resolve();
    for (const step of plan) {
      if (step.kind === 'boardFilter') registry.get(step.boardId)?.setFilter(step.state);
      else if (step.kind === 'level') setPin(step.level);
      else if (step.kind === 'camera')
        settled = rf.setViewport(step.camera, { duration: prefersReducedMotion() ? 0 : VIEW_JUMP_MS });
      else if (step.boardId) focus(step.boardId);
      else
        void settled.then(() => {
          // The board most in view once the camera has settled.
          const vp = rf.getViewport();
          const { width: sw, height: sh } = store.viewportStore.getState();
          const next = focusTarget(jumpLatest.current.frames, NONE_HIDDEN, {
            x: -vp.x / vp.zoom,
            y: -vp.y / vp.zoom,
            w: sw / vp.zoom,
            h: sh / vp.zoom,
          });
          if (next) focus(next);
        });
    }
  };

  // --- roll-ups: a click on a tile jumps to its source (aggregation design, Clicking) ---------------------------------
  const jumpToSource = (row: JumpRow) => {
    const { level, tiles, replaced } = rollUps;
    if (level === 0 || walkingRef.current) return;
    const nothing = () => setCanvasNotice('Nothing to show: that is not on the canvas yet');
    const jump = rowTarget(row, {
      frames,
      tiles: new Map(tiles.map((t) => [t.areaId, t.rollUp.boardIds])),
    });
    if (!jump) return nothing();
    const { width, height } = store.viewportStore.getState();
    const target = jump.target;
    let camera: Camera | null;
    let next = pin;
    if ('kind' in target) {
      // A board or a lane: where boards are drawn, and a pinned tile over it is lifted.
      camera = cameraFor(target, drawnGeometry(), { width, height }, { minZoom: jump.minZoom });
      next = pinAfterJump(pin, target, (id) => replaced.has(id));
    } else {
      // An area: its boards fit, landing on boards; pinned, the pin moves in and the fit is free.
      const pinned = pin?.kind === 'rollUp';
      camera = getViewportForBounds(
        { x: target.x, y: target.y, width: target.w, height: target.h },
        width,
        height,
        pinned ? VIEW_MIN_ZOOM : jump.minZoom,
        pinned ? VIEW_MAX_ZOOM : Math.min(jump.maxZoom, VIEW_MAX_ZOOM),
        PADDING,
      );
      // Pinned, the pin steps one level in: the areas give board tiles.
      if (pinned) next = pinOneIn(pin);
    }
    if (!camera) return nothing();
    if (next !== pin) setPin(next);
    void rf.setViewport(camera, { duration: prefersReducedMotion() ? 0 : VIEW_JUMP_MS });
    if ('boardId' in row) focus(row.boardId);
  };
  // The rows keep one function for good, so a tile renders again only when its own numbers change.
  const jumpToSourceRef = useRef(jumpToSource);
  jumpToSourceRef.current = jumpToSource;
  const onRowClick = useCallback((row: JumpRow) => jumpToSourceRef.current(row), []);

  // --- a clone's location (or the source's chip) jumps to the other card ------------------------------------------
  const jumpToCard = (target: CardTarget, options?: CardJumpOptions) => {
    if (walkingRef.current) return setCanvasNotice('Jumps are off during a check-in walk');
    const internal = rf.getInternalNode(nodeId(target.boardId, target.cardId));
    const at = internal?.internals.positionAbsolute;
    const plan = planCardJump(
      target,
      {
        cardCentre: at
          ? { x: at.x + (internal.measured.width ?? CARD_W) / 2, y: at.y + (internal.measured.height ?? CARD_H) / 2 }
          : null,
        frame: frames.get(target.boardId) ?? null,
      },
      rf.getZoom(),
    );
    if (!plan) return setCanvasNotice('Nothing to show: that is not on the canvas yet');
    const duration = prefersReducedMotion() ? 0 : VIEW_JUMP_MS;
    if (!options?.keepSelection) {
      focus(target.boardId);
      const id = nodeId(target.boardId, target.cardId);
      updateCards((n) => (n.selected !== (n.id === id) ? { ...n, selected: n.id === id } : n));
    }
    if (plan.type === 'center') void rf.setCenter(plan.x, plan.y, { zoom: plan.zoom, duration });
    else fitFrames(rf, [plan.rect], duration);
  };
  const jumpToCardRef = useRef(jumpToCard);
  jumpToCardRef.current = jumpToCard;
  const onCardJump = useCallback(
    (target: CardTarget, options?: CardJumpOptions) => jumpToCardRef.current(target, options),
    [],
  );

  // --- views: saving ----------------------------------------------------------------------------------------------
  /** What the save form reads: the camera and filters now, and the focused board's lanes as this viewer draws them. */
  const viewHere = (): ViewHere => {
    const { width: w, height: h } = store.viewportStore.getState();
    const s = focusedScope();
    const geometry = drawnGeometry();
    return {
      viewport: captureViewport(rf.getViewport(), { width: w, height: h }),
      filter: captureFilter(s ? { boardId: s.board.id, state: s.filter } : null),
      filterActive: !!s && activeFilterCount(s.filter) > 0,
      ...(rollUps.levels > 0
        ? {
            level: shownLevel(pin, rollUps.level),
            levelOffer: {
              label: rollUps.levelName(shownLevel(pin, rollUps.level)),
              pinned: pin !== null,
              replaces: (boardId: Id) => rollUps.replacedAt(shownLevel(pin, rollUps.level), boardId),
            },
          }
        : {}),
      lanes: s
        ? s.board.lanes.flatMap((l) => {
            const rect = geometry.laneOf(s.board.id, l.id);
            return rect ? [{ id: l.id, rect }] : [];
          })
        : [],
    };
  };
  // Shared views are canvas steps: on the canvas undo stack, as areas and placements are.
  const sendView = useMemo(() => trackedViewSend(undo, (c) => sendCanvas(c, meRef.current)), [undo, sendCanvas]);

  // --- React Flow's callbacks, routed to the board they happened on --------------------------------------------
  // The node handlers keep their identity: React Flow passes them to every node, so a new one would render all of
  // them again (a thousand per board) on each render of the canvas, such as every step of a frame drag.
  const onNodeClick = useCallback(
    (e: React.MouseEvent, node: FlowNode) => {
      if (node.type !== 'card') return;
      const mode = clickedChainMode(e);
      if (mode) setChainPick({ boardId: node.data.boardId, cardId: node.data.card.id, mode });
      // A board that could not take the focus opens nothing: its pop-up and modal would not be shown.
      const focused = focus(node.data.boardId);
      registry.get(node.data.boardId)?.handlers.onNodeClick(e, node.data.card.id, focused);
    },
    [focus, registry],
  );
  const onCardContextMenu = useCallback(
    (e: React.MouseEvent, node: FlowNode) => {
      if (node.type !== 'card') return;
      const focused = focus(node.data.boardId);
      registry.get(node.data.boardId)?.handlers.onNodeContextMenu(e, node.data.card.id, focused);
    },
    [focus, registry],
  );
  /** Where a dragged node is on the canvas: a member frame's position is relative to its area. */
  const onCanvas = (n: FlowNode): Point => {
    const parent = n.parentId ? rf.getInternalNode(n.parentId)?.internals.positionAbsolute : undefined;
    return parent ? { x: parent.x + n.position.x, y: parent.y + n.position.y } : n.position;
  };
  // While a frame is dragged, the area under its top-left corner lights up: the one it joins when let go.
  const slotTarget = useSlotTarget();
  // A cross-board drop's choices (M10), open at the drop point until one is picked or it is cancelled.
  // A card drag's ⌥ (M11): which dragged nodes are marked, and whether letting go clones at once.
  const altDrag = useRef<AltDrag | null>(null);
  // A canvas left mid-drag stops reading ⌥ and drops its marks.
  useEffect(
    () => () => {
      altDrag.current?.end();
    },
    [],
  );
  const mayDrop = (home: Id, host: Id) => ({
    writeHome: boardAccess(rolesRef.current, home).canWrite,
    writeHost: boardAccess(rolesRef.current, host).canWrite,
    adminHome: boardAccess(rolesRef.current, home).canManageBoard,
  });
  const trackAlt = (e: { altKey?: boolean }, dragged: CardFlowNode, all: FlowNode[], over: Id | null) => {
    const home = dragged.data.boardId;
    const nodes = (all.length > 0 ? all : [dragged]).filter(
      (n): n is CardFlowNode => n.type === 'card' && n.data.boardId === home,
    );
    // The selection is fixed for the drag: whether a board takes a clone of it is asked once per board entered.
    altDrag.current ??= new AltDrag((hostId) => {
      const homeScope = scopeOf(home);
      const host = scopeOf(hostId);
      return !!homeScope && !!host && dropChoices(homeScope.board, host.board, nodes, mayDrop(home, hostId)).clone;
    });
    altDrag.current.move(
      { altKey: !!e.altKey },
      nodes.map((n) => n.id),
      over,
      home,
    );
  };
  const onNodeDrag: OnNodeDrag<FlowNode> = (e, dragged, all) => {
    if (dragged.type === 'card') {
      const at = 'clientX' in e ? { x: e.clientX, y: e.clientY } : null;
      const id = at ? boardAt(at) : null;
      trackAlt(e, dragged, all, id);
      // Cards over a story map: its slot under the pointer is outlined (set only when the slot changes).
      const scope = scopeOf(id ?? undefined);
      const origin = id ? origins.get(id) : undefined;
      if (!at || !scope?.board.storyMap || !origin) return slotTarget.set(null);
      // The dragged card's own rect, as a drop reads it: its centre decides the slot, wherever it was grabbed.
      const abs = rf.getInternalNode(dragged.id)?.internals.positionAbsolute ?? onCanvas(dragged);
      const cards = (all.length > 0 ? all : [dragged]).flatMap((n) =>
        n.type === 'card' ? [{ boardId: n.data.boardId, cardId: n.data.card.id }] : [],
      );
      return slotTarget.set(
        slotTargetFor(
          scope.board,
          cards,
          { x: abs.x - origin.x, y: abs.y - origin.y, w: CARD_W, h: CARD_H },
          // A brainstorm board's cards are sent into the slot, when this viewer may send them there.
          (from) => {
            const homeScope = scopeOf(from);
            const nodes = (all.length > 0 ? all : [dragged]).filter(
              (n): n is CardFlowNode => n.type === 'card' && n.data.boardId === from,
            );
            return (
              !!homeScope &&
              dropChoices(homeScope.board, scope.board, nodes, mayDrop(from, scope.board.id)).send === true
            );
          },
        ),
      );
    }
    if (dragged.type !== 'board') return;
    const target = dropTargetFor(dragged.data.boardId, onCanvas(dragged));
    if (target !== dropTarget) setDropTarget(target);
  };
  // A selection dragged across boards is planned per board: one batch, so one undo step, per board.
  const onNodeDragStop: OnNodeDrag<FlowNode> = (e, dragged, all) => {
    slotTarget.clear();
    // What the mark showed is what the drop does, whatever the drop event's own ⌥ says.
    const mode = altDrag.current?.end() ?? 'plain';
    altDrag.current = null;
    if (dragged.type === 'area') return dropArea(dragged.data.areaId, onCanvas(dragged));
    if (dragged.type === 'board') {
      setDropTarget(null);
      return dropFrame(dragged.data.boardId, onCanvas(dragged));
    }
    const byBoard = new Map<Id, CardFlowNode[]>();
    for (const n of all.length > 0 ? all : [dragged]) {
      if (n.type !== 'card') continue;
      const list = byBoard.get(n.data.boardId) ?? [];
      list.push(n);
      byBoard.set(n.data.boardId, list);
    }
    // The board under the pointer decides (call 25, F21): a lane of another board gets a linked clone of each card of
    // the dragged node's board, as one batch, and those cards go back home. Anything else is the board's own drop.
    const home = dragged.type === 'card' ? dragged.data.boardId : null;
    const at = 'clientX' in e ? { x: e.clientX, y: e.clientY } : null;
    const target = at ? boardAt(at) : null;
    const host = target && target !== home ? scopeOf(target) : undefined;
    const origin = target ? origins.get(target) : undefined;
    const dropped = home ? byBoard.get(home) : undefined;
    const homeScope = scopeOf(home ?? undefined);
    if (host && origin && home && dropped && homeScope) {
      byBoard.delete(home);
      const rectOf = (n: CardFlowNode) => {
        const abs = rf.getInternalNode(n.id)?.internals.positionAbsolute ?? onCanvas(n);
        return { x: abs.x - origin.x, y: abs.y - origin.y, w: CARD_W, h: CARD_H };
      };
      const offer = dropAcross(homeScope, host, dropped, rectOf, mayDrop(home, host.board.id));
      if (at) letGo(offer, mode, (o) => setDropOffer({ ...o, at }));
    }
    for (const [id, list] of byBoard) scopeOf(id)?.handlers.onDrop(list);
  };
  // React Flow names a connection's ends after the handles (source = right dot), whichever way it was drawn; a relation
  // runs the way it was drawn, so remember the card it started at. A relation never joins two boards.
  const connectStart = useRef<string | null>(null);
  const onConnectStart = (_e: unknown, { nodeId }: OnConnectStartParams) => {
    connectStart.current = nodeId;
  };
  const relate = (fromNode: string, toNode: string, at?: Point) => {
    const from = parseNodeId(fromNode);
    const to = parseNodeId(toNode);
    if (!from || !to) return;
    // Two boards: a link, whose picker is the canvas's, for the person who may write the board it starts on.
    if (from.boardId !== to.boardId) return linkActions.draw(fromNode, toNode, at ?? pointer.current);
    // The relation picker is the focused board's: none for a board that could not take the focus.
    if (focus(from.boardId)) scopeOf(from.boardId)?.handlers.relate(from.id, to.id, at);
  };
  const onConnect = (c: Connection) => {
    const from = connectStart.current ?? c.source;
    relate(from, from === c.source ? c.target : c.source);
  };
  // Dropping on a card body (not exactly on its handle) connects to that card too.
  const onConnectEnd = (e: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    if (state.isValid || !('clientX' in e) || !state.fromNode) return;
    const el = document
      .elementsFromPoint(e.clientX, e.clientY)
      .find((x) => x.closest('.react-flow__node-card'))
      ?.closest('.react-flow__node-card');
    const target = el?.getAttribute('data-id');
    if (target) relate(state.fromNode.id, target, { x: e.clientX, y: e.clientY });
  };
  // A connection joins two cards of one board, or of two boards when the one it starts on may be written (a link).
  const isValidConnection = useCallback((c: Connection | Edge) => {
    const a = parseNodeId(c.source);
    const b = parseNodeId(c.target);
    if (!a || !b) return false;
    if (a.boardId === b.boardId) return true;
    const start = (connectStart.current ? parseNodeId(connectStart.current) : null) ?? a;
    return boardAccess(rolesRef.current, start.boardId).canWrite;
  }, []);
  /** The card drawn under the pointer beneath a link line; its board takes the focus, as a press on the card would. */
  const cardBeneathLine = (e: React.MouseEvent): FlowNode | null => {
    const under = document
      .elementsFromPoint(e.clientX, e.clientY)
      .find((x) => x.closest('.react-flow__node-card'))
      ?.closest('.react-flow__node-card');
    const node = rf.getNode(under?.getAttribute('data-id') ?? '') as FlowNode | undefined;
    if (node?.type !== 'card') return null;
    // Rendered with the focus before the gesture writes (the press went to the line, so nothing focused the board).
    flushSync(() => focus(node.data.boardId));
    return node;
  };
  /** The menu of a link line or a relation line: change its type, reverse it, remove it, decide it. */
  const openEdgeMenu = (e: React.MouseEvent, edge: Edge) => {
    const at = { x: e.clientX, y: e.clientY };
    const linkId = parseLinkEdgeId(edge.id);
    if (linkId) {
      const link = links.find((l) => l.id === linkId);
      if (!link) return;
      const roles = rolesRef.current;
      const type = LINK_TYPES.find((t) => t.id === link.typeId);
      const retype = retypeVia(roles, link);
      const reverse =
        type && isSymmetric(type)
          ? null
          : [link.from, link.to].map((end) => reverseVia(roles, link, end.boardId)).find((v) => v);
      const remove = removeVia(roles, link);
      const send = (command: CanvasCommand) => {
        setCanvasNotice(null);
        linkActions.sendLink(command).catch((err: Error) => setCanvasNotice(errorText(err)));
      };
      menuApi.current?.open(
        at,
        'Link',
        edgeMenu(
          {
            types: [...LINK_TYPES],
            currentType: link.typeId,
            canChange: retype !== null,
            canReverse: !!reverse,
            canRemove: remove !== null,
            decide: link.state === 'pending' && decideAccess(roles, link).allowed,
            dangling: linkDangling(link, linkBoardOf),
          },
          {
            retype: (typeId) => retype && send({ type: 'link.retype', linkId, typeId, via: retype }),
            reverse: () => reverse && send({ type: 'link.reverse', linkId, via: reverse }),
            remove: () => remove !== null && send({ type: 'link.remove', linkId, boardId: remove }),
            approve: () => send({ type: 'link.decide', linkId, state: 'active' }),
            reject: () => send({ type: 'link.decide', linkId, state: 'rejected' }),
          },
        ),
      );
      return;
    }
    const parsed = parseNodeId(edge.id);
    const scope = parsed ? scopeOf(parsed.boardId) : undefined;
    const relation = scope?.board.relations.find((r) => r.id === parsed?.id);
    if (!parsed || !scope || !relation) return;
    const type = scope.board.relationTypes.find((t) => t.id === relation.typeId);
    const canWrite = boardAccess(rolesRef.current, parsed.boardId).canWrite;
    const run = (command: Command) => scope.writes.current.run(command);
    menuApi.current?.open(
      at,
      'Relation',
      edgeMenu(
        {
          types: scope.board.relationTypes.map((t) => ({ id: t.id, name: t.name })),
          currentType: relation.typeId,
          canChange: canWrite && boardAllows(scope.board, 'relation.retype'),
          canReverse: canWrite && boardAllows(scope.board, 'relation.reverse') && !(type && isSymmetric(type)),
          canRemove: canWrite && boardAllows(scope.board, 'relation.remove'),
          decide: false,
        },
        {
          retype: (typeId) => run({ type: 'relation.retype', relationId: relation.id, typeId }),
          reverse: () => run({ type: 'relation.reverse', relationId: relation.id }),
          remove: () => run({ type: 'relation.remove', relationId: relation.id }),
          approve: () => {},
          reject: () => {},
        },
      ),
    );
  };
  // A secondary-button click opens the line's menu; ⌃-click arrives as a contextmenu on macOS too and keeps going to
  // the card beneath a link line (its status pop-up).
  const onEdgeContextMenu = (e: React.MouseEvent, edge: Edge) => {
    if (e.button === 0 && e.ctrlKey) {
      e.preventDefault(); // never the browser's menu, on a relation line or with no card beneath (N10)
      if (!parseLinkEdgeId(edge.id)) return;
      const node = cardBeneathLine(e);
      if (node) onCardContextMenu(e, node);
      return;
    }
    e.preventDefault();
    openEdgeMenu(e, edge);
  };
  const onEdgeClick = (e: React.MouseEvent, edge: Edge) => {
    const linkId = parseLinkEdgeId(edge.id);
    if (linkId) {
      // A link line is drawn over the cards, but the meeting gestures (⌥ Done, ⌃ status pop-up) belong to the card
      // under the pointer, exactly as if the line were not there. A plain click still selects the link.
      if (e.altKey || e.ctrlKey) {
        const node = cardBeneathLine(e);
        if (node) return onNodeClick(e, node);
      }
      // A selected link goes with Delete: no card or relation stays selected beside it.
      for (const s of scopes) s.handlers.selectEdge(null);
      updateCards((n) => (n.selected ? { ...n, selected: false } : n));
      selectLink(linkId);
      return;
    }
    selectLink(null);
    const parsed = parseNodeId(edge.id);
    if (!parsed) return;
    focus(parsed.boardId);
    scopeOf(parsed.boardId)?.handlers.selectEdge(parsed.id);
  };
  const onPaneClick = () => {
    setProposalSel(null);
    selectLink(null);
    for (const s of scopes) s.handlers.selectEdge(null);
  };

  // --- areas: "+ Area" and the editor, for those who may arrange the canvas ------------------------------------------
  const [areaEditor, setAreaEditor] = useState<{
    areaId: Id;
    anchor: Pick<DOMRect, 'left' | 'bottom'>;
    autoFocusTitle: boolean;
  } | null>(null);
  // The latest of what the callbacks below read, so they keep their identity (the area nodes and the toolbar take them).
  const areaInputs = useRef({ shown, frames });
  areaInputs.current = { shown, frames };
  // The frame that opens the new area's editor; it must not run after the canvas is gone.
  const editorFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(editorFrame.current), []);
  /** One area command: sent, put on the undo stack, and a refusal said in the canvas notice. True when it was applied. */
  const sendArea = useCallback(
    (command: CanvasCommand): Promise<boolean> => {
      setCanvasNotice(null);
      return undo.track(
        sendCanvas(command, meRef.current).then(
          (entry) => {
            undo.push(entry, { kind: 'canvas' });
            return true;
          },
          (e: Error) => {
            setCanvasNotice(errorText(e));
            return false;
          },
        ),
      );
    },
    [sendCanvas, undo, setCanvasNotice],
  );
  const openAreaEditor = useCallback(
    (areaId: Id, anchor: Pick<DOMRect, 'left' | 'bottom'>) => setAreaEditor({ areaId, anchor, autoFocusTitle: false }),
    [],
  );
  /** A new area centred on `around` (a window point), else on the middle of the pane. */
  const addAreaAt = useCallback(
    (around?: Point) => {
      const { shown: doc, frames: all } = areaInputs.current;
      if (!doc || walkingRef.current) return;
      const { domNode } = store.optionsStore.getState();
      const { width: w, height: h } = store.viewportStore.getState();
      const pane = domNode?.getBoundingClientRect();
      if (!pane) return;
      const centre = rf.screenToFlowPosition(around ?? { x: pane.left + w / 2, y: pane.top + h / 2 });
      const obstacles = obstacleFrames(doc, all);
      const at = newAreaSpot(doc, all, centre);
      // The new area opens its editor once the server has it, with its title ready to type.
      const before = new Set(doc.areas.map((a) => a.id));
      setCanvasNotice(null);
      // Tracked: an undo meanwhile waits for this, or it would take the step before.
      void undo.track(
        addNewArea((c) => sendCanvas(c, meRef.current), doc, obstacles, at).then(
          (entry) => {
            undo.push(entry, { kind: 'canvas' });
            if (entry.command.type !== 'area.add') return;
            const { id, x, y, width, height } = entry.command.area;
            if (!id || before.has(id)) return;
            // Bring it into view (zoom kept when it fits), then anchor the editor under its band as it is on screen.
            const rect = { x, y, w: width, h: height };
            const move = revealMove(rect, rf.getViewport(), store.viewportStore.getState());
            if (move.type === 'center') void rf.setCenter(move.x, move.y, { zoom: rf.getZoom(), duration: 0 });
            else if (move.type === 'fit') fitFrames(rf, [rect], 0);
            cancelAnimationFrame(editorFrame.current);
            editorFrame.current = requestAnimationFrame(() => {
              const band = rf.flowToScreenPosition({ x, y: y + AREA_TITLE_H });
              setAreaEditor({ areaId: id, anchor: { left: band.x, bottom: band.y }, autoFocusTitle: true });
            });
          },
          (e: Error) => setCanvasNotice(errorText(e)),
        ),
      );
    },
    [rf, store, sendCanvas, undo, setCanvasNotice],
  );
  const addArea = useCallback(() => addAreaAt(), [addAreaAt]);
  // The Canvas admins dialog: edits are sent at once and are not on the undo stack.
  const [adminsOpen, setAdminsOpen] = useState(false);
  const openCanvasAdmins = useCallback(() => setAdminsOpen(true), []);
  useEffect(() => {
    if (!canManageCanvas) setAdminsOpen(false);
  }, [canManageCanvas]);
  // During a check-in walk the walk owns the camera: views rest, and an open picker closes.
  const toggleViews = useCallback(
    () => setViews((open) => (open?.boardId === null || walkingRef.current ? null : { boardId: null })),
    [],
  );
  const toggleBoardViews = useCallback(
    (boardId: Id) => setViews((open) => (open?.boardId === boardId || walkingRef.current ? null : { boardId })),
    [],
  );
  useEffect(() => {
    if (anyWalking) setViews(null);
  }, [anyWalking]);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const scopesRef = useRef(scopes);
  scopesRef.current = scopes;
  const placedBoards = useCallback(
    () => scopesRef.current.filter((s) => framesRef.current.has(s.board.id)).map((s) => s.board),
    [],
  );
  const viewsOnly = useMemo(() => (views?.boardId ? boardViewsOnly(views.boardId) : undefined), [views?.boardId]);
  const tools = useMemo(
    () => ({
      addArea: canManageCanvas ? addArea : null,
      openCanvasAdmins: canManageCanvas ? openCanvasAdmins : undefined,
      walking: anyWalking,
      toggleViews,
      viewsOpen,
      toggleBoardViews,
      boardViewsOf: views?.boardId ?? null,
      writesOf,
      placedBoards,
      liveOf,
      storyMaps,
      boardIds: canvasBoardIds,
      showBoard,
    }),
    [
      placedBoards,
      storyMaps,
      canvasBoardIds,
      showBoard,
      canManageCanvas,
      addArea,
      openCanvasAdmins,
      anyWalking,
      toggleViews,
      viewsOpen,
      toggleBoardViews,
      views?.boardId,
      writesOf,
      liveOf,
    ],
  );
  // Losing the right to arrange the canvas closes the editor for good: it does not come back on a later promotion.
  useEffect(() => {
    if (!canManageCanvas) setAreaEditor(null);
  }, [canManageCanvas]);

  // --- right-click menus: the canvas, a board's frame and an area ---------------------------------------------------
  const menuApi = useRef<MenuApi | null>(null);
  const [newBoardAt, setNewBoardAt] = useState<{ client: Point; flow: Point; type?: string } | null>(null);
  const closeNewBoard = useCallback(() => setNewBoardAt(null), []);
  const [archivedAt, setArchivedAt] = useState<Point | null>(null);
  const closeArchived = useCallback(() => setArchivedAt(null), []);
  // "Import document…" (#54): from the canvas menu as a new board, from a frame's menu into that board.
  const [importing, setImporting] = useState<{ target: ImportTarget; boardTitle?: string } | null>(null);
  const closeImport = useCallback(() => setImporting(null), []);
  const imported = useCallback(
    (boardId: Id, change: { seq: number; inverse: Command | null } | null) => {
      if (change) undo.push(change, { kind: 'board', boardId });
      focus(boardId);
      if (!walkingRef.current) showBoard(boardId);
    },
    [undo, focus, showBoard],
  );
  // A board's title edited in place on its frame.
  const [renamingBoard, setRenamingBoard] = useState<Id | null>(null);
  const stopRenaming = useCallback(() => setRenamingBoard(null), []);
  const renameValue = useMemo(() => ({ boardId: renamingBoard, done: stopRenaming }), [renamingBoard, stopRenaming]);
  const jumpMs = () => (prefersReducedMotion() ? 0 : VIEW_JUMP_MS);
  const fitCanvasView = () => fitCanvasTo(rf, store, nav, jumpMs());
  const fitAreaView = (areaId: Id) => {
    const node = areaNodes.find((n) => n.data.areaId === areaId);
    if (!node) return;
    fitFrames(rf, [{ x: node.position.x, y: node.position.y, w: node.width ?? 0, h: node.height ?? 0 }], jumpMs());
  };
  const openCanvasMenu = (e: React.MouseEvent | MouseEvent) => {
    const at = { x: e.clientX, y: e.clientY };
    menuApi.current?.open(
      at,
      'Canvas',
      canvasMenu(
        { canCreateBoard, canManageCanvas, walking: walkingRef.current },
        {
          newBoardHere: () => setNewBoardAt({ client: at, flow: rf.screenToFlowPosition(at) }),
          newBrainstormHere: () =>
            setNewBoardAt({ client: at, flow: rf.screenToFlowPosition(at), type: BRAINSTORM_TYPE }),
          newAreaHere: () => addAreaAt(at),
          fitCanvas: fitCanvasView,
          saveView: () => {
            if (!walkingRef.current) setViews({ boardId: null });
          },
          archivedBoards: () => setArchivedAt(at),
          ...(doc && {
            importDocument: () => setImporting({ target: { canvasId: doc.id, at: rf.screenToFlowPosition(at) } }),
          }),
        },
      ),
    );
  };
  const openFrameMenu = (e: React.MouseEvent | MouseEvent, boardId: Id) => {
    const scope = registry.get(boardId);
    if (!scope) return openCanvasMenu(e);
    const access = boardAccess(rolesRef.current, boardId);
    const check = scope.frame.checkIn();
    // The board's own buttons do the rest; these need the board focused (its settings and check-in belong to it).
    const onFocused = (act: () => void) => () => {
      if (focus(boardId)) act();
    };
    menuApi.current?.open(
      { x: e.clientX, y: e.clientY },
      `Board ${scope.board.title}`,
      frameMenu(
        {
          canManageBoard: access.canManageBoard,
          canWrite: access.canWrite,
          arranges: arrangesBoard(rolesRef.current, boardId) && !walkingRef.current,
          allows: (type) => boardAllows(scope.board, type),
          checkInIdle: check.idle,
          walking: walkingRef.current,
          far: lod === 'far',
          joinable: check.joinable,
          hasLastCheckIn: check.hasLast,
        },
        {
          rename: () => setRenamingBoard(boardId),
          addLane: scope.frame.addLane,
          addColumn: scope.frame.addColumn,
          settings: onFocused(() => scope.frame.openSettings()),
          access: onFocused(() => scope.frame.openSettings('access')),
          startCheckIn: (baseline) => onFocused(() => scope.frame.startCheckIn(baseline))(),
          joinCheckIn: onFocused(scope.frame.joinCheckIn),
          fitBoard: () => fitBoardById(boardId),
          unplace: () => void sendArea({ type: 'canvas.unplaceBoard', boardId }),
          deleteBoard: () => scope.frame.deleteBoard(),
          ...(boardTypeOf(scope.board) === MAIN_BOARD_TYPE && {
            importDocument: () => setImporting({ target: { boardId }, boardTitle: scope.board.title }),
          }),
        },
      ),
    );
  };
  const openAreaMenu = (e: React.MouseEvent | MouseEvent, areaId: Id) => {
    const at = { x: e.clientX, y: e.clientY };
    menuApi.current?.open(
      at,
      `Area ${areasById.get(areaId)?.title ?? ''}`.trim(),
      areaMenu(
        { canManageCanvas, walking: walkingRef.current },
        {
          edit: () => openAreaEditor(areaId, { left: at.x, bottom: at.y }),
          fit: () => fitAreaView(areaId),
          remove: () => void sendArea({ type: 'area.remove', areaId }),
        },
      ),
    );
  };
  // The latest of the handlers above: React Flow passes the node handler to every node, so it keeps its identity.
  const menuHandlers = useRef({
    node: (_e: React.MouseEvent, _n: FlowNode) => {},
    pane: (_e: React.MouseEvent | MouseEvent) => {},
  });
  menuHandlers.current = {
    node: (e, node) => {
      if (node.type === 'card') return onCardContextMenu(e, node);
      // The native menu never shows on a frame or an area.
      e.preventDefault();
      if (node.type === 'board') openFrameMenu(e, node.data.boardId);
      else if (node.type === 'area') openAreaMenu(e, node.data.areaId);
    },
    pane: (e) => {
      e.preventDefault();
      // A frame's body lets the pointer through to the pane: a press on a board's lanes is still the board's.
      const boardId = boardAt({ x: e.clientX, y: e.clientY });
      if (boardId) openFrameMenu(e, boardId);
      else openCanvasMenu(e);
    },
  };
  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: FlowNode) => menuHandlers.current.node(e, node),
    [],
  );
  const onPaneContextMenu = useCallback((e: React.MouseEvent | MouseEvent) => menuHandlers.current.pane(e), []);
  const editedArea = areaEditor && canManageCanvas ? areasById.get(areaEditor.areaId) : undefined;

  // --- names: the admin chip on every frame reads them (`GET /api/people`) ------------------------------------------
  const people = usePeople();
  const peopleById = useMemo(() => new Map((people.list ?? []).map((p) => [p.id, p])), [people.list]);

  // Miro-style scrolling. React Flow pans on wheel and zooms on pinch. Two gaps are filled here: ⇧+wheel when the OS
  // does not turn it into a horizontal delta itself (panned), and ⌘+wheel, zoomed around the pointer from the event's
  // own metaKey, so it works over every part of the canvas whether or not React Flow saw the ⌘ keydown.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const motion = useViewMotion(host, linkEdgeList.length > 0);
  useEffect(() => {
    const el = host;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // The modal scrolls natively; the canvas behind it stays put.
      if ((e.target as HTMLElement).closest('.modal-backdrop')) return;
      // ⌘/ctrl+wheel zooms the canvas (React Flow); the browser page must never zoom with it.
      if (e.ctrlKey || e.metaKey) e.preventDefault();
      if (e.metaKey && !e.ctrlKey) {
        const flowEl = (e.target as HTMLElement).closest('.react-flow');
        if (!flowEl || e.deltaY === 0) return;
        e.stopImmediatePropagation();
        const vp = rf.getViewport();
        const step = e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002;
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vp.zoom * 2 ** (-e.deltaY * step)));
        const pane = flowEl.getBoundingClientRect();
        const px = e.clientX - pane.left;
        const py = e.clientY - pane.top;
        rf.setViewport({ x: px - ((px - vp.x) / vp.zoom) * zoom, y: py - ((py - vp.y) / vp.zoom) * zoom, zoom });
        return;
      }
      if (!e.shiftKey || e.metaKey || e.ctrlKey || e.deltaX !== 0 || e.deltaY === 0) return;
      if ((e.target as HTMLElement).closest('.nowheel')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const vp = rf.getViewport();
      const lines = e.deltaMode === 1 ? 20 : 1;
      rf.setViewport({ ...vp, x: vp.x - e.deltaY * lines * 0.5 });
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', onWheel, { capture: true });
  }, [host, rf]);

  // --- the Far layer: every board on one canvas -----------------------------------------------------------------
  const stores = useSame(scopes.map((s) => s.presence));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stores` stands for the scopes' presence stores
  const presenceStores = useMemo(() => {
    const out = new Map<Id, PresenceStore>();
    for (const s of scopes) if (s.presence) out.set(s.board.id, s.presence);
    return out;
  }, [stores]);
  const presenceCards = usePresenceCards(presenceStores);
  const farBoards = useMemo<FarBoard[]>(
    () =>
      lod !== 'far'
        ? []
        : scopes.flatMap((s) => {
            const origin = origins.get(s.board.id);
            const frame = frames.get(s.board.id);
            const look = looks.get(s.board.id);
            if (look === 'hidden') return [];
            return origin && frame
              ? [{ ...s.far, presenceCardIds: presenceCards.get(s.board.id), origin, frame, dimmed: look === 'dimmed' }]
              : [];
          }),
    [lod, scopes, origins, frames, presenceCards, looks],
  );

  const [openAt] = useState(() => {
    const id = openBoardId ?? loaded[0]?.boardId;
    const board = id ? (feeds.get(id)?.board() ?? null) : null;
    return openingViewport(board, (id && origins.get(id)) || NO_POINT);
  });
  const shownError = error ?? rolesError ?? (focusedId ? boardErrors.get(focusedId) : undefined);
  const walking = !!focused?.walking;
  const focusedOrigin = focusedId ? origins.get(focusedId) : undefined;
  /** While the Card tool is armed, a click (not the end of a drag) on the board area makes a card instead. */
  const onCreateClick = (e: React.MouseEvent) => {
    if (!creating || e.button !== 0) return;
    // A modified click is a meeting gesture (⌥ Done, ⌃ status, ⇧ / ⇧⌘ chain modes), not a creation click.
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const target = e.target as HTMLElement;
    if (!target.closest?.('.react-flow__renderer') || target.closest?.(NOT_A_CREATION_CLICK)) return;
    const down = downAt.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_PX) return;
    e.stopPropagation();
    const at = { x: e.clientX, y: e.clientY };
    const id = boardAt(at);
    if (!id) return setCanvasNotice('Click inside a lane');
    focus(id); // the new card's title, and any error, belong to that board's toolbar
    const outcome = scopeOf(id)?.handlers.newCardAt(at);
    if (outcome === 'created') creation.placed();
    else if (outcome === 'no-lane') scopeOf(id)?.handlers.notice('Click inside a lane');
  };

  return (
    <>
      {shownError && (
        <div role="alert" className="banner">
          {shownError}
        </div>
      )}
      <div
        className={creating ? 'canvas creating' : 'canvas'}
        data-board-version={focused?.board.version}
        ref={setHost}
        onPointerMove={(e) => {
          pointer.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerLeave={() => {
          pointer.current = null;
        }}
        onClickCapture={onCreateClick}
        onPointerDownCapture={(e) => {
          downAt.current = { x: e.clientX, y: e.clientY };
          // The board of the last pointer-down on a frame or a card is the focused one.
          const id = (e.target as HTMLElement).closest?.('.react-flow__node')?.getAttribute('data-id');
          if (!id) return;
          const boardId = id.startsWith('frame:') ? id.slice('frame:'.length) : parseNodeId(id)?.boardId;
          if (boardId) focus(boardId);
        }}
      >
        <CanvasListContext.Provider value={canvasList}>
          <ContextMenuHost>
            <MenuBridge apiRef={menuApi} />
            <RollUpJumpContext.Provider value={onRowClick}>
              <CardJumpContext.Provider value={onCardJump}>
                <ScopeRegistryContext.Provider value={registry}>
                  <OverlayHostContext.Provider value={host}>
                    <UpdateCardsContext.Provider value={updateCards}>
                      <LinksContext.Provider value={linksValue}>
                        <ProposalContext.Provider value={proposalActions}>
                          <ChainContext.Provider value={chain}>
                            <BlockImpactContext.Provider value={impactStore}>
                              <LinkedCardContexts
                                dangling={dangling}
                                clones={cloneViewMap}
                                clonedOn={clonedOnMap}
                                ownerLookups={ownerLookups}
                                storyMains={storyMainMap}
                              >
                                <FocusedNoticeContext.Provider value={focusedNotice}>
                                  <LodContext.Provider value={lod}>
                                    <AreasContext.Provider value={areasById}>
                                      <AreaEditorContext.Provider value={canManageCanvas ? openAreaEditor : null}>
                                        <PeopleContext.Provider value={peopleById}>
                                          <CanvasToolsContext.Provider value={tools}>
                                            <FrameRenameContext.Provider value={renameValue}>
                                              <SlotTargetContext.Provider value={slotTarget.target}>
                                                <LineRevealContext.Provider value={lineReveal}>
                                                  <ReactFlow<FlowNode, RelationFlowEdge | LinkFlowEdge>
                                                    nodes={allNodes}
                                                    edges={shownEdges}
                                                    nodeTypes={nodeTypes}
                                                    edgeTypes={edgeTypes}
                                                    onNodesChange={onNodesChange}
                                                    // React Flow 13 follows the system colour scheme and raises a selected
                                                    // line: the board keeps its light look and its line order.
                                                    forceColorMode="light"
                                                    elevateEdgesOnSelect={false}
                                                    onNodeDrag={onNodeDrag}
                                                    onNodeDragStop={onNodeDragStop}
                                                    // While the Card tool is armed a press on a card doesn't drag it.
                                                    nodesDraggable={!creating}
                                                    // Two quick clicks while armed make two cards, not a zoom.
                                                    zoomOnDoubleClick={!creating}
                                                    onNodeClick={onNodeClick}
                                                    onNodeContextMenu={onNodeContextMenu}
                                                    onNodeMouseEnter={onNodeMouseEnter}
                                                    onNodeMouseLeave={endHover}
                                                    onEdgeMouseEnter={onEdgeMouseEnter}
                                                    onEdgeMouseLeave={endHover}
                                                    onPaneMouseMove={onPaneMouseMove}
                                                    onMouseLeave={endHover}
                                                    onPaneContextMenu={onPaneContextMenu}
                                                    defaultViewport={openAt}
                                                    minZoom={MIN_ZOOM}
                                                    maxZoom={MAX_ZOOM}
                                                    // Culled at every zoom. At Far the cards are hidden, which the culling skips first, so only the
                                                    // frames are left. Switching it with the zoom would also render every card for one frame: the
                                                    // prop changes a render before React Flow's store gets the hidden nodes.
                                                    onlyRenderVisibleElements
                                                    onMove={(_e, vp) => {
                                                      motion.moved();
                                                      updateRegion(vp);
                                                    }}
                                                    onMoveEnd={motion.ended}
                                                    // Each card's handles are off on a board one may not write (CardNode).
                                                    nodesConnectable={lod === 'close'}
                                                    isValidConnection={isValidConnection}
                                                    onConnectStart={onConnectStart}
                                                    onClickConnectStart={onConnectStart}
                                                    onConnect={onConnect}
                                                    onConnectEnd={onConnectEnd}
                                                    onEdgeClick={onEdgeClick}
                                                    onEdgeContextMenu={onEdgeContextMenu}
                                                    onPaneClick={onPaneClick}
                                                    deleteKeyCode={null}
                                                    panOnScroll
                                                    panOnScrollMode={PanOnScrollMode.Free}
                                                    zoomOnScroll={false}
                                                    zoomOnPinch
                                                    zoomActivationKeyCode="Meta"
                                                    multiSelectionKeyCode={null}
                                                    // During a walk the arrows and Space step it: no keyboard node moves, no Space-to-pan.
                                                    disableKeyboardA11y={walking}
                                                    panActivationKeyCode={walking ? null : 'Space'}
                                                    proOptions={{ hideAttribution: true }}
                                                  >
                                                    {lod === 'far' && (
                                                      <FarLayer
                                                        boards={farBoards}
                                                        links={farLinkList}
                                                        keep={canvasBoardIds}
                                                      />
                                                    )}
                                                    {rollUps.levels > 0 && (
                                                      <BlockingLines
                                                        level={rollUps.level}
                                                        lines={rollUps.lines}
                                                        rects={rollUps.tileRects}
                                                        names={lineNames}
                                                      />
                                                    )}
                                                    {doc && (
                                                      <CanvasToolbar
                                                        canvasId={doc.id}
                                                        focused={focused?.board ?? null}
                                                        notice={focused ? shownNotice : null}
                                                        presence={focused?.presence ?? null}
                                                        onFitBoard={fitFocused}
                                                        onCreated={boardCreated}
                                                      />
                                                    )}
                                                    <Background />
                                                    <CanvasMinimap
                                                      boardIds={boardIds}
                                                      areas={minimapAreas}
                                                      frameColor={FRAME_COLOR}
                                                      lod={lod}
                                                    />
                                                    <Controls showInteractive={false} />
                                                    <CreationToolbar
                                                      tool={creation.tool}
                                                      sticky={creation.sticky}
                                                      onArm={creation.arm}
                                                      cardDisabled={cardDisabled}
                                                      cardHidden={cardHidden}
                                                    >
                                                      {focused && focusedOrigin && (
                                                        <ZoomControls
                                                          board={focused.board}
                                                          collapsed={focused.collapsed}
                                                          origin={focusedOrigin}
                                                          nav={nav}
                                                          boardUnderPointer={boardUnderPointer}
                                                          lod={lod}
                                                          disabled={focused.zoomLocked}
                                                          walking={anyWalking}
                                                          minFitZoom={rollUps.levels > 0 ? ROLLUP_EXIT_ZOOM : undefined}
                                                          beforeFit={
                                                            // A walk shows boards anyway; the pin comes back when it ends.
                                                            anyWalking
                                                              ? undefined
                                                              : (id) =>
                                                                  setPin((was) =>
                                                                    pinAfterJump(was, { kind: 'board', id }, (b) =>
                                                                      rollUps.replaced.has(b),
                                                                    ),
                                                                  )
                                                          }
                                                        />
                                                      )}
                                                    </CreationToolbar>
                                                    <ShortcutLegendButton
                                                      open={legendShown}
                                                      onClick={() => setLegendOpen((o) => !o)}
                                                    />
                                                    <ShortcutLegend
                                                      canManage={
                                                        !!focusedId && boardAccess(roles, focusedId).canManageBoard
                                                      }
                                                      open={legendShown}
                                                      onClose={() => setLegendOpen(false)}
                                                      readOnly={
                                                        !!focusedId &&
                                                        !(
                                                          boardAccess(roles, focusedId, focused?.board).canWrite ||
                                                          boardAccess(roles, focusedId, focused?.board).canWriteOwn
                                                        )
                                                      }
                                                    />
                                                    <ChainChipPanel marks={chipChain} />
                                                    {rollUps.levels > 0 && !anyWalking && (
                                                      <Panel position="bottom-left" className="rollup-level-panel">
                                                        <LevelChip
                                                          // The level shown, capped at the canvas's levels: an Areas
                                                          // pin on a canvas without areas reads Board tiles.
                                                          label={levelLabel(rollUps.level)}
                                                          depth={rollUps.level === 0 ? null : rollUps.level}
                                                          pinned={pin !== null}
                                                          onPin={() => setPin(shownLevel(pin, rollUps.level))}
                                                          onUnpin={() => setPin(null)}
                                                        />
                                                      </Panel>
                                                    )}
                                                    {loaded.map((f) => {
                                                      const origin = origins.get(f.boardId);
                                                      return origin ? (
                                                        <BoardController
                                                          key={f.boardId}
                                                          feed={f}
                                                          live={live?.board(f.boardId) ?? null}
                                                          me={me}
                                                          name={name}
                                                          focused={f.boardId === focusedId}
                                                          filtersOpen={f.boardId === focusedId && filtersOpen}
                                                          setFiltersOpen={setFiltersOpen}
                                                          publishNotice={setShownNotice}
                                                          registry={registry}
                                                          undo={undo}
                                                          origin={origin}
                                                        />
                                                      ) : null;
                                                    })}
                                                  </ReactFlow>
                                                </LineRevealContext.Provider>
                                              </SlotTargetContext.Provider>
                                            </FrameRenameContext.Provider>
                                          </CanvasToolsContext.Provider>
                                        </PeopleContext.Provider>
                                      </AreaEditorContext.Provider>
                                    </AreasContext.Provider>
                                    {areaEditor &&
                                      editedArea &&
                                      createPortal(
                                        <AreaEditor
                                          key={editedArea.id}
                                          area={editedArea}
                                          members={areaMembers(shown ?? { placements: {} }, editedArea.id).length}
                                          anchor={areaEditor.anchor}
                                          autoFocusTitle={areaEditor.autoFocusTitle}
                                          walking={anyWalking}
                                          send={(c) => void sendArea(c)}
                                          onFit={() => {
                                            const rects = areaMembers(
                                              shown ?? { placements: {} },
                                              editedArea.id,
                                            ).flatMap((id) => frames.get(id) ?? []);
                                            if (rects.length > 0) void sendArea(fitCommand(editedArea.id, rects));
                                          }}
                                          onClose={() => setAreaEditor(null)}
                                        />,
                                        document.body,
                                      )}
                                    {adminsOpen &&
                                      doc &&
                                      canManageCanvas &&
                                      createPortal(
                                        <CanvasAdmins
                                          doc={doc}
                                          send={(c) => sendCanvas(c, meRef.current)}
                                          onClose={() => setAdminsOpen(false)}
                                        />,
                                        document.body,
                                      )}
                                    {views && doc && (
                                      <CanvasViewPicker
                                        key={views.boardId ?? ''}
                                        doc={doc}
                                        boards={shownBoards}
                                        focused={focused?.board ?? null}
                                        here={viewHere}
                                        sendView={sendView}
                                        levelName={rollUps.levels > 0 ? rollUps.levelName : undefined}
                                        only={viewsOnly}
                                        onClose={() => setViews(null)}
                                        onJump={jumpTo}
                                      />
                                    )}
                                    {newBoardAt && doc && (
                                      <NewBoardAtPoint
                                        canvasId={doc.id}
                                        taken={canvasBoardIds}
                                        client={newBoardAt.client}
                                        at={newBoardAt.flow}
                                        type={newBoardAt.type}
                                        onCreated={boardCreated}
                                        onClose={closeNewBoard}
                                      />
                                    )}
                                    {importing && (
                                      <ImportDocument
                                        target={importing.target}
                                        boardTitle={importing.boardTitle}
                                        onApplied={imported}
                                        onClose={closeImport}
                                      />
                                    )}
                                    {archivedAt && doc && (
                                      <ArchivedBoards
                                        canvasId={doc.id}
                                        me={me}
                                        client={archivedAt}
                                        onClose={closeArchived}
                                      />
                                    )}
                                    {linkActions.picker && <RelationPicker {...linkActions.picker} />}
                                    {dropOffer && (
                                      <DropChoice
                                        at={dropOffer.at}
                                        move={dropOffer.move}
                                        clone={dropOffer.clone}
                                        onClose={closeDropOffer}
                                      />
                                    )}
                                    {canvasNotice && (
                                      <div className="canvas-toast" role="status">
                                        {canvasNotice}
                                      </div>
                                    )}
                                  </LodContext.Provider>
                                </FocusedNoticeContext.Provider>
                              </LinkedCardContexts>
                            </BlockImpactContext.Provider>
                          </ChainContext.Provider>
                        </ProposalContext.Provider>
                      </LinksContext.Provider>
                    </UpdateCardsContext.Provider>
                  </OverlayHostContext.Provider>
                </ScopeRegistryContext.Provider>
              </CardJumpContext.Provider>
            </RollUpJumpContext.Provider>
          </ContextMenuHost>
        </CanvasListContext.Provider>
      </div>
    </>
  );
});
