/**
 * The brainstorm board: a free surface of stickies where an agent (or a person) proposes themes, and the facilitator
 * accepts, rejects or breaks them open. Pure model here; the commands are applied by the board type (see the brainstorm
 * design). Imports nothing from `commands.ts` (no import cycle): the core helpers arrive as an argument of `apply`.
 */
import type { BoardTypeInit, CoreHelpers } from './boardTypes/api';
import type { ApplyContext, Outcome } from './commands';
import { CARD_H, CARD_W, GAP, type Rect, rectsOverlap } from './layout';
import type { Board, Card, ChangeEntry, Command, Id, Stamp } from './types';

export const BRAINSTORM_TYPE = 'brainstorm';
/** The one lane of a brainstorm board (its header is hidden). */
export const IDEAS_LANE = 'ideas';
export const IDEAS_LANE_HEIGHT = 2400;
export const BRAINSTORM_CONTENT_WIDTH = 3200;

/** Where a card sits in the lane. */
export type CardPos = { cardId: Id; x: number; y: number };

/**
 * A pending theme: the stickies it would gather, where its card sits (`at`), where each member was (`homes`) and where
 * it sits while gathered (`gathered`). Logged whole, so an undo restores exactly what was there.
 */
export interface Proposal {
  id: Id;
  title: string;
  description: string;
  cardIds: Id[];
  at: { x: number; y: number };
  homes: Record<Id, { x: number; y: number }>;
  gathered: Record<Id, { x: number; y: number }>;
  createdBy: Stamp;
}

export interface BrainstormState {
  proposals: Proposal[];
}

/** A brainstorm board's state; null on any other board. */
export function brainstormOf(board: Pick<Board, 'brainstorm'>): BrainstormState | null {
  return board.brainstorm ?? null;
}

/** When the board was archived; null while it is live. */
export function archivedOf(board: Pick<Board, 'archived'>): Stamp | null {
  return board.archived ?? null;
}

/** Whether the card is a theme: it holds the stickies it replaced. */
export function isTheme(card: Pick<Card, 'gathered'>): boolean {
  return Array.isArray(card.gathered) && card.gathered.length > 0;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The commands a board viewer may run on their own stickies (call 7). */
export const OWN_STICKY_COMMANDS = ['card.create', 'card.update', 'card.move', 'card.delete', 'card.restore'] as const;
/** What the rule judges: those, and a proposal restore inside the undo of their own drag or deletion (R14). */
export const VIEWER_WRITE_COMMANDS: readonly Command['type'][] = [
  ...OWN_STICKY_COMMANDS,
  'brainstorm.restoreProposal',
  // The ideas lane's height that a sticky write grew (#46), only beside a sticky step: see `liftsLane`.
  'lane.update',
];

/** A sticky this person made: on record as made by them, and not a theme. */
export const madeBy = (card: unknown, personId: Id): boolean => {
  if (!isObject(card) || card.gathered !== undefined || !isObject(card.createdBy)) return false;
  const by = card.createdBy.by;
  return isObject(by) && by.kind === 'person' && by.personId === personId;
};

/** What a viewer's new sticky may say: where it sits and its text (`zoneId` only null, `relatedTo` only empty). */
const STICKY_CREATE_KEYS = new Set(['id', 'laneId', 'title', 'description', 'x', 'y', 'zoneId', 'relatedTo']);
/** What a viewer may change on their own sticky: its text. Owner, type, fields, link and the rest need `write`. */
const STICKY_PATCH_KEYS = new Set(['title', 'description']);

/** A plain sticky in the ideas lane: only the allowed keys, no column, no relations. */
const plainSticky = (card: Record<string, unknown>): boolean =>
  Object.keys(card).every((k) => STICKY_CREATE_KEYS.has(k)) &&
  card.laneId === IDEAS_LANE &&
  (card.zoneId === undefined || card.zoneId === null) &&
  (card.relatedTo === undefined || (Array.isArray(card.relatedTo) && card.relatedTo.length === 0));

/**
 * The own-sticky rule (call 7): whether every card the command touches is a sticky `personId` made, and the command
 * changes only a sticky's text and place. A new sticky qualifies when it is a plain sticky in the ideas lane; an edit
 * only of `title` and `description`; a move only within the ideas lane, outside any column. A restore is admitted by
 * the store only as the exact logged inverse of the latest delete (`checkRestore`); here it must bring back a sticky
 * of theirs, without relations. A batch qualifies only when every step does (a sticky it creates is theirs in later
 * steps); anything else is false, and the command needs the normal `write`. The one exception is a proposal restore
 * that undoes the settle prune of their own sticky (`reversesOwnPrune`, R14/R15, judged against the board's log
 * `changes`), so that drag or deletion is one ⌘Z step.
 */
export function ownStickyWrite(
  board: Board,
  command: Command,
  personId: Id,
  changes?: readonly ChangeEntry[],
): boolean {
  if (!isObject(command)) return false;
  const steps: unknown[] =
    command.type === 'batch' ? ((command as { commands?: unknown }).commands as unknown[]) : [command];
  if (!Array.isArray(steps) || steps.length === 0) return false;
  // Their own stickies this batch moves or brings back: an undo of theirs may put those back in a proposal.
  const returning = new Set<Id>();
  for (const step of steps) {
    if (!isObject(step)) continue;
    if (step.type === 'card.move' && typeof step.cardId === 'string' && madeBy(cardOn(board, step.cardId), personId))
      returning.add(step.cardId);
    if (step.type === 'card.restore' && isObject(step.card) && typeof step.card.id === 'string') {
      if (madeBy(step.card, personId)) returning.add(step.card.id);
    }
  }
  const created = new Set<Id>();
  const own = (cardId: unknown) =>
    typeof cardId === 'string' &&
    (created.has(cardId) ||
      madeBy(
        board.cards.find((c) => c.id === cardId),
        personId,
      ));
  return steps.every((step) => {
    if (!isObject(step)) return false;
    switch (step.type) {
      case 'card.create': {
        const card = step.card;
        if (!isObject(card) || !plainSticky(card)) return false;
        if (typeof card.id === 'string') created.add(card.id);
        return true;
      }
      case 'card.update': {
        const { patch } = step;
        return isObject(patch) && Object.keys(patch).every((k) => STICKY_PATCH_KEYS.has(k)) && own(step.cardId);
      }
      case 'card.move':
        return step.laneId === IDEAS_LANE && step.zoneId === null && own(step.cardId);
      case 'card.delete':
        return own(step.cardId);
      case 'card.restore':
        return madeBy(step.card, personId) && Array.isArray(step.relations) && step.relations.length === 0;
      case 'brainstorm.restoreProposal':
        return reversesOwnPrune(board, step, returning, personId, changes);
      case 'lane.update':
        return liftsLane(board, step, steps);
      default:
        return false;
    }
  });
}

/**
 * A sticky write grows the ideas lane in the same change (#46), so its undo and redo carry the lane's height: admitted
 * only as a height on the ideas lane, beside a sticky step, and never cutting off a sticky the batch leaves in place.
 */
function liftsLane(board: Board, step: Record<string, unknown>, steps: unknown[]): boolean {
  const { patch } = step;
  if (step.laneId !== IDEAS_LANE || !isObject(patch) || Object.keys(patch).join() !== 'height') return false;
  if (typeof patch.height !== 'number') return false;
  const shifted = new Set<unknown>();
  for (const s of steps) {
    if (isObject(s) && (s.type === 'card.move' || s.type === 'card.delete')) shifted.add(s.cardId);
  }
  if (!steps.some((s) => isObject(s) && s.type !== 'lane.update')) return false;
  const height = patch.height;
  const lane = board.lanes.find((l) => l.id === IDEAS_LANE);
  // Growing: only as far as the batch's own stickies reach, which is what the server's growth wrote (a redo).
  if (lane && height > lane.height && height > Math.max(0, ...steps.map(stickyBottom))) return false;
  // Shrinking: never under a sticky the batch leaves in place (a cut-off clone is refused by the apply itself).
  return board.cards.every((c) => c.laneId !== IDEAS_LANE || shifted.has(c.id) || c.y + CARD_H + GAP <= height);
}

/** The lowest bottom a sticky step puts a card at in the ideas lane, or 0. */
function stickyBottom(step: unknown): number {
  if (!isObject(step)) return 0;
  const at =
    step.type === 'card.move' ? step : step.type === 'card.create' || step.type === 'card.restore' ? step.card : null;
  if (!isObject(at) || at.laneId !== IDEAS_LANE || typeof at.y !== 'number') return 0;
  return at.y + CARD_H + GAP;
}

const cardOn = (board: Board, id: Id) => board.cards.find((c) => c.id === id);

/** Whether this card on this board is a theme only its board admin edits, moves or deletes (§5, R14). */
export function themeLocked(board: Pick<Board, 'type'>, card: Pick<Card, 'gathered'>): boolean {
  return board.type === BRAINSTORM_TYPE && isTheme(card);
}

/**
 * The brainstorm type's `adminWrites` (§5, R14): an edit, move or deletion of a theme, or a restore of one (a deletion's
 * undo), a batch's step included, needs `manageBoard`.
 */
export function themeWrite(board: Board, command: Command): boolean {
  if (!isObject(command)) return false;
  const inner: unknown = (command as { commands?: unknown }).commands;
  const steps: unknown[] = command.type === 'batch' ? (Array.isArray(inner) ? inner : []) : [command];
  return steps.some((s) => {
    if (!isObject(s)) return false;
    if (s.type === 'card.update' || s.type === 'card.move' || s.type === 'card.delete') {
      const card = typeof s.cardId === 'string' ? cardOn(board, s.cardId) : undefined;
      return card !== undefined && isTheme(card);
    }
    return s.type === 'card.restore' && isObject(s.card) && isTheme(s.card as Pick<Card, 'gathered'>);
  });
}

/** The steps that remove a proposal, whose logged inverse is a `restoreProposal` (as the store's `checkBrainstormStep`). */
const PROPOSAL_REMOVALS = new Set<unknown>([
  'brainstorm.withdraw',
  'brainstorm.reject',
  'brainstorm.prune',
  'brainstorm.restoreProposal',
]);

/** The latest logged step that removed (or restored) this proposal, with the entry that holds it. */
function latestRemoval(changes: readonly ChangeEntry[], proposalId: Id): { step: Command; entry: ChangeEntry } | null {
  for (let i = changes.length - 1; i >= 0; i--) {
    const entry = changes[i]!;
    const steps = entry.command.type === 'batch' ? entry.command.commands : [entry.command];
    for (let j = steps.length - 1; j >= 0; j--) {
      const step = steps[j]!;
      if (!PROPOSAL_REMOVALS.has(step.type)) continue;
      const id =
        step.type === 'brainstorm.restoreProposal' ? step.proposal?.id : (step as { proposalId?: Id }).proposalId;
      if (id === proposalId) return { step, entry };
    }
  }
  return null;
}

/**
 * Whether a proposal restore in a viewer's batch is the undo of a settle prune their own drag or deletion caused (R14,
 * R15): the latest logged removal of the proposal is a `brainstorm.prune` in an entry written by this person, and every
 * sticky it pruned is one of their own that this batch moves or restores. The restore moves nothing, keeps every member
 * the proposal has now, and each other member it adds back is still inside the outline (one that stayed when the prune
 * withdrew it). The payload itself is pinned to that prune's logged inverse by the store (`checkBrainstormStep`).
 * Without the log nothing is admitted.
 */
function reversesOwnPrune(
  board: Board,
  step: Record<string, unknown>,
  returning: ReadonlySet<Id>,
  personId: Id,
  changes: readonly ChangeEntry[] | undefined,
): boolean {
  const { proposal, moves } = step;
  if (!Array.isArray(moves) || moves.length > 0 || !isObject(proposal) || typeof proposal.id !== 'string') return false;
  if (!Array.isArray(proposal.cardIds) || !isObject(proposal.gathered) || !isPoint(proposal.at)) return false;
  const removal = changes ? latestRemoval(changes, proposal.id) : null;
  if (removal?.step.type !== 'brainstorm.prune') return false;
  const { actor } = removal.entry;
  if (actor.kind !== 'person' || actor.personId !== personId) return false;
  const pruned: unknown = removal.step.cardIds;
  if (!Array.isArray(pruned) || pruned.length === 0 || !pruned.every((id) => returning.has(id as Id))) return false;
  const cardIds = proposal.cardIds as unknown[];
  const now = proposalsOf(board).find((p) => p.id === proposal.id);
  if (now && !now.cardIds.every((id) => cardIds.includes(id))) return false;
  const rect = proposalRect(board, proposal as unknown as Proposal);
  const added = cardIds.filter((id) => !now?.cardIds.includes(id as Id));
  const stayed = (id: unknown) => {
    const card = typeof id === 'string' ? cardOn(board, id) : undefined;
    return card !== undefined && !isTheme(card) && centreIn(rect, card);
  };
  return added.some((id) => returning.has(id as Id)) && added.every((id) => returning.has(id as Id) || stayed(id));
}

/** The problems with the stickies a card holds (`validateBoard`, every board: a theme may arrive on main or a story map). */
export function gatheredErrors(card: Card): string[] {
  const gathered: unknown = card.gathered;
  if (gathered === undefined) return [];
  const w = `card ${card.id}`;
  if (!Array.isArray(gathered)) return [`${w}: gathered must be a list of cards`];
  if (gathered.length === 0) return [`${w}: a theme holds at least one sticky`];
  const errors: string[] = [];
  gathered.forEach((g: unknown, i) => {
    const at = `${w} gathered sticky ${i + 1}`;
    if (!isObject(g)) {
      errors.push(`${at}: must be a card`);
      return;
    }
    if (typeof g.id !== 'string' || g.id === '') errors.push(`${at}: id must be a non-empty string`);
    if (typeof g.title !== 'string' || g.title.trim() === '') errors.push(`${at}: title must be a non-empty string`);
    if (typeof g.description !== 'string') errors.push(`${at}: description must be a string`);
    const by: unknown = isObject(g.createdBy) ? g.createdBy.by : undefined;
    if (!isObject(g.createdBy) || !isObject(by) || typeof g.createdBy.at !== 'string') {
      errors.push(`${at}: createdBy must be a stamp`);
    }
    if (!Array.isArray(g.notes)) errors.push(`${at}: notes must be a list`);
    if (g.gathered !== undefined) errors.push(`${at}: a sticky cannot hold stickies`);
  });
  return errors;
}

const isPoint = (v: unknown): boolean =>
  isObject(v) && typeof v.x === 'number' && Number.isFinite(v.x) && typeof v.y === 'number' && Number.isFinite(v.y);

/** The problems with one stored proposal's shape (everything `proposalRect` and the commands read). */
export function proposalShapeErrors(p: Proposal): string[] {
  const w = `proposal ${String(p.id)}`;
  const errors: string[] = [];
  if (typeof p.title !== 'string' || p.title.trim() === '') errors.push(`${w}: title must be a non-empty string`);
  if (typeof p.description !== 'string') errors.push(`${w}: description must be a string`);
  if (!Array.isArray(p.cardIds) || p.cardIds.some((id) => typeof id !== 'string' || id === '')) {
    errors.push(`${w}: cardIds must be a list of ids`);
    return errors;
  }
  if (new Set(p.cardIds).size !== p.cardIds.length) errors.push(`${w}: cardIds must not repeat a sticky`);
  if (!isPoint(p.at)) errors.push(`${w}: at must be a point`);
  for (const key of ['gathered', 'homes'] as const) {
    const spots: unknown = p[key];
    if (!isObject(spots)) {
      errors.push(`${w}: ${key} must be a record`);
      continue;
    }
    for (const id of p.cardIds) if (!isPoint(spots[id])) errors.push(`${w}: ${key} needs a point for sticky "${id}"`);
  }
  const by: unknown = isObject(p.createdBy) ? p.createdBy.by : undefined;
  if (!isObject(p.createdBy) || !isObject(by) || typeof p.createdBy.at !== 'string') {
    errors.push(`${w}: createdBy must be a stamp`);
  }
  return errors;
}

/** The problems with the brainstorm state and archive record of a board, on every board (`validateBoard`). */
export function brainstormShapeErrors(board: Board): string[] {
  const state: unknown = board.brainstorm;
  const errors: string[] = [];
  const isBrainstorm = board.type === BRAINSTORM_TYPE;
  if (state === undefined) {
    if (isBrainstorm) errors.push(`a "${BRAINSTORM_TYPE}" board needs its brainstorm state`);
  } else if (!isBrainstorm) {
    errors.push('only a brainstorm board has a brainstorm state');
  } else if (!isObject(state) || !Array.isArray(state.proposals)) {
    errors.push('brainstorm: proposals must be a list');
  } else {
    const seen = new Set<string>();
    for (const p of state.proposals as Partial<Proposal>[]) {
      const w = `proposal ${String(p?.id)}`;
      if (!isObject(p) || typeof p.id !== 'string' || p.id === '') {
        errors.push('brainstorm: every proposal needs an id');
        continue;
      }
      if (seen.has(p.id)) errors.push(`${w}: duplicate id`);
      seen.add(p.id);
      errors.push(...proposalShapeErrors(p as Proposal));
    }
  }
  const archived: unknown = board.archived;
  if (archived !== undefined && (!isObject(archived) || typeof archived.at !== 'string' || !isObject(archived.by))) {
    errors.push('archived must be a stamp');
  }
  return errors;
}

/** A brainstorm board starts as one empty lane on a wide surface, no columns and no proposals. */
export function initBrainstorm(board: Board, _input: BoardTypeInit): Board | string[] {
  return {
    ...board,
    type: BRAINSTORM_TYPE,
    lanes: [{ id: IDEAS_LANE, title: 'Ideas', height: IDEAS_LANE_HEIGHT, valueCards: [] }],
    zones: [],
    // No value column: the one lane's header is hidden.
    layout: { headerWidth: 0, contentWidth: BRAINSTORM_CONTENT_WIDTH },
    brainstorm: { proposals: [] },
  };
}

/** A proposal gathers at least this many stickies. */
export const MIN_MEMBERS = 2;
/** The space between gathered stickies, and the margin of a proposal's outline. */
export const GATHER_GAP = 16;

type Point = { x: number; y: number };
type Of<T extends Command['type']> = Extract<Command, { type: T }>;

const proposalsOf = (board: Board): Proposal[] => brainstormOf(board)?.proposals ?? [];

/** The outline of a proposal made of a card at `at` and these gathered cells (top-left corners), with its margin. */
function outline(at: Point, cells: Point[]): Rect {
  const xs = [at.x, ...cells.map((c) => c.x)];
  const ys = [at.y, ...cells.map((c) => c.y)];
  const left = Math.min(...xs) - GATHER_GAP;
  const top = Math.min(...ys) - GATHER_GAP;
  return {
    x: left,
    y: top,
    w: Math.max(...xs) + CARD_W + GATHER_GAP - left,
    h: Math.max(...ys) + CARD_H + GATHER_GAP - top,
  };
}

/**
 * The outline of a pending proposal: its card and every spot it gathered to, with a margin. A member dragged out of
 * it leaves the proposal. Built from what was logged, so it never moves when members come and go.
 */
export function proposalRect(_board: Board, p: Proposal): Rect {
  return outline(p.at, Object.values(p.gathered));
}

/** The stickies as a grid of `ceil(sqrt(n))` columns, centred under a proposal card at `at`. */
function blockAt(ids: Id[], at: Point): Record<Id, Point> {
  const cols = Math.ceil(Math.sqrt(ids.length));
  const width = cols * CARD_W + (cols - 1) * GATHER_GAP;
  const left = Math.round(at.x + CARD_W / 2 - width / 2);
  const top = at.y + CARD_H + GATHER_GAP;
  const gathered: Record<Id, Point> = {};
  ids.forEach((id, i) => {
    gathered[id] = {
      x: left + (i % cols) * (CARD_W + GATHER_GAP),
      y: top + Math.floor(i / cols) * (CARD_H + GATHER_GAP),
    };
  });
  return gathered;
}

function laneSize(board: Board): { width: number; height: number } {
  return {
    width: board.layout?.contentWidth ?? BRAINSTORM_CONTENT_WIDTH,
    height: board.lanes.find((l) => l.id === IDEAS_LANE)?.height ?? IDEAS_LANE_HEIGHT,
  };
}

const fits = (r: Rect, lane: { width: number; height: number }) =>
  r.x >= 0 && r.y >= 0 && r.x + r.w <= lane.width && r.y + r.h <= lane.height;

/**
 * Where a proposal's stickies go: a grid of `ceil(sqrt(n))` columns of card-sized cells, `GATHER_GAP` apart, its top one
 * card height and a gap below the proposal card, centred under it. At `at` when given (it must fit and overlap no pending
 * proposal); otherwise at the members' centroid, moved right one card width at a time until the outline overlaps no
 * pending proposal and stays inside the lane. Throws a plain Error when nothing fits.
 */
export function gatherLayout(board: Board, cardIds: Id[], at?: Point): { at: Point; gathered: Record<Id, Point> } {
  const lane = laneSize(board);
  const others = proposalsOf(board).map((p) => proposalRect(board, p));
  const place = (spot: Point) => {
    const gathered = blockAt(cardIds, spot);
    return { at: spot, gathered, rect: outline(spot, Object.values(gathered)) };
  };
  const free = (rect: Rect) => fits(rect, lane) && !others.some((o) => rectsOverlap(o, rect));

  if (at) {
    const got = place({ x: Math.round(at.x), y: Math.round(at.y) });
    if (!fits(got.rect, lane)) throw new Error('the proposal does not fit there');
    if (!free(got.rect)) throw new Error('the proposal would overlap another proposal');
    return { at: got.at, gathered: got.gathered };
  }

  const cards = cardIds.map((id) => board.cards.find((c) => c.id === id)).filter((c): c is Card => c !== undefined);
  const n = Math.max(1, cards.length);
  const start = {
    x: Math.round(cards.reduce((s, c) => s + c.x, 0) / n),
    y: Math.round(cards.reduce((s, c) => s + c.y, 0) / n),
  };
  // Pull the outline back onto the lane's top, left and bottom edges first (the right edge is checked while sliding).
  let got = place(start);
  start.x += Math.max(0, -got.rect.x);
  start.y += Math.max(0, -got.rect.y);
  got = place(start);
  start.y -= Math.max(0, Math.min(got.rect.y + got.rect.h - lane.height, start.y));
  for (let x = start.x; x <= lane.width; x += CARD_W) {
    got = place({ x, y: start.y });
    if (got.rect.x < 0) continue;
    if (free(got.rect)) return { at: got.at, gathered: got.gathered };
  }
  throw new Error('there is no room for the proposal on the board');
}

const cardPos = (c: Card): Point => ({ x: c.x, y: c.y });

/** Moves cards to the given spots; returns where each one was, in the same order. */
function placeCards(board: Board, moves: readonly CardPos[], now: string, core: CoreHelpers): CardPos[] {
  const before: CardPos[] = [];
  for (const m of moves) {
    const card = core.cardOf(board, m.cardId);
    before.push({ cardId: card.id, x: card.x, y: card.y });
    Object.assign(card, { x: m.x, y: m.y, updatedAt: now });
  }
  return before;
}

function proposalOf(board: Board, id: Id, core: CoreHelpers): Proposal {
  const p = proposalsOf(board).find((q) => q.id === id);
  if (!p) throw core.error('not_found', `proposal "${id}" not found`);
  return p;
}

function stateOf(board: Board, core: CoreHelpers): BrainstormState {
  const state = brainstormOf(board);
  if (!state) throw core.error('invalid', `board "${board.id}" is not a brainstorm board`);
  return state;
}

/**
 * Applies one of the brainstorm board's commands to `board` (already a copy). New writes (the store gives `boardTypes`)
 * compute positions and ids; a replay applies exactly what was logged and never recomputes a layout.
 */
export function applyBrainstormCommand(board: Board, cmd: Command, ctx: ApplyContext, core: CoreHelpers): Outcome {
  const fresh = ctx.boardTypes !== undefined;
  switch (cmd.type) {
    case 'brainstorm.propose':
      return propose(board, cmd, ctx, core, fresh);
    case 'brainstorm.withdraw':
    case 'brainstorm.reject':
      return withdraw(board, cmd, ctx, core, fresh);
    case 'brainstorm.restoreProposal':
      return restoreProposal(board, cmd, ctx, core);
    case 'brainstorm.prune':
      return prune(board, cmd, ctx, core, fresh);
    case 'brainstorm.accept':
      return accept(board, cmd, ctx, core, fresh);
    case 'brainstorm.unaccept':
      return unaccept(board, cmd, ctx, core);
    case 'brainstorm.breakOpen':
      return breakOpen(board, cmd, ctx, core, fresh);
    case 'brainstorm.regather':
      return regather(board, cmd, ctx, core);
    case 'brainstorm.archive':
      return archive(board, cmd, ctx, core, fresh);
    case 'brainstorm.restore':
      return restore(board, cmd, ctx, core);
    default:
      throw core.error('invalid', `"${cmd.type}" is not a brainstorm command`);
  }
}

/** The moves that send a proposal's members home: those still where gathering left them (a withdraw's rule). */
function homeMoves(board: Board, p: Proposal): CardPos[] {
  return p.cardIds.flatMap((id) => {
    const card = board.cards.find((c) => c.id === id);
    const spot = p.gathered[id];
    return card && spot && card.x === spot.x && card.y === spot.y ? [{ cardId: id, ...p.homes[id]! }] : [];
  });
}

/**
 * Closes the session (§9): withdraws every pending proposal (members go home as a withdraw sends them) and stamps the
 * board archived. Its inverse is a restore carrying what it withdrew, so an undo brings the board back exactly.
 */
function archive(board: Board, cmd: Of<'brainstorm.archive'>, ctx: ApplyContext, core: CoreHelpers, fresh: boolean) {
  const state = stateOf(board, core);
  if (archivedOf(board)) throw core.error('conflict', `board "${board.id}" is already archived`);
  let withdrawn: Proposal[];
  let moves: CardPos[];
  let stamp: Stamp;
  if (fresh) {
    withdrawn = structuredClone(state.proposals);
    moves = withdrawn.flatMap((p) => homeMoves(board, p));
    stamp = { by: structuredClone(ctx.actor), at: ctx.now };
  } else {
    if (!Array.isArray(cmd.withdrawn) || !Array.isArray(cmd.moves) || !isObject(cmd.archived)) {
      throw core.error('invalid', 'a logged archive needs what it withdrew, its moves and its stamp');
    }
    ({ withdrawn, moves, archived: stamp } = cmd as Required<Of<'brainstorm.archive'>>);
  }
  const before = placeCards(board, moves, ctx.now, core);
  const gone = new Set(withdrawn.map((p) => p.id));
  state.proposals = state.proposals.filter((p) => !gone.has(p.id));
  board.archived = structuredClone(stamp);
  return {
    resolved: { type: 'brainstorm.archive', withdrawn, moves, archived: stamp },
    inverse: { type: 'brainstorm.restore', proposals: structuredClone(withdrawn), moves: before },
    cardIds: moves.map((m) => m.cardId),
  } satisfies Outcome;
}

/**
 * Lifts the archive. As an archive's undo it also brings back the proposals it withdrew, with their members where they
 * were; the store admits such a restore only as the exact logged inverse of the latest archive (`checkBrainstormStep`).
 */
function restore(board: Board, cmd: Of<'brainstorm.restore'>, ctx: ApplyContext, core: CoreHelpers): Outcome {
  const state = stateOf(board, core);
  if (!archivedOf(board)) throw core.error('conflict', `board "${board.id}" is not archived`);
  const proposals = cmd.proposals ?? [];
  const moves = cmd.moves ?? [];
  if (!Array.isArray(proposals) || !Array.isArray(moves)) {
    throw core.error('invalid', 'a restore carries lists of proposals and moves');
  }
  const taken = new Map(state.proposals.flatMap((p) => p.cardIds.map((id) => [id, p] as const)));
  for (const p of proposals) {
    const bad = isObject(p) ? proposalShapeErrors(p) : ['a proposal must be an object'];
    if (bad.length) throw core.error('invalid', bad.join('; '));
    if (state.proposals.some((q) => q.id === p.id)) throw core.error('conflict', `proposal "${p.id}" is pending`);
    for (const id of p.cardIds) {
      const other = taken.get(id);
      if (other) throw core.error('conflict', `sticky "${id}" is already in proposal "${other.title}"`);
      taken.set(id, p);
    }
  }
  placeCards(board, moves, ctx.now, core);
  state.proposals.push(...structuredClone(proposals));
  delete board.archived;
  return {
    resolved: cmd,
    inverse: { type: 'brainstorm.archive' },
    cardIds: moves.map((m) => m.cardId),
  };
}

/** The writes an archived board still takes: its restore, and the server's own entries for its linked clones (§9). */
const ARCHIVED_WRITES: readonly Command['type'][] = ['brainstorm.restore', 'clone.noted', 'clone.repoint'];

/**
 * The brainstorm type's `checkWrite`: an archived board is read-only for every role, the emergency override included.
 * Asked of the board the write leaves, so the archive itself passes and a restore lifts it; a write batched with an
 * archive is refused with it.
 */
export function refuseArchived(board: Board, resolved: Command): string[] {
  if (!archivedOf(board)) return [];
  const steps = resolved.type === 'batch' ? resolved.commands : [resolved];
  const allowed = (t: Command['type']) => t === 'brainstorm.archive' || ARCHIVED_WRITES.includes(t);
  return steps.every((s) => allowed(s.type)) ? [] : [`board "${board.id}" is archived`];
}

/** What a close leaves on the board unsent: its stickies and themes (cards, not clones), and the pending proposals. */
export function unsentOf(board: Board): { stickies: number; themes: number; proposals: number; total: number } {
  const themes = board.cards.filter(isTheme).length;
  const stickies = board.cards.length - themes;
  return { stickies, themes, proposals: proposalsOf(board).length, total: stickies + themes };
}

function propose(
  board: Board,
  cmd: Of<'brainstorm.propose'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const state = stateOf(board, core);
  if (typeof cmd.title !== 'string' || cmd.title.trim() === '') throw core.error('invalid', 'a proposal needs a title');
  if (typeof cmd.description !== 'string') throw core.error('invalid', 'a proposal needs a description');
  if (!Array.isArray(cmd.cardIds)) throw core.error('invalid', 'cardIds must be a list');
  const seen = new Set<Id>();
  for (const id of cmd.cardIds) {
    if (seen.has(id)) throw core.error('invalid', `sticky "${id}" is listed twice`);
    seen.add(id);
  }
  if (cmd.cardIds.length < MIN_MEMBERS) {
    throw core.error('invalid', `a proposal gathers at least ${MIN_MEMBERS} stickies`);
  }
  const homes: Record<Id, Point> = {};
  for (const id of cmd.cardIds) {
    if (board.clones?.some((k) => k.id === id)) throw core.error('invalid', `"${id}" is a clone, not a sticky`);
    const card = core.cardOf(board, id);
    if (isTheme(card)) throw core.error('invalid', `"${id}" is a theme, not a sticky`);
    const other = state.proposals.find((p) => p.cardIds.includes(id));
    if (other) throw core.error('invalid', `sticky "${id}" is already in proposal "${other.title}"`);
    homes[id] = cardPos(card);
  }

  let proposal: Proposal;
  if (fresh) {
    let layout: ReturnType<typeof gatherLayout>;
    try {
      layout = gatherLayout(board, cmd.cardIds, cmd.at);
    } catch (e) {
      throw core.error('invalid', e instanceof Error ? e.message : String(e));
    }
    proposal = {
      id: ctx.newId(),
      title: cmd.title.trim(),
      description: cmd.description,
      cardIds: [...cmd.cardIds],
      at: layout.at,
      homes,
      gathered: layout.gathered,
      createdBy: { by: structuredClone(ctx.actor), at: ctx.now },
    };
  } else {
    if (!cmd.proposalId || !cmd.at || !cmd.gathered || !cmd.homes || !cmd.createdBy) {
      throw core.error('invalid', 'a logged proposal needs its id, place, positions and author');
    }
    proposal = {
      id: cmd.proposalId,
      title: cmd.title,
      description: cmd.description,
      cardIds: [...cmd.cardIds],
      at: cmd.at,
      homes: cmd.homes,
      gathered: cmd.gathered,
      createdBy: cmd.createdBy,
    };
  }
  if (state.proposals.some((p) => p.id === proposal.id)) {
    throw core.error('conflict', `proposal "${proposal.id}" exists`);
  }
  const moves = proposal.cardIds.map((id) => ({ cardId: id, ...proposal.gathered[id]! }));
  placeCards(board, moves, ctx.now, core);
  state.proposals.push(proposal);
  return {
    resolved: {
      ...cmd,
      title: proposal.title,
      proposalId: proposal.id,
      at: proposal.at,
      homes: proposal.homes,
      gathered: proposal.gathered,
      createdBy: proposal.createdBy,
    },
    inverse: {
      type: 'brainstorm.withdraw',
      proposalId: proposal.id,
      moves: proposal.cardIds.map((id) => ({ cardId: id, ...proposal.homes[id]! })),
    },
    cardIds: [...proposal.cardIds],
  };
}

/** Withdraw and reject differ in who may send them; both remove the proposal and send members home. */
function withdraw(
  board: Board,
  cmd: Of<'brainstorm.withdraw'> | Of<'brainstorm.reject'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const state = stateOf(board, core);
  const p = proposalOf(board, cmd.proposalId, core);
  // Members still where gathering left them go home; one someone moved stays where they put it.
  const moves: CardPos[] = fresh ? homeMoves(board, p) : (cmd.moves ?? []);
  const before = placeCards(board, moves, ctx.now, core);
  state.proposals = state.proposals.filter((q) => q.id !== p.id);
  return {
    resolved: { ...cmd, moves },
    inverse: { type: 'brainstorm.restoreProposal', proposal: structuredClone(p), moves: before },
    cardIds: moves.map((m) => m.cardId),
  };
}

function restoreProposal(
  board: Board,
  cmd: Of<'brainstorm.restoreProposal'>,
  ctx: ApplyContext,
  core: CoreHelpers,
): Outcome {
  const state = stateOf(board, core);
  const { proposal } = cmd;
  if (!isObject(proposal) || typeof proposal.id !== 'string' || proposal.id === '') {
    throw core.error('invalid', 'a proposal needs an id');
  }
  if (!Array.isArray(cmd.moves)) throw core.error('invalid', 'moves must be a list');
  const bad = proposalShapeErrors(proposal);
  if (bad.length) throw core.error('invalid', bad.join('; '));
  if (ctx.boardTypes !== undefined) {
    // A new write (an undo included) carries a proposal the sender could have forged: check it against this board.
    // A member card may be missing: the undo of a deletion restores the proposal before the card.
    if (proposal.cardIds.length < MIN_MEMBERS) {
      throw core.error('invalid', `a proposal gathers at least ${MIN_MEMBERS} stickies`);
    }
    for (const id of proposal.cardIds) {
      if (board.clones?.some((k) => k.id === id)) throw core.error('invalid', `"${id}" is a clone, not a sticky`);
      const card = board.cards.find((c) => c.id === id);
      if (card && isTheme(card)) throw core.error('invalid', `"${id}" is a theme, not a sticky`);
    }
    const pending = state.proposals.find((p) => p.id === proposal.id);
    // A restore over a pending proposal must be the same record: equal title, description, place, author and logged
    // positions. Which members it may carry is not decided here: the store matches the restore against the logged
    // inverse (Task 5), since a redo and a forged removal cannot be told apart without the log.
    const same = (k: 'at' | 'createdBy' | 'gathered' | 'homes' | 'title' | 'description') =>
      JSON.stringify(pending?.[k]) === JSON.stringify(proposal[k]);
    if (
      pending &&
      !(same('at') && same('createdBy') && same('gathered') && same('homes') && same('title') && same('description'))
    ) {
      throw core.error('conflict', `proposal "${proposal.id}" is already pending`);
    }
    const members = new Set(proposal.cardIds);
    const moved = new Set<Id>();
    for (const m of cmd.moves) {
      if (!members.has(m.cardId) || moved.has(m.cardId) || !isPoint(m)) {
        throw core.error('invalid', `"${String(m.cardId)}" cannot be moved by this proposal`);
      }
      moved.add(m.cardId);
    }
  }
  const mine = new Set(proposal.cardIds);
  for (const other of state.proposals) {
    if (other.id === proposal.id) continue;
    const clash = other.cardIds.find((id) => mine.has(id));
    if (clash) throw core.error('conflict', `sticky "${clash}" is already in proposal "${other.title}"`);
  }
  const was = state.proposals.find((p) => p.id === proposal.id);
  const before = placeCards(board, cmd.moves, ctx.now, core);
  const restored = structuredClone(proposal);
  state.proposals = was ? state.proposals.map((p) => (p === was ? restored : p)) : [...state.proposals, restored];
  return {
    resolved: cmd,
    inverse: was
      ? { type: 'brainstorm.restoreProposal', proposal: structuredClone(was), moves: before }
      : { type: 'brainstorm.withdraw', proposalId: proposal.id, moves: before },
    cardIds: cmd.moves.map((m) => m.cardId),
  };
}

function prune(
  board: Board,
  cmd: Of<'brainstorm.prune'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const state = stateOf(board, core);
  const p = proposalOf(board, cmd.proposalId, core);
  if (!Array.isArray(cmd.cardIds) || cmd.cardIds.length === 0) {
    throw core.error('invalid', 'a prune names at least one sticky');
  }
  const gone = new Set(cmd.cardIds);
  if (gone.size !== cmd.cardIds.length) throw core.error('invalid', 'a prune names a sticky twice');
  // A send's prune is the server's, planned with the move it comes before (`prunesFor`, R11): its cards are still here.
  const rect = fresh && !ctx.serverNote ? proposalRect(board, p) : null;
  for (const id of gone) {
    if (!p.cardIds.includes(id)) throw core.error('invalid', `sticky "${id}" is not in proposal "${p.title}"`);
    // A new write may only do what the settle pass does: drop a member that is gone or outside the outline.
    const card = board.cards.find((c) => c.id === id);
    if (rect && card && centreIn(rect, card)) {
      throw core.error('invalid', `sticky "${id}" is still inside proposal "${p.title}"`);
    }
  }
  const remaining = p.cardIds.filter((id) => !gone.has(id));
  const withdrawn = fresh ? remaining.length < MIN_MEMBERS : cmd.withdraw === true;
  const was = structuredClone(p);
  if (withdrawn) state.proposals = state.proposals.filter((q) => q.id !== p.id);
  else p.cardIds = remaining;
  return {
    resolved: { type: 'brainstorm.prune', proposalId: p.id, cardIds: [...cmd.cardIds], withdraw: withdrawn },
    inverse: { type: 'brainstorm.restoreProposal', proposal: was, moves: [] },
    cardIds: [...cmd.cardIds],
  };
}

const taken = (board: Board, id: Id) =>
  board.cards.some((c) => c.id === id) || !!board.clones?.some((k) => k.id === id);

/**
 * Accepting turns a proposal into one theme card at the proposal's spot that holds its stickies whole. The members are
 * the ones on the board in this turn (a pruned one is simply not there). The theme takes the place of its first member in
 * `board.cards`, so an undo puts the stickies back in the same order. On a new write the theme id comes from
 * `ctx.newId` (a redo may carry the id the theme had) and the author is the accepting actor.
 */
function accept(
  board: Board,
  cmd: Of<'brainstorm.accept'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const state = stateOf(board, core);
  const p = proposalOf(board, cmd.proposalId, core);
  const members = p.cardIds.filter((id) => board.cards.some((c) => c.id === id));
  if (members.length === 0) throw core.error('invalid', `proposal "${p.title}" has no stickies left`);
  for (const id of members) {
    if (isTheme(core.cardOf(board, id))) throw core.error('invalid', `"${id}" is a theme, not a sticky`);
  }
  const statusId = board.statuses[0]?.id;
  if (statusId === undefined) throw core.error('invalid', 'board has no statuses');

  let themeId: Id;
  let title: string;
  let description: string;
  let createdBy: Stamp;
  if (fresh) {
    title = typeof cmd.title === 'string' ? cmd.title.trim() : p.title;
    description = cmd.description ?? p.description;
    if (title === '') throw core.error('invalid', 'a theme needs a title');
    if (typeof description !== 'string') throw core.error('invalid', 'a theme needs a description');
    themeId = typeof cmd.themeId === 'string' && cmd.themeId !== '' ? cmd.themeId : ctx.newId();
    createdBy = { by: structuredClone(ctx.actor), at: ctx.now };
  } else {
    if (!cmd.themeId || cmd.title === undefined || cmd.description === undefined || !cmd.createdBy) {
      throw core.error('invalid', 'a logged accept needs its theme id, title, description and author');
    }
    ({ themeId, title, description, createdBy } = {
      themeId: cmd.themeId,
      title: cmd.title,
      description: cmd.description,
      createdBy: cmd.createdBy,
    });
  }
  if (taken(board, themeId)) throw core.error('conflict', `card "${themeId}" already exists`);

  const theme: Card = {
    id: themeId,
    laneId: IDEAS_LANE,
    zoneId: null,
    x: p.at.x,
    y: p.at.y,
    title,
    typeId: null,
    statusId,
    previousStatusId: null,
    priority: null,
    owner: null,
    description,
    fields: {},
    notes: [],
    link: null,
    gathered: members.map((id) => structuredClone(core.cardOf(board, id))),
    createdBy,
    updatedAt: ctx.now,
  };
  const was = structuredClone(p);
  const gone = new Set(members);
  const first = board.cards.findIndex((c) => gone.has(c.id));
  const before = board.cards.slice(0, first).filter((c) => !gone.has(c.id));
  const after = board.cards.slice(first).filter((c) => !gone.has(c.id));
  board.cards = [...before, theme, ...after];
  state.proposals = state.proposals.filter((q) => q.id !== p.id);
  return {
    resolved: { type: 'brainstorm.accept', proposalId: p.id, themeId, title, description, createdBy },
    inverse: { type: 'brainstorm.unaccept', themeId, proposal: was },
    cardIds: [themeId, ...members],
  };
}

/**
 * The undo of an accept: the theme goes and its stickies, as they were, come back with the proposal. On a new write the
 * proposal and the theme are checked for shape and against this board. That they are the ones an accept logged is the
 * store's check (the store matches an undo against the logged inverse, Task 5), not this function's.
 */
function unaccept(board: Board, cmd: Of<'brainstorm.unaccept'>, ctx: ApplyContext, core: CoreHelpers): Outcome {
  const state = stateOf(board, core);
  const { proposal } = cmd;
  const theme = core.cardOf(board, cmd.themeId);
  if (!isTheme(theme)) throw core.error('invalid', `"${theme.id}" is not a theme`);
  if (!isObject(proposal) || typeof proposal.id !== 'string' || proposal.id === '') {
    throw core.error('invalid', 'a proposal needs an id');
  }
  const bad = proposalShapeErrors(proposal);
  if (bad.length) throw core.error('invalid', bad.join('; '));
  const stickies = structuredClone(theme.gathered!);
  if (ctx.boardTypes !== undefined) {
    if (proposal.cardIds.length < MIN_MEMBERS) {
      throw core.error('invalid', `a proposal gathers at least ${MIN_MEMBERS} stickies`);
    }
    const badStickies = gatheredErrors(theme);
    if (badStickies.length) throw core.error('invalid', badStickies.join('; '));
    for (const id of proposal.cardIds) {
      if (board.clones?.some((k) => k.id === id)) throw core.error('invalid', `"${id}" is a clone, not a sticky`);
      const card = board.cards.find((c) => c.id === id);
      if (card && isTheme(card)) throw core.error('invalid', `"${id}" is a theme, not a sticky`);
    }
    for (const s of stickies) {
      if (!proposal.cardIds.includes(s.id)) {
        throw core.error('invalid', `sticky "${s.id}" is not in proposal "${proposal.title}"`);
      }
    }
  }
  if (state.proposals.some((q) => q.id === proposal.id)) {
    throw core.error('conflict', `proposal "${proposal.id}" is already pending`);
  }
  for (const s of stickies) {
    if (taken(board, s.id)) throw core.error('conflict', `card "${s.id}" already exists`);
  }
  const mine = new Set(proposal.cardIds);
  for (const other of state.proposals) {
    const clash = other.cardIds.find((id) => mine.has(id));
    if (clash) throw core.error('conflict', `sticky "${clash}" is already in proposal "${other.title}"`);
  }
  const at = board.cards.findIndex((c) => c.id === theme.id);
  board.cards.splice(at, 1, ...stickies);
  state.proposals = [...state.proposals, structuredClone(proposal)];
  return {
    resolved: cmd,
    inverse: {
      type: 'brainstorm.accept',
      proposalId: proposal.id,
      themeId: theme.id,
      title: theme.title,
      description: theme.description,
    },
    cardIds: [theme.id, ...stickies.map((s) => s.id)],
  };
}

/** How many rings of cells `breakOpenLayout` searches around a theme before it gives up. */
export const BREAK_OPEN_MAX_RINGS = 24;

/**
 * Where a theme's stickies go when it is broken open: gather-size cells (a card plus `GATHER_GAP` apart) in rings around
 * the theme, ring one first, each ring in reading order. A cell is skipped when it overlaps a card (the theme itself is
 * leaving), falls off the lane or was given to an earlier sticky. Throws a plain Error when nothing fits.
 */
export function breakOpenLayout(board: Board, theme: Card): CardPos[] {
  const stickies = theme.gathered ?? [];
  const lane = laneSize(board);
  const stepX = CARD_W + GATHER_GAP;
  const stepY = CARD_H + GATHER_GAP;
  const obstacles: Rect[] = board.cards
    .filter((c) => c.id !== theme.id)
    .map((c) => ({ x: c.x, y: c.y, w: CARD_W, h: CARD_H }));
  const out: CardPos[] = [];
  if (!fits({ x: theme.x, y: theme.y, w: CARD_W, h: CARD_H }, lane)) throw new Error('the theme is outside the lane');
  const maxRing = Math.min(BREAK_OPEN_MAX_RINGS, Math.ceil(Math.max(lane.width / stepX, lane.height / stepY)));
  const tryCell = (i: number, j: number) => {
    if (out.length === stickies.length) return;
    const cell = { x: theme.x + i * stepX, y: theme.y + j * stepY, w: CARD_W, h: CARD_H };
    if (!fits(cell, lane) || obstacles.some((o) => rectsOverlap(o, cell))) return;
    obstacles.push(cell);
    out.push({ cardId: stickies[out.length]!.id, x: cell.x, y: cell.y });
  };
  for (let r = 1; r <= maxRing && out.length < stickies.length; r++) {
    // Only the ring's edge cells, in reading order: the top row, the two sides of each middle row, the bottom row.
    for (let i = -r; i <= r; i++) tryCell(i, -r);
    for (let j = -r + 1; j < r; j++) {
      tryCell(-r, j);
      tryCell(r, j);
    }
    for (let i = -r; i <= r; i++) tryCell(i, r);
  }
  if (out.length < stickies.length) throw new Error('there is no room to break the theme open');
  return out;
}

/** Breaking a theme open puts its stickies back on the board, ids kept, in the theme's place. */
function breakOpen(
  board: Board,
  cmd: Of<'brainstorm.breakOpen'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  stateOf(board, core);
  const theme = core.cardOf(board, cmd.themeId);
  if (!isTheme(theme)) throw core.error('invalid', `"${theme.id}" is not a theme`);
  const stickies = structuredClone(theme.gathered!);
  let moves: CardPos[];
  if (fresh) {
    // Recomputed: a redo's logged positions are not taken on faith.
    try {
      moves = breakOpenLayout(board, theme);
    } catch (e) {
      throw core.error('invalid', e instanceof Error ? e.message : String(e));
    }
  } else {
    moves = cmd.moves ?? [];
    const own = new Set(stickies.map((s) => s.id));
    if (moves.length !== own.size || moves.some((m) => !own.has(m.cardId) || !isPoint(m))) {
      throw core.error('invalid', 'a logged break open needs a place for each sticky');
    }
  }
  for (const s of stickies) {
    if (taken(board, s.id)) throw core.error('conflict', `card "${s.id}" already exists`);
  }
  const spot = new Map(moves.map((m) => [m.cardId, m]));
  const placed = stickies.map((s) => ({ ...s, x: spot.get(s.id)!.x, y: spot.get(s.id)!.y, updatedAt: ctx.now }));
  const at = board.cards.findIndex((c) => c.id === theme.id);
  board.cards.splice(at, 1, ...placed);
  return {
    resolved: { type: 'brainstorm.breakOpen', themeId: theme.id, moves },
    inverse: { type: 'brainstorm.regather', theme: structuredClone(theme) },
    cardIds: [theme.id, ...stickies.map((s) => s.id)],
  };
}

/** The problems with a theme card a client sends, beyond its stickies (`gatheredErrors`). */
function themeShapeErrors(board: Board, theme: Card): string[] {
  const w = `theme ${String(theme.id)}`;
  const errors: string[] = [];
  if (typeof theme.title !== 'string' || theme.title.trim() === '') {
    errors.push(`${w}: title must be a non-empty string`);
  }
  if (typeof theme.description !== 'string') errors.push(`${w}: description must be a string`);
  if (!isPoint(theme)) errors.push(`${w}: x and y must be numbers`);
  if (!board.lanes.some((l) => l.id === theme.laneId)) errors.push(`${w}: lane "${String(theme.laneId)}" not found`);
  if (!board.statuses.some((s) => s.id === theme.statusId)) {
    errors.push(`${w}: status "${String(theme.statusId)}" not found`);
  }
  if (!Array.isArray(theme.notes)) errors.push(`${w}: notes must be a list`);
  const by: unknown = isObject(theme.createdBy) ? theme.createdBy.by : undefined;
  if (!isObject(theme.createdBy) || !isObject(by) || typeof theme.createdBy.at !== 'string') {
    errors.push(`${w}: createdBy must be a stamp`);
  }
  return errors;
}

/**
 * The undo of a break open: the theme comes back and its stickies, which sit on the board, go into it. On a new write
 * the theme is checked for shape and against this board. That it is the one a break open logged is the store's check
 * (Task 5), not this function's.
 */
function regather(board: Board, cmd: Of<'brainstorm.regather'>, ctx: ApplyContext, core: CoreHelpers): Outcome {
  stateOf(board, core);
  const { theme } = cmd;
  if (!isObject(theme) || typeof theme.id !== 'string' || theme.id === '') {
    throw core.error('invalid', 'a theme needs an id');
  }
  if (!isTheme(theme)) throw core.error('invalid', `"${theme.id}" holds no stickies`);
  if (ctx.boardTypes !== undefined) {
    const bad = [...themeShapeErrors(board, theme), ...gatheredErrors(theme)];
    if (bad.length) throw core.error('invalid', bad.join('; '));
  }
  if (taken(board, theme.id)) throw core.error('conflict', `card "${theme.id}" already exists`);
  const ids = new Set(theme.gathered!.map((s) => s.id));
  if (ids.size !== theme.gathered!.length) throw core.error('invalid', 'a theme names a sticky twice');
  const onBoard = [...ids].map((id) => core.cardOf(board, id));
  // The theme stores the cards that sit on the board, not the sender's copies; only the place is the sender's
  // (it is what a later unaccept puts the sticky back at), and it is checked to be a point.
  const stored = theme.gathered!.map((claimed) => {
    const real = onBoard.find((c) => c.id === claimed.id)!;
    if (ctx.boardTypes !== undefined) {
      if (board.clones?.some((k) => k.id === real.id))
        throw core.error('invalid', `"${real.id}" is a clone, not a sticky`);
      if (isTheme(real)) throw core.error('invalid', `"${real.id}" is a theme, not a sticky`);
      if (real.laneId !== IDEAS_LANE)
        throw core.error('invalid', `sticky "${real.id}" is not in the ${IDEAS_LANE} lane`);
      if (!isPoint(claimed)) throw core.error('invalid', `sticky "${real.id}" needs a place`);
      return { ...structuredClone(real), x: claimed.x, y: claimed.y };
    }
    return structuredClone(claimed);
  });
  const placedTheme: Card = { ...structuredClone(theme), gathered: stored };
  const before: CardPos[] = onBoard.map((c) => ({ cardId: c.id, x: c.x, y: c.y }));
  const first = board.cards.findIndex((c) => ids.has(c.id));
  const kept = (cards: Card[]) => cards.filter((c) => !ids.has(c.id));
  board.cards = [...kept(board.cards.slice(0, first)), placedTheme, ...kept(board.cards.slice(first))];
  return {
    resolved: { type: 'brainstorm.regather', theme: placedTheme },
    inverse: { type: 'brainstorm.breakOpen', themeId: theme.id, moves: before },
    cardIds: [theme.id, ...ids],
  };
}

const centreIn = (r: Rect, c: Card) => {
  const cx = c.x + CARD_W / 2;
  const cy = c.y + CARD_H / 2;
  return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
};

/**
 * The prunes a send of `cardIds` makes, to log before its `card.moveToBoard` (R11): each proposal holding a sent card
 * loses it, and is withdrawn when fewer than two members remain. Logged first, its undo comes after the cards are back.
 */
export function prunesFor(board: Board, cardIds: readonly Id[]): Command[] {
  return proposalsOf(board).flatMap((p): Command[] => {
    const leaving = p.cardIds.filter((id) => cardIds.includes(id));
    if (leaving.length === 0) return [];
    const withdraw = p.cardIds.length - leaving.length < MIN_MEMBERS;
    return [{ type: 'brainstorm.prune', proposalId: p.id, cardIds: leaving, withdraw }];
  });
}

/**
 * The proposal restores a send's undo applies after its `card.moveBack` (R11): the logged inverse's restores, each only
 * while its proposal is still as the send's prune left it (pending with the members that remained, or withdrawn with
 * those members still free stickies on the board), and those members are still inside its outline. A proposal decided since (accepted, pruned again, its stickies
 * gathered or proposed elsewhere) stays as it is now: the later decision wins, and the undo still brings the cards back.
 * `board` is the brainstorm board before the undo; `logged` the send's logged batch and `inverse` its logged inverse.
 */
export function sendRestores(board: Board, logged: Command, inverse: Command | null | undefined): Command[] {
  if (logged.type !== 'batch' || inverse?.type !== 'batch') return [];
  const pending = proposalsOf(board);
  const free = (id: Id) =>
    board.cards.some((c) => c.id === id && !isTheme(c)) && !pending.some((p) => p.cardIds.includes(id));
  return inverse.commands.filter((restore) => {
    if (restore.type !== 'brainstorm.restoreProposal') return false;
    const prune = logged.commands.find(
      (c): c is Extract<Command, { type: 'brainstorm.prune' }> =>
        c.type === 'brainstorm.prune' && c.proposalId === restore.proposal.id,
    );
    if (!prune) return false;
    const remained = restore.proposal.cardIds.filter((id) => !prune.cardIds.includes(id));
    // A member that left the outline since would be pruned again by the settle pass, logging a batch [moveBack,
    // restoreProposal, prune] that no replay accepts (R14): the proposal then stays as it is now.
    const rect = proposalRect(board, restore.proposal);
    const inside = (id: Id) => board.cards.some((c) => c.id === id && centreIn(rect, c));
    if (!remained.every(inside)) return false;
    const now = pending.find((p) => p.id === prune.proposalId);
    if (prune.withdraw) return now === undefined && remained.every(free);
    return now !== undefined && JSON.stringify(now.cardIds) === JSON.stringify(remained);
  });
}

/**
 * Settle pass: a member that left the outline (its centre is outside) or the board (deleted) leaves its proposal; a
 * proposal left with fewer than two members is withdrawn, and nothing else moves. A sticky dragged into an outline is
 * never added.
 */
export function pruneProposals(board: Board): Command[] {
  const steps: Command[] = [];
  for (const p of proposalsOf(board)) {
    const rect = proposalRect(board, p);
    const leaving = p.cardIds.filter((id) => {
      const card = board.cards.find((c) => c.id === id);
      return !card || !centreIn(rect, card);
    });
    if (leaving.length === 0) continue;
    steps.push({
      type: 'brainstorm.prune',
      proposalId: p.id,
      cardIds: leaving,
      withdraw: p.cardIds.length - leaving.length < MIN_MEMBERS,
    });
  }
  return steps;
}
