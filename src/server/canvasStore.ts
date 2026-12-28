import { AsyncLocalStorage } from 'node:async_hooks';
import type { User } from '../shared/accounts';
import type { BoardTypeId } from '../shared/boardTypes/api';
import {
  applyCanvasCommand,
  besideBoard,
  boardSpotAt,
  CANVAS_ID,
  type CanvasChangeEntry,
  type CanvasCommand,
  type CanvasDoc,
  type CanvasSummary,
  createCanvasDoc,
  DEFAULT_CANVAS_ID,
  DEFAULT_CANVAS_NAME,
  type LoggedBy,
  placementOf,
  validateCanvasDoc,
} from '../shared/canvas';
import { CommandError } from '../shared/commands';
import { frameRectOf } from '../shared/framePlacement';
import type { CanvasLink, CardRef } from '../shared/links';
import { STORY_MAP_TYPE } from '../shared/storyMap';
import type { BoardTemplate } from '../shared/templates/model';
import type { Actor, Board, Id } from '../shared/types';
import type { View } from '../shared/views';
import { checkListedUser } from './accessUsers';
import type { Authorize } from './auth/authorize';
import type { LoadedCanvas, StorageBackend } from './storage/backend';
import type { BoardStore } from './store';

/** The later of two ISO times, either of which may be missing. */
const latest = (a: string | undefined, b: string | null): string | null => {
  if (a === undefined) return b;
  return b !== null && b > a ? b : a;
};

/** What creating a board will touch, for the role checks: for a story map, its main board. */
export interface CreationTarget {
  mainBoardId?: Id;
}

export interface CanvasApplied {
  doc: CanvasDoc;
  change: CanvasChangeEntry;
}
export interface CanvasApplyOptions {
  /** The signed-in user whose login made this write. */
  principal?: Id;
  /** Refuses the command by throwing; runs in the canvas's queue after the accounts check, so it sees the doc the command will apply to. */
  check?: (doc: CanvasDoc, command: CanvasCommand, actor: Actor) => void;
  /** An undo or redo, as the REST route was told (never MCP): it may restore a removed view's `createdBy`. */
  undo?: boolean;
  /** The migrations' own writes, never a request's: they may add views with dotted (migrated) ids and retire legacy groups. */
  migration?: boolean;
  /**
   * Whether the person asking may write on a board of this canvas, asked in the queue turn (a new link's state follows
   * it); absent means every board, as for the server's own writes.
   */
  mayWrite?: (canvasId: Id, boardId: Id) => boolean;
}

/**
 * How a canvas write under login reaches the store: on record as this user's, checked by the guard in its turn, and
 * with the user's roles of that turn deciding whether a new link needs the other board's consent.
 */
export const loginCanvasWrite = (
  authorize: Pick<Authorize, 'canvasCommand' | 'may'>,
  user: User,
): CanvasApplyOptions => ({
  principal: user.id,
  check: (doc, command) => authorize.canvasCommand(user, doc, command),
  mayWrite: (canvasId, boardId) => authorize.may(user, { canvasId, boardId }, 'write'),
});

/** A canvas's next change, built and checked but not yet committed; only the canvas store reads its state. */
export interface PreparedCanvas {
  readonly state: CanvasState;
  doc: CanvasDoc;
  change: CanvasChangeEntry;
}

interface CanvasState {
  doc: CanvasDoc;
  changes: CanvasChangeEntry[];
  /** False for the default canvas until its first write: it is virtual, so opening old data never writes. */
  stored: boolean;
  queue: Promise<unknown>;
  listeners: Set<(a: CanvasApplied) => void>;
}

/**
 * Canvas docs and their change logs, mirroring `BoardStore`: one write queue, version and log per canvas, so canvas
 * edits never wait on or rewrite a board. Built by `BoardStore.open`, which owns the boards a canvas counts.
 */
export class CanvasStore {
  private readonly canvases = new Map<Id, CanvasState>();
  /** The canvas whose queue turn the running code is in, so a reroute asked from inside one can fail loudly. */
  private readonly turns = new AsyncLocalStorage<Id>();

  private constructor(
    private readonly backend: StorageBackend,
    private readonly boards: BoardStore,
    private readonly now: () => string,
  ) {}

  static async open(backend: StorageBackend, boards: BoardStore, now: () => string): Promise<CanvasStore> {
    const store = new CanvasStore(backend, boards, now);
    const loaded: LoadedCanvas[] = await backend.openCanvases();
    for (const { doc, changes } of loaded) {
      store.canvases.set(doc.id, { doc, changes, stored: true, queue: Promise.resolve(), listeners: new Set() });
    }
    if (!store.canvases.has(DEFAULT_CANVAS_ID)) {
      store.canvases.set(DEFAULT_CANVAS_ID, {
        doc: createCanvasDoc(DEFAULT_CANVAS_ID, DEFAULT_CANVAS_NAME, '', null),
        changes: [],
        stored: false,
        queue: Promise.resolve(),
        listeners: new Set(),
      });
    }
    return store;
  }

  /** Whether storage holds this canvas, deleted or not (a board may still be on a tombstone). */
  holds(canvasId: Id): boolean {
    return this.canvases.has(canvasId);
  }

  /** Waits for queued writes. */
  async idle(): Promise<void> {
    await Promise.all([...this.canvases.values()].map((s) => s.queue));
  }

  /** Without deleted canvases, ordered by id; the default canvas is always there. */
  list(): CanvasSummary[] {
    return [...this.canvases.values()]
      .filter((s) => !s.doc.deleted)
      .map(({ doc }) => ({
        id: doc.id,
        name: doc.name,
        description: doc.description,
        version: doc.version,
        boards: this.boards.countOnCanvas(doc.id),
        changedAt: latest(this.canvases.get(doc.id)!.changes.at(-1)?.at, this.boards.lastChangeOn(doc.id)),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  get(canvasId: Id): CanvasDoc {
    return structuredClone(this.live(canvasId).doc);
  }

  has(canvasId: Id): boolean {
    const state = this.canvases.get(canvasId);
    return state !== undefined && !state.doc.deleted;
  }

  /**
   * A taken id is a conflict, deleted canvases included: their ids stay reserved so a restore can't collide. `admin`
   * (the signed-in creator) is its only canvas admin from the start (R17); `admins` (the demo seed, Ruling F-e) are its
   * admins from the start instead.
   */
  async create(
    id: Id,
    name: string,
    description: string,
    actor: Actor,
    opts: { admin?: Id; admins?: readonly Id[] } = {},
  ): Promise<CanvasDoc> {
    this.boards.checkOpen();
    if (typeof id !== 'string' || !CANVAS_ID.test(id)) {
      throw new CommandError('invalid', 'canvas id must be lowercase letters, digits and dashes (max 63)');
    }
    if (this.canvases.has(id)) throw new CommandError('conflict', `canvas "${id}" already exists`);
    const doc = createCanvasDoc(id, typeof name === 'string' ? name.trim() : name, description, {
      by: actor,
      at: this.now(),
    });
    if (opts.admin !== undefined) doc.admins = [opts.admin];
    else if (opts.admins !== undefined) doc.admins = [...new Set(opts.admins)].sort();
    const errors = validateCanvasDoc(doc);
    if (errors.length) throw new CommandError('invalid', errors.join('; '));

    const write = this.backend.createCanvas(doc);
    // Registered before the write so a concurrent create of the same id conflicts and applies queue behind it.
    this.canvases.set(id, { doc, changes: [], stored: true, queue: write.catch(() => {}), listeners: new Set() });
    try {
      await write;
    } catch (e) {
      this.canvases.delete(id);
      throw e;
    }
    return structuredClone(doc);
  }

  /** Applies one command; applies to the same canvas run one at a time, in call order. */
  async apply(
    canvasId: Id,
    command: CanvasCommand,
    actor: Actor,
    opts: CanvasApplyOptions = {},
  ): Promise<CanvasApplied> {
    this.boards.checkOpen();
    const state = this.state(canvasId);
    const result = state.queue.then(() => this.applyNow(state, command, actor, opts));
    state.queue = result.catch(() => {});
    return result;
  }

  changes(canvasId: Id, opts: { afterSeq?: number } = {}): CanvasChangeEntry[] {
    const { changes } = this.live(canvasId);
    return structuredClone(changes.filter((e) => opts.afterSeq === undefined || e.seq > opts.afterSeq));
  }

  /** The canvas log as held, without a copy; empty for an unknown canvas. Read-only, for history. */
  peekChanges(canvasId: Id): readonly CanvasChangeEntry[] {
    return this.canvases.get(canvasId)?.changes ?? [];
  }

  /** Every canvas, deleted ones included, with its log as held and no copy: read-only, for the audit export. */
  peekAll(): Iterable<{ doc: CanvasDoc; changes: readonly CanvasChangeEntry[] }> {
    return this.canvases.values();
  }

  subscribe(canvasId: Id, fn: (a: CanvasApplied) => void): () => void {
    const { listeners } = this.live(canvasId);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /**
   * The canvas admins of a canvas storage holds, and whether it is deleted, from the live doc without copying it (the
   * guard asks on every write, inside board turns); null for a canvas that doesn't exist. Read only: never change what
   * it returns.
   */
  roleCanvas(canvasId: Id): Pick<CanvasDoc, 'admins' | 'deleted'> | null {
    return this.canvases.get(canvasId)?.doc ?? null;
  }

  /**
   * The stored link with this id on a canvas that exists and isn't deleted, from the live doc without copying it (the
   * guard reads a decision's need from it); undefined otherwise. Read only: never change what it returns.
   */
  link(canvasId: Id, linkId: Id): CanvasLink | undefined {
    const state = this.canvases.get(canvasId);
    return state && !state.doc.deleted ? state.doc.links.find((l) => l.id === linkId) : undefined;
  }

  /**
   * Runs `fn` in the canvas's queue after checking the canvas exists and isn't deleted, so a delete can't race it.
   *
   * The lock order: a canvas queue turn may wait on board queues of its canvas, and may hold several of them at once (a
   * write on a cloned card holds its board's and each host's: `BoardStore.applyAcross`; a move to another board holds its
   * source's, target's and hosts': `BoardStore.applyMove`); a board queue turn never waits
   * on another queue. A board write that turns out to touch a cloned card ends its board turn and calls this
   * synchronously without awaiting it, so rerouted writes keep their order and the board turn waits on nothing. Board
   * `check` hooks are synchronous and read the canvas through getters such as `link`, never through `apply` or
   * `withCanvas`. Inside a turn, a command for the same canvas goes through `applyNow`, never `apply`, which would queue
   * behind the turn it runs in and never start. No deadlock: only one canvas turn runs per canvas at a time, so at most
   * one holder of two board queues exists, and a board is on exactly one canvas. That proof assumes every host of a cloned card is on the owner's canvas (`cloneSource`
   * enforces it at `clone.add`); a feature that moves a board between canvases (PR 10's release) must keep it true.
   *
   * Organisation changes (policies, overrides: `OrgQueue` in `org.ts`) run one at a time in their own in-process
   * queue. Authorization reads policies and active overrides through in-memory getters and never awaits that queue.
   * Board and canvas turns never await it, and it never awaits them.
   */
  async withCanvas<T>(canvasId: Id, fn: () => Promise<T>): Promise<T> {
    this.boards.checkOpen();
    const state = this.state(canvasId);
    const result = state.queue.then(() => {
      this.live(canvasId);
      return this.turns.run(canvasId, fn);
    });
    state.queue = result.catch(() => {});
    return result;
  }

  /** Runs `fn` as code outside any canvas turn, as listeners must: their timers and writes inherit this context. */
  outsideTurn<T>(fn: () => T): T {
    return this.turns.exit(fn);
  }

  /** Whether the caller runs inside a turn of this canvas's queue (see `withCanvas`). */
  inTurnOf(canvasId: Id): boolean {
    return this.turns.getStore() === canvasId;
  }

  /**
   * Creates a board on the canvas and places it at its slot in the unplaced row, in the same queue turn so two boards
   * created at once can't land on each other. The signed-in `principal` is its board admin from the start (R17). `check` refuses by
   * throwing, first in the turn (the guard asks again there). A failed placement is logged and the board stays
   * (unplaced, still drawn in the row): the board exists either way.
   */
  createBoard(
    canvasId: Id,
    id: Id,
    title: string,
    actor: Actor,
    opts: {
      principal?: Id;
      type?: BoardTypeId;
      mainBoardId?: Id;
      template?: BoardTemplate;
      /** Where the frame's top-left corner should go, in flow coordinates; the unplaced row's slot when it is taken. */
      at?: { x: number; y: number };
      check?: (target: CreationTarget) => void;
    } = {},
  ): Promise<Board> {
    return this.withCanvas(canvasId, async () => {
      // Asked with the roles and the main board as they are now.
      opts.check?.(this.creationTarget(canvasId, opts));
      const board = await this.boards.create(id, title, {
        canvasId,
        type: opts.type,
        mainBoardId: opts.mainBoardId,
        ...(opts.template !== undefined ? { template: opts.template } : {}),
        ...(opts.principal !== undefined ? { admin: opts.principal } : {}),
      });
      const state = this.state(canvasId);
      const frames = this.boards.framesOnCanvas(canvasId);
      // A story map goes beside its main board; any other board takes its slot in the unplaced row.
      const size = frames.find((f) => f.id === id);
      const spot =
        opts.at && size
          ? boardSpotAt(
              state.doc,
              new Map(
                frames.map((f) => [f.id, frameRectOf(state.doc.placements[f.id] ?? { x: 0, y: 0, areaId: null }, f)]),
              ),
              id,
              opts.at,
              { w: size.width, h: size.height },
            )
          : null;
      const row =
        opts.mainBoardId !== undefined && opts.type === STORY_MAP_TYPE
          ? besideBoard(state.doc, frames, opts.mainBoardId, id)
          : placementOf(state.doc, frames).get(id)!;
      const placeAt = (p: { x: number; y: number }, areaId?: Id | null): CanvasCommand => ({
        type: 'canvas.placeBoard',
        boardId: id,
        x: p.x,
        y: p.y,
        ...(areaId ? { areaId } : {}),
      });
      try {
        try {
          // applyNow, not apply: apply would queue behind this very turn. A refused spot (a rule `boardSpotAt` does not
          // know, such as an area that cannot grow into its neighbours) falls back to the row.
          if (!spot) throw new Error('no spot');
          await this.applyNow(state, placeAt(spot, spot.areaId), actor, { principal: opts.principal });
        } catch {
          await this.applyNow(state, placeAt(row), actor, { principal: opts.principal });
        }
      } catch (e) {
        console.error(`canvas "${canvasId}": board "${id}" was created but could not be placed`, e);
      }
      return board;
    });
  }

  /**
   * What creating a board will touch: for a story map, the main board when it is on this canvas. Roles are asked on
   * exactly this, before the turn and again first in it.
   */
  creationTarget(canvasId: Id, opts: { type?: BoardTypeId; mainBoardId?: Id }): CreationTarget {
    const meta =
      opts.type === STORY_MAP_TYPE && typeof opts.mainBoardId === 'string'
        ? this.boards.boardMeta(opts.mainBoardId)
        : null;
    return meta && meta.canvasId === canvasId ? { mainBoardId: opts.mainBoardId! } : {};
  }

  /** The links that name this card at either end, in any state, read from the live doc without copying it. */
  linksNaming(canvasId: Id, ref: CardRef): readonly CanvasLink[] {
    const state = this.canvases.get(canvasId);
    if (!state || state.doc.deleted) return [];
    const at = (end: CardRef) => end.boardId === ref.boardId && end.cardId === ref.cardId;
    return state.doc.links.filter((l) => at(l.from) || at(l.to));
  }

  /**
   * A canvas admin must be an account the list may name. Users are never deleted, only disabled, so this can't go stale.
   * Malformed ids are left to the command, which says what is wrong with them.
   */
  private async checkUsers(cmd: CanvasCommand): Promise<void> {
    if (cmd.type === 'canvas.addAdmin' && typeof cmd.userId === 'string') {
      await checkListedUser(this.boards.accounts, cmd.userId, 'canvas admin');
    }
  }

  /** The state of a canvas that exists, deleted or not. */
  private state(canvasId: Id): CanvasState {
    const state = this.canvases.get(canvasId);
    if (!state) throw new CommandError('not_found', `canvas "${canvasId}" not found`);
    return state;
  }

  /** The state of a canvas that exists and isn't deleted. */
  private live(canvasId: Id): CanvasState {
    const state = this.canvases.get(canvasId);
    if (!state || state.doc.deleted) throw new CommandError('not_found', `canvas "${canvasId}" not found`);
    return state;
  }

  private async applyNow(
    state: CanvasState,
    command: CanvasCommand,
    actor: Actor,
    opts: CanvasApplyOptions,
  ): Promise<CanvasApplied> {
    if (typeof command !== 'object' || command === null) throw new CommandError('invalid', 'command must be an object');
    // A deleted canvas is gone for every command except the one that brings it back.
    if (state.doc.deleted && command.type !== 'canvas.restore') {
      throw new CommandError('not_found', `canvas "${state.doc.id}" not found`);
    }
    // Compare and log exactly what JSON carries, so in-memory entries equal the ones read back from storage.
    const cmd = jsonCopy(command);
    // Inside the queue turn, so admin changes sent back to back keep their order.
    await this.checkUsers(cmd);
    opts.check?.(state.doc, cmd, actor);
    const prepared = this.prepareChange(state, cmd, actor, opts, this.now());
    await this.ensureStored(state);
    await this.backend.commitCanvas(prepared.doc.id, prepared.change, prepared.doc);
    // Resolved means committed: from here on memory follows the log.
    const applied = this.adopt(prepared);
    this.notify(prepared, applied);
    return applied;
  }

  /**
   * One of the server's own canvas entries (a move's `link.rehome`), built for a `commitMany` the board store makes:
   * inside this canvas's turn, unchecked against roles (no role may write it, `serverNote`), and carrying the move's
   * actor, principal and time. Nothing is stored, adopted or told until the caller does it (`readyForCommit`,
   * `adoptPrepared`, `notifyPrepared`).
   */
  prepareServerEntry(
    canvasId: Id,
    command: CanvasCommand,
    actor: Actor,
    principal: Id | undefined,
    at: string,
    /** A board that counts as on the canvas though it is still archived in memory (a restore placing it, §9). */
    also?: Id,
  ): PreparedCanvas {
    if (!this.inTurnOf(canvasId)) throw new Error(`internal: a server entry of canvas "${canvasId}" outside its turn`);
    return this.prepareChange(this.live(canvasId), jsonCopy(command), actor, { principal }, at, true, also);
  }

  /** The virtual default canvas is created in storage before its first write, so a `commitMany` can name it. */
  async readyForCommit(prepared: PreparedCanvas): Promise<void> {
    await this.ensureStored(prepared.state);
  }

  /** Memory follows a committed prepared entry. */
  adoptPrepared(prepared: PreparedCanvas): CanvasApplied {
    return this.adopt(prepared);
  }

  notifyPrepared(prepared: PreparedCanvas, applied: CanvasApplied): void {
    this.notify(prepared, applied);
  }

  private prepareChange(
    state: CanvasState,
    cmd: CanvasCommand,
    actor: Actor,
    opts: CanvasApplyOptions,
    at: string,
    serverNote = false,
    also?: Id,
  ): PreparedCanvas {
    const before = state.doc;
    const { mayWrite } = opts;
    const result = applyCanvasCommand(before, cmd, {
      actor,
      now: at,
      boardCount: this.boards.countOnCanvas(before.id, { archived: true }),
      boards: this.boards.framesOnCanvas(before.id, also !== undefined ? { also } : {}),
      lanesOf: (boardId) => this.boards.lanesOnCanvas(before.id, boardId),
      ...(opts.undo ? { undo: true } : {}),
      ...(opts.principal !== undefined ? { principal: opts.principal } : {}),
      ...(opts.migration ? { migration: true } : {}),
      ...(serverNote ? { serverNote: true } : {}),
      removedViews: (viewId) => removedViews(state.changes, viewId),
      linkBoard: (boardId) => this.boards.linkBoard(before.id, boardId),
      boardTypes: this.boards.boardTypes,
      removedLinks: (linkId) => removedLinks(state.changes, linkId),
      decidedStamps: (linkId) => decidedStamps(state.changes, linkId),
      reversedLinks: (linkId) => reversedLinks(state.changes, linkId),
      retypedLinks: (linkId) => reversedLinks(state.changes, linkId, 'link.retype'),
      ...(mayWrite ? { mayWrite: (boardId: Id) => mayWrite(before.id, boardId) } : {}),
      newId: this.boards.newId,
    });
    const seq = before.version + 1;
    const doc: CanvasDoc = { ...result.doc, version: seq };
    const change: CanvasChangeEntry = jsonCopy({
      seq,
      at,
      actor,
      command: result.resolved,
      inverse: result.inverse,
      principal: opts.principal, // undefined leaves no key: JSON drops it
      // Read in the queue turn, as the guard reads it (R3).
      override: this.boards.overrideOf(opts.principal),
    });
    return { state, doc, change };
  }

  private async ensureStored(state: CanvasState): Promise<void> {
    if (state.stored) return;
    await this.backend.createCanvas(state.doc);
    state.stored = true;
  }

  private adopt({ state, doc, change }: PreparedCanvas): CanvasApplied {
    state.doc = doc;
    state.changes.push(change);
    return { doc: structuredClone(doc), change: structuredClone(change) };
  }

  private notify({ state, doc }: PreparedCanvas, applied: CanvasApplied): void {
    // Outside the turn: what a listener starts (a timer, a write) is its own and must not count as inside this turn.
    this.outsideTurn(() => {
      for (const fn of [...state.listeners]) {
        try {
          fn(applied);
        } catch (e) {
          console.error(`canvas "${doc.id}": subscriber failed`, e);
        }
      }
    });
  }
}

/** The views `view.remove` entries of a canvas log removed under this id, as their inverses hold them. */
function removedViews(changes: readonly CanvasChangeEntry[], viewId: Id): View[] {
  const views: View[] = [];
  for (const { command, inverse } of changes) {
    if (command.type === 'view.remove' && command.viewId === viewId && inverse?.type === 'view.add') {
      views.push(inverse.view as View);
    }
  }
  return views;
}

/** Who wrote a log entry, for a put-back of one's own step (issue #37). */
const loggedBy = ({ actor, principal }: CanvasChangeEntry): LoggedBy =>
  principal === undefined ? { actor } : { actor, principal };

/**
 * The links `link.remove` entries of a canvas log removed under this id, each with the end it was removed through and
 * who removed it.
 */
function removedLinks(
  changes: readonly CanvasChangeEntry[],
  linkId: Id,
): { link: CanvasLink; via: 'from' | 'to'; by: LoggedBy }[] {
  const removed: { link: CanvasLink; via: 'from' | 'to'; by: LoggedBy }[] = [];
  for (const entry of changes) {
    const { command, inverse } = entry;
    if (command.type === 'link.remove' && command.linkId === linkId && inverse?.type === 'link.add') {
      removed.push({ link: inverse.link as CanvasLink, via: inverse.via, by: loggedBy(entry) });
    }
  }
  return removed;
}

/**
 * Every reversal (or, with `type`, retyping) the log holds for a link: each result and each inverse, as the link was,
 * as it became, the end, and who wrote the entry.
 */
function reversedLinks(
  changes: readonly CanvasChangeEntry[],
  linkId: Id,
  type: 'link.reverse' | 'link.retype' = 'link.reverse',
): { expected: CanvasLink; link: CanvasLink; via: 'from' | 'to'; by: LoggedBy }[] {
  const pairs: { expected: CanvasLink; link: CanvasLink; via: 'from' | 'to'; by: LoggedBy }[] = [];
  for (const entry of changes) {
    const { command, inverse } = entry;
    if (command.type !== type || command.linkId !== linkId) continue;
    for (const c of [command, inverse]) {
      if (c?.type === type && c.expected && c.link) {
        pairs.push({ expected: c.expected, link: c.link, via: c.via, by: loggedBy(entry) });
      }
    }
  }
  return pairs;
}

/** Every decision the log holds for a link: the state of each result and of each inverse, with the stamp it carries. */
function decidedStamps(
  changes: readonly CanvasChangeEntry[],
  linkId: Id,
): { state: CanvasLink['state']; decidedBy: NonNullable<CanvasLink['decidedBy']> }[] {
  const pairs: { state: CanvasLink['state']; decidedBy: NonNullable<CanvasLink['decidedBy']> }[] = [];
  for (const { command, inverse } of changes) {
    if (command.type !== 'link.decide' || command.linkId !== linkId) continue;
    for (const c of [command, inverse]) {
      if (c?.type === 'link.decide' && c.decidedBy) pairs.push({ state: c.state, decidedBy: c.decidedBy });
    }
  }
  return pairs;
}

function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
