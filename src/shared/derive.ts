import { statusRole } from './layout';
import type { Baseline, Board, Card, ChangeEntry, Id, Lane } from './types';

export { statusRole };

export function isClosedStatus(board: Board, statusId: Id): boolean {
  const role = statusRole(board, statusId);
  return role === 'done' || role === 'dropped';
}

export function laneCards(board: Board, laneId: Id): Card[] {
  return board.cards.filter((c) => c.laneId === laneId);
}

/** Card count per status in status order; statuses without cards are omitted. */
export function laneRollup(board: Board, laneId: Id): { statusId: Id; count: number }[] {
  const cards = laneCards(board, laneId);
  return board.statuses
    .map((s) => ({ statusId: s.id, count: cards.filter((c) => c.statusId === s.id).length }))
    .filter((r) => r.count > 0);
}

/** A lane is closed once it has at least one value card and every value card is achieved. */
export function isLaneClosed(lane: Lane): boolean {
  return lane.valueCards.length > 0 && lane.valueCards.every((v) => v.achieved !== null);
}

export function closedLaneIds(board: Board): Set<Id> {
  return new Set(board.lanes.filter(isLaneClosed).map((l) => l.id));
}

/** Open lane with cards that are all done or dropped: a prompt to tick off its goals. */
export function isReadyToClose(board: Board, laneId: Id): boolean {
  const lane = board.lanes.find((l) => l.id === laneId);
  if (!lane || isLaneClosed(lane)) return false;
  const cards = laneCards(board, laneId);
  return cards.length > 0 && cards.every((c) => isClosedStatus(board, c.statusId));
}

interface Adjacency {
  upstream: Map<Id, Id[]>;
  downstream: Map<Id, Id[]>;
}
// Built once per relations array (boards are replaced, not mutated), so a chain lookup is O(chain), not O(relations).
const adjacencyCache = new WeakMap<Board['relations'], Adjacency>();

export function adjacency(board: Board): Adjacency {
  let adj = adjacencyCache.get(board.relations);
  if (!adj) {
    adj = { upstream: new Map(), downstream: new Map() };
    const push = (map: Map<Id, Id[]>, key: Id, value: Id) => {
      const list = map.get(key);
      if (list) list.push(value);
      else map.set(key, [value]);
    };
    for (const r of board.relations) {
      push(adj.upstream, r.to, r.from);
      push(adj.downstream, r.from, r.to);
    }
    adjacencyCache.set(board.relations, adj);
  }
  return adj;
}

/** The card plus everything transitively upstream (`from` side) and downstream (`to` side) of it. */
export function relationChain(board: Board, cardId: Id): Set<Id> {
  const adj = adjacency(board);
  const chain = new Set<Id>([cardId]);
  for (const edges of [adj.upstream, adj.downstream]) {
    const seen = new Set<Id>([cardId]);
    const queue = [cardId];
    while (queue.length) {
      for (const id of edges.get(queue.pop()!) ?? []) {
        if (!seen.has(id)) {
          seen.add(id);
          chain.add(id);
          queue.push(id);
        }
      }
    }
  }
  return chain;
}

/** Cards touched by changes strictly after `sinceIso`. */
export function changedCardIds(changes: ChangeEntry[], sinceIso: string): Set<Id> {
  const since = Date.parse(sinceIso);
  const ids = new Set<Id>();
  for (const change of changes) {
    if (Date.parse(change.at) > since) for (const id of change.cardIds) ids.add(id);
  }
  return ids;
}

/** Start of the "what changed" window, or null when there is no earlier check-in to compare with. */
export function baselineTime(board: Board, baseline: Baseline, nowIso: string): string | null {
  if (baseline.kind === 'lastCheckIn') return board.lastCheckIn?.endedAt ?? null;
  return new Date(Date.parse(nowIso) - baseline.hours * 3_600_000).toISOString();
}

/** Cards linked to a value card (any status). */
export function linkedCardIds(board: Board, valueCardId: Id): Id[] {
  return board.cards.filter((c) => c.valueCardIds?.includes(valueCardId)).map((c) => c.id);
}

/** Done / all linked cards per value card, dropped cards left out of both; value cards without links are absent. */
export function allLinkedProgress(board: Board): Map<Id, { done: number; total: number }> {
  const result = new Map<Id, { done: number; total: number }>();
  const roles = new Map(board.statuses.map((s) => [s.id, s.role]));
  for (const card of board.cards) {
    if (!card.valueCardIds?.length) continue;
    const role = roles.get(card.statusId);
    for (const id of card.valueCardIds) {
      const p = result.get(id) ?? { done: 0, total: 0 };
      result.set(id, p);
      if (role === 'dropped') continue;
      p.total++;
      if (role === 'done') p.done++;
    }
  }
  return result;
}

/** Progress of one value card from its linked cards, or null when nothing is linked to it. */
export function linkedProgress(board: Board, _laneId: Id, valueCardId: Id): { done: number; total: number } | null {
  return allLinkedProgress(board).get(valueCardId) ?? null;
}
