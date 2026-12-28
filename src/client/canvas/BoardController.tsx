import { useReactFlow } from '@xyflow/react';
import {
  memo,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { frameSizeOf } from '../../shared/boardTypes/registry';
import { clonesOf } from '../../shared/clones';
import { boardLayout, COLUMN_HEAD_H, cardRect, laneTops, type Rect } from '../../shared/layout';
import type { Actor, Baseline, Board, BoardLayout, Id } from '../../shared/types';
import { errorText } from '../api';
import { useCardTypes, useFarColors } from '../cardTypes/useCardTypes';
import { CHECKIN_INSETS } from '../checkin/CheckInBar';
import { useCheckIn } from '../checkin/useCheckIn';
import { DONE_POP_MS, type Locator, useAnimationsSetting, useCelebrations } from '../effects/useCelebrations';
import { ContextMenuContext } from '../interaction/ContextMenu';
import type { UndoStack, UndoTarget } from '../interaction/undo';
import type { BoardFeed } from '../live/boardFeed';
import { PointerLayer } from '../live/PointerLayer';
import { claimTyped } from '../live/typedCards';
import type { LiveHandle } from '../live/useLive';
import type { SectionId } from '../settings/BoardSettings';
import { useFilterPrefs } from '../toolbar/FilterBar';
import { addColumnTo, addLaneTo, BoardDecorator } from './BoardDecorator';
import { BoardOverlays, useCardModal } from './BoardOverlays';
import { CanvasToolsContext, frameOffset, OverlayHostContext } from './boardContexts';
import { preloadSharedField } from './CardEditor';
import { CardJumpContext } from './cardJump';
import { useCloneTools } from './cloneActing';
import type { LaneLayerProps } from './LaneLayer';
import { collapsedLaneIds, useLaneFolds } from './laneFold';
import { useBoardAccess } from './roles';
import type { BoardScope, FrameActions, Point, ScopeRegistry } from './scopes';
import { boardHandlers, NEW_CARD_TITLE, useBoardHandlers, useEndDrop } from './useBoardHandlers';
import { sameActor, textUnchanged, useBoardWrites } from './useBoardWrites';
import { useCardNodes } from './useCardNodes';
import { useFeedBoard } from './useFeedBoard';
import { useLod, useViewportPresets } from './ZoomControls';

interface Props {
  feed: BoardFeed;
  /** The live side of this board; null while there is no socket (the board works without it). */
  live: LiveHandle | null;
  me: Actor;
  /** My name: the signed-in account's, for the presence a card modal shows when I am not on the roster. */
  name: string;
  /** The board-level chrome (decorator, dialogs, check-in) is this board's. */
  focused: boolean;
  registry: ScopeRegistry;
  /** The canvas's one undo stack: my changes on this board join it with this board as their target. */
  undo: UndoStack;
  /** The canvas point of this board's point (0, 0). */
  origin: Point;
  /** The Filters popover is open here (only ever on the focused board; it lives on the canvas). */
  filtersOpen: boolean;
  setFiltersOpen: (open: boolean) => void;
  /** Where the focused board's notice is shown: the canvas toolbar's notice line. */
  publishNotice: (message: string | null) => void;
}

/**
 * One board of the canvas: everything a board view did (its cards, lines, lanes, filters, check-in, celebrations,
 * modal, gestures), published as its scope for the canvas to draw. Rendered inside React Flow, so its panels and the
 * React Flow hooks work; its board-level chrome only while it is the focused board.
 */
export const BoardController = memo(function BoardController(props: Props) {
  const board = useFeedBoard(props.feed);
  if (!board) return null;
  return <Controller {...props} board={board} />;
});

function Controller({
  board,
  feed,
  live,
  me,
  name,
  focused,
  registry,
  undo,
  origin,
  filtersOpen,
  setFiltersOpen,
  publishNotice,
}: Props & { board: Board }) {
  const { canWrite, canManageBoard, canWriteOwn } = useBoardAccess(board.id, board);
  const ownerId = canWriteOwn && me.kind === 'person' ? me.personId : null;
  const changes = feed.changes();
  const syncTick = feed.syncTick();
  const onChange = useCallback((fn: Parameters<BoardFeed['onChange']>[0]) => feed.onChange(fn), [feed]);
  const target = useMemo<UndoTarget>(() => ({ kind: 'board', boardId: board.id }), [board.id]);
  const writes = useBoardWrites({ board, feed, me, undo, focused });
  const { boardRef, apply, send, run, say } = writes;
  const tools = useCloneTools();
  // What a clone's host acts through for this board's cards: the writes as of the last render, by a stable object.
  const writesRef = useRef(writes);
  writesRef.current = writes;

  const lod = useLod();
  const cardTypes = useCardTypes();
  const farColors = useFarColors(board, cardTypes);
  const prefs = useFilterPrefs(board.id);
  const checkIn = useCheckIn(board, apply);
  const rf = useReactFlow();
  const offset = frameOffset(board);
  const { x: ox, y: oy } = origin;
  // When this viewer's "+ Column" gives the board its first column, the header row appears above the top lane: once
  // it is there, move the view down by its height so it is not under the toolbar.
  const addingFirstColumn = useRef(false);
  const hasColumns = board.zones.length > 0;
  useEffect(() => {
    if (!hasColumns || !addingFirstColumn.current) return;
    addingFirstColumn.current = false;
    const vp = rf.getViewport();
    void rf.setViewport({ ...vp, y: vp.y + COLUMN_HEAD_H * vp.zoom });
  }, [hasColumns, rf]);
  const [animations] = useAnimationsSetting();
  // Lanes that closed a moment ago still show open until their celebration is over; the board itself is closed.
  // Closed lanes this viewer unfolded show open too (view state only: the lane stays closed).
  const folds = useLaneFolds(board);
  const closingRef = useRef<ReadonlySet<Id>>(new Set());
  const unfoldedRef = useRef(folds.unfolded);
  unfoldedRef.current = folds.unfolded;
  const viewClosed = useCallback(
    (b: Board): Set<Id> => collapsedLaneIds(b, closingRef.current, unfoldedRef.current),
    [],
  );
  const locate = useMemo<Locator>(() => {
    const toScreen = (x: number, y: number) => rf.flowToScreenPosition({ x: ox + x, y: oy + y });
    const laneRect = (b: Board, laneId: Id) => {
      const t = laneTops(b, viewClosed(b)).get(laneId);
      const { headerWidth, contentWidth } = boardLayout(b);
      return t ? { x: 0, y: t.top, w: headerWidth + contentWidth, h: t.height } : null;
    };
    return {
      card: (b, cardId) => {
        const card = b.cards.find((c) => c.id === cardId);
        if (!card) return null;
        const r = cardRect(card, laneTops(b, viewClosed(b)), boardLayout(b));
        return toScreen(r.x + r.w / 2, r.y + r.h / 2);
      },
      lane: (b, laneId) => {
        const r = laneRect(b, laneId);
        if (!r) return null;
        const a = toScreen(r.x, r.y);
        const z = rf.getZoom();
        return { x: a.x, y: a.y, w: r.w * z, h: r.h * z };
      },
      header: (b, laneId) => {
        const r = laneRect(b, laneId);
        return r ? toScreen(boardLayout(b).headerWidth / 2, r.y + r.h / 2) : null;
      },
    };
  }, [rf, viewClosed, ox, oy]);
  const celebrations = useCelebrations(onChange, { enabled: animations, lod, locate });
  closingRef.current = celebrations.closingLaneIds;
  const celebrating = useMemo(
    () => ({
      popIds: celebrations.popIds,
      glowIds: celebrations.glowIds,
      closingLaneIds: celebrations.closingLaneIds,
    }),
    [celebrations.popIds, celebrations.glowIds, celebrations.closingLaneIds],
  );
  const summary = checkIn.summary;
  // The card the walk stands on; like the card being titled it is never dimmed or hidden by a filter.
  const focusCardId = checkIn.pos?.cardId ?? null;
  const [settingsOpen, setSettingsOpenRaw] = useState(false);
  // The frame menu's Access… opens Board settings on its section; closing forgets it, so the next opening is the default.
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  const setSettingsOpen = useCallback((open: SetStateAction<boolean>) => {
    setSettingsOpenRaw(open);
    if (open === false) setSettingsSection(undefined);
  }, []);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<{ cardId: Id; seq: number } | null>(null);
  const closingLaneIds = celebrations.closingLaneIds;
  const popIds = celebrations.popIds;
  const closed = useMemo(
    () => collapsedLaneIds(board, closingLaneIds, folds.unfolded),
    [board, closingLaneIds, folds.unfolded],
  );
  // A value column or lane width being dragged: the cards move with it, and it is held until the board has it.
  const [layoutPreview, setLayoutPreview] = useState<BoardLayout | null>(null);
  const { headerWidth: savedHeaderWidth, contentWidth: savedContentWidth } = boardLayout(board);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new board layout replaces the preview
  useEffect(() => setLayoutPreview(null), [savedHeaderWidth, savedContentWidth]);
  const headerWidth = layoutPreview?.headerWidth ?? savedHeaderWidth;
  const cards = useCardNodes({
    board,
    focused,
    closed,
    headerWidth,
    canWrite,
    canManageBoard,
    ownerId,
    offset,
    lod,
    savedFilter: prefs.filter,
    baseline: prefs.baseline,
    changes,
    syncTick,
    walking: checkIn.active,
    focusCardId,
    editingId: editing?.cardId,
    popIds,
    farColors,
  });
  const { unselect, changed, lookups, vcFocus } = cards;

  // A shared-text save is mine to undo only when I was its one author, in a card this tab typed in: with co-editors
  // its inverse would restore the whole field and remove their text too.
  useEffect(
    () =>
      onChange((_before, after) => {
        if (after.version > boardRef.current.version) boardRef.current = after;
      }),
    [onChange, boardRef],
  );
  useEffect(
    () =>
      onChange((_before, _after, entry) => {
        const { command } = entry;
        if (entry.via !== 'shared-text' || command.type !== 'card.update' || !live) return;
        if (!sameActor(entry.actor, me) || !claimTyped(live.connection, live.boardId, command.cardId)) return;
        if (entry.coEditors?.length) return;
        undo.push(entry, target, textUnchanged(boardRef, command));
      }),
    [onChange, me, undo, live, target, boardRef],
  );

  const viewport = useViewportPresets(board, closed, origin);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  // The camera follows the walk when the stop changes, never when a live change merely reorders the lane.
  const stop = checkIn.pos;
  // A new stop also drops any selection a click left on the previous one.
  // The room watches a celebration before the walk moves on: the camera waits for a done card's pop to end, and
  // for a lane that is closing to collapse. An explicit → or ← moves at once.
  const lastStop = useRef<typeof stop>(null);
  const waiting = useRef<typeof stop>(null);
  const celebrationRef = useRef({ popIds, closingLaneIds });
  celebrationRef.current = { popIds, closingLaneIds };
  const unselectRef = useRef(unselect);
  unselectRef.current = unselect;
  const moveCamera = useCallback((to: NonNullable<typeof stop>) => {
    if (to.cardId) viewportRef.current.centreCard(to.cardId, CHECKIN_INSETS);
    else viewportRef.current.fitLane(to.laneId, CHECKIN_INSETS);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stop's identity, not the object, moves the camera
  useEffect(() => {
    const left = lastStop.current;
    lastStop.current = stop;
    waiting.current = null;
    if (!stop) return;
    unselectRef.current();
    const { popIds: popping, closingLaneIds: closing } = celebrationRef.current;
    if (left && closing.has(left.laneId)) {
      waiting.current = stop; // moved on when the closing lane has collapsed (the effect below)
      return;
    }
    if (left?.cardId && popping.has(left.cardId)) {
      const timer = setTimeout(() => moveCamera(stop), DONE_POP_MS);
      return () => clearTimeout(timer);
    }
    moveCamera(stop);
  }, [stop?.laneId, stop?.cardId]);
  useEffect(() => {
    if (closingLaneIds.size > 0 || !waiting.current) return;
    moveCamera(waiting.current);
    waiting.current = null;
  }, [closingLaneIds, moveCamera]);

  const [flipped, setFlipped] = useState<ReadonlySet<Id>>(new Set());
  const toggleFlip = useCallback(
    (cardId: Id) =>
      setFlipped((prev) => {
        const next = new Set(prev);
        if (!next.delete(cardId)) next.add(cardId);
        return next;
      }),
    [],
  );
  const myName = me.kind === 'person' ? (board.people.find((p) => p.id === me.personId)?.name ?? name) : me.agentId;
  const { modalId, setModalId, modalCard, modalClone, deletedNotice } = useCardModal(board, live, myName);
  // The right-click menu's History opens the card's modal on that tab; closing the modal forgets it.
  const [historyFor, setHistoryFor] = useState<Id | null>(null);
  useEffect(() => {
    if (!modalId) setHistoryFor(null);
  }, [modalId]);
  const showHistory = useCallback(
    (cardId: Id) => {
      setHistoryFor(cardId);
      setModalId(cardId);
    },
    [setModalId],
  );
  const menu = useContext(ContextMenuContext);
  const jump = useContext(CardJumpContext);
  const { placedBoards } = useContext(CanvasToolsContext);
  const [popup, setPopup] = useState<{ cardId: Id; at: { x: number; y: number } } | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;

  // Esc on an empty title discards the new card (and its undo entry); Enter or blur on an empty one keeps the placeholder.
  const finishEdit = useCallback(
    (cardId: Id, value: string, escaped: boolean) => {
      const current = editingRef.current;
      if (current?.cardId !== cardId) return;
      setEditing(null);
      const title = value.trim();
      if (title === '' && escaped) {
        undo.drop(target, current.seq);
        send({ type: 'card.delete', cardId }).catch((e: Error) => say(errorText(e)));
      } else if (title !== '' && title !== NEW_CARD_TITLE) {
        run({ type: 'card.update', cardId, patch: { title } });
      }
    },
    [send, run, undo, target, say],
  );
  const cardUi = useMemo(
    () => ({
      flipped,
      editingId: editing?.cardId ?? null,
      finishEdit,
      run,
      changedIds: changed,
      newIds: checkIn.newIds,
    }),
    [flipped, editing, finishEdit, run, changed, checkIn.newIds],
  );

  const [picker, setPicker] = useState<{ from: Id; to: Id; at: { x: number; y: number } } | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);

  // Either end of a relation can be dragged to another card of this board; at other zooms the lines are only for reading.
  const endDrop = useEndDrop(board, run, canWrite && lod === 'close');

  // The pop-up belongs to a card: close it when the card is gone (undo, or someone else deleted it).
  const popupCardId = popup?.cardId;
  useEffect(() => {
    if (
      popupCardId &&
      !board.cards.some((c) => c.id === popupCardId) &&
      !clonesOf(board).some((k) => k.id === popupCardId)
    )
      setPopup(null);
  }, [board, popupCardId]);

  useEffect(preloadSharedField, []);

  // While a pop-up, picker, the card modal, the settings dialog or the summary is open the keyboard belongs to it.
  const busy = !!(popup || picker || modalId || settingsOpen || summary);

  const latest = boardHandlers({
    board,
    offset,
    origin,
    closed,
    canWrite,
    canWriteOwn,
    ownerId,
    canManageBoard,
    lod,
    cardTypes,
    tools,
    rf,
    writes,
    cards,
    focusCardId,
    editingRef,
    setEditing,
    toggleFlip,
    setFlipped,
    modalId,
    setModalId,
    popup,
    setPopup,
    picker,
    setPicker,
    pointer,
    settingsOpen,
    setSettingsOpen,
    busy,
    checkIn,
    menu,
    jump,
    showHistory,
    placedBoards,
  });

  const lane = useMemo<LaneLayerProps>(
    () => ({
      board,
      collapsed: closed,
      unfolded: folds.unfolded,
      onToggleFold: folds.toggle,
      me,
      send: run,
      preview: layoutPreview,
      onPreview: setLayoutPreview,
      focusLaneId: checkIn.pos?.laneId ?? null,
    }),
    [board, closed, folds.unfolded, folds.toggle, me, run, layoutPreview, checkIn.pos?.laneId],
  );
  // Published on every render that changes it. The published handlers stay one object; they call the ones of the last committed render.
  const stableHandlers = useBoardHandlers(latest);
  // The frame menu's actions: one object for good, calling the ones of the last committed render.
  const frameLatest = useRef({ board, writes, checkIn, setSettingsOpen, addingFirstColumn });
  frameLatest.current = { board, writes, checkIn, setSettingsOpen, addingFirstColumn };
  const frameActions = useMemo<FrameActions>(
    () => ({
      addLane: () => addLaneTo(frameLatest.current.board, frameLatest.current.writes.run),
      addColumn: () => {
        const l = frameLatest.current;
        addColumnTo(l.board, l.writes.run, l.addingFirstColumn);
      },
      openSettings: (section?: SectionId) => {
        setSettingsSection(section);
        frameLatest.current.setSettingsOpen(true);
      },
      checkIn: () => {
        const { checkIn: c, board: b } = frameLatest.current;
        return { idle: c.idle, joinable: c.joinable, hasLast: !!b.lastCheckIn };
      },
      startCheckIn: (baseline: Baseline) => {
        const { checkIn: c, writes: w } = frameLatest.current;
        w.setNotice(null);
        c.start(baseline).catch((e: Error) => w.setNotice(errorText(e)));
      },
      joinCheckIn: () => frameLatest.current.checkIn.join(),
      deleteBoard: () => frameLatest.current.writes.run({ type: 'board.delete' }),
    }),
    [],
  );
  const { nodes: derived, edges, decor, far, focusRoot, hiddenTypeIds } = cards;
  const scope: BoardScope = useMemo(
    () => ({
      board,
      boardRef,
      lookups,
      ui: cardUi,
      celebrating,
      vcFocus,
      presence: live?.presence ?? null,
      lane,
      collapsed: closed,
      nodes: derived,
      edges,
      decor,
      far,
      endDrop,
      handlers: stableHandlers,
      frame: frameActions,
      writes: writesRef,
      busy,
      zoomLocked: !!modalId || settingsOpen,
      walking: checkIn.active,
      openCardId: modalCard?.id ?? modalClone?.of.cardId ?? null,
      openCardBoardId: modalClone?.of.boardId ?? null,
      filter: prefs.filter,
      hiddenTypeIds,
      focusRoot,
      setFilter: prefs.setFilter,
    }),
    [
      board,
      boardRef,
      lookups,
      cardUi,
      celebrating,
      vcFocus,
      live,
      lane,
      stableHandlers,
      frameActions,
      closed,
      derived,
      edges,
      decor,
      far,
      endDrop,
      busy,
      modalId,
      settingsOpen,
      checkIn.active,
      modalCard?.id,
      modalClone?.of.cardId,
      modalClone?.of.boardId,
      prefs.filter,
      hiddenTypeIds,
      focusRoot,
      prefs.setFilter,
    ],
  );
  useLayoutEffect(() => registry.set(board.id, scope), [registry, board.id, scope]);
  useLayoutEffect(() => () => registry.delete(board.id), [registry, board.id]);

  // The focused board's notice is the canvas toolbar's: told on every change, and as the focus comes here.
  const { notice } = writes;
  useLayoutEffect(() => {
    if (focused) publishNotice(notice);
  }, [focused, notice, publishNotice]);

  const host = useContext(OverlayHostContext);
  const size = frameSizeOf(board, closed);
  const frame: Rect = { x: ox - offset.x, y: oy - offset.y, w: size.width, h: size.height };
  const overlays = (
    <>
      <PointerLayer live={live} board={board} closed={closed} modalOpen={!!modalCard} origin={origin} frame={frame} />
      {focused && (
        <BoardOverlays
          board={board}
          live={live}
          me={me}
          myName={myName}
          writes={writes}
          checkIn={checkIn}
          banner={celebrations.banner}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
          settingsButton={settingsButton}
          settingsSection={settingsSection}
          picker={picker}
          setPicker={setPicker}
          modalCard={modalCard}
          modalClone={modalClone}
          modalTab={modalId && modalId === historyFor ? 'history' : undefined}
          setModalId={setModalId}
          deletedNotice={deletedNotice}
          popup={popup}
          setPopup={setPopup}
        />
      )}
    </>
  );

  return (
    <>
      {focused && (
        <BoardDecorator
          board={board}
          frame={frame}
          writes={writes}
          checkIn={checkIn}
          prefs={prefs}
          filtersOpen={filtersOpen}
          setFiltersOpen={setFiltersOpen}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
          settingsButton={settingsButton}
          addingFirstColumn={addingFirstColumn}
          onImported={(boardId, change) => {
            if (change) undo.push(change, { kind: 'board', boardId });
          }}
        />
      )}
      {host && createPortal(overlays, host)}
    </>
  );
}
