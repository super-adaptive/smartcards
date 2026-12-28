import {
  type Area,
  type AreaPatch,
  type AreaRect,
  applyAreaCommand,
  areaAt,
  areaErrors,
  areaRectOf,
  placeInArea,
} from './areas';
import { applyCanvasAdminCommand, canvasAdminErrors } from './boardAccess';
import type { BoardTypeId, BoardTypeRegistry } from './boardTypes/api';
import { CommandError, UNSAFE_KEYS } from './commands';
import { type BoardFrameSize, type BoardPlacement, frameRectOf, MAX_PLACEMENT, UNPLACED_GAP } from './framePlacement';
import { CANVAS_ID } from './ids';
import { isStamp } from './json';
import { type Rect, rectsOverlap } from './layout';
import { applyLinkCommand, type CanvasLink, type CardRef, type IncomingLinks, linkErrors } from './links';
import type { Actor, Board, Id, Stamp } from './types';
import {
  applyViewCommand,
  LEGACY_SCOPE_KIND,
  readStoredViews,
  type View,
  type ViewFilter,
  type ViewScope,
  type ViewSharedPatch,
  viewErrors,
} from './views';

export const DEFAULT_CANVAS_ID = 'default';
export const DEFAULT_CANVAS_NAME = 'Default canvas';
export { CANVAS_ID };
export const MAX_CANVAS_NAME = 120;
export const MAX_CANVAS_DESCRIPTION = 2000;

export interface Canvas {
  id: Id;
  name: string;
  description: string;
}

export interface CanvasDoc extends Canvas {
  /** Boards that have been placed; the others are laid out in a row by `placementOf`. */
  placements: Record<Id, BoardPlacement>;
  /** Named regions that group boards; they never overlap each other. */
  areas: Area[];
  /**
   * PR 5's user groups and canvas access list, as a doc stored before phase 3b holds them (its `groups` and `access`).
   * Read by the group migration alone (`src/server/legacyGroups.ts`) and dropped by its `canvas.retireLegacy`.
   */
  legacyGroups?: unknown[];
  legacyAccess?: unknown[];
  /** Canvas admins, sorted by user id. Missing in a stored doc reads as none. */
  admins: Id[];
  /** Shared views, in the order they were added; the picker sorts them by name. */
  views: View[];
  /** Links between cards on two boards, in the order they were added. */
  links: CanvasLink[];
  /** Seq of the last applied canvas change. */
  version: number;
  /** Null: the default canvas, made by the migration. */
  createdBy: Stamp | null;
  /** A deleted canvas is a tombstone. */
  deleted: Stamp | null;
}

export type CanvasCommand =
  | { type: 'canvas.update'; patch: { name?: string; description?: string } }
  | { type: 'canvas.placeBoard'; boardId: Id; x: number; y: number; areaId?: Id | null; areaRects?: AreaRect[] }
  | { type: 'canvas.unplaceBoard'; boardId: Id; areaRects?: AreaRect[] }
  | { type: 'area.add'; area: Omit<Area, 'id'> & { id?: Id }; boardIds?: Id[]; boardsInside?: true }
  | { type: 'area.update'; areaId: Id; patch: AreaPatch }
  | { type: 'area.move'; areaId: Id; x: number; y: number }
  | { type: 'area.resize'; areaId: Id; x: number; y: number; width: number; height: number }
  | { type: 'area.remove'; areaId: Id }
  | { type: 'canvas.addAdmin'; userId: Id }
  | { type: 'canvas.removeAdmin'; userId: Id }
  | {
      type: 'view.add';
      /** `createdBy` may be sent only by an undo (it brings a removed view back as it was); otherwise it is the actor's. */
      view: Omit<View, 'id' | 'filter' | 'createdBy'> & { id?: Id; filter?: ViewFilter | null; createdBy?: Stamp };
    }
  | { type: 'view.update'; viewId: Id; scope: ViewScope; patch: ViewSharedPatch }
  | { type: 'view.remove'; viewId: Id; scope: ViewScope }
  | {
      type: 'link.add';
      /** The state, stamps and approval are the server's; a whole link may be sent only by the undo of a removal. */
      link: { id?: Id; typeId: Id; from: CardRef; to: CardRef } & Partial<
        Pick<CanvasLink, 'state' | 'askedFrom' | 'approval' | 'createdBy' | 'decidedBy'>
      >;
      via: 'from' | 'to';
    }
  /** `ends` is logged on the resolved command so the canvas log names both boards; a new write's `ends` is ignored. */
  | {
      type: 'link.decide';
      linkId: Id;
      state: CanvasLink['state'];
      ends?: { from: CardRef; to: CardRef };
      /** Who decided, as before: an undo's inverse and the logged result carry it, so stepping back names no new decider. */
      decidedBy?: CanvasLink['decidedBy'];
    }
  | { type: 'link.remove'; linkId: Id; boardId: Id }
  /**
   * Swaps a link's ends, asked again as a new link through `via`, an end of the link as it will run. The resolved
   * command and its inverse carry the link as it was (`expected`) and as it is (`link`); a new write sends neither, and
   * a put-back with them is taken only as the undo of a logged reversal, and only while the link is still `expected`.
   */
  | { type: 'link.reverse'; linkId: Id; via: 'from' | 'to'; expected?: CanvasLink; link?: CanvasLink }
  | { type: 'link.retype'; linkId: Id; typeId: Id; via: 'from' | 'to'; expected?: CanvasLink; link?: CanvasLink }
  /**
   * A move's links in one step (see `cardMove.ts`): links made, removed and re-pointed together. `retyped` names the
   * original relation type of each link that became a `relates-to`. The server's only; the undo is `card.moveBack`.
   */
  | {
      type: 'link.rehome';
      from: { boardId: Id; seq: number };
      add: CanvasLink[];
      remove: CanvasLink[];
      repoint: { linkId: Id; from: CardRef; to: CardRef }[];
      retyped: { linkId: Id; relationTypeId: Id }[];
    }
  | { type: 'canvas.delete' }
  | { type: 'canvas.restore' }
  /**
   * The group migration's last step on a canvas: its legacy groups and access list go, and so does any view still of
   * the retired cluster scope. The server's only (`migrateGroups`); no undo.
   */
  | { type: 'canvas.retireLegacy' };

export interface CanvasChangeEntry {
  seq: number;
  at: string;
  actor: Actor;
  command: CanvasCommand;
  inverse: CanvasCommand | null;
  principal?: Id;
  override?: Id;
}

export interface CanvasSummary {
  id: Id;
  name: string;
  description: string;
  version: number;
  boards: number;
  /** The latest `at` across the canvas log and the logs of its boards; null when there are none. Computed, never stored. */
  changedAt: string | null;
}

/** A board as a link end sees it: its type, its setting and whether it holds a card. */
export interface LinkBoard {
  type: BoardTypeId;
  incomingLinks: IncomingLinks;
  hasCard: (cardId: Id) => boolean;
}

/** Who wrote a logged change: its actor and, under login, its principal. Absent on a log pair: nobody's own step. */
export interface LoggedBy {
  actor: Actor;
  principal?: Id;
}

export interface CanvasApplyContext {
  actor: Actor;
  now: string;
  /** The number of boards on the canvas, for the delete rule. */
  boardCount: number;
  /** The boards on this canvas, with their frame sizes. */
  boards: BoardFrameSize[];
  /**
   * True when re-applying a logged change. A placement was checked against the boards of its day, so replay must not
   * depend on the boards or sizes there are now: the existence and overlap checks are skipped (the shape check stays).
   */
  replay?: boolean;
  /** True for an undo or redo, as the client says; with `removedViews`, it may bring a removed view back as it was. */
  undo?: boolean;
  /**
   * The views this canvas's log removed under this id (each `view.remove`'s inverse view): a `view.add` with a
   * `createdBy` is taken only as the undo of one of them, with its exact `createdBy`. Without it, none is taken.
   */
  removedViews?: (viewId: Id) => readonly View[];
  /**
   * True only for the server's migrations (`migrateViews`, `migrateGroups`), never from a request: they alone may add a
   * view whose id has a `.`, the shape of migrated ids, so nobody can take a migrated id before the migration gets to it,
   * and they alone may retire a canvas's legacy groups (`canvas.retireLegacy`).
   */
  migration?: boolean;
  /** New writes only: set by the store alone for the entries it builds itself (`link.rehome`); a new one without it is refused. */
  serverNote?: boolean;
  /** The board of a link end as it is now, for `link.add` and approving; null when it isn't on this canvas. */
  linkBoard?: (boardId: Id) => LinkBoard | null;
  /** Whether the person asking may write on this board; absent (login off) means every board (design call 18). */
  mayWrite?: (boardId: Id) => boolean;
  /** The board types, for `crossBoard('link', …)`; absent means every pair consents (only replay and tests leave it out). */
  boardTypes?: BoardTypeRegistry;
  /**
   * The decisions this canvas's log holds for a link, each state with the stamp it was given for: an undo of a decision
   * may put back one of these pairs, never a stamp the client made up or one reused for another state. Without it an
   * undo stamps the actor.
   */
  decidedStamps?: (
    linkId: Id,
  ) => readonly { state: CanvasLink['state']; decidedBy: NonNullable<CanvasLink['decidedBy']> }[];
  /**
   * The signed-in user whose login made this write, as the change log records it. A link put-back of this user's own
   * logged step is taken as logged (issue #37); absent, the actor is compared instead.
   */
  principal?: Id;
  /**
   * The links this canvas's log removed under this id, as each `link.remove`'s inverse holds them (the whole link and
   * the end it was removed through), with who removed it: a restore must equal one of them, `via` included.
   */
  removedLinks?: (linkId: Id) => readonly { link: CanvasLink; via: 'from' | 'to'; by?: LoggedBy }[];
  /**
   * The reversals this canvas's log holds for a link, each `link.reverse` result and inverse as its `expected`, `link`
   * and `via`, with who wrote the entry: a put-back must equal one of them. Without it, none is taken.
   */
  reversedLinks?: (
    linkId: Id,
  ) => readonly { expected: CanvasLink; link: CanvasLink; via: 'from' | 'to'; by?: LoggedBy }[];
  /** The same for `link.retype`: a put-back must equal a retyping the log holds. Without it, none is taken. */
  retypedLinks?: (
    linkId: Id,
  ) => readonly { expected: CanvasLink; link: CanvasLink; via: 'from' | 'to'; by?: LoggedBy }[];
  /** The lane ids of a board on this canvas, null for one that isn't on it, for view targets; replay passes `() => null`. */
  lanesOf: (boardId: Id) => readonly Id[] | null;
  /** Ids for new areas and views; replay passes `noNewId`, as resolved commands carry theirs. */
  newId: () => Id;
}

const PATCHABLE = ['name', 'description'];

/** The canvas a board is on; boards stored before canvases existed are on the default one. */
export function canvasOf(board: Pick<Board, 'canvasId'>): Id {
  return board.canvasId ?? DEFAULT_CANVAS_ID;
}

export function createCanvasDoc(id: Id, name: string, description: string, createdBy: Stamp | null): CanvasDoc {
  return {
    id,
    name,
    description,
    placements: {},
    areas: [],
    admins: [],
    views: [],
    links: [],
    version: 0,
    createdBy,
    deleted: null,
  };
}

/**
 * A doc's legacy groups and access list (R20): a doc stored before phase 3b names them `groups` and `access`, one
 * written since keeps them as `legacyGroups` and `legacyAccess` until the migration retires them. Absent when none.
 */
function readLegacy(r: Record<string, unknown>): Pick<CanvasDoc, 'legacyGroups' | 'legacyAccess'> {
  const groups = r.legacyGroups ?? r.groups;
  const access = r.legacyAccess ?? r.access;
  return {
    ...(Array.isArray(groups) && { legacyGroups: structuredClone(groups) }),
    ...(Array.isArray(access) && { legacyAccess: structuredClone(access) }),
  };
}

/** The read path every backend uses: fills defaults for fields older docs lack, throws on a wrong shape. */
export function readCanvasDoc(raw: unknown): CanvasDoc {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('canvas: not an object');
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string') throw new Error('canvas: id must be a string');
  if (typeof r.name !== 'string') throw new Error(`canvas "${r.id}": name must be a string`);
  if (typeof r.description !== 'string') throw new Error(`canvas "${r.id}": description must be a string`);
  if (typeof r.version !== 'number') throw new Error(`canvas "${r.id}": version must be a number`);
  for (const key of ['createdBy', 'deleted'] as const) {
    if (r[key] !== undefined && r[key] !== null && !isStamp(r[key])) {
      throw new Error(`canvas "${r.id}": ${key} must be null or a { by, at } stamp`);
    }
  }
  const { groups: _groups, access: _access, legacyGroups: _lg, legacyAccess: _la, ...rest } = r;
  const legacy = readLegacy(r);
  return {
    ...(structuredClone(rest) as unknown as CanvasDoc),
    ...legacy,
    placements: (structuredClone(r.placements) as CanvasDoc['placements'] | undefined) ?? {},
    areas: (structuredClone(r.areas) as Area[] | undefined) ?? [],
    admins: (structuredClone(r.admins) as Id[] | undefined) ?? [],
    views: readStoredViews(r.views, legacy.legacyGroups !== undefined),
    links: (structuredClone(r.links) as CanvasLink[] | undefined) ?? [],
    createdBy: (r.createdBy as Stamp | null | undefined) ?? null,
    deleted: (r.deleted as Stamp | null | undefined) ?? null,
  };
}

/** Returns human-readable problems; an empty array means the canvas is consistent. */
export function validateCanvasDoc(doc: CanvasDoc): string[] {
  const errors: string[] = [];
  if (!CANVAS_ID.test(doc.id)) errors.push(`canvas id "${doc.id}" must match ${CANVAS_ID}`);
  const name = typeof doc.name === 'string' ? doc.name.trim() : '';
  if (name === '') errors.push('canvas name must not be empty');
  else if (doc.name.length > MAX_CANVAS_NAME) errors.push(`canvas name must be at most ${MAX_CANVAS_NAME} characters`);
  if (typeof doc.description !== 'string' || doc.description.length > MAX_CANVAS_DESCRIPTION) {
    errors.push(`canvas description must be at most ${MAX_CANVAS_DESCRIPTION} characters`);
  }
  const placements: unknown = doc.placements;
  if (typeof placements !== 'object' || placements === null || Array.isArray(placements)) {
    errors.push('canvas placements must be an object');
  } else {
    for (const [boardId, p] of Object.entries(placements as Record<string, BoardPlacement>)) {
      const ok = (n: unknown) => Number.isInteger(n) && Math.abs(n as number) <= MAX_PLACEMENT;
      if (typeof p !== 'object' || p === null || !ok(p.x) || !ok(p.y)) {
        errors.push(`placement of board "${boardId}" needs integer x and y within ±${MAX_PLACEMENT}`);
      } else if (p.areaId === undefined) {
        errors.push(`placement of board "${boardId}" is missing its areaId`);
      } else if (p.areaId !== null && !(Array.isArray(doc.areas) && doc.areas.some((a) => a.id === p.areaId))) {
        errors.push(`placement of board "${boardId}" names unknown area "${p.areaId}"`);
      }
    }
  }
  errors.push(...areaErrors(doc));
  errors.push(...canvasAdminErrors(doc));
  errors.push(...viewErrors(doc));
  errors.push(...linkErrors(doc));
  return errors;
}

/**
 * A placement for every board on the canvas: stored ones as stored, the rest in a row in id order, top-aligned with the
 * topmost placed frame or area and starting `UNPLACED_GAP` right of the rightmost one (at 0, 0 with none placed).
 */
export function placementOf(
  doc: Pick<CanvasDoc, 'placements' | 'areas'>,
  boards: BoardFrameSize[],
): Map<Id, BoardPlacement> {
  const result = new Map<Id, BoardPlacement>();
  const unplaced: BoardFrameSize[] = [];
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  for (const a of doc.areas) {
    right = Math.max(right, a.x + a.width);
    top = Math.min(top, a.y);
  }
  for (const board of boards) {
    const p = Object.hasOwn(doc.placements, board.id) ? doc.placements[board.id] : undefined;
    if (!p) {
      unplaced.push(board);
      continue;
    }
    result.set(board.id, p);
    right = Math.max(right, p.x + board.width);
    top = Math.min(top, p.y);
  }
  const anything = result.size > 0 || doc.areas.length > 0;
  let x = anything ? right + UNPLACED_GAP : 0;
  const y = anything ? top : 0;
  for (const board of unplaced.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    result.set(board.id, { x, y, areaId: null });
    x += board.width + UNPLACED_GAP;
  }
  return result;
}

/**
 * Where a board's frame goes when asked for at a point: its top-left corner at `at` (rounded), `size` as big, when that
 * meets no other placed frame and no area but the one its corner is in, and is within the placement range (the rules of
 * `canvas.placeBoard`); null when it is not, and the caller falls back
 * to the unplaced row. `areaId` is the area the corner falls in, if any. `frames` hold each board's rect by id; only the
 * placed ones other than `boardId` are in the way.
 */
export function boardSpotAt(
  doc: Pick<CanvasDoc, 'placements' | 'areas'>,
  frames: ReadonlyMap<Id, Rect>,
  boardId: Id,
  at: { x: number; y: number },
  size: { w: number; h: number },
): { x: number; y: number; areaId: Id | null } | null {
  // `+ 0` turns -0 into 0, as `canvas.placeBoard` does.
  const x = Math.round(at.x) + 0;
  const y = Math.round(at.y) + 0;
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MAX_PLACEMENT || Math.abs(y) > MAX_PLACEMENT) {
    return null;
  }
  const wanted: Rect = { x, y, w: size.w, h: size.h };
  for (const [id, rect] of frames) {
    if (id !== boardId && Object.hasOwn(doc.placements, id) && rectsOverlap(wanted, rect)) return null;
  }
  const areaId = areaAt(doc, { x, y })?.id ?? null;
  // A frame may reach into the area its corner is in (the area grows), but into no other area.
  if (doc.areas.some((a) => a.id !== areaId && rectsOverlap(wanted, areaRectOf(a)))) return null;
  return { x, y, areaId };
}

/**
 * Where a board made for another sits on the canvas: to the left of it with the unplaced gap between, top edges aligned
 * (a story map beside its main board); when that meets a placed frame or an area, to its right; then below it; then at the
 * board's own slot in the unplaced row. The main board's frame is read from `placementOf`, which gives an unplaced board
 * its slot in the row too. Only placed frames and areas are in the way, as in the overlap rule of `canvas.placeBoard`.
 */
export function besideBoard(
  doc: Pick<CanvasDoc, 'placements' | 'areas'>,
  frames: BoardFrameSize[],
  mainId: Id,
  id: Id,
): { x: number; y: number } {
  const at = placementOf(doc, frames);
  const main = at.get(mainId);
  const size = frames.find((f) => f.id === id);
  const mainSize = frames.find((f) => f.id === mainId);
  const slot = at.get(id);
  if (!main || !size || !mainSize) return slot ? { x: slot.x, y: slot.y } : { x: 0, y: 0 };
  const taken: Rect[] = [
    ...doc.areas.map(areaRectOf),
    ...frames.flatMap((f) =>
      f.id !== id && Object.hasOwn(doc.placements, f.id) ? [frameRectOf(doc.placements[f.id]!, f)] : [],
    ),
  ];
  const candidates = [
    { x: main.x - UNPLACED_GAP - size.width, y: main.y },
    { x: main.x + mainSize.width + UNPLACED_GAP, y: main.y },
    { x: main.x, y: main.y + mainSize.height + UNPLACED_GAP },
  ];
  const free = candidates.find((p) => {
    const rect: Rect = { x: p.x, y: p.y, w: size.width, h: size.height };
    return !taken.some((t) => rectsOverlap(rect, t));
  });
  return free ?? (slot ? { x: slot.x, y: slot.y } : candidates[0]!);
}

/**
 * Where a restored board goes (§9: placed again in a free spot): its old spot while that is still free of placed frames
 * and of other areas; otherwise (taken meanwhile, or it never had one) its slot at the end of the unplaced row, worked
 * out as if it had no placement, so right of every placed frame and area and meeting nothing. `frames` are the boards on
 * the canvas, the restored one included. Null for a board not among them.
 */
export function restoreSpot(
  doc: Pick<CanvasDoc, 'placements' | 'areas'>,
  frames: BoardFrameSize[],
  boardId: Id,
): BoardPlacement | null {
  const size = frames.find((f) => f.id === boardId);
  if (!size) return null;
  const placed = Object.hasOwn(doc.placements, boardId) ? doc.placements[boardId] : undefined;
  if (placed) {
    const rects = new Map<Id, Rect>();
    for (const f of frames) {
      if (Object.hasOwn(doc.placements, f.id)) rects.set(f.id, frameRectOf(doc.placements[f.id]!, f));
    }
    const kept = boardSpotAt(doc, rects, boardId, placed, { w: size.width, h: size.height });
    if (kept && kept.areaId === placed.areaId) return placed;
  }
  const { [boardId]: _, ...others } = doc.placements;
  const slot = placementOf({ placements: others, areas: doc.areas }, frames).get(boardId)!;
  return { x: slot.x, y: slot.y, areaId: null };
}

/** Applies one canvas command to a copy of the doc. Throws CommandError; never mutates its inputs. */
export function applyCanvasCommand(
  doc: CanvasDoc,
  command: CanvasCommand,
  ctx: CanvasApplyContext,
): { doc: CanvasDoc; resolved: CanvasCommand; inverse: CanvasCommand | null } {
  try {
    const next = structuredClone(doc);
    const cmd = structuredClone(command);
    const { resolved, inverse } = apply(next, cmd, ctx);
    const errors = validateCanvasDoc(next);
    if (errors.length) throw new CommandError('invalid', errors.join('; '));
    return { doc: next, resolved, inverse };
  } catch (e) {
    if (e instanceof CommandError) throw e;
    const reason = e instanceof Error ? e.message : String(e);
    throw new CommandError('invalid', `malformed command: ${reason.slice(0, 120)}`);
  }
}

function apply(
  doc: CanvasDoc,
  cmd: CanvasCommand,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  switch (cmd.type) {
    case 'canvas.update': {
      const patch = cmd.patch as Record<string, unknown>;
      for (const key of Object.keys(patch)) {
        if (UNSAFE_KEYS.includes(key) || !PATCHABLE.includes(key)) {
          throw new CommandError('invalid', `canvas field "${key}" cannot be patched`);
        }
        if (typeof patch[key] !== 'string') throw new CommandError('invalid', `canvas ${key} must be a string`);
      }
      const applied: { name?: string; description?: string } = {};
      const before: { name?: string; description?: string } = {};
      if (patch.name !== undefined) {
        applied.name = (patch.name as string).trim();
        before.name = doc.name;
        doc.name = applied.name;
      }
      if (patch.description !== undefined) {
        applied.description = patch.description as string;
        before.description = doc.description;
        doc.description = applied.description;
      }
      return {
        resolved: { type: 'canvas.update', patch: applied } as CanvasCommand,
        inverse: { type: 'canvas.update', patch: before } as CanvasCommand,
      };
    }
    case 'canvas.placeBoard': {
      const size = ctx.boards.find((b) => b.id === cmd.boardId);
      if (!size && !ctx.replay)
        throw new CommandError('not_found', `board "${cmd.boardId}" is not on canvas "${doc.id}"`);
      const inRange = (n: unknown) => Number.isFinite(n) && Math.abs(n as number) <= MAX_PLACEMENT;
      if (!inRange(cmd.x) || !inRange(cmd.y)) {
        throw new CommandError('invalid', `a board's position must be within ±${MAX_PLACEMENT}`);
      }
      const areaId = cmd.areaId ?? null;
      if (areaId !== null && typeof areaId !== 'string') throw new CommandError('invalid', 'areaId must be a string');
      // `+ 0` turns -0 (Math.round(-0.4)) into 0, so stored coordinates never carry a negative zero.
      const placement: BoardPlacement = { x: Math.round(cmd.x) + 0, y: Math.round(cmd.y) + 0, areaId };
      const rect = size ? frameRectOf(placement, size) : null;
      for (const other of rect && !ctx.replay ? ctx.boards : []) {
        const p =
          other.id === cmd.boardId || !Object.hasOwn(doc.placements, other.id) ? undefined : doc.placements[other.id];
        if (p && rect && rectsOverlap(rect, frameRectOf(p, other))) {
          throw new CommandError('invalid', `board "${cmd.boardId}" would overlap board "${other.id}"`);
        }
      }
      const previous = Object.hasOwn(doc.placements, cmd.boardId) ? doc.placements[cmd.boardId] : undefined;
      const areas = placeInArea(doc, cmd.boardId, placement, cmd.areaRects, ctx);
      const back = areas.inverseAreaRects ? { areaRects: areas.inverseAreaRects } : {};
      return {
        resolved: {
          type: 'canvas.placeBoard',
          boardId: cmd.boardId,
          ...placement,
          ...(areas.areaRects ? { areaRects: areas.areaRects } : {}),
        } as CanvasCommand,
        inverse: (previous
          ? { type: 'canvas.placeBoard', boardId: cmd.boardId, ...previous, ...back }
          : { type: 'canvas.unplaceBoard', boardId: cmd.boardId, ...back }) as CanvasCommand,
      };
    }
    case 'canvas.unplaceBoard': {
      const previous = Object.hasOwn(doc.placements, cmd.boardId) ? doc.placements[cmd.boardId] : undefined;
      if (!previous) throw new CommandError('invalid', `board "${cmd.boardId}" has no placement`);
      const areas = placeInArea(doc, cmd.boardId, null, cmd.areaRects, ctx);
      return {
        resolved: {
          type: 'canvas.unplaceBoard',
          boardId: cmd.boardId,
          ...(areas.areaRects ? { areaRects: areas.areaRects } : {}),
        } as CanvasCommand,
        inverse: {
          type: 'canvas.placeBoard',
          boardId: cmd.boardId,
          ...previous,
          ...(areas.inverseAreaRects ? { areaRects: areas.inverseAreaRects } : {}),
        } as CanvasCommand,
      };
    }
    case 'area.add':
    case 'area.update':
    case 'area.move':
    case 'area.resize':
    case 'area.remove':
      return applyAreaCommand(doc, cmd, ctx);
    case 'canvas.addAdmin':
    case 'canvas.removeAdmin':
      return applyCanvasAdminCommand(doc, cmd);
    case 'view.add':
    case 'view.update':
    case 'view.remove':
      return applyViewCommand(doc, cmd, ctx);
    case 'link.add':
    case 'link.decide':
    case 'link.remove':
    case 'link.reverse':
    case 'link.retype':
    case 'link.rehome':
      return applyLinkCommand(doc, cmd, ctx);
    case 'canvas.delete': {
      if (doc.deleted) throw new CommandError('conflict', `canvas "${doc.id}" is already deleted`);
      if (doc.id === DEFAULT_CANVAS_ID) throw new CommandError('invalid', 'the default canvas cannot be deleted');
      if (ctx.boardCount > 0) {
        const n = ctx.boardCount;
        throw new CommandError('invalid', `canvas "${doc.id}" still has ${n} ${n === 1 ? 'board' : 'boards'}`);
      }
      doc.deleted = { by: ctx.actor, at: ctx.now };
      return { resolved: cmd, inverse: { type: 'canvas.restore' } as CanvasCommand };
    }
    case 'canvas.restore': {
      if (!doc.deleted) throw new CommandError('conflict', `canvas "${doc.id}" is not deleted`);
      doc.deleted = null;
      return { resolved: cmd, inverse: { type: 'canvas.delete' } as CanvasCommand };
    }
    case 'canvas.retireLegacy': {
      if (!ctx.replay && !ctx.migration) {
        throw new CommandError('invalid', `"${cmd.type}" is written by the server only`);
      }
      delete doc.legacyGroups;
      delete doc.legacyAccess;
      // Left only if the migration could not carry it to a board; a reread would drop it too (`readStoredViews`).
      doc.views = doc.views.filter((v) => (v.scope as { kind: string }).kind !== LEGACY_SCOPE_KIND);
      return { resolved: cmd, inverse: null };
    }
    default:
      throw new CommandError('invalid', `unknown canvas command "${(cmd as { type: string }).type}"`);
  }
}
