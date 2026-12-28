import type { Id } from '../../shared/types';

/**
 * React Flow ids on a canvas of boards. Two boards may hold the same card id, so card nodes and relation edges are
 * namespaced by their board: `<boardId>/<id>`. Board ids can't contain `/`, so the first `/` splits them. Frames are
 * `frame:<boardId>` and areas `area:<areaId>`; neither contains `/`.
 */
export const nodeId = (boardId: Id, cardId: Id): string => `${boardId}/${cardId}`;
export const edgeId = (boardId: Id, relationId: Id): string => `${boardId}/${relationId}`;
export const frameId = (boardId: Id): string => `frame:${boardId}`;
export const areaNodeId = (areaId: Id): string => `area:${areaId}`;
/** A roll-up tile of an area: `rollup:<areaId>`. */
export const rollupId = (areaId: Id): string => `rollup:${areaId}`;
/** A board's tile, which replaces its frame past the board-tile threshold: `board-tile:<boardId>`. */
export const boardTileId = (boardId: Id): string => `board-tile:${boardId}`;

/** The board and the card (or relation) of a namespaced id; null for a frame, an area or anything else. */
export function parseNodeId(id: string): { boardId: Id; id: Id } | null {
  const slash = id.indexOf('/');
  if (slash <= 0 || slash === id.length - 1) return null;
  return { boardId: id.slice(0, slash), id: id.slice(slash + 1) };
}
