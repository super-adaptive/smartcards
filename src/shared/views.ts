import type { CanvasApplyContext, CanvasCommand, CanvasDoc } from './canvas';
import { CommandError, UNSAFE_KEYS } from './commands';
import { filterStateErrors, isFilterValue, MAX_FILTER_IDS, MAX_FILTER_VALUE_LENGTH, normalizeFilter } from './filters';
import { isObject, isStamp, sameValue } from './json';
import type { Board, Command, FilterState, Id, SavedView, Stamp } from './types';

/** Where a view goes: an exact place, or a board, area or lane to frame (views design, The model). */
export type ViewTarget =
  /** `x`, `y`: the canvas point at the screen's centre (design call 5). */
  | { kind: 'viewport'; x: number; y: number; zoom: number }
  /** Without a zoom the board is fitted (design call 6). */
  | { kind: 'board'; id: Id; zoom?: 'far' | 'mid' | 'close' }
  | { kind: 'area'; id: Id }
  | { kind: 'lane'; boardId: Id; laneId: Id };

/** The filters a view applies: one board's filter (design call 4; the cluster filter went with groups in phase 3b). */
export interface ViewFilter {
  board?: { boardId: Id; state: FilterState };
}

/** Who manages a shared view, and where the picker lists it. */
export type ViewScope = { kind: 'canvas' } | { kind: 'area'; areaId: Id } | { kind: 'board'; boardId: Id };

/**
 * The scope kind PR 5's group views had. A stored doc keeps such a view only while it still holds legacy groups, for the
 * group migration to turn it into a board view; otherwise it is dropped when read (`readStoredViews`). No write makes one.
 */
export const LEGACY_SCOPE_KIND = 'cluster';

/**
 * The aggregation level a view pins: the boards themselves, a tile per board, or the roll-up of the areas. A stored
 * `rollUp` of any depth (0 included) reads as the area level (`levelNumber`), so old views keep their meaning.
 */
export type ViewLevel = { kind: 'boards' } | { kind: 'boardTiles' } | { kind: 'rollUp'; depth: number };

/** The area level, as a view saves it. */
export const AREA_LEVEL: ViewLevel = Object.freeze({ kind: 'rollUp', depth: 1 }) as ViewLevel;

/** The board-tile level, as a view saves it. */
export const BOARD_TILE_LEVEL: ViewLevel = Object.freeze({ kind: 'boardTiles' }) as ViewLevel;

/** 0 for boards, 1 for board tiles, 2 for the area level; a stored `rollUp` of any depth, 0 included, is the area level. */
export function levelNumber(level: ViewLevel): 0 | 1 | 2 {
  return level.kind === 'rollUp' ? 2 : level.kind === 'boardTiles' ? 1 : 0;
}

/** A level in the form a view saves: boards, board tiles, or the area level at depth 1. */
export function normalizeLevel(level: ViewLevel): ViewLevel {
  const n = levelNumber(level);
  return n === 2 ? { kind: 'rollUp', depth: 1 } : n === 1 ? { kind: 'boardTiles' } : { kind: 'boards' };
}

/** The deepest roll-up depth a level may store; deeper cuts were never possible (PR 5 allowed 200 groups). */
export const MAX_LEVEL_DEPTH = 199;

/** A shared view, in the canvas doc. */
export interface View {
  id: Id;
  name: string;
  target: ViewTarget;
  filter: ViewFilter | null;
  /** Stored only when set, so a view saved before levels keeps its exact shape. */
  level?: ViewLevel;
  scope: ViewScope;
  /** The actor and time of its `view.add`. */
  createdBy: Stamp;
}

/** A personal view, in accounts storage (design call 11). */
export interface PersonalView {
  id: Id;
  ownerId: Id;
  canvasId: Id;
  name: string;
  target: ViewTarget;
  filter: ViewFilter | null;
  /** Stored only when set. */
  level?: ViewLevel;
  updatedAt: string;
}

/** The dot is for migrated ids, `<boardId>.<savedId>` (design call 15). */
export const VIEW_ID = /^[A-Za-z0-9_.-]{1,128}$/;
export const MAX_VIEW_NAME = 80;
export const MAX_SHARED_VIEWS = 200;
export const MAX_PERSONAL_VIEWS = 50;
export const PERSONAL_VIEW_CAP_MESSAGE = `you keep at most ${MAX_PERSONAL_VIEWS} views per canvas`;
/** The canvas's `MIN_ZOOM` and `MAX_ZOOM`. */
export const VIEW_MIN_ZOOM = 0.05;
export const VIEW_MAX_ZOOM = 2;
/** How far from the origin a viewport target may be. */
export const VIEW_MAX_COORD = 2_000_000;

export type ViewCommand = Extract<CanvasCommand, { type: `view.${string}` }>;

const isId = (v: unknown): v is Id => typeof v === 'string' && v !== '';
const BOARD_ZOOMS: readonly unknown[] = ['far', 'mid', 'close'];

function targetErrors(target: unknown): string[] {
  if (!isObject(target)) return ['view target must be an object'];
  switch (target.kind) {
    case 'viewport': {
      const coord = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= VIEW_MAX_COORD;
      const { x, y, zoom } = target;
      const errors: string[] = [];
      if (!coord(x) || !coord(y)) errors.push(`view target: x and y must be numbers within ±${VIEW_MAX_COORD}`);
      if (typeof zoom !== 'number' || !(zoom >= VIEW_MIN_ZOOM && zoom <= VIEW_MAX_ZOOM)) {
        errors.push(`view target: zoom must be within ${VIEW_MIN_ZOOM} and ${VIEW_MAX_ZOOM}`);
      }
      return errors;
    }
    case 'board':
      if (!isId(target.id)) return ['view target: board id must be a string'];
      return target.zoom === undefined || BOARD_ZOOMS.includes(target.zoom)
        ? []
        : ['view target: board zoom must be "far", "mid" or "close"'];
    case 'area':
      return isId(target.id) ? [] : ['view target: area id must be a string'];
    case 'lane':
      return isId(target.boardId) && isId(target.laneId) ? [] : ['view target: lane needs a boardId and a laneId'];
    default:
      return ['view target: kind must be viewport, board, area or lane'];
  }
}

function filterErrors(filter: unknown): string[] {
  if (filter === null) return [];
  if (!isObject(filter)) return ['view filter must be an object or null'];
  const errors: string[] = [];
  for (const key of Object.keys(filter)) {
    if (key !== 'board') errors.push(`view filter: "${key}" is not a filter part`);
  }
  const { board } = filter;
  if (board !== undefined) {
    if (!isObject(board) || !isId(board.boardId) || !isFilterValue(board.boardId)) {
      errors.push(`view filter: board part needs a boardId of at most ${MAX_FILTER_VALUE_LENGTH} characters`);
    } else errors.push(...filterStateErrors(board.state).map((e) => `view filter: ${e}`));
  }
  return errors;
}

const LEVEL_KIND_MESSAGE = 'view level must be { kind: "boards" }, { kind: "boardTiles" } or { kind: "rollUp", depth }';

/** Problems with a view's level: `{ kind: "boards" }`, `{ kind: "boardTiles" }` or `{ kind: "rollUp", depth }` with a whole depth from 0 to 199. */
export function levelErrors(level: unknown): string[] {
  if (!isObject(level)) return [LEVEL_KIND_MESSAGE];
  if (level.kind === 'boards' || level.kind === 'boardTiles') return [];
  if (level.kind !== 'rollUp') return [LEVEL_KIND_MESSAGE];
  const { depth } = level;
  return typeof depth === 'number' && Number.isInteger(depth) && depth >= 0 && depth <= MAX_LEVEL_DEPTH
    ? []
    : [`view level: depth must be a whole number from 0 to ${MAX_LEVEL_DEPTH}`];
}

/** A level from its known fields only, as `cleanTarget` does; a value that isn't a known kind is passed on for `levelErrors`. */
export function cleanLevel(l: unknown): unknown {
  if (!isObject(l)) return l;
  if (l.kind === 'boards' || l.kind === 'boardTiles') return { kind: l.kind };
  if (l.kind === 'rollUp') return { kind: l.kind, depth: l.depth };
  return l;
}

/** `stored`: the scope of a view in a doc, which may still be of the legacy kind until the group migration ran. */
function scopeErrors(scope: unknown, stored = false): string[] {
  if (!isObject(scope)) return ['view scope must be an object'];
  switch (scope.kind) {
    case 'canvas':
      return [];
    case 'area':
      return isId(scope.areaId) ? [] : ['view scope: area needs an areaId'];
    case 'board':
      return isId(scope.boardId) ? [] : ['view scope: board needs a boardId'];
    default:
      return stored && scope.kind === LEGACY_SCOPE_KIND ? [] : ['view scope: kind must be canvas, area or board'];
  }
}

/**
 * Problems with what shared and personal views have in common: a name of 1–80 characters, a target, a filter and, when
 * present, a level.
 */
export function viewShapeErrors(v: { name: unknown; target: unknown; filter: unknown; level?: unknown }): string[] {
  const errors: string[] = [];
  if (typeof v.name !== 'string' || v.name.trim() === '' || v.name.length > MAX_VIEW_NAME) {
    errors.push(`view name must be 1 to ${MAX_VIEW_NAME} characters`);
  }
  errors.push(...targetErrors(v.target), ...filterErrors(v.filter));
  if (Object.hasOwn(v, 'level')) errors.push(...levelErrors(v.level));
  return errors;
}

/** Problems with one shared view, as written or, with `stored`, as a doc holds it. */
function sharedViewErrors(v: View, stored = false): string[] {
  const errors = [...viewShapeErrors(v), ...scopeErrors(v.scope, stored)];
  if (!isStamp(v.createdBy)) errors.push('view createdBy must be a { by, at } stamp');
  return errors;
}

/**
 * Problems with the views of a canvas doc: ids valid and unique, at most `MAX_SHARED_VIEWS`, every shape. Whether what a
 * view names exists is not checked: that is checked when a view is written, never after (design call 7).
 */
export function viewErrors(doc: Pick<CanvasDoc, 'views'>): string[] {
  const views: unknown = doc.views;
  if (!Array.isArray(views)) return ['canvas views must be a list'];
  const errors: string[] = [];
  if (views.length > MAX_SHARED_VIEWS) errors.push(`a canvas holds at most ${MAX_SHARED_VIEWS} shared views`);
  const seen = new Set<string>();
  for (const v of views as View[]) {
    if (!isObject(v)) {
      errors.push('view must be an object');
      continue;
    }
    const w = `view ${v.id}`;
    if (typeof v.id !== 'string' || !VIEW_ID.test(v.id)) errors.push(`${w}: id must match ${VIEW_ID}`);
    else if (seen.has(v.id)) errors.push(`${w}: duplicate id`);
    else seen.add(v.id);
    errors.push(...sharedViewErrors(v, true).map((e) => `${w}: ${e}`));
  }
  return errors;
}

/** A stored filter without the cluster part PR 5's views could hold: dropped when read, never refused (ruling T6-a). */
export function storedFilter(filter: unknown): unknown {
  if (!isObject(filter) || !Object.hasOwn(filter, 'cluster')) return filter;
  const { cluster: _, ...rest } = filter;
  return Object.keys(rest).length > 0 ? rest : null;
}

/**
 * A doc's stored shared views: each filter without its cluster part (`storedFilter`), and a view of the legacy cluster
 * scope kept only while the doc still holds legacy groups (`keepLegacyScope`), for the group migration; after it, one
 * that is still there is dropped. A value that is not a list is passed on for `viewErrors` to report.
 */
export function readStoredViews(raw: unknown, keepLegacyScope: boolean): View[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return structuredClone(raw) as View[];
  return (structuredClone(raw) as unknown[]).flatMap((v) => {
    if (!isObject(v)) return [v as View];
    if (!keepLegacyScope && isObject(v.scope) && v.scope.kind === LEGACY_SCOPE_KIND) return [];
    return [(Object.hasOwn(v, 'filter') ? { ...v, filter: storedFilter(v.filter) } : v) as unknown as View];
  });
}

/** What exists on a canvas for views to name. */
export interface ViewWorld {
  canvasId: Id;
  /** The boards on this canvas. */
  boardIds: ReadonlySet<Id>;
  areaIds: ReadonlySet<Id>;
  /** The lanes of a board on this canvas; null for a board that isn't on it. */
  laneIds(boardId: Id): ReadonlySet<Id> | null;
}

/**
 * The world of a canvas: its areas from the doc, its boards and their lanes from whoever holds them (the
 * apply context, the store's getters, or the client's loaded boards). `lanesOf` is asked once per board, when needed.
 */
export function viewWorld(
  doc: Pick<CanvasDoc, 'id' | 'areas'>,
  boardIds: Iterable<Id>,
  lanesOf: (boardId: Id) => readonly Id[] | null,
): ViewWorld {
  const boards = new Set(boardIds);
  const lanes = new Map<Id, ReadonlySet<Id> | null>();
  return {
    canvasId: doc.id,
    boardIds: boards,
    areaIds: new Set(doc.areas.map((a) => a.id)),
    laneIds(boardId) {
      if (!boards.has(boardId)) return null;
      if (!lanes.has(boardId)) {
        const ids = lanesOf(boardId);
        lanes.set(boardId, ids ? new Set(ids) : null);
      }
      return lanes.get(boardId) ?? null;
    },
  };
}

type Missing = { reason: 'board' | 'area' | 'lane'; message: string };

/** The first thing a target or scope names that the world doesn't have, with its refusal; the target first. */
function missingOf(target: ViewTarget, scope: ViewScope | undefined, world: ViewWorld): Missing | null {
  const on = `is not on canvas "${world.canvasId}"`;
  const board = (what: string, id: Id): Missing | null =>
    world.boardIds.has(id) ? null : { reason: 'board', message: `${what}: board "${id}" ${on}` };
  switch (target.kind) {
    case 'board': {
      const gone = board('view target', target.id);
      if (gone) return gone;
      break;
    }
    case 'area':
      if (!world.areaIds.has(target.id)) return { reason: 'area', message: `view target: area "${target.id}" ${on}` };
      break;
    case 'lane': {
      const gone = board('view target', target.boardId);
      if (gone) return gone;
      if (!world.laneIds(target.boardId)?.has(target.laneId)) {
        return { reason: 'lane', message: `view target: lane "${target.laneId}" is not on board "${target.boardId}"` };
      }
      break;
    }
    default:
      break;
  }
  switch (scope?.kind) {
    case 'board':
      return board('view scope', scope.boardId);
    case 'area':
      return world.areaIds.has(scope.areaId)
        ? null
        : { reason: 'area', message: `view scope: area "${scope.areaId}" ${on}` };
    default:
      return null;
  }
}

/** Refuses (not_found) a target or scope naming something the world doesn't have; used by `view.add/update` and the personal routes. */
export function checkTargetExists(target: ViewTarget, scope: ViewScope | undefined, world: ViewWorld): void {
  const missing = missingOf(target, scope, world);
  if (missing) throw new CommandError('not_found', missing.message);
}

/** What makes a view unavailable: its target's or scope's board, area or lane is gone; null when available. */
export function unavailableReason(
  view: { target: ViewTarget; scope?: ViewScope },
  world: ViewWorld,
): Missing['reason'] | null {
  return missingOf(view.target, view.scope, world)?.reason ?? null;
}

/** A viewport target is always available; a filter naming something gone never makes a view unavailable. */
export function viewAvailable(view: { target: ViewTarget; scope?: ViewScope }, world: ViewWorld): boolean {
  return unavailableReason(view, world) === null;
}

export function splitViews<V extends { target: ViewTarget; scope?: ViewScope }>(
  views: readonly V[],
  world: ViewWorld,
): { available: V[]; unavailable: V[] } {
  const available: V[] = [];
  const unavailable: V[] = [];
  for (const v of views) (viewAvailable(v, world) ? available : unavailable).push(v);
  return { available, unavailable };
}

function sameScope(a: ViewScope, b: unknown): boolean {
  if (!isObject(b) || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'canvas':
      return true;
    case 'area':
      return a.areaId === b.areaId;
    case 'board':
      return a.boardId === b.boardId;
    default:
      // A stored view of the legacy scope, as the group migration removes it.
      return sameValue(a, b);
  }
}

const VIEW_PATCHABLE = ['name', 'target', 'filter', 'level'] as const;
/** A patch of a view; `level: null` removes the level. */
export type ViewSharedPatch = Partial<Pick<View, 'name' | 'target' | 'filter'>> & { level?: ViewLevel | null };

/** The stored view a command names, refused when missing or of another scope than the command says (design call 2). */
function storedView(doc: CanvasDoc, viewId: unknown, scope: unknown): View {
  const view = doc.views.find((v) => v.id === viewId);
  if (!view) throw new CommandError('not_found', `view "${String(viewId)}" not found`);
  if (!sameScope(view.scope, scope)) throw new CommandError('conflict', `view "${view.id}" belongs to another scope`);
  return view;
}

/*
 * A command's target, scope and filter are stored from their known fields only, as `area.add` builds an area, so a
 * caller's extra keys never reach the doc or the log. A value that isn't an object of a known kind is passed on as it
 * is, for the shape check to refuse. Personal views are cleaned the same way.
 */
export function cleanTarget(t: unknown): unknown {
  if (!isObject(t)) return t;
  switch (t.kind) {
    case 'viewport':
      return { kind: t.kind, x: t.x, y: t.y, zoom: t.zoom };
    case 'board':
      return t.zoom === undefined ? { kind: t.kind, id: t.id } : { kind: t.kind, id: t.id, zoom: t.zoom };
    case 'area':
      return { kind: t.kind, id: t.id };
    case 'lane':
      return { kind: t.kind, boardId: t.boardId, laneId: t.laneId };
    default:
      return t;
  }
}

function cleanScope(s: unknown): unknown {
  if (!isObject(s)) return s;
  switch (s.kind) {
    case 'canvas':
      return { kind: s.kind };
    case 'area':
      return { kind: s.kind, areaId: s.areaId };
    case 'board':
      return { kind: s.kind, boardId: s.boardId };
    default:
      return s;
  }
}

/** The board part's state is checked as sent (`filterStateErrors`), then stored through `normalizeFilter` by `finish`. */
export function cleanFilter(f: unknown): unknown {
  if (f === undefined) return null;
  if (!isObject(f)) return f;
  const out: Record<string, unknown> = {};
  const { board } = f;
  if (board !== undefined) out.board = isObject(board) ? { boardId: board.boardId, state: board.state } : board;
  return out;
}

/**
 * Refuses a view of the wrong shape, then keeps only the known fields of its filter state. `stored`: replaying a logged
 * command, which may still name the legacy scope.
 */
function finish(view: View, stored = false): void {
  const errors = sharedViewErrors(view, stored);
  if (!VIEW_ID.test(view.id)) errors.unshift(`view id must match ${VIEW_ID}`);
  if (errors.length) throw new CommandError('invalid', errors.join('; '));
  const board = view.filter?.board;
  if (board) board.state = normalizeFilter(board.state);
}

/**
 * The logged view a `view.add` carrying `createdBy` restores: one this canvas's log removed under that id that equals
 * the sent view whole (name, target, filter, level, scope and stamp), when this is an undo; null otherwise. Comparing the stamp
 * alone would let someone re-add a removed id with their own content and scope under its author's name.
 */
function restorableView(sent: View, ctx: CanvasApplyContext): View | null {
  if (!ctx.undo || !ctx.removedViews) return null;
  const match = ctx.removedViews(sent.id).find((v) => sameValue(v, sent));
  return match ? structuredClone(match) : null;
}

/** Applies one view command to `doc` (a copy the caller owns). Existence is checked against the context, except on replay. */
export function applyViewCommand(
  doc: CanvasDoc,
  cmd: ViewCommand,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand } {
  const world = () =>
    viewWorld(
      doc,
      ctx.boards.map((b) => b.id),
      ctx.lanesOf,
    );
  switch (cmd.type) {
    case 'view.add': {
      const given: unknown = cmd.view;
      if (!isObject(given)) throw new CommandError('invalid', 'view must be an object');
      if (doc.views.length >= MAX_SHARED_VIEWS) {
        throw new CommandError('invalid', `a canvas holds at most ${MAX_SHARED_VIEWS} shared views`);
      }
      const id = given.id === undefined ? ctx.newId() : given.id;
      if (typeof id !== 'string') throw new CommandError('invalid', 'view id must be a string');
      if (doc.views.some((v) => v.id === id)) throw new CommandError('conflict', `view "${id}" already exists`);
      const view: View = {
        id,
        name: typeof given.name === 'string' ? given.name.trim() : (given.name as string),
        target: cleanTarget(given.target) as ViewTarget,
        filter: cleanFilter(given.filter) as ViewFilter | null,
        // Only when given: a `level: undefined` key would break the deep-equal of a replayed doc and its JSON.
        ...(Object.hasOwn(given, 'level') && given.level !== undefined
          ? { level: cleanLevel(given.level) as ViewLevel }
          : {}),
        scope: cleanScope(given.scope) as ViewScope,
        createdBy: given.createdBy === undefined ? { by: ctx.actor, at: ctx.now } : (given.createdBy as Stamp),
      };
      finish(view, ctx.replay);
      // Only the undo of a logged removal brings a view back with who made it, and only as it was removed: `undo` alone
      // is the client's word. Every other view is stamped here (design, Commands). Replay takes logged stamps as they are.
      let stored = view;
      if (given.createdBy !== undefined && !ctx.replay) {
        const restored = restorableView(view, ctx);
        if (!restored) {
          throw new CommandError('invalid', `createdBy may be sent only by the undo of a removal of view "${id}"`);
        }
        stored = restored;
      }
      // Dotted ids are the migration's (`legacyViewId`); the undo of a logged removal of one brings it back as it was.
      if (id.includes('.') && !ctx.replay && !ctx.migration && stored === view) {
        throw new CommandError('invalid', MIGRATED_ID_MESSAGE);
      }
      if (!ctx.replay) checkTargetExists(stored.target, stored.scope, world());
      doc.views.push(stored);
      return {
        resolved: { type: 'view.add', view: structuredClone(stored) },
        inverse: { type: 'view.remove', viewId: id, scope: structuredClone(stored.scope) },
      };
    }
    case 'view.update': {
      const view = storedView(doc, cmd.viewId, cmd.scope);
      const patch: unknown = cmd.patch;
      if (!isObject(patch)) throw new CommandError('invalid', 'view patch must be an object');
      const keys = Object.keys(patch);
      for (const key of keys) {
        if (UNSAFE_KEYS.includes(key) || !(VIEW_PATCHABLE as readonly string[]).includes(key)) {
          throw new CommandError('invalid', `view field "${key}" cannot be patched`);
        }
      }
      if (keys.length === 0) {
        throw new CommandError('invalid', 'view patch needs at least one of name, target, filter, level');
      }
      const patched = VIEW_PATCHABLE.filter((key) => Object.hasOwn(patch, key));
      const record = view as unknown as Record<string, unknown>;
      // The inverse is built from the patch's keys: a level that was absent is undone with `level: null`, which a copy
      // of the stored view (it has no such key) could not say.
      const before: ViewSharedPatch = {};
      for (const key of patched) {
        const given = patch[key];
        const stored = Object.hasOwn(view, key) ? structuredClone(record[key]) : null;
        (before as Record<string, unknown>)[key] = stored;
        if (key === 'level') {
          if (given === null) delete record.level;
          else record.level = structuredClone(cleanLevel(given));
          continue;
        }
        const value =
          key === 'name'
            ? typeof given === 'string'
              ? given.trim()
              : given
            : key === 'target'
              ? cleanTarget(given)
              : cleanFilter(given);
        record[key] = structuredClone(value);
      }
      finish(view, ctx.replay);
      // What was applied: a removed level is logged as `level: null`, so replay (which refuses an empty patch) removes it.
      const applied: ViewSharedPatch = {};
      for (const key of patched) {
        (applied as Record<string, unknown>)[key] = Object.hasOwn(view, key) ? structuredClone(record[key]) : null;
      }
      if (applied.target !== undefined && !ctx.replay) checkTargetExists(view.target, undefined, world());
      const scope = structuredClone(view.scope);
      return {
        resolved: { type: 'view.update', viewId: view.id, scope, patch: structuredClone(applied) },
        inverse: { type: 'view.update', viewId: view.id, scope: structuredClone(scope), patch: before },
      };
    }
    case 'view.remove': {
      const view = storedView(doc, cmd.viewId, cmd.scope);
      doc.views = doc.views.filter((v) => v !== view);
      return {
        resolved: { type: 'view.remove', viewId: view.id, scope: structuredClone(view.scope) },
        inverse: { type: 'view.add', view: structuredClone(view) },
      };
    }
  }
}

/** Refusal of a `view.add` with a dotted id from anyone but the migration; new ids (`newId`, UUIDs) never have one. */
export const MIGRATED_ID_MESSAGE = 'view ids with a "." are kept for migrated saved views';

/**
 * Whether a stored view is the one the migration makes of a saved view (`legacyView`): same id, name, target, filter
 * and scope; `createdBy` aside. Only then does the migration count the saved view as already on the canvas.
 */
export function sameLegacyView(stored: View, legacy: Omit<View, 'createdBy'>): boolean {
  const { createdBy: _stamp, ...rest } = stored;
  return sameValue(rest, legacy);
}

/** FNV-1a 64 of the string's UTF-8 bytes, as 16 hex digits. */
function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * The shared view id of a stage-1 saved view: `<boardId>.<savedId>` when that is a valid view id, else
 * `<boardId>.h<FNV-1a 64 of savedId>` (stage-1 ids were never checked for shape), the same on every run (design call 15).
 */
export function legacyViewId(boardId: Id, savedId: string): Id {
  const plain = `${boardId}.${savedId}`;
  return VIEW_ID.test(savedId) && VIEW_ID.test(plain) ? plain : `${boardId}.h${fnv1a64(String(savedId))}`;
}

const LEGACY_PRIORITIES: readonly unknown[] = [1, 2, 3, 4, null];
const LEGACY_PROVENANCE: readonly unknown[] = ['person', 'request', 'self'];

/** A list keeping only the values `keep` accepts, each once, at most `MAX_FILTER_IDS` of them. */
function cleanList<T>(list: readonly unknown[], keep: (v: unknown) => boolean): T[] {
  return [...new Set(list.filter(keep))].slice(0, MAX_FILTER_IDS) as T[];
}

/**
 * A stage-1 filter as a view may store it: stage 1 never checked saved filters, so `normalizeFilter`'s lists keep only
 * values of their kind, each once, at most `MAX_FILTER_IDS` (pre-flight F5).
 */
function legacyFilterState(raw: unknown): FilterState {
  const f = normalizeFilter(raw);
  const ids = (list: Id[]) => cleanList<Id>(list, isFilterValue);
  const orNull = <T>(list: T[] | null, clean: (l: T[]) => T[]) => (list === null ? null : clean(list));
  return {
    ...f,
    hiddenStatusIds: ids(f.hiddenStatusIds),
    hiddenTypeIds: ids(f.hiddenTypeIds),
    priorities: orNull(f.priorities, (l) => cleanList(l, (v) => LEGACY_PRIORITIES.includes(v))),
    ownerIds: orNull(f.ownerIds, ids),
    laneIds: orNull(f.laneIds, ids),
    zoneIds: orNull(f.zoneIds, ids),
    provenance: orNull(f.provenance, (l) => cleanList(l, (v) => LEGACY_PROVENANCE.includes(v))),
    hiddenRelationTypeIds: ids(f.hiddenRelationTypeIds),
  };
}

/**
 * The shared view a stage-1 saved view becomes: a board-scope view of its own board that goes to that board, fitted or
 * at the saved zoom, with the saved filter (design, The migration). `createdBy` is stamped by `view.add`.
 */
export function legacyView(board: Pick<Board, 'id'>, saved: SavedView): Omit<View, 'createdBy'> {
  const name = typeof saved.name === 'string' ? saved.name.trim().slice(0, MAX_VIEW_NAME).trim() : '';
  const zoom = saved.viewport;
  const target: ViewTarget =
    zoom === 'far' || zoom === 'mid' || zoom === 'close'
      ? { kind: 'board', id: board.id, zoom }
      : { kind: 'board', id: board.id };
  return {
    id: legacyViewId(board.id, saved.id),
    name: name === '' ? 'View' : name,
    target,
    filter: { board: { boardId: board.id, state: legacyFilterState(saved.filter) } },
    scope: { kind: 'board', boardId: board.id },
  };
}

export const CLONE_NOTED_SERVER_ONLY = '"clone.noted" is written by the server only';
/** Commands only the server writes: the reference entry, and a release's main board side with its undo. */
const SERVER_ONLY_COMMANDS: readonly string[] = ['clone.noted', 'clone.repoint', 'card.arrive', 'card.depart'];
export const SAVED_VIEWS_MOVED = 'saved views are canvas views now: use view.add';

/**
 * Refuses (invalid) a new write that would grow a board's saved views, alone or as a batch step: they are shared views of
 * the canvas now (design call 10), and a `clone.noted`, `card.arrive` or `card.depart`, which only the server writes. `views: []` passes, as the migration
 * sends it. Replay never calls this.
 */
export function checkNewBoardWrite(command: Command): void {
  const steps: unknown[] = command.type === 'batch' && Array.isArray(command.commands) ? command.commands : [command];
  for (const step of steps) {
    if (isObject(step) && typeof step.type === 'string' && SERVER_ONLY_COMMANDS.includes(step.type)) {
      throw new CommandError('invalid', `"${step.type}" is written by the server only`);
    }
    if (!isObject(step) || step.type !== 'config.update' || !isObject(step.patch)) continue;
    const views = step.patch.views;
    if (views !== undefined && !(Array.isArray(views) && views.length === 0)) {
      throw new CommandError('invalid', SAVED_VIEWS_MOVED);
    }
  }
}
