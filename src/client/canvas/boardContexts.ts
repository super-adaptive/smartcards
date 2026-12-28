import { createContext } from 'react';
import type { CanvasCommand } from '../../shared/canvas';
import type { ChainMarks } from '../../shared/chain';
import { boardTop, FRAME_MARGIN, FRAME_TITLE_H } from '../../shared/layout';
import type { CanvasLink, CardRef } from '../../shared/links';
import type { Actor, Board, Id } from '../../shared/types';
import type { Person } from '../api';
import type { LiveHandle } from '../live/useLive';
import type { SlotTarget, StoryMain } from '../storyMap/storyMap';
import type { CardFlowNode, CardLookups } from './CardNode';
import { type ClonedOn, type CloneView, NO_CLONED_ON, NO_VIEWS } from './clones';
import type { DanglingReason } from './links';
import type { BoardWrites } from './useBoardWrites';

/**
 * How far below the pane's top edge the canvas toolbar ends on one row: a board opens under it. The decorator docks
 * under the toolbar's measured bottom and falls back on this until it is measured.
 */
export const TOOLBAR_BOTTOM = 56;

/** The board decorator's height: it sits above its frame, or docked under the toolbar. */
export const DECORATOR_H = 28;

/** Where the board-level overlays (modal, dialogs, pop-ups, pointers) go: the canvas element, outside React Flow. */
export const OverlayHostContext = createContext<HTMLElement | null>(null);

/** Shows a message in the focused board's toolbar: where a board that isn't focused tells of its errors. */
export const FocusedNoticeContext = createContext<(message: string | null) => void>(() => {});

/** Changes the canvas's card nodes (React Flow's state of them); a board only touches its own. */
export const UpdateCardsContext = createContext<(fn: (n: CardFlowNode) => CardFlowNode) => void>(() => {});

/**
 * Opens the editor of an area, anchored under its title band. Only provided to those who may arrange the canvas
 * (`manageCanvas`); without it a click on the band does nothing.
 */
export const AreaEditorContext = createContext<((areaId: Id, anchor: Pick<DOMRect, 'left' | 'bottom'>) => void) | null>(
  null,
);

/** The board whose title is being edited in place on its frame (the frame menu's Rename); `done` ends it. */
export const FrameRenameContext = createContext<{ boardId: Id | null; done: () => void }>({
  boardId: null,
  done: () => {},
});

/** Everyone with an account by id (`GET /api/people`), for names: the board admins on the frames. Empty until it is read. */
export const PeopleContext = createContext<ReadonlyMap<Id, Person>>(new Map());

/**
 * What the canvas toolbar and the focused board's decorator offer for the canvas around them; `addArea` and `openCanvasAdmins` are set only with
 * `manageCanvas`.
 */
export const CanvasToolsContext = createContext<{
  addArea: (() => void) | null;
  openCanvasAdmins?: () => void;
  walking?: boolean;
  /** Opens or closes the view picker (V) with every view. */
  toggleViews?: () => void;
  viewsOpen?: boolean;
  /** Opens or closes the view picker with one board's own views (its decorator's "Board views"). */
  toggleBoardViews?: (boardId: Id) => void;
  /** The board whose views the picker shows, while it shows one board's. */
  boardViewsOf?: Id | null;
  /** A board's writes, the owner's for a clone (F14): its feed, so the change shows at once. Null if it has none. */
  writesOf?: (boardId: Id) => Pick<BoardWrites, 'run' | 'boardRef'> | null;
  /** The boards of this canvas that are placed and loaded, as of now: where a card's menu can send it. */
  placedBoards?: () => Board[];
  /** A board's live side (its room): a clone's modal types in the owner's. Null while there is none. */
  liveOf?: (boardId: Id) => LiveHandle | null;
  /** The story map of each main board that has one, by the main board's id. */
  storyMaps?: ReadonlyMap<Id, Id>;
  /** The ids of the boards of this canvas, for choosing a free id for a story map. */
  boardIds?: ReadonlySet<Id>;
  /** Fits the view to a board of the canvas, as soon as its frame is drawn (a board just made is). */
  showBoard?: (boardId: Id) => void;
}>({
  addArea: null,
});

/**
 * Each story map's main board (title and lane titles) by the story map's id: its frame and column headers read it. Kept
 * by value, so a main board changing a card renders nothing here.
 */
export const StoryMainsContext = createContext<ReadonlyMap<Id, StoryMain>>(new Map());

/** Where a card node sits in its frame: board point (0, 0) is this far from the frame's top-left corner. */
export const frameOffset = (board: Board) => ({ x: FRAME_MARGIN, y: FRAME_TITLE_H - boardTop(board) });

/**
 * The chain of the focused board's selected card, on one board or many, with its root blocks and impacted cards; null
 * without one. A board it doesn't reach draws no chain and stays undimmed. The sets keep their identity while equal.
 */
export const ChainContext = createContext<ChainMarks | null>(null);

export const NO_DANGLING: ReadonlyMap<Id, ReadonlyMap<Id, DanglingReason>> = new Map();
/** Per board, its cards with a link whose other end is gone. The same map while equal. */
export const DanglingContext = createContext(NO_DANGLING);

/** Per host board, what it draws for its clones. The same map while equal; a canvas without clones has one constant map. */
export const CloneViewsContext = createContext<ReadonlyMap<Id, readonly CloneView[]>>(NO_VIEWS);
/**
 * Per owning board and card, the boards that show it as a clone. A board's cards read their own board's entry when their
 * nodes are built; the "Also on" mark then reaches a card through its node data, never through this context (F15).
 */
export const ClonedOnContext = createContext<ReadonlyMap<Id, ReadonlyMap<Id, readonly ClonedOn[]>>>(NO_CLONED_ON);
export const NO_OWNER_LOOKUPS: ReadonlyMap<Id, CardLookups> = new Map();
/** The lookups of every board that owns a clone, kept by value per board: what a clone's front reads (F15). */
export const OwnerLookupsContext = createContext<ReadonlyMap<Id, CardLookups>>(NO_OWNER_LOOKUPS);

/** One end of a link as the canvas shows it: its titles, and why it is gone when it is. */
export interface LinkEndInfo {
  boardTitle: string;
  cardTitle: string;
  gone: DanglingReason | null;
}

/**
 * What the link screens (a board's requests, a card's links) need of the canvas: the links, the titles of their ends and
 * the canvas's own send, which puts each change on the canvas undo stack. The value changes with `doc.links` and the
 * board titles, never with a board's contents, so a remote card edit renders none of them; the card titles are read
 * when asked. Without a canvas around it, no links.
 */
export interface LinksValue {
  links: readonly CanvasLink[];
  boardTitleOf: (boardId: Id) => string;
  endOf: (ref: CardRef) => LinkEndInfo;
  /** Who did it, as the board names its people. */
  actorLabel: (boardId: Id, actor: Actor) => string;
  /** Sends one link command; rejects with the server's refusal. */
  sendLink: (command: CanvasCommand) => Promise<void>;
}
export const LinksContext = createContext<LinksValue>({
  links: [],
  boardTitleOf: (id) => id,
  endOf: (ref) => ({ boardTitle: ref.boardId, cardTitle: ref.cardId, gone: null }),
  actorLabel: (_boardId, actor) => (actor.kind === 'person' ? actor.personId : actor.agentId),
  sendLink: () => Promise.reject(new Error('there is no canvas to send to')),
});

/** The slot a card is being dragged over on a story map, for its outline; null when none. Changes only between slots. */
export const SlotTargetContext = createContext<SlotTarget | null>(null);
