import type { ApplyContext, Outcome } from '../commands';
import type { Board, Card, ChangeEntry, Command, Id, Lane, ZoneDef } from '../types';

/** A board type's id: lowercase, starts with a letter (`BOARD_TYPE_ID` in `registry.ts`). */
export type BoardTypeId = string;

/** Which board types a type agrees to deal with: any, or exactly these (ids may name types that aren't registered). */
export type Consent = 'any' | readonly BoardTypeId[];

export interface BoardTypeLayout {
  /** The frame a board of this type takes on a canvas (flow pixels), with these lanes collapsed. */
  frameSize(board: Board, collapsed: ReadonlySet<Id>): { width: number; height: number };
}

/** Read by later PRs: link (PR 8), clone (PR 9), transfer (PR 10). An operation needs the consent of both types. */
export interface CrossBoardRules {
  /** Linked clones of this type's cards on boards of these types / onto this type's boards. */
  cloneTo: Consent;
  cloneFrom: Consent;
  /** Cards leave this board for boards of these types / arrive from them. */
  transferTo: Consent;
  transferFrom: Consent;
  /** Cross-board relations from this type's cards / to them. */
  linkTo: Consent;
  linkFrom: Consent;
}

export interface BoardType {
  id: BoardTypeId;
  name: string;
  /** 'core': every command whose owner is 'core' (`COMMAND_OWNER`). Otherwise exactly these command types. */
  commands: 'core' | readonly Command['type'][];
  layout: BoardTypeLayout;
  /** Checks of one new write, on the board it leaves and the resolved change. Messages; empty when fine. */
  checkWrite?(board: Board, resolved: Command): string[];
  /** Settle passes, in order: each sees the board after the previous one's steps were applied. New writes only. */
  settle?: readonly ((board: Board) => Command[])[];
  /**
   * A new card write grows the lanes it puts cards in, and a card or column write the content width, in the same
   * logged change (#46). Off for a type with its own slot layout (the story map).
   */
  growsLanes?: boolean;
  /** What a board of this type must be beyond `validateBoard`. New writes and creation only, never open or replay. */
  validate?(board: Board): string[];
  crossBoard: CrossBoardRules;
  /**
   * A move of cards off a board of this type is a send (brainstorm §8): each moved card leaves a linked clone with its
   * own id where it was, and the move needs `manageBoard` on this board besides UR5's `write` on both.
   */
  leavesCloneOnMove?: boolean;
  /**
   * Whether a core write on this board is the board admin's (`manageBoard`) beyond its usual action, judged against the
   * board as it is (brainstorm R14: editing, moving or deleting a theme). Asked before the queue and in the turn.
   */
  adminWrites?(board: Board, command: Command): boolean;
  /** The board a creation of this type starts from; messages refuse the creation. */
  init?(board: Board, input: BoardTypeInit): Board | string[];
  /**
   * Applies a command this type owns (`COMMAND_OWNER`), on new writes and on replay. Throws CommandError, like core.
   * The core helpers arrive as an argument, so a type module imports nothing from commands.ts.
   */
  apply?(board: Board, cmd: Command, ctx: ApplyContext, core: CoreHelpers): Outcome;
  /** Messages that refuse a write on `other`, a board this one is linked to; asked by the store, never on replay. */
  vetoLinked?(self: Board, other: Board, resolved: Command): string[];
  /**
   * The own-sticky rule (brainstorm call 7): these commands need only `read` on the board (`boardCommandNeeds`), and the
   * guard lets a board viewer who is a member, acting as themselves, run them when `mayWrite` says the command touches
   * only cards that person made. Never consulted for an agent, a viewer-kind account or a role of `editor` and up.
   */
  viewerWrites?: {
    commands: readonly Command['type'][];
    /**
     * False for anything it doesn't recognise: the guard then asks the normal `write`. `changes` is the board's log as
     * held, for an undo the rule must match against what the person themselves logged (brainstorm R15).
     */
    mayWrite(board: Board, command: Command, personId: Id, changes?: readonly ChangeEntry[]): boolean;
  };
}

/** What a creation of a type starts from: the board it is created for (a story map's main board), if any. */
export type BoardTypeInit = { linked: Board | null };

/** What commands.ts hands a type's `apply`: a core step on the same working copy, and the lookups that throw. */
export interface CoreHelpers {
  apply(board: Board, cmd: Command, ctx: ApplyContext): Outcome;
  laneOf(board: Board, laneId: Id): Lane;
  zoneOf(board: Board, zoneId: Id): ZoneDef;
  cardOf(board: Board, cardId: Id): Card;
  /** Builds a `CommandError`. */
  error(code: 'invalid' | 'forbidden' | 'not_found' | 'conflict', message: string): Error;
}

export interface BoardTypeRegistry {
  get(id: BoardTypeId): BoardType | undefined;
  list(): BoardType[];
}
