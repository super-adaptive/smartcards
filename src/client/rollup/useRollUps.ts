import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { boardAccessOf } from '../../shared/boardAccess';
import { boardTypeOf } from '../../shared/boardTypes/registry';
import { BRAINSTORM_TYPE } from '../../shared/brainstorm';
import type { ColumnTint } from '../../shared/columns';
import { sameValue } from '../../shared/json';
import type { Rect } from '../../shared/layout';
import type { CanvasLink } from '../../shared/links';
import {
  type AreaTileFigures,
  areaTileFigures,
  areaTiles,
  type BlockingLink,
  type BoardTileFigures,
  blockingLinks,
  boardTileFigures,
  linkBlocked,
  liveLinks,
  type RollUp,
  type RollUpBoard,
  rollUp,
} from '../../shared/rollup';
import type { Board, Id } from '../../shared/types';
import { levelNumber, type ViewLevel } from '../../shared/views';
import type { BoardLook } from '../canvas/boardLook';
import { boardTileId, rollupId } from '../canvas/nodeIds';
import { prefersReducedMotion } from '../effects/useCelebrations';
import { useStableSet } from '../useStableSet';
import type { Box } from './fit';
import { levelLabel, ROLLUP_FADE_MS } from './levels';
import { type TileLine, tileLines } from './lines';
import { type Pin, shownLevelNumber } from './pin';
import {
  type AreaLevelLayout,
  areaLevelLayout,
  type BoardTileLevelLayout,
  boardTileLevelLayout,
  boardTileMin,
  replacedBy,
} from './tiles';

type Look = 'shown' | 'dimmed' | 'hidden';
type Fading = 'in' | 'out' | null;

/** One area's roll-up as it is drawn: where, what it says, how live, how filtered and whether it is fading. */
export interface RollUpTile {
  areaId: Id;
  rect: Rect;
  /** The area's colour, for the tile's border; null when it has none. */
  color: ColumnTint | null;
  rollUp: RollUp;
  /** The boards of the tile that are not subscribed: their rows say Not live. */
  notLive: number;
  notLiveIds: readonly Id[];
  look: Look;
  fading: Fading;
}

/** One board's tile as it is drawn: 4:3 about its frame, with its figures (null while the board isn't held). */
export interface BoardTile {
  boardId: Id;
  rect: Rect;
  title: string;
  figures: BoardTileFigures | null;
  /** The board's admins, in order; empty while the board isn't held. */
  admins: Id[];
  /** The board is not subscribed: its figures may be stale. */
  notLive: boolean;
  look: Look;
  fading: Fading;
}

export interface RollUpInput {
  /** The boards the browser holds. */
  boards: readonly Board[];
  /** The canvas's board list: what is known of a board not loaded yet. */
  known: readonly { id: Id; title: string; brainstorm?: true }[];
  /** The canvas's areas, in the order their tiles are listed. */
  areas: readonly { id: Id; title: string; color?: ColumnTint }[];
  /** Stands for `areas` (ids, titles and colours): what is worked out from them is worked out again only when it changes. */
  areasKey: string;
  /** The area each board sits in (its placement's `areaId`); a board outside every area is absent. */
  areaOf: ReadonlyMap<Id, Id>;
  links: readonly CanvasLink[];
  /** The drawn boards' frames: a board with one is a drawn board. */
  frames: ReadonlyMap<Id, Rect>;
  /** The level the zoom is at, with hysteresis (0 shows boards, 1 board tiles, 2 the areas). */
  zoomLevel: number;
  pin: Pin;
  walking: boolean;
  subscribed: ReadonlySet<Id>;
  /** The looks of whole boards: a tile is dimmed or hidden when every board it replaces is. */
  looks?: ReadonlyMap<Id, BoardLook>;
}

export interface RollUps {
  /** How many levels the canvas has: 0 with no drawn board, 1 with boards but none in an area, 2 with an area tile (B3). */
  levels: 0 | 1 | 2;
  /** The level shown now: 0 boards, 1 board tiles, 2 the areas. */
  level: 0 | 1 | 2;
  /** What a level shows, in words: `Boards`, `Board tiles` or `Areas`. */
  levelName: (level: ViewLevel) => string;
  /** Whether a tile of `level` replaces the board: a view's level that would is not pinned (final review I1). */
  replacedAt: (level: ViewLevel, boardId: Id) => boolean;
  /** The area tiles to draw: those of the area level, then any fading out. A constant while there are none. */
  tiles: RollUpTile[];
  /** The board tiles to draw: every drawn board not under an area tile, then any fading out. A constant while none. */
  boardTiles: BoardTile[];
  /** Each board a tile replaces to that tile's node id: `rollup:<areaId>` or `board-tile:<boardId>`. */
  replaced: ReadonlyMap<Id, string>;
  /** Each tile of the current level to its rect, by node id: `rollup:<areaId>` (4:3, shrunk apart) or `board-tile:<boardId>` (4:3 about its frame, at least its minimum, shrunk apart). */
  tileRects: ReadonlyMap<string, Rect>;
  /** Where the board-tile level's tiles sit, whatever level is shown; null on a canvas without a drawn board. */
  boardTileLevel: BoardTileLevelLayout | null;
  /** Where the area level's tiles sit, whatever level is shown; null on a canvas without the area level. */
  areaLevel: AreaLevelLayout | null;
  /** The replaced boards whose tile has finished fading in, or that were already hidden: they are drawn no more. */
  replacedNow: ReadonlySet<Id>;
  /** The areas whose tile has finished fading in: the area is drawn no more, its tile carries its colour and title. */
  areasReplacedNow: ReadonlySet<Id>;
  /**
   * One line per pair of the current level's tiles that block each other (empty while boards are shown). Keeps its
   * identity while the blocking links and `replaced` stay the same: a pan or a zoom never changes it.
   */
  lines: TileLine[];
}

const NO_TILES: RollUpTile[] = [];
const NO_BOARD_TILES: BoardTile[] = [];
const NO_REPLACED: ReadonlyMap<Id, string> = new Map();
const NO_IDS: ReadonlySet<Id> = new Set();
const NO_RECTS: ReadonlyMap<string, Rect> = new Map();
const NO_MINS: ReadonlyMap<Id, Box> = new Map();
const NO_BLOCKED: ReadonlySet<Id> = new Set();
const NO_LINKS: readonly CanvasLink[] = [];
const NO_BLOCKING: readonly BlockingLink[] = [];
const NO_LINES: TileLine[] = [];

interface Leaving {
  tiles: RollUpTile[];
  boardTiles: BoardTile[];
}
const NO_LEAVING: Leaving = { tiles: NO_TILES, boardTiles: NO_BOARD_TILES };

/** What a level change carries over from the level left: its tiles' node ids, and the boards it had hidden. */
interface Carried {
  stay: ReadonlySet<string>;
  hidden: ReadonlySet<Id>;
}
const NO_CARRY: Carried = { stay: NO_IDS, hidden: NO_IDS };

/** What the last commit showed. */
interface Shown {
  cut: 1 | 2 | null;
  tiles: RollUpTile[];
  boardTiles: BoardTile[];
  hidden: ReadonlySet<Id>;
}
const NOTHING_SHOWN: Shown = { cut: null, tiles: NO_TILES, boardTiles: NO_BOARD_TILES, hidden: NO_IDS };

/** The tiles a level change leaves, fading out. */
function leavingFrom(was: Shown): Leaving {
  if (was.tiles.length === 0 && was.boardTiles.length === 0) return NO_LEAVING;
  return {
    tiles: was.tiles.map((t) => ({ ...t, fading: 'out' as const })),
    boardTiles: was.boardTiles.map((t) => ({ ...t, fading: 'out' as const })),
  };
}

/** What a change from one tile level to another carries over; nothing to or from boards. */
function carryFrom(was: Shown, cut: 1 | 2 | null): Carried {
  if (cut === null || was.cut === null) return NO_CARRY;
  return {
    stay: new Set([...was.tiles.map((t) => rollupId(t.areaId)), ...was.boardTiles.map((t) => boardTileId(t.boardId))]),
    hidden: was.hidden,
  };
}

interface BaseBoard extends RollUpBoard {
  board: Board | null;
}

/**
 * A board's figures are kept while it, its link-blocked cards and the live links on it stay the same. The links are the
 * live ones (`liveLinks`), so a card deleted at a link's other end changes them and the figures are worked out again.
 */
type FigureCache = WeakMap<Board, { blocked: string; links: readonly CanvasLink[]; value: BoardTileFigures }>;

function figuresOf(
  cache: FigureCache,
  board: Board,
  links: readonly CanvasLink[],
  blocked: ReadonlySet<Id>,
  boardOf: (id: Id) => Board | undefined,
): BoardTileFigures {
  const key = [...blocked].sort().join('\n');
  const hit = cache.get(board);
  if (hit && hit.blocked === key && sameValue(hit.links, links)) return hit.value;
  const value = boardTileFigures(board, links, blocked, boardOf);
  cache.set(board, { blocked: key, links, value });
  return value;
}

/** An area's type figures are kept while its boards (the same objects) and the canvas's live links (the same list) stay. */
type AreaCache = Map<Id, { boards: readonly Board[]; links: readonly CanvasLink[]; value: AreaTileFigures }>;

function areaFiguresOf(
  cache: AreaCache,
  areaId: Id,
  boards: readonly Board[],
  links: readonly CanvasLink[],
  boardOf: (id: Id) => Board | undefined,
): AreaTileFigures {
  const hit = cache.get(areaId);
  if (hit && hit.links === links && hit.boards.length === boards.length && hit.boards.every((b, i) => b === boards[i]))
    return hit.value;
  const value = areaTileFigures(boards, links, boardOf);
  cache.set(areaId, { boards, links, value });
  return value;
}

function lookOf(ids: readonly Id[], looks: ReadonlyMap<Id, BoardLook> | undefined): Look {
  if (!looks || looks.size === 0 || ids.length === 0) return 'shown';
  if (ids.every((id) => looks.get(id) === 'hidden')) return 'hidden';
  if (ids.every((id) => looks.get(id) === 'dimmed')) return 'dimmed';
  return 'shown';
}

/** `next`, or `was` while it holds the very same links: the list keeps its identity while no link changes. */
function sameLinks(was: readonly CanvasLink[], next: CanvasLink[]): readonly CanvasLink[] {
  return was.length === next.length && next.every((l, i) => l === was[i]) ? was : next;
}

/** The previous tiles to fade out, minus those the level shown now still draws. */
function withLeaving<T>(current: T[], leaving: T[], idOf: (t: T) => Id): T[] {
  if (leaving.length === 0) return current;
  const here = new Set(current.map(idOf));
  const out = leaving.filter((t) => !here.has(idOf(t)));
  return out.length === 0 ? current : [...current, ...out];
}

/**
 * The roll-up tiles for a canvas: worked out from the boards the browser holds, only while a tile level is shown or a
 * tile is fading (a canvas at Close unpinned derives nothing). At level 1 every drawn board gives way to its board
 * tile; at level 2 the boards of an area give way to its area tile and a board outside every area keeps its board tile
 * (B4). Tiles keep their identity while their value stays, so a change on one board renders only the tile that holds it.
 */
export function useRollUps(input: RollUpInput): RollUps {
  const { boards, known, areas, areasKey, areaOf, links, frames, zoomLevel, pin, walking, subscribed, looks } = input;

  // Every board of the canvas: the loaded ones by their own document, the rest by the canvas's board list.
  const base = useMemo<BaseBoard[]>(() => {
    const held = new Map(boards.map((b) => [b.id, b]));
    const out: BaseBoard[] = known.map((k) => {
      const board = held.get(k.id) ?? null;
      const brainstorm = k.brainstorm === true || (board !== null && boardTypeOf(board) === BRAINSTORM_TYPE);
      return {
        id: k.id,
        title: board?.title ?? k.title,
        areaId: areaOf.get(k.id) ?? null,
        summary: null,
        board,
        ...(brainstorm ? { brainstorm } : {}),
      };
    });
    const listed = new Set(known.map((k) => k.id));
    for (const b of boards) {
      if (!listed.has(b.id))
        out.push({ id: b.id, title: b.title, areaId: areaOf.get(b.id) ?? null, summary: null, board: b });
    }
    return out;
  }, [boards, known, areaOf]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `areasKey` stands for `areas`
  const areaList = useMemo(() => areas, [areasKey]);
  // The areas holding some board of the canvas, by value: a change on a board keeps it.
  const groupsRef = useRef<{ areaId: Id; boardIds: Id[] }[]>([]);
  const groups = useMemo(() => {
    const next = areaTiles(areaList, base);
    if (!sameValue(groupsRef.current, next)) groupsRef.current = next;
    return groupsRef.current;
  }, [areaList, base]);
  // Board tiles exist while a board is drawn; the area level while some board of the canvas sits in an area that exists.
  const levels: 0 | 1 | 2 = frames.size === 0 ? 0 : groups.length > 0 ? 2 : 1;
  // Each drawn board's least tile size, by value: it changes only with a board's statuses, open goals or kind.
  const minsRef = useRef<ReadonlyMap<Id, Box>>(NO_MINS);
  const mins = useMemo(() => {
    const next = new Map<Id, Box>();
    for (const b of base) if (frames.has(b.id)) next.set(b.id, boardTileMin(b.board));
    const was = minsRef.current;
    const same = was.size === next.size && [...next].every(([id, m]) => sameValue(was.get(id), m));
    if (!same) minsRef.current = next;
    return minsRef.current;
  }, [base, frames]);
  // Where each level's tiles sit, whatever level is shown: Fit canvas fits them before the level is reached.
  const boardTileLevel = useMemo(
    () => (levels === 0 ? null : boardTileLevelLayout(frames, mins)),
    [levels, frames, mins],
  );
  const areaLevel = useMemo(
    () => (levels === 2 && boardTileLevel ? areaLevelLayout(groups, frames, mins, boardTileLevel) : null),
    [levels, groups, frames, mins, boardTileLevel],
  );
  const levelName = useCallback((level: ViewLevel): string => levelLabel(levelNumber(level)), []);
  const replacedAt = useCallback(
    (level: ViewLevel, boardId: Id): boolean => {
      const n = levelNumber(level);
      if (n === 0) return false;
      if (frames.has(boardId)) return true;
      if (n === 1) return false;
      const inArea = base.find((b) => b.id === boardId)?.areaId;
      return !!inArea && areaList.some((a) => a.id === inArea);
    },
    [frames, base, areaList],
  );
  const level = shownLevelNumber(levels, zoomLevel, pin, walking);
  // The fade below tracks which level's tiles are shown: board tiles (1), the areas (2), or none (null).
  const cut: 1 | 2 | null = level === 0 ? null : level;

  // Whether the tiles of `cut` have finished fading in (the boards they replace are no longer drawn).
  const [applied, setApplied] = useState<1 | 2 | null>(null);
  const [leaving, setLeaving] = useState<Leaving>(NO_LEAVING);
  const [carried, setCarried] = useState<Carried>(NO_CARRY);
  // Read once per level change: a fade starts only then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `cut` is when it is read again
  const reduced = useMemo(() => prefersReducedMotion(), [cut]);
  const appliedNow = reduced ? cut : applied;
  const fadingIn = cut !== null && appliedNow !== cut;

  // A level change starts a fade: the tiles of the level left fade out (all but those the new level still draws), and
  // the new ones are applied when their fade ends. What the level left had is set while rendering the change (not in an
  // effect after it), so a tile that goes on to fade out is never absent from one commit: it would unmount and mount
  // again, a second mount of every tile per crossing. The render of the change already reads it (`carriedNow`), so the
  // tiles it keeps are never remade as fading in.
  const shown = useRef<Shown>(NOTHING_SHOWN);
  const [seenCut, setSeenCut] = useState(cut);
  const changed = seenCut !== cut;
  const carriedNow = changed ? carryFrom(shown.current, cut) : carried;
  if (changed) {
    setSeenCut(cut);
    setLeaving(shown.current.cut !== null && !reduced ? leavingFrom(shown.current) : NO_LEAVING);
    setCarried(carriedNow);
  }

  const figures = useRef<FigureCache>(new WeakMap());
  const areaFigures = useRef<AreaCache>(new Map());
  const liveRef = useRef<readonly CanvasLink[]>(NO_LINKS);
  const tileRefs = useRef(new Map<Id, RollUpTile>());
  const boardTileRefs = useRef(new Map<Id, BoardTile>());
  const drawn = useMemo(() => {
    if (cut === null) return null;
    const held = new Map<Id, Board>();
    for (const b of base) if (b.board) held.set(b.id, b.board);
    const boardOf = (id: Id) => held.get(id);
    const blocked = linkBlocked(links, boardOf);
    const blocking = blockingLinks(links, boardOf);
    // A link to a card gone from a held board counts on no tile (B6); the list keeps its identity while it stays.
    const live = sameLinks(liveRef.current, liveLinks(links, boardOf));
    liveRef.current = live;
    // The live links on each board: a board's figures are worked out again only when its own change.
    const on = new Map<Id, CanvasLink[]>();
    const add = (id: Id, l: CanvasLink) => {
      const list = on.get(id);
      if (list) list.push(l);
      else on.set(id, [l]);
    };
    for (const l of live) {
      add(l.from.boardId, l);
      if (l.to.boardId !== l.from.boardId) add(l.to.boardId, l);
    }
    const rollBoards: RollUpBoard[] = base.map((b) => ({
      id: b.id,
      title: b.title,
      areaId: b.areaId,
      ...(b.brainstorm ? { brainstorm: true } : {}),
      summary: b.board
        ? figuresOf(figures.current, b.board, on.get(b.id) ?? NO_LINKS, blocked.get(b.id) ?? NO_BLOCKED, boardOf)
        : null,
    }));
    const fadeOf = (id: string): Fading => (fadingIn && !carriedNow.stay.has(id) ? 'in' : null);
    const byTile = new Map<string, Id[]>();

    const tiles: RollUpTile[] = [];
    const nextTiles = new Map<Id, RollUpTile>();
    if (cut === 2 && areaLevel) {
      const previous = tileRefs.current;
      for (const { areaId, boardIds: ids } of areaLevel.groups) {
        const rect = areaLevel.tileRects.get(rollupId(areaId));
        if (!rect) continue;
        byTile.set(rollupId(areaId), ids);
        const notLiveIds = ids.filter((id) => !subscribed.has(id)).sort();
        const areaBoards = ids.map((id) => held.get(id));
        const made: RollUpTile = {
          areaId,
          rect,
          color: areaList.find((a) => a.id === areaId)?.color ?? null,
          rollUp: {
            ...rollUp({ areas: areaList, boards: rollBoards }, areaId),
            figures: areaBoards.every((b): b is Board => b !== undefined)
              ? areaFiguresOf(areaFigures.current, areaId, areaBoards, live, boardOf)
              : null,
          },
          notLive: notLiveIds.length,
          notLiveIds,
          look: lookOf(ids, looks),
          fading: fadeOf(rollupId(areaId)),
        };
        const was = previous.get(areaId);
        const kept = was && sameValue(was, made) ? was : made;
        nextTiles.set(areaId, kept);
        tiles.push(kept);
      }
    }
    tileRefs.current = nextTiles;

    // Every drawn board not under an area tile has its own tile, about its frame.
    const underArea = new Set<Id>();
    for (const ids of byTile.values()) for (const id of ids) underArea.add(id);
    const heldBoards = new Map(base.map((b) => [b.id, b.board]));
    const boardTiles: BoardTile[] = [];
    const previousBoards = boardTileRefs.current;
    const nextBoards = new Map<Id, BoardTile>();
    const boardRects = (cut === 2 ? areaLevel : boardTileLevel)?.tileRects ?? NO_RECTS;
    for (const b of rollBoards) {
      const id = boardTileId(b.id);
      const rect = boardRects.get(id);
      if (!rect || underArea.has(b.id)) continue;
      byTile.set(id, [b.id]);
      const made: BoardTile = {
        boardId: b.id,
        rect,
        title: b.title,
        figures: b.summary,
        admins: heldBoards.get(b.id) ? boardAccessOf(heldBoards.get(b.id) as Board).admins : [],
        notLive: !subscribed.has(b.id),
        look: lookOf([b.id], looks),
        fading: fadeOf(id),
      };
      const was = previousBoards.get(b.id);
      const kept = was && sameValue(was, made) ? was : made;
      nextBoards.set(b.id, kept);
      boardTiles.push(kept);
    }
    boardTileRefs.current = nextBoards;
    const rects = new Map<string, Rect>();
    for (const t of tiles) rects.set(rollupId(t.areaId), t.rect);
    for (const t of boardTiles) rects.set(boardTileId(t.boardId), t.rect);
    return { tiles, boardTiles, byTile, rects, blocking };
  }, [cut, areaLevel, boardTileLevel, areaList, base, links, subscribed, looks, fadingIn, carriedNow]);

  // The tiles of the level shown, and the ones just left while they fade out.
  const current = drawn?.tiles ?? NO_TILES;
  const currentBoards = drawn?.boardTiles ?? NO_BOARD_TILES;
  const tiles = useMemo(() => withLeaving(current, leaving.tiles, (t) => t.areaId), [current, leaving]);
  const boardTiles = useMemo(
    () => withLeaving(currentBoards, leaving.boardTiles, (t) => t.boardId),
    [currentBoards, leaving],
  );

  // The rects of the current level's tiles, by value.
  const rectsRef = useRef(NO_RECTS);
  const tileRects = useMemo(() => {
    const next = drawn?.rects ?? NO_RECTS;
    const was = rectsRef.current;
    const same = was.size === next.size && [...next].every(([id, r]) => sameValue(was.get(id), r));
    rectsRef.current = same ? was : next;
    return rectsRef.current;
  }, [drawn]);

  // What the tiles replace, by value.
  const replacedRef = useRef(NO_REPLACED);
  const replaced = useMemo(() => {
    const next = drawn ? replacedBy(drawn.byTile) : NO_REPLACED;
    const was = replacedRef.current;
    const same = was.size === next.size && [...next].every(([id, tile]) => was.get(id) === tile);
    replacedRef.current = same ? was : next;
    return replacedRef.current;
  }, [drawn]);

  // The links that block across held boards, by value; then one line per pair of tiles they join.
  const blockingRef = useRef(NO_BLOCKING);
  const blocking = useMemo(() => {
    const next = drawn?.blocking ?? NO_BLOCKING;
    if (!sameValue(blockingRef.current, next)) blockingRef.current = next;
    return blockingRef.current;
  }, [drawn]);
  const lines = useMemo(
    () => (replaced.size === 0 || blocking.length === 0 ? NO_LINES : tileLines(blocking, (id) => replaced.get(id))),
    [blocking, replaced],
  );

  // The boards hidden now: those under tiles that have finished fading in, and, while a change between two tile levels
  // fades, those the level left had hidden (no frame comes back between board tiles and the areas).
  const hiddenNow = useMemo(() => {
    if (cut === null || replaced.size === 0) return NO_IDS;
    if (appliedNow === cut) return new Set(replaced.keys());
    if (carriedNow.hidden.size === 0) return NO_IDS;
    const out = new Set<Id>();
    for (const id of replaced.keys()) if (carriedNow.hidden.has(id)) out.add(id);
    return out;
  }, [cut, appliedNow, replaced, carriedNow]);
  const replacedNow = useStableSet(hiddenNow);
  // The areas under a finished area tile: the same fade rule, on the area level's own tiles only.
  const areasHiddenNow = useMemo(() => {
    if (cut === null || appliedNow !== cut || !drawn || drawn.tiles.length === 0) return NO_IDS;
    return new Set(drawn.tiles.map((t) => t.areaId));
  }, [cut, appliedNow, drawn]);
  const areasReplacedNow = useStableSet(areasHiddenNow);

  useLayoutEffect(() => {
    if (cut === null) setApplied(null);
    else if (reduced) setApplied(cut);
    else {
      const timer = setTimeout(() => setApplied(cut), ROLLUP_FADE_MS);
      return () => clearTimeout(timer);
    }
  }, [cut, reduced]);
  useLayoutEffect(() => {
    shown.current = { cut, tiles: current, boardTiles: currentBoards, hidden: replacedNow };
  });
  useEffect(() => {
    if (leaving === NO_LEAVING) return;
    const timer = setTimeout(() => setLeaving(NO_LEAVING), ROLLUP_FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  return {
    levels,
    level,
    levelName,
    replacedAt,
    tiles,
    boardTiles,
    replaced,
    tileRects,
    boardTileLevel,
    areaLevel,
    replacedNow,
    areasReplacedNow,
    lines,
  };
}
