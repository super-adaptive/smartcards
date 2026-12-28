import type { CanvasApplyContext, CanvasCommand, CanvasDoc } from './canvas';
import { type Look, type LookPatch, lookErrors } from './columns';
import { CommandError, UNSAFE_KEYS } from './commands';
import { type BoardPlacement, frameRectOf, MAX_PLACEMENT, UNPLACED_GAP } from './framePlacement';
import { type Rect, rectsOverlap } from './layout';
import type { Id } from './types';

/** Space around the boards inside an area (left, right, bottom), and the title band above them. */
export const AREA_PADDING = 48;
export const AREA_TITLE_H = 64;
export const AREA_MIN_W = 480;
export const AREA_MIN_H = 320;
export const NEW_AREA_W = 1900;
export const NEW_AREA_H = 1100;
export const MAX_AREAS = 64;
export const MAX_AREA_TITLE = 120;
export const MAX_AREA_DESCRIPTION = 2000;
export const AREA_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The area title is drawn at this size, and never smaller than `AREA_TITLE_MIN_PX` on screen. */
export const AREA_TITLE_FONT = 28;
export const AREA_TITLE_MIN_PX = 14;

/** A named region of the canvas that groups boards. A board belongs to it by its placement's `areaId`. */
export interface Area extends Look {
  id: Id;
  title: string;
  description?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A rect for one area, as placements carry it: a resolved command holds each changed area's final rect, an inverse
 * each one's old rect with `expected`, the rect the change produced. A rect with `expected` is set only while the area
 * is still at `expected`, so an undo never reverts someone else's move or resize of that area.
 */
export interface AreaRect {
  areaId: Id;
  x: number;
  y: number;
  width: number;
  height: number;
  expected?: { x: number; y: number; width: number; height: number };
}

/** A placement changes at most this many areas: the one it leaves (restored by undo) and the one it joins. */
export const MAX_AREA_RECTS = 2;

/** A change to an area's text and look: `null` clears `description` or a part of the look. */
export type AreaPatch = { title?: string; description?: string | null } & LookPatch;

export type AreaCommand = Extract<CanvasCommand, { type: `area.${string}` }>;

export function areaRectOf(a: Pick<Area, 'x' | 'y' | 'width' | 'height'>): Rect {
  return { x: a.x, y: a.y, w: a.width, h: a.height };
}

/** A board frame with the room an area keeps around it. */
export function paddedFrame(frame: Rect): Rect {
  const top = AREA_TITLE_H + AREA_PADDING;
  return {
    x: frame.x - AREA_PADDING,
    y: frame.y - top,
    w: frame.w + 2 * AREA_PADDING,
    h: frame.h + top + AREA_PADDING,
  };
}

function union(rects: Rect[]): Rect {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** `rect` grown to hold every member frame with its padding. It never shrinks. */
export function areaFit(rect: Rect, members: Rect[]): Rect {
  return union([rect, ...members.map(paddedFrame)]);
}

/** The area that fits some frames exactly, at least the minimum size from its top-left. */
export function areaAround(frames: Rect[]): Rect {
  const fitted = union(frames.map(paddedFrame));
  return { ...fitted, w: Math.max(fitted.w, AREA_MIN_W), h: Math.max(fitted.h, AREA_MIN_H) };
}

/** The ids of the boards placed in an area, sorted. */
export function areaMembers(doc: Pick<CanvasDoc, 'placements'>, areaId: Id): Id[] {
  return Object.entries(doc.placements)
    .filter(([, p]) => p.areaId === areaId)
    .map(([id]) => id)
    .sort();
}

/** The area under a point; the left and top edges belong to the area, the right and bottom ones to its neighbour. */
export function areaAt(doc: Pick<CanvasDoc, 'areas'>, p: { x: number; y: number }): Area | null {
  return doc.areas.find((a) => p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height) ?? null;
}

/**
 * Where a new area of `size` goes: centred on `centre` when that meets no frame and no area, else at the left edge of
 * everything and `UNPLACED_GAP` below the lowest of them. `frames` are all board frames (the unplaced row included).
 */
export function freeAreaSpot(
  doc: Pick<CanvasDoc, 'areas'>,
  frames: Rect[],
  centre: { x: number; y: number },
  size: { width: number; height: number },
): { x: number; y: number } {
  const x = Math.round(centre.x - size.width / 2) + 0;
  const y = Math.round(centre.y - size.height / 2) + 0;
  const wanted: Rect = { x, y, w: size.width, h: size.height };
  const taken = [...frames, ...doc.areas.map(areaRectOf)];
  if (!taken.some((r) => rectsOverlap(wanted, r))) return { x, y };
  return {
    x: Math.min(...taken.map((r) => r.x)),
    y: Math.max(...taken.map((r) => r.y + r.h)) + UNPLACED_GAP,
  };
}

/** Problems with the areas of a canvas doc; an empty array means they are consistent. */
export function areaErrors(doc: CanvasDoc): string[] {
  const areas: unknown = doc.areas;
  if (!Array.isArray(areas)) return ['canvas areas must be a list'];
  const errors: string[] = [];
  if (areas.length > MAX_AREAS) errors.push(`a canvas holds at most ${MAX_AREAS} areas`);
  const seen = new Set<string>();
  const int = (n: unknown) => Number.isInteger(n) && Math.abs(n as number) <= MAX_PLACEMENT;
  for (const a of areas as Area[]) {
    const w = `area ${a?.id}`;
    if (typeof a !== 'object' || a === null) {
      errors.push('area must be an object');
      continue;
    }
    if (typeof a.id !== 'string' || !AREA_ID.test(a.id)) errors.push(`${w}: id must match ${AREA_ID}`);
    else if (seen.has(a.id)) errors.push(`${w}: duplicate id`);
    else seen.add(a.id);
    if (typeof a.title !== 'string' || a.title.trim() === '' || a.title.length > MAX_AREA_TITLE) {
      errors.push(`${w}: title must be 1 to ${MAX_AREA_TITLE} characters`);
    }
    if (
      a.description !== undefined &&
      (typeof a.description !== 'string' || a.description.length > MAX_AREA_DESCRIPTION)
    ) {
      errors.push(`${w}: description must be at most ${MAX_AREA_DESCRIPTION} characters`);
    }
    errors.push(...lookErrors(w, a));
    if (!int(a.x) || !int(a.y)) errors.push(`${w}: position must be integers within ±${MAX_PLACEMENT}`);
    if (!Number.isInteger(a.width) || !Number.isInteger(a.height) || a.width < AREA_MIN_W || a.height < AREA_MIN_H) {
      errors.push(`${w}: size must be whole numbers of at least ${AREA_MIN_W} x ${AREA_MIN_H}`);
    }
  }
  const list = areas as Area[];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i] as Area;
      const b = list[j] as Area;
      if (rectsOverlap(areaRectOf(a), areaRectOf(b))) errors.push(`area ${a.id} overlaps area ${b.id}`);
    }
  }
  return errors;
}

const AREA_PATCHABLE = ['title', 'description', 'icon', 'image', 'color'];
const AREA_LOOK = ['description', 'icon', 'image', 'color'] as const;

function areaOf(doc: CanvasDoc, areaId: Id): Area {
  const area = doc.areas.find((a) => a.id === areaId);
  if (!area) throw new CommandError('not_found', `area "${areaId}" not found`);
  return area;
}

/** A coordinate or size as stored: a rounded number, never a negative zero. */
function whole(n: unknown, what: string): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new CommandError('invalid', `${what} must be a number`);
  return Math.round(n) + 0;
}

function setRect(area: Area, r: Rect): void {
  area.x = r.x;
  area.y = r.y;
  area.width = r.w;
  area.height = r.h;
}

const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const toAreaRect = (areaId: Id, r: Rect): AreaRect => ({ areaId, x: r.x, y: r.y, width: r.w, height: r.h });

/** A placed board's frame, when the context knows its size (never under replay). */
function frameOf(doc: CanvasDoc, boardId: Id, ctx: CanvasApplyContext): Rect | null {
  const p = Object.hasOwn(doc.placements, boardId) ? doc.placements[boardId] : undefined;
  const size = ctx.boards.find((b) => b.id === boardId);
  return p && size ? frameRectOf(p, size) : null;
}

function memberFrames(doc: CanvasDoc, areaId: Id, ctx: CanvasApplyContext): Rect[] {
  return areaMembers(doc, areaId).flatMap((id) => frameOf(doc, id, ctx) ?? []);
}

/** Refuses an area that meets another area or, off replay, a loose placed board. */
function checkClear(doc: CanvasDoc, area: Area, ctx: CanvasApplyContext): void {
  const rect = areaRectOf(area);
  for (const other of doc.areas) {
    if (other.id !== area.id && rectsOverlap(rect, areaRectOf(other))) {
      throw new CommandError('invalid', `area "${area.id}" would overlap area "${other.id}"`);
    }
  }
  if (ctx.replay) return;
  for (const [id, p] of Object.entries(doc.placements)) {
    const frame = p.areaId === null ? frameOf(doc, id, ctx) : null;
    if (frame && rectsOverlap(rect, frame)) {
      throw new CommandError('invalid', `area "${area.id}" would overlap board "${id}"`);
    }
  }
}

function readAreaRects(given: unknown): AreaRect[] {
  if (given === undefined) return [];
  const bad = () => new CommandError('invalid', `areaRects must be a list of at most ${MAX_AREA_RECTS} area rects`);
  if (!Array.isArray(given) || given.length > MAX_AREA_RECTS) throw bad();
  const rects = given.map((r: unknown): AreaRect => {
    if (typeof r !== 'object' || r === null || typeof (r as AreaRect).areaId !== 'string') throw bad();
    const { areaId, x, y, width, height, expected } = r as AreaRect;
    const rect: AreaRect = {
      areaId,
      x: whole(x, 'area x'),
      y: whole(y, 'area y'),
      width: whole(width, 'area width'),
      height: whole(height, 'area height'),
    };
    if (expected !== undefined) {
      if (typeof expected !== 'object' || expected === null) throw bad();
      rect.expected = {
        x: whole(expected.x, 'area x'),
        y: whole(expected.y, 'area y'),
        width: whole(expected.width, 'area width'),
        height: whole(expected.height, 'area height'),
      };
    }
    return rect;
  });
  if (new Set(rects.map((r) => r.areaId)).size !== rects.length) throw bad();
  return rects;
}

const rectOfAreaRect = (r: { x: number; y: number; width: number; height: number }): Rect => ({
  x: r.x,
  y: r.y,
  w: r.width,
  h: r.height,
});

const byId = (a: { id: Id }, b: { id: Id }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Puts a board where `placement` says (or takes it off the canvas when null) and keeps the areas around it right, on
 * the copy of the doc it is given. Each given rect (from an undo) is set on the area it names first, unless that area
 * has changed since (its `expected`); once the board has moved, those areas are re-fitted to their members and then the
 * target area is fitted around its members, the board included. `areaRects` holds the final rect of each area that
 * changed, sorted by id, and `inverseAreaRects` their old rects. Under replay the given rects are set verbatim and
 * nothing is fitted or checked.
 */
export function placeInArea(
  doc: CanvasDoc,
  boardId: Id,
  placement: BoardPlacement | null,
  areaRects: AreaRect[] | undefined,
  ctx: CanvasApplyContext,
): { areaRects?: AreaRect[]; inverseAreaRects?: AreaRect[] } {
  const given = readAreaRects(areaRects);
  const target = placement?.areaId != null ? areaOf(doc, placement.areaId) : null;
  const named = given.map((r) => areaOf(doc, r.areaId));
  const touched = [...new Set([...named, ...(target ? [target] : [])])];
  if (touched.length > MAX_AREA_RECTS) {
    throw new CommandError('invalid', `a placement changes at most ${MAX_AREA_RECTS} areas`);
  }
  const before = new Map(doc.areas.map((a) => [a.id, areaRectOf(a)]));
  given.forEach((r, i) => {
    const area = named[i]!;
    const moved = !ctx.replay && r.expected && !sameRect(areaRectOf(area), rectOfAreaRect(r.expected));
    if (!moved) setRect(area, rectOfAreaRect(r));
  });
  if (target && placement && !ctx.replay) {
    const r = areaRectOf(target);
    if (placement.x < r.x || placement.x >= r.x + r.w || placement.y < r.y || placement.y >= r.y + r.h) {
      throw new CommandError('invalid', `board "${boardId}" is not inside area "${target.id}"`);
    }
  }
  if (placement) doc.placements[boardId] = placement;
  else delete doc.placements[boardId];
  if (ctx.replay) {
    return given.length ? { areaRects: given.map(({ expected: _e, ...r }) => r) } : {};
  }

  for (const a of touched) setRect(a, areaFit(areaRectOf(a), memberFrames(doc, a.id, ctx)));
  const changed = touched.filter((a) => !sameRect(areaRectOf(a), before.get(a.id)!)).sort(byId);
  if (placement && placement.areaId === null) {
    const frame = frameOf(doc, boardId, ctx);
    for (const a of doc.areas) {
      if (frame && rectsOverlap(frame, areaRectOf(a))) {
        throw new CommandError('invalid', `board "${boardId}" would overlap area "${a.id}"`);
      }
    }
  }
  for (const a of changed) checkClear(doc, a, ctx);
  if (!changed.length) return {};
  return {
    areaRects: changed.map((a) => toAreaRect(a.id, areaRectOf(a))),
    inverseAreaRects: changed.map((a) => {
      const { areaId: _id, ...expected } = toAreaRect(a.id, areaRectOf(a));
      return { ...toAreaRect(a.id, before.get(a.id)!), expected };
    }),
  };
}

/** Applies one area command to the copy of the doc it is given (as `applyCanvasCommand` does). Throws CommandError. */
export function applyAreaCommand(
  doc: CanvasDoc,
  cmd: AreaCommand,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand } {
  switch (cmd.type) {
    case 'area.add': {
      const input: unknown = cmd.area;
      if (typeof input !== 'object' || input === null) throw new CommandError('invalid', 'area must be an object');
      const given = input as Partial<Area>;
      if (doc.areas.length >= MAX_AREAS) throw new CommandError('invalid', `a canvas holds at most ${MAX_AREAS} areas`);
      const id = given.id ?? ctx.newId();
      if (doc.areas.some((a) => a.id === id)) throw new CommandError('invalid', `area "${id}" already exists`);
      if (typeof given.title !== 'string') throw new CommandError('invalid', 'area title must be a string');
      const area: Area = {
        id,
        title: given.title.trim(),
        x: whole(given.x, 'area x'),
        y: whole(given.y, 'area y'),
        width: whole(given.width, 'area width'),
        height: whole(given.height, 'area height'),
      };
      for (const key of AREA_LOOK) {
        if (given[key] !== undefined) (area as unknown as Record<string, unknown>)[key] = given[key];
      }
      if (cmd.boardIds !== undefined && !Array.isArray(cmd.boardIds)) {
        throw new CommandError('invalid', 'boardIds must be a list');
      }
      const boardIds = [...new Set(cmd.boardIds ?? [])].sort();
      for (const boardId of boardIds) {
        const p = Object.hasOwn(doc.placements, boardId) ? doc.placements[boardId] : undefined;
        if (!p) throw new CommandError('invalid', `board "${boardId}" has no placement`);
        if (p.areaId !== null) throw new CommandError('invalid', `board "${boardId}" is in area "${p.areaId}"`);
        // Re-adding a removed area takes back only boards still in it by the top-left rule, so it never grows far.
        const r = areaRectOf(area);
        if (cmd.boardsInside && (p.x < r.x || p.x >= r.x + r.w || p.y < r.y || p.y >= r.y + r.h)) {
          throw new CommandError('invalid', `board "${boardId}" is not inside area "${id}"`);
        }
        doc.placements[boardId] = { ...p, areaId: id };
      }
      doc.areas.push(area);
      if (!ctx.replay) {
        const frames = boardIds.map((boardId) => {
          const frame = frameOf(doc, boardId, ctx);
          if (!frame) throw new CommandError('not_found', `board "${boardId}" is not on canvas "${doc.id}"`);
          return frame;
        });
        setRect(area, areaFit(areaRectOf(area), frames));
      }
      checkClear(doc, area, ctx);
      return {
        resolved: {
          type: 'area.add',
          area: structuredClone(area),
          ...(boardIds.length ? { boardIds } : {}),
          ...(cmd.boardsInside ? { boardsInside: true } : {}),
        },
        inverse: { type: 'area.remove', areaId: id },
      };
    }
    case 'area.update': {
      const area = areaOf(doc, cmd.areaId);
      const patch: unknown = cmd.patch;
      if (typeof patch !== 'object' || patch === null)
        throw new CommandError('invalid', 'area patch must be an object');
      const given = patch as Record<string, unknown>;
      for (const key of Object.keys(given)) {
        if (UNSAFE_KEYS.includes(key) || !AREA_PATCHABLE.includes(key)) {
          throw new CommandError('invalid', `area field "${key}" cannot be patched`);
        }
        const v = given[key];
        if (v !== undefined && typeof v !== 'string' && !(v === null && key !== 'title')) {
          throw new CommandError('invalid', `area ${key} must be a string${key === 'title' ? '' : ' or null'}`);
        }
      }
      if (given.icon != null && given.image != null) {
        throw new CommandError('invalid', `area "${area.id}": has both an icon and an image`);
      }
      const applied: AreaPatch = { ...(given as AreaPatch) };
      if (applied.title !== undefined) applied.title = applied.title.trim();
      // Undo puts back only what this edit touched, plus the logo an icon replaced (or the other way round).
      const old: Record<string, unknown> = {};
      const record = area as unknown as Record<string, unknown>;
      for (const key of Object.keys(applied)) old[key] = record[key] ?? null;
      if (applied.icon != null && !('image' in old)) old.image = area.image ?? null;
      if (applied.image != null && !('icon' in old)) old.icon = area.icon ?? null;
      if (applied.title !== undefined) area.title = applied.title;
      for (const key of AREA_LOOK) {
        const v = applied[key];
        if (v === null) delete area[key];
        else if (v !== undefined) record[key] = v;
      }
      if (applied.icon != null) delete area.image;
      if (applied.image != null) delete area.icon;
      return {
        resolved: { type: 'area.update', areaId: area.id, patch: applied },
        inverse: { type: 'area.update', areaId: area.id, patch: old as AreaPatch },
      };
    }
    case 'area.move': {
      const area = areaOf(doc, cmd.areaId);
      const x = whole(cmd.x, 'area x');
      const y = whole(cmd.y, 'area y');
      const old = { x: area.x, y: area.y };
      // Members lie inside the area, so they move with it unchecked.
      for (const id of areaMembers(doc, area.id)) {
        const p = doc.placements[id]!;
        doc.placements[id] = { ...p, x: p.x + x - old.x, y: p.y + y - old.y };
      }
      area.x = x;
      area.y = y;
      checkClear(doc, area, ctx);
      return {
        resolved: { type: 'area.move', areaId: area.id, x, y },
        inverse: { type: 'area.move', areaId: area.id, ...old },
      };
    }
    case 'area.resize': {
      const area = areaOf(doc, cmd.areaId);
      const rect: Rect = {
        x: whole(cmd.x, 'area x'),
        y: whole(cmd.y, 'area y'),
        w: whole(cmd.width, 'area width'),
        h: whole(cmd.height, 'area height'),
      };
      const old = areaRectOf(area);
      if (!ctx.replay && !sameRect(areaFit(rect, memberFrames(doc, area.id, ctx)), rect)) {
        throw new CommandError('invalid', `area "${area.id}" must hold its boards`);
      }
      setRect(area, rect);
      checkClear(doc, area, ctx);
      const { areaId: _id, ...size } = toAreaRect(area.id, rect);
      const { areaId: _old, ...oldSize } = toAreaRect(area.id, old);
      return {
        resolved: { type: 'area.resize', areaId: area.id, ...size },
        inverse: { type: 'area.resize', areaId: area.id, ...oldSize },
      };
    }
    case 'area.remove': {
      const area = areaOf(doc, cmd.areaId);
      const boardIds = areaMembers(doc, area.id);
      for (const id of boardIds) doc.placements[id] = { ...doc.placements[id]!, areaId: null };
      doc.areas = doc.areas.filter((a) => a.id !== area.id);
      return {
        resolved: { type: 'area.remove', areaId: area.id },
        inverse: {
          type: 'area.add',
          area: structuredClone(area),
          ...(boardIds.length ? { boardIds, boardsInside: true as const } : {}),
        },
      };
    }
    default:
      throw new CommandError('invalid', `unknown canvas command "${(cmd as { type: string }).type}"`);
  }
}
