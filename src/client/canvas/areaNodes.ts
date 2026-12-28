import type { Node } from '@xyflow/react';
import { type Area, areaFit, areaMembers, areaRectOf } from '../../shared/areas';
import type { CanvasDoc } from '../../shared/canvas';
import type { ColumnTint } from '../../shared/columns';
import type { Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';
import type { BoardFrameNode } from './BoardFrame';
import { areaNodeId } from './nodeIds';
import type { Point } from './scopes';

export type AreaData = { areaId: Id; dropTarget: boolean };
export type AreaFlowNode = Node<AreaData, 'area'>;

const AREA_STYLE = { pointerEvents: 'none' as const };

/** An area's tints at full strength, for the minimap (drawn there at a third of it). */
export const AREA_MINIMAP_COLORS: Record<ColumnTint, string> = {
  none: 'rgb(100, 116, 139)',
  slate: 'rgb(100, 116, 139)',
  blue: 'rgb(59, 130, 246)',
  teal: 'rgb(20, 184, 166)',
  green: 'rgb(34, 197, 94)',
  amber: 'rgb(245, 158, 11)',
  orange: 'rgb(249, 115, 22)',
  rose: 'rgb(244, 63, 94)',
  violet: 'rgb(139, 92, 246)',
};

/**
 * Where an area is drawn: its stored rect, grown round its members' frames as they are now. A board grows through its
 * own lanes without waiting on the canvas, so the stored rect catches up only at the next placement into the area.
 */
export function shownAreaRect(area: Pick<Area, 'x' | 'y' | 'width' | 'height'>, memberFrames: Rect[]): Rect {
  return areaFit(areaRectOf(area), memberFrames);
}

/** The area a board's frame is a child of, or null for a loose (or unplaced) board. */
function parentArea(doc: Pick<CanvasDoc, 'placements' | 'areas'>, boardId: Id): Area | null {
  const areaId = Object.hasOwn(doc.placements, boardId) ? doc.placements[boardId]?.areaId : null;
  return (areaId && doc.areas.find((a) => a.id === areaId)) || null;
}

/**
 * A board's frame node position for its canvas position `abs`: relative to its area's stored top-left for a member
 * (React Flow positions a child from its parent), `abs` itself for a loose board.
 */
export function toNodePosition(doc: Pick<CanvasDoc, 'placements' | 'areas'>, boardId: Id, abs: Point): Point {
  const area = parentArea(doc, boardId);
  return area ? { x: abs.x - area.x, y: abs.y - area.y } : abs;
}

/** One data object per area and highlight, so an unchanged area node is the same node to React Flow. */
export type AreaDataCache = Map<Id, { plain: AreaData; lit: AreaData }>;
function dataOf(cache: AreaDataCache, areaId: Id, dropTarget: boolean): AreaData {
  let both = cache.get(areaId);
  if (!both) {
    both = { plain: { areaId, dropTarget: false }, lit: { areaId, dropTarget: true } };
    cache.set(areaId, both);
  }
  return dropTarget ? both.lit : both.plain;
}

/**
 * One node per area, at its stored top-left (its members' frames are positioned from there) and as large as its shown
 * rect. Drawn under the frames; only its title band takes the pointer, and moves the area when `draggable`.
 * `frames` are the boards' frames on the canvas; `cache` holds the nodes' data objects (the caller's, one per view),
 * and lets go of removed areas'.
 */
export function areaFlowNodes(
  doc: CanvasDoc,
  frames: ReadonlyMap<Id, Rect>,
  opts: { draggable: boolean; dropTarget: Id | null; cache: AreaDataCache },
): AreaFlowNode[] {
  const { cache } = opts;
  const kept = new Set(doc.areas.map((a) => a.id));
  for (const id of cache.keys()) if (!kept.has(id)) cache.delete(id);
  return doc.areas.map((area) => {
    const members = areaMembers(doc, area.id).flatMap((id) => frames.get(id) ?? []);
    const shown = shownAreaRect(area, members);
    return {
      id: areaNodeId(area.id),
      type: 'area',
      position: { x: area.x, y: area.y },
      // Members only grow to the right and down, so the stored top-left is the shown one: the stored rect holds its
      // members' padded frames as placed (the server fits it in every placement, and the canvas draws a drop still
      // waiting on the server as applied, `afterDrops`), and a board grows through its lanes to the right and down.
      width: shown.x + shown.w - area.x,
      height: shown.y + shown.h - area.y,
      data: dataOf(cache, area.id, opts.dropTarget === area.id),
      draggable: opts.draggable,
      dragHandle: '.area-title',
      selectable: false,
      focusable: false,
      zIndex: -1,
      style: AREA_STYLE,
    };
  });
}

/** Member frames become their area's children, positioned relative to it; loose frames are left as they are. */
export function nestFrames(
  frameNodes: BoardFrameNode[],
  doc: Pick<CanvasDoc, 'placements' | 'areas'>,
): BoardFrameNode[] {
  return frameNodes.map((n) => {
    const area = parentArea(doc, n.data.boardId);
    if (!area) return n;
    return { ...n, parentId: areaNodeId(area.id), position: toNodePosition(doc, n.data.boardId, n.position) };
  });
}
