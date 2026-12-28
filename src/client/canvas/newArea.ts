import { AREA_MIN_H, AREA_MIN_W, areaAround, freeAreaSpot, NEW_AREA_H, NEW_AREA_W } from '../../shared/areas';
import type { CanvasChangeEntry, CanvasCommand, CanvasDoc } from '../../shared/canvas';
import { UNPLACED_GAP } from '../../shared/framePlacement';
import {
  DEFAULT_CONTENT_WIDTH,
  DEFAULT_HEADER_WIDTH,
  DEFAULT_LANE_H,
  FRAME_MARGIN,
  FRAME_TITLE_H,
  type Rect,
} from '../../shared/layout';
import type { Id } from '../../shared/types';

/** A board's frame with the default layout and four lanes: the size assumed for a board nobody has loaded, at least. */
export const DEFAULT_FRAME = {
  w: 2 * FRAME_MARGIN + DEFAULT_HEADER_WIDTH + DEFAULT_CONTENT_WIDTH,
  h: FRAME_TITLE_H + 4 * DEFAULT_LANE_H + FRAME_MARGIN,
};

/**
 * Every board's frame, for placing something new: the real frame where it is loaded, and for a placed board that is not
 * a conservative one (the largest frame known, never smaller than the default), so a new area never lands on a board
 * the view has not loaded.
 */
export function obstacleFrames(doc: Pick<CanvasDoc, 'placements'>, frames: ReadonlyMap<Id, Rect>): Rect[] {
  const known = [...frames.values()];
  const w = Math.max(DEFAULT_FRAME.w, ...known.map((f) => f.w));
  const h = Math.max(DEFAULT_FRAME.h, ...known.map((f) => f.h));
  const out: Rect[] = Object.entries(doc.placements).map(([id, p]) => frames.get(id) ?? { x: p.x, y: p.y, w, h });
  for (const [id, f] of frames) if (!Object.hasOwn(doc.placements, id)) out.push(f);
  return out;
}

/** The left edge of everything and a gap under the lowest of it. */
export function spotBelow(doc: Pick<CanvasDoc, 'areas'>, obstacles: Rect[]): { x: number; y: number } {
  const taken = [...obstacles, ...doc.areas.map((a) => ({ x: a.x, y: a.y, w: a.width, h: a.height }))];
  if (taken.length === 0) return { x: 0, y: 0 };
  return { x: Math.min(...taken.map((r) => r.x)), y: Math.max(...taken.map((r) => r.y + r.h)) + UNPLACED_GAP };
}

/** The wanted spot for a new area centred on `centre`, clear of every board and area. */
export function newAreaSpot(
  doc: Pick<CanvasDoc, 'areas' | 'placements'>,
  frames: ReadonlyMap<Id, Rect>,
  centre: { x: number; y: number },
) {
  return freeAreaSpot(doc, obstacleFrames(doc, frames), centre, { width: NEW_AREA_W, height: NEW_AREA_H });
}

const addCommand = (at: { x: number; y: number }): CanvasCommand => ({
  type: 'area.add',
  area: { title: 'New area', ...at, width: NEW_AREA_W, height: NEW_AREA_H },
});

/**
 * Adds the new area at `at`. A board the client does not know of can still be in the way: on an overlap refusal it tries
 * once more below everything placed.
 */
export async function addNewArea(
  send: (c: CanvasCommand) => Promise<CanvasChangeEntry>,
  doc: Pick<CanvasDoc, 'areas'>,
  obstacles: Rect[],
  at: { x: number; y: number },
): Promise<CanvasChangeEntry> {
  try {
    return await send(addCommand(at));
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes('would overlap')) throw e;
    return send(addCommand(spotBelow(doc, obstacles)));
  }
}

/** "Fit to boards": the area that holds the member frames exactly (never below the minimum size). */
export function fitCommand(areaId: Id, memberFrames: Rect[]): CanvasCommand {
  const r = areaAround(memberFrames);
  return {
    type: 'area.resize',
    areaId,
    x: r.x,
    y: r.y,
    width: Math.max(r.w, AREA_MIN_W),
    height: Math.max(r.h, AREA_MIN_H),
  };
}

/**
 * How the view brings `rect` (canvas coordinates) on screen: not at all when all of it shows, else centred on it with
 * the zoom kept, or fitted to it when it is larger than the pane at this zoom.
 */
export function revealMove(
  rect: Rect,
  vp: { x: number; y: number; zoom: number },
  pane: { width: number; height: number },
): { type: 'none' } | { type: 'center'; x: number; y: number } | { type: 'fit' } {
  if (rect.w * vp.zoom > pane.width || rect.h * vp.zoom > pane.height) return { type: 'fit' };
  const left = rect.x * vp.zoom + vp.x;
  const top = rect.y * vp.zoom + vp.y;
  const inside =
    left >= 0 && top >= 0 && left + rect.w * vp.zoom <= pane.width && top + rect.h * vp.zoom <= pane.height;
  return inside ? { type: 'none' } : { type: 'center', x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}
