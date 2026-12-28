import { POINTER_GAP_MS, POINTER_IDLE_MS, type PointerAnchor, RENDER_DELAY_MS } from '../../shared/live';

const OFFSET_WINDOW = 50; // batches the clock offset is learned from
const OFFSET_RISE_MS = 2; // most the offset moves up per batch (a slower path), so the drawn time never steps
const OFFSET_FALL_MS = 10; // most it moves down per batch (a faster path)
const FADE_MS = 100; // length of every fade: in, out and idle
const KEEP_MS = 2000; // samples older than this behind the drawn moment are dropped
export const JUMP_DISTANCE = 200; // board px: after a gap, a sample nearer than this eases like any late one instead of fading
export const SMOOTH_MS = 40; // time constant of the easing of the drawn position toward its target
export const CATCH_UP = 0.25; // while behind after a hold, the drawn time runs this much faster than the clock
export const MAX_LAG_MS = 500; // the most the drawn time falls back after a hold; a longer hold is eased out as before

interface Sample {
  t: number; // the batch's server time
  a: PointerAnchor;
  gapped: boolean; // more than `gap` after the previous sample (or the first)
  prev: PointerAnchor | null; // the previous sample's position
  jump?: boolean; // gapped and further than JUMP_DISTANCE from `prev`: fades in instead of gliding to it (decided once)
  shown?: number; // how far a jump's fade-in has come, 0 to 1
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const sameAnchor = (a: PointerAnchor, b: PointerAnchor) => a.laneId === b.laneId && a.x === b.x && a.dy === b.dy;

/**
 * The samples of one remote pointer. It is drawn `delay` behind the newest data and interpolated between the two
 * samples around that moment; it never extrapolates, so it can't overshoot and jump back. The drawn position then
 * eases toward that target, so a late or far sample is travelled to instead of jumped to. Batches held up for longer
 * than the delay set the drawn time back to where the pointer held, and it catches up gradually.
 */
export class PointerBuffer {
  private readonly delay: number;
  private readonly gap: number;
  private readonly idle: number;
  private readonly smooth: number;
  private samples: Sample[] = [];
  private offsets: number[] = []; // client receipt minus server time, of the last batches
  private offset = 0;
  private drawn: { x: number; y: number } | null = null;
  private drawnAt = 0;
  private settled = true;
  private lastCur: Sample | null = null;
  /** How far the drawn time is behind its usual moment after late batches, as of `lagAt`; it shrinks with `CATCH_UP`. */
  private lag = 0;
  private lagAt = 0;
  /** Client time the newest sample arrived. */
  lastReceived = 0;

  constructor(opts: { delay?: number; gap?: number; idle?: number; smooth?: number } = {}) {
    this.delay = opts.delay ?? RENDER_DELAY_MS;
    this.gap = opts.gap ?? POINTER_GAP_MS;
    this.idle = opts.idle ?? POINTER_IDLE_MS;
    this.smooth = opts.smooth ?? SMOOTH_MS;
  }

  /**
   * `at` is the sample's server time; `received` the client clock when its batch arrived, and `batchAt` that batch's
   * server time, from which the clocks' offset is learned (a sample can be older than its batch: a pointer at rest sent
   * again to someone who just joined).
   */
  push(at: number, a: PointerAnchor, received: number = performance.now(), batchAt: number = at): void {
    const last = this.samples[this.samples.length - 1];
    if (last && at <= last.t) return;
    // A repeat of the last position (the room re-sends everyone after a stall) is no movement: it must not
    // restart the idle timer.
    if (last && sameAnchor(last.a, a)) return;
    // Samples further apart than the delay (a sender or a connection held up under load) leave the drawn time past the
    // newest sample: the pointer holds there. Interpolating from the moment drawn would then leap over the part of the
    // segment the hold covered. Instead the drawn time steps back to where the pointer stopped and catches up with the
    // clock over time (`CATCH_UP`, time-based, so frame timing plays no part): a little fast for a while, never a leap.
    if (last && this.offsets.length > 0) {
      const held = this.moment(received) - last.t;
      if (held > 0 && held <= MAX_LAG_MS) {
        this.lag = Math.min(MAX_LAG_MS, this.lagNow(received) + held);
        this.lagAt = received;
      }
    }
    this.offsets.push(received - batchAt);
    if (this.offsets.length > OFFSET_WINDOW) this.offsets.shift();
    const fastest = Math.min(...this.offsets);
    if (this.offsets.length === 1) this.offset = fastest;
    else if (fastest > this.offset) this.offset = Math.min(fastest, this.offset + OFFSET_RISE_MS);
    else this.offset = Math.max(fastest, this.offset - OFFSET_FALL_MS);
    this.lastReceived = received;
    this.samples.push({ t: at, a, gapped: !last || at - last.t > this.gap, prev: last?.a ?? null });
    const horizon = received - this.offset - this.delay - KEEP_MS;
    while (this.samples.length > 1 && (this.samples[1]?.t ?? Infinity) <= horizon) this.samples.shift();
  }

  /** Whether the drawn pointer can still change without new samples (moving, easing, fading in or out). */
  active(now: number): boolean {
    const last = this.samples[this.samples.length - 1];
    if (!last) return false;
    return !this.settled || this.lagNow(now) > 0 || this.moment(now) < last.t + this.idle + FADE_MS;
  }

  private lagNow(now: number): number {
    return Math.max(0, this.lag - Math.max(0, now - this.lagAt) * CATCH_UP);
  }

  /** The server time drawn at client time `now`: `delay` behind the newest data, and behind by the lag left. */
  private moment(now: number): number {
    return now - this.offset - this.delay - this.lagNow(now);
  }

  sample(
    now: number,
    resolve: (a: PointerAnchor) => { x: number; y: number } | null,
  ): { x: number; y: number; opacity: number } | null {
    const first = this.samples[0];
    if (!first) return null;
    // A time before the oldest sample holds at it rather than hiding.
    const s = Math.max(this.moment(now), first.t);
    let i = 0;
    for (let k = 0; k < this.samples.length && (this.samples[k]?.t ?? Infinity) <= s; k++) i = k;
    const cur = this.samples[i];
    if (!cur) return null;
    const next = this.samples[i + 1];
    const p = resolve(cur.a);
    if (!p) return this.hide();
    let target = p;
    const curJump = this.isJump(cur, resolve);
    // A fade-in never runs backwards, though a late sample sets the drawn time back into it.
    if (curJump) cur.shown = Math.max(cur.shown ?? 0, clamp01((s - cur.t) / FADE_MS));
    let opacity = curJump ? (cur.shown ?? 0) : 1;
    const nextJump = next ? this.isJump(next, resolve) : false;
    if (next && !nextJump) {
      const q = resolve(next.a);
      if (!q) return this.hide();
      const f = (s - cur.t) / (next.t - cur.t);
      target = { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
    } else if (next) {
      opacity = Math.min(opacity, clamp01((next.t - s) / FADE_MS)); // fade out where it was
    }
    opacity = Math.min(opacity, clamp01(1 - (s - cur.t - this.idle) / FADE_MS)); // idle (held still for long)
    if (opacity <= 0) return this.hide();
    // Entering a sample that follows a gap places the pointer there (it fades in); everything else eases.
    const snap = !this.drawn || this.smooth <= 0 || (curJump && cur !== this.lastCur);
    this.lastCur = cur;
    if (snap || !this.drawn) {
      this.drawn = target;
    } else {
      const k = 1 - Math.exp(-Math.max(0, now - this.drawnAt) / this.smooth);
      this.drawn = { x: this.drawn.x + (target.x - this.drawn.x) * k, y: this.drawn.y + (target.y - this.drawn.y) * k };
    }
    this.drawnAt = now;
    this.settled = Math.abs(target.x - this.drawn.x) < 0.05 && Math.abs(target.y - this.drawn.y) < 0.05;
    return { x: this.drawn.x, y: this.drawn.y, opacity };
  }

  /** A gap alone doesn't make a jump: someone pausing and moving on a little is eased to like any late sample. */
  private isJump(s: Sample, resolve: (a: PointerAnchor) => { x: number; y: number } | null): boolean {
    // Cached on purpose: a fade must not change its mind halfway because a fold changed the distance.
    if (s.jump !== undefined) return s.jump;
    if (!s.gapped || !s.prev) return s.gapped;
    const from = resolve(s.prev);
    const to = resolve(s.a);
    if (!from || !to) return true;
    s.jump = Math.hypot(to.x - from.x, to.y - from.y) > JUMP_DISTANCE;
    return s.jump;
  }

  private hide(): null {
    this.drawn = null;
    this.settled = true;
    return null;
  }
}
