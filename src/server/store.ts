import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { boardAccessOf } from '../shared/boardAccess';
import { deletedOf, isLifecycleCommand } from '../shared/boardLifecycle';
import type { BoardTypeId, BoardTypeRegistry } from '../shared/boardTypes/api';
import {
  BUILT_IN_BOARD_TYPES,
  boardTypeOf,
  frameSizeOf,
  MAIN_BOARD_TYPE,
  stepTypes,
} from '../shared/boardTypes/registry';
import { archivedOf, sendRestores } from '../shared/brainstorm';
import { type CanvasCommand, canvasOf, DEFAULT_CANVAS_ID, type LinkBoard, restoreSpot } from '../shared/canvas';
import { moveStepOf, planMove, planUnmove, undoMoveRefusal } from '../shared/cardMove';
import type { CardTypeRegistry } from '../shared/cardTypes/api';
import { type CheckInSummary, summarizeCheckIn } from '../shared/checkin';
import { type CloneSource, clonesOf } from '../shared/clones';
import { applyCommand, CommandError, loggedSteps, type Step } from '../shared/commands';
import { createBoard } from '../shared/defaults';
import { closedLaneIds } from '../shared/derive';
import type { BoardFrameSize } from '../shared/framePlacement';
import { BOARD_ID } from '../shared/ids';
import { type LayoutProblem, newLayoutProblems } from '../shared/layout';
import { type CardRef, incomingLinksOf } from '../shared/links';
import { personOf, USER_ID_PREFIX } from '../shared/people';
import { LINKED_COMMANDS, STORY_MAP_TYPE } from '../shared/storyMap';
import { planRelease, planUnrelease } from '../shared/storyMapRelease';
import { applyTemplate, type BoardTemplate } from '../shared/templates/model';
import type { CardExternal, SyncLock } from '../shared/trackers';
import type { Actor, Board, Card, ChangeEntry, Command, Id, Person } from '../shared/types';
import { CHECK_IN_ID, validateBoard } from '../shared/validate';
import { checkNewBoardWrite } from '../shared/views';
import { checkListedUser } from './accessUsers';
import { CanvasStore, type PreparedCanvas } from './canvasStore';
import { migrateGroups } from './migrateGroups';
import { migrateRoles } from './migrateRoles';
import { migrateViews } from './migrateViews';
import type { OrgState } from './org';
import type { AccountStorage, DocWrite, SnapshotWrite, StorageBackend } from './storage/backend';

export interface BoardSummary {
  id: Id;
  title: string;
  /** The board's type; `main` for a board stored without one. */
  type: BoardTypeId;
  canvasId: Id;
  cards: number;
  lanes: number;
  version: number;
  /** An archived board (brainstorm §9) is left out of the board lists unless they are asked for it. */
  archived: boolean;
}
export interface Applied {
  board: Board;
  change: ChangeEntry;
  summary?: CheckInSummary; // only for checkIn.end
  /** The layout problems this write added (#47), at most `MAX_WARNINGS`; absent when it added none. */
  warnings?: LayoutProblem[];
  /** How many it added in all, when that is more than `MAX_WARNINGS`. */
  warnings_truncated?: number;
}
/** At most this many warnings on one write result. */
export const MAX_WARNINGS = 20;
export interface ApplyOptions {
  /** The signed-in user whose login made this write. */
  principal?: Id;
  /**
   * Refuses the command by throwing; runs in the board's queue, so it sees the board the command will apply to. `other`
   * is the other board the store found for the command (a move's undo: the move's target, read from the log).
   */
  check?: (board: Board, command: Command, actor: Actor, other?: Id) => void;
  /** Shared text: anyone else who typed since the previous save. */
  coEditors?: Actor[];
  /** Marks the save of a shared-text session. */
  via?: 'shared-text';
  /** An undo or redo: the stored inverse is applied without card type reactions; type data is still validated. */
  undo?: boolean;
  /** The group migration's own writes (`migrateGroups`), never a request's: it alone may retire a board's group. */
  migration?: boolean;
  /**
   * A tracker import or export run (`TrackerService`), never a request's: it alone may set a card's link to an issue.
   * Honoured only with the tracker's own agent as the actor.
   */
  trackerRun?: boolean;
}
export interface StoreOptions {
  now?: () => string;
  newId?: () => Id;
  /** The loaded card types; none by default, so type data is refused as unavailable. */
  cardTypes?: CardTypeRegistry;
  /** The known board types; the built-ins unless a test brings its own. */
  boardTypes?: BoardTypeRegistry;
}

const NO_CARD_TYPES: CardTypeRegistry = { get: () => undefined };

const RESTORE_MISMATCH = 'restore must match a recorded deletion';

interface BoardState {
  board: Board;
  changes: ChangeEntry[];
  queue: Promise<unknown>;
  listeners: Set<(a: Applied) => void>;
}

/** Where a clone sits: the host board and the clone's id there. */
interface CloneAt {
  boardId: Id;
  cloneId: Id;
}

const NO_CLONES: readonly CloneAt[] = [];

/** A board turn's way of handing a write that touches a cloned card to its canvas's queue; never reaches a caller. */
interface Rerouted {
  rerouted: Promise<Applied>;
}

/** One board's next change, built and checked but not yet committed. */
interface Prepared {
  state: BoardState;
  board: Board;
  change: ChangeEntry;
  /** The check-in this change ends: its snapshot is written with it. */
  snapshot?: SnapshotWrite;
}

/** The agent an import or export run writes as (`trackerAgent`): `tracker-<provider>`. */
const isTrackerAgent = (actor: Actor) => actor.kind === 'agent' && /^tracker-[a-z][a-z0-9-]*$/.test(actor.agentId);

/**
 * Whether this board's log ever held exactly this link on this card, as a step's command or inverse: only runs and
 * verified re-sets get logged, so a link found here was the server's. What lets an undo or redo set a link back.
 */
function recordedExternal(changes: readonly ChangeEntry[], cardId: Id, external: CardExternal): boolean {
  for (const entry of changes) {
    for (const step of loggedSteps(entry)) {
      for (const c of [step.command, step.inverse]) {
        if (c?.type === 'card.setExternal' && c.cardId === cardId && isDeepStrictEqual(c.external, external))
          return true;
      }
    }
  }
  return false;
}

const cardKey = (boardId: Id, cardId: Id) => JSON.stringify([boardId, cardId]);

const NO_BOARDS: readonly Id[] = [];

/**
 * What only the store may add to a write: the marker of the entries it builds itself (a release's resolved forms), the
 * time both entries of one release share, and the main board's lanes for `storyMap.addColumn`. Its own parameter of
 * `prepare`, never part of `ApplyOptions`, which every route builds and spreads, so no caller of `apply` can set it.
 */
interface ServerWrite {
  note?: true;
  at?: string;
  linkedLanes?: () => Id[] | null;
  /** The other board the role check is asked about (a move's target). */
  other?: Id;
  /**
   * A send's undo only (R12): the proposal restores `applyMove` rebuilt from the undone send's own logged inverse. They
   * are matched against that entry, not against the latest removal of their proposal; set by the store alone, so no
   * client-sent restore ever reaches this match.
   */
  sendRestores?: Command[];
}

type MoveStep = Extract<Command, { type: 'card.moveToBoard' | 'card.moveBack' }>;
type LoggedMove = { entry: ChangeEntry; move: Extract<Command, { type: 'card.moveToBoard' }> };

/**
 * The only writer of board data. It keeps every board in memory and hands each committed change to the storage
 * backend, which also holds the single-writer lock from `open` until `close`.
 */
export class BoardStore {
  private closed = false;
  private canvasStore!: CanvasStore;
  private orgState: Pick<OrgState, 'policies' | 'overrideOf'> | null = null;
  private readonly everyBoard = new Set<(boardId: Id, a: Applied) => void>();
  /** Fields a sync from a tracker owns, per board (design, T2); set by the tracker runner alone. */
  private readonly syncLocks = new Map<Id, SyncLock>();
  /** Which boards show which cards: `[ownerBoardId, cardId]` to the clones of it, in host and clone id order. */
  private readonly clonedCards = new Map<string, CloneAt[]>();
  /** The same clones by host board, to replace a board's share when its clones change. */
  private readonly clonesOnHost = new Map<Id, { key: string; at: CloneAt }[]>();
  /** Boards with rerouted writes still in the canvas queue, and how many. */
  private readonly reroutedBoards = new Map<Id, number>();
  /** Which story maps feed which main board, in id order. */
  private readonly storyMaps = new Map<Id, Id[]>();

  private constructor(
    private readonly backend: StorageBackend,
    private readonly boards: Map<Id, BoardState>,
    /** The store's clock, for anything written beside a change (the role migration's history lines). */
    readonly now: () => string,
    readonly newId: () => Id,
    private readonly cardTypes: CardTypeRegistry = NO_CARD_TYPES,
    private readonly types: BoardTypeRegistry = BUILT_IN_BOARD_TYPES,
  ) {}

  static async open(backend: StorageBackend, opts: StoreOptions = {}): Promise<BoardStore> {
    const boards = new Map<Id, BoardState>();
    const loaded = await backend.open();
    // The backend holds its lock from here on; every failure below must give it back.
    try {
      for (const { board, changes } of loaded) {
        boards.set(board.id, { board, changes, queue: Promise.resolve(), listeners: new Set() });
      }
      const now = opts.now ?? (() => new Date().toISOString());
      const store = new BoardStore(
        backend,
        boards,
        now,
        opts.newId ?? (() => randomUUID()),
        opts.cardTypes,
        opts.boardTypes,
      );
      for (const { board } of boards.values()) {
        store.reindex(board);
        if (!deletedOf(board)) store.indexStoryMap(board);
      }
      store.canvasStore = await CanvasStore.open(backend, store, now);
      for (const { board } of boards.values()) {
        const canvasId = canvasOf(board);
        if (!store.canvasStore.holds(canvasId)) {
          throw new Error(`board "${board.id}" is on canvas "${canvasId}", which this storage does not hold`);
        }
      }
      // A type this server doesn't know would run without its rules, letting through what it refuses.
      for (const { board } of boards.values()) {
        if (!store.types.get(boardTypeOf(board))) {
          throw new Error(
            `board "${board.id}" is of type "${boardTypeOf(board)}", which this server does not know; a newer version of Smartcards may have written it`,
          );
        }
      }
      // Last, and before open resolves: nothing is served while a stage-2 admin still lacks the organisation admin flag.
      await migrateRoles(store);
      await migrateViews(store);
      await migrateGroups(store);
      return store;
    } catch (e) {
      await backend.close().catch(() => {});
      throw e;
    }
  }

  /** The canvases boards are on; canvas edits have their own queues. */
  get canvases(): CanvasStore {
    return this.canvasStore;
  }

  /**
   * How many boards are on this canvas: the Overview's "N boards" leaves archived boards out; a canvas delete counts
   * them (`archived: true`), so a canvas is never deleted from under an archived board. Deleted boards never count, so
   * they never keep a canvas from being deleted (delete-board design D7).
   */
  countOnCanvas(canvasId: Id, opts: { archived?: boolean } = {}): number {
    let n = 0;
    for (const { board } of this.boards.values()) {
      if (canvasOf(board) === canvasId && !deletedOf(board) && (opts.archived || !archivedOf(board))) n++;
    }
    return n;
  }

  /** The time of the latest change in the logs of the boards on this canvas; null when none has one. */
  lastChangeOn(canvasId: Id): string | null {
    let latest: string | null = null;
    for (const { board, changes } of this.boards.values()) {
      const at = canvasOf(board) === canvasId ? changes.at(-1)?.at : undefined;
      if (at !== undefined && (latest === null || at > latest)) latest = at;
    }
    return latest;
  }

  /**
   * The boards on this canvas with their frame sizes as stored (closed lanes collapsed), in id order. Archived and deleted
   * boards are not drawn, so they are left out and their spot is free (§9); `also` names one that counts anyway (a
   * restore placing it).
   */
  framesOnCanvas(canvasId: Id, opts: { also?: Id } = {}): BoardFrameSize[] {
    const frames: BoardFrameSize[] = [];
    for (const { board } of this.boards.values()) {
      if (canvasOf(board) === canvasId && ((!archivedOf(board) && !deletedOf(board)) || board.id === opts.also))
        frames.push({ id: board.id, ...frameSizeOf(board, closedLaneIds(board), this.types) });
    }
    return frames.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** The account records kept beside the boards, under the same lock. */
  get accounts(): AccountStorage {
    return this.backend.accounts;
  }

  /** Waits for queued writes, then closes the backend (releasing its lock); later writes are refused. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.all([...this.boards.values()].map((s) => s.queue));
    await this.canvasStore.idle();
    await this.backend.close();
  }

  /** Every board but the deleted ones, which no list shows (delete-board design D3). */
  list(): BoardSummary[] {
    return [...this.boards.values()]
      .filter(({ board }) => !deletedOf(board))
      .map(({ board }) => ({
        id: board.id,
        title: board.title,
        type: boardTypeOf(board),
        canvasId: canvasOf(board),
        cards: board.cards.length,
        lanes: board.lanes.length,
        version: board.version,
        archived: archivedOf(board) !== null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  get(boardId: Id): Board {
    return structuredClone(this.state(boardId).board);
  }

  /** A board and its log as held, without a copy: read-only, for history, which reads many logs per request. */
  peek(boardId: Id): { board: Board; changes: readonly ChangeEntry[] } | undefined {
    return this.boards.get(boardId);
  }

  /** Every board and its log as held, without a copy: read-only, for the audit export. */
  peekAll(): Iterable<{ board: Board; changes: readonly ChangeEntry[] }> {
    return this.boards.values();
  }

  /** The ids of the boards on this canvas, without copying them. */
  boardIdsOn(canvasId: Id): Id[] {
    const ids: Id[] = [];
    for (const { board } of this.boards.values()) if (canvasOf(board) === canvasId) ids.push(board.id);
    return ids;
  }

  /** The lane ids of a board on this canvas, in order; null for a board that is missing or on another canvas. */
  lanesOnCanvas(canvasId: Id, boardId: Id): Id[] | null {
    const board = this.boards.get(boardId)?.board;
    return board && canvasOf(board) === canvasId ? board.lanes.map((l) => l.id) : null;
  }

  /** Whether the board has this lane, without copying the board (the live socket asks on every pointer move). */
  hasLane(boardId: Id, laneId: Id): boolean {
    return this.boards.get(boardId)?.board.lanes.some((l) => l.id === laneId) ?? false;
  }

  /**
   * The board's canvas, the ids on its roster and its access, without copying the board (the live socket asks on every
   * subscribe, the guard on every check); null for a board that doesn't exist.
   */
  boardMeta(boardId: Id): { canvasId: Id; personIds: Id[]; access: Board['access'] } | null {
    const board = this.boards.get(boardId)?.board;
    return board
      ? {
          canvasId: canvasOf(board),
          personIds: board.people.map((p) => p.id),
          // The live value, not a copy: read only.
          access: board.access,
        }
      : null;
  }

  /** The group that owned the board before phase 3b, read for the group migration alone; undefined when none. */
  legacyClusterId(boardId: Id): Id | undefined {
    return this.boards.get(boardId)?.board.legacyClusterId;
  }

  /**
   * The organisation's policies and overrides, once the server has them (`attachOrg`): the guard reads them on every check,
   * and each change a signed-in user writes while their override is on carries its id (R3).
   */
  get org(): Pick<OrgState, 'policies' | 'overrideOf'> | null {
    return this.orgState;
  }

  /** Hands the store the organisation state; called once, after `createOrgState`. */
  attachOrg(org: Pick<OrgState, 'policies' | 'overrideOf'>): void {
    this.orgState = org;
  }

  /**
   * The override a change by this principal is written under, read in its queue turn; none without a principal. The
   * organisation state's override in force (Ruling F-c), as the guard reads it.
   */
  overrideOf(principal: Id | undefined): Id | undefined {
    return principal === undefined ? undefined : (this.orgState?.overrideOf(principal)?.id ?? undefined);
  }

  /** The board types this server knows, read only: never change what it returns. */
  get boardTypes(): BoardTypeRegistry {
    return this.types;
  }

  /**
   * A link end's board as it is now, without copying it (the canvas apply asks inside its queue turn, so never through a
   * board queue); null for a board that is missing or on another canvas.
   */
  linkBoard(canvasId: Id, boardId: Id): LinkBoard | null {
    const board = this.boards.get(boardId)?.board;
    // A deleted board takes no new link: it answers as a missing one (its existing links stay, shown dangling).
    if (!board || canvasOf(board) !== canvasId || deletedOf(board)) return null;
    return {
      type: boardTypeOf(board),
      incomingLinks: incomingLinksOf(board),
      hasCard: (cardId) => board.cards.some((c) => c.id === cardId),
    };
  }

  /** Whether the board has this card, without copying the board. */
  hasCard(boardId: Id, cardId: Id): boolean {
    return this.boards.get(boardId)?.board.cards.some((c) => c.id === cardId) ?? false;
  }

  /** The main board a story map feeds, without copying anything; null for any other board or one that doesn't exist. */
  mainBoardOf(boardId: Id): Id | null {
    return this.boards.get(boardId)?.board.storyMap?.mainBoardId ?? null;
  }

  /**
   * The other board a command on this board needs a role on, as far as memory tells before its turn: a move's undo,
   * the target of the logged move; a story map's linked commands, its main board. Undefined when there is none.
   */
  otherBoardOf(boardId: Id, command: Command): Id | undefined {
    const step = moveStepOf(command);
    if (step?.type === 'card.moveBack') {
      const state = this.boards.get(boardId);
      return state ? this.loggedMove(state, step.moveSeq)?.move.to : undefined;
    }
    return this.mainBoardOf(boardId) ?? undefined;
  }

  /** The planned move this board logged at `seq`, bare or inside the settle pass's batch; null for anything else. */
  private loggedMove(state: BoardState, seq: unknown): LoggedMove | null {
    if (!Number.isInteger(seq)) return null;
    const entry = state.changes.find((e) => e.seq === seq);
    const move = entry ? moveStepOf(entry.command) : null;
    return entry && move?.type === 'card.moveToBoard' && move.moved ? { entry, move } : null;
  }

  /** The story maps that feed this main board, in id order, read without a copy: never change what it returns. */
  storyMapsOf(mainBoardId: Id): readonly Id[] {
    return this.storyMaps.get(mainBoardId) ?? NO_BOARDS;
  }

  /**
   * `canvasId` and `type` are stored only when they aren't the defaults, so boards on the default canvas look like they
   * always did.
   */
  async create(
    id: Id,
    title: string,
    opts: { canvasId?: Id; type?: BoardTypeId; mainBoardId?: Id; admin?: Id; template?: BoardTemplate } = {},
  ): Promise<Board> {
    this.checkOpen();
    if (typeof id !== 'string' || !BOARD_ID.test(id)) {
      throw new CommandError('invalid', 'board id must be lowercase letters, digits and dashes (max 63)');
    }
    if (this.boards.has(id)) throw new CommandError('conflict', `board "${id}" already exists`);
    if (typeof title !== 'string' || title.trim() === '') throw new CommandError('invalid', 'board title is required');
    if (opts.canvasId !== undefined && !this.canvasStore.holds(opts.canvasId)) {
      throw new CommandError('not_found', `canvas "${opts.canvasId}" not found`);
    }
    if (opts.type !== undefined && opts.type !== MAIN_BOARD_TYPE && !this.types.get(opts.type)) {
      throw new CommandError('invalid', `board type "${opts.type}" is not known`);
    }
    const type = opts.type ?? MAIN_BOARD_TYPE;
    const canvasId = opts.canvasId ?? DEFAULT_CANVAS_ID;
    const { mainBoardId } = opts;
    if (mainBoardId !== undefined && type !== STORY_MAP_TYPE) {
      throw new CommandError('invalid', 'only a story map names a main board');
    }
    let linked: Board | null = null;
    if (mainBoardId !== undefined) {
      const target = typeof mainBoardId === 'string' ? this.boards.get(mainBoardId)?.board : undefined;
      // The same text for a board that doesn't exist and one on another canvas.
      if (!target || canvasOf(target) !== canvasId) {
        throw new CommandError('not_found', `board "${String(mainBoardId)}" is not on canvas "${canvasId}"`);
      }
      if (boardTypeOf(target) !== MAIN_BOARD_TYPE) {
        throw new CommandError('invalid', `a story map feeds a main board, not a "${boardTypeOf(target)}" board`);
      }
      const existing = this.storyMapsOf(target.id)[0];
      if (existing !== undefined) {
        throw new CommandError('conflict', `board "${target.id}" already has a story map: "${existing}"`);
      }
      linked = target;
    }
    let board = createBoard(id, title);
    const { template } = opts;
    if (template) {
      if (opts.type !== undefined && opts.type !== template.boardType) {
        throw new CommandError(
          'invalid',
          `template "${template.name}" makes "${template.boardType}" boards, not "${opts.type}"`,
        );
      }
      board = applyTemplate(board, template);
      const problems = validateBoard(board);
      if (problems.length)
        throw new CommandError('invalid', `template "${template.name}" is invalid: ${problems.join('; ')}`);
    }
    if (opts.type !== undefined && opts.type !== MAIN_BOARD_TYPE) board.type = opts.type;
    if (opts.canvasId !== undefined && opts.canvasId !== DEFAULT_CANVAS_ID) board.canvasId = opts.canvasId;
    // The creator is its admin from the start (R17); a story map is shared as its main board is, its creator added.
    if (opts.admin !== undefined || linked?.access) {
      const access = structuredClone(boardAccessOf(linked ?? board));
      if (opts.admin !== undefined && !access.admins.includes(opts.admin)) {
        access.admins = [...access.admins, opts.admin].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      }
      board.access = access;
    }
    const init = this.types.get(type)?.init;
    if (init) {
      const made = init(board, { linked: linked ? structuredClone(linked) : null });
      if (Array.isArray(made)) throw new CommandError('invalid', made.join('; '));
      board = made;
    }
    const errors = [...validateBoard(board), ...(this.types.get(boardTypeOf(board))?.validate?.(board) ?? [])];
    if (errors.length) throw new CommandError('invalid', errors.join('; '));

    const write = this.backend.createBoard(board);
    // Registered before the write so a concurrent create of the same id conflicts and applies queue behind it.
    const state: BoardState = { board, changes: [], queue: write.catch(() => {}), listeners: new Set() };
    this.boards.set(id, state);
    this.indexStoryMap(board);
    try {
      await write;
    } catch (e) {
      this.boards.delete(id);
      this.unindexStoryMap(board);
      throw e;
    }
    return structuredClone(board);
  }

  /**
   * Applies one command; applies to the same board run one at a time, in call order.
   *
   * A command that touches a card other boards show as a linked clone is a write across boards: the board turn finds
   * that out, writes nothing, and hands the command to the canvas queue (`applyAcross`). Until it commits, every later
   * write on that board follows it there, so writes on one board land in the order they were sent and each is checked
   * against a board that holds the earlier ones.
   */
  async apply(boardId: Id, command: Command, actor: Actor, opts: ApplyOptions = {}): Promise<Applied> {
    this.checkOpen();
    const state = this.state(boardId);
    // New writes only: replay and import never come through here, so stored entries that set `views` still load.
    if (typeof command === 'object' && command !== null) checkNewBoardWrite(command);
    const turn = await this.applyToBoard(state, command, actor, opts);
    return 'rerouted' in turn ? turn.rerouted : turn;
  }

  /** Queues one command on the board's own queue, without routing. */
  private applyToBoard(
    state: BoardState,
    command: Command,
    actor: Actor,
    opts: ApplyOptions,
  ): Promise<Applied | Rerouted> {
    const result = state.queue.then(() => this.applyNow(state, command, actor, opts));
    state.queue = result.catch(() => {});
    return result;
  }

  /**
   * The clones of this card on other boards, in host and clone id order, read without a copy: never change what it
   * returns. Empty for a card nobody shows.
   */
  clonesOfCard(boardId: Id, cardId: Id): readonly CloneAt[] {
    return this.clonedCards.get(cardKey(boardId, cardId)) ?? NO_CLONES;
  }

  /**
   * The card a `clone.add` names, as its board holds it now, read without a copy and without that board's queue (the
   * canvas apply and the clone's own board turn ask while another turn may hold it); null for a board that is missing
   * or on another canvas, which look alike.
   */
  cloneSource(canvasId: Id, ref: CardRef): CloneSource {
    const board = this.boards.get(ref.boardId)?.board;
    // Nothing is cloned off a deleted board: it answers as a missing one.
    if (!board || canvasOf(board) !== canvasId || deletedOf(board)) return null;
    const clone = clonesOf(board).find((k) => k.id === ref.cardId);
    return {
      boardType: boardTypeOf(board),
      card: board.cards.some((c) => c.id === ref.cardId) ? 'card' : clone ? { cloneOf: clone.of } : 'missing',
    };
  }

  /** Whether the board's log holds a change of this command type, read without a copy. */
  hasLogged(boardId: Id, type: Command['type']): boolean {
    return this.state(boardId).changes.some((e) => e.command.type === type);
  }

  changes(boardId: Id, opts: { afterSeq?: number; sinceIso?: string } = {}): ChangeEntry[] {
    const { changes } = this.state(boardId);
    let since: number | null = null;
    if (opts.sinceIso !== undefined) {
      since = Date.parse(opts.sinceIso);
      if (Number.isNaN(since)) throw new CommandError('invalid', `"${opts.sinceIso}" is not an ISO timestamp`);
    }
    return structuredClone(
      changes.filter(
        (e) => (opts.afterSeq === undefined || e.seq > opts.afterSeq) && (since === null || Date.parse(e.at) >= since),
      ),
    );
  }

  async snapshot(boardId: Id, checkInId: Id): Promise<Board> {
    this.state(boardId);
    const missing = new CommandError('not_found', `snapshot "${checkInId}" not found`);
    if (typeof checkInId !== 'string' || !CHECK_IN_ID.test(checkInId)) throw missing;
    const board = await this.backend.readSnapshot(boardId, checkInId);
    if (!board) throw missing;
    return board;
  }

  subscribe(boardId: Id, fn: (a: Applied) => void): () => void {
    const { listeners } = this.state(boardId);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /** Sets or clears the fields a tracker sync owns on a board: new writes of them are refused for all but its runs. */
  setSyncLock(boardId: Id, lock: SyncLock | null) {
    if (lock) this.syncLocks.set(boardId, structuredClone(lock));
    else this.syncLocks.delete(boardId);
  }

  syncLockOf(boardId: Id): SyncLock | null {
    return this.syncLocks.get(boardId) ?? null;
  }

  /** Every committed change on any board, including boards created later. */
  subscribeAll(fn: (boardId: Id, a: Applied) => void): () => void {
    this.everyBoard.add(fn);
    return () => this.everyBoard.delete(fn);
  }

  /** Throws once `close` was called; canvas writes ask too, so none lands after the lock is released. */
  checkOpen() {
    if (this.closed) throw new Error('the board store is closed');
  }

  private state(boardId: Id): BoardState {
    const state = this.boards.get(boardId);
    if (!state) throw new CommandError('not_found', `board "${boardId}" not found`);
    return state;
  }

  /** Checks and applies one command to the board as it is now, building its change; writes nothing. */
  private prepare(
    state: BoardState,
    command: Command,
    actor: Actor,
    opts: ApplyOptions,
    server?: ServerWrite,
  ): Prepared {
    // Compare and log exactly what JSON carries, so in-memory entries equal the ones read back from disk.
    if (typeof command !== 'object' || command === null) throw new CommandError('invalid', 'command must be an object');
    const cmd = jsonCopy(command);
    const restores = checkRestore(state.changes, cmd, server?.sendRestores ?? []);
    opts.check?.(state.board, cmd, actor, server?.other);
    // An undo needs what the step it reverses needed: restoring a rejected proposal is the facilitator's, as the reject was.
    for (const reversed of restores.reversed) opts.check?.(state.board, reversed, actor, server?.other);
    if (cmd.type === 'checkIn.start' && cmd.id !== undefined && !CHECK_IN_ID.test(cmd.id)) {
      throw new CommandError('invalid', 'check-in id must be lowercase letters, digits, "_" or "-" (max 64)');
    }

    const before = state.board;
    const at = server?.at ?? this.now();
    const seq = before.version + 1;
    const result = applyCommand(before, cmd, {
      actor,
      now: at,
      newId: this.newId,
      settle: true,
      cardTypes: this.cardTypes,
      boardTypes: this.types,
      skipReactions: opts.undo === true,
      seq,
      ...(server?.note ? { serverNote: true } : {}),
      ...(opts.migration ? { migration: true } : {}),
      ...(server?.linkedLanes ? { linkedLanes: server.linkedLanes } : {}),
      ...(opts.trackerRun && isTrackerAgent(actor) ? { trackerRun: true } : {}),
      verifiedExternal: (cardId, external) => recordedExternal(state.changes, cardId, external),
      ...(this.syncLocks.has(before.id) ? { syncLock: this.syncLocks.get(before.id) as SyncLock } : {}),
      cloneSource: (ref) => this.cloneSource(canvasOf(before), ref),
      // Only a restore that checkRestore matched to the exact logged inverse of a removal.
      verifiedRestore: (restore) => restores.verified.some((v) => isDeepStrictEqual(v, restore)),
    });
    if (
      result.resolved.type === 'checkIn.start' &&
      usedCheckInIds(state.changes).has((result.resolved.id as Id).toLowerCase())
    ) {
      throw new CommandError('conflict', 'check-in id already used');
    }
    this.vetoLaneDeletion(before, result.resolved);
    if (result.resolved.type === 'board.delete') this.vetoBoardDeletion(before);
    const board = { ...result.board, version: seq };
    const change: ChangeEntry = jsonCopy({
      seq,
      at,
      actor,
      checkInId: before.activeCheckIn?.id ?? board.activeCheckIn?.id ?? null,
      command: result.resolved,
      inverse: result.inverse,
      cardIds: result.cardIds,
      principal: opts.principal, // undefined leaves no key: JSON drops it
      // Read in the queue turn, as the guard reads it (R3).
      override: this.overrideOf(opts.principal),
      coEditors: opts.coEditors,
      via: opts.via,
    });
    const ending = cmd.type === 'checkIn.end' && change.checkInId ? change.checkInId : null;
    return { state, board, change, ...(ending ? { snapshot: { checkInId: ending, board } } : {}) };
  }

  /**
   * The reference entry a host board gets for a change of a card it shows: built by the server alone (`serverNote`), not
   * through `apply`, which refuses it. It carries the owner change's actor, principal and time, and changes nothing but
   * the host's version.
   */
  private prepareNote(host: BoardState, owner: Prepared, cloneIds: Id[]): Prepared {
    const { change } = owner;
    const result = applyCommand(
      host.board,
      {
        type: 'clone.noted',
        owner: { boardId: owner.board.id, seq: change.seq, command: change.command.type },
        cloneIds,
      },
      {
        actor: change.actor,
        now: change.at,
        newId: this.newId,
        boardTypes: this.types,
        serverNote: true,
        skipReactions: true,
      },
    );
    const seq = host.board.version + 1;
    const board = { ...result.board, version: seq };
    const note: ChangeEntry = jsonCopy({
      seq,
      at: change.at,
      actor: change.actor,
      checkInId: host.board.activeCheckIn?.id ?? null,
      command: result.resolved,
      inverse: null,
      cardIds: result.cardIds,
      principal: change.principal,
      override: change.override,
    });
    return { state: host, board, change: note };
  }

  /**
   * A story map that feeds this board can refuse the write: a lane one of its columns feeds can't be deleted. Asked of a
   * lane deletion on a board that has a story map and of nothing else, so every other write keeps its path; the story
   * map is read from memory without its queue (a column can only be added while this board's queue is held).
   */
  private vetoLaneDeletion(board: Board, resolved: Command) {
    const maps = this.storyMapsOf(board.id);
    if (maps.length === 0 || !stepTypes(resolved).includes('lane.delete')) return;
    for (const mapId of maps) {
      const map = this.boards.get(mapId)?.board;
      const refused = map ? (this.types.get(boardTypeOf(map))?.vetoLinked?.(map, board, resolved) ?? []) : [];
      if (refused.length) throw new CommandError('conflict', refused.join('; '));
    }
  }

  /**
   * What a board deletion must not leave behind (delete-board design D4, D5): a main board's live story map, which would
   * feed nothing, and cards shown as linked clones on live boards, which would lose their card. Asked in the board's
   * queue turn, from memory; the shared apply refuses an already deleted board itself.
   */
  private vetoBoardDeletion(board: Board) {
    if (deletedOf(board)) return;
    const map = this.storyMapsOf(board.id)[0];
    if (map !== undefined) {
      throw new CommandError('conflict', `board "${board.id}" has a story map, "${map}": delete the story map first`);
    }
    const hosts = new Set<Id>();
    for (const card of board.cards) {
      for (const at of this.clonesOfCard(board.id, card.id)) {
        const host = this.boards.get(at.boardId)?.board;
        if (host && !deletedOf(host)) hosts.add(at.boardId);
      }
    }
    if (hosts.size > 0) {
      const names = [...hosts].sort().map((id) => `"${id}"`);
      throw new CommandError(
        'conflict',
        `cards of board "${board.id}" are shown as linked clones on ${names.join(', ')}: remove those clones first`,
      );
    }
  }

  /**
   * A story map comes back only to a main board that is there to feed (design D5): live, without another story map, and
   * still holding every lane its columns feed.
   */
  private vetoBoardRestore(board: Board) {
    const mainId = board.storyMap?.mainBoardId;
    if (mainId === undefined || !deletedOf(board)) return;
    const main = this.boards.get(mainId)?.board;
    if (!main || deletedOf(main)) {
      throw new CommandError(
        'conflict',
        `story map "${board.id}" feeds board "${mainId}", which is deleted: restore it first`,
      );
    }
    const other = this.storyMapsOf(mainId).find((id) => id !== board.id);
    if (other !== undefined) {
      throw new CommandError('conflict', `board "${mainId}" has another story map now: "${other}"`);
    }
    const lanes = new Set(main.lanes.map((l) => l.id));
    const gone = Object.values(board.storyMap!.columns).filter((laneId) => !lanes.has(laneId));
    if (gone.length > 0) {
      throw new CommandError('conflict', `story map "${board.id}" feeds lanes board "${mainId}" no longer has`);
    }
  }

  /**
   * One of the server's own entries for a board (a release's `card.arrive`, an undone release's `card.depart`): built by
   * the server alone (`serverNote`), unchecked against the caller's role since no role may write it, and carrying the
   * releasing change's actor, principal and time.
   */
  private prepareEntry(
    state: BoardState,
    command: Command,
    actor: Actor,
    principal: Id | undefined,
    at: string,
  ): Prepared {
    const seq = state.board.version + 1;
    const result = applyCommand(state.board, command, {
      actor,
      now: at,
      newId: this.newId,
      cardTypes: this.cardTypes,
      boardTypes: this.types,
      serverNote: true,
      skipReactions: true,
      seq,
    });
    const board = { ...result.board, version: seq };
    const change: ChangeEntry = jsonCopy({
      seq,
      at,
      actor,
      checkInId: state.board.activeCheckIn?.id ?? null,
      command: result.resolved,
      inverse: result.inverse,
      cardIds: result.cardIds,
      principal,
      override: this.overrideOf(principal),
    });
    return { state, board, change };
  }

  /** Memory follows the log, and the clone index follows memory; what a resolved commit does for its board. */
  private adopt({ state, board, change, snapshot }: Prepared): Applied {
    // Advisory: the change is already committed, so a failing check costs only the warnings, never memory's sync.
    let added: LayoutProblem[] = [];
    try {
      added = newLayoutProblems(state.board, board);
    } catch (e) {
      console.error(`board "${board.id}": layout check failed`, e);
    }
    state.board = board;
    state.changes.push(change);
    this.reindex(board);
    // A deleted story map feeds nothing: its main board's lanes are free again, and it may get another (design D5).
    if (board.storyMap && isLifecycleCommand(change.command)) {
      if (deletedOf(board)) this.unindexStoryMap(board);
      else this.indexStoryMap(board);
    }
    const applied: Applied = { board: structuredClone(board), change: structuredClone(change) };
    if (snapshot) applied.summary = summarizeCheckIn(board, state.changes, snapshot.checkInId);
    if (added.length) applied.warnings = added.slice(0, MAX_WARNINGS);
    if (added.length > MAX_WARNINGS) applied.warnings_truncated = added.length;
    return applied;
  }

  private notify(state: BoardState, applied: Applied) {
    const boardId = applied.board.id;
    // Outside any canvas turn: a listener's timer or write is its own, not part of the turn that committed the change.
    this.canvasStore.outsideTurn(() => {
      for (const fn of [...state.listeners, ...[...this.everyBoard].map((f) => (a: Applied) => f(boardId, a))]) {
        try {
          fn(applied);
        } catch (e) {
          console.error(`board "${boardId}": subscriber failed`, e);
        }
      }
    });
  }

  /**
   * Every board that shows a card this change touched, with the clones that show it, in board id order. An id that is a
   * clone on this board, before or after the change, is not a card here, even when it reuses the id of a deleted card
   * that other boards still clone.
   */
  private hostsOf(owner: Prepared): Map<Id, Id[]> {
    const hosts = new Map<Id, Id[]>();
    const isClone = (id: Id) =>
      clonesOf(owner.state.board).some((k) => k.id === id) || clonesOf(owner.board).some((k) => k.id === id);
    for (const cardId of owner.change.cardIds) {
      const at = this.clonesOfCard(owner.board.id, cardId);
      if (at.length === 0 || isClone(cardId)) continue;
      for (const { boardId, cloneId } of at) {
        const ids = hosts.get(boardId) ?? [];
        if (!ids.includes(cloneId)) ids.push(cloneId);
        hosts.set(boardId, ids);
      }
    }
    return new Map([...hosts].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
  }

  private async applyNow(
    state: BoardState,
    command: Command,
    actor: Actor,
    opts: ApplyOptions,
  ): Promise<Applied | Rerouted> {
    const canvasId = canvasOf(state.board);
    // A move to another board and its undo touch several boards and the canvas: always the canvas queue's. What it
    // records is the server's to plan (Ruling F): a client that sends it is refused here, before anything is queued.
    const moveStep = moveStepOf(command);
    if (moveStep) {
      if ('moved' in moveStep) throw new CommandError('invalid', `${moveStep.type} is planned by the server`);
      // A batch holds a move only as the settle pass logged it, so only an undo or redo sends one (Ruling J); its other
      // steps are the settle pass's, worked out again on the new write. A fresh batch is refused as it always was.
      if (command.type === 'batch' && opts.undo !== true) {
        throw new CommandError('invalid', `${moveStep.type} cannot be part of a batch`);
      }
      return this.handOver(state, canvasId, `a ${moveStep.type}`, () => this.applyMove(state, moveStep, actor, opts));
    }
    // A restore puts a hidden board back on the canvas, in a free spot when its old one was taken meanwhile (§9): the
    // board's entry and the canvas placement are one commit, in the canvas queue.
    if (isBoardRestore(command)) {
      return this.handOver(state, canvasId, `a ${command.type}`, () => this.applyRestore(state, command, actor, opts));
    }
    // A release, its undo and a new column feed two boards: always the canvas queue's, before anything below can send
    // them to `applyAcross`, which can't resolve them.
    if (this.isLinkedWrite(state, command)) {
      return this.handOver(state, canvasId, `a ${command.type}`, () => this.applyLinked(state, command, actor, opts));
    }
    // While a rerouted write on this board still waits in the canvas queue, the board here lacks it, so a later write
    // that depends on it (a note added, then removed) would be checked against the wrong board, and one that doesn't
    // could land before it. Every write on the board goes the same way until none is in flight, unchecked here, since
    // `applyAcross` repeats every check. Inside a canvas turn the waiting writes were queued after this turn, so
    // applying in place keeps the order.
    await this.checkAccessUsers(command);
    const inFlight = this.reroutedBoards.has(state.board.id) && !this.canvasStore.inTurnOf(canvasId);
    const prepared = inFlight ? null : this.prepare(state, command, actor, opts);
    if (!prepared || this.hostsOf(prepared).size > 0) {
      return this.handOver(state, canvasId, 'a write on a cloned card', () =>
        this.applyAcross(state, command, actor, opts),
      );
    }
    await this.backend.commit(prepared.board.id, prepared.change, prepared.board, prepared.snapshot);
    // Resolved means committed: from here on memory follows the log.
    const applied = this.adopt(prepared);
    this.notify(state, applied);
    return applied;
  }

  /**
   * A `brainstorm.restore` (the canvas menu's, or an archive's undo), in its canvas's queue holding the board's. Checked
   * and prepared as any write on the board; the server adds a resolved `canvas.placeBoard` at `restoreSpot` (its old spot
   * while free, else the end of the unplaced row), carrying the restore's actor, principal and time, and both land in one
   * `commitMany`. The canvas entry is also what tells every client on the canvas that the board is back, since nobody is
   * subscribed to a hidden board. Replay of either log recomputes nothing.
   */
  private async applyRestore(state: BoardState, command: Command, actor: Actor, opts: ApplyOptions): Promise<Applied> {
    const release = await this.hold(state);
    try {
      await this.checkAccessUsers(command);
      if (command.type === 'board.restore') this.vetoBoardRestore(state.board);
      const prepared = this.prepare(state, command, actor, opts);
      const canvasId = canvasOf(state.board);
      const id = state.board.id;
      const spot = restoreSpot(this.canvasStore.get(canvasId), this.framesOnCanvas(canvasId, { also: id }), id);
      if (!spot) throw new Error(`internal: board "${id}" has no frame on canvas "${canvasId}"`);
      const place: CanvasCommand = {
        type: 'canvas.placeBoard',
        boardId: id,
        x: spot.x,
        y: spot.y,
        ...(spot.areaId ? { areaId: spot.areaId } : {}),
      };
      const canvasPrepared = this.canvasStore.prepareServerEntry(
        canvasId,
        place,
        actor,
        opts.principal,
        prepared.change.at,
        id,
      );
      await this.canvasStore.readyForCommit(canvasPrepared);
      await this.backend.commitMany([
        { kind: 'board', id, change: prepared.change, state: prepared.board },
        { kind: 'canvas', id: canvasId, change: canvasPrepared.change, state: canvasPrepared.doc },
      ]);
      // The board first, so a client that loads it on the placement finds it restored.
      const applied = this.adopt(prepared);
      const canvasApplied = this.canvasStore.adoptPrepared(canvasPrepared);
      this.notify(state, applied);
      this.canvasStore.notifyPrepared(canvasPrepared, canvasApplied);
      return applied;
    } finally {
      release();
    }
  }

  /**
   * Whoever a new board admin or named editor is must be an account, and not a viewer (R12): asked in the board's
   * queue turn, so access changes sent back to back keep their order. Users are never deleted, only disabled, so this
   * can't go stale. Malformed steps are left to the command, which says what is wrong with them.
   */
  private async checkAccessUsers(command: Command): Promise<void> {
    if (typeof command !== 'object' || command === null) return;
    const steps: unknown[] = command.type === 'batch' && Array.isArray(command.commands) ? command.commands : [command];
    for (const step of steps) {
      if (typeof step !== 'object' || step === null) continue;
      const { type, userId } = step as { type?: unknown; userId?: unknown };
      const noun = type === 'board.addAdmin' ? 'board admin' : type === 'board.addEditor' ? 'named editor' : null;
      if (noun === null || typeof userId !== 'string') continue;
      await checkListedUser(this.backend.accounts, userId, noun);
    }
  }

  private isLinkedWrite(state: BoardState, command: Command): boolean {
    return (
      boardTypeOf(state.board) === STORY_MAP_TYPE &&
      typeof command === 'object' &&
      command !== null &&
      LINKED_COMMANDS.includes(command.type)
    );
  }

  /**
   * Ends this board turn by queueing `run` on the canvas, synchronously and without awaiting it, and counts it so every
   * later write on the board follows it there. Never inside a canvas turn: it would wait on the turn it runs in.
   */
  private handOver(state: BoardState, canvasId: Id, what: string, run: () => Promise<Applied>): Rerouted {
    if (this.canvasStore.inTurnOf(canvasId)) {
      throw new Error(`internal: ${what} cannot be rerouted inside a canvas turn`);
    }
    const boardId = state.board.id;
    this.reroutedBoards.set(boardId, (this.reroutedBoards.get(boardId) ?? 0) + 1);
    // Synchronously, before this turn ends: the canvas queue then takes rerouted writes in board queue order. Never
    // awaited here, since the canvas turn waits for this board's queue.
    const rerouted = this.canvasStore.withCanvas(canvasId, run).finally(() => {
      const left = (this.reroutedBoards.get(boardId) ?? 1) - 1;
      if (left > 0) this.reroutedBoards.set(boardId, left);
      else this.reroutedBoards.delete(boardId);
    });
    rerouted.catch(() => {}); // apply awaits it; this only keeps a rejection that lands first from going unhandled
    return { rerouted };
  }

  /**
   * A release, its undo or a new column of a story map, in its canvas's queue. It holds the story map's queue, then its
   * main board's (the order every holder of two queues keeps; all of them run inside this one canvas queue). A release
   * and an undo are planned from both boards and both logs as they are now, then committed as one `commitMany` of the
   * story map's entry and the main board's, adopted for both boards before either is notified: the owner's side first on
   * a release, the story map first on an undo, so no client draws clones whose cards it hasn't been told of. A column
   * writes the story map alone, but reads the main board's lanes while holding its queue, so a lane deletion can't slip
   * between the check and the commit. Nothing a client sent but the card ids of a redo and the seq of an undo is used.
   */
  private async applyLinked(map: BoardState, command: Command, actor: Actor, opts: ApplyOptions): Promise<Applied> {
    const releases: (() => void)[] = [];
    try {
      releases.push(await this.hold(map));
      const mainId = map.board.storyMap?.mainBoardId;
      const main = mainId === undefined ? undefined : this.boards.get(mainId);
      if (!main) throw new CommandError('not_found', `board "${String(mainId)}" not found`);
      releases.push(await this.hold(main));
      const cmd = jsonCopy(command);
      // The role is asked again here, against both boards as they are now, before anything is planned.
      opts.check?.(map.board, cmd, actor);
      if (cmd.type === 'storyMap.addColumn') {
        const prepared = this.prepare(map, cmd, actor, opts, {
          linkedLanes: () => main.board.lanes.map((l) => l.id),
        });
        await this.backend.commit(prepared.board.id, prepared.change, prepared.board, prepared.snapshot);
        const applied = this.adopt(prepared);
        this.notify(map, applied);
        return applied;
      }
      const at = this.now();
      let pair: { map: Prepared; main: Prepared; ownerFirst: boolean };
      let repoints: Prepared[] = [];
      if (cmd.type === 'storyMap.release') {
        if ((cmd as { items?: unknown }).items !== undefined) {
          throw new CommandError('invalid', 'a release is resolved by the server');
        }
        pair = await this.planRelease(map, main, cmd, actor, opts, at);
        repoints = await this.followRelease(map, main, pair, releases, actor, opts, at);
      } else {
        pair = this.planUnrelease(map, main, cmd, actor, opts, at);
      }
      await this.backend.commitMany(
        [pair.map, pair.main, ...repoints].map((p) => ({
          kind: 'board',
          id: p.board.id,
          change: p.change,
          state: p.board,
        })),
      );
      const mapApplied = this.adopt(pair.map);
      const mainApplied = this.adopt(pair.main);
      const hostsApplied = repoints.map((p) => ({ state: p.state, applied: this.adopt(p) }));
      if (pair.ownerFirst) {
        // Main first, then the hosts whose clones now show its cards, then the story map.
        this.notify(main, mainApplied);
        for (const h of hostsApplied) this.notify(h.state, h.applied);
        this.notify(map, mapApplied);
      } else {
        this.notify(map, mapApplied);
        this.notify(main, mainApplied);
      }
      return mapApplied;
    } finally {
      for (const release of releases.reverse()) release();
    }
  }

  /**
   * A move of cards to another board of the canvas (`card.moveToBoard`) or its undo (`card.moveBack`), in the canvas
   * queue. It holds the queues of the source, the target and every board that shows a moved card as a clone, in id
   * order (then any host that gained a clone meanwhile, until none is missing), asks the role again with the target
   * named, then plans from the boards, their logs and the canvas links as they are now (`planMove`, `planUnmove`). Every
   * planned entry is the server's (`serverNote`), all at one time and as the caller: the source's move or undo (checked
   * as the caller's write, and settled), the target's `card.arrive` or `card.depart`, a `clone.repoint` per third host
   * and the canvas's `link.rehome`, committed as one `commitMany`. Memory follows for every board and the canvas before
   * any listener runs; the target is told first on a move and the source first on an undo, so no client draws a clone or
   * link whose card it hasn't been told of. Of what the client sent only a move's target and places and an undo's seq
   * are used: the record (`moved`) is built here, and for an undo read from the logged move.
   */
  private async applyMove(source: BoardState, step: MoveStep, actor: Actor, opts: ApplyOptions): Promise<Applied> {
    const canvasId = canvasOf(source.board);
    const releases: (() => void)[] = [];
    const held = new Map<Id, BoardState>();
    try {
      const logged = step.type === 'card.moveBack' ? this.loggedMove(source, step.moveSeq) : null;
      const targetId = step.type === 'card.moveToBoard' ? step.to : logged?.move.to;
      const onCanvas = (id: unknown): BoardState | undefined => {
        const state = typeof id === 'string' ? this.boards.get(id) : undefined;
        return state && canvasOf(state.board) === canvasId ? state : undefined;
      };
      // The cards a host may show: on the source before a move, on the target before its undo.
      const ownerId = step.type === 'card.moveToBoard' ? source.board.id : targetId;
      const movingIds = (): Id[] =>
        step.type === 'card.moveToBoard'
          ? (Array.isArray(step.places) ? step.places : []).flatMap((p) =>
              typeof p?.cardId === 'string' ? [p.cardId] : [],
            )
          : (logged?.move.moved?.cards ?? []).map((c) => c.id);
      const missing = (): Id[] => {
        const ids = new Set<Id>([source.board.id]);
        if (onCanvas(targetId)) ids.add(targetId as Id);
        if (typeof ownerId === 'string') {
          for (const cardId of movingIds()) {
            for (const at of this.clonesOfCard(ownerId, cardId)) if (onCanvas(at.boardId)) ids.add(at.boardId);
          }
        }
        return [...ids].filter((id) => !held.has(id)).sort();
      };
      // Every queue taken here is of this canvas, and this is its only turn running: in id order, then any host that
      // came to show a moved card while we waited, until none is missing. Id order holds per round only; a later round
      // may take a lower id after higher ones, which can't deadlock: only one turn per canvas holds several board
      // queues, and a board turn awaits no other queue (`CanvasStore.withCanvas`).
      for (let ids = missing(); ids.length > 0; ids = missing()) {
        for (const id of ids) {
          const state = this.state(id);
          releases.push(await this.hold(state));
          held.set(id, state);
        }
      }

      // The role first, against the boards as they are now, with the target named.
      const cmd = jsonCopy(step);
      opts.check?.(source.board, cmd, actor, typeof targetId === 'string' ? targetId : undefined);
      if (cmd.type === 'card.moveBack' && !logged) {
        throw new CommandError('conflict', undoMoveRefusal('no move at that change'));
      }
      const target = onCanvas(targetId);
      if (!target) throw new CommandError('not_found', `board "${String(targetId)}" not found`);
      if (target === source) throw new CommandError('invalid', 'card.moveToBoard needs another board as its target');

      const heldOrThrow = (id: Id): BoardState => {
        const state = held.get(id);
        if (!state) throw new Error(`internal: a move planned a write on board "${id}", whose queue it doesn't hold`);
        return state;
      };
      const at = this.now();
      const stampOf = { by: structuredClone(actor), at };
      const hosts = [...held.values()].filter((s) => s !== source && s !== target).map((s) => s.board);
      const links = this.canvasStore.get(canvasId).links;
      const sourceSeq = source.board.version + 1;
      const targetSeq = target.board.version + 1;
      let sourceCommand: Command;
      let targetCommand: Command;
      let repoints: { boardId: Id; command: Command }[];
      let rehome: CanvasCommand | null;
      let undoRestores: Command[] = [];
      if (cmd.type === 'card.moveToBoard') {
        const plan = planMove({
          source: source.board,
          target: target.board,
          places: cmd.places,
          links,
          hosts,
          sourceSeq,
          targetSeq,
          actor: stampOf,
          newId: this.newId,
          registry: this.types,
        });
        if ('refused' in plan) throw new CommandError('invalid', plan.refused);
        ({ move: sourceCommand, arrive: targetCommand, repoints, rehome } = plan);
      } else {
        const { entry, move } = logged!;
        const toSeq = move.moved!.toSeq;
        const arrival = target.changes.find((e) => e.seq === toSeq);
        if (!arrival) {
          throw new CommandError('conflict', undoMoveRefusal(`its arrival is not in the log of ${target.board.title}`));
        }
        const rehomed = this.canvasStore
          .peekChanges(canvasId)
          .find(
            (e) =>
              e.command.type === 'link.rehome' &&
              e.command.from.boardId === source.board.id &&
              e.command.from.seq === entry.seq,
          );
        const plan = planUnmove({
          source: source.board,
          target: target.board,
          moveEntry: { ...entry, command: move },
          arrival,
          rehome: rehomed?.command ?? null,
          targetChanges: target.changes.filter((e) => e.seq > toSeq),
          links,
          hosts,
          sourceSeq,
          targetSeq,
          actor: stampOf,
          registry: this.types,
        });
        if ('refused' in plan) throw new CommandError('conflict', plan.refused);
        ({ unmove: sourceCommand, depart: targetCommand, repoints, rehome } = plan);
        // A send's undo is its logged inverse (R11): the cards back, then the proposals its prunes took apart, read from
        // the log, never from the client, and only those no one decided on since (`sendRestores`), so the settle pass
        // has nothing to add and the entry keeps the shape a replay accepts. Any other step of a logged inverse is the
        // settle pass's, worked out again on this write.
        undoRestores = sendRestores(source.board, entry.command, entry.inverse);
        if (undoRestores.length > 0) sourceCommand = { type: 'batch', commands: [sourceCommand, ...undoRestores] };
      }

      const sourcePrepared = this.prepare(source, sourceCommand, actor, opts, {
        note: true,
        at,
        other: target.board.id,
        ...(undoRestores.length > 0 ? { sendRestores: undoRestores } : {}),
      });
      const targetPrepared = this.prepareEntry(target, targetCommand, actor, opts.principal, at);
      const hostPrepared = repoints.map((r) =>
        this.prepareEntry(heldOrThrow(r.boardId), r.command, actor, opts.principal, at),
      );
      const canvasPrepared: PreparedCanvas | null = rehome
        ? this.canvasStore.prepareServerEntry(canvasId, rehome, actor, opts.principal, at)
        : null;
      if (sourcePrepared.change.seq !== sourceSeq || targetPrepared.change.seq !== targetSeq) {
        throw new Error('internal: a board moved while a move was planned');
      }
      const boards = [sourcePrepared, targetPrepared, ...hostPrepared];
      const writes: DocWrite[] = boards.map((p) => ({
        kind: 'board',
        id: p.board.id,
        change: p.change,
        state: p.board,
        ...(p.snapshot ? { snapshot: p.snapshot } : {}),
      }));
      if (canvasPrepared) {
        // The virtual default canvas is stored first; should the commit fail, the empty doc stays, which is harmless.
        await this.canvasStore.readyForCommit(canvasPrepared);
        writes.push({ kind: 'canvas', id: canvasId, change: canvasPrepared.change, state: canvasPrepared.doc });
      }
      await this.backend.commitMany(writes);

      // Resolved means committed: memory follows for every board and the canvas before anyone is told.
      const told = boards.map((p) => ({ state: p.state, applied: this.adopt(p) }));
      const canvasApplied = canvasPrepared ? this.canvasStore.adoptPrepared(canvasPrepared) : null;
      const [own, other, ...third] = told;
      const [first, last] = cmd.type === 'card.moveToBoard' ? [other!, own!] : [own!, other!];
      this.notify(first.state, first.applied);
      for (const t of third) this.notify(t.state, t.applied);
      if (canvasPrepared && canvasApplied) this.canvasStore.notifyPrepared(canvasPrepared, canvasApplied);
      this.notify(last.state, last.applied);
      return own!.applied;
    } finally {
      for (const release of releases.reverse()) release();
    }
  }

  /** The story map's resolved release and the main board's arrival, both prepared at the same seq and time. */
  private async planRelease(
    map: BoardState,
    main: BoardState,
    cmd: Command,
    actor: Actor,
    opts: ApplyOptions,
    at: string,
  ) {
    const people = new Map<Id, Person>();
    for (const id of userIdsWritingOn(map.board)) {
      const user = await this.backend.accounts.getUser(id);
      // The login record when there is one; otherwise the story map's own entry (a signed-in user can't plant one:
      // `checkRosterEdit`), so a deleted account never blocks a release.
      const person = user ? personOf(user) : map.board.people.find((p) => p.id === id);
      if (person) people.set(id, person);
    }
    // An id main can't give a released card (design F3): a card or clone it holds, a card other boards still clone, and
    // one its log names, except this story map's own arrivals and departures (a redo brings the same ids back).
    const held = new Set<Id>([...main.board.cards.map((c) => c.id), ...clonesOf(main.board).map((k) => k.id)]);
    const named = new Set<Id>();
    for (const c of main.changes) {
      const own =
        (c.command.type === 'card.arrive' && c.command.from.boardId === map.board.id) ||
        (c.command.type === 'card.depart' && c.command.to.boardId === map.board.id);
      if (!own) for (const id of c.cardIds) named.add(id);
    }
    const taken = (id: Id) => held.has(id) || named.has(id) || this.clonesOfCard(main.board.id, id).length > 0;
    const planned = planRelease(
      map.board,
      main.board,
      cmd as { cardIds?: Id[] },
      {
        now: at,
        actor,
        newId: this.newId,
        registry: this.types,
        seq: map.board.version + 1,
        personFor: (id) => people.get(id),
      },
      taken,
    );
    return this.pair(map, main, planned.release, planned.arrive, actor, opts, at, true);
  }

  /**
   * The link follows the card (brainstorm §8): every board that shows a released story as a clone (a brainstorm board
   * the card was sent from) gets one `clone.repoint` at the card's new home on main, the server's entry at the release's
   * time and as its caller, committed with the release. Their queues are taken after the story map's and main's, in id
   * order, then any host that came to show a released card while we waited, until none is missing (as `applyMove`
   * does); `releases` gets each one to let go. The plan needs no host, so it stands while we wait: the story map and
   * main stay held. A host that dropped its clones meanwhile gets nothing.
   */
  private async followRelease(
    map: BoardState,
    main: BoardState,
    pair: { map: Prepared; main: Prepared },
    releases: (() => void)[],
    actor: Actor,
    opts: ApplyOptions,
    at: string,
  ): Promise<Prepared[]> {
    const canvasId = canvasOf(map.board);
    const release = pair.map.change.command as Extract<Command, { type: 'storyMap.release' }>;
    const mainCardOf = new Map((release.items ?? []).map((i) => [i.id, i.mainCardId]));
    const held = new Map<Id, BoardState>();
    const missing = (): Id[] => {
      const ids = new Set<Id>();
      for (const cardId of mainCardOf.keys()) {
        for (const { boardId } of this.clonesOfCard(map.board.id, cardId)) {
          const host = this.boards.get(boardId);
          if (host && canvasOf(host.board) === canvasId && host !== map && host !== main) ids.add(boardId);
        }
      }
      return [...ids].filter((id) => !held.has(id)).sort();
    };
    for (let ids = missing(); ids.length > 0; ids = missing()) {
      for (const id of ids) {
        const state = this.state(id);
        releases.push(await this.hold(state));
        held.set(id, state);
      }
    }
    const repoints: Prepared[] = [];
    for (const host of held.values()) {
      const clones = clonesOf(host.board).filter((k) => k.of.boardId === map.board.id && mainCardOf.has(k.of.cardId));
      if (clones.length === 0) continue;
      const repoint: Command = {
        type: 'clone.repoint',
        from: { boardId: main.board.id, seq: pair.main.change.seq },
        clones: clones.map((k) => ({
          cloneId: k.id,
          of: { boardId: main.board.id, cardId: mainCardOf.get(k.of.cardId)! },
        })),
      };
      repoints.push(this.prepareEntry(host, repoint, actor, opts.principal, at));
    }
    return repoints;
  }

  private planUnrelease(map: BoardState, main: BoardState, cmd: Command, actor: Actor, opts: ApplyOptions, at: string) {
    const canvasId = canvasOf(map.board);
    const planned = planUnrelease(
      map.changes,
      main.changes,
      map.board,
      main.board,
      (cmd as { releaseSeq: number }).releaseSeq,
      {
        clonesOf: (r) => this.clonesOfCard(r.boardId, r.cardId),
        linksNaming: (r) => this.canvasStore.linksNaming(canvasId, r),
        boardTitle: (id) => this.boards.get(id)?.board.title ?? id,
        boardType: (id) => {
          const board = this.boards.get(id)?.board;
          return board ? boardTypeOf(board) : undefined;
        },
      },
      map.board.version + 1,
      actor,
    );
    return this.pair(map, main, planned.unrelease, planned.depart, actor, opts, at, false);
  }

  /** Both entries of a release or its undo: the story map's checked as the caller's write, the main board's the server's. */
  private pair(
    map: BoardState,
    main: BoardState,
    mapCommand: Command,
    mainCommand: Command,
    actor: Actor,
    opts: ApplyOptions,
    at: string,
    ownerFirst: boolean,
  ) {
    const mapPrepared = this.prepare(map, mapCommand, actor, opts, { note: true, at });
    const mainPrepared = this.prepareEntry(main, mainCommand, actor, opts.principal, at);
    if (mapCommand.type === 'storyMap.release' && mainPrepared.change.seq !== mapCommand.mainSeq) {
      throw new Error('internal: the main board moved while a release was planned');
    }
    return { map: mapPrepared, main: mainPrepared, ownerFirst };
  }

  /**
   * A write on a cloned card, in its canvas's queue: it holds the owner's queue and each host's, applies the command
   * again on the board as it is now (every check repeated), and commits the owner change with one `clone.noted` per
   * host that still shows a touched card as one `commitMany`. Memory and the index follow for every board before any
   * listener runs.
   */
  private async applyAcross(owner: BoardState, command: Command, actor: Actor, opts: ApplyOptions): Promise<Applied> {
    const releases: (() => void)[] = [];
    try {
      releases.push(await this.hold(owner));
      const prepared = this.prepare(owner, command, actor, opts);
      const held = new Map<Id, BoardState>();
      for (const hostId of this.hostsOf(prepared).keys()) {
        const host = this.state(hostId);
        releases.push(await this.hold(host));
        held.set(hostId, host);
      }
      // Hosts may have dropped their clones while we waited; one that gained a clone meanwhile misses this entry.
      const notes: Prepared[] = [];
      for (const [hostId, cloneIds] of this.hostsOf(prepared)) {
        const host = held.get(hostId);
        if (host) notes.push(this.prepareNote(host, prepared, cloneIds));
      }
      const writes: DocWrite[] = [prepared, ...notes].map((p) => ({
        kind: 'board',
        id: p.board.id,
        change: p.change,
        state: p.board,
        ...(p.snapshot ? { snapshot: p.snapshot } : {}),
      }));
      await this.backend.commitMany(writes);
      const applied = [prepared, ...notes].map((p) => ({ state: p.state, applied: this.adopt(p) }));
      for (const { state, applied: a } of applied) this.notify(state, a);
      return applied[0]!.applied;
    } finally {
      for (const release of releases.reverse()) release();
    }
  }

  /**
   * Takes a board's queue until the returned function is called: the gate is chained synchronously, so every turn
   * queued later waits behind it. Callers release in a `finally`.
   */
  private async hold(state: BoardState): Promise<() => void> {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = state.queue;
    state.queue = previous.then(() => gate);
    await previous;
    return release;
  }

  private indexStoryMap(board: Board) {
    const mainId = board.storyMap?.mainBoardId;
    if (mainId === undefined) return;
    const maps = this.storyMaps.get(mainId) ?? [];
    if (!maps.includes(board.id)) this.storyMaps.set(mainId, [...maps, board.id].sort());
  }

  private unindexStoryMap(board: Board) {
    const mainId = board.storyMap?.mainBoardId;
    if (mainId === undefined) return;
    const rest = (this.storyMaps.get(mainId) ?? []).filter((id) => id !== board.id);
    if (rest.length) this.storyMaps.set(mainId, rest);
    else this.storyMaps.delete(mainId);
  }

  /** Brings the clone index in line with this host board's clones; most commits change nothing here. */
  private reindex(board: Board) {
    const now = clonesOf(board).map((k) => ({
      key: cardKey(k.of.boardId, k.of.cardId),
      at: { boardId: board.id, cloneId: k.id },
    }));
    const was = this.clonesOnHost.get(board.id) ?? [];
    if (
      now.length === was.length &&
      now.every((n, i) => n.key === was[i]!.key && n.at.cloneId === was[i]!.at.cloneId)
    ) {
      return;
    }
    for (const { key, at } of was) {
      const rest = (this.clonedCards.get(key) ?? []).filter(
        (x) => !(x.boardId === at.boardId && x.cloneId === at.cloneId),
      );
      if (rest.length) this.clonedCards.set(key, rest);
      else this.clonedCards.delete(key);
    }
    for (const { key, at } of now) {
      const all = [...(this.clonedCards.get(key) ?? []), at].sort((x, y) =>
        x.boardId < y.boardId
          ? -1
          : x.boardId > y.boardId
            ? 1
            : x.cloneId < y.cloneId
              ? -1
              : x.cloneId > y.cloneId
                ? 1
                : 0,
      );
      this.clonedCards.set(key, all);
    }
    if (now.length) this.clonesOnHost.set(board.id, now);
    else this.clonesOnHost.delete(board.id);
  }
}

/** The signed-in users (`u-` ids) that wrote on this board's cards or their notes, or acted for someone who did. */
function userIdsWritingOn(board: Board): Id[] {
  const ids = new Set<Id>();
  const add = (a: Actor) => {
    const id = a.kind === 'person' ? a.personId : a.initiative === 'request' ? a.onBehalfOf : undefined;
    if (id?.startsWith(USER_ID_PREFIX)) ids.add(id);
  };
  for (const card of board.cards as Card[]) {
    add(card.createdBy.by);
    for (const note of card.notes) add(note.by);
  }
  return [...ids];
}

function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Every check-in id (lowercased: file systems may fold case) this board's log has seen, as an entry's `checkInId` or a resolved `checkIn.start` id. */
function usedCheckInIds(changes: ChangeEntry[]): Set<Id> {
  const ids = new Set<Id>();
  for (const e of changes) {
    if (e.checkInId) ids.add(e.checkInId.toLowerCase());
    if (e.command.type === 'checkIn.start' && e.command.id) ids.add(e.command.id.toLowerCase());
  }
  return ids;
}

/** What `checkRestore` found in the log for a write's undo payloads. */
interface RestoreCheck {
  /** The clone restores that matched, for `ApplyContext.verifiedRestore`. */
  verified: Command[];
  /** The logged steps a restore reverses whose own need is above `write` (a reject): the undo needs it too. */
  reversed: Command[];
}

/**
 * Restores carry provenance (who created a card or wrote a note, who achieved a goal), so they are accepted only as
 * the exact inverse of the latest recorded deletion of that object, and only once. A brainstorm board's undo payloads
 * carry a whole proposal or theme and are held to the same rule (`checkBrainstormStep`). A batch is checked command by
 * command, against the log with recorded batches taken apart the same way.
 */
function checkRestore(changes: ChangeEntry[], cmd: Command, sendRestores: readonly Command[]): RestoreCheck {
  const found: RestoreCheck = { verified: [], reversed: [] };
  // A send undo's restores (R12) are its own logged inverse's, each used once; they skip the latest-removal match.
  const fromSend = [...sendRestores];
  let logged: Step[] | undefined; // the log taken apart, only when a restore needs it
  const steps = (earlier: Step[]) => {
    logged ??= changes.flatMap(loggedSteps);
    return [...logged, ...earlier];
  };
  if (cmd.type !== 'batch') {
    checkStep(steps, [], cmd, found);
    return found;
  }
  if (!Array.isArray(cmd.commands)) return found; // malformed: applyCommand refuses it
  const earlier: Step[] = [];
  for (const inner of cmd.commands) {
    if (typeof inner !== 'object' || inner === null) {
      throw new CommandError('invalid', 'batch commands must be objects');
    }
    if (inner.type === 'batch') continue; // nested: applyCommand refuses it
    const i = fromSend.findIndex((r) => isDeepStrictEqual(r, inner));
    if (i >= 0) fromSend.splice(i, 1);
    else checkStep(steps, earlier, inner, found);
    // Earlier commands of the same batch count too: a restore is used up, and a deletion's inverse is not known yet.
    earlier.push({ command: inner, inverse: null });
  }
  return found;
}

function checkStep(steps: (earlier: Step[]) => Step[], earlier: Step[], cmd: Command, found: RestoreCheck) {
  if (BRAINSTORM_UNDOS.includes(cmd.type) || isArchiveUndo(cmd)) {
    checkBrainstormStep(steps(earlier), cmd, found);
    return;
  }
  let isDeletion: (c: Command) => boolean;
  let isRestore: (c: Command) => boolean;
  if (cmd.type === 'card.restore') {
    const id = cmd.card?.id;
    isDeletion = (c) => c.type === 'card.delete' && c.cardId === id;
    isRestore = (c) => c.type === 'card.restore' && c.card?.id === id;
  } else if (cmd.type === 'note.restore') {
    const { cardId } = cmd;
    const id = cmd.note?.id;
    isDeletion = (c) => c.type === 'note.remove' && c.cardId === cardId && c.noteId === id;
    isRestore = (c) => c.type === 'note.restore' && c.cardId === cardId && c.note?.id === id;
  } else if (cmd.type === 'clone.restore') {
    const id = cmd.clone?.id;
    isDeletion = (c) => c.type === 'clone.remove' && c.cloneId === id;
    isRestore = (c) => c.type === 'clone.restore' && c.clone?.id === id;
  } else if (cmd.type === 'valueCard.add' && cmd.valueCard?.achieved) {
    const { laneId } = cmd;
    const id = cmd.valueCard.id;
    isDeletion = (c) => c.type === 'valueCard.remove' && c.laneId === laneId && c.valueCardId === id;
    isRestore = (c) => c.type === 'valueCard.add' && c.laneId === laneId && c.valueCard?.id === id;
  } else {
    return;
  }
  const all = steps(earlier);
  for (let i = all.length - 1; i >= 0; i--) {
    const step = all[i]!;
    if (isRestore(step.command)) break; // the latest deletion was already restored
    if (isDeletion(step.command)) {
      if (isDeepStrictEqual(step.inverse, cmd)) {
        if (cmd.type === 'clone.restore') found.verified.push(cmd);
        return;
      }
      break;
    }
  }
  throw new CommandError('conflict', RESTORE_MISMATCH);
}

const BRAINSTORM_UNDOS: readonly Command['type'][] = [
  'brainstorm.restoreProposal',
  'brainstorm.unaccept',
  'brainstorm.regather',
];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A restore carrying proposals or moves: the undo of an archive. A bare restore only lifts the archive. */
const isArchiveUndo = (c: Command): boolean =>
  c.type === 'brainstorm.restore' && (c.proposals !== undefined || c.moves !== undefined);

/** The steps whose logged inverse is a `restoreProposal`: a restore over a pending proposal is undone by another. */
const PROPOSAL_REMOVALS: readonly Command['type'][] = [
  'brainstorm.withdraw',
  'brainstorm.reject',
  'brainstorm.prune',
  'brainstorm.restoreProposal',
];

/** The proposal a removal or restore names, if any. */
const proposalIdOf = (c: Command): unknown =>
  c.type === 'brainstorm.restoreProposal'
    ? isRecord(c.proposal)
      ? c.proposal.id
      : undefined
    : c.type === 'brainstorm.withdraw' || c.type === 'brainstorm.reject' || c.type === 'brainstorm.prune'
      ? c.proposalId
      : undefined;

/** The theme a break open or regather names, if any. */
const themeIdOf = (c: Command): unknown =>
  c.type === 'brainstorm.breakOpen'
    ? c.themeId
    : c.type === 'brainstorm.regather' && isRecord(c.theme)
      ? c.theme.id
      : undefined;

/**
 * A brainstorm board's undo payloads must deep-equal the logged inverse of the latest step they may reverse, so a client
 * can't add members to a proposal, rewrite a theme, or bring back twice what was removed once:
 * - `restoreProposal`: the latest withdraw, reject, prune or restore of the proposal (a restore over a pending proposal
 *   logs another as its inverse: the redo of a prune). A propose, accept or unaccept in between doesn't count, so the
 *   undo of a prune still lands after an accept was undone. Reversing a reject needs the reject's own need.
 * - `unaccept`: the latest accept or unaccept of the theme (a break open and its regather in between don't count).
 * - `regather`: the latest break open or regather of the theme.
 * - `restore` carrying proposals or moves (an archive's undo): the latest archive or restore of the board.
 * Once one has been applied, it is the latest step, and its inverse is not a copy of itself: a second send is refused.
 */
function checkBrainstormStep(all: Step[], cmd: Command, found: RestoreCheck) {
  let named: (c: Command) => boolean;
  if (cmd.type === 'brainstorm.restoreProposal') {
    const id = proposalIdOf(cmd);
    named = (c) => id !== undefined && PROPOSAL_REMOVALS.includes(c.type) && proposalIdOf(c) === id;
  } else if (cmd.type === 'brainstorm.unaccept') {
    const id = cmd.themeId;
    named = (c) => (c.type === 'brainstorm.accept' || c.type === 'brainstorm.unaccept') && c.themeId === id;
  } else if (cmd.type === 'brainstorm.restore') {
    named = (c) => c.type === 'brainstorm.archive' || c.type === 'brainstorm.restore';
  } else {
    const id = themeIdOf(cmd);
    named = (c) => id !== undefined && themeIdOf(c) === id;
  }
  const latest = all.findLast((s) => named(s.command));
  if (!latest || !isDeepStrictEqual(latest.inverse, cmd)) throw new CommandError('conflict', RESTORE_MISMATCH);
  if (latest.command.type === 'brainstorm.reject') found.reversed.push(latest.command);
}

/** A board's `brainstorm.restore`, always sent alone: a new batch holding one is refused (`NOT_BATCHABLE_NEW`, R14). */
const isBoardRestore = (c: Command): boolean =>
  typeof c === 'object' &&
  c !== null &&
  ((c as { type?: unknown }).type === 'brainstorm.restore' || (c as { type?: unknown }).type === 'board.restore');
