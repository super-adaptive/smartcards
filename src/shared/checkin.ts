import { loggedSteps } from './commands';
import { isLaneClosed } from './derive';
import { statusRole } from './layout';
import type { Board, Card, ChangeEntry, Id } from './types';

export type WalkPos = { laneId: Id; cardId: Id | null }; // cardId null = the lane header stop

export interface CheckInSummary {
  statusChanges: { cardId: Id; from: Id; to: Id; byAgent: boolean }[];
  newCards: { cardId: Id; byAgent: boolean }[];
  goalsAchieved: { laneId: Id; valueCardId: Id }[];
  goalsUnachieved: { laneId: Id; valueCardId: Id }[];
  stillBlocked: Id[];
  byPeople: number;
  byAgents: number;
}

/** Sort key: attention first (status order), then priority 1 to 4, then none; ties by y, then x. */
function rankKey(board: Board, c: Card, asOpen = false): number[] {
  const attention = !asOpen && statusRole(board, c.statusId) === 'attention';
  return [
    attention ? 0 : 1,
    attention ? board.statuses.findIndex((s) => s.id === c.statusId) : 0,
    c.priority ?? 5,
    c.y,
    c.x,
  ];
}

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Open cards of a lane: attention first (status order), then priority 1 to 4, then none; ties by y, then x. */
export function checkInOrder(board: Board, laneId: Id): Id[] {
  return board.cards
    .filter((c) => c.laneId === laneId && ['open', 'attention'].includes(statusRole(board, c.statusId)))
    .map((c) => ({ id: c.id, key: rankKey(board, c) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map((c) => c.id);
}

function allStops(board: Board): WalkPos[] {
  return board.lanes
    .filter((l) => !isLaneClosed(l))
    .flatMap((l) => [
      { laneId: l.id, cardId: null as Id | null },
      ...checkInOrder(board, l.id).map((cardId) => ({ laneId: l.id, cardId })),
    ]);
}

const same = (a: WalkPos, b: WalkPos) => a.laneId === b.laneId && a.cardId === b.cardId;

export function firstStop(board: Board): WalkPos | null {
  return allStops(board)[0] ?? null;
}

/** The walk's final stop, where it rests once nothing follows. */
export function lastStop(board: Board): WalkPos | null {
  return allStops(board).at(-1) ?? null;
}

/** Where a stop sits in the walk: open lane `lane` of `lanes`, open card `card` of `cards` in it (0 = the header). */
export function walkProgress(board: Board, pos: WalkPos): { lane: number; lanes: number; card: number; cards: number } {
  const open = board.lanes.filter((l) => !isLaneClosed(l));
  const order = checkInOrder(board, pos.laneId);
  return {
    lane: open.findIndex((l) => l.id === pos.laneId) + 1,
    lanes: open.length,
    card: pos.cardId ? order.indexOf(pos.cardId) + 1 : 0,
    cards: order.length,
  };
}

export function nextStop(board: Board, pos: WalkPos): WalkPos | null {
  const stops = allStops(board);
  const i = stops.findIndex((s) => same(s, pos));
  return i === -1 ? null : (stops[i + 1] ?? null);
}

export function prevStop(board: Board, pos: WalkPos): WalkPos | null {
  const stops = allStops(board);
  const i = stops.findIndex((s) => same(s, pos));
  return i <= 0 ? null : (stops[i - 1] ?? null);
}

/**
 * After live changes: keep `pos` while it is still a stop; otherwise move on to the next stop after where it was.
 * A card that still exists is placed by where it would rank in its old lane (even if it moved lane or left the walk).
 * A deleted card has no rank left, so the walk resumes at the lane's first card stop. A vanished lane restarts the walk.
 */
export function resolveStop(board: Board, pos: WalkPos): WalkPos | null {
  const stops = allStops(board);
  if (stops.some((s) => same(s, pos))) return pos;
  const laneIndex = board.lanes.findIndex((l) => l.id === pos.laneId);
  if (laneIndex === -1) return firstStop(board);
  const card = pos.cardId ? board.cards.find((c) => c.id === pos.cardId) : undefined;
  const laneStops = stops.filter((s) => s.laneId === pos.laneId && s.cardId !== null);
  if (card) {
    const key = rankKey(board, card, true); // a card that left the walk is ranked as if still open
    const after = laneStops.find(
      (s) => compareKeys(rankKey(board, board.cards.find((x) => x.id === s.cardId)!), key) > 0,
    );
    if (after) return after;
  } else if (pos.cardId && laneStops[0]) {
    return laneStops[0]; // card deleted: its rank is gone, so resume at the lane's first card
  }
  const laterLaneIds = new Set(board.lanes.slice(laneIndex + 1).map((l) => l.id));
  return stops.find((s) => laterLaneIds.has(s.laneId)) ?? null;
}

export function summarizeCheckIn(board: Board, changes: ChangeEntry[], checkInId: Id): CheckInSummary {
  const entries = changes.filter((c) => c.checkInId === checkInId);
  const byAgent = (c: ChangeEntry) => c.actor.kind === 'agent';
  // Starting and ending the meeting is bookkeeping, not a change to the board.
  const counted = entries.filter((e) => !e.command.type.startsWith('checkIn.'));

  const firstFrom = new Map<Id, { from: Id; byAgent: boolean }>();
  const lastActor = new Map<Id, boolean>();
  const newCards: CheckInSummary['newCards'] = [];
  const goalWas = new Map<string, { laneId: Id; valueCardId: Id; was: boolean }>();

  // A batch counts as one change, but each command in it is summarized like a command on its own.
  for (const e of entries) {
    for (const { command: cmd, inverse } of loggedSteps(e)) {
      if ((cmd.type === 'card.setStatus' || cmd.type === 'card.toggleDone') && inverse?.type === 'card.setStatus') {
        if (!firstFrom.has(cmd.cardId)) firstFrom.set(cmd.cardId, { from: inverse.statusId, byAgent: byAgent(e) });
        lastActor.set(cmd.cardId, byAgent(e));
      } else if (cmd.type === 'card.create' && cmd.card.id) {
        newCards.push({ cardId: cmd.card.id, byAgent: byAgent(e) });
      } else if (cmd.type === 'valueCard.setAchieved' && inverse?.type === 'valueCard.setAchieved') {
        const key = `${cmd.laneId}/${cmd.valueCardId}`;
        const was = inverse.achieved; // the inverse holds the state before this change
        if (!goalWas.has(key)) goalWas.set(key, { laneId: cmd.laneId, valueCardId: cmd.valueCardId, was });
      }
    }
  }

  const statusChanges: CheckInSummary['statusChanges'] = [];
  for (const [cardId, { from }] of firstFrom) {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card || card.statusId === from) continue; // deleted, or ended where it began
    statusChanges.push({ cardId, from, to: card.statusId, byAgent: lastActor.get(cardId) ?? false });
  }

  // Like statuses, goals count by their net change: achieved state at the first touch against the state now.
  const goalsAchieved: CheckInSummary['goalsAchieved'] = [];
  const goalsUnachieved: CheckInSummary['goalsUnachieved'] = [];
  for (const { laneId, valueCardId, was } of goalWas.values()) {
    const goal = board.lanes.find((l) => l.id === laneId)?.valueCards.find((v) => v.id === valueCardId);
    if (!goal || (goal.achieved !== null) === was) continue; // removed, or ended where it began
    (was ? goalsUnachieved : goalsAchieved).push({ laneId, valueCardId });
  }

  return {
    statusChanges,
    newCards: newCards.filter((n) => board.cards.some((c) => c.id === n.cardId)),
    goalsAchieved,
    goalsUnachieved,
    stillBlocked: board.cards.filter((c) => statusRole(board, c.statusId) === 'attention').map((c) => c.id),
    byPeople: counted.filter((e) => !byAgent(e)).length,
    byAgents: counted.filter(byAgent).length,
  };
}
