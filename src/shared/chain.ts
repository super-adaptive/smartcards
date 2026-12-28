import { blockingStatusIds, linkDependency, linkWaitingOn, relationTypeFlags, relationWaitingOn } from './blocking';
import { cardIndex } from './cardIndex';
import { clonesOf } from './clones';
import { adjacency, isClosedStatus } from './derive';
import type { CanvasLink, CardRef } from './links';
import type { Board, Id } from './types';

/** Which part of the chain is shown: all of it (UR7), what the root depends on, or what depends on it. */
export type ChainMode = 'full' | 'up' | 'down';

/** The chain of a selected card, with its root blocks and the cards they hold up (highlighting design 2.1–2.2). */
export interface ChainMarks {
  /** The mode the chain was walked in (chain-modes design 2.3). */
  mode: ChainMode;
  /** Per board id: card ids on the owner board and clone ids on host boards that are in the chain. */
  cards: Map<Id, Set<Id>>;
  /** Root blocks; same id space as `cards`, a subset of it. */
  roots: Map<Id, Set<Id>>;
  /** Impacted cards; same id space as `cards`, a subset of it. A card in both is drawn as root. */
  impacted: Map<Id, Set<Id>>;
  /** Chain nodes, a card and its clones counted once. */
  cardCount: number;
  /** Root cards on their owner boards, in `boards` iteration order, then index in `board.cards`. */
  rootRefs: CardRef[];
}

const keyOf = (ref: CardRef): string => `${ref.boardId}\u0000${ref.cardId}`;

function push<K, V>(map: Map<K, V[]>, at: K, value: V): void {
  const list = map.get(at);
  if (list) list.push(value);
  else map.set(at, [value]);
}

function addTo(map: Map<Id, Set<Id>>, boardId: Id, id: Id): void {
  const set = map.get(boardId);
  if (set) set.add(id);
  else map.set(boardId, new Set([id]));
}

const relationBlockerCache = new WeakMap<
  Board['relations'],
  { types: Board['relationTypes']; byWaiting: Map<Id, Id[]> }
>();
const dependencyCache = new WeakMap<
  Board['relations'],
  { types: Board['relationTypes']; dependsOn: Map<Id, Id[]>; dependants: Map<Id, Id[]> }
>();

/**
 * Per board, along the dependency direction of each relation's type: the cards each card depends on, and its
 * dependants. A type without a direction counts in its drawn direction (`from` upstream). Cached like the blockers.
 */
function dependencyOf(board: Board): { dependsOn: Map<Id, Id[]>; dependants: Map<Id, Id[]> } {
  const hit = dependencyCache.get(board.relations);
  if (hit && hit.types === board.relationTypes) return hit;
  const flags = relationTypeFlags(board);
  const dependsOn = new Map<Id, Id[]>();
  const dependants = new Map<Id, Id[]>();
  for (const r of board.relations) {
    const fromDepends = flags.dependency.get(r.typeId) === 'from-depends';
    const waiting = fromDepends ? r.from : r.to;
    const blocker = fromDepends ? r.to : r.from;
    push(dependsOn, waiting, blocker);
    push(dependants, blocker, waiting);
  }
  const out = { types: board.relationTypes, dependsOn, dependants };
  dependencyCache.set(board.relations, out);
  return out;
}

type Walk = 'drawnUp' | 'drawnDown' | 'up' | 'down';

/** What the blocking rule needs of the loaded boards and links, read through each board's flags (one place). */
function blockingWorld(boards: ReadonlyMap<Id, Board>, links: readonly CanvasLink[]) {
  const statusOf = (ref: CardRef): { board: Board; statusId: Id } | undefined => {
    const board = boards.get(ref.boardId);
    const card = board ? cardIndex(board).get(ref.cardId) : undefined;
    return board && card ? { board, statusId: card.statusId } : undefined;
  };
  const exists = (ref: CardRef): boolean => statusOf(ref) !== undefined;
  const isOpen = (ref: CardRef): boolean => {
    const found = statusOf(ref);
    return !!found && !isClosedStatus(found.board, found.statusId);
  };
  /** A card whose status holds it up on its own (status flags; by default only `blocked`). */
  const blockingStatus = (ref: CardRef): boolean => {
    const found = statusOf(ref);
    return !!found && blockingStatusIds(found.board).has(found.statusId);
  };

  // Active links with both ends present: neighbours both ways, along dependency, and blockers by their waiting end.
  const linked: Record<Walk, Map<string, CardRef[]>> = {
    drawnUp: new Map(),
    drawnDown: new Map(),
    up: new Map(),
    down: new Map(),
  };
  const linkBlockers = new Map<string, CardRef[]>();
  for (const l of links) {
    if (l.state !== 'active' || !exists(l.from) || !exists(l.to)) continue;
    push(linked.drawnDown, keyOf(l.from), l.to);
    push(linked.drawnUp, keyOf(l.to), l.from);
    const fromDepends = linkDependency(l.typeId) === 'from-depends';
    const waiting = fromDepends ? l.from : l.to;
    const blocker = fromDepends ? l.to : l.from;
    push(linked.up, keyOf(waiting), blocker);
    push(linked.down, keyOf(blocker), waiting);
    const pair = linkWaitingOn(l.typeId, l.from, l.to);
    if (pair) push(linkBlockers, keyOf(pair.waiting), pair.blocker);
  }

  // Per board: the cards each card waits on over its blocking relations. Cached across calls on the identity of
  // `board.relations` (and of `relationTypes`, whose flags decide what counts); statuses are checked at lookup.
  const relationBlockersOf = (board: Board): Map<Id, Id[]> => {
    const hit = relationBlockerCache.get(board.relations);
    if (hit && hit.types === board.relationTypes) return hit.byWaiting;
    const byWaiting = new Map<Id, Id[]>();
    for (const r of board.relations) {
      const pair = relationWaitingOn(board, r.typeId, r.from, r.to);
      if (pair) push(byWaiting, pair.waiting, pair.blocker);
    }
    relationBlockerCache.set(board.relations, { types: board.relationTypes, byWaiting });
    return byWaiting;
  };
  const blockersOf = (ref: CardRef): CardRef[] => {
    const out = [...(linkBlockers.get(keyOf(ref)) ?? [])];
    const board = boards.get(ref.boardId);
    if (board) {
      for (const cardId of relationBlockersOf(board).get(ref.cardId) ?? []) out.push({ boardId: ref.boardId, cardId });
    }
    return out.filter(exists);
  };
  /** A card's neighbours for one direction of a walk, over relations and active links. */
  const neighbours = (at: CardRef, how: Walk): CardRef[] => {
    const next = [...(linked[how].get(keyOf(at)) ?? [])];
    const board = boards.get(at.boardId);
    if (board) {
      let ids: Id[] | undefined;
      if (how === 'drawnUp' || how === 'drawnDown') {
        const adj = adjacency(board);
        ids = (how === 'drawnDown' ? adj.downstream : adj.upstream).get(at.cardId);
      } else {
        const dep = dependencyOf(board);
        ids = (how === 'down' ? dep.dependants : dep.dependsOn).get(at.cardId);
      }
      for (const cardId of ids ?? []) {
        const ref = { boardId: at.boardId, cardId };
        if (exists(ref)) next.push(ref);
      }
    }
    return next;
  };
  return { isOpen, blockingStatus, blockersOf, neighbours };
}

/** Everything reachable from `holders` over one or more `succ` edges. */
function reachFrom(holders: Iterable<string>, succ: ReadonlyMap<string, string[]>): Set<string> {
  const reached = new Set<string>();
  const queue = [...holders];
  while (queue.length) {
    for (const k of succ.get(queue.pop()!) ?? []) {
      if (reached.has(k)) continue;
      reached.add(k);
      queue.push(k);
    }
  }
  return reached;
}

/**
 * The chain of `root` across the canvas and what blocks in it. `root` may be a clone; its card's chain is taken.
 *
 * 1. The walk. `full`: the card plus everything transitively upstream and downstream of it along the drawn direction
 *    of each board's relations and every active link (two directed walks, so siblings are not in it). `up`: what the
 *    card depends on, transitively, along each type's dependency direction; `down`: what depends on it. A type
 *    without a direction counts in its drawn direction. Every walk ends on cycles.
 * 2. Every open card that blocks an open chain card joins, transitively, following blocking edges only. In `up` and
 *    `down` these cards decide the marks but are not shown (nor counted) unless the walk reached them.
 * 3. Over the blocking edges inside that chain: a card holds up when its status blocks or it blocks a chain card;
 *    impacted is every card reached from a holding-up card over one or more blocking edges; a root block is a holding-up
 *    card that is not impacted, plus every card of a blocking cycle with no blocking edge into it from outside.
 * 4. Every clone of a chain card is marked as its card, under its host board.
 *
 * Relations read their board's flags (`blocking.ts`); links keep the fixed meaning of `LINK_TYPES`. Link ends whose
 * board or card is missing are ignored. Nothing here is stored.
 */
export function chainMarks(
  boards: ReadonlyMap<Id, Board>,
  links: readonly CanvasLink[],
  root: CardRef,
  mode: ChainMode = 'full',
): ChainMarks {
  const rootBoard = boards.get(root.boardId);
  const start = (rootBoard && clonesOf(rootBoard).find((c) => c.id === root.cardId)?.of) ?? root;
  const world = blockingWorld(boards, links);
  const { isOpen, blockersOf } = world;

  // 1. The walk.
  const nodes = new Map<string, CardRef>([[keyOf(start), start]]);
  const walks: Walk[] = mode === 'full' ? ['drawnUp', 'drawnDown'] : [mode];
  for (const how of walks) {
    const seen = new Set<string>([keyOf(start)]);
    const queue: CardRef[] = [start];
    while (queue.length) {
      for (const ref of world.neighbours(queue.pop()!, how)) {
        const k = keyOf(ref);
        if (seen.has(k)) continue;
        seen.add(k);
        nodes.set(k, ref);
        queue.push(ref);
      }
    }
  }

  // 2. Open blockers of open chain cards join, transitively; each card is asked once. In `up` and `down` they decide
  // the marks but are not shown: a downstream card held up from outside the walk is still impacted, not a root.
  const walked = mode === 'full' ? null : new Set(nodes.keys());
  const pending = [...nodes.values()];
  while (pending.length) {
    const waiting = pending.pop()!;
    if (!isOpen(waiting)) continue;
    for (const blocker of blockersOf(waiting)) {
      const k = keyOf(blocker);
      if (nodes.has(k) || !isOpen(blocker)) continue;
      nodes.set(k, blocker);
      pending.push(blocker);
    }
  }
  const shown = (k: string) => !walked || walked.has(k);

  // 3. The blocking graph over the chain (blocker → waiting, both open, both in the chain), holders, impact, roots.
  const succ = new Map<string, string[]>();
  const pred = new Map<string, string[]>();
  const holders = new Set<string>();
  for (const [k, ref] of nodes) {
    if (!isOpen(ref)) continue;
    if (world.blockingStatus(ref)) holders.add(k);
    for (const blocker of blockersOf(ref)) {
      const b = keyOf(blocker);
      if (!nodes.has(b) || !isOpen(blocker)) continue;
      push(succ, b, k);
      push(pred, k, b);
      holders.add(b);
    }
  }
  const impacted = reachFrom(holders, succ);
  const roots = new Set([...holders].filter((k) => !impacted.has(k)));
  for (const k of cyclicSourceNodes(succ, pred)) roots.add(k);

  // 4. The marks per board, clones included.
  const out: ChainMarks = {
    mode,
    cards: new Map(),
    roots: new Map(),
    impacted: new Map(),
    cardCount: walked ? walked.size : nodes.size,
    rootRefs: [],
  };
  const mark = (boardId: Id, id: Id, k: string) => {
    if (!shown(k)) return;
    addTo(out.cards, boardId, id);
    if (roots.has(k)) addTo(out.roots, boardId, id);
    if (impacted.has(k)) addTo(out.impacted, boardId, id);
  };
  for (const [k, ref] of nodes) mark(ref.boardId, ref.cardId, k);
  for (const [boardId, board] of boards) {
    for (const c of clonesOf(board)) {
      const k = keyOf(c.of);
      if (nodes.has(k)) mark(boardId, c.id, k);
    }
  }
  // Only boards with a root mark are scanned (this runs on every selection), still in `boards` order.
  for (const [boardId, board] of boards) {
    if (!out.roots.has(boardId)) continue;
    for (const card of board.cards) {
      const k = keyOf({ boardId, cardId: card.id });
      if (roots.has(k) && shown(k)) out.rootRefs.push({ boardId, cardId: card.id });
    }
  }
  return out;
}

/**
 * Per board, the cards that hold up or are held up: the same rule as `chainMarks` with every holder of the loaded
 * boards as a root, worked out in one pass over all cards and their blocking edges, then one walk from all holders at
 * once (chain-modes design 4). Clones on host boards carry their card's answer, under the clone id.
 */
export function blockImpact(boards: ReadonlyMap<Id, Board>, links: readonly CanvasLink[]): Map<Id, Set<Id>> {
  const world = blockingWorld(boards, links);
  const succ = new Map<string, string[]>();
  const marked = new Set<string>();
  for (const [boardId, board] of boards) {
    for (const card of board.cards) {
      const ref = { boardId, cardId: card.id };
      if (!world.isOpen(ref)) continue;
      const k = keyOf(ref);
      if (world.blockingStatus(ref)) marked.add(k);
      for (const blocker of world.blockersOf(ref)) {
        if (!world.isOpen(blocker)) continue;
        const b = keyOf(blocker);
        push(succ, b, k);
        marked.add(b);
      }
    }
  }
  for (const k of reachFrom([...marked], succ)) marked.add(k);
  const out = new Map<Id, Set<Id>>();
  for (const [boardId, board] of boards) {
    for (const card of board.cards) if (marked.has(keyOf({ boardId, cardId: card.id }))) addTo(out, boardId, card.id);
    for (const c of clonesOf(board)) if (marked.has(keyOf(c.of))) addTo(out, boardId, c.id);
  }
  return out;
}

/**
 * Every node of each cycle (a strongly connected component of more than one node, or with a self-loop) that no edge
 * enters from outside it. Tarjan's algorithm, iterative so a long chain can't overflow the stack.
 */
function cyclicSourceNodes(succ: ReadonlyMap<string, string[]>, pred: ReadonlyMap<string, string[]>): string[] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const compOf = new Map<string, number>();
  const comps: string[][] = [];
  const open = (v: string) => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    onStack.add(v);
  };
  for (const v0 of succ.keys()) {
    if (index.has(v0)) continue;
    open(v0);
    const work: [string, number][] = [[v0, 0]];
    while (work.length) {
      const frame = work[work.length - 1]!;
      const [v, i] = frame;
      const out = succ.get(v) ?? [];
      if (i < out.length) {
        frame[1]++;
        const w = out[i]!;
        if (!index.has(w)) {
          open(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent[0], Math.min(low.get(parent[0])!, low.get(v)!));
      if (low.get(v) !== index.get(v)) continue;
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        compOf.set(w, comps.length);
        comp.push(w);
      } while (w !== v);
      comps.push(comp);
    }
  }
  const result: string[] = [];
  comps.forEach((comp, id) => {
    const first = comp[0]!;
    const cyclic = comp.length > 1 || (succ.get(first) ?? []).includes(first);
    if (!cyclic) return;
    const entered = comp.some((v) => (pred.get(v) ?? []).some((p) => compOf.get(p) !== id));
    if (!entered) result.push(...comp);
  });
  return result;
}
