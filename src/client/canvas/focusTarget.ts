import type { Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

const distance = (a: Rect, b: Rect): number =>
  Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2));

/**
 * The board that takes the focus when the focused one goes: among the frames not hidden, the one with the largest part
 * in the viewport, then the one whose centre is nearest the viewport's, then the lowest id. Null when none is left.
 */
export function focusTarget(frames: ReadonlyMap<Id, Rect>, hidden: ReadonlySet<Id>, viewport: Rect): Id | null {
  let best: { id: Id; seen: number; away: number } | null = null;
  for (const [id, frame] of frames) {
    if (hidden.has(id)) continue;
    const seen = overlap(frame, viewport);
    const away = distance(frame, viewport);
    if (!best || seen > best.seen || (seen === best.seen && (away < best.away || (away === best.away && id < best.id))))
      best = { id, seen, away };
  }
  return best?.id ?? null;
}
