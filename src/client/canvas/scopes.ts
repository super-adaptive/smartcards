import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { CloneDrop } from '../../shared/placement';
import type { Baseline, Board, ChangeEntry, Command, FilterState, Id, MovePlace } from '../../shared/types';
import type { SendOptions } from '../api';
import type { CelebrationState } from '../effects/useCelebrations';
import type { PresenceStore } from '../live/PresenceStore';
import type { SectionId } from '../settings/BoardSettings';
import type { CardFlowNode, CardLookups, CardUi } from './CardNode';
import type { FarBoard } from './FarLayer';
import type { ValueCardFocus } from './LaneHeader';
import type { LaneLayerProps } from './LaneLayer';
import type { DanglingReason } from './links';
import type { RelationEndDrop, RelationFlowEdge } from './RelationEdge';
import type { NewCardOutcome } from './useBoardHandlers';
import type { BoardWrites } from './useBoardWrites';

export interface Point {
  x: number;
  y: number;
}

/** What the canvas hands a board: the gestures and keys that landed on it. Card ids are the board's own. */
export interface BoardHandlers {
  /** Card nodes of this board dragged and let go, at their frame-relative positions. */
  onDrop(nodes: CardFlowNode[]): void;
  /**
   * `focused` is false when this board could not take the focus (another board walks a check-in): then nothing that
   * opens on the focused board (modal, status pop-up) opens.
   */
  onNodeClick(e: React.MouseEvent, cardId: Id, focused: boolean): void;
  onNodeContextMenu(e: React.MouseEvent, cardId: Id, focused: boolean): void;
  /**
   * Cards of this board's nodes that were dragged to another board go back where this board has them (the cards stay at
   * home; a linked clone of them is placed on the other board).
   */
  snapBack(nodes: CardFlowNode[]): void;
  /** Cards of other boards dropped on a lane of this one: a linked clone of each, as one batch. */
  placeClones(drops: CloneDrop[]): void;
  /**
   * This board's cards moved to board `to` (M10): one `card.moveToBoard` sent here, the source, so the undo step is this
   * board's; a refusal shows on the notice line.
   */
  moveCards(to: Id, places: MovePlace[]): void;
  /** A relation drawn from one card to another (the picker opens at `at`, else at the pointer). */
  relate(from: Id, to: Id, at?: Point): void;
  selectEdge(relationId: Id | null): void;
  /** N at a client point over this board; says whether a card was placed (see `NewCardOutcome`). */
  newCardAt(client: Point): NewCardOutcome;
  /** A card type's key on one of this board's cards; true when a type took it. */
  gesture(cardId: Id, key: string): boolean;
  /** Writes as me, through the board's checks (read-only, roster); undo and redo send through it. */
  send(command: Command, opts?: SendOptions): Promise<ChangeEntry>;
  /** Shows a message in the board's toolbar. */
  notice(message: string | null): void;
  /** A brainstorm board's proposals and themes (board admin; the server decides). One undo step each. */
  brainstorm: {
    accept(proposalId: Id): void;
    reject(proposalId: Id): void;
    breakOpen(themeId: Id): void;
  };
  /** The keys of the focused board. */
  keys: {
    flip(): void;
    escape(): void;
    delete(): void;
    /** Present only while a check-in walk is running and nothing else owns the keyboard. */
    next?: () => void;
    prev?: () => void;
    settings?: () => void;
  };
}

/** What the frame's context menu does on a board: the decorator's actions, which live in the board's controller. */
export interface FrameActions {
  addLane(): void;
  addColumn(): void;
  /** Opens Board settings, on a section when one is given. */
  openSettings(section?: SectionId): void;
  /** The check-in as of now: idle (none runs), joinable (one runs and I have not joined), and whether a last one ended. */
  checkIn(): { idle: boolean; joinable: boolean; hasLast: boolean };
  startCheckIn(baseline: Baseline): void;
  joinCheckIn(): void;
  /** Deletes the board (one undo step: ⌘Z brings it back). */
  deleteBoard(): void;
}

/** How the canvas draws a board's card nodes on top of their React Flow state. */
export interface NodeDecor {
  dimmed?: ReadonlySet<Id>;
  hidden?: ReadonlySet<Id>;
  /** The card a check-in walk stands on. */
  focusCardId: Id | null;
  /** Cards with a link whose other end is gone, and why; their front shows a mark. */
  dangling?: ReadonlyMap<Id, DanglingReason>;
  /** The selected chain's root blocks on this board (card and clone ids). */
  roots?: ReadonlySet<Id>;
  /** The selected chain's impacted cards on this board (card and clone ids); a root wins on screen. */
  impacted?: ReadonlySet<Id>;
}

/** One board's part of the canvas, published by its controller for the canvas, its frame, cards and lines. */
export interface BoardScope {
  board: Board;
  boardRef: { current: Board | null };
  lookups: CardLookups;
  ui: CardUi;
  celebrating: Pick<CelebrationState, 'popIds' | 'glowIds' | 'closingLaneIds'>;
  vcFocus: ValueCardFocus;
  presence: PresenceStore | null;
  /** What LaneLayer takes as props. */
  lane: LaneLayerProps;
  /** The lanes this viewer sees collapsed: the frame's size follows them. */
  collapsed: ReadonlySet<Id>;
  /** Card nodes, frame-relative, before selection and decoration. */
  nodes: CardFlowNode[];
  edges: RelationFlowEdge[];
  decor: NodeDecor;
  far: Omit<FarBoard, 'origin' | 'frame'>;
  /** Null while a relation's ends can't be moved. Stable while it can. */
  endDrop: RelationEndDrop | null;
  handlers: BoardHandlers;
  /** The frame menu's actions (stable). */
  frame: FrameActions;
  /** This board's writes as of its last render: what a clone's host acts through for the owner (F14). */
  writes: { current: Pick<BoardWrites, 'run' | 'boardRef'> };
  /** A pop-up, picker, modal, settings or summary of this board owns the keyboard. */
  busy: boolean;
  /** The modal or the board settings are open: the zoom keys and buttons rest. */
  zoomLocked: boolean;
  /** A check-in walk is running here: focus stays on this board. */
  walking: boolean;
  /** The card open in the modal: its board stays subscribed wherever the view goes. */
  openCardId: Id | null;
  /** The board whose room that card is in, when it is not this one (a clone's modal): kept subscribed. */
  openCardBoardId: Id | null;
  /** This viewer's filter on the board: a saved view takes it. */
  filter: FilterState;
  /** The relation types hidden here now: the filter's, while the board is focused and none otherwise. Stable while equal. */
  hiddenTypeIds: readonly Id[];
  /** The one selected card its chain is drawn from (never during a walk or while hidden); null if none. */
  focusRoot: Id | null;
  /** Replaces this viewer's filter on the board, as the filter bar does: a view's jump applies its board part. */
  setFilter: (filter: FilterState) => void;
}

/** Every board's scope, by board id. A change to one board notifies that board's subscribers and the canvas. */
export class ScopeRegistry {
  private readonly scopes = new Map<Id, BoardScope>();
  private readonly byBoard = new Map<Id, Set<() => void>>();
  private readonly all = new Set<() => void>();
  private changes = 0;

  set(id: Id, scope: BoardScope): void {
    if (this.scopes.get(id) === scope) return;
    this.scopes.set(id, scope);
    this.notify(id);
  }

  delete(id: Id): void {
    if (!this.scopes.delete(id)) return;
    this.notify(id);
  }

  get(id: Id): BoardScope | undefined {
    return this.scopes.get(id);
  }

  ids(): Id[] {
    return [...this.scopes.keys()];
  }

  /** Bumped on every set or delete: the canvas's snapshot. */
  readonly version = (): number => this.changes;

  subscribe(id: Id, fn: () => void): () => void {
    let set = this.byBoard.get(id);
    if (!set) {
      set = new Set();
      this.byBoard.set(id, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0 && this.byBoard.get(id) === set) this.byBoard.delete(id);
    };
  }

  readonly subscribeAll = (fn: () => void): (() => void) => {
    this.all.add(fn);
    return () => void this.all.delete(fn);
  };

  private notify(id: Id): void {
    this.changes++;
    for (const fn of [...(this.byBoard.get(id) ?? [])]) fn();
    for (const fn of [...this.all]) fn();
  }
}

export const ScopeRegistryContext = createContext<ScopeRegistry>(new ScopeRegistry());

const whole = (s: BoardScope | undefined) => s;

/**
 * One board's scope, read from the registry; renders again only when that board's scope changes. With `select`, only
 * when what it selects changes (by identity): a card reads the few parts it shows, so a board change that leaves them
 * alone renders no card. Undefined until the board's controller has published.
 */
export function useBoardScope(boardId: Id): BoardScope | undefined;
export function useBoardScope<T>(boardId: Id, select: (s: BoardScope) => T): T | undefined;
export function useBoardScope<T>(boardId: Id, select?: (s: BoardScope) => T): T | BoardScope | undefined {
  const registry = useContext(ScopeRegistryContext);
  const subscribe = useCallback((fn: () => void) => registry.subscribe(boardId, fn), [registry, boardId]);
  const pick = select ?? whole;
  return useSyncExternalStore(subscribe, () => {
    const scope = registry.get(boardId);
    return scope ? pick(scope) : undefined;
  });
}
