import type { Area } from './areas';
import { linkWaitingOn, relationWaitingOn } from './blocking';
import { BRAINSTORM_TYPE } from './brainstorm';
import { cardIndex } from './cardIndex';
import { isClosedStatus } from './derive';
import { statusRole } from './layout';
import { type CanvasLink, LINK_TYPES, relationPhrase } from './links';
import { storyMapOf } from './storyMap';
import type { Board, Id, RelationTypeDef } from './types';

const isBrainstorm = (board: Board) => board.type === BRAINSTORM_TYPE;

/** What a board, or an area of boards, adds up to. Only a board's own cards count: a linked clone never does. */
export interface Figures {
  cards: number;
  open: number;
  attention: number;
  done: number;
  dropped: number;
  /** Cards not closed and waiting on an unclosed card through `blocks` or `needs`. */
  blocked: number;
  /** Value cards not yet achieved. */
  goalsOpen: number;
  goalsAchieved: number;
}

export const ZERO_FIGURES: Figures = Object.freeze({
  cards: 0,
  open: 0,
  attention: 0,
  done: 0,
  dropped: 0,
  blocked: 0,
  goalsOpen: 0,
  goalsAchieved: 0,
});

export function addFigures(a: Figures, b: Figures): Figures {
  return {
    cards: a.cards + b.cards,
    open: a.open + b.open,
    attention: a.attention + b.attention,
    done: a.done + b.done,
    dropped: a.dropped + b.dropped,
    blocked: a.blocked + b.blocked,
    goalsOpen: a.goalsOpen + b.goalsOpen,
    goalsAchieved: a.goalsAchieved + b.goalsAchieved,
  };
}

export interface TopGoal {
  laneId: Id;
  valueCardId: Id;
  title: string;
}
export const ROLLUP_TOP_GOALS = 2;

export interface BoardFigures {
  figures: Figures;
  topGoals: TopGoal[];
  /** A story map shows its stories and released items apart; its `figures` are all zero. */
  storyMap: { stories: number; released: number } | null;
  /** Set on a brainstorm board: its stickies carry no status, so it adds nothing to a roll-up (call 13). */
  brainstorm?: true;
}

/**
 * For a link's `blocks` or `needs` pair, which end waits and which end it waits on; null for any other type. Links keep
 * this fixed meaning; relations read their board's flags (`relationWaitingOn`).
 */
export function waitingOn<T>(typeId: Id, from: T, to: T): { waiting: T; blocker: T } | null {
  return linkWaitingOn(typeId, from, to);
}

/** One active `blocks`/`needs` link whose blocker and waiting cards are both open, with the two ends it joins. */
export interface BlockingLink {
  linkId: Id;
  blockerBoard: Id;
  blockerCard: Id;
  waitingBoard: Id;
  waitingCard: Id;
}

/**
 * The active `blocks`/`needs` links that block something: `blocks` blocks the `to` end while the `from` card is open,
 * `needs` blocks the `from` end while the `to` card is open. Pending, rejected and dangling links, closed ends, and
 * ends on boards that aren't held, block nothing.
 */
export function blockingLinks(links: readonly CanvasLink[], boardOf: (id: Id) => Board | undefined): BlockingLink[] {
  const isOpen = (ref: CanvasLink['from']): boolean => {
    const board = boardOf(ref.boardId);
    const found = board ? cardIndex(board).get(ref.cardId) : undefined;
    return !!board && !!found && !isClosedStatus(board, found.statusId);
  };
  const out: BlockingLink[] = [];
  for (const l of links) {
    const pair = l.state === 'active' ? waitingOn(l.typeId, l.from, l.to) : null;
    if (!pair || !isOpen(pair.blocker) || !isOpen(pair.waiting)) continue;
    out.push({
      linkId: l.id,
      blockerBoard: pair.blocker.boardId,
      blockerCard: pair.blocker.cardId,
      waitingBoard: pair.waiting.boardId,
      waitingCard: pair.waiting.cardId,
    });
  }
  return out;
}

/** Per board, its cards blocked over active links (see `blockingLinks`). */
export function linkBlocked(links: readonly CanvasLink[], boardOf: (id: Id) => Board | undefined): Map<Id, Set<Id>> {
  const blocked = new Map<Id, Set<Id>>();
  for (const l of blockingLinks(links, boardOf)) {
    const set = blocked.get(l.waitingBoard) ?? new Set<Id>();
    set.add(l.waitingCard);
    blocked.set(l.waitingBoard, set);
  }
  return blocked;
}

/** Percent of the counted cards that are done, rounded down; null when no card counts (dropped cards don't). */
export function pctDone(f: Figures): number | null {
  const counted = f.cards - f.dropped;
  return counted > 0 ? Math.floor((100 * f.done) / counted) : null;
}

/** Whether a link end may still be a card: always while its board isn't held, else whether the board has the card. */
function endLives(ref: CanvasLink['from'], boardOf: (id: Id) => Board | undefined): boolean {
  const board = boardOf(ref.boardId);
  return !board || cardIndex(board).has(ref.cardId);
}

/**
 * The links no tile counts as dangling: an end on a held board must be one of its cards. An end on a board that isn't
 * held can't be checked, so it counts; `linkBlocked` skips those too, but only because it can't tell whether the card is
 * open. A link that blocks is therefore always counted, and a dangling link is counted on no tile.
 */
export function liveLinks(links: readonly CanvasLink[], boardOf: (id: Id) => Board | undefined): CanvasLink[] {
  return links.filter((l) => endLives(l.from, boardOf) && endLives(l.to, boardOf));
}

/** The figures of one board. `blockedByLinks` is this board's entry of `linkBlocked(...)`. */
export function boardFigures(board: Board, blockedByLinks: ReadonlySet<Id>): BoardFigures {
  if (isBrainstorm(board)) return { figures: ZERO_FIGURES, topGoals: [], storyMap: null, brainstorm: true };
  const story = storyMapOf(board);
  if (story) {
    return {
      figures: ZERO_FIGURES,
      topGoals: [],
      storyMap: { stories: board.cards.length, released: (board.clones ?? []).length },
    };
  }
  const counts = { open: 0, attention: 0, done: 0, dropped: 0 };
  for (const c of board.cards) counts[statusRole(board, c.statusId)]++;

  const index = cardIndex(board);
  const blockedIds = new Set<Id>(blockedByLinks);
  for (const r of board.relations) {
    const pair = relationWaitingOn(board, r.typeId, r.from, r.to);
    if (!pair) continue;
    const { waiting, blocker } = pair;
    const b = index.get(blocker);
    if (b && !isClosedStatus(board, b.statusId)) blockedIds.add(waiting);
  }
  let blocked = 0;
  for (const id of blockedIds) {
    const c = index.get(id);
    if (c && !isClosedStatus(board, c.statusId)) blocked++;
  }

  let goalsOpen = 0;
  let goalsAchieved = 0;
  const topGoals: TopGoal[] = [];
  for (const lane of board.lanes) {
    for (const v of lane.valueCards) {
      if (v.achieved !== null) goalsAchieved++;
      else {
        goalsOpen++;
        if (topGoals.length < ROLLUP_TOP_GOALS) topGoals.push({ laneId: lane.id, valueCardId: v.id, title: v.title });
      }
    }
  }
  return {
    figures: { cards: board.cards.length, ...counts, blocked, goalsOpen, goalsAchieved },
    topGoals,
    storyMap: null,
  };
}

const collator = new Intl.Collator(undefined, { numeric: true });

/** `count` as a whole percentage of `total`; 0 when there is nothing to divide. */
export function sharePct(count: number, total: number): number {
  return total === 0 ? 0 : Math.round((100 * count) / total);
}

/** One row of a tile's bars: a status or a link type with its count and share. `color` is the status or type colour. */
export interface ShareRow {
  id: Id;
  name: string;
  color: string;
  count: number;
  pct: number;
}
export interface LinkShare {
  total: number;
  out: ShareRow[];
  in: ShareRow[];
}
export interface TypeShare {
  total: number;
  types: ShareRow[];
}
export interface BoardTileFigures extends BoardFigures {
  /** Every status of the board in its order, zero included; empty for a story map. */
  statuses: ShareRow[];
  /** Relations on the board, per type. */
  internal: TypeShare;
  /** Active cross-board links with one end on a card this board holds; a link to a card that is gone is skipped. */
  external: LinkShare;
}
export interface AreaTileFigures {
  internal: TypeShare;
  external: LinkShare;
}

type TypeNames = Pick<RelationTypeDef, 'id' | 'name' | 'color' | 'inverse'>;

/** Counts per type id as rows: ids in `order` first, then any other in the order first seen; zero counts dropped. */
function typeRows(
  counts: ReadonlyMap<Id, number>,
  total: number,
  typeOf: (id: Id) => TypeNames | undefined,
  side: 'from' | 'to',
  order: readonly Id[],
): ShareRow[] {
  const ids = [...order.filter((id) => counts.has(id)), ...[...counts.keys()].filter((id) => !order.includes(id))];
  return ids.flatMap((id) => {
    const count = counts.get(id) ?? 0;
    if (count === 0) return [];
    const type = typeOf(id);
    return [
      {
        id,
        name: type ? relationPhrase(type, side) : id,
        color: type?.color ?? '#8a94a6',
        count,
        pct: sharePct(count, total),
      },
    ];
  });
}

const LINK_ORDER = LINK_TYPES.map((t) => t.id);
const linkType = (id: Id): TypeNames | undefined => LINK_TYPES.find((t) => t.id === id);
const bump = (m: Map<Id, number>, id: Id) => m.set(id, (m.get(id) ?? 0) + 1);
const sumOf = (m: ReadonlyMap<Id, number>) => [...m.values()].reduce((a, b) => a + b, 0);

function linkShare(
  out: ReadonlyMap<Id, number>,
  inn: ReadonlyMap<Id, number>,
  typeOf: (id: Id) => TypeNames | undefined,
  order: readonly Id[],
): LinkShare {
  const total = sumOf(out) + sumOf(inn);
  return {
    total,
    out: typeRows(out, total, typeOf, 'from', order),
    in: typeRows(inn, total, typeOf, 'to', order),
  };
}

/**
 * The figures of a board tile: the card figures plus status bars, internal relations and external links. `boardOf`
 * gives the other boards the browser holds: a link whose card there is gone is skipped (`liveLinks`).
 */
export function boardTileFigures(
  board: Board,
  links: readonly CanvasLink[],
  blockedByLinks: ReadonlySet<Id>,
  boardOf: (id: Id) => Board | undefined,
): BoardTileFigures {
  const base = boardFigures(board, blockedByLinks);
  const index = cardIndex(board);

  const statusCounts = new Map<Id, number>();
  for (const c of board.cards) bump(statusCounts, c.statusId);
  const statuses =
    base.storyMap || base.brainstorm
      ? []
      : board.statuses.map((s) => {
          const count = statusCounts.get(s.id) ?? 0;
          return { id: s.id, name: s.name, color: s.color, count, pct: sharePct(count, board.cards.length) };
        });

  const relationCounts = new Map<Id, number>();
  const known = new Set(base.brainstorm ? [] : board.relationTypes.map((t) => t.id));
  for (const r of board.relations) if (known.has(r.typeId)) bump(relationCounts, r.typeId);
  const internalTotal = sumOf(relationCounts);
  const internal = {
    total: internalTotal,
    types: typeRows(
      relationCounts,
      internalTotal,
      (id) => board.relationTypes.find((t) => t.id === id),
      'from',
      board.relationTypes.map((t) => t.id),
    ),
  };

  const out = new Map<Id, number>();
  const inn = new Map<Id, number>();
  for (const l of links) {
    if (l.state !== 'active') continue;
    if (l.from.boardId === board.id && index.has(l.from.cardId)) {
      if (endLives(l.to, boardOf)) bump(out, l.typeId);
    } else if (l.to.boardId === board.id && index.has(l.to.cardId)) {
      if (endLives(l.from, boardOf)) bump(inn, l.typeId);
    }
  }
  return { ...base, statuses, internal, external: linkShare(out, inn, linkType, LINK_ORDER) };
}

/**
 * The type figures of an area: relations inside each board plus active links between two of its boards are internal;
 * active links with exactly one end in the area (on a card that exists, and whose other end is no card gone from a
 * board `boardOf` holds) are external. A custom relation type is named by the first board, in title order, that has
 * it; a built-in link type by `LINK_TYPES`.
 */
export function areaTileFigures(
  allBoards: readonly Board[],
  links: readonly CanvasLink[],
  boardOf: (id: Id) => Board | undefined,
): AreaTileFigures {
  // A brainstorm board adds nothing to its area (call 13).
  const boards = allBoards.filter((b) => !isBrainstorm(b));
  const byId = new Map(boards.map((b) => [b.id, b]));
  const sorted = [...boards].sort((a, b) => collator.compare(a.title, b.title) || (a.id < b.id ? -1 : 1));
  const names = new Map<Id, TypeNames>();
  for (const b of sorted) for (const t of b.relationTypes) if (!names.has(t.id)) names.set(t.id, t);
  const typeOf = (id: Id) => linkType(id) ?? names.get(id);
  const order = [...LINK_ORDER, ...[...names.keys()].filter((id) => !LINK_ORDER.includes(id))];

  const internal = new Map<Id, number>();
  for (const b of boards) {
    const known = new Set(b.relationTypes.map((t) => t.id));
    for (const r of b.relations) if (known.has(r.typeId)) bump(internal, r.typeId);
  }
  const out = new Map<Id, number>();
  const inn = new Map<Id, number>();
  for (const l of links) {
    if (l.state !== 'active') continue;
    const from = byId.get(l.from.boardId);
    const to = byId.get(l.to.boardId);
    const fromHeld = from ? cardIndex(from).has(l.from.cardId) : false;
    const toHeld = to ? cardIndex(to).has(l.to.cardId) : false;
    if (from && to) {
      if (fromHeld && toHeld) bump(internal, l.typeId);
    } else if (from && fromHeld) {
      if (endLives(l.to, boardOf)) bump(out, l.typeId);
    } else if (to && toHeld) {
      if (endLives(l.from, boardOf)) bump(inn, l.typeId);
    }
  }
  const total = sumOf(internal);
  return {
    internal: { total, types: typeRows(internal, total, typeOf, 'from', order) },
    external: linkShare(out, inn, typeOf, order),
  };
}

/** A board of the canvas as a roll-up sees it; `summary` is null while the browser doesn't hold its document. */
export interface RollUpBoard {
  id: Id;
  title: string;
  /**
   * The area the board sits in (its placement's `areaId`); null for a board outside every area, which keeps its board
   * tile at the area level.
   */
  areaId: Id | null;
  summary: BoardTileFigures | null;
  /** A brainstorm board, known before it is held (the board list's type): it adds no row, missing or not (call 13). */
  brainstorm?: boolean;
}

/**
 * The area tiles: one per area that holds at least one of `boards`, in `areas` order, with the ids of the boards it
 * replaces in `boards` order. A board outside every area (or in an area that is gone) has no area tile and keeps its
 * board tile.
 */
export function areaTiles(
  areas: readonly Pick<Area, 'id'>[],
  boards: readonly Pick<RollUpBoard, 'id' | 'areaId'>[],
): { areaId: Id; boardIds: Id[] }[] {
  const byArea = new Map<Id, Id[]>();
  for (const b of boards) {
    if (b.areaId === null) continue;
    const ids = byArea.get(b.areaId);
    if (ids) ids.push(b.id);
    else byArea.set(b.areaId, [b.id]);
  }
  return areas.flatMap((a) => {
    const boardIds = byArea.get(a.id);
    return boardIds ? [{ areaId: a.id, boardIds }] : [];
  });
}

export type RollUpRow =
  | { kind: 'board'; boardId: Id; title: string; figures: Figures; topGoals: TopGoal[] }
  | { kind: 'storyMap'; boardId: Id; title: string; stories: number; released: number }
  | { kind: 'missing'; boardId: Id; title: string };

export interface RollUp {
  areaId: Id;
  name: string;
  boardIds: Id[];
  rows: RollUpRow[];
  totals: Figures;
  missing: number;
  /** Type figures of the whole area; null unless every board of it is held (`held` in the input). */
  figures: AreaTileFigures | null;
}

export interface RollUpInput {
  areas: readonly Pick<Area, 'id' | 'title'>[];
  boards: readonly RollUpBoard[];
  /** The board document when the browser holds it; with `links` it lets an area work out its type figures. */
  held?: (id: Id) => Board | undefined;
  links?: readonly CanvasLink[];
}

/** The roll-up of one area: one row per board in it (by title), and their sum. */
export function rollUp(input: RollUpInput, areaId: Id): RollUp {
  const { areas, boards, held, links = [] } = input;
  const inArea = boards.filter((b) => b.areaId === areaId);
  const rows: RollUpRow[] = [];
  const sorted = [...inArea].sort(
    (a, b) => collator.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const b of sorted) {
    if (b.brainstorm || b.summary?.brainstorm) continue; // adds nothing to a roll-up (call 13)
    if (!b.summary) rows.push({ kind: 'missing', boardId: b.id, title: b.title });
    else if (b.summary.storyMap) {
      rows.push({ kind: 'storyMap', boardId: b.id, title: b.title, ...b.summary.storyMap });
    } else
      rows.push({
        kind: 'board',
        boardId: b.id,
        title: b.title,
        figures: b.summary.figures,
        topGoals: b.summary.topGoals,
      });
  }
  const counted = inArea.filter((b) => !b.brainstorm);
  const heldBoards = held ? counted.map((b) => held(b.id)) : [];
  const figures =
    held && heldBoards.every((b): b is Board => b !== undefined) ? areaTileFigures(heldBoards, links, held) : null;
  const totals = rows.reduce((sum, r) => (r.kind === 'board' ? addFigures(sum, r.figures) : sum), ZERO_FIGURES);
  return {
    areaId,
    name: areas.find((a) => a.id === areaId)?.title ?? areaId,
    boardIds: inArea.map((b) => b.id),
    rows,
    totals,
    missing: counted.filter((b) => b.summary === null).length,
    figures,
  };
}
