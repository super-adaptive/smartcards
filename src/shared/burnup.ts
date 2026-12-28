/**
 * The burn-up of one value card or one lane (W2 of the lane widgets design):
 * its cards over time, worked out from the board's change log and nothing else. A goal's scope is its linked cards, a
 * lane's every card in it. The log is walked backwards from the board as it is now: each step's inverse says what a
 * card was before it. Only each card's status, lane and goal links are kept, with running counts, so a walk is one
 * pass over the log and each step costs only the cards it touches.
 */
import { loggedSteps } from './commands';
import type { Board, Card, ChangeEntry, Command, Id, StatusRole } from './types';
import { DEFAULT_WEEKS, MAX_WEEKS } from './widgets';

/** What a burn-up follows: one goal's linked cards, or every card of one lane. */
export type BurnupScope = { valueCardId: Id } | { laneId: Id };

export interface BurnupPoint {
  at: string;
  /** Cards in scope, dropped ones left out. */
  scope: number;
  /** Of those, the ones not done. */
  remaining: number;
}

export interface Burnup {
  /** The goal followed; null for a lane's burn-up. */
  valueCardId: Id | null;
  /** The goal's or the lane's title, or null when it is gone. */
  title: string | null;
  /** The goal's lane (null when the goal is gone), or the lane followed. */
  laneId: Id | null;
  now: string;
  /** The velocity window asked for, clamped to 1 to `MAX_WEEKS`. */
  weeks: number;
  scope: number;
  done: number;
  remaining: number;
  /** From the first time anything was in scope to now; empty when nothing ever was. */
  points: BurnupPoint[];
  /** Completions per week, oldest first, over the weeks counted (at most `weeks`, fewer for a younger goal). */
  weekly: number[];
  /** The mean of `weekly`: cards per week. */
  velocity: number;
  /** Cards that came into and left the scope within the weeks counted. */
  added: number;
  removed: number;
  /** When the remaining cards will likely be done; null when nothing remains or nothing was completed. */
  estimate: { at: string; earliest: string; latest: string | null } | null;
}

const WEEK = 7 * 24 * 3600 * 1000;
const HOUR = 3600 * 1000;
const MAX_POINTS = 400;

interface CardState {
  statusId: Id;
  laneId: Id;
  links: Id[];
}

interface Event {
  at: number;
  iso: string;
  scope: number;
  remaining: number;
  completed: number;
  added: number;
  removed: number;
}

const stateOf = (card: Pick<Card, 'statusId' | 'laneId' | 'valueCardIds'>): CardState => ({
  statusId: card.statusId,
  laneId: card.laneId,
  links: [...(card.valueCardIds ?? [])],
});

/** Sets a card's state before a step (null: it was not on the board). */
type Setter = (id: Id, before: CardState | null) => void;

/**
 * What one logged step says the touched cards were before it, given to `set`; `get` reads them as they are after it.
 * `arrived` gives the state a card arrived with, for an undone arrival.
 */
function stepBack(
  get: (id: Id) => CardState | undefined,
  set: Setter,
  command: Command,
  inverse: Command | null,
  arrived: (id: Id) => CardState | undefined,
) {
  switch (command.type) {
    case 'card.create':
      if (command.card.id) set(command.card.id, null);
      return;
    case 'card.restore':
      set(command.card.id, null);
      return;
    case 'card.delete':
      if (inverse?.type === 'card.restore') set(inverse.card.id, stateOf(inverse.card));
      return;
    case 'card.setStatus':
    case 'card.toggleDone': {
      const was = get(command.cardId);
      if (was && inverse?.type === 'card.setStatus') set(command.cardId, { ...was, statusId: inverse.statusId });
      return;
    }
    case 'card.move': {
      const was = get(command.cardId);
      if (was && inverse?.type === 'card.move') set(command.cardId, { ...was, laneId: inverse.laneId });
      return;
    }
    case 'card.update': {
      const was = get(command.cardId);
      const links = inverse?.type === 'card.update' ? inverse.patch.valueCardIds : undefined;
      if (was && links !== undefined) set(command.cardId, { ...was, links: [...links] });
      return;
    }
    case 'card.arrive':
      for (const c of command.cards) set(c.id, null);
      return;
    case 'card.depart':
      // An undone arrival: the cards were not changed since they arrived, or the undo would have been refused. So they
      // were here as they arrived (without goal links: links never cross boards).
      for (const id of command.cardIds) set(id, arrived(id) ?? { statusId: '', laneId: '', links: [] });
      return;
    case 'card.moveToBoard':
      for (const c of command.moved?.cards ?? []) set(c.id, stateOf(c));
      for (const ref of command.moved?.valueRefs ?? []) {
        const was = get(ref.cardId);
        if (was) set(ref.cardId, { ...was, links: [...ref.valueCardIds] });
      }
      return;
    case 'card.moveBack':
      for (const c of command.moved?.cards ?? []) set(c.id, null);
      return;
    default:
      return;
  }
}

/**
 * The burn-up of `scope` on `board`, from `changes` (the board's whole log, oldest first). `now` is the end of the
 * series and of the velocity window.
 */
export function burnup(
  board: Board,
  changes: readonly ChangeEntry[],
  scope: BurnupScope,
  opts: { now: string; weeks?: number },
): Burnup {
  const weeks = Math.min(MAX_WEEKS, Math.max(1, Math.round(opts.weeks ?? DEFAULT_WEEKS)));
  const now = Date.parse(opts.now);
  const roles = new Map<Id, StatusRole>(board.statuses.map((s) => [s.id, s.role]));
  const valueCardId = 'valueCardId' in scope ? scope.valueCardId : null;
  const laneScope = 'laneId' in scope ? scope.laneId : null;
  const follows = (s: CardState) => (valueCardId !== null ? s.links.includes(valueCardId) : s.laneId === laneScope);
  const inScope = (s: CardState | undefined): s is CardState =>
    s !== undefined && follows(s) && roles.get(s.statusId) !== 'dropped';
  // Each undone arrival's cards as they arrived (the latest arrival before it), keyed by the entry's index.
  const arrivals = new Map<number, Map<Id, CardState>>();
  const lastArrived = new Map<Id, CardState>();
  changes.forEach((entry, i) => {
    for (const { command } of loggedSteps(entry)) {
      if (command.type === 'card.arrive') for (const c of command.cards) lastArrived.set(c.id, stateOf(c));
      if (command.type === 'card.depart') {
        const at = arrivals.get(i) ?? new Map<Id, CardState>();
        for (const id of command.cardIds) {
          const was = lastArrived.get(id);
          if (was) at.set(id, was);
        }
        arrivals.set(i, at);
      }
    }
  });
  const isDone = (s: CardState | undefined) => inScope(s) && roles.get(s.statusId) === 'done';

  const state = new Map<Id, CardState>(board.cards.map((c) => [c.id, stateOf(c)]));
  let inside = 0;
  let done = 0;
  const tally = (s: CardState | undefined, sign: 1 | -1) => {
    if (inScope(s)) inside += sign;
    if (isDone(s)) done += sign;
  };
  for (const s of state.values()) tally(s, 1);
  const current = { scope: inside, done };

  // Walking back: each entry's point (the counts after it), its completions and its scope changes.
  const backwards: Event[] = [];
  for (let i = changes.length - 1; i >= 0; i--) {
    const entry = changes[i]!;
    const after = { scope: inside, done };
    // The touched cards as they were after the entry, recorded at their first change in the walk.
    const afterStates = new Map<Id, CardState | undefined>();
    const set: Setter = (id, before) => {
      const was = state.get(id);
      if (!afterStates.has(id)) afterStates.set(id, was);
      tally(was, -1);
      if (before) state.set(id, before);
      else state.delete(id);
      tally(before ?? undefined, 1);
    };
    const steps = loggedSteps(entry);
    for (let s = steps.length - 1; s >= 0; s--) {
      stepBack(
        (id) => state.get(id),
        set,
        steps[s]!.command,
        steps[s]!.inverse,
        (id) => arrivals.get(i)?.get(id),
      );
    }
    let completed = 0;
    let added = 0;
    let removed = 0;
    for (const [id, a] of afterStates) {
      const b = state.get(id);
      if (inScope(a) && !inScope(b)) added++;
      if (!inScope(a) && inScope(b)) removed++;
      if (isDone(a) && b !== undefined && roles.get(b.statusId) !== 'done') completed++;
      if (isDone(b) && inScope(a) && roles.get(a.statusId) !== 'done') completed--;
    }
    if (inside === after.scope && done === after.done && completed === 0) continue;
    backwards.push({
      at: Date.parse(entry.at),
      iso: entry.at,
      scope: after.scope,
      remaining: after.scope - after.done,
      completed,
      added,
      removed,
    });
  }

  const events = backwards.reverse();
  // What is left is the board before its first entry; it shows when it already held linked cards.
  const points: BurnupPoint[] = [];
  if (inside > 0 && changes.length > 0) points.push({ at: changes[0]!.at, scope: inside, remaining: inside - done });
  for (const e of events) {
    if (points.length === 0 && e.scope === 0) continue;
    points.push({ at: e.iso, scope: e.scope, remaining: e.remaining });
  }
  if (points.length > 0) points.push({ at: opts.now, scope: current.scope, remaining: current.scope - current.done });

  const begun = points.length ? Date.parse(points[0]!.at) : now;
  const counted = Math.min(weeks, Math.max(1, Math.ceil((now - begun) / WEEK)));
  const from = now - counted * WEEK;
  const weekly = new Array<number>(counted).fill(0);
  let added = 0;
  let removed = 0;
  for (const e of events) {
    if (e.at < from || e.at > now) continue;
    const slot = Math.min(counted - 1, Math.max(0, Math.ceil((e.at - from) / WEEK) - 1));
    weekly[slot] = weekly[slot]! + e.completed;
    added += e.added;
    removed += e.removed;
  }
  const velocity = weekly.reduce((s, n) => s + n, 0) / counted;
  const remaining = current.scope - current.done;
  const inWeeks = (w: number) => new Date(now + Math.round(w * WEEK)).toISOString();
  const fastest = Math.max(...weekly);
  const slowest = Math.min(...weekly);
  const estimate =
    remaining > 0 && velocity > 0
      ? {
          at: inWeeks(remaining / velocity),
          earliest: inWeeks(remaining / fastest),
          latest: slowest > 0 ? inWeeks(remaining / slowest) : null,
        }
      : null;

  const lane =
    valueCardId !== null
      ? board.lanes.find((l) => l.valueCards.some((v) => v.id === valueCardId))
      : board.lanes.find((l) => l.id === laneScope);
  return {
    valueCardId,
    title: (valueCardId !== null ? lane?.valueCards.find((v) => v.id === valueCardId)?.title : lane?.title) ?? null,
    laneId: valueCardId !== null ? (lane?.id ?? null) : laneScope,
    now: opts.now,
    weeks,
    scope: current.scope,
    done: current.done,
    remaining,
    points: thin(points),
    weekly,
    velocity,
    added,
    removed,
    estimate,
  };
}

/** Above `MAX_POINTS`, the last point of each hour (the first and the last point always stay). */
function thin(points: BurnupPoint[]): BurnupPoint[] {
  if (points.length <= MAX_POINTS) return points;
  const kept: BurnupPoint[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const hour = Math.floor(Date.parse(points[i]!.at) / HOUR);
    const next = Math.floor(Date.parse(points[i + 1]!.at) / HOUR);
    if (hour !== next) kept.push(points[i]!);
  }
  kept.push(points.at(-1)!);
  return kept;
}
