import { MarkerType, type NodeHandle, type NodesStore, Position, useNodesStore } from '@xyflow/react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { madeBy, themeLocked } from '../../shared/brainstorm';
import { EMPTY_FILTER } from '../../shared/defaults';
import { baselineTime, isClosedStatus, linkedCardIds } from '../../shared/derive';
import { cardVisibility, normalizeFilter, relationVisible, type Visibility } from '../../shared/filters';
import { CARD_H, CARD_W, cardRect, laneTops } from '../../shared/layout';
import type { Baseline, Board, Card, ChangeEntry, FilterState, Id } from '../../shared/types';
import { useChangedIds } from '../api';
import { useBlockImpact } from './blockImpactStore';
import {
  ChainContext,
  ClonedOnContext,
  CloneViewsContext,
  DanglingContext,
  OwnerLookupsContext,
  UpdateCardsContext,
} from './boardContexts';
import { type CardFlowNode, type CardLookups, type CloneNodeData, NO_LOOKUPS } from './CardNode';
import { type ClonedOn, type CloneView, farClones, viewCard } from './clones';
import { labelFractions } from './EdgeLabel';
import type { FarBoard, FarRelation } from './FarLayer';
import type { ValueCardFocus } from './LaneHeader';
import { edgeId, frameId, nodeId, parseNodeId } from './nodeIds';
import type { RelationFlowEdge } from './RelationEdge';
import type { NodeDecor, Point } from './scopes';
import type { Lod } from './zoom';

const UNFILTERED: FilterState = normalizeFilter(EMPTY_FILTER);

const UNKNOWN_RELATION_TYPE = { id: '', name: '', color: '#8a94a6', line: 'solid' as const };

/** On-screen handle size (10px plus a 2px border, styles.css). */
const HANDLE = 14;
/**
 * Where CardNode's handles sit, so React Flow can draw a relation line to a card it has never rendered (culled
 * off-screen cards are never measured). Measured positions replace these once a card is on screen.
 */
const CARD_HANDLES: NodeHandle[] = [
  { type: 'target', position: Position.Left, x: -HANDLE / 2, y: (CARD_H - HANDLE) / 2, width: HANDLE, height: HANDLE },
  {
    type: 'source',
    position: Position.Right,
    x: CARD_W - HANDLE / 2,
    y: (CARD_H - HANDLE) / 2,
    width: HANDLE,
    height: HANDLE,
  },
];

const NO_IDS: Id[] = [];
const NO_CLONES: readonly CloneView[] = [];
const UNKNOWN_STATUS_COLOR = '#8a94a6';

/** A clone's node data is the same while what it shows is (the owner's lookups are kept by value per board). */
const sameClone = (a: CloneNodeData | undefined, b: CloneNodeData | undefined): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.gone === b.gone &&
    a.ownerTitle === b.ownerTitle &&
    a.laneTitle === b.laneTitle &&
    a.released === b.released &&
    a.movedTo === b.movedTo &&
    a.lookups === b.lookups &&
    a.of.boardId === b.of.boardId &&
    a.of.cardId === b.of.cardId);
/** This board's selected cards, by card id; the same array while they don't change. */
export function useSelectedCards(boardId: Id): Id[] {
  const last = useRef<{ nodes: unknown; ids: Id[] }>({ nodes: null, ids: NO_IDS });
  const select = useCallback(
    (s: NodesStore) => {
      // The nodes array is the same while only the viewport moves: nothing to scan then.
      if (s.nodes === last.current.nodes) return last.current.ids;
      const ids: Id[] = [];
      for (const n of s.nodes) {
        if (!n.selected || n.type !== 'card') continue;
        const data = n.data as CardFlowNode['data'];
        if (data.boardId === boardId) ids.push(data.card.id);
      }
      const was = last.current.ids;
      const same = ids.length === was.length && ids.every((id, i) => id === was[i]);
      last.current = { nodes: s.nodes, ids: same ? was : ids.length ? ids : NO_IDS };
      return last.current.ids;
    },
    [boardId],
  );
  return useNodesStore(select);
}

/**
 * A board's card nodes and relation lines, how the canvas draws them (filters, focus mode, a check-in walk, a value
 * card's links), the selection, and what the Far layer draws instead. Nodes are frame-relative (the frame is their
 * parent node); `selectedEdgeId` is the selected relation only while the filter shows it.
 */
export function useCardNodes({
  board,
  focused,
  closed,
  headerWidth,
  canWrite,
  canManageBoard = true,
  ownerId = null,
  offset,
  lod,
  savedFilter,
  baseline,
  changes,
  syncTick,
  walking,
  focusCardId,
  editingId,
  popIds,
  farColors,
}: {
  board: Board;
  /** Filters dim and hide on the focused board only. */
  focused: boolean;
  /** The lanes drawn collapsed. */
  closed: ReadonlySet<Id>;
  /** The value column's width, a drag's preview included. */
  headerWidth: number;
  canWrite: boolean;
  /** A brainstorm board's themes drag only for its board admin (R14); default true. */
  canManageBoard?: boolean;
  /** A board viewer on a brainstorm board: the person whose own stickies may still be dragged. */
  ownerId?: Id | null;
  /** Board point (0, 0) in the frame: `frameOffset(board)`. */
  offset: Point;
  lod: Lod;
  /** The viewer's own filter and baseline. */
  savedFilter: FilterState;
  baseline: Baseline;
  /** The feed's live changes and sync tick, for the cards changed since the baseline. */
  changes: ChangeEntry[];
  syncTick: number;
  /** A check-in walk is running here, standing on `focusCardId` (if a card). */
  walking: boolean;
  focusCardId: Id | null;
  /** The card being titled. */
  editingId: Id | undefined;
  /** The cards popping as they turn Done. */
  popIds: ReadonlySet<Id>;
  farColors: ReadonlyMap<Id, string>;
}) {
  // Filters dim and hide on the focused board only; the others are drawn unfiltered. During a check-in filters dim
  // instead of hiding (the layout stays recognisable) and closed cards are dimmed. Only for the walk: the viewer's own
  // filter is not touched and is back once it ends.
  const filter = useMemo<FilterState>(() => {
    if (!focused) return UNFILTERED;
    if (!walking) return savedFilter;
    const closedStatusIds = board.statuses.filter((st) => isClosedStatus(board, st.id)).map((st) => st.id);
    return {
      ...savedFilter,
      mode: 'dim',
      hiddenStatusIds: [...new Set([...savedFilter.hiddenStatusIds, ...closedStatusIds])],
    };
  }, [focused, walking, savedFilter, board]);
  // The window start is fixed when the baseline (or the last check-in) changes, not on every render. A check-in
  // walk compares with the baseline it was started with, counted back from its start.
  const lastCheckInAt = board.lastCheckIn?.endedAt;
  const session = walking ? board.activeCheckIn : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: lastCheckInAt and session.id stand for their objects
  const since = useMemo(
    () =>
      session
        ? baselineTime(board, session.baseline, session.startedAt)
        : baselineTime(board, baseline, new Date().toISOString()),
    [lastCheckInAt, baseline, session?.id],
  );
  // This board's linked clones and, per card, the boards that show it as a clone: both go into node data (F15).
  const cloneViews = useContext(CloneViewsContext).get(board.id) ?? NO_CLONES;
  const clonedOn = useContext(ClonedOnContext).get(board.id);
  const ownerLookups = useContext(OwnerLookupsContext);
  // The cards the filters, dimming and focus see: the board's own and its clones (a clone's id is a card id here).
  const cloneCards = useMemo(() => cloneViews.map(viewCard), [cloneViews]);
  const allCards = useMemo(
    () => (cloneCards.length ? [...board.cards, ...cloneCards] : board.cards),
    [board.cards, cloneCards],
  );
  const changed = useChangedIds(board.id, since, changes, syncTick);
  // "Impacted by a block": the canvas-wide answer, worked out only while this filter is on (chain-modes design 4).
  const blocked = useBlockImpact(board.id, filter.blockedOnly === true);
  const cardVis = useMemo(
    () => new Map<Id, Visibility>(allCards.map((c) => [c.id, cardVisibility(board, c, filter, changed, blocked)])),
    [board, allCards, filter, changed, blocked],
  );
  // A card that just turned Done keeps full strength while it pops, though the check-in look dims done cards.
  // The card being titled stays visible and undimmed whatever the filter says, or its editor could never mount.
  const filterDimmed = useMemo(() => {
    const ids = allCards
      .filter((c) => c.id !== editingId && c.id !== focusCardId && !popIds.has(c.id) && cardVis.get(c.id) === 'dimmed')
      .map((c) => c.id);
    return ids.length ? new Set(ids) : undefined;
  }, [allCards, cardVis, editingId, focusCardId, popIds]);
  // Filtered-out cards and the cards of closed lanes are not shown (their nodes stay, hidden, so measurements persist).
  const filterHidden = useMemo(() => {
    const ids = allCards
      .filter(
        (c) => c.id !== editingId && c.id !== focusCardId && (cardVis.get(c.id) === 'hidden' || closed.has(c.laneId)),
      )
      .map((c) => c.id);
    return ids.length ? new Set(ids) : undefined;
  }, [allCards, cardVis, closed, editingId, focusCardId]);

  // Focus mode: with exactly one card selected, everything outside its relation chain is faint.
  // A selected card that is hidden is no focus root: it would dim the whole visible board.
  const selected = useSelectedCards(board.id);
  const selectedIds = useMemo(() => selected.filter((id) => !filterHidden?.has(id)), [selected, filterHidden]);
  // Not during a walk: a card clicked there (⌥-click to mark it done) would dim the lane under discussion.
  const focusId = selectedIds.length === 1 && !walking ? (selectedIds[0] as Id) : null;
  // The chain comes from the canvas, worked out once for one board or many from the focused board's `focusId`; a board
  // it doesn't reach has none and stays as it is.
  const marks = useContext(ChainContext);
  const chain = marks?.cards.get(board.id) ?? null;
  const chainRoots = marks?.roots.get(board.id);
  const chainImpacted = marks?.impacted.get(board.id);
  const dangling = useContext(DanglingContext).get(board.id);
  // The lists a card's front reads besides the card; same identity until one of them changes.
  const lookupsRef = useRef<CardLookups | null>(null);
  const lookups = useMemo<CardLookups>(() => {
    const next = { statuses: board.statuses, types: board.types, people: board.people, agents: board.agents };
    if (!lookupsRef.current || JSON.stringify(lookupsRef.current) !== JSON.stringify(next)) lookupsRef.current = next;
    return lookupsRef.current;
  }, [board.statuses, board.types, board.people, board.agents]);

  // Hovering a value card (or pinning it with a click) lights up its linked cards and dims every other card, also at Far.
  const [hoverVc, setHoverVc] = useState<Id | null>(null);
  const [pinnedVc, setPinnedVc] = useState<Id | null>(null);
  const vcFocusId = hoverVc ?? pinnedVc;
  const vcFocus = useMemo<ValueCardFocus>(
    () => ({
      active: vcFocusId,
      hover: setHoverVc,
      toggle: (id) => setPinnedVc((cur) => (cur === id ? null : id)),
    }),
    [vcFocusId],
  );
  const vcLinked = useMemo(() => {
    if (!vcFocusId) return null;
    const ids = new Set(linkedCardIds(board, vcFocusId));
    return ids.size ? ids : null;
  }, [board, vcFocusId]);
  const dimmedIds = useMemo<ReadonlySet<Id> | undefined>(() => {
    if (vcLinked) {
      const out = new Set(allCards.filter((c) => !vcLinked.has(c.id)).map((c) => c.id));
      for (const id of filterDimmed ?? []) out.add(id);
      return out;
    }
    if (!chain) return filterDimmed;
    const out = new Set(allCards.filter((c) => !chain.has(c.id)).map((c) => c.id));
    for (const id of filterDimmed ?? []) out.add(id);
    return out;
  }, [allCards, chain, filterDimmed, vcLinked]);
  const decor = useMemo<NodeDecor>(
    () => ({
      dimmed: dimmedIds,
      hidden: filterHidden,
      focusCardId,
      dangling,
      roots: chainRoots,
      impacted: chainImpacted,
    }),
    [dimmedIds, filterHidden, focusCardId, dangling, chainRoots, chainImpacted],
  );

  // A card whose own data, place and flags are unchanged keeps its node object, so one remote change (a drop by someone
  // else) renders that card and not the whole board: every command makes the client's copy of the board entirely new.
  // Positions are frame-relative: the frame is the card's parent node.
  const nodeCache = useRef(new Map<Id, CardFlowNode>());
  const parent = frameId(board.id);
  const derived = useMemo<CardFlowNode[]>(() => {
    const tops = laneTops(board, closed);
    const last = nodeCache.current;
    const next = new Map<Id, CardFlowNode>();
    /** One node: the cached one while its card, place, flags and clone data are the same. */
    const build = (card: Card, clone: CloneNodeData | undefined, hosts: readonly ClonedOn[] | undefined) => {
      const r = cardRect(card, tops, { headerWidth });
      const x = offset.x + r.x;
      const y = offset.y + r.y;
      const draggable =
        (canWrite && (canManageBoard || !themeLocked(board, card))) || (ownerId !== null && madeBy(card, ownerId));
      const was = last.get(card.id);
      if (
        was &&
        was.position.x === x &&
        was.position.y === y &&
        was.draggable === draggable &&
        was.data.clonedOn === hosts &&
        sameClone(was.data.clone, clone) &&
        (was.data.card === card || JSON.stringify(was.data.card) === JSON.stringify(card))
      ) {
        next.set(card.id, was);
        return was;
      }
      // Fixed size: React Flow treats a node without dimensions as unmeasured and hides it until it has measured it.
      const node: CardFlowNode = {
        id: nodeId(board.id, card.id),
        type: 'card',
        parentId: parent,
        position: { x, y },
        width: CARD_W,
        height: CARD_H,
        // A clone has no handles: relations and links belong to the owner's card.
        ...(clone ? {} : { handles: CARD_HANDLES }),
        data: { boardId: board.id, card, ...(clone && { clone }), ...(hosts && { clonedOn: hosts }) },
        draggable,
      };
      next.set(card.id, node);
      return node;
    };
    const nodes = board.cards.map((card) => build(card, undefined, clonedOn?.get(card.id)));
    // On a story map every clone is a released slot; its note is a string, so the node's data is equal by value.
    const released = board.storyMap !== undefined;
    for (const [i, view] of cloneViews.entries()) {
      const { clone } = view;
      const gone = view.gone;
      nodes.push(
        build(
          cloneCards[i] as Card,
          {
            of: clone.of,
            gone,
            ownerTitle: view.ownerTitle,
            laneTitle: view.laneTitle,
            ...(released && { released, movedTo: view.movedTo ?? null }),
            lookups: (!gone && ownerLookups.get(clone.of.boardId)) || NO_LOOKUPS,
          },
          undefined,
        ),
      );
    }
    nodeCache.current = next;
    return nodes;
  }, [
    board,
    closed,
    headerWidth,
    canWrite,
    canManageBoard,
    ownerId,
    offset.x,
    offset.y,
    parent,
    clonedOn,
    cloneViews,
    cloneCards,
    ownerLookups,
  ]);
  const derivedRef = useRef(derived);
  derivedRef.current = derived;

  // Edge objects are rebuilt only when the relations change; focus and selection swap in a few copies.
  const baseEdges = useMemo<RelationFlowEdge[]>(() => {
    const shown = board.relations.filter(
      (r) => relationVisible(r, filter, cardVis) && !filterHidden?.has(r.from) && !filterHidden?.has(r.to),
    );
    const labelAt = labelFractions(shown);
    return shown.map((r) => {
      const type = board.relationTypes.find((t) => t.id === r.typeId) ?? UNKNOWN_RELATION_TYPE;
      return {
        id: edgeId(board.id, r.id),
        source: nodeId(board.id, r.from),
        target: nodeId(board.id, r.to),
        type: 'relation',
        ariaLabel: `Edge from ${r.from} to ${r.to}`,
        markerEnd: { type: MarkerType.ArrowClosed, color: type.color },
        data: { boardId: board.id, type, dimmed: false, labelAt: labelAt.get(r.id) },
      };
    });
  }, [board.id, board.relations, board.relationTypes, filter, cardVis, filterHidden]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<Id | null>(null);
  // A selection the filter has hidden is not acted on (and is forgotten).
  const selectedEdge = selectedEdgeId ? edgeId(board.id, selectedEdgeId) : null;
  const visibleSelectedEdgeId = baseEdges.some((e) => e.id === selectedEdge) ? selectedEdgeId : null;
  useEffect(() => {
    if (selectedEdgeId && !visibleSelectedEdgeId) setSelectedEdgeId(null);
  }, [selectedEdgeId, visibleSelectedEdgeId]);
  const edges = useMemo(() => {
    if (lod === 'far') return [];
    const inChain = (id: string) => !!chain?.has(parseNodeId(id)?.id ?? '');
    const isDimmed = (id: string) => !!filterDimmed?.has(parseNodeId(id)?.id ?? '');
    return baseEdges.map((e) => {
      const dimmed = (!!chain && !(inChain(e.source) && inChain(e.target))) || isDimmed(e.source) || isDimmed(e.target);
      const sel = e.id === selectedEdge;
      return dimmed || sel ? { ...e, selected: sel, data: { ...e.data!, dimmed } } : e;
    });
  }, [baseEdges, chain, filterDimmed, selectedEdge, lod]);

  /** Sets nodes of this board only (React Flow holds every board's). */
  const updateCards = useContext(UpdateCardsContext);
  const setMyNodes = useCallback(
    (fn: (n: CardFlowNode) => CardFlowNode) => updateCards((n) => (n.data.boardId === board.id ? fn(n) : n)),
    [updateCards, board.id],
  );

  const unselect = useCallback(() => {
    if (selected.length > 0) setMyNodes((n) => (n.selected ? { ...n, selected: false } : n));
  }, [selected, setMyNodes]);

  const farRelations = useMemo<FarRelation[]>(
    () =>
      board.relations
        .filter((r) => relationVisible(r, filter, cardVis) && !filterHidden?.has(r.from) && !filterHidden?.has(r.to))
        .map(({ from, to }) => ({ from, to })),
    [board.relations, filter, cardVis, filterHidden],
  );
  // Worked out once per views array and colour function, never in the Far draw loop (F22).
  const colorOf = useCallback(
    (v: CloneView) =>
      (v.card && ownerLookups.get(v.clone.of.boardId)?.statuses.find((st) => st.id === v.card?.statusId)?.color) ||
      UNKNOWN_STATUS_COLOR,
    [ownerLookups],
  );
  const farCloneList = useMemo(
    () => (cloneViews.length ? farClones(cloneViews, colorOf) : undefined),
    [cloneViews, colorOf],
  );
  const far = useMemo<Omit<FarBoard, 'origin' | 'frame'>>(
    () => ({
      board,
      collapsed: closed,
      relations: farRelations,
      dimmedCardIds: dimmedIds,
      hiddenCardIds: filterHidden,
      changedCardIds: changed,
      flashCardIds: popIds,
      rootCardIds: chainRoots,
      impactedCardIds: chainImpacted,
      typeColors: farColors,
      clones: farCloneList,
    }),
    [
      board,
      closed,
      farRelations,
      dimmedIds,
      filterHidden,
      changed,
      popIds,
      chainRoots,
      chainImpacted,
      farColors,
      farCloneList,
    ],
  );

  return {
    nodes: derived,
    edges,
    derivedRef,
    setMyNodes,
    selectedEdgeId: visibleSelectedEdgeId,
    setSelectedEdgeId,
    selected,
    unselect,
    changed,
    lookups,
    vcFocus,
    decor,
    far,
    focusRoot: focusId,
    hiddenTypeIds: filter.hiddenRelationTypeIds,
  };
}
