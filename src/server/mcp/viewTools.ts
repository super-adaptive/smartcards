// View tools of the MCP server: listing, saving and removing a canvas's shared views and the token owner's own.

import type { CanvasCommand } from '../../shared/canvas';
import type { Id } from '../../shared/types';
import {
  AREA_LEVEL,
  BOARD_TILE_LEVEL,
  levelErrors,
  type PersonalView,
  unavailableReason,
  type View,
  type ViewLevel,
  type ViewWorld,
  viewWorld,
} from '../../shared/views';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { type PersonalViews, personalViews } from '../views';
import { type Args, optString, reqString, ToolError } from './args';
import { canvasApply, canvasArg, demandCanvas } from './canvasTools';

const FIELDS = ['name', 'target', 'filter'] as const;

/**
 * An agent's `level` as the view stores it: `"boards"` is `{ kind: "boards" }`, `"tiles"` is the board-tile level, a number is the area level (saved as depth 1, whatever the number), `null`
 * removes it. Anything else is passed on as sent, so the view's own checks answer in the view's own words.
 */
function levelArg(level: unknown): unknown {
  if (level === 'boards') return { kind: 'boards' };
  if (level === 'tiles') return BOARD_TILE_LEVEL;
  if (typeof level === 'number') {
    // A valid depth (what the view checks accept) is the area level; any other number goes on as a depth for the view's own refusal.
    return levelErrors({ kind: 'rollUp', depth: level }).length === 0 ? AREA_LEVEL : { kind: 'rollUp', depth: level };
  }
  return level;
}

/** A stored level as an agent sees it: `"boards"`, `"tiles"` or the depth. */
function levelOut(level: ViewLevel): 'boards' | 'tiles' | number {
  if (level.kind === 'boards') return 'boards';
  return level.kind === 'boardTiles' ? 'tiles' : level.depth;
}

function worldOf(ctx: ToolContext, canvasId: Id): ViewWorld {
  return viewWorld(
    ctx.store.canvases.get(canvasId),
    ctx.store.framesOnCanvas(canvasId).map((f) => f.id),
    (boardId) => ctx.store.lanesOnCanvas(canvasId, boardId),
  );
}

/** A view for an agent: its scope (`"personal"` for the owner's own), and whether it can be shown and, if not, why. */
function viewOut(view: View | PersonalView, world: ViewWorld) {
  const { ownerId: _owner, canvasId: _canvas, level, ...rest } = view as PersonalView & Partial<View>;
  const scope = 'scope' in view ? view.scope : ('personal' as const);
  const reason = unavailableReason({ target: view.target, ...(scope === 'personal' ? {} : { scope }) }, world);
  return {
    ...rest,
    ...(level ? { level: levelOut(level) } : {}),
    scope,
    available: reason === null,
    ...(reason === null ? {} : { reason }),
  };
}

/** `"personal"`, or a shared view's scope object, passed on as sent for the guard and the command to judge. */
function scopeArg(a: Args): 'personal' | Record<string, unknown> {
  const scope = a.scope;
  if (scope === 'personal') return scope;
  if (typeof scope === 'object' && scope !== null && !Array.isArray(scope)) return scope as Record<string, unknown>;
  throw new ToolError('scope is required: "personal" or a scope object such as { "kind": "canvas" }');
}

/** The token owner's views on a canvas; nobody else's are ever reached. */
function mine(ctx: ToolContext, principal: Principal, canvasId: Id): PersonalViews {
  return personalViews(ctx.store, principal.user.id, canvasId);
}

/** The `scope` argument of a view tool. */
export const viewScope = {
  type: ['string', 'object'],
  description:
    '"personal", or a shared scope: { kind: "board", boardId }, { kind: "area", areaId } or { kind: "canvas" }',
};

export async function listViews(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const own = await mine(ctx, principal, canvasId).list();
  const world = worldOf(ctx, canvasId);
  return [...ctx.store.canvases.get(canvasId).views, ...own].map((v) => viewOut(v, world));
}

export async function saveView(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const scope = scopeArg(a);
  const viewId = optString(a, 'view');
  const fields = Object.fromEntries([
    ...FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]),
    ...(a.level === undefined ? [] : [['level', levelArg(a.level)]]),
  ]);
  if (scope === 'personal') {
    const views = mine(ctx, principal, canvasId);
    const saved = viewId === undefined ? await views.create(fields) : await views.update(viewId, fields);
    return { view: viewOut(saved, worldOf(ctx, canvasId)) };
  }
  const command = (
    viewId === undefined
      ? { type: 'view.add', view: { ...fields, scope } }
      : { type: 'view.update', viewId, scope, patch: fields }
  ) as CanvasCommand;
  // The scope decides the need, so the up-front ask is the one the queue turn asks again (design, Who may do what).
  demandCanvas(ctx, principal, canvasId, command);
  const applied = await canvasApply(ctx, canvasId, command, a, principal);
  const resolved = applied.change.command;
  const id = resolved.type === 'view.add' ? resolved.view.id : viewId;
  return { view: viewOut(applied.doc.views.find((v) => v.id === id)!, worldOf(ctx, canvasId)) };
}

export async function removeView(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const scope = scopeArg(a);
  const viewId = reqString(a, 'view');
  if (scope === 'personal') {
    await mine(ctx, principal, canvasId).remove(viewId);
    return { removed: viewId };
  }
  const command = { type: 'view.remove', viewId, scope } as CanvasCommand;
  demandCanvas(ctx, principal, canvasId, command);
  await canvasApply(ctx, canvasId, command, a, principal);
  return { removed: viewId };
}
