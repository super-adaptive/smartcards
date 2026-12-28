import { applyBoardAccessCommand } from './boardAccess';
import { deletedOf, isLifecycleCommand, refusedOnDeleted } from './boardLifecycle';
import type { BoardType, BoardTypeRegistry, CoreHelpers } from './boardTypes/api';
import { mainBoardType } from './boardTypes/main';
import { BUILT_IN_BOARD_TYPES, boardTypeOf, COMMAND_OWNER, stepTypes, typeAllows } from './boardTypes/registry';
import { cardWithKey } from './cardKeys';
import type { CardTypeRegistry } from './cardTypes/api';
import { runReactions, validateTypeWrites } from './cardTypes/runtime';
import { applyCloneCommand, type Clone, type CloneSource, cloneCutOff, clonesOf } from './clones';
import { appendColumn, moveColumn, resizeColumn } from './columns';
import {
  boardLayout,
  CARD_W,
  columnBands,
  DEFAULT_CONTENT_WIDTH,
  DEFAULT_HEADER_WIDTH,
  DEFAULT_LANE_H,
  MAX_CONTENT_WIDTH,
  MAX_LANE_H,
  minColumnWidth,
  minContentWidth,
  placedItems,
  statusRole,
  zoneAt,
} from './layout';
import { type CardRef, incomingLinksOf } from './links';
import { growToFit, placeCard } from './placement';
import { applySlotMoves, LINKED_COMMANDS } from './storyMap';
import {
  type CardExternal,
  externalErrors,
  lockedCard,
  providerLabel,
  type SyncedField,
  type SyncLock,
  syncMarkErrors,
  syncNoteErrors,
} from './trackers';
import type {
  Actor,
  AgentDef,
  Board,
  Card,
  CardPatch,
  ChangeEntry,
  Command,
  Id,
  JsonValue,
  MovePlace,
  OwnerRef,
  Person,
  Relation,
  Stamp,
  ValueCard,
  ZoneDef,
  ZonePatch,
} from './types';
import { MAX_MOVE } from './types';
import { validateBoard } from './validate';
import { applyWidgetCommand, laneWidgets } from './widgets';

export class CommandError extends Error {
  constructor(
    public code: 'invalid' | 'forbidden' | 'not_found' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'CommandError';
  }
}

export interface ApplyContext {
  actor: Actor;
  now: string;
  newId: () => Id;
  /** Code types: validates the type data a write sets and runs reactions. Not given on replay of stored entries. */
  cardTypes?: CardTypeRegistry;
  /** An undo or redo: type data is still validated, but reactions never run (the stored inverse already holds them). */
  skipReactions?: boolean;
  /** New writes only: fold links dropped and goals achieved or un-achieved into the same change. Never on replay. */
  settle?: boolean;
  /**
   * New writes only: the board's type refuses commands it doesn't allow, checks the write, settles and validates.
   * Not given on replay.
   */
  boardTypes?: BoardTypeRegistry;
  /**
   * New writes only: the card a `clone.add` names, as its board holds it now, read without that board's queue; null when
   * the board isn't on this board's canvas. A new write without it fails closed.
   */
  cloneSource?: (ref: CardRef) => CloneSource;
  /**
   * New writes only: set by the store alone, after `checkRestore` matched this `clone.restore` to the exact logged
   * inverse of the latest `clone.remove` of that id. Absent means a new `clone.restore` is refused.
   */
  verifiedRestore?: (cmd: Extract<Command, { type: 'clone.restore' }>) => boolean;
  /**
   * New writes only: set by the store alone for the entries it builds itself (`clone.noted`, a release's resolved forms,
   * `card.arrive`, `card.depart`); a new one without it is refused.
   */
  serverNote?: boolean;
  /** New writes only: set by the store for the group migration's own writes (`migrateGroups`), never from a request. */
  migration?: boolean;
  /** New writes only: the seq this change will get (`before.version + 1`), set by the store's `prepare`. */
  seq?: number;
  /**
   * New writes of `storyMap.addColumn` only: the main board's lane ids, read while its queue is held; null when that board
   * isn't there. A new write without it fails closed.
   */
  linkedLanes?: () => Id[] | null;
  /** New writes only: set by the store for a tracker import or export run alone; it may set `card.setExternal` links. */
  trackerRun?: boolean;
  /**
   * New writes only: whether the log of this board ever recorded this exact link on this card (a run's command, or the
   * inverse of one): what lets an undo or redo set a link back. Absent means a new link is refused.
   */
  verifiedExternal?: (cardId: Id, external: CardExternal) => boolean;
  /**
   * New writes only: a sync from the tracker (T2) locks its fields on linked cards; anyone but the run is refused. Set by
   * the store from the runner's connections.
   */
  syncLock?: SyncLock;
  /**
   * Set by a batch for its steps: the cards the sync lock covered when the batch began. A step that unlinks a card can't
   * free it for a later step of the same batch.
   */
  syncLockedIds?: ReadonlySet<Id>;
}

export interface ApplyResult {
  board: Board;
  resolved: Command;
  inverse: Command | null;
  cardIds: Id[];
}

export type Outcome = Omit<ApplyResult, 'board'>;

type ConfigPatchKey = keyof Extract<Command, { type: 'config.update' }>['patch'];
type LanePatchKey = keyof Extract<Command, { type: 'lane.update' }>['patch'];
type ValueCardPatchKey = keyof Extract<Command, { type: 'valueCard.update' }>['patch'];

const CONFIG_PATCHABLE: ConfigPatchKey[] = [
  'title',
  'description',
  'statuses',
  'doneStatusId',
  'types',
  'fields',
  'relationTypes',
  'zones',
  'people',
  'agents',
  'views',
  'layout',
  'incomingLinks',
];
const LANE_PATCHABLE: LanePatchKey[] = ['title', 'height'];
const VALUE_CARD_PATCHABLE: ValueCardPatchKey[] = ['title', 'target'];
const PATCHABLE: (keyof CardPatch)[] = [
  'title',
  'typeId',
  'priority',
  'owner',
  'description',
  'fields',
  'link',
  'typeData',
  'valueCardIds',
  'group',
  'key',
];
/** Keys a patch may never name, whatever the object. */
export const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype'];

/** Patches arrive as arbitrary JSON: refuse keys outside the allowlist before anything is read or assigned. */
function checkPatchKeys(patch: object, allowed: readonly string[], what: string) {
  for (const key of Object.keys(patch)) {
    if (UNSAFE_KEYS.includes(key) || !allowed.includes(key)) {
      throw new CommandError('invalid', `${what} field "${key}" cannot be patched`);
    }
  }
}

/** One command with its own inverse. */
export type Step = { command: Command; inverse: Command | null };

/** A log entry as single commands with their own inverses; a batch's inverse lists the inner inverses reversed. */
export function loggedSteps(entry: Pick<ChangeEntry, 'command' | 'inverse'>): Step[] {
  const { command, inverse } = entry;
  if (command.type !== 'batch') return [{ command, inverse }];
  const inverses = inverse?.type === 'batch' ? [...inverse.commands].reverse() : [];
  return command.commands.map((c, i) => ({ command: c, inverse: inverses[i] ?? null }));
}

/** Applies one command to a copy of the board. Throws CommandError; never mutates `board` or `command`. */
export function applyCommand(board: Board, command: Command, ctx: ApplyContext): ApplyResult {
  try {
    const type = ctx.boardTypes ? typeFor(board, ctx.boardTypes) : null;
    if (type) refuseSteps(board, type, stepTypes(command), (t) => `does not allow "${t}"`);
    // A deleted board is gone for every new write but its restore (and the server's notes for the clones it holds).
    if (ctx.boardTypes && refusedOnDeleted(board, stepTypes(command)).length) {
      throw new CommandError('not_found', `board "${board.id}" not found`);
    }
    const next = structuredClone(board);
    const cmd = structuredClone(command);
    // A reference entry names the owner change's actor for attribution only: it never joins the host's roster (F1).
    // Nor does the person who released a story map's cards: they are on the story map's roster, not necessarily here.
    // Nor does whoever deletes or restores a board: a canvas admin may do either without ever having opened it.
    if (!SERVER_BUILT.includes(cmd.type) && !isLifecycleCommand(cmd)) registerActor(next, ctx.actor, cmd);
    let outcome = apply(next, cmd, ctx);
    // Type validation and reactions first, then the settle pass, so an auto-achieve sees what a reaction did.
    if (ctx.cardTypes) outcome = withCardTypes(board, next, outcome, ctx, ctx.cardTypes);
    if (ctx.settle && outcome.inverse && (type ?? mainBoardType).growsLanes) outcome = grown(next, outcome, ctx);
    if (ctx.settle && outcome.inverse) {
      const settling = type ?? mainBoardType;
      const problems = hooked(settling, () => settling.checkWrite?.(next, outcome.resolved) ?? []);
      if (problems.length) throw new CommandError('invalid', problems.join('; '));
      outcome = settled(next, outcome, ctx, settling);
    }
    if (touchesLayout(cmd)) checkLayoutFits(board, next);
    const errors = validateBoard(next);
    if (type) errors.push(...hooked(type, () => type.validate?.(next) ?? []));
    if (errors.length) throw new CommandError('invalid', errors.join('; '));
    if (type) {
      // What is logged (reactions, settle steps) and its undo must be steps the type allows, or the log could not open.
      const sent = command.type;
      const could = (t: string) => `could not log "${sent}": it does not allow "${t}"`;
      refuseSteps(board, type, stepTypes(outcome.resolved), could);
      refuseSteps(board, type, stepTypes(outcome.inverse), could);
    }
    // The board keeps the objects the command carried in; hand the caller copies so the two never alias.
    return {
      board: next,
      resolved: structuredClone(outcome.resolved),
      inverse: structuredClone(outcome.inverse),
      cardIds: [...new Set(outcome.cardIds)],
    };
  } catch (e) {
    if (e instanceof CommandError) throw e;
    // A malformed command (missing payload, wrong shapes) surfaces as a TypeError and the like: callers only ever see CommandError.
    const reason = e instanceof Error ? e.message : String(e);
    throw new CommandError('invalid', `malformed command: ${reason.slice(0, 120)}`);
  }
}

/**
 * New writes only: validates the type data this write sets, then lets the touched cards' types react. Their patches
 * are applied to `next` and folded in: one batch, one log entry; the inverse undoes the patches, then the write.
 */
function withCardTypes(
  before: Board,
  next: Board,
  outcome: Outcome,
  ctx: ApplyContext,
  registry: CardTypeRegistry,
): Outcome {
  validateTypeWrites(next, outcome.resolved, registry);
  const patches = ctx.skipReactions ? [] : runReactions(before, next, outcome.resolved, outcome.cardIds, registry);
  if (!patches.length) return outcome;
  const applied = patches.map((p) => apply(next, p, ctx));
  const own = (c: Command): Command[] => (c.type === 'batch' ? c.commands : [c]);
  const inverses = applied.map((o) => o.inverse);
  if (!outcome.inverse || inverses.some((i) => i === null)) return outcome;
  return {
    resolved: { type: 'batch', commands: [...own(outcome.resolved), ...applied.map((o) => o.resolved)] },
    inverse: {
      type: 'batch',
      commands: [...(inverses as Command[]).reverse(), ...own(outcome.inverse)],
    },
    cardIds: [...outcome.cardIds, ...applied.flatMap((o) => o.cardIds)],
  };
}

const dropNulls = (data: Record<string, JsonValue>): Record<string, JsonValue> =>
  Object.fromEntries(Object.entries(structuredClone(data)).filter(([, v]) => v !== null));

/** Type data as stored: a cleared (null) field is simply absent. */
function cleanTypeData(typeData: NonNullable<Card['typeData']>): NonNullable<Card['typeData']> {
  return Object.fromEntries(Object.entries(typeData).map(([k, td]) => [k, { v: td.v, data: dropNulls(td.data) }]));
}

/** The board's type; a type the registry doesn't know is refused (defensive: the store refuses it at open). */
function typeFor(board: Board, registry: BoardTypeRegistry): BoardType {
  const id = boardTypeOf(board);
  const type = registry.get(id);
  if (!type)
    throw new CommandError('invalid', `board "${board.id}" is of type "${id}", which this server does not know`);
  return type;
}

/** Refuses the first step the type doesn't allow. `what` says how, given the step's command type. */
function refuseSteps(board: Board, type: BoardType, steps: string[], what: (stepType: string) => string) {
  for (const t of steps) {
    if (!typeAllows(type, t)) {
      throw new CommandError('invalid', `board "${board.id}" is a "${type.id}" board, which ${what(t)}`);
    }
  }
}

/**
 * Runs one of a type's hooks. A throw from a type other than `main` is the type's fault, not the sender's, so it is
 * reported as such (and logged) instead of as a malformed command. `main`'s own throws keep their old message.
 */
function hooked<T>(type: BoardType, run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (e instanceof CommandError || type.id === 'main') throw e;
    console.error(`board type "${type.id}" hook threw`, e);
    const reason = e instanceof Error ? e.message : String(e);
    throw new CommandError('invalid', `board type "${type.id}" failed: ${reason.slice(0, 120)}`);
  }
}

/** Appends the settle steps to the change: one batch, with the steps' inverses undone first. */
function settled(board: Board, outcome: Outcome, ctx: ApplyContext, type: BoardType): Outcome {
  const steps: Outcome[] = [];
  for (const pass of type.settle ?? [])
    for (const c of hooked(type, () => pass(board))) steps.push(apply(board, c, ctx));
  return appended(outcome, steps);
}

/**
 * New writes only (#46): the lanes a card write puts cards in grow to fit all their cards, and a card or column write
 * grows the content width to fit, in the same logged change, so replay rebuilds them and one undo takes them back.
 */
function grown(board: Board, outcome: Outcome, ctx: ApplyContext): Outcome {
  const lanes: Id[] = [];
  let width = false;
  for (const step of flatSteps(outcome.resolved)) {
    if (step.type === 'card.create') lanes.push(step.card.laneId);
    if (step.type === 'card.move') lanes.push(step.laneId);
    width ||=
      step.type === 'card.create' ||
      step.type === 'card.move' ||
      step.type === 'zone.add' ||
      (step.type === 'zone.update' && step.patch.width !== undefined);
  }
  if (!lanes.length && !width) return outcome;
  // `config.update` would record the width as read (already past the widened columns): undo puts back what was stored.
  const stored = {
    headerWidth: board.layout?.headerWidth ?? DEFAULT_HEADER_WIDTH,
    contentWidth: board.layout?.contentWidth ?? DEFAULT_CONTENT_WIDTH,
  };
  const steps = growToFit(board, lanes, width);
  for (const c of steps) {
    if (c.type === 'lane.update' && (c.patch.height ?? 0) > MAX_LANE_H) {
      throw new CommandError('invalid', `lane "${c.laneId}" would grow past ${MAX_LANE_H}: place the card higher up`);
    }
    if (c.type === 'config.update' && (c.patch.layout?.contentWidth ?? 0) > MAX_CONTENT_WIDTH) {
      throw new CommandError(
        'invalid',
        `the board would grow wider than ${MAX_CONTENT_WIDTH}: place the card further left`,
      );
    }
  }
  return appended(
    outcome,
    steps.map((c) => {
      const step = apply(board, c, ctx);
      return c.type === 'config.update'
        ? { ...step, inverse: { type: 'config.update', patch: { layout: stored } } }
        : step;
    }),
  );
}

const flatSteps = (c: Command): Command[] => (c.type === 'batch' ? c.commands.flatMap(flatSteps) : [c]);

/** Appends steps to a change: one batch, with the steps' inverses undone first. */
function appended(outcome: Outcome, steps: Outcome[]): Outcome {
  if (!steps.length) return outcome;
  const head = outcome.resolved.type === 'batch' ? outcome.resolved.commands : [outcome.resolved];
  const tail = outcome.inverse!.type === 'batch' ? outcome.inverse!.commands : [outcome.inverse!];
  return {
    resolved: { type: 'batch', commands: [...head, ...steps.map((o) => o.resolved)] },
    inverse: { type: 'batch', commands: [...steps.map((o) => o.inverse!).reverse(), ...tail] },
    cardIds: [...outcome.cardIds, ...steps.flatMap((o) => o.cardIds)],
  };
}

const serverOnly = (type: string) => new CommandError('invalid', `"${type}" is written by the server only`);

/** A key another card of the board already holds is a conflict, naming that card (#52). */
function refuseTakenKey(board: Board, key: string, cardId: Id) {
  const holder = cardWithKey(board, key, cardId);
  if (holder) throw new CommandError('conflict', `key "${key}" is already card "${holder.id}"'s (${holder.title})`);
}

/**
 * A release's main side: whole cards arrive (the store mapped them to this board, `mapCardTo`), and the lanes they land in
 * grow first. A new write is checked here (the ids are free, the lane and column are there, the lane is as planned); what
 * else the cards need is `validateBoard`'s. Replay takes the logged entry as it is. An agent that wrote a card joins the
 * roster, as a write of its own would (the planner has already refused a person who is not on it).
 */
function arriveCards(board: Board, cmd: Extract<Command, { type: 'card.arrive' }>, ctx: ApplyContext): Outcome {
  const fresh = ctx.boardTypes !== undefined;
  if (fresh && !ctx.serverNote) throw serverOnly(cmd.type);
  if (!Array.isArray(cmd.cards) || !Array.isArray(cmd.heights)) {
    throw new CommandError('invalid', 'card.arrive needs cards and heights');
  }
  // Authors the cards name join the roster first, so the cards validate here; the undo takes them off again. The entry
  // logs only those it actually added, so the undo never removes someone who was there already.
  const addedPeople: Person[] = [];
  for (const person of cmd.people ?? []) {
    if (board.people.some((p) => p.id === person.id)) continue;
    board.people.push(structuredClone(person));
    addedPeople.push(structuredClone(person));
  }
  const addedAgents: AgentDef[] = [];
  const addAgent = (agent: AgentDef) => {
    if (board.agents.some((a) => a.id === agent.id)) return;
    board.agents.push(structuredClone(agent));
    addedAgents.push(structuredClone(agent));
  };
  for (const agent of cmd.agents ?? []) addAgent(agent);
  // A send onto a story map: the items its insert-and-push moves down make room first (planned, so replay is the same).
  if (cmd.moves?.length) applySlotMoves(board, cmd.moves, ctx.now, CORE);
  for (const grown of cmd.heights) {
    const lane = laneOf(board, grown.laneId);
    if (fresh && lane.height !== grown.from) {
      throw new CommandError('conflict', `lane "${lane.id}" changed since the release was planned`);
    }
    lane.height = grown.to;
  }
  for (const card of cmd.cards) {
    if (fresh) {
      if (board.cards.some((c) => c.id === card.id) || clonesOf(board).some((k) => k.id === card.id)) {
        throw new CommandError('conflict', `card "${card.id}" already exists`);
      }
      laneOf(board, card.laneId);
      if (card.zoneId !== null) zoneOf(board, card.zoneId);
    }
    board.cards.push(structuredClone(card));
    for (const actor of actorsOf(card)) {
      if (actor.kind === 'agent') addAgent({ id: actor.agentId, name: actor.agentId });
    }
  }
  // A move's arrival: the clones of these cards that were shown here go (the card is here itself now), and the relations
  // the cards brought are added. A new write checks both; replay takes the logged entry.
  for (const gone of cmd.removeClones ?? []) {
    const at = board.clones?.findIndex((k) => k.id === gone.id) ?? -1;
    if (at < 0) {
      if (fresh) throw new CommandError('conflict', `linked clone "${gone.id}" is not on this board`);
      continue;
    }
    board.clones!.splice(at, 1);
  }
  if (board.clones && board.clones.length === 0) delete board.clones;
  for (const relation of cmd.relations ?? []) {
    if (fresh && board.relations.some((r) => r.id === relation.id)) {
      throw new CommandError('conflict', `relation "${relation.id}" already exists`);
    }
    board.relations.push(structuredClone(relation));
  }
  return {
    resolved: { ...cmd, people: addedPeople, agents: addedAgents },
    inverse: null,
    cardIds: cmd.cards.map((c) => c.id),
  };
}

/**
 * An undone release's main side: the cards leave, and each lane named goes back to its height (the planner names a lane
 * only while it is still as the release left it).
 */
function departCards(board: Board, cmd: Extract<Command, { type: 'card.depart' }>, ctx: ApplyContext): Outcome {
  if (ctx.boardTypes !== undefined && !ctx.serverNote) throw serverOnly(cmd.type);
  if (!Array.isArray(cmd.cardIds) || !Array.isArray(cmd.heights)) {
    throw new CommandError('invalid', 'card.depart needs cardIds and heights');
  }
  for (const id of cmd.cardIds) {
    const at = board.cards.findIndex((c) => c.id === id);
    if (at < 0) throw new CommandError('not_found', `card "${id}" not found`);
    board.cards.splice(at, 1);
  }
  // An undone send onto a story map: the stories its insert-and-push moved down go back up (planned by `planUnmove`).
  if (cmd.moves?.length) applySlotMoves(board, cmd.moves, ctx.now, CORE);
  for (const back of cmd.heights) laneOf(board, back.laneId).height = back.height;
  // A move's undo: the relations the arrival added leave, and the clones it removed come back.
  if (cmd.relationIds?.length) board.relations = board.relations.filter((r) => !cmd.relationIds!.includes(r.id));
  if (cmd.restoreClones?.length) board.clones = [...clonesOf(board), ...structuredClone(cmd.restoreClones)];
  // The people and agents the arrival added go too, unless something left on the board still names them. A new write
  // decides and logs exactly who left; replay removes the logged ones without looking.
  const fresh = ctx.boardTypes !== undefined;
  const namedPerson = (id: Id) =>
    board.cards.some(
      (c) => actorsOf(c).some((a) => isPerson(a, id)) || (c.owner?.kind === 'person' && c.owner.id === id),
    ) || otherActors(board).some((a) => isPerson(a, id));
  const namedAgent = (id: Id) =>
    board.cards.some(
      (c) => actorsOf(c).some((a) => isAgent(a, id)) || (c.owner?.kind === 'agent' && c.owner.id === id),
    ) || otherActors(board).some((a) => isAgent(a, id));
  const people = (cmd.people ?? []).filter((id) => !fresh || !namedPerson(id));
  const agents = (cmd.agents ?? []).filter((id) => !fresh || !namedAgent(id));
  board.people = board.people.filter((p) => !people.includes(p.id));
  board.agents = board.agents.filter((a) => !agents.includes(a.id));
  return { resolved: { ...cmd, people, agents }, inverse: null, cardIds: [...cmd.cardIds] };
}

/** The shared checks of a cross-board move's `places`: 1 to `MAX_MOVE`, unique card ids, finite coordinates. */
function checkPlaces(places: unknown, what: string): MovePlace[] {
  if (!Array.isArray(places) || places.length < 1 || places.length > MAX_MOVE) {
    throw new CommandError('invalid', `${what} moves 1 to ${MAX_MOVE} cards`);
  }
  const seen = new Set<Id>();
  for (const p of places as MovePlace[]) {
    if (typeof p?.cardId !== 'string' || typeof p.laneId !== 'string') {
      throw new CommandError('invalid', `${what} needs a cardId and laneId per place`);
    }
    if (seen.has(p.cardId)) throw new CommandError('invalid', `${what} names card "${p.cardId}" twice`);
    seen.add(p.cardId);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      throw new CommandError('invalid', `${what} needs finite x and y for card "${p.cardId}"`);
    }
  }
  return places as MovePlace[];
}

/**
 * The source side of a cross-board move: the planner's record (`moved`) says what leaves; this takes the cards, the
 * relations that name them and the value references other cards held to them off the board. A command without `moved` is
 * the client's request and is refused here: the store plans it first. Its inverse is `card.moveBack`.
 */
function moveCardsAway(board: Board, cmd: Extract<Command, { type: 'card.moveToBoard' }>, ctx: ApplyContext): Outcome {
  // A new write is the store's own, planned in the canvas turn (Ruling F); replay takes the logged entry.
  if (ctx.boardTypes !== undefined && !ctx.serverNote) throw serverOnly(cmd.type);
  if (!cmd.moved) throw new CommandError('invalid', 'card.moveToBoard is planned by the server');
  if (typeof cmd.to !== 'string' || cmd.to === board.id) {
    throw new CommandError('invalid', 'card.moveToBoard needs another board as its target');
  }
  const places = checkPlaces(cmd.places, 'card.moveToBoard');
  const ids = new Set(places.map((p) => p.cardId));
  for (const id of ids) cardOf(board, id);
  board.cards = board.cards.filter((c) => !ids.has(c.id));
  board.relations = board.relations.filter((r) => !ids.has(r.from) && !ids.has(r.to));
  // A send leaves a clone of each card where it was, under the card's id (brainstorm §8).
  const left = cmd.moved.leftClones ?? [];
  for (const k of left) {
    if (!ids.has(k.id) || k.of?.boardId !== cmd.to || k.of.cardId !== k.id) {
      throw new CommandError('invalid', `a left clone "${k.id}" must show its own card on the target`);
    }
  }
  if (left.length > 0) board.clones = [...clonesOf(board), ...structuredClone(left)];
  for (const ref of cmd.moved.valueRefs) {
    const card = board.cards.find((c) => c.id === ref.cardId);
    if (!card?.valueCardIds) continue;
    card.valueCardIds = card.valueCardIds.filter((v) => !ref.valueCardIds.includes(v));
    if (card.valueCardIds.length === 0) delete card.valueCardIds;
  }
  return {
    resolved: cmd,
    inverse: { type: 'card.moveBack', moveSeq: ctx.seq ?? 0 },
    cardIds: [...ids],
  };
}

/**
 * The source side of a move's undo: the cards, relations and value references come back as the record holds them, and
 * each lane the cards land in is at least as tall as it was. Its inverse is the move again, when the record names the
 * target.
 */
function moveCardsBack(board: Board, cmd: Extract<Command, { type: 'card.moveBack' }>, ctx: ApplyContext): Outcome {
  if (ctx.boardTypes !== undefined && !ctx.serverNote) throw serverOnly(cmd.type);
  if (!cmd.moved) throw new CommandError('invalid', 'card.moveBack is planned by the server');
  const places = checkPlaces(cmd.moved.places, 'card.moveBack');
  // A send's undo: the clones it left go first (any still there), so the cards come back under their own ids.
  const left = new Set((cmd.moved.leftClones ?? []).map((k) => k.id));
  if (left.size > 0 && board.clones) {
    board.clones = board.clones.filter((k) => !left.has(k.id));
    if (board.clones.length === 0) delete board.clones;
  }
  for (const card of cmd.moved.cards) {
    if (board.cards.some((c) => c.id === card.id) || clonesOf(board).some((k) => k.id === card.id)) {
      throw new CommandError('conflict', `card "${card.id}" already exists`);
    }
    laneOf(board, card.laneId);
    if (card.zoneId !== null) zoneOf(board, card.zoneId);
    board.cards.push(structuredClone(card));
  }
  for (const relation of cmd.moved.relations) {
    if (board.relations.some((r) => r.id === relation.id)) {
      throw new CommandError('conflict', `relation "${relation.id}" already exists`);
    }
    board.relations.push(structuredClone(relation));
  }
  for (const ref of cmd.moved.valueRefs) {
    const card = board.cards.find((c) => c.id === ref.cardId);
    if (!card) continue;
    const have = card.valueCardIds ?? [];
    card.valueCardIds = [...have, ...ref.valueCardIds.filter((v) => !have.includes(v))];
  }
  for (const back of cmd.moved.heights) {
    const lane = laneOf(board, back.laneId);
    lane.height = Math.max(lane.height, back.height);
  }
  const to = cmd.moved.to;
  return {
    resolved: cmd,
    inverse: to === undefined ? null : { type: 'card.moveToBoard', to, places },
    cardIds: cmd.moved.cards.map((c) => c.id),
  };
}

/** A fresh stamp per use, so no two places in the board (or the caller's actor) share an object. */
function stamp(ctx: ApplyContext): Stamp {
  return { by: structuredClone(ctx.actor), at: ctx.now };
}

/** Entries the store builds itself: they never register their actor on the board they are written to. */
const SERVER_BUILT: readonly string[] = [
  'clone.noted',
  'clone.repoint',
  'card.arrive',
  'card.depart',
  'board.retireLegacy',
];

/** Commands the server runs on their own (an owner change, a reference entry, the linked story map commands). */
const NOT_BATCHABLE: readonly string[] = [
  'board.retireLegacy',
  'clone.noted',
  'clone.repoint',
  'card.arrive',
  'card.depart',
  'card.moveToBoard',
  'card.moveBack',
  ...LINKED_COMMANDS,
];

/**
 * A brainstorm board's close and its restore, which the store runs on their own (a restore re-places the board in the
 * canvas queue): a new batch holding one is refused (R14). Replay takes a logged entry as it is.
 */
const NOT_BATCHABLE_NEW: readonly string[] = [
  'brainstorm.archive',
  'brainstorm.restore',
  'board.delete',
  'board.restore',
];

/**
 * A send's batch as `planMove` builds it (R11): a brainstorm board's prunes, then its `card.moveToBoard`; or that
 * batch's undo, the `card.moveBack` and then the proposals restored. The only batch a move or its undo may sit in, and
 * only on replay or in a new write the store built itself (`serverNote`); the move's own apply refuses anyone else.
 * The logged shape is exactly [prune…, move] (the settle pass then finds nothing to prune) and its undo [moveBack,
 * restoreProposal…]. A future brainstorm settle step that does add a step after the move would log [prune…, move, step],
 * which this refuses on replay: widen this check with it, or that board's log will not open.
 */
function isSendBatch(commands: readonly Command[]): boolean {
  if (commands.length < 2) return false;
  const first = commands[0];
  const last = commands[commands.length - 1];
  if (last?.type === 'card.moveToBoard') return commands.slice(0, -1).every((c) => c?.type === 'brainstorm.prune');
  if (first?.type === 'card.moveBack') return commands.slice(1).every((c) => c?.type === 'brainstorm.restoreProposal');
  return false;
}

function apply(board: Board, cmd: Command, ctx: ApplyContext): Outcome {
  switch (cmd.type) {
    case 'card.create': {
      const { relatedTo = [], ...input } = cmd.card;
      laneOf(board, input.laneId);
      const id = input.id ?? ctx.newId();
      if (board.cards.some((c) => c.id === id) || clonesOf(board).some((k) => k.id === id)) {
        throw new CommandError('conflict', `card "${id}" already exists`);
      }
      if (input.key) refuseTakenKey(board, input.key, id);
      const zoneId =
        input.zoneId !== undefined
          ? input.zoneId
          : input.x !== undefined
            ? zoneAt(board, input.x)
            : (board.zones[0]?.id ?? null);
      const statusId = input.statusId ?? board.statuses[0]?.id;
      if (statusId === undefined) throw new CommandError('invalid', 'board has no statuses');
      const placed =
        input.x === undefined || input.y === undefined
          ? placeCard(board, input.laneId, zoneId, relatedTo, input.group)
          : null;
      const x = input.x ?? placed!.x;
      const y = input.y ?? placed!.y;
      const owner = input.owner ?? null;
      checkOwner(board, owner);
      board.cards.push({
        id,
        laneId: input.laneId,
        zoneId,
        x,
        y,
        title: input.title,
        typeId: input.typeId ?? null,
        statusId,
        previousStatusId: null,
        priority: input.priority ?? null,
        owner: structuredClone(owner),
        description: input.description ?? '',
        fields: structuredClone(input.fields ?? {}),
        ...(input.typeData ? { typeData: cleanTypeData(input.typeData) } : {}),
        notes: [],
        link: input.link ?? null,
        ...(input.valueCardIds ? { valueCardIds: [...input.valueCardIds] } : {}),
        ...(input.group ? { group: input.group } : {}),
        ...(input.key ? { key: input.key } : {}),
        createdBy: stamp(ctx),
        updatedAt: ctx.now,
      });
      return {
        resolved: { type: 'card.create', card: { ...input, id, zoneId, statusId, x, y } },
        inverse: { type: 'card.delete', cardId: id },
        cardIds: [id],
      };
    }

    case 'card.update': {
      checkPatchKeys(cmd.patch, PATCHABLE, 'card');
      if (cmd.patch.fields) checkPatchKeys(cmd.patch.fields, [...Object.keys(cmd.patch.fields)], 'card custom');
      if (cmd.patch.typeData) {
        checkPatchKeys(cmd.patch.typeData, [...Object.keys(cmd.patch.typeData)], 'card type data');
      }
      const card = cardOf(board, cmd.cardId);
      checkSyncLock(card, PATCH_FIELD, Object.keys(cmd.patch), ctx);
      if (cmd.patch.owner !== undefined) checkOwner(board, cmd.patch.owner);
      if (cmd.patch.key) refuseTakenKey(board, cmd.patch.key, card.id);
      const old: CardPatch = {};
      for (const key of Object.keys(cmd.patch) as (keyof CardPatch)[]) {
        if (key === 'fields' || key === 'typeData') continue;
        (old as Record<string, unknown>)[key] = structuredClone(
          key === 'valueCardIds'
            ? (card.valueCardIds ?? [])
            : key === 'group' || key === 'key'
              ? (card[key] ?? '')
              : card[key],
        );
      }
      const { fields, typeData, ...scalars } = structuredClone(cmd.patch);
      Object.assign(card, scalars, { updatedAt: ctx.now });
      // An empty group is no group: the key goes, so a card never stores "" (#50).
      if ('group' in scalars && !card.group) delete card.group;
      if ('key' in scalars && !card.key) delete card.key;
      if (fields) {
        // Merge per key, so undoing one field edit never reverts a different field someone else changed since.
        old.fields = Object.fromEntries(Object.keys(fields).map((k) => [k, card.fields[k] ?? null]));
        Object.assign(card.fields, fields);
      }
      if (typeData) {
        // Merge per code type id, and inside it per data key (null deletes the key): another type's data (hidden after a
        // type switch) and another field's value are never touched or reverted, so simultaneous field edits both stay.
        old.typeData = {};
        for (const [k, patchTd] of Object.entries(typeData)) {
          const had = card.typeData?.[k];
          if (patchTd === null) {
            old.typeData[k] = had ? structuredClone(had) : null;
            if (card.typeData) delete card.typeData[k];
            continue;
          }
          // The inverse names only the keys this write sets, so undoing it never reverts a field someone else set since.
          const before = had?.data ?? {};
          old.typeData[k] = {
            v: had?.v ?? patchTd.v,
            data: Object.fromEntries(Object.keys(patchTd.data).map((key) => [key, before[key] ?? null])),
          };
          card.typeData ??= {};
          const entry = card.typeData;
          entry[k] ??= { v: patchTd.v, data: {} };
          const now = entry[k];
          now.v = patchTd.v;
          for (const [key, value] of Object.entries(patchTd.data)) {
            if (value === null) delete now.data[key];
            else now.data[key] = structuredClone(value);
          }
          // An entry with nothing left is no entry: undoing a first score leaves the card as it was.
          if (Object.keys(now.data).length === 0) delete entry[k];
        }
        if (card.typeData && Object.keys(card.typeData).length === 0) delete card.typeData;
      }
      return { resolved: cmd, inverse: { type: 'card.update', cardId: card.id, patch: old }, cardIds: [card.id] };
    }

    case 'card.setStatus': {
      const card = cardOf(board, cmd.cardId);
      if (cmd.statusId !== card.statusId) checkSyncLock(card, PATCH_FIELD, ['statusId'], ctx);
      const old = card.statusId;
      setStatus(card, cmd.statusId, ctx);
      return { resolved: cmd, inverse: { type: 'card.setStatus', cardId: card.id, statusId: old }, cardIds: [card.id] };
    }

    case 'card.toggleDone': {
      const card = cardOf(board, cmd.cardId);
      checkSyncLock(card, PATCH_FIELD, ['statusId'], ctx);
      const old = card.statusId;
      const isDone = (id: Id | null) => id !== null && statusRole(board, id) === 'done';
      const target = isDone(old)
        ? card.previousStatusId !== null && !isDone(card.previousStatusId)
          ? card.previousStatusId
          : board.statuses[0]!.id
        : board.doneStatusId;
      setStatus(card, target, ctx);
      return { resolved: cmd, inverse: { type: 'card.setStatus', cardId: card.id, statusId: old }, cardIds: [card.id] };
    }

    case 'card.move': {
      const card = cardOf(board, cmd.cardId);
      laneOf(board, cmd.laneId);
      const inverse: Command = {
        type: 'card.move',
        cardId: card.id,
        laneId: card.laneId,
        zoneId: card.zoneId,
        x: card.x,
        y: card.y,
      };
      Object.assign(card, { laneId: cmd.laneId, zoneId: cmd.zoneId, x: cmd.x, y: cmd.y, updatedAt: ctx.now });
      return { resolved: cmd, inverse, cardIds: [card.id] };
    }

    case 'card.delete': {
      const card = cardOf(board, cmd.cardId);
      const attached = board.relations.filter((r) => r.from === card.id || r.to === card.id);
      board.cards = board.cards.filter((c) => c.id !== card.id);
      board.relations = board.relations.filter((r) => !attached.includes(r));
      return {
        resolved: cmd,
        inverse: { type: 'card.restore', card, relations: attached },
        cardIds: [card.id, ...relationEnds(attached)],
      };
    }

    case 'card.setExternal': {
      const card = cardOf(board, cmd.cardId);
      if (ctx.syncLock && !ctx.trackerRun && isSyncLocked(card, ctx)) {
        throw new CommandError(
          'forbidden',
          `the link is synced from ${providerLabel(ctx.syncLock.provider)}: change the sync direction or remove the connection to unlink`,
        );
      }
      if (cmd.external !== null) {
        const problems = externalErrors(cmd.external, `card ${card.id}`);
        if (problems.length) throw new CommandError('invalid', problems.join('; '));
        // A link names what export updates with the board's credential, so only the server's runs set one (security
        // review): a new write sets it only as a run, or as an undo or redo putting back a link the log recorded for this
        // card. Clearing is anyone's who may edit. Replay takes the logged entry as it is.
        if (ctx.boardTypes !== undefined && !ctx.trackerRun && !ctx.verifiedExternal?.(card.id, cmd.external)) {
          throw new CommandError('forbidden', 'a link to a tracker issue is set only by an import or export');
        }
      }
      const old = card.external ? structuredClone(card.external) : null;
      if (cmd.external === null) delete card.external;
      else card.external = structuredClone(cmd.external);
      card.updatedAt = ctx.now;
      return {
        resolved: cmd,
        inverse: { type: 'card.setExternal', cardId: card.id, external: old },
        cardIds: [card.id],
      };
    }

    case 'card.syncMarks': {
      const card = cardOf(board, cmd.cardId);
      if (cmd.marks !== null) {
        const problems = syncMarkErrors(cmd.marks, `card ${card.id}`);
        if (problems.length) throw new CommandError('invalid', problems.join('; '));
      }
      if (cmd.note !== undefined) {
        const problems = syncNoteErrors(cmd.note);
        if (problems.length) throw new CommandError('invalid', problems.join('; '));
        // A note is the history of a two-way run: only the run writes one (replay takes the logged entry as it is).
        if (ctx.boardTypes !== undefined && !ctx.trackerRun) {
          throw new CommandError('forbidden', 'a sync note is written only by a tracker sync');
        }
      }
      const old = card.syncMarks ? structuredClone(card.syncMarks) : null;
      if (cmd.marks === null || cmd.marks.length === 0) delete card.syncMarks;
      else card.syncMarks = structuredClone(cmd.marks);
      return {
        resolved: cmd,
        inverse: { type: 'card.syncMarks', cardId: card.id, marks: old },
        cardIds: [card.id],
      };
    }

    case 'card.restore': {
      const { card, relations } = cmd;
      if (board.cards.some((c) => c.id === card.id)) throw new CommandError('conflict', `card "${card.id}" exists`);
      if (card.key) refuseTakenKey(board, card.key, card.id);
      for (const r of relations) {
        if (board.relations.some((x) => x.id === r.id)) throw new CommandError('conflict', `relation "${r.id}" exists`);
      }
      board.cards.push(structuredClone(card));
      board.relations.push(...structuredClone(relations));
      return {
        resolved: cmd,
        inverse: { type: 'card.delete', cardId: card.id },
        cardIds: [card.id, ...relationEnds(relations)],
      };
    }

    case 'note.add': {
      const card = cardOf(board, cmd.cardId);
      const noteId = cmd.noteId ?? ctx.newId();
      if (card.notes.some((n) => n.id === noteId)) throw new CommandError('conflict', `note "${noteId}" exists`);
      card.notes.push({ id: noteId, text: cmd.text, by: structuredClone(ctx.actor), at: ctx.now });
      card.updatedAt = ctx.now;
      return {
        resolved: { ...cmd, noteId },
        inverse: { type: 'note.remove', cardId: card.id, noteId },
        cardIds: [card.id],
      };
    }

    case 'note.remove': {
      const card = cardOf(board, cmd.cardId);
      const index = card.notes.findIndex((n) => n.id === cmd.noteId);
      if (index < 0) throw new CommandError('not_found', `note "${cmd.noteId}" not found`);
      const [note] = card.notes.splice(index, 1);
      card.updatedAt = ctx.now;
      return {
        resolved: cmd,
        inverse: { type: 'note.restore', cardId: card.id, note: note!, index },
        cardIds: [card.id],
      };
    }

    case 'note.restore': {
      const card = cardOf(board, cmd.cardId);
      if (card.notes.some((n) => n.id === cmd.note.id))
        throw new CommandError('conflict', `note "${cmd.note.id}" exists`);
      card.notes.splice(Math.max(0, Math.min(cmd.index, card.notes.length)), 0, structuredClone(cmd.note));
      card.updatedAt = ctx.now;
      return {
        resolved: cmd,
        inverse: { type: 'note.remove', cardId: card.id, noteId: cmd.note.id },
        cardIds: [card.id],
      };
    }

    case 'relation.add': {
      const { typeId, from, to } = cmd.relation;
      cardOf(board, from);
      cardOf(board, to);
      if (from === to) throw new CommandError('invalid', `cannot relate card "${from}" to itself`);
      if (board.relations.some((r) => r.typeId === typeId && r.from === from && r.to === to)) {
        throw new CommandError('conflict', `relation ${typeId} ${from} → ${to} already exists`);
      }
      const id = cmd.relation.id ?? ctx.newId();
      if (board.relations.some((r) => r.id === id)) throw new CommandError('conflict', `relation "${id}" exists`);
      const relation: Relation = { id, typeId, from, to };
      board.relations.push(relation);
      return {
        resolved: { type: 'relation.add', relation: { ...relation } },
        inverse: { type: 'relation.remove', relationId: id },
        cardIds: [from, to],
      };
    }

    case 'relation.remove': {
      const relation = board.relations.find((r) => r.id === cmd.relationId);
      if (!relation) throw new CommandError('not_found', `relation "${cmd.relationId}" not found`);
      board.relations = board.relations.filter((r) => r !== relation);
      return {
        resolved: cmd,
        inverse: { type: 'relation.add', relation },
        cardIds: [relation.from, relation.to],
      };
    }

    case 'relation.reverse': {
      const relation = board.relations.find((r) => r.id === cmd.relationId);
      if (!relation) throw new CommandError('not_found', `relation "${cmd.relationId}" not found`);
      const { typeId, from, to } = relation;
      if (board.relations.some((r) => r.typeId === typeId && r.from === to && r.to === from)) {
        throw new CommandError('conflict', `relation ${typeId} ${to} → ${from} already exists`);
      }
      relation.from = to;
      relation.to = from;
      return { resolved: cmd, inverse: cmd, cardIds: [from, to] };
    }

    case 'relation.retype': {
      const relation = board.relations.find((r) => r.id === cmd.relationId);
      if (!relation) throw new CommandError('not_found', `relation "${cmd.relationId}" not found`);
      const typeId: unknown = cmd.typeId;
      if (typeof typeId !== 'string' || !board.relationTypes.some((t) => t.id === typeId)) {
        throw new CommandError('invalid', `relation type "${String(typeId)}" not found`);
      }
      const { typeId: old, from, to } = relation;
      if (old === typeId) throw new CommandError('invalid', `relation "${relation.id}" already has type "${typeId}"`);
      if (board.relations.some((r) => r.typeId === typeId && r.from === from && r.to === to)) {
        throw new CommandError('conflict', `relation ${typeId} ${from} → ${to} already exists`);
      }
      relation.typeId = typeId;
      return {
        resolved: cmd,
        inverse: { type: 'relation.retype', relationId: relation.id, typeId: old },
        cardIds: [from, to],
      };
    }

    case 'lane.create': {
      const id = cmd.lane.id ?? ctx.newId();
      if (board.lanes.some((l) => l.id === id)) throw new CommandError('conflict', `lane "${id}" already exists`);
      const index = cmd.lane.index ?? board.lanes.length;
      if (!Number.isInteger(index) || index < 0 || index > board.lanes.length) {
        throw new CommandError('invalid', `lane index ${index} is out of range`);
      }
      const height = cmd.lane.height ?? DEFAULT_LANE_H;
      checkHeight(height);
      board.lanes.splice(index, 0, { id, title: cmd.lane.title, height, valueCards: [] });
      return {
        resolved: { type: 'lane.create', lane: { id, title: cmd.lane.title, index, height } },
        inverse: { type: 'lane.delete', laneId: id },
        cardIds: [],
      };
    }

    case 'lane.update': {
      checkPatchKeys(cmd.patch, LANE_PATCHABLE, 'lane');
      const lane = laneOf(board, cmd.laneId);
      const old: { title?: string; height?: number } = {};
      if (cmd.patch.title !== undefined) {
        old.title = lane.title;
        lane.title = cmd.patch.title;
      }
      if (cmd.patch.height !== undefined) {
        checkHeight(cmd.patch.height);
        old.height = lane.height;
        lane.height = cmd.patch.height;
      }
      return { resolved: cmd, inverse: { type: 'lane.update', laneId: lane.id, patch: old }, cardIds: [] };
    }

    case 'lane.growUp': {
      const lane = laneOf(board, cmd.laneId);
      if (!Number.isFinite(cmd.by) || cmd.by === 0) {
        throw new CommandError('invalid', 'lane.growUp needs a finite, non-zero amount');
      }
      lane.height += cmd.by;
      for (const item of [...board.cards, ...clonesOf(board)]) if (item.laneId === lane.id) item.y += cmd.by;
      // The cards keep their place relative to each other: nothing about them changed, so no cardIds.
      return { resolved: cmd, inverse: { type: 'lane.growUp', laneId: lane.id, by: -cmd.by }, cardIds: [] };
    }

    case 'lane.reorder': {
      const current = board.lanes.map((l) => l.id);
      const wanted = new Set(cmd.laneIds);
      if (
        cmd.laneIds.length !== current.length ||
        wanted.size !== current.length ||
        current.some((id) => !wanted.has(id))
      ) {
        throw new CommandError('invalid', 'lane order must contain every existing lane id exactly once');
      }
      board.lanes = cmd.laneIds.map((id) => laneOf(board, id));
      return { resolved: cmd, inverse: { type: 'lane.reorder', laneIds: current }, cardIds: [] };
    }

    case 'lane.delete': {
      const lane = laneOf(board, cmd.laneId);
      const cards = board.cards.filter((c) => c.laneId === lane.id).length;
      if (cards > 0) throw new CommandError('conflict', `lane "${lane.id}" still has ${plural(cards, 'card')}`);
      const clones = clonesOf(board).filter((k) => k.laneId === lane.id).length;
      if (clones > 0) {
        throw new CommandError('conflict', `lane "${lane.id}" still has ${plural(clones, 'linked clone')}`);
      }
      // lane.create cannot carry value cards, so a lane with goals would not be restorable by undo: refuse instead.
      if (lane.valueCards.length > 0) {
        throw new CommandError(
          'conflict',
          `lane "${lane.id}" still has ${plural(lane.valueCards.length, 'value card')}`,
        );
      }
      const widgets = laneWidgets(board, lane.id).length;
      if (widgets > 0) throw new CommandError('conflict', `lane "${lane.id}" still has ${plural(widgets, 'widget')}`);
      const index = board.lanes.indexOf(lane);
      board.lanes.splice(index, 1);
      return {
        resolved: cmd,
        inverse: { type: 'lane.create', lane: { id: lane.id, title: lane.title, index, height: lane.height } },
        cardIds: [],
      };
    }

    case 'valueCard.add': {
      const lane = laneOf(board, cmd.laneId);
      const id = cmd.valueCard.id ?? ctx.newId();
      if (lane.valueCards.some((v) => v.id === id)) throw new CommandError('conflict', `value card "${id}" exists`);
      const index = cmd.index ?? lane.valueCards.length;
      if (!Number.isInteger(index) || index < 0 || index > lane.valueCards.length) {
        throw new CommandError('invalid', `value card index ${index} is out of range`);
      }
      const valueCard: ValueCard = {
        id,
        title: cmd.valueCard.title,
        target: structuredClone(cmd.valueCard.target ?? null),
        achieved: structuredClone(cmd.valueCard.achieved ?? null),
        ...(cmd.valueCard.auto && cmd.valueCard.achieved ? { auto: true } : {}),
      };
      lane.valueCards.splice(index, 0, valueCard);
      return {
        resolved: { ...cmd, index, valueCard: { ...cmd.valueCard, id, target: valueCard.target } },
        inverse: { type: 'valueCard.remove', laneId: lane.id, valueCardId: id },
        cardIds: [],
      };
    }

    case 'valueCard.update': {
      checkPatchKeys(cmd.patch, VALUE_CARD_PATCHABLE, 'value card');
      const valueCard = valueCardOf(laneOf(board, cmd.laneId), cmd.valueCardId);
      const old: { title?: string; target?: ValueCard['target'] } = {};
      if (cmd.patch.title !== undefined) {
        old.title = valueCard.title;
        valueCard.title = cmd.patch.title;
      }
      if (cmd.patch.target !== undefined) {
        old.target = valueCard.target;
        valueCard.target = structuredClone(cmd.patch.target);
      }
      return {
        resolved: cmd,
        inverse: { type: 'valueCard.update', laneId: cmd.laneId, valueCardId: valueCard.id, patch: old },
        cardIds: [],
      };
    }

    case 'valueCard.setAchieved': {
      const valueCard = valueCardOf(laneOf(board, cmd.laneId), cmd.valueCardId);
      const was = valueCard.achieved !== null;
      const wasAuto = valueCard.auto === true;
      if (cmd.achieved !== was) valueCard.achieved = cmd.achieved ? stamp(ctx) : null;
      // Achieving by hand makes it a hand achieve, whatever it was; un-achieving clears the flag.
      if (cmd.achieved && cmd.auto) valueCard.auto = true;
      else delete valueCard.auto;
      return {
        resolved: cmd,
        inverse: {
          type: 'valueCard.setAchieved',
          laneId: cmd.laneId,
          valueCardId: valueCard.id,
          achieved: was,
          ...(wasAuto ? { auto: true } : {}),
        },
        cardIds: [],
      };
    }

    case 'valueCard.remove': {
      const lane = laneOf(board, cmd.laneId);
      const valueCard = valueCardOf(lane, cmd.valueCardId);
      const index = lane.valueCards.indexOf(valueCard);
      lane.valueCards.splice(index, 1);
      return {
        resolved: cmd,
        inverse: { type: 'valueCard.add', laneId: lane.id, valueCard, index },
        cardIds: [],
      };
    }

    case 'zone.add':
    case 'zone.update':
    case 'zone.move':
    case 'zone.remove':
      return applyZone(board, cmd, ctx);

    case 'widget.add':
    case 'widget.update':
    case 'widget.move':
    case 'widget.remove':
      return applyWidgetCommand(board, cmd, ctx);

    case 'clone.add':
    case 'clone.move':
    case 'clone.remove':
    case 'clone.restore':
    case 'clone.noted':
    case 'clone.repoint':
      return applyCloneCommand(board, cmd, ctx);

    // A story map's own commands are applied by its board type, found in the built-in registry (never `ctx.boardTypes`),
    // on new writes and on replay alike: a type's rules run on new writes only, but what it logged must always replay.
    case 'storyMap.add':
    case 'storyMap.place':
    case 'storyMap.setSlice':
    case 'storyMap.addColumn':
    case 'storyMap.removeColumn':
    case 'storyMap.release':
    case 'storyMap.unrelease':
    case 'brainstorm.propose':
    case 'brainstorm.withdraw':
    case 'brainstorm.reject':
    case 'brainstorm.restoreProposal':
    case 'brainstorm.prune':
    case 'brainstorm.accept':
    case 'brainstorm.unaccept':
    case 'brainstorm.breakOpen':
    case 'brainstorm.regather':
    case 'brainstorm.archive':
    case 'brainstorm.restore':
      return BUILT_IN_BOARD_TYPES.get(COMMAND_OWNER[cmd.type])!.apply!(board, cmd, ctx, CORE);

    case 'card.arrive':
      return arriveCards(board, cmd, ctx);
    case 'card.depart':
      return departCards(board, cmd, ctx);
    case 'card.moveToBoard':
      return moveCardsAway(board, cmd, ctx);
    case 'card.moveBack':
      return moveCardsBack(board, cmd, ctx);

    case 'config.update': {
      const patch = cmd.patch;
      checkPatchKeys(patch, CONFIG_PATCHABLE, 'board');
      checkConfigReferences(board, patch);
      // Cleared (null) values of a removed field definition are dropped too, so no card keeps a key for an unknown field.
      for (const id of patch.fields
        ? board.fields.filter((f) => !patch.fields!.some((n) => n.id === f.id)).map((f) => f.id)
        : []) {
        for (const c of board.cards) delete c.fields[id];
      }
      const adopted = Array.isArray(patch.zones) ? followColumns(board, patch.zones) : [];
      const old: Record<string, unknown> = {};
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
        // A board stored before layouts existed has none: undo restores the defaults it was read with.
        old[key] = structuredClone(
          key === 'layout' ? boardLayout(board) : key === 'incomingLinks' ? incomingLinksOf(board) : board[key],
        );
        (board as unknown as Record<string, unknown>)[key] = structuredClone(patch[key]);
      }
      const restore: Command = { type: 'config.update', patch: old };
      // Cards the first columns adopted go back to no column before the columns go, or the removal would be refused.
      const inverse: Command = adopted.length
        ? {
            type: 'batch',
            commands: [
              ...adopted.map(
                (c): Command =>
                  'of' in c
                    ? { type: 'clone.move', cloneId: c.id, laneId: c.laneId, zoneId: null, x: c.x, y: c.y }
                    : { type: 'card.move', cardId: c.id, laneId: c.laneId, zoneId: null, x: c.x, y: c.y },
              ),
              restore,
            ],
          }
        : restore;
      return { resolved: cmd, inverse, cardIds: [] };
    }

    case 'batch': {
      if (!Array.isArray(cmd.commands) || cmd.commands.length === 0) {
        throw new CommandError('invalid', 'batch must contain at least one command');
      }
      // The sync lock is judged on the cards as the batch found them, so no step frees a card for a later one.
      const lock = ctx.syncLock;
      const innerCtx: ApplyContext =
        lock && !ctx.trackerRun
          ? { ...ctx, syncLockedIds: new Set(board.cards.filter((c) => lockedCard(c, lock)).map((c) => c.id)) }
          : ctx;
      const outcomes = cmd.commands.map((inner) => {
        if (inner?.type === 'batch') throw new CommandError('invalid', 'nested batches are not allowed');
        const planned =
          (inner?.type === 'card.moveToBoard' || inner?.type === 'card.moveBack') &&
          isSendBatch(cmd.commands) &&
          (ctx.boardTypes === undefined || ctx.serverNote === true);
        if (
          typeof inner?.type === 'string' &&
          !planned &&
          (inner.type.startsWith('checkIn.') ||
            NOT_BATCHABLE.includes(inner.type) ||
            (ctx.boardTypes !== undefined && NOT_BATCHABLE_NEW.includes(inner.type)))
        ) {
          throw new CommandError('invalid', `${inner.type} cannot be part of a batch`);
        }
        // Inner commands work on the same copy: a later failure throws the whole copy away.
        return apply(board, inner, innerCtx);
      });
      const inverses = outcomes.map((o) => o.inverse);
      // The steps undo last to first. A step whose inverse is itself a batch (a story map place or add, a config.update
      // that adopted cards) contributes its commands in their own order, so the inverse is never a nested batch.
      return {
        resolved: { type: 'batch', commands: outcomes.map((o) => o.resolved) },
        inverse: inverses.every((i) => i !== null)
          ? { type: 'batch', commands: inverses.reverse().flatMap((i) => (i!.type === 'batch' ? i!.commands : [i!])) }
          : null,
        cardIds: outcomes.flatMap((o) => o.cardIds),
      };
    }

    case 'board.retireLegacy': {
      // Replay takes the logged entry as it is; a new one is the migration's alone, and only while there is a group.
      if (ctx.boardTypes !== undefined) {
        if (!ctx.migration) throw serverOnly(cmd.type);
        if (board.legacyClusterId === undefined) {
          throw new CommandError('conflict', `board "${board.id}" has no owning group to retire`);
        }
      }
      delete board.legacyClusterId;
      return { resolved: cmd, inverse: null, cardIds: [] };
    }

    case 'board.delete': {
      if (deletedOf(board)) throw new CommandError('conflict', `board "${board.id}" is already deleted`);
      // A new write stamps it here; replay takes the logged stamp.
      if (ctx.boardTypes !== undefined && cmd.deleted !== undefined) {
        throw new CommandError('invalid', 'a deletion is stamped by the server');
      }
      const deleted = cmd.deleted ?? stamp(ctx);
      board.deleted = structuredClone(deleted);
      return { resolved: { type: 'board.delete', deleted }, inverse: { type: 'board.restore' }, cardIds: [] };
    }

    case 'board.restore': {
      if (!deletedOf(board)) throw new CommandError('conflict', `board "${board.id}" is not deleted`);
      delete board.deleted;
      return { resolved: { type: 'board.restore' }, inverse: { type: 'board.delete' }, cardIds: [] };
    }

    case 'board.addAdmin':
    case 'board.removeAdmin':
    case 'board.addEditor':
    case 'board.removeEditor':
    case 'board.setEditing': {
      const { board: next, inverse } = applyBoardAccessCommand(board, cmd);
      if (next.access) board.access = next.access;
      else delete board.access;
      return { resolved: cmd, inverse, cardIds: [] };
    }

    case 'checkIn.start': {
      if (board.activeCheckIn) throw new CommandError('conflict', 'a check-in is already active');
      const id = cmd.id ?? ctx.newId();
      board.activeCheckIn = { id, startedAt: ctx.now, startedBy: structuredClone(ctx.actor), baseline: cmd.baseline };
      return { resolved: { ...cmd, id }, inverse: null, cardIds: [] };
    }

    case 'checkIn.end': {
      if (!board.activeCheckIn) throw new CommandError('conflict', 'no check-in is active');
      board.lastCheckIn = { id: board.activeCheckIn.id, endedAt: ctx.now };
      board.activeCheckIn = null;
      return { resolved: cmd, inverse: null, cardIds: [] };
    }

    default: {
      const unknown: never = cmd;
      throw new CommandError('invalid', `malformed command: unknown type "${(unknown as { type: string }).type}"`);
    }
  }
}

export function zoneOf(board: Board, zoneId: Id): ZoneDef {
  const zone = board.zones.find((z) => z.id === zoneId);
  if (!zone) throw new CommandError('not_found', `column "${zoneId}" not found`);
  return zone;
}

const ZONE_PATCHABLE: (keyof ZonePatch)[] = ['name', 'description', 'icon', 'image', 'color', 'width'];
const ZONE_LOOK = ['description', 'icon', 'image', 'color'] as const;

/** One column with a patch applied: null clears, and an icon replaces a logo (or the other way round). */
function patchedZone(zone: ZoneDef, patch: ZonePatch): ZoneDef {
  const next: ZoneDef = { ...zone };
  if (patch.name !== undefined) next.name = patch.name;
  for (const key of ZONE_LOOK) {
    const value = patch[key];
    if (value === null) delete next[key];
    else if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
  }
  if (patch.icon != null) delete next.image;
  if (patch.image != null) delete next.icon;
  return next;
}

/** Replaces the columns through `config.update`, so cards follow their column and the first columns adopt cards. */
function withZones(board: Board, zones: ZoneDef[], ctx: ApplyContext, resolved: Command): Outcome {
  const inner = apply(board, { type: 'config.update', patch: { zones } }, ctx);
  return { resolved, inverse: inner.inverse, cardIds: [] };
}

function applyZone(board: Board, cmd: Extract<Command, { type: `zone.${string}` }>, ctx: ApplyContext): Outcome {
  switch (cmd.type) {
    case 'zone.add': {
      const { id: given, ...look } = cmd.zone;
      const id = given ?? ctx.newId();
      if (board.zones.some((z) => z.id === id)) throw new CommandError('conflict', `column "${id}" already exists`);
      const zones = appendColumn(board.zones, { ...look, id }, boardLayout(board).contentWidth);
      return withZones(board, zones, ctx, { ...cmd, zone: { ...cmd.zone, id } });
    }
    case 'zone.update': {
      const zone = zoneOf(board, cmd.zoneId);
      const patch = cmd.patch;
      checkPatchKeys(patch, ZONE_PATCHABLE, 'column');
      let zones = board.zones;
      if (patch.width !== undefined) {
        const min = minColumnWidth(board, zone.id);
        if (typeof patch.width !== 'number' || !Number.isFinite(patch.width) || patch.width < min) {
          throw new CommandError('invalid', `column width must be at least ${min} (narrower would cut off a card)`);
        }
        zones = resizeColumn(zones, zone.id, patch.width);
      }
      zones = zones.map((z) => (z.id === zone.id ? patchedZone(z, patch) : z));
      // Undo puts back only what this edit touched, so a later edit by someone else to another field stays.
      const old: ZonePatch = {};
      if (patch.name !== undefined) old.name = zone.name;
      if (patch.width !== undefined) old.width = zone.width;
      const touched = new Set<(typeof ZONE_LOOK)[number]>(ZONE_LOOK.filter((k) => patch[k] !== undefined));
      if (patch.icon != null) touched.add('image');
      if (patch.image != null) touched.add('icon');
      for (const key of touched) (old as Record<string, unknown>)[key] = zone[key] ?? null;
      withZones(board, zones, ctx, cmd);
      return { resolved: cmd, inverse: { type: 'zone.update', zoneId: zone.id, patch: old }, cardIds: [] };
    }
    case 'zone.move': {
      zoneOf(board, cmd.zoneId);
      if (cmd.step !== -1 && cmd.step !== 1) throw new CommandError('invalid', 'step must be -1 or 1');
      return withZones(board, moveColumn(board.zones, cmd.zoneId, cmd.step), ctx, cmd);
    }
    case 'zone.remove': {
      zoneOf(board, cmd.zoneId);
      return withZones(
        board,
        board.zones.filter((z) => z.id !== cmd.zoneId),
        ctx,
        cmd,
      );
    }
  }
}

function cardOf(board: Board, cardId: Id): Card {
  const card = board.cards.find((c) => c.id === cardId);
  if (card) return card;
  const clone = board.clones?.find((k) => k.id === cardId);
  if (clone) {
    throw new CommandError(
      'invalid',
      `card "${cardId}" is a linked clone of card "${clone.of.cardId}" on board "${clone.of.boardId}": change it on that board`,
    );
  }
  throw new CommandError('not_found', `card "${cardId}" not found`);
}

export function laneOf(board: Board, laneId: Id) {
  const lane = board.lanes.find((l) => l.id === laneId);
  if (!lane) throw new CommandError('not_found', `lane "${laneId}" not found`);
  return lane;
}

function relationEnds(relations: Relation[]): Id[] {
  return relations.flatMap((r) => [r.from, r.to]);
}

/** The synced field a card patch key (or `statusId`) writes. */
const PATCH_FIELD: Record<string, SyncedField> = {
  title: 'title',
  description: 'description',
  statusId: 'status',
  typeId: 'type',
  owner: 'owner',
};

/**
 * Whether the sync lock covers the card: locked when the batch began (so unlinking first frees nothing) or locked now (so
 * a card an earlier step brought back linked is covered too).
 */
const isSyncLocked = (card: Card, ctx: ApplyContext) =>
  ctx.syncLockedIds?.has(card.id) === true || lockedCard(card, ctx.syncLock);

/** A sync from the tracker owns these fields of a linked card: only its own run writes them (design, T2). */
function checkSyncLock(card: Card, fieldOf: Record<string, SyncedField>, keys: string[], ctx: ApplyContext) {
  const lock = ctx.syncLock;
  if (!lock || ctx.trackerRun || !isSyncLocked(card, ctx)) return;
  for (const key of keys) {
    const field = fieldOf[key];
    if (field && lock.fields.includes(field)) {
      throw new CommandError('forbidden', `"${field}" is synced from ${providerLabel(lock.provider)}`);
    }
  }
}

/** Changing to a different status remembers the old one, so toggling Done can go back. */
function setStatus(card: Card, statusId: Id, ctx: ApplyContext) {
  if (statusId !== card.statusId) {
    card.previousStatusId = card.statusId;
    card.statusId = statusId;
  }
  card.updatedAt = ctx.now;
}

/** Agents register themselves on first contact; people must already be on the board. */
function registerAgent(board: Board, agentId: Id) {
  if (!board.agents.some((a) => a.id === agentId)) board.agents.push({ id: agentId, name: agentId });
}

function requirePerson(board: Board, personId: Id) {
  if (!board.people.some((p) => p.id === personId)) throw new CommandError('invalid', `unknown person "${personId}"`);
}

/**
 * A person not yet on the board may join via a config.update that changes nothing but `people`, keeps every existing
 * entry unchanged and in order, and appends exactly themselves. `people` replaces the list wholesale, so a patch built
 * from a stale list (or one that renames or drops someone) is a conflict: refetch and retry.
 */
function isSelfRegistration(board: Board, cmd: Command, personId: Id): boolean {
  if (cmd.type !== 'config.update') return false;
  const { people, ...rest } = cmd.patch;
  if (Object.keys(rest).length > 0 || people === undefined) return false;
  const added = people.filter((p) => !board.people.some((q) => q.id === p.id));
  if (added.length !== 1 || added[0]?.id !== personId) return false;
  const unchanged =
    people.length === board.people.length + 1 &&
    people.at(-1)?.id === personId &&
    board.people.every((p, i) => JSON.stringify(p) === JSON.stringify(people[i]));
  if (!unchanged) throw new CommandError('conflict', 'people changed; refetch and retry');
  return true;
}

function registerActor(board: Board, actor: Actor, cmd: Command) {
  if (actor.kind === 'person') {
    if (board.people.some((p) => p.id === actor.personId)) return;
    if (isSelfRegistration(board, cmd, actor.personId)) return;
    return requirePerson(board, actor.personId);
  }
  if (actor.initiative === 'request') requirePerson(board, actor.onBehalfOf);
  registerAgent(board, actor.agentId);
}

function checkOwner(board: Board, owner: OwnerRef | null) {
  if (!owner) return;
  if (owner.kind === 'person') requirePerson(board, owner.id);
  else registerAgent(board, owner.id);
}

function valueCardOf(lane: { id: Id; valueCards: ValueCard[] }, valueCardId: Id): ValueCard {
  const valueCard = lane.valueCards.find((v) => v.id === valueCardId);
  if (!valueCard) throw new CommandError('not_found', `value card "${valueCardId}" not found in lane "${lane.id}"`);
  return valueCard;
}

/**
 * Cards keep their place inside their column: a column whose x changes takes its cards along, in every lane. Cards
 * without a column (all of them when a board gets its first columns, or one left in a strip older boards had right of
 * the last column) join the column under their centre. Returns the adopted cards.
 * Not a change to the cards (no `cardIds`, no `updatedAt`): the check-in's "changed since" stays about the work.
 */
function followColumns(board: Board, next: ZoneDef[]): (Card | Clone)[] {
  const before = new Map(board.zones.map((z) => [z.id, z.x]));
  const shift = new Map<Id, number>();
  for (const z of next) {
    const was = before.get(z?.id);
    if (was !== undefined && Number.isFinite(z.x) && z.x !== was) shift.set(z.id, z.x - was);
  }
  // Clones sit in a column like cards and move with it.
  const items = (): (Card | Clone)[] => [...board.cards, ...clonesOf(board)];
  for (const c of items()) {
    const dx = c.zoneId === null ? undefined : shift.get(c.zoneId);
    if (dx !== undefined) c.x += dx;
  }
  // Bands as they will be drawn: the last column reaches the lanes' right edge.
  const bands = columnBands({
    ...board,
    zones: next.filter((n) => Number.isFinite(n?.x) && Number.isFinite(n?.width)),
  });
  const adopted: (Card | Clone)[] = [];
  for (const c of items()) {
    if (c.zoneId !== null) continue;
    const centre = c.x + CARD_W / 2;
    const z = bands.find((n) => centre >= n.x && centre < n.x + n.width);
    if (z) {
      c.zoneId = z.id;
      adopted.push(c);
    }
  }
  return adopted;
}

const CLONE_HOST_COMMANDS: readonly string[] = ['clone.add', 'clone.move', 'clone.remove', 'clone.restore'];
const STORY_LAYOUT_COMMANDS: readonly string[] = [
  'storyMap.add',
  'storyMap.place',
  'storyMap.addColumn',
  'storyMap.removeColumn',
];

function touchesLayout(cmd: Command): boolean {
  if (cmd.type === 'batch') return cmd.commands.some(touchesLayout);
  // A departure sets lanes back to their height, which may no longer hold a clone someone moved in.
  if (cmd.type === 'card.depart' || cmd.type === 'card.moveToBoard' || cmd.type === 'card.moveBack') return true;
  if (CLONE_HOST_COMMANDS.includes(cmd.type) || STORY_LAYOUT_COMMANDS.includes(cmd.type)) return true;
  if (cmd.type === 'lane.update') return cmd.patch.height !== undefined;
  return cmd.type === 'config.update' && cmd.patch.layout !== undefined;
}

/**
 * Narrowing the lanes may not cut off a card or a zone. Only a change that makes the content narrower is checked, so a
 * stray card past the edge never blocks a value column resize or a widening; checked on the final board, so the order
 * inside a batch does not matter.
 */
function checkLayoutFits(before: Board, board: Board) {
  const width = board.layout?.contentWidth;
  const min = minContentWidth(board);
  if (typeof width === 'number' && width < boardLayout(before).contentWidth && width < min) {
    throw new CommandError('invalid', `layout: contentWidth ${width} would cut off a card or zone (minimum ${min})`);
  }
  checkClonesFit(before, board);
}

/**
 * A linked clone may not be moved, or its lane shrunk, so that it is cut off. Only clones that moved and lanes that
 * shrank are checked, so adding or restoring one (and an undo) never fails over a lane that was already tight.
 */
function checkClonesFit(before: Board, board: Board) {
  const clones = clonesOf(board);
  if (clones.length === 0) return;
  const lanes = new Map(board.lanes.map((l) => [l.id, l.height]));
  const was = new Map(clonesOf(before).map((k) => [k.id, k]));
  const wasHeight = new Map(before.lanes.map((l) => [l.id, l.height]));
  for (const k of clones) {
    const height = lanes.get(k.laneId);
    if (height === undefined) continue;
    const prev = was.get(k.id);
    const moved = prev !== undefined && (prev.laneId !== k.laneId || prev.x !== k.x || prev.y !== k.y);
    const shrunk = height < (wasHeight.get(k.laneId) ?? height);
    const cut = moved ? cloneCutOff(board, k) : shrunk ? cloneCutOff(board, k, 'bottom') : null;
    if (cut) throw new CommandError('invalid', cut);
  }
}

function checkHeight(height: number) {
  if (!Number.isFinite(height) || height <= 0)
    throw new CommandError('invalid', 'lane height must be a positive number');
}

function plural(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

type ConfigPatch = Extract<Command, { type: 'config.update' }>['patch'];

/** Refuses config edits that would orphan data. Runs before generic validation so the message names the culprit. */
function checkConfigReferences(board: Board, patch: ConfigPatch) {
  const removed = <T extends { id: Id }>(current: T[], next: T[] | undefined) => {
    const keep = new Set((next ?? current).map((i) => i.id));
    return current.filter((i) => !keep.has(i.id)).map((i) => i.id);
  };
  const refuse = (label: string, id: Id, n: number, noun: string) => {
    if (n > 0) throw new CommandError('conflict', `${label} "${id}" is used by ${plural(n, noun)}`);
  };

  for (const id of removed(board.statuses, patch.statuses)) {
    refuse('status', id, board.cards.filter((c) => c.statusId === id || c.previousStatusId === id).length, 'card');
  }
  for (const id of removed(board.types, patch.types)) {
    refuse('type', id, board.cards.filter((c) => c.typeId === id).length, 'card');
  }
  // A code type's id is its link to type data on cards: it can be enabled (set on a simple type) but never changed.
  for (const next of patch.types ?? []) {
    const was = board.types.find((t) => t.id === next.id)?.codeType;
    if (was !== undefined && next.codeType !== was) {
      throw new CommandError('conflict', `type "${next.id}" is the code type "${was}" and cannot be changed`);
    }
  }
  for (const id of removed(board.zones, patch.zones)) {
    refuse('zone', id, placedItems(board).filter((c) => c.zoneId === id).length, 'card');
  }
  for (const id of removed(board.fields, patch.fields)) {
    refuse('field', id, board.cards.filter((c) => c.fields[id] != null).length, 'card');
  }
  for (const id of removed(board.relationTypes, patch.relationTypes)) {
    refuse('relation type', id, board.relations.filter((r) => r.typeId === id).length, 'relation');
  }
  for (const id of removed(board.people, patch.people)) {
    const cards = board.cards.filter(
      (c) => actorsOf(c).some((a) => isPerson(a, id)) || (c.owner?.kind === 'person' && c.owner.id === id),
    );
    refuse('person', id, cards.length, 'card');
    if (otherActors(board).some((a) => isPerson(a, id))) {
      throw new CommandError('conflict', `person "${id}" is used by a value card or the active check-in`);
    }
  }
  for (const id of removed(board.agents, patch.agents)) {
    const cards = board.cards.filter(
      (c) => actorsOf(c).some((a) => isAgent(a, id)) || (c.owner?.kind === 'agent' && c.owner.id === id),
    );
    refuse('agent', id, cards.length, 'card');
    if (otherActors(board).some((a) => isAgent(a, id))) {
      throw new CommandError('conflict', `agent "${id}" is used by a value card or the active check-in`);
    }
  }
}

const isPerson = (a: Actor, id: Id) =>
  a.kind === 'person' ? a.personId === id : a.initiative === 'request' && a.onBehalfOf === id;
const isAgent = (a: Actor, id: Id) => a.kind === 'agent' && a.agentId === id;
const actorsOf = (c: Card): Actor[] => [c.createdBy.by, ...c.notes.map((n) => n.by)];
const otherActors = (board: Board): Actor[] => [
  ...board.lanes.flatMap((l) => l.valueCards.flatMap((v) => (v.achieved ? [v.achieved.by] : []))),
  ...(board.activeCheckIn ? [board.activeCheckIn.startedBy] : []),
];

/** What a board type's `apply` gets of this module: a core step on the same working copy and the lookups that throw. */
const CORE: CoreHelpers = {
  apply,
  laneOf,
  zoneOf,
  cardOf,
  error: (code, message) => new CommandError(code, message),
};
