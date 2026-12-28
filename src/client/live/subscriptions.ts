import type { Viewport } from '@xyflow/react';
import { type Rect, rectsOverlap } from '../../shared/layout';
import { MAX_SUBSCRIBED_BOARDS } from '../../shared/live';
import type { Id } from '../../shared/types';

/** A board is unsubscribed this long after it left the region: panning back and forth costs nothing. */
export const LINGER_MS = 10_000;

/** Ids of the frames meeting the viewport grown by half a pane on each side, in the frames' order. */
export function subscriptionRegion(
  viewport: Viewport,
  pane: { width: number; height: number },
  frames: Map<Id, Rect>,
): Id[] {
  const w = pane.width / viewport.zoom;
  const h = pane.height / viewport.zoom;
  const region: Rect = {
    x: -viewport.x / viewport.zoom - w / 2,
    y: -viewport.y / viewport.zoom - h / 2,
    w: 2 * w,
    h: 2 * h,
  };
  const ids: Id[] = [];
  for (const [id, rect] of frames) if (rectsOverlap(region, rect)) ids.push(id);
  return ids;
}

/**
 * The boards to keep subscribed: the region's, the owners of the clones on them (`ownersOf`: a clone's card is edited
 * on its owner, and the host shows it live), and every board with a card open in the modal wherever the view went (its
 * shared text must not stall; a card opened from a clone puts its owner here). At most `max` (what the server takes per
 * socket): past it, the boards with a card open come first, then the region's, then the owners, each nearest the view's
 * centre first.
 */
export function boardsInView(
  viewport: Viewport,
  pane: { width: number; height: number },
  frames: Map<Id, Rect>,
  open: readonly Id[],
  max = MAX_SUBSCRIBED_BOARDS,
  ownersOf?: (ids: readonly Id[]) => Id[],
): Id[] {
  const region = subscriptionRegion(viewport, pane, frames);
  const inRegion = new Set(region);
  const owners = (ownersOf?.(region) ?? []).filter((id) => !inRegion.has(id));
  const ids = [...region, ...new Set(owners)];
  for (const id of open) if (!ids.includes(id)) ids.push(id);
  if (ids.length <= max) return ids;
  const cx = (pane.width / 2 - viewport.x) / viewport.zoom;
  const cy = (pane.height / 2 - viewport.y) / viewport.zoom;
  const distance = (id: Id) => {
    const r = frames.get(id);
    if (!r) return Number.POSITIVE_INFINITY;
    const dx = Math.max(r.x - cx, 0, cx - (r.x + r.w));
    const dy = Math.max(r.y - cy, 0, cy - (r.y + r.h));
    return dx * dx + dy * dy;
  };
  const opened = [...new Set(open)];
  const nearest = (list: readonly Id[]) =>
    list.filter((id) => !opened.includes(id)).sort((a, b) => distance(a) - distance(b));
  return [...opened, ...nearest(region), ...nearest([...new Set(owners)])].slice(0, max);
}

/** Boards that left the region together, waiting out their linger together. */
interface Leaving {
  ids: Set<Id>;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Which boards the socket is subscribed to, given the region in view: a board entering it is subscribed at once, one
 * leaving it is unsubscribed `lingerMs` later unless it came back meanwhile. Never more than `max` at once: boards
 * waiting out their linger are let go early, the longest waiting first, to make room for the region's.
 */
export class SubscriptionTracker {
  private readonly current = new Set<Id>();
  private readonly leaving = new Map<Id, Leaving>();
  private readonly lingerMs: number;
  private readonly max: number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;

  constructor(
    private readonly opts: {
      subscribe: (ids: Id[]) => void;
      unsubscribe: (ids: Id[]) => void;
      /** Told the current set (lingering boards included) whenever its members change. */
      onChange?: (current: ReadonlySet<Id>) => void;
      lingerMs?: number;
      max?: number;
      setTimer?: typeof setTimeout;
      clearTimer?: typeof clearTimeout;
    },
  ) {
    this.lingerMs = opts.lingerMs ?? LINGER_MS;
    this.max = opts.max ?? MAX_SUBSCRIBED_BOARDS;
    // Called bare: a browser's own timers refuse to run with `this` set to something else. The globals are looked up
    // when called, so fake timers installed later still apply.
    this.setTimer = ((fn: () => void, ms?: number) => (opts.setTimer ?? setTimeout)(fn, ms)) as typeof setTimeout;
    this.clearTimer = ((t?: never) => (opts.clearTimer ?? clearTimeout)(t)) as typeof clearTimeout;
  }

  setRegion(ids: Id[]): void {
    const region = new Set(ids);
    const added: Id[] = [];
    for (const id of region) {
      if (this.leaving.has(id)) this.stay(id);
      else if (!this.current.has(id)) {
        this.current.add(id);
        added.push(id);
      }
    }
    const left = new Set<Id>();
    for (const id of this.current) if (!region.has(id) && !this.leaving.has(id)) left.add(id);
    if (left.size > 0) {
      const batch: Leaving = {
        ids: left,
        timer: this.setTimer(() => {
          const gone = [...batch.ids];
          for (const id of gone) {
            this.leaving.delete(id);
            this.current.delete(id);
          }
          if (gone.length > 0) {
            this.opts.unsubscribe(gone);
            this.changed();
          }
        }, this.lingerMs),
      };
      for (const id of left) this.leaving.set(id, batch);
    }
    const early = this.makeRoom();
    if (added.length > 0) this.opts.subscribe(added);
    if (added.length > 0 || early) this.changed();
  }

  /** Every board subscribed, those waiting out their linger included. */
  subscribed(): Id[] {
    return [...this.current];
  }

  dispose(): void {
    for (const batch of new Set(this.leaving.values())) this.clearTimer(batch.timer);
    this.leaving.clear();
  }

  private changed(): void {
    this.opts.onChange?.(new Set(this.current));
  }

  /** Over `max`: lingering boards are unsubscribed now, before the new ones go out, the longest waiting first. */
  private makeRoom(): boolean {
    const early: Id[] = [];
    for (const batch of new Set(this.leaving.values())) {
      for (const id of batch.ids) {
        if (this.current.size <= this.max) break;
        early.push(id);
        this.current.delete(id);
        this.leaving.delete(id);
      }
      for (const id of early) batch.ids.delete(id);
      if (batch.ids.size === 0) this.clearTimer(batch.timer);
      if (this.current.size <= this.max) break;
    }
    if (early.length > 0) this.opts.unsubscribe(early);
    return early.length > 0;
  }

  /** A leaving board came back: it stays subscribed, and its batch goes on without it. */
  private stay(id: Id): void {
    const batch = this.leaving.get(id);
    if (!batch) return;
    this.leaving.delete(id);
    batch.ids.delete(id);
    if (batch.ids.size === 0) this.clearTimer(batch.timer);
  }
}
