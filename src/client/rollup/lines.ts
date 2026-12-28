import type { Rect } from '../../shared/layout';
import type { BlockingLink } from '../../shared/rollup';
import type { Id } from '../../shared/types';

/** An arrowhead's size in flow units: it grows and shrinks with the zoom like the tiles (3 px on screen at the least). */
export const ARROW_FLOW = 90;
/** At most this many card pairs per direction on a line's hover card. */
const MAX_PAIRS = 5;

/**
 * One line between two tiles that block each other: `a < b` are their node ids (`rollup:<areaId>` or
 * `board-tile:<boardId>`), `waits` the tiles that wait (an arrowhead at each), `links` the links it stands for.
 */
export interface TileLine {
  id: string;
  a: string;
  b: string;
  waits: string[];
  links: BlockingLink[];
}

/**
 * The lines between tiles: each link's ends map to the tiles that show their boards (`tileOf`), one line per unordered
 * pair of tiles. A link inside one tile, or with an end on a board no tile shows, draws nothing. Sorted by id.
 */
export function tileLines(blocking: readonly BlockingLink[], tileOf: (boardId: Id) => string | undefined): TileLine[] {
  const pairs = new Map<string, TileLine>();
  for (const l of blocking) {
    const blocker = tileOf(l.blockerBoard);
    const waiting = tileOf(l.waitingBoard);
    if (!blocker || !waiting || blocker === waiting) continue;
    const [a, b] = blocker < waiting ? [blocker, waiting] : [waiting, blocker];
    const id = `${a}--${b}`;
    let line = pairs.get(id);
    if (!line) {
      line = { id, a, b, waits: [], links: [] };
      pairs.set(id, line);
    }
    line.links.push(l);
    if (!line.waits.includes(waiting)) line.waits.push(waiting);
  }
  const out = [...pairs.values()].sort((x, y) => (x.id < y.id ? -1 : 1));
  for (const line of out) line.waits.sort();
  return out;
}

/** Where a ray from the centre of `r` towards (tx, ty) leaves `r` grown by `gap` on every side. */
function edgePoint(r: Rect, tx: number, ty: number, gap: number): { x: number; y: number } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const s = Math.min((r.w / 2 + gap) / Math.abs(dx || 1e-9), (r.h / 2 + gap) / Math.abs(dy || 1e-9));
  return { x: cx + dx * s, y: cy + dy * s };
}

/** A line from `a` to `b` along the line between their centres, stopping `gap` short of each border. */
export function lineEnds(a: Rect, b: Rect, gap: number): { x1: number; y1: number; x2: number; y2: number } {
  const from = edgePoint(a, b.x + b.w / 2, b.y + b.h / 2, gap);
  const to = edgePoint(b, a.x + a.w / 2, a.y + a.h / 2, gap);
  return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
}

/** The names a line's hover card reads, which tile shows a board, and which boards aren't live. */
export interface LineNames {
  /** A tile by node id: its area's title, or its board's. */
  tile: (tileId: string) => string;
  /** The tile that shows a board now (the one `tileLines` was given). */
  tileOf: (boardId: Id) => string | undefined;
  board: (boardId: Id) => string;
  card: (boardId: Id, cardId: Id) => string;
  notLive: (boardId: Id) => boolean;
}

export interface LineCard {
  /** One per direction that has links, the larger first: "A blocks B (n)", up to five pairs, "+ k more" or null. */
  directions: { title: string; pairs: string[]; more: string | null }[];
  /** "<board> is not live; this may be out of date" for each board of the line's links that isn't live. */
  notLive: string[];
}

/** What hovering a line says. */
export function lineCard(line: TileLine, names: LineNames): LineCard {
  const ways = [
    { from: line.a, to: line.b, links: [] as BlockingLink[] },
    { from: line.b, to: line.a, links: [] as BlockingLink[] },
  ];
  const boards = new Set<Id>();
  for (const l of line.links) {
    // A link whose waiting card sits under `b` runs a → b.
    (names.tileOf(l.waitingBoard) === line.b ? ways[0] : ways[1])?.links.push(l);
    boards.add(l.blockerBoard);
    boards.add(l.waitingBoard);
  }
  const directions = ways
    .filter((w) => w.links.length > 0)
    .sort((x, y) => y.links.length - x.links.length)
    .map((w) => ({
      title: `${names.tile(w.from)} blocks ${names.tile(w.to)} (${w.links.length})`,
      pairs: w.links
        .slice(0, MAX_PAIRS)
        .map((l) => `${names.card(l.blockerBoard, l.blockerCard)} → ${names.card(l.waitingBoard, l.waitingCard)}`),
      more: w.links.length > MAX_PAIRS ? `+ ${w.links.length - MAX_PAIRS} more` : null,
    }));
  const notLive = [...boards]
    .filter(names.notLive)
    .sort()
    .map((id) => `${names.board(id)} is not live; this may be out of date`);
  return { directions, notLive };
}
