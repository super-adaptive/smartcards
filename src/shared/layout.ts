import { MIN_COLUMN_W } from './columns';
import type { Board, BoardLayout, Card, Id, StatusRole, ZoneDef } from './types';

/** Everything that takes room in a lane: the cards, then the linked clones (see `clones.ts`). */
export function placedItems(board: Pick<Board, 'cards' | 'clones'>): {
  id: Id;
  laneId: Id;
  zoneId: Id | null;
  x: number;
  y: number;
}[] {
  return [...board.cards, ...(board.clones ?? [])];
}

/** Default width of the value column (lane header). */
export const DEFAULT_HEADER_WIDTH = 260;
export const MIN_HEADER_WIDTH = 180;
export const MAX_HEADER_WIDTH = 600;

/**
 * A brainstorm board's one lane has no header, so it has no value column: its header width is 0 whatever is stored
 * (boards made before this stored 260). The type id is spelled out because `brainstorm.ts` imports this file.
 */
export const hasValueColumn = (board: Pick<Board, 'type'>): boolean => board.type !== 'brainstorm';
export const MIN_CONTENT_WIDTH = 600;
export const CARD_W = 200;
export const CARD_H = 130;
export const GAP = 20;
/** A closed lane: its title row plus one compact row per value card (see `collapsedLaneHeight`). */
export const COLLAPSED_HEAD_H = 44;
export const COLLAPSED_ROW_H = 28;
export const DEFAULT_LANE_H = 240;
export const MIN_LANE_H = 160;
export const DEFAULT_CONTENT_WIDTH = 1400;
/** How far a card write may grow a lane or the content width (#46); a write that needs more is refused. */
export const MAX_LANE_H = 50_000;
export const MAX_CONTENT_WIDTH = 50_000;

export type LaneTops = Map<Id, { top: number; height: number }>;
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Height of a closed lane: header row plus one compact row per value card, so none is cut off. */
export function collapsedLaneHeight(valueCardCount: number): number {
  return COLLAPSED_HEAD_H + valueCardCount * COLLAPSED_ROW_H;
}

/** Lanes stacked in array order; closed lanes collapse to `collapsedLaneHeight`. */
export function laneTops(board: Board, closedLaneIds: ReadonlySet<Id>): LaneTops {
  const tops: LaneTops = new Map();
  let top = 0;
  for (const lane of board.lanes) {
    const height = closedLaneIds.has(lane.id) ? collapsedLaneHeight(lane.valueCards.length) : lane.height;
    tops.set(lane.id, { top, height });
    top += height;
  }
  return tops;
}

export function laneAt(board: Board, closedLaneIds: ReadonlySet<Id>, flowY: number): Id | null {
  for (const [id, { top, height }] of laneTops(board, closedLaneIds)) {
    if (flowY >= top && flowY < top + height) return id;
  }
  return null;
}

/**
 * The columns as drawn, left to right: the last one always reaches the lanes' right edge, so a board with columns has
 * no strip that belongs to none of them (narrowing a column, or widening the lanes, would otherwise leave one).
 */
export function columnBands(board: Board, contentWidth = boardLayout(board).contentWidth): ZoneDef[] {
  const sorted = [...board.zones].sort((a, b) => a.x - b.x);
  const last = sorted.at(-1);
  if (last) sorted[sorted.length - 1] = { ...last, width: Math.max(last.width, contentWidth - last.x) };
  return sorted;
}

/** Column containing a lane-content x coordinate, or null (no columns, or left of the first). */
export function zoneAt(board: Board, contentX: number): Id | null {
  return columnBands(board).find((z) => contentX >= z.x && contentX < z.x + z.width)?.id ?? null;
}

const zonesRight = (board: Board) => Math.max(0, ...board.zones.map((z) => z.x + z.width));

/**
 * The value column width and the shared lane content width. Boards stored without a layout get the defaults; the
 * content always reaches at least the right edge of the last zone, so a zone edit never sticks out of the lanes.
 */
export function boardLayout(board: Board): BoardLayout {
  return {
    headerWidth: hasValueColumn(board) ? (board.layout?.headerWidth ?? DEFAULT_HEADER_WIDTH) : 0,
    contentWidth: Math.max(board.layout?.contentWidth ?? DEFAULT_CONTENT_WIDTH, zonesRight(board)),
  };
}

/** Narrowest content width that cuts off no card and no zone. */
export function minContentWidth(board: Board): number {
  return Math.max(minLanesWidth(board), zonesRight(board));
}

/** Narrowest the lanes may get for their cards alone (the last column's resize also gives up its own width). */
export function minLanesWidth(board: Board): number {
  const cardsRight = Math.max(0, ...placedItems(board).map((c) => c.x + CARD_W + GAP));
  return Math.max(MIN_CONTENT_WIDTH, cardsRight);
}

/** Narrowest a column may get: `MIN_COLUMN_W`, and never cutting off one of its cards. */
export function minColumnWidth(board: Board, zoneId: Id): number {
  const zone = board.zones.find((z) => z.id === zoneId);
  if (!zone) return MIN_COLUMN_W;
  const rights = placedItems(board)
    .filter((c) => c.zoneId === zoneId)
    .map((c) => c.x + CARD_W + GAP - zone.x);
  return Math.max(MIN_COLUMN_W, ...rights);
}

/** Height of the column header row drawn above the top lane (y < 0) when a board has columns. */
export const COLUMN_HEAD_H = 44;
/** How far above y = 0 the board starts: the column header row, if any. */
export const boardTop = (board: Board) => (board.zones.length > 0 ? -COLUMN_HEAD_H : 0);

/** Lowest height of a lane that cuts off none of its cards. */
export function minLaneHeight(board: Board, laneId: Id): number {
  const bottoms = board.cards.filter((c) => c.laneId === laneId).map((c) => c.y + CARD_H + GAP);
  return Math.max(MIN_LANE_H, ...bottoms);
}

/** Card footprint in flow coordinates; identical at every zoom level. */
export function cardRect(card: Card, tops: LaneTops, layout: Pick<BoardLayout, 'headerWidth'>): Rect {
  const top = tops.get(card.laneId)?.top ?? 0;
  return { x: layout.headerWidth + card.x, y: top + card.y, w: CARD_W, h: CARD_H };
}

/** Throws for an unknown status id: a card pointing at a missing status is a data error, not something to guess around. */
export function statusRole(board: Board, statusId: Id): StatusRole {
  const status = board.statuses.find((s) => s.id === statusId);
  if (!status) throw new Error(`Unknown status: ${statusId}`);
  return status.role;
}

/** Space around a board inside its frame (left, right, bottom), and the title bar above the top lane. */
export const FRAME_MARGIN = 48;
export const FRAME_TITLE_H = 56;

/** The frame a board is drawn in on a canvas: the lanes plus margin and title bar. Closed lanes collapse, as laid out. */
export function boardFrameSize(board: Board, collapsed: ReadonlySet<Id>): { width: number; height: number } {
  const { headerWidth, contentWidth } = boardLayout(board);
  let lanes = 0;
  for (const { height } of laneTops(board, collapsed).values()) lanes += height;
  return {
    width: 2 * FRAME_MARGIN + headerWidth + contentWidth,
    height: FRAME_TITLE_H - boardTop(board) + lanes + FRAME_MARGIN,
  };
}

/** The canvas point of board point (0, 0) for a frame placed at `placement`. */
export function boardOrigin(placement: { x: number; y: number }, board: Board): { x: number; y: number } {
  return { x: placement.x + FRAME_MARGIN, y: placement.y + FRAME_TITLE_H - boardTop(board) };
}

/** Whether two rectangles share area; touching edges don't count. */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Something wrong with how a board is laid out, as a write result's `warnings` and the layout view name it (#47). */
export interface LayoutProblem {
  kind: 'cutOff' | 'columnsOverflow' | 'wrongColumn' | 'overlap';
  cardId?: Id;
  otherCardId?: Id;
  laneId?: Id;
  zoneId?: Id;
  message: string;
}

/** A problem's identity (kind and ids), so two lists can be compared. */
export const problemKey = (p: LayoutProblem): string =>
  [p.kind, p.cardId ?? '', p.otherCardId ?? '', p.laneId ?? ''].join('\u0000');

/**
 * The layout problems of a board: a card cut off by its lane or the content width, columns past the content width, a
 * card standing in another column than it is filed under, and two cards of one lane overlapping. Cards only (a cut-off
 * clone is refused). With `lanes`, the card checks look only at those lanes. A story map, laid out in slots, has none.
 */
export function layoutProblems(board: Board, lanes?: ReadonlySet<Id>): LayoutProblem[] {
  if (board.type === 'story-map') return [];
  const problems: LayoutProblem[] = [];
  const width = board.layout?.contentWidth ?? DEFAULT_CONTENT_WIDTH;
  const right = zonesRight(board);
  if (right > width) {
    problems.push({ kind: 'columnsOverflow', message: `columns need contentWidth ${right}, layout has ${width}` });
  }
  const zoneName = (id: Id | null) => board.zones.find((z) => z.id === id)?.name ?? 'none';
  const named = (c: Card) => `card ${c.id} (${JSON.stringify(c.title)})`;
  for (const lane of board.lanes) {
    if (lanes && !lanes.has(lane.id)) continue;
    const cards = board.cards.filter((c) => c.laneId === lane.id);
    for (const c of cards) {
      if (problems.length >= MAX_LAYOUT_PROBLEMS) return problems.slice(0, MAX_LAYOUT_PROBLEMS);
      const cut: string[] = [];
      if (c.y + CARD_H > lane.height) {
        cut.push(`bottom ${c.y + CARD_H} > lane ${JSON.stringify(lane.title)} height ${lane.height}`);
      }
      if (c.x + CARD_W > width) cut.push(`right edge ${c.x + CARD_W} > content width ${width}`);
      if (cut.length) {
        problems.push({
          kind: 'cutOff',
          cardId: c.id,
          laneId: lane.id,
          message: `${named(c)} is cut off: ${cut.join(', ')}`,
        });
      }
      const standsIn = board.zones.length ? zoneAt(board, c.x + CARD_W / 2) : c.zoneId;
      if (standsIn !== c.zoneId) {
        problems.push({
          kind: 'wrongColumn',
          cardId: c.id,
          laneId: lane.id,
          ...(c.zoneId !== null && { zoneId: c.zoneId }),
          message: `${named(c)} stands in column ${JSON.stringify(zoneName(standsIn))} but is filed under ${JSON.stringify(zoneName(c.zoneId))}`,
        });
      }
    }
    if (problems.length >= MAX_LAYOUT_PROBLEMS) return problems.slice(0, MAX_LAYOUT_PROBLEMS);
    // Cards in a grid of card-sized cells: two cards overlap only when their cells touch, and two in one cell always
    // do, so a crowded lane reaches the cap quickly instead of comparing every pair.
    const cellOf = (c: Card) => [Math.floor(c.x / CARD_W), Math.floor(c.y / CARD_H)] as const;
    const cells = new Map<string, Card[]>();
    for (const c of cards) {
      const key = cellOf(c).join();
      const cell = cells.get(key);
      if (cell) cell.push(c);
      else cells.set(key, [c]);
    }
    const sorted = [...cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const a of sorted) {
      const [cx, cy] = cellOf(a);
      const near = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => cells.get([cx + dx, cy + dy].join()) ?? []));
      for (const b of near.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0))) {
        if (b.id <= a.id) continue;
        if (!rectsOverlap({ x: a.x, y: a.y, w: CARD_W, h: CARD_H }, { x: b.x, y: b.y, w: CARD_W, h: CARD_H })) continue;
        problems.push({
          kind: 'overlap',
          cardId: a.id,
          otherCardId: b.id,
          laneId: lane.id,
          message: `${named(a)} and ${named(b)} overlap in lane ${JSON.stringify(lane.title)}`,
        });
        if (problems.length >= MAX_LAYOUT_PROBLEMS) return problems;
      }
    }
  }
  return problems;
}

/** A layout check stops here: past it a board is too broken for a longer list to help (and the work stays bounded). */
export const MAX_LAYOUT_PROBLEMS = 500;

/**
 * The lanes whose cards or height a change touched, or null when it touched the whole layout (columns, content width,
 * the board's type), so a write is checked only where it could have added a problem.
 */
function changedLanes(before: Board, after: Board): Set<Id> | null {
  if (
    before.type !== after.type ||
    before.layout?.contentWidth !== after.layout?.contentWidth ||
    JSON.stringify(before.zones) !== JSON.stringify(after.zones)
  ) {
    return null;
  }
  const lanes = new Set<Id>();
  const heights = new Map(before.lanes.map((l) => [l.id, l.height]));
  for (const l of after.lanes) if (heights.get(l.id) !== l.height) lanes.add(l.id);
  const was = new Map(before.cards.map((c) => [c.id, c]));
  for (const c of after.cards) {
    const old = was.get(c.id);
    if (old && old.laneId === c.laneId && old.x === c.x && old.y === c.y && old.zoneId === c.zoneId) continue;
    lanes.add(c.laneId);
    if (old) lanes.add(old.laneId);
  }
  return lanes;
}

/** The layout problems a change added: those of the board after it, less those it already had (#47). */
export function newLayoutProblems(before: Board, after: Board): LayoutProblem[] {
  const lanes = changedLanes(before, after) ?? undefined;
  if (lanes?.size === 0 && zonesRight(after) <= zonesRight(before)) return [];
  const had = new Set(layoutProblems(before, lanes).map(problemKey));
  return layoutProblems(after, lanes).filter((p) => !had.has(problemKey(p)));
}
