import { describe, expect, test } from 'vitest';
import type { PointerAnchor } from '../../shared/live';
import { JUMP_DISTANCE, PointerBuffer } from './pointerBuffer';

const at = (x: number, dy = 0): PointerAnchor => ({ laneId: 'l', x, dy });
const r = (a: PointerAnchor) => ({ x: a.x, y: a.dy });
/** Push a sample as if it arrived `offset` ms after the server's clock read its time. */
const push = (b: PointerBuffer, t: number, a: PointerAnchor, offset = 0) => b.push(t, a, t + offset);

describe('PointerBuffer', () => {
  test('draws RENDER_DELAY_MS in the past, interpolating between the samples around that moment', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    push(b, 1066, at(66));
    expect(b.sample(1133, r)?.x).toBeCloseTo(33, 0); // 1133 - 100 = 1033
  });

  test('past the newest sample it holds still and never extrapolates', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    push(b, 1066, at(66));
    for (const now of [1170, 1500, 3000]) expect(b.sample(now, r)?.x).toBe(66);
  });

  test('samples more than POINTER_GAP_MS apart fade out then in at the new spot, never animating between', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    push(b, 3000, at(500));
    let sawHidden = false;
    for (let now = 1100; now <= 3400; now += 10) {
      const s = b.sample(now, r);
      if (!s || s.opacity === 0) {
        sawHidden = true;
        continue;
      }
      expect([0, 500]).toContain(s.x); // never between
      if (s.x === 0) expect(now - 100).toBeLessThan(3000);
      if (s.x === 500) expect(now - 100).toBeGreaterThanOrEqual(3000);
    }
    expect(sawHidden).toBe(true);
    expect(b.sample(1500, r)?.opacity).toBe(1);
    expect(b.sample(3500, r)?.opacity).toBe(1);
  });

  test('after a gap, a sample within JUMP_DISTANCE eases in without fading', () => {
    const b = new PointerBuffer();
    push(b, 1000, at(0));
    push(b, 3000, at(JUMP_DISTANCE - 1)); // paused 2 s, then moved on a little
    for (let now = 1200; now <= 3600; now += 10) {
      const s = b.sample(now, r);
      expect(s?.opacity).toBe(1);
    }
    expect(b.sample(3600, r)?.x).toBeCloseTo(JUMP_DISTANCE - 1, 0);
  });

  test('after a gap, a sample beyond JUMP_DISTANCE fades out and in', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    push(b, 3000, at(JUMP_DISTANCE + 1));
    const seen = new Set<number>();
    for (let now = 1100; now <= 3600; now += 10) seen.add(b.sample(now, r)?.opacity ?? 0);
    expect([...seen].some((o) => o > 0 && o < 1)).toBe(true);
  });

  test('after POINTER_IDLE_MS with no movement it fades to hidden', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(10));
    expect(b.sample(1000 + 100 + 4000, r)?.opacity).toBe(1);
    const mid = b.sample(1000 + 100 + 5000 + 50, r);
    expect(mid?.opacity).toBeGreaterThan(0);
    expect(mid?.opacity).toBeLessThan(1);
    const end = b.sample(1000 + 100 + 6000, r);
    expect(end === null || end.opacity === 0).toBe(true);
    expect(b.active(1000 + 100 + 6000)).toBe(false);
  });

  test('a sample landing out of order is ignored', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    push(b, 1066, at(66));
    push(b, 1033, at(999));
    expect(b.sample(1133, r)?.x).toBeCloseTo(33, 0);
  });

  test('an anchor resolving to null hides the pointer without throwing', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    expect(b.sample(1200, () => null)).toBeNull();
  });

  test('positions re-resolve at sample time, so a fold moves it with the board', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0, 5));
    expect(b.sample(1200, r)?.y).toBe(5);
    expect(b.sample(1200, (a) => ({ x: a.x, y: a.dy + 300 }))?.y).toBe(305);
  });

  test('a batch time ahead of or behind the client clock changes nothing: the clock offset is learned', () => {
    const hour = 3_600_000;
    for (const offset of [hour, -hour]) {
      const b = new PointerBuffer({ smooth: 0 });
      push(b, 1000, at(0), offset);
      push(b, 1066, at(66), offset);
      expect(b.sample(1133 + offset, r)?.x).toBeCloseTo(33, 0);
    }
  });

  test('delivery jitter does not reach the drawn time', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0), 0);
    push(b, 1066, at(66), 40); // late by 40 ms
    push(b, 1132, at(132), 0);
    // The drawn time follows the fastest delivery seen, so 1133 still draws 1033.
    expect(b.sample(1133, r)?.x).toBeCloseTo(33, 0);
  });

  test('the clocks are lined up by the batch time, so a sample older than its batch cannot skew them', () => {
    const b = new PointerBuffer({ smooth: 0 });
    // A pointer at rest for 10 s, sent again to someone who just joined, then moving on.
    b.push(1000, at(0), 11_000, 11_000);
    b.push(11_000, at(66), 11_000, 11_000);
    b.push(11_066, at(132), 11_066, 11_066);
    expect(b.sample(11_133, r)?.x).toBeCloseTo(99, 0); // 11133 - 100 = 11033, half way from 66 to 132
  });

  test('a pointer that has faded in stays at full opacity when a late sample sets the drawn time back', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(0));
    expect(b.sample(1300, r)?.opacity).toBe(1); // faded in at its first sample
    // The next sample took long to come: the drawn moment is 200 ms past the first one when it lands.
    b.push(1300, at(300), 1300);
    let x = 0;
    for (let now = 1300; now <= 1700; now += 16) {
      const p = b.sample(now, r);
      expect(p?.opacity).toBe(1);
      // And it glides on from where it held (1 px/ms, a little faster while catching up), never leaping.
      expect((p?.x ?? 0) - x).toBeLessThan(16 * 1.5);
      x = p?.x ?? 0;
    }
  });

  test('a sample identical to the last one does not restart the idle timer', () => {
    const b = new PointerBuffer({ smooth: 0 });
    push(b, 1000, at(10));
    push(b, 4000, at(10)); // the room re-sending everyone
    const end = b.sample(1000 + 100 + 6000, r);
    expect(end === null || end.opacity === 0).toBe(true);
  });
});

// The real class, drawn every 16 ms; a batch is pushed when the frame clock passes its arrival time.
function run(batches: { at: number; received: number; x: number }[], from: number, to: number) {
  const b = new PointerBuffer();
  const out: ({ x: number; opacity: number } | null)[] = [];
  let k = 0;
  for (let now = from; now <= to; now += 16) {
    while (k < batches.length && (batches[k]?.received ?? Infinity) <= now) {
      const m = batches[k++];
      if (m) b.push(m.at, at(m.x), m.received);
    }
    out.push(b.sample(now, r));
  }
  return out;
}
const steps = (xs: ({ x: number } | null)[]) => xs.slice(1).map((v, i) => (v && xs[i] ? v.x - xs[i].x : 0));

describe('PointerBuffer smoothness', () => {
  test('a late sample after a 500 ms gap with a 500 px move is travelled to, not jumped to', () => {
    const out = run(
      [
        { at: 1000, received: 1000, x: 0 },
        { at: 1500, received: 1500, x: 500 },
      ],
      1000,
      3000,
    );
    expect(Math.max(...steps(out))).toBeLessThanOrEqual(500 * 0.3);
    expect(out[out.length - 1]?.x).toBeCloseTo(500, 0);
  });

  test('a steady 1 px/ms pointer over a path with 100 ms latency spread never jumps, goes back or hides', () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const batches: { at: number; received: number; x: number }[] = [];
    let lastReceived = 0;
    for (let at = 1000; at < 9000; at += 66) {
      lastReceived = Math.max(lastReceived + 1, at + 20 + rnd() * 100);
      batches.push({ at, received: lastReceived, x: at - 1000 });
    }
    const out = run(batches, 1000, 9000);
    const visible = out.findIndex((o) => o && o.opacity === 1);
    const after = out.slice(visible);
    expect(visible).toBeGreaterThanOrEqual(0);
    expect(after.every((o) => o !== null)).toBe(true);
    const st = steps(after);
    expect(Math.max(...st)).toBeLessThan(40);
    expect(Math.min(...st)).toBeGreaterThanOrEqual(0);
  });

  test('a fast outlier followed by steady latency never hides when it expires', () => {
    const batches: { at: number; received: number; x: number }[] = [];
    for (let n = 0; n < 150; n++) {
      const at = 1000 + n * 66;
      batches.push({ at, received: at + (n === 20 ? 0 : 60), x: n * 66 });
    }
    const out = run(batches, 1000, 1000 + 149 * 66 + 60);
    const visible = out.findIndex((o) => o && o.opacity === 1);
    expect(visible).toBeGreaterThanOrEqual(0);
    expect(out.slice(visible).every((o) => o !== null)).toBe(true);
    expect(Math.min(...steps(out.slice(visible)))).toBeGreaterThanOrEqual(0);
  });

  test('a delivery stall longer than the render delay is caught up gradually, not in one leap', () => {
    // A steady 1 px/ms pointer; every 2 s the connection stalls for 250 ms (a busy server or browser), so the batches
    // of that stretch arrive together, after their moment has already been drawn (#43).
    const batches: { at: number; received: number; x: number }[] = [];
    let lastReceived = 0;
    for (let at = 1000; at < 9000; at += 66) {
      const stalledUntil = at % 2000 < 250 ? at - (at % 2000) + 250 : 0;
      lastReceived = Math.max(lastReceived + 1, at + 20, stalledUntil + 20);
      batches.push({ at, received: lastReceived, x: at - 1000 });
    }
    const out = run(batches, 1000, 9500);
    const visible = out.findIndex((o) => o && o.opacity === 1);
    const st = steps(out.slice(visible));
    // A frame is 16 ms, so the path's own step is 16 px; easing and catching up may stretch it, never by much.
    expect(Math.max(...st)).toBeLessThan(16 * 1.5);
    expect(Math.min(...st)).toBeGreaterThanOrEqual(0);
    expect(out[out.length - 1]?.x).toBeCloseTo(batches[batches.length - 1]?.x ?? 0, 0);
  });
  test('a sender held up under load (samples further apart than the delay, each on time) never leaps', () => {
    // As e2e/pointers.spec.ts sees it: the server stamps a batch when it arrives, so a sender that is late spaces the
    // samples out; a spacing past the delay used to hold the pointer and then leap most of the next segment (#43).
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const batches: { at: number; received: number; x: number }[] = [];
    for (let at = 1000; at < 9000; at += 66 + Math.floor(rnd() * 200))
      batches.push({ at, received: at + 20, x: at - 1000 });
    const out = run(batches, 1000, 10_000);
    const visible = out.findIndex((o) => o && o.opacity === 1);
    const st = steps(out.slice(visible));
    expect(Math.max(...st)).toBeLessThan(16 * 1.5);
    expect(Math.min(...st)).toBeGreaterThanOrEqual(0);
  });
});
