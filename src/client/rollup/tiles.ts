import { BRAINSTORM_TYPE } from '../../shared/brainstorm';
import type { Rect } from '../../shared/layout';
import { ROLLUP_TOP_GOALS, type RollUpRow } from '../../shared/rollup';
import { storyMapOf } from '../../shared/storyMap';
import type { Board, Id } from '../../shared/types';
import type { ViewTarget } from '../../shared/views';
import { boardTileId, rollupId } from '../canvas/nodeIds';
import { canvasBounds } from '../canvas/zoom';
import { type BoardFitContent, type Box, boardLayoutSize, boardMinLayout } from './fit';
import {
  AREA_TITLE_BAND,
  areaTileRect,
  BOARD_TILE_MIN_ZOOM,
  boardTileRect,
  pushApart,
  shrinkApart,
  type TileItem,
} from './geometry';
import { enterZoom, exitZoom, ROLLUP_EXIT_ZOOM } from './levels';
import { BORDER_PX } from './panel';

/** How far a tile reaches past the boards it replaces, in flow units. */
export const ROLLUP_PAD = 48;

/** Where a tile sits: its boards' bounding box grown by the pad; null when none of them has a frame. */
export function tileRect(boardIds: readonly Id[], frames: ReadonlyMap<Id, Rect>): Rect | null {
  const rects = boardIds.flatMap((id) => frames.get(id) ?? []);
  const box = canvasBounds(rects);
  if (!box) return null;
  return { x: box.x - ROLLUP_PAD, y: box.y - ROLLUP_PAD, w: box.w + 2 * ROLLUP_PAD, h: box.h + 2 * ROLLUP_PAD };
}

const NO_MIN: Box = { w: 0, h: 0 };

/** What a board tile measures its minimum with: its title and every status (`boardMinLayout`), from the board alone. */
export function boardMinContent(board: Board | null): BoardFitContent {
  if (board === null)
    return { loaded: false, story: false, topGoals: 0, statuses: 0, externalRows: 0, internalRows: 0 };
  const brainstorm = board.type === BRAINSTORM_TYPE;
  let open = 0;
  for (const lane of board.lanes) for (const v of lane.valueCards) if (v.achieved === null) open++;
  return {
    loaded: true,
    story: !brainstorm && storyMapOf(board) != null,
    topGoals: Math.min(ROLLUP_TOP_GOALS, open),
    statuses: brainstorm ? 0 : board.statuses.length,
    externalRows: 0,
    internalRows: 0,
  };
}

/**
 * The least size of a board's tile, in flow units: its minimum layout inside the border, at the zoom the board tiles are
 * entered at (`BOARD_TILE_MIN_ZOOM`).
 */
export function boardTileMin(board: Board | null): Box {
  const c = boardMinContent(board);
  const s = boardLayoutSize(boardMinLayout(c), c);
  return { w: (s.w + 2 * BORDER_PX) / BOARD_TILE_MIN_ZOOM, h: (s.h + 2 * BORDER_PX) / BOARD_TILE_MIN_ZOOM };
}

/** Where the board-tile level's tiles sit. */
export interface BoardTileLevelLayout {
  /** Each drawn board's tile by node id (`boardTileRect`, at least its `mins` entry), pushed apart. */
  tileRects: ReadonlyMap<string, Rect>;
  /** Each drawn board to its tile's node id. */
  replaced: ReadonlyMap<Id, string>;
}

/** The board-tile level's tiles over the drawn `frames`; `mins` are their least sizes. */
export function boardTileLevelLayout(
  frames: ReadonlyMap<Id, Rect>,
  mins: ReadonlyMap<Id, Box> = new Map(),
): BoardTileLevelLayout {
  const replaced = new Map<Id, string>();
  const items: TileItem[] = [];
  for (const [b, frame] of frames) {
    const id = boardTileId(b);
    replaced.set(b, id);
    items.push({ id, rect: boardTileRect(frame, mins.get(b) ?? NO_MIN), fixed: false });
  }
  return { tileRects: pushApart(items), replaced };
}

/** Where the area level's tiles sit, worked out from the boards' frames and their tiles' minimums. */
export interface AreaLevelLayout {
  /** The areas with a drawn board, and their boards, in the canvas's area order. */
  groups: readonly { areaId: Id; boardIds: Id[] }[];
  /**
   * Each tile by node id: an area's (4:3 about its boards, shrunk apart from the other areas with its title's band kept
   * clear) and the board tile of each drawn board outside every area (as at the board-tile level, pushed clear).
   */
  tileRects: ReadonlyMap<string, Rect>;
  /** Each drawn board to the node id of the tile that replaces it at the area level. */
  replaced: ReadonlyMap<Id, string>;
}

/**
 * The area level's tiles for `groups` (`areaTiles`) over the drawn `frames`; `mins` are the board tiles' least sizes.
 * The area tiles shrink apart among themselves; then each board tile outside every area starts where it sits at the
 * board-tile level (`boardLevel`) and is pushed clear of the area tiles, their titles and the other board tiles, at its
 * full size.
 */
export function areaLevelLayout(
  groups: readonly { areaId: Id; boardIds: Id[] }[],
  frames: ReadonlyMap<Id, Rect>,
  mins: ReadonlyMap<Id, Box> = new Map(),
  boardLevel: BoardTileLevelLayout = boardTileLevelLayout(frames, mins),
): AreaLevelLayout {
  const areaItems: TileItem[] = [];
  const replaced = new Map<Id, string>();
  const drawnGroups: { areaId: Id; boardIds: Id[] }[] = [];
  for (const g of groups) {
    const box = tileRect(g.boardIds, frames);
    if (!box) continue;
    drawnGroups.push(g);
    const id = rollupId(g.areaId);
    for (const b of g.boardIds) if (frames.has(b)) replaced.set(b, id);
    areaItems.push({ id, rect: areaTileRect(box), fixed: false, top: AREA_TITLE_BAND });
  }
  const areaRects = shrinkApart(areaItems);
  const items: TileItem[] = areaItems.map((a) => ({ ...a, rect: areaRects.get(a.id) ?? a.rect, fixed: true }));
  // The boards outside every area keep their tiles at this level, and move out of the area tiles' way.
  for (const [b, frame] of frames) {
    if (replaced.has(b)) continue;
    const id = boardTileId(b);
    replaced.set(b, id);
    const rect = boardLevel.tileRects.get(id) ?? boardTileRect(frame, mins.get(b) ?? NO_MIN);
    items.push({ id, rect, fixed: false });
  }
  return { groups: drawnGroups, tileRects: pushApart(items), replaced };
}

/** Each replaced board to the tile that replaces it, by the tile's node id (`rollup:<areaId>` or `board-tile:<boardId>`). */
export function replacedBy(tiles: ReadonlyMap<string, readonly Id[]>): Map<Id, string> {
  const out = new Map<Id, string>();
  for (const [tile, boards] of tiles) for (const id of boards) out.set(id, tile);
  return out;
}

/**
 * Every board sharing a tile with a board of `region`, not in the region itself: they stay subscribed. A board tile
 * holds its board alone, so it adds none.
 */
export function tileMates(
  region: readonly Id[],
  replaced: ReadonlyMap<Id, string>,
  tiles: ReadonlyMap<string, readonly Id[]>,
): Id[] {
  const inRegion = new Set(region);
  const mates = new Set<Id>();
  for (const id of region) {
    const tile = replaced.get(id);
    for (const mate of tile ? (tiles.get(tile) ?? []) : []) if (!inRegion.has(mate)) mates.add(mate);
  }
  return [...mates];
}

export type JumpRow =
  | RollUpRow
  | { kind: 'boardTile'; boardId: Id }
  | { kind: 'goal'; boardId: Id; laneId: Id }
  | { kind: 'tile'; areaId: Id };

export interface RowJumpContext {
  frames: ReadonlyMap<Id, Rect>;
  /** The tiles shown now, area to boards. */
  tiles: Map<Id, Id[]>;
}

export interface RowJump {
  /** A target for the views' camera, or a rect to centre. */
  target: ViewTarget | Rect;
  /** The caller fits the target and clamps the zoom into `[minZoom, maxZoom]`. */
  minZoom: number;
  maxZoom: number;
}

/**
 * Where a click on a row lands. A board or goal lands where boards are drawn (0.2 or more). The header and "+ n more"
 * fit the tile's own boards inside the board-tile band: from 1 % in from the area level's exit to 1 % short of the
 * board tiles' entry, so the landing never sits on a threshold and shows board tiles (B9). Null when the area's boards
 * have no frame.
 */
export function rowTarget(row: JumpRow, ctx: RowJumpContext): RowJump | null {
  switch (row.kind) {
    case 'board':
    case 'boardTile':
    case 'storyMap':
    case 'missing':
      return {
        target: { kind: 'board', id: row.boardId },
        minZoom: ROLLUP_EXIT_ZOOM,
        maxZoom: Number.POSITIVE_INFINITY,
      };
    case 'goal':
      return {
        target: { kind: 'lane', boardId: row.boardId, laneId: row.laneId },
        minZoom: ROLLUP_EXIT_ZOOM,
        maxZoom: Number.POSITIVE_INFINITY,
      };
    case 'tile': {
      const box = canvasBounds((ctx.tiles.get(row.areaId) ?? []).flatMap((id) => ctx.frames.get(id) ?? []));
      if (!box) return null;
      return { target: box, minZoom: exitZoom(2) * 1.01, maxZoom: enterZoom(1) * 0.99 };
    }
  }
}
