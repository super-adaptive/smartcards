import { relationWaitingOn } from './blocking';
import { closedLaneIds } from './derive';
import {
  boardLayout,
  CARD_H,
  CARD_W,
  columnBands,
  DEFAULT_CONTENT_WIDTH,
  DEFAULT_HEADER_WIDTH,
  GAP,
  laneAt,
  laneTops,
  MIN_LANE_H,
  minContentWidth,
  minLaneHeight,
  placedItems,
  type Rect,
  statusRole,
  zoneAt,
} from './layout';
import type { CardRef } from './links';
import type { Board, Card, Command, Id, MovePlace } from './types';

export const PITCH_X = CARD_W + GAP;
export const PITCH_Y = CARD_H + GAP;

export interface Area {
  x: number;
  width: number;
}
interface Point {
  x: number;
  y: number;
}

/** The horizontal band cards of a zone flow in; null or unknown zone means the whole content width. */
function areaOf(board: Board, zoneId: Id | null): Area {
  const zone = columnBands(board).find((z) => z.id === zoneId);
  return zone ? { x: zone.x, width: zone.width } : { x: 0, width: boardLayout(board).contentWidth };
}

/** How many cards fit side by side in an area. */
export function columnsOf(area: Area): number {
  return Math.max(1, Math.floor((area.width - GAP) / PITCH_X));
}

function slot(area: Area, col: number, row: number): Point {
  return { x: area.x + GAP + col * PITCH_X, y: GAP + row * PITCH_Y };
}

function overlaps(p: Point, c: Point): boolean {
  return p.x < c.x + CARD_W && c.x < p.x + CARD_W && p.y < c.y + CARD_H && c.y < p.y + CARD_H;
}

/**
 * Where a new or moved card goes in a lane and column: nearest its related cards when given; else, with a group (#50),
 * right after the last card of that group there (reading order), or on the first empty row for a group new there; else
 * the first free slot. Other cards never move.
 */
export function placeCard(board: Board, laneId: Id, zoneId: Id | null, relatedCardIds: Id[], group?: string): Point {
  const area = areaOf(board, zoneId);
  const cols = columnsOf(area);
  // Linked clones take room like cards.
  const laneCards = placedItems(board).filter((c) => c.laneId === laneId);
  const maxBottom = laneCards.reduce((m, c) => Math.max(m, c.y + CARD_H), 0);
  // Rows past the lowest card are always free, so this bound guarantees a result.
  const lastRow = Math.ceil(maxBottom / PITCH_Y) + 1;
  const free = (p: Point) => !laneCards.some((c) => overlaps(p, c));

  const related = laneCards.filter((c) => relatedCardIds.includes(c.id));
  if (!related.length && group) {
    const members = board.cards.filter((c) => c.laneId === laneId && c.zoneId === zoneId && c.group === group);
    const last = members.sort((p, q) => p.y - q.y || p.x - q.x).at(-1);
    const rowSlots = (row: number) => Array.from({ length: cols }, (_, col) => slot(area, col, row));
    // Right after the group's last card on its own row; a full row continues on the first empty row, so rows never
    // mix groups (and a group new here starts on one).
    if (last) {
      const after = rowSlots(Math.max(0, Math.round((last.y - GAP) / PITCH_Y))).find((p) => p.x > last.x && free(p));
      if (after) return after;
    }
    for (let row = 0; row <= lastRow; row++) {
      const slots = rowSlots(row);
      if (slots.every(free)) return slots[0]!;
    }
  }
  const target = related.length
    ? {
        x: related.reduce((s, c) => s + c.x + CARD_W / 2, 0) / related.length,
        y: related.reduce((s, c) => s + c.y + CARD_H / 2, 0) / related.length,
      }
    : null;

  let best: Point | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let row = 0; row <= lastRow; row++) {
    for (let col = 0; col < cols; col++) {
      const p = slot(area, col, row);
      if (laneCards.some((c) => overlaps(p, c))) continue;
      if (!target) return p; // row-major: the first free slot wins
      const dist = Math.hypot(p.x + CARD_W / 2 - target.x, p.y + CARD_H / 2 - target.y);
      if (dist < bestDist) {
        best = p;
        bestDist = dist;
      }
    }
  }
  // lastRow is always free, so best is set whenever a target exists.
  return best as Point;
}

/** How a tidy orders a lane's cards (#49): the default, by goal, or by what waits on what. */
export type TidySort = 'default' | 'goal' | 'dependency' | 'group';
export const TIDY_SORTS: readonly TidySort[] = ['default', 'goal', 'dependency', 'group'];

/** Cards of one group together (#50), groups in order of first appearance, ungrouped last; stable otherwise. */
function byGroup(cards: Card[]): Card[] {
  const first = new Map<string, number>();
  for (const c of cards) if (c.group && !first.has(c.group)) first.set(c.group, first.size);
  const rank = (c: Card) => (c.group ? first.get(c.group)! : first.size);
  const order = new Map(cards.map((c, i) => [c.id, i]));
  return [...cards].sort((a, b) => rank(a) - rank(b) || order.get(a.id)! - order.get(b.id)!);
}

/** The default order: attention first, then priority (1 first, none last), then title. */
function defaultOrder(board: Board, cards: Card[]): Card[] {
  const rank = (c: Card) => (statusRole(board, c.statusId) === 'attention' ? 0 : 1);
  return [...cards].sort(
    (a, b) => rank(a) - rank(b) || (a.priority ?? 5) - (b.priority ?? 5) || a.title.localeCompare(b.title),
  );
}

/** Grouped by the first of the lane's goals each card links to, in the lane's goal order; cards of none last. */
function byGoal(board: Board, laneId: Id, cards: Card[]): Card[] {
  const goals = (board.lanes.find((l) => l.id === laneId)?.valueCards ?? []).map((v) => v.id);
  const rank = (c: Card) => {
    const at = goals.findIndex((g) => (c.valueCardIds ?? []).includes(g));
    return at < 0 ? goals.length : at;
  };
  const order = new Map(cards.map((c, i) => [c.id, i]));
  return [...cards].sort((a, b) => rank(a) - rank(b) || order.get(a.id)! - order.get(b.id)!);
}

/**
 * A card that others in the lane wait on (the board's blocking relations) comes before them; among the cards free to go
 * next, the default order decides, and cards caught in a cycle keep it too. Cross-board links are not read.
 */
function byDependency(board: Board, cards: Card[]): Card[] {
  const inLane = new Set(cards.map((c) => c.id));
  const waitsOn = new Map<Id, Set<Id>>(cards.map((c) => [c.id, new Set()]));
  for (const r of board.relations) {
    const pair = relationWaitingOn(board, r.typeId, r.from, r.to);
    if (pair && inLane.has(pair.waiting) && inLane.has(pair.blocker) && pair.waiting !== pair.blocker) {
      waitsOn.get(pair.waiting)!.add(pair.blocker);
    }
  }
  // Cards that wait on each other in a cycle form one group that keeps the default order; groups go in dependency order.
  const group = cycleGroups(cards, waitsOn);
  const members = new Map<number, Card[]>();
  for (const c of cards) members.set(group.get(c.id)!, [...(members.get(group.get(c.id)!) ?? []), c]);
  const needs = new Map<number, Set<number>>();
  for (const [id, blockers] of waitsOn) {
    for (const b of blockers) {
      if (group.get(b) !== group.get(id))
        needs.set(group.get(id)!, (needs.get(group.get(id)!) ?? new Set()).add(group.get(b)!));
    }
  }
  const first = new Map<number, number>();
  for (const [i, c] of cards.entries()) first.set(group.get(c.id)!, Math.min(first.get(group.get(c.id)!) ?? i, i));
  const done = new Set<number>();
  const out: Card[] = [];
  let left = [...members.keys()];
  while (left.length) {
    // Among the groups free to go, the one whose first card comes first in the default order.
    const free = left.filter((g) => [...(needs.get(g) ?? [])].every((n) => done.has(n)));
    const next = free.sort((p, q) => first.get(p)! - first.get(q)!)[0]!;
    out.push(...members.get(next)!);
    done.add(next);
    left = left.filter((g) => g !== next);
  }
  return out;
}

/** The strongly connected groups of the waits-on graph (Tarjan): cards in one cycle share a group number. */
function cycleGroups(cards: Card[], waitsOn: Map<Id, Set<Id>>): Map<Id, number> {
  const index = new Map<Id, number>();
  const low = new Map<Id, number>();
  const group = new Map<Id, number>();
  const stack: Id[] = [];
  const onStack = new Set<Id>();
  let counter = 0;
  let groups = 0;
  const visit = (v: Id) => {
    index.set(v, counter);
    low.set(v, counter++);
    stack.push(v);
    onStack.add(v);
    for (const w of waitsOn.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      let w: Id;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        group.set(w, groups);
      } while (w !== v);
      groups++;
    }
  };
  for (const c of cards) if (!index.has(c.id)) visit(c.id);
  return group;
}

/**
 * Re-grid every card and linked clone in a lane, in the order `sort` gives (the default: attention first, then priority,
 * then title). Clones after the cards, by when they were made and then id, so the result never depends on the clones'
 * order. Row-major per zone. Entries name a card or clone id (`cardId`); the caller sends `clone.move` for a clone's id.
 */
export function tidyLane(board: Board, laneId: Id, sort: TidySort = 'default'): { cardId: Id; x: number; y: number }[] {
  const base = defaultOrder(
    board,
    board.cards.filter((c) => c.laneId === laneId),
  );
  const cards =
    sort === 'goal'
      ? byGoal(board, laneId, base)
      : sort === 'dependency'
        ? byDependency(board, base)
        : sort === 'group'
          ? byGroup(base)
          : base;
  const clones = (board.clones ?? [])
    .filter((k) => k.laneId === laneId)
    .sort((a, b) =>
      a.createdBy.at < b.createdBy.at ? -1 : a.createdBy.at > b.createdBy.at ? 1 : a.id < b.id ? -1 : 1,
    );
  const sorted: { id: Id; zoneId: Id | null }[] = [...cards, ...clones];

  const placed = new Map<Id | null, number>(); // items placed so far per zone key
  return sorted.map((c) => {
    const key = board.zones.some((z) => z.id === c.zoneId) ? c.zoneId : null;
    const area = areaOf(board, key);
    const i = placed.get(key) ?? 0;
    placed.set(key, i + 1);
    const cols = columnsOf(area);
    return { cardId: c.id, ...slot(area, i % cols, Math.floor(i / cols)) };
  });
}

/** A tidy as commands: a `card.move` or `clone.move` for each item whose place changes, for one `batch` (#49). */
export function tidyLanePlan(board: Board, laneId: Id, sort: TidySort = 'default'): Command[] {
  const clones = new Map((board.clones ?? []).map((k) => [k.id, k]));
  const cards = new Map(board.cards.map((c) => [c.id, c]));
  const steps: Command[] = [];
  for (const { cardId, x, y } of tidyLane(board, laneId, sort)) {
    const clone = clones.get(cardId);
    const item = clone ?? cards.get(cardId);
    if (!item || (item.x === x && item.y === y)) continue;
    const { laneId: lane, zoneId } = item;
    steps.push(
      clone
        ? { type: 'clone.move', cloneId: cardId, laneId: lane, zoneId, x, y }
        : { type: 'card.move', cardId, laneId: lane, zoneId, x, y },
    );
  }
  return steps;
}

/** The height a lane needs for its cards and linked clones, never below the lane minimum. */
export function fittedLaneHeight(board: Board, laneId: Id): number {
  const bottoms = placedItems(board)
    .filter((c) => c.laneId === laneId)
    .map((c) => c.y + CARD_H + GAP);
  return Math.max(MIN_LANE_H, ...bottoms);
}

/** A `lane.update` giving the lane exactly the height it needs (#49), or nothing when it has it. Shrinks and grows. */
export function fitLane(board: Board, laneId: Id): Command[] {
  const lane = board.lanes.find((l) => l.id === laneId);
  if (!lane) return [];
  const height = fittedLaneHeight(board, laneId);
  return height === lane.height ? [] : [{ type: 'lane.update', laneId, patch: { height } }];
}

/**
 * The whole board fitted (#49): every lane at the height its cards and clones need, and the content width at
 * `minContentWidth`, shrinking as well as growing. Empty for a fitted board.
 */
export function planFit(board: Board): Command[] {
  const steps = board.lanes.flatMap((l) => fitLane(board, l.id));
  const contentWidth = minContentWidth(board);
  if (contentWidth !== (board.layout?.contentWidth ?? DEFAULT_CONTENT_WIDTH)) {
    const headerWidth = board.layout?.headerWidth ?? DEFAULT_HEADER_WIDTH;
    steps.push({ type: 'config.update', patch: { layout: { headerWidth, contentWidth } } });
  }
  return steps;
}

export interface Drop {
  cardId: Id;
  /** Where the card was let go, in flow coordinates. */
  rect: Rect;
}

/**
 * The 50% rule for one dropped card: the lane holding the card centre takes it, and grows where less than half sticks
 * out. `snapBack` when the centre is in the value column, past the content's right edge, or outside every open lane.
 */
export function planDrop(board: Board, cardId: Id, rect: Rect): { commands: Command[] } | { snapBack: true } {
  const plan = planDrops(board, [{ cardId, rect }]);
  return plan.snapBack.length > 0 ? { snapBack: true } : { commands: plan.commands };
}

/**
 * The 50% rule for a drop of one or more cards, as one list of commands for a single `batch` (one undo step).
 * Every target is resolved against the board as it is, then each lane grows once: upward by the largest top overflow
 * (`lane.growUp`: its cards shift down with it, so relative positions stay and they do not count as changed),
 * downward to fit the lowest card, and the shared content width grows to fit the rightmost card plus GAP. A card hanging into the value column is pulled in to x = GAP.
 * `closed` is the set of lanes drawn collapsed (they take no drops); the client passes its own, which leaves out the
 * closed lanes a viewer unfolded.
 */
export function planDrops(
  board: Board,
  drops: Drop[],
  closed: ReadonlySet<Id> = closedLaneIds(board),
): { commands: Command[]; snapBack: Id[] } {
  const plan = planPlacements(
    board,
    drops.map((d) => ({ key: d.cardId, rect: d.rect })),
    closed,
  );
  const cloneIds = new Set((board.clones ?? []).map((k) => k.id));
  const moves: Command[] = plan.placed.map(({ key, ...at }) =>
    cloneIds.has(key) ? { type: 'clone.move', cloneId: key, ...at } : { type: 'card.move', cardId: key, ...at },
  );
  return { commands: [...plan.growth, ...moves], snapBack: plan.snapBack };
}

export interface CloneDrop {
  /** The card of another board that was let go over this one. */
  of: CardRef;
  /** Where it was let go, in flow coordinates. */
  rect: Rect;
}

/**
 * The 50% rule for cards of other boards dropped on `host`: the same lane growth as `planDrops`, then one `clone.add`
 * per card where it was let go, as one list for a single `batch`. `snapBack` holds the ones outside every open lane.
 */
export function planClones(
  host: Board,
  drops: CloneDrop[],
  closed: ReadonlySet<Id> = closedLaneIds(host),
): { commands: Command[]; snapBack: CardRef[] } {
  const keyOf = (r: CardRef) => JSON.stringify([r.boardId, r.cardId]);
  const byKey = new Map(drops.map((d) => [keyOf(d.of), d.of]));
  const plan = planPlacements(
    host,
    drops.map((d) => ({ key: keyOf(d.of), rect: d.rect })),
    closed,
  );
  const adds: Command[] = plan.placed.map(({ key, ...at }) => ({
    type: 'clone.add',
    clone: { of: { ...byKey.get(key)! }, ...at },
  }));
  return { commands: [...plan.growth, ...adds], snapBack: plan.snapBack.map((k) => byKey.get(k)!) };
}

/**
 * Where cards of another board let go over `host` land when they are moved there (`card.moveToBoard`): the same lane
 * and position rule as `planClones`, keyed by card. Lane growth is the server's (the move grows the target's lanes to fit),
 * so only the places are returned; `snapBack` holds the cards outside every open lane.
 */
export function planMovePlaces(
  host: Board,
  drops: { cardId: Id; rect: Rect }[],
  closed: ReadonlySet<Id> = closedLaneIds(host),
): { places: MovePlace[]; snapBack: Id[] } {
  const plan = planPlacements(
    host,
    drops.map((d) => ({ key: d.cardId, rect: d.rect })),
    closed,
  );
  return { places: plan.placed.map(({ key, ...at }) => ({ cardId: key, ...at })), snapBack: plan.snapBack };
}

/**
 * Where a card lands when it is sent to a lane without a drop point (a menu, an agent): the point `planPlacements` gives a
 * card-sized rect at the inner top-left of the lane, or of the column's band in it. Closed lanes are treated as open here;
 * whether the lane takes the card is the caller's to decide. The result carries the zone the card then sits in.
 */
export function defaultPlace(board: Board, laneId: Id, zoneId: Id | null = null): Point & { zoneId: Id | null } {
  const layout = boardLayout(board);
  const area = areaOf(board, zoneId);
  const top = laneTops(board, new Set()).get(laneId)?.top ?? 0;
  const rect = { x: layout.headerWidth + area.x + GAP, y: top + GAP, w: CARD_W, h: CARD_H };
  const at = planPlacements(board, [{ key: 'card', rect }], new Set()).placed[0];
  if (!at) return { x: area.x + GAP, y: GAP, zoneId };
  // The zone asked for, else the column the card's centre sits in, as a drop works it out.
  return { x: at.x, y: at.y, zoneId: zoneId ?? at.zoneId };
}

/**
 * Steps that grow the given lanes to fit all their cards and, with `width`, the content to fit its cards and columns
 * (#46). Only grows, never shrinks; empty when everything fits. The width keeps the stored value column width.
 */
export function growToFit(board: Board, laneIds: Iterable<Id>, width: boolean): Command[] {
  const steps: Command[] = [];
  for (const laneId of new Set(laneIds)) {
    const lane = board.lanes.find((l) => l.id === laneId);
    const height = minLaneHeight(board, laneId);
    if (lane && height > lane.height) steps.push({ type: 'lane.update', laneId, patch: { height } });
  }
  const contentWidth = minContentWidth(board);
  if (width && contentWidth > (board.layout?.contentWidth ?? DEFAULT_CONTENT_WIDTH)) {
    const headerWidth = board.layout?.headerWidth ?? DEFAULT_HEADER_WIDTH;
    steps.push({ type: 'config.update', patch: { layout: { headerWidth, contentWidth } } });
  }
  return steps;
}

/** Resolves every drop against the board as it is, and grows each lane once (shared by cards and clones). */
function planPlacements(
  board: Board,
  drops: { key: string; rect: Rect }[],
  closed: ReadonlySet<Id>,
): {
  growth: Command[];
  placed: { key: string; laneId: Id; zoneId: Id | null; x: number; y: number }[];
  snapBack: string[];
} {
  const layout = boardLayout(board);
  const tops = laneTops(board, closed);
  const snapBack: string[] = [];
  const placed: { key: string; laneId: Id; zoneId: Id | null; x: number; y: number }[] = [];
  for (const { key, rect } of drops) {
    const cx = rect.x + rect.w / 2 - layout.headerWidth;
    const laneId = cx >= 0 && cx < layout.contentWidth ? laneAt(board, closed, rect.y + rect.h / 2) : null;
    const top = laneId ? tops.get(laneId)?.top : undefined;
    if (!laneId || top === undefined || closed.has(laneId)) {
      snapBack.push(key);
      continue;
    }
    const x = Math.round(rect.x - layout.headerWidth);
    placed.push({ key, laneId, zoneId: zoneAt(board, cx), x: x < 0 ? GAP : x, y: Math.round(rect.y - top) });
  }

  const growth: Command[] = [];
  for (const lane of board.lanes) {
    const inLane = placed.filter((p) => p.laneId === lane.id);
    if (inLane.length === 0) continue;
    const highest = Math.min(...inLane.map((p) => p.y));
    const shift = highest < 0 ? GAP - highest : 0;
    // lane.growUp moves the lane's cards (dropped ones that started here too, before their own move) down with it.
    if (shift > 0) growth.push({ type: 'lane.growUp', laneId: lane.id, by: shift });
    for (const p of inLane) p.y += shift;
    const grown = lane.height + shift;
    const overflowing = inLane.filter((p) => p.y + CARD_H > grown);
    if (overflowing.length > 0) {
      const height = Math.max(...overflowing.map((p) => p.y + CARD_H + GAP));
      growth.push({ type: 'lane.update', laneId: lane.id, patch: { height } });
    }
  }
  // The right edge keeps a GAP of margin; growing also covers any stray card already past the edge.
  const right = Math.max(0, ...placed.map((p) => p.x + CARD_W + GAP));
  if (right > layout.contentWidth) {
    const contentWidth = Math.max(right, minContentWidth(board));
    growth.push({ type: 'config.update', patch: { layout: { headerWidth: layout.headerWidth, contentWidth } } });
  }
  return { growth, placed, snapBack };
}
