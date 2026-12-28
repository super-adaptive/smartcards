import type { ReactFlowInstance } from '@xyflow/react';
import { type Dispatch, type SetStateAction, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isTheme, madeBy, themeLocked } from '../../shared/brainstorm';
import { clonesOf } from '../../shared/clones';
import { boardLayout, CARD_H, CARD_W, FRAME_MARGIN, laneAt, laneTops, zoneAt } from '../../shared/layout';
import { type CloneDrop, planClones, planDrops } from '../../shared/placement';
import type { Board, Command, Id } from '../../shared/types';
import { errorText } from '../api';
import type { CardTypes } from '../cardTypes/useCardTypes';
import type { useCheckIn } from '../checkin/useCheckIn';
import type { MenuItem } from '../interaction/ContextMenu';
import { cardPointerAction } from '../interaction/gestures';
import { gestureCommand } from '../interaction/typeGestures';
import { planStoryDrop, storyCreate } from '../storyMap/storyMap';
import { boardAllows } from './boardAllows';
import type { CardFlowNode } from './CardNode';
import type { CardTarget } from './cardJump';
import {
  type Acting,
  actingOn,
  type CloneTools,
  cardTargets,
  menuCloneCommand,
  menuMovePlace,
  placeRefusedText,
  readOnlyText,
} from './cloneActing';
import { cardMenu, cloneMenu } from './menus';
import { parseNodeId } from './nodeIds';
import type { RelationEndDrop } from './RelationEdge';
import { reattachCommand } from './relationMove';
import type { BoardHandlers, Point } from './scopes';
import type { BoardWrites } from './useBoardWrites';
import type { useCardNodes } from './useCardNodes';
import type { Lod } from './zoom';

export const NEW_CARD_TITLE = 'New card';

/**
 * What `newCardAt` did: `created` (a write was sent; its failure is still said on the notice line), `not-allowed` (no
 * write right, or the Far level) or `no-lane` (outside the lanes, over the header column, or no free story slot).
 */
export type NewCardOutcome = 'created' | 'no-lane' | 'not-allowed';

type Setter<T> = Dispatch<SetStateAction<T>>;

/** What a board's handlers read and set: the controller's state, as of the render that built them. */
export interface HandlerDeps {
  board: Board;
  /** Board point (0, 0) in the frame: `frameOffset(board)`. */
  offset: Point;
  /** The canvas point of the board's point (0, 0). */
  origin: Point;
  closed: ReadonlySet<Id>;
  canWrite: boolean;
  /**
   * A board viewer on a brainstorm board (`BoardAccess.canWriteOwn`): N makes a sticky and a drag moves their own,
   * `ownerId` being who they are; nothing else.
   */
  canWriteOwn?: boolean;
  ownerId?: Id | null;
  /** Settings (and its key) are the board ADMIN's. */
  canManageBoard: boolean;
  lod: Lod;
  cardTypes: CardTypes;
  /** What acting for the owner of a clone needs (F14). */
  tools: CloneTools;
  rf: Pick<ReactFlowInstance, 'screenToFlowPosition'>;
  writes: Pick<BoardWrites, 'exec' | 'run' | 'send' | 'say' | 'setNotice'>;
  cards: Pick<
    ReturnType<typeof useCardNodes>,
    'setMyNodes' | 'derivedRef' | 'selected' | 'unselect' | 'selectedEdgeId' | 'setSelectedEdgeId'
  >;
  focusCardId: Id | null;
  editingRef: { current: { cardId: Id; seq: number } | null };
  setEditing: Setter<{ cardId: Id; seq: number } | null>;
  toggleFlip: (cardId: Id) => void;
  setFlipped: Setter<ReadonlySet<Id>>;
  modalId: Id | null;
  setModalId: Setter<Id | null>;
  popup: { cardId: Id; at: Point } | null;
  setPopup: Setter<{ cardId: Id; at: Point } | null>;
  picker: { from: Id; to: Id; at: Point } | null;
  setPicker: Setter<{ from: Id; to: Id; at: Point } | null>;
  /** The last client point a relation or N was given at. */
  pointer: { current: Point | null };
  settingsOpen: boolean;
  setSettingsOpen: Setter<boolean>;
  busy: boolean;
  checkIn: Pick<ReturnType<typeof useCheckIn>, 'active' | 'next' | 'prev'>;
  /** The right-click menu (null outside a canvas that has one). */
  menu: { open: (at: Point, label: string, items: MenuItem[]) => void } | null;
  /** Jumps the view to a card of any board (Go to source). */
  jump: (target: CardTarget) => void;
  /** Opens the card's modal on its History tab. */
  showHistory: (cardId: Id) => void;
  /** The placed boards of the canvas, for the card menu's Move to board and Clone to board. */
  placedBoards?: () => Board[];
}

/** The gestures and keys of one board, as of one render. */
export function boardHandlers(d: HandlerDeps): BoardHandlers {
  const { board, offset, closed, canWrite, writes } = d;
  const { setMyNodes, derivedRef, setSelectedEdgeId } = d.cards;
  const { run } = writes;
  const openPicker = (from: Id, to: Id, fallback?: { x: number; y: number }) => {
    if (!canWrite || from === to) return;
    const at = d.pointer.current ?? fallback ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    d.setPicker({ from, to, at });
  };
  const newCardAt = (client: Point): NewCardOutcome => {
    d.pointer.current = client;
    if ((!canWrite && !d.canWriteOwn) || d.lod === 'far') return 'not-allowed';
    const flow = d.rf.screenToFlowPosition(client);
    const p = { x: flow.x - d.origin.x, y: flow.y - d.origin.y };
    // A story map's card goes in the slot under the pointer, inserting there when it is taken.
    if (board.storyMap) return newStoryCardAt(p);
    const contentX = p.x - boardLayout(board).headerWidth;
    const laneId = contentX >= 0 ? laneAt(board, closed, p.y) : null;
    const top = laneId ? laneTops(board, closed).get(laneId)?.top : undefined;
    if (!laneId || top === undefined) return 'no-lane';
    const id = crypto.randomUUID();
    writes.setNotice(null);
    writes
      .exec({
        type: 'card.create',
        card: {
          id,
          laneId,
          // A board viewer's sticky sits in no column, whatever is under the pointer (the server refuses otherwise).
          zoneId: canWrite ? zoneAt(board, contentX) : null,
          title: NEW_CARD_TITLE,
          x: Math.max(0, Math.round(contentX - CARD_W / 2)),
          y: Math.max(0, Math.round(p.y - top - CARD_H / 2)),
        },
      })
      .then((entry) => d.setEditing({ cardId: id, seq: entry.seq }))
      .catch((e: Error) => writes.say(errorText(e)));
    return 'created';
  };
  /** N on a story map: `storyMap.add` into the slot at `p` (board coordinates), then the title starts editing. */
  const newStoryCardAt = (p: Point): NewCardOutcome => {
    const add = storyCreate(board, p, NEW_CARD_TITLE);
    if (add?.type !== 'storyMap.add') return 'no-lane';
    const id = crypto.randomUUID();
    writes.setNotice(null);
    writes
      .exec({ ...add, card: { ...add.card, id } })
      .then((entry) => d.setEditing({ cardId: id, seq: entry.seq }))
      .catch((e: Error) => writes.say(errorText(e)));
    return 'created';
  };
  /** Puts the nodes of these cards back where the board has them. */
  const snapBackNodes = (nodes: readonly CardFlowNode[]) => {
    const set = new Set(nodes.map((n) => n.data.card.id));
    setMyNodes((n) => (set.has(n.data.card.id) ? (derivedRef.current.find((m) => m.id === n.id) ?? n) : n));
  };
  /** A refusal of a gesture that acts through the owner of a clone is said on this board's notice line (F14). */
  const sayRefusal = (e: Error) => writes.say(errorText(e));
  /** Sends through the card's board; a clone's refusal is also said here, on the board the viewer is looking at. */
  const sendFor = (a: Acting, command: Command) => (a.clone ? a.run(command, sayRefusal) : a.run(command));
  const acting = (cardId: Id): Acting => actingOn({ board, canWrite, run }, cardId, d.tools);
  /**
   * The card a gesture that changes it acts on, if it may: a clone's gestures are the owner's to allow, and a read-only
   * one says so (the design's line). A card that is gone (a placeholder) takes none.
   */
  const changeable = (cardId: Id, commandType?: string): Acting | null => {
    const a = acting(cardId);
    // The board's type decides first: a brainstorm board's stickies carry no status, so those gestures do nothing.
    if (commandType && !boardAllows(a.board, commandType)) return null;
    if (!a.clone) return a.canWrite ? a : null;
    if (!a.card) return null;
    if (!a.canWrite) {
      writes.say(readOnlyText(d.tools.titleOf(a.clone.of.boardId)));
      return null;
    }
    return a;
  };
  const moveCards: BoardHandlers['moveCards'] = (to, places) => {
    if (places.length === 0) return;
    if (!canWrite) return writes.say(readOnlyText(board.title));
    run({ type: 'card.moveToBoard', to, places });
  };
  /** The right-click menu of a card, or of a clone (Go to source, Move clone, Remove clone). */
  const openCardMenu = (at: Point, cardId: Id) => {
    if (!d.menu) return;
    const a = acting(cardId);
    const open = () => d.setModalId(cardId);
    const history = () => d.showHistory(cardId);
    if (a.clone) {
      const clone = a.clone;
      const hostClone = clonesOf(board).find((k) => k.id === cardId);
      // The owner's card reads here too (Open, History) when it is there; a placeholder has only the clone's entries.
      const reading = a.card
        ? cardMenu(
            { canWrite: false, statuses: [] },
            { open, history, setStatus: () => {}, toggleDone: () => {}, highlight: () => {}, remove: () => {} },
          ).filter((i) => i.id === 'open-card' || i.id === 'card-history')
        : [];
      const items = cloneMenu(
        {
          canWriteHost: canWrite,
          walking: d.checkIn.active,
          lanes: board.lanes.filter((l) => l.id !== hostClone?.laneId).map((l) => ({ id: l.id, title: l.title })),
        },
        {
          goToSource: () => d.jump({ boardId: clone.of.boardId, cardId: clone.of.cardId }),
          moveTo: (laneId) => {
            const lane = board.lanes.find((l) => l.id === laneId);
            if (!lane || !hostClone) return;
            // Just inside the lane's top, the zone and x kept (kept inside a short lane).
            const y = Math.min(FRAME_MARGIN, Math.max(0, lane.height - CARD_H));
            run({ type: 'clone.move', cloneId: cardId, laneId, zoneId: hostClone.zoneId, x: hostClone.x, y });
          },
          remove: () => run({ type: 'clone.remove', cloneId: cardId }),
        },
      );
      d.menu.open(at, `Clone ${a.card?.title ?? ''}`.trim(), [...reading, ...items]);
      return;
    }
    const card = a.card;
    if (!card) return;
    const others = d.placedBoards?.() ?? [];
    const targets = cardTargets(board, others, card, canWrite, d.tools.canWriteOf, undefined, d.canManageBoard);
    const hostOf = (boardId: Id) => others.find((b) => b.id === boardId);
    d.menu.open(
      at,
      `Card ${card.title}`,
      cardMenu(
        {
          // A brainstorm theme is its board admin's to change or delete (R14).
          canWrite: canWrite && (d.canManageBoard || !themeLocked(board, card)),
          statuses: board.statuses.map((s) => ({ id: s.id, name: s.name })),
          canSetStatus: boardAllows(board, 'card.setStatus'),
          canToggleDone: boardAllows(board, 'card.toggleDone'),
          targets,
          walking: d.checkIn.active,
          canBreakOpen: d.canManageBoard && isTheme(card) && boardAllows(board, 'brainstorm.breakOpen'),
        },
        {
          breakOpen: () => run({ type: 'brainstorm.breakOpen', themeId: cardId }),
          moveTo: (boardId, laneId) => {
            const host = hostOf(boardId);
            if (!host) return;
            moveCards(boardId, [menuMovePlace(host, cardId, laneId)]);
          },
          cloneTo: (boardId, laneId) => {
            const host = hostOf(boardId);
            const hostRun = d.tools.writesOf(boardId)?.run;
            if (!host || !hostRun) return;
            hostRun(menuCloneCommand(host, { boardId: board.id, cardId }, laneId), sayRefusal);
          },
          open,
          history,
          setStatus: (statusId) => {
            const c = changeable(cardId, 'card.setStatus');
            if (c && c.card?.statusId !== statusId) sendFor(c, { type: 'card.setStatus', cardId: c.cardId, statusId });
          },
          toggleDone: () => {
            const c = changeable(cardId, 'card.toggleDone');
            if (c) sendFor(c, { type: 'card.toggleDone', cardId: c.cardId });
          },
          // Selecting the one card is what drives the chain highlight.
          highlight: () =>
            setMyNodes((n) =>
              n.data.card.id === cardId ? { ...n, selected: true } : n.selected ? { ...n, selected: false } : n,
            ),
          remove: () => {
            const c = changeable(cardId);
            if (c) sendFor(c, { type: 'card.delete', cardId: c.cardId });
          },
        },
      ),
    );
  };
  /** Cards and released items let go on a story map: the slot under each, one batch, one undo step. */
  const dropOnStoryMap = (nodes: CardFlowNode[]) => {
    const plan = planStoryDrop(
      board,
      nodes.map((n) => ({
        cardId: n.data.card.id,
        rect: { x: n.position.x - offset.x, y: n.position.y - offset.y, w: CARD_W, h: CARD_H },
      })),
    );
    if (plan.snapBack.length > 0) snapBackNodes(nodes.filter((n) => plan.snapBack.includes(n.data.card.id)));
    // Rejected (a full column, a lost right): put the cards back where the board says they are.
    if (plan.command) run(plan.command, () => snapBackNodes(nodes));
  };
  return {
    snapBack: snapBackNodes,
    placeClones: (drops: CloneDrop[]) => {
      if (drops.length === 0) return;
      if (!canWrite) return writes.say(placeRefusedText(board.title));
      const plan = planClones(board, drops, closed);
      if (plan.commands.length > 0) run({ type: 'batch', commands: plan.commands });
    },
    moveCards,
    onDrop: (dropped) => {
      // A viewer's cards aren't draggable, except their own stickies on a brainstorm board; a drop that still arrives
      // changes nothing for the rest.
      const ownerId = d.ownerId ?? null;
      const nodes = canWrite || ownerId === null ? dropped : dropped.filter((n) => madeBy(n.data.card, ownerId as Id));
      if (nodes.length < dropped.length) snapBackNodes(dropped.filter((n) => !nodes.includes(n)));
      if (nodes.length === 0) return;
      if (!canWrite && ownerId === null) return snapBackNodes(nodes);
      if (board.storyMap) return dropOnStoryMap(nodes);
      // One drop (one card or a whole selection) is one batch, so one undo step; the 50% rule may grow lanes or width.
      const plan = planDrops(
        board,
        nodes.map((n) => ({
          cardId: n.data.card.id,
          rect: { x: n.position.x - offset.x, y: n.position.y - offset.y, w: CARD_W, h: CARD_H },
        })),
        closed,
      );
      const snapBack = (ids: Id[]) => snapBackNodes(nodes.filter((n) => ids.includes(n.data.card.id)));
      if (plan.snapBack.length > 0) snapBack(plan.snapBack); // dropped outside any lane of this board
      if (plan.commands.length === 0) return;
      // Rejected: put the cards back where the board says they are.
      run({ type: 'batch', commands: plan.commands }, () => snapBackNodes(nodes));
    },
    onNodeClick: (e, cardId, canOpen) => {
      if (
        d.editingRef.current?.cardId === cardId ||
        // A chip's location button lets a modified click through (the meeting gestures); a plain one never gets here.
        (e.target as HTMLElement).closest(
          'a, input, select, textarea, button:not(.clone-chip-text), label, .react-flow__handle',
        )
      )
        return;
      setSelectedEdgeId(null);
      const isClone = acting(cardId).clone !== null;
      // On a clone the gestures are on for anyone: whether this viewer may change the owner's card is decided below.
      const action = cardPointerAction({ ...e, type: 'click' }, canWrite || isClone);
      if (action === 'flip') d.toggleFlip(cardId);
      else if (action === 'openModal') {
        if (canOpen && (!isClone || acting(cardId).card)) d.setModalId(cardId);
      } else if (action === 'toggleDone') {
        const a = changeable(cardId, 'card.toggleDone');
        if (a) sendFor(a, { type: 'card.toggleDone', cardId: a.cardId });
      } else if (action === 'statusPopup' && canOpen) {
        if (changeable(cardId, 'card.setStatus')) d.setPopup({ cardId, at: { x: e.clientX, y: e.clientY } });
      }
    },
    // A secondary-button click opens the card's menu; ⌃-click is a contextmenu event on macOS too and keeps the
    // status pop-up. Either way the browser menu is suppressed.
    onNodeContextMenu: (e, cardId, canOpen) => {
      const action = cardPointerAction({ ...e, type: 'contextmenu' }, canWrite || acting(cardId).clone !== null);
      if (action === 'contextMenu') {
        e.preventDefault();
        if (canOpen) openCardMenu({ x: e.clientX, y: e.clientY }, cardId);
        return;
      }
      if (action !== 'statusPopup') return;
      e.preventDefault();
      if (canOpen && changeable(cardId, 'card.setStatus')) d.setPopup({ cardId, at: { x: e.clientX, y: e.clientY } });
    },
    relate: (from, to, at) => {
      if (at) d.pointer.current = at;
      openPicker(from, to, at);
    },
    selectEdge: setSelectedEdgeId,
    newCardAt,
    gesture: (cardId, key) => {
      if (d.busy) return false;
      const a = acting(cardId);
      // A clone's card-type keys act on the owner's card, under the owner's role and the owner's types (F14).
      if (a.clone && !a.card) return false;
      const command = gestureCommand(d.cardTypes, a.board, a.cardId, key);
      if (!command) return false;
      if (!a.canWrite) {
        // The key means something on this card, but the viewer may not change it: say so, as ⌥-click does.
        if (a.clone) writes.say(readOnlyText(d.tools.titleOf(a.clone.of.boardId)));
        return false;
      }
      sendFor(a, command);
      return true;
    },
    send: writes.send,
    notice: writes.say,
    brainstorm: {
      accept: (proposalId) => d.canManageBoard && run({ type: 'brainstorm.accept', proposalId }),
      reject: (proposalId) => d.canManageBoard && run({ type: 'brainstorm.reject', proposalId }),
      breakOpen: (themeId) => d.canManageBoard && run({ type: 'brainstorm.breakOpen', themeId }),
    },
    keys: {
      // During a walk F flips the card under discussion, whatever a click left selected.
      flip: () => {
        const flipTarget = d.focusCardId ?? d.cards.selected[0];
        if (flipTarget) d.toggleFlip(flipTarget);
      },
      escape: () => {
        if (d.modalId || d.settingsOpen) return;
        d.setFlipped(new Set());
        setSelectedEdgeId(null);
        d.cards.unselect();
      },
      delete: () => {
        if (canWrite && d.cards.selectedEdgeId && !d.busy) {
          run({ type: 'relation.remove', relationId: d.cards.selectedEdgeId });
          setSelectedEdgeId(null);
        }
      },
      // Only while walking, and never while something else owns the keyboard: then the keys keep their defaults.
      ...(d.checkIn.active && !d.popup && !d.picker && !d.modalId && !d.settingsOpen
        ? { next: d.checkIn.next, prev: d.checkIn.prev }
        : {}),
      settings: d.canManageBoard ? () => d.setSettingsOpen(true) : undefined,
    },
  };
}

/**
 * The handlers a board publishes: one object for the board's lifetime, whose functions call the ones of the last
 * committed render (`latest` is taken over in a layout effect, never during render).
 */
export function useBoardHandlers(latest: BoardHandlers): BoardHandlers {
  const handlersRef = useRef(latest);
  const [stableHandlers] = useState<BoardHandlers>(() => ({
    snapBack: (...a) => handlersRef.current.snapBack(...a),
    placeClones: (...a) => handlersRef.current.placeClones(...a),
    moveCards: (...a) => handlersRef.current.moveCards(...a),
    onDrop: (...a) => handlersRef.current.onDrop(...a),
    onNodeClick: (...a) => handlersRef.current.onNodeClick(...a),
    onNodeContextMenu: (...a) => handlersRef.current.onNodeContextMenu(...a),
    relate: (...a) => handlersRef.current.relate(...a),
    selectEdge: (...a) => handlersRef.current.selectEdge(...a),
    newCardAt: (...a) => handlersRef.current.newCardAt(...a),
    gesture: (...a) => handlersRef.current.gesture(...a),
    send: (...a) => handlersRef.current.send(...a),
    notice: (...a) => handlersRef.current.notice(...a),
    get brainstorm() {
      return handlersRef.current.brainstorm;
    },
    get keys() {
      return handlersRef.current.keys;
    },
  }));
  // The scope's handlers object stays the one it was published with; its functions call the latest ones.
  useLayoutEffect(() => {
    handlersRef.current = latest;
  });
  return stableHandlers;
}

/** The topmost card under a screen point, handle included, of any board. */
function cardAt(x: number, y: number): { boardId: Id; id: Id } | null {
  const el = document.elementsFromPoint(x, y).find((e) => e.closest('.react-flow__node-card'));
  return parseNodeId(el?.closest('.react-flow__node-card')?.getAttribute('data-id') ?? '');
}

/**
 * What letting go of a relation's end does: on another card of this board it moves there, on the empty board the
 * relation goes. Null while the ends can't be moved; one identity for the board's lifetime while they can, so a board
 * change doesn't re-render every line.
 */
export function useEndDrop(
  board: Board,
  run: (command: Command) => void,
  canReattach: boolean,
): RelationEndDrop | null {
  const endDrop = useRef<RelationEndDrop>(() => {});
  endDrop.current = (relationId, end, e, state) => {
    if (!('clientX' in e)) return;
    // The card under the pointer is the target; off every card, near a card's dot counts as on that card, whichever
    // dot it is. React Flow snaps to the nearest dot even through the card on top, so the card under the pointer comes
    // first (#38). A card of another board is no target.
    const target = cardAt(e.clientX, e.clientY) ?? (state.toNode ? parseNodeId(state.toNode.id) : null);
    if (target) {
      const relation = target.boardId === board.id && board.relations.find((r) => r.id === relationId);
      const command = relation && reattachCommand(relation, end, target.id);
      if (command) run(command);
      return;
    }
    // Empty board detaches. A drop on a panel or outside the board was not meant for it: the relation stays.
    const under = document.elementFromPoint(e.clientX, e.clientY);
    if (under?.closest('.react-flow') && !under.closest('.react-flow__panel')) {
      run({ type: 'relation.remove', relationId });
    }
  };
  const onEndDrop = useCallback<RelationEndDrop>((...args) => endDrop.current(...args), []);
  return canReattach ? onEndDrop : null;
}
