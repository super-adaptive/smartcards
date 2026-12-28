// Canvas tools of the MCP server: reading a canvas and managing its areas and board placements.

import {
  AREA_PADDING,
  AREA_TITLE_H,
  type Area,
  areaAround,
  areaFit,
  areaMembers,
  areaRectOf,
  freeAreaSpot,
  NEW_AREA_H,
  NEW_AREA_W,
} from '../../shared/areas';
import { boardAccessOf } from '../../shared/boardAccess';
import { type CanvasCommand, type CanvasDoc, DEFAULT_CANVAS_ID, placementOf } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import { type BoardFrameSize, frameRectOf } from '../../shared/framePlacement';
import type { Rect } from '../../shared/layout';
import { canvasCommandNeeds } from '../../shared/permissions';
import type { Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import { loginCanvasWrite } from '../canvasStore';
import type { ToolContext } from '../mcp';
import { type Args, actorOf, demandRealIcon, optNumber, optPoint, optString, reqString, ToolError } from './args';

/** Space between a board and the one placed after it in an area. */
export const PLACE_GAP = 96;

/** An area by id, else by exact title; none or several give a ToolError. */
export function areaRef(doc: Pick<CanvasDoc, 'id' | 'areas'>, ref: string): Id {
  const byId = doc.areas.find((a) => a.id === ref);
  if (byId) return byId.id;
  const hits = doc.areas.filter((a) => a.title === ref);
  if (hits.length === 1) return hits[0]!.id;
  if (hits.length > 1) throw new ToolError(`area "${ref}" is ambiguous; use its id`);
  throw new ToolError(`area "${ref}" not found on canvas "${doc.id}"`);
}
/** An area for an agent: no image data, `has_image` instead. */
export function areaOut(a: Area) {
  return {
    id: a.id,
    title: a.title,
    description: a.description ?? '',
    icon: a.icon ?? null,
    color: a.color ?? null,
    has_image: a.image !== undefined,
    x: a.x,
    y: a.y,
    width: a.width,
    height: a.height,
  };
}

/** The canvas an argument names, `default` without one; it must exist and be readable, and answers as missing when not. */
export function canvasArg(ctx: ToolContext, a: Args, principal: Principal): Id {
  const id = optString(a, 'canvas') ?? DEFAULT_CANVAS_ID;
  ctx.authorize.authorize(principal, { canvasId: id }, 'read');
  if (!ctx.store.canvases.has(id)) throw new ToolError(`canvas "${id}" not found`);
  return id;
}

/** The board the `board` argument names, and its canvas; it must be readable, and answers as missing when not. */
export function boardArg(ctx: ToolContext, a: Args, principal: Principal): { boardId: Id; canvasId: Id } {
  const boardId = reqString(a, 'board');
  const meta = ctx.store.boardMeta(boardId);
  if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
  ctx.authorize.authorize(principal, { canvasId: meta.canvasId, boardId }, 'read');
  return { boardId, canvasId: meta.canvasId };
}

/**
 * Every need of the canvas command a tool is about to build, asked before it reads anything more (design, MCP). Pass
 * what the needs follow: the board id, or a view command's scope (`view.scope` for `view.add`).
 */
export function demandCanvas(
  ctx: ToolContext,
  principal: Principal,
  canvasId: Id,
  command: { type: CanvasCommand['type']; [key: string]: unknown },
): void {
  const onCanvas = (boardId: Id) => ctx.store.boardMeta(boardId)?.canvasId === canvasId;
  const linkOf = (linkId: Id) => ctx.store.canvases.link(canvasId, linkId);
  ctx.authorize.authorizeNeeds(principal, { canvasId }, canvasCommandNeeds(command as CanvasCommand, onCanvas, linkOf));
}
/** Every board frame of a canvas as the canvas places it now, the unplaced row included. */
export function framesOf(ctx: ToolContext, canvasId: Id, doc: CanvasDoc) {
  const sizes = new Map<Id, BoardFrameSize>(ctx.store.framesOnCanvas(canvasId).map((f) => [f.id, f]));
  const placements = placementOf(doc, [...sizes.values()]);
  const rects = new Map<Id, Rect>();
  for (const [id, p] of placements) rects.set(id, frameRectOf(p, sizes.get(id)!));
  return { sizes, placements, rects };
}
export function canvasApply(ctx: ToolContext, canvasId: Id, command: CanvasCommand, a: Args, principal: Principal) {
  return ctx.store.canvases.apply(
    canvasId,
    command,
    actorOf(a, principal),
    loginCanvasWrite(ctx.authorize, principal.user),
  );
}

export function getCanvas(ctx: ToolContext, canvasId: Id) {
  const doc = ctx.store.canvases.get(canvasId);
  const { placements } = framesOf(ctx, canvasId, doc);
  return {
    id: doc.id,
    name: doc.name,
    description: doc.description,
    admins: doc.admins,
    areas: doc.areas.map((area) => ({ ...areaOut(area), boards: areaMembers(doc, area.id) })),
    boards: [...placements].map(([id, p]) => {
      const board = ctx.store.get(id);
      const access = boardAccessOf(board);
      return { id, title: board.title, x: p.x, y: p.y, area: p.areaId, admins: access.admins, editing: access.editing };
    }),
  };
}

export async function setArea(ctx: ToolContext, a: Args, principal: Principal) {
  demandRealIcon(a);
  const canvasId = canvasArg(ctx, a, principal);
  const ref = optString(a, 'area');
  // Creating, moving or retexting an area all need the same: one ask covers whichever commands follow.
  demandCanvas(ctx, principal, canvasId, { type: ref === undefined ? 'area.add' : 'area.update' });
  const doc = ctx.store.canvases.get(canvasId);
  const x = optNumber(a, 'x');
  const y = optNumber(a, 'y');
  const width = optNumber(a, 'width');
  const height = optNumber(a, 'height');
  const text = ['title', 'description', 'icon', 'image', 'color'] as const;
  const geometry = x !== undefined || y !== undefined || width !== undefined || height !== undefined;
  if (ref !== undefined && geometry && text.some((k) => a[k] !== undefined)) {
    throw new ToolError(
      'send position or size (x, y, width, height) and text (title, description, icon, image, color) in separate calls',
    );
  }
  if (ref === undefined) {
    const title = optString(a, 'title');
    if (title === undefined || title.trim() === '') throw new ToolError('title is required to create an area');
    if ((x === undefined) !== (y === undefined)) throw new ToolError('x and y must be given together');
    const boardIds = a.boards;
    if (boardIds !== undefined && (!Array.isArray(boardIds) || boardIds.some((id) => typeof id !== 'string'))) {
      throw new ToolError('boards must be an array of board ids');
    }
    const { rects } = framesOf(ctx, canvasId, doc);
    const members = ((boardIds as string[] | undefined) ?? []).map((id) => {
      const r = rects.get(id);
      if (!r) throw new ToolError(`board "${id}" is not on canvas "${canvasId}"`);
      return r;
    });
    let rect: { x: number; y: number; width: number; height: number };
    if (x !== undefined && y !== undefined) {
      rect = { x, y, width: width ?? NEW_AREA_W, height: height ?? NEW_AREA_H };
    } else if (members.length > 0) {
      const around = areaAround(members);
      rect = { x: around.x, y: around.y, width: width ?? around.w, height: height ?? around.h };
    } else {
      const size = { width: width ?? NEW_AREA_W, height: height ?? NEW_AREA_H };
      rect = { ...freeAreaSpot(doc, [...rects.values()], { x: 0, y: 0 }, size), ...size };
    }
    // A new area has nothing to clear: null fields are left out.
    const look = Object.fromEntries(text.filter((k) => a[k] !== undefined && a[k] !== null).map((k) => [k, a[k]]));
    const added = await canvasApply(
      ctx,
      canvasId,
      {
        type: 'area.add',
        area: { ...look, title, ...rect } as Area,
        ...(members.length ? { boardIds: boardIds as string[] } : {}),
      },
      a,
      principal,
    );
    const cmd = added.change.command;
    const id = cmd.type === 'area.add' ? (cmd.area.id as Id) : '';
    return { area: areaOut(added.doc.areas.find((x2) => x2.id === id)!) };
  }
  if (a.boards !== undefined) throw new ToolError('boards only applies when creating an area; use place_board');
  const areaId = areaRef(doc, ref);
  const current = doc.areas.find((x2) => x2.id === areaId)!;
  let latest = doc;
  // Geometry and text never mix (refused above), so each call is one canvas command and so atomic.
  if (geometry) {
    latest = (
      await canvasApply(
        ctx,
        canvasId,
        {
          type: 'area.resize',
          areaId,
          x: x ?? current.x,
          y: y ?? current.y,
          width: width ?? current.width,
          height: height ?? current.height,
        },
        a,
        principal,
      )
    ).doc;
  }
  const patch = Object.fromEntries(text.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
  if (Object.keys(patch).length > 0) {
    latest = (await canvasApply(ctx, canvasId, { type: 'area.update', areaId, patch }, a, principal)).doc;
  }
  return { area: areaOut(latest.areas.find((x2) => x2.id === areaId)!) };
}

export async function moveArea(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  demandCanvas(ctx, principal, canvasId, { type: 'area.move' });
  const areaId = areaRef(ctx.store.canvases.get(canvasId), reqString(a, 'area'));
  const point = optPoint(a);
  if (!point) throw new ToolError('x and y are required');
  const moved = await canvasApply(ctx, canvasId, { type: 'area.move', areaId, ...point }, a, principal);
  return { area: areaOut(moved.doc.areas.find((x) => x.id === areaId)!) };
}

export async function removeArea(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  demandCanvas(ctx, principal, canvasId, { type: 'area.remove' });
  const areaId = areaRef(ctx.store.canvases.get(canvasId), reqString(a, 'area'));
  await canvasApply(ctx, canvasId, { type: 'area.remove', areaId }, a, principal);
  return { removed: areaId };
}

export async function placeBoard(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  demandCanvas(ctx, principal, canvasId, { type: 'canvas.placeBoard', boardId });
  const given = optString(a, 'canvas');
  if (given !== undefined && given !== canvasId) {
    throw new ToolError(`board "${boardId}" is not on canvas "${given}"`);
  }
  const doc = ctx.store.canvases.get(canvasId);
  const { placements, rects, sizes } = framesOf(ctx, canvasId, doc);
  const current = placements.get(boardId)!;
  const areaId =
    a.area === undefined
      ? (doc.placements[boardId]?.areaId ?? null)
      : a.area === null
        ? null
        : areaRef(doc, reqString(a, 'area'));
  let point = optPoint(a);
  let computed = false;
  const target = areaId === null ? undefined : doc.areas.find((x) => x.id === areaId)!;
  if (!point && target && typeof a.area === 'string') {
    // Right of the rightmost member, top-aligned with it; in an empty area, at its content's top-left.
    const rightmost = areaMembers(doc, target.id)
      .filter((id) => id !== boardId && rects.has(id))
      .map((id) => rects.get(id)!)
      .reduce<Rect | undefined>((best, r) => (!best || r.x + r.w > best.x + best.w ? r : best), undefined);
    computed = true;
    point = rightmost
      ? { x: rightmost.x + rightmost.w + PLACE_GAP, y: rightmost.y }
      : { x: target.x + AREA_PADDING, y: target.y + AREA_TITLE_H + AREA_PADDING };
  }
  point ??= { x: current.x, y: current.y };
  // Membership is decided by the top-left corner against the area as it is; reaching past it asks the area to grow.
  const size = sizes.get(boardId)!;
  const frame: Rect = { x: point.x, y: point.y, w: size.width, h: size.height };
  const outside =
    target &&
    (point.x < target.x ||
      point.x >= target.x + target.width ||
      point.y < target.y ||
      point.y >= target.y + target.height);
  // Only the default point reaches past the area by design; coordinates an agent gave must be inside it.
  const grown = target && outside && computed ? areaFit(areaRectOf(target), [frame]) : undefined;
  const placed = await canvasApply(
    ctx,
    canvasId,
    {
      type: 'canvas.placeBoard',
      boardId,
      ...point,
      areaId,
      ...(target && grown
        ? {
            areaRects: [
              {
                areaId: target.id,
                x: grown.x,
                y: grown.y,
                width: grown.w,
                height: grown.h,
                expected: { x: target.x, y: target.y, width: target.width, height: target.height },
              },
            ],
          }
        : {}),
    },
    a,
    principal,
  );
  const p = placed.doc.placements[boardId]!;
  return { placement: { x: p.x, y: p.y, area: p.areaId } };
}
