import type { Viewport } from '@xyflow/react';
import { CARD_W, type LaneTops, type Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';

export type Lod = 'far' | 'mid' | 'close';

export const PRESET_ZOOM: Record<Lod, number> = { far: 0.2, mid: 0.5, close: 1 };

/** The smallest zoom the canvas reaches. */
export const MIN_ZOOM = 0.05;

const FAR_BELOW = 60;
const MID_BELOW = 140;
const HYSTERESIS = 0.1;

/**
 * Level of detail for a zoom factor, by on-screen card width. Leaving the current level needs the width to pass the
 * threshold by 10%, so a zoom hovering at a boundary does not flicker between looks.
 */
export function lodFor(zoom: number, prev: Lod): Lod {
  const w = CARD_W * zoom;
  const farUp = FAR_BELOW * (1 + HYSTERESIS);
  const farDown = FAR_BELOW * (1 - HYSTERESIS);
  const closeUp = MID_BELOW * (1 + HYSTERESIS);
  const closeDown = MID_BELOW * (1 - HYSTERESIS);
  if (prev === 'far') return w < farUp ? 'far' : w >= closeUp ? 'close' : 'mid';
  if (prev === 'mid') return w < farDown ? 'far' : w >= closeUp ? 'close' : 'mid';
  return w >= closeDown ? 'close' : w < farDown ? 'far' : 'mid';
}

/** The viewport at `zoom` showing the same flow point at the centre of a pane of `size`. */
export function zoomKeepingCentre(vp: Viewport, size: { width: number; height: number }, zoom: number): Viewport {
  const cx = size.width / 2;
  const cy = size.height / 2;
  const fx = (cx - vp.x) / vp.zoom;
  const fy = (cy - vp.y) / vp.zoom;
  return { x: cx - fx * zoom, y: cy - fy * zoom, zoom };
}

/** The lane containing flow `y`, else the nearest lane (the viewport centre can sit above or below all lanes). */
export function nearestLaneId(laneIds: Id[], tops: LaneTops, y: number): Id | undefined {
  let best: Id | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const id of laneIds) {
    const t = tops.get(id);
    if (!t) continue;
    const distance = y < t.top ? t.top - y : y >= t.top + t.height ? y - (t.top + t.height) + 1 : 0;
    if (distance < bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

export interface Insets {
  top: number;
  bottom: number;
  side: number;
}

/**
 * The viewport fitting flow `rect` into a pane of `size` minus screen-pixel `insets` (toolbars, the check-in bar),
 * centred in the room that is left. React Flow's fitBounds only takes one padding for every side.
 */
export function fitRect(
  rect: { x: number; y: number; width: number; height: number },
  size: { width: number; height: number },
  insets: Insets,
  limits: { min: number; max: number },
): Viewport {
  const roomW = Math.max(1, size.width - 2 * insets.side);
  const roomH = Math.max(1, size.height - insets.top - insets.bottom);
  const zoom = Math.min(limits.max, Math.max(limits.min, Math.min(roomW / rect.width, roomH / rect.height)));
  return {
    x: insets.side + (roomW - rect.width * zoom) / 2 - rect.x * zoom,
    y: insets.top + (roomH - rect.height * zoom) / 2 - rect.y * zoom,
    zoom,
  };
}

/** The smallest rect holding every frame and area; null without any. */
export function canvasBounds(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const f of rects) {
    left = Math.min(left, f.x);
    top = Math.min(top, f.y);
    right = Math.max(right, f.x + f.w);
    bottom = Math.max(bottom, f.y + f.h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** What Fit board fits: board `target`'s bounds, else (no target, or one that isn't drawn) the own board's `own`. */
export function boardToFit<R>(ownId: Id, target: Id | undefined, own: R, lanesOf: (id: Id) => R | null): R {
  return (target && target !== ownId ? lanesOf(target) : null) ?? own;
}
