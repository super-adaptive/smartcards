import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';
import { boardsInView, SubscriptionTracker, subscriptionRegion } from './subscriptions';

describe('subscriptionRegion', () => {
  const pane = { width: 1000, height: 600 };

  // The viewport shows flow x 0..pane.width/zoom; the region reaches half a pane further on each side.
  for (const zoom of [0.2, 1]) {
    test(`at zoom ${zoom}: a frame one half-pane outside the viewport is in, one beyond is out`, () => {
      const w = pane.width / zoom;
      const h = pane.height / zoom;
      const frames = new Map<Id, Rect>([
        ['inView', { x: 10, y: 10, w: 100, h: 100 }],
        // Ends just inside the region's left edge (half a pane left of the viewport).
        ['leftNear', { x: -w / 2 - 99, y: 0, w: 100, h: 100 }],
        // Starts just inside the region's bottom edge.
        ['belowNear', { x: 0, y: h + h / 2 - 1, w: 100, h: 100 }],
        ['rightFar', { x: w + w / 2 + 1, y: 0, w: 100, h: 100 }],
        ['aboveFar', { x: 0, y: -h / 2 - 101, w: 100, h: 100 }],
      ]);
      const ids = subscriptionRegion({ x: 0, y: 0, zoom }, pane, frames);
      expect(ids.sort()).toEqual(['belowNear', 'inView', 'leftNear']);
    });
  }

  test('follows a panned viewport', () => {
    const frames = new Map<Id, Rect>([['b', { x: 5000, y: 0, w: 100, h: 100 }]]);
    expect(subscriptionRegion({ x: 0, y: 0, zoom: 1 }, pane, frames)).toEqual([]);
    // Panned so that flow x 5000 is at the screen's left edge.
    expect(subscriptionRegion({ x: -5000, y: 0, zoom: 1 }, pane, frames)).toEqual(['b']);
  });
});

describe('SubscriptionTracker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function tracker() {
    const subscribed: Id[][] = [];
    const unsubscribed: Id[][] = [];
    const t = new SubscriptionTracker({
      subscribe: (ids) => subscribed.push(ids),
      unsubscribe: (ids) => unsubscribed.push(ids),
    });
    return { t, subscribed, unsubscribed };
  }

  test('subscribes each board of the region once', () => {
    const { t, subscribed } = tracker();
    t.setRegion(['a', 'b']);
    t.setRegion(['a', 'b']);
    t.setRegion(['b', 'a']);
    expect(subscribed).toEqual([['a', 'b']]);
    expect(t.subscribed().sort()).toEqual(['a', 'b']);
  });

  test('a board that left the region is unsubscribed 10 s later, not before', () => {
    const { t, unsubscribed } = tracker();
    t.setRegion(['a', 'b']);
    t.setRegion(['a']);
    vi.advanceTimersByTime(9_999);
    expect(unsubscribed).toEqual([]);
    expect(t.subscribed().sort()).toEqual(['a', 'b']);
    vi.advanceTimersByTime(1);
    expect(unsubscribed).toEqual([['b']]);
    expect(t.subscribed()).toEqual(['a']);
  });

  test('a board coming back within 10 s cancels its unsubscribe and sends nothing', () => {
    const { t, subscribed, unsubscribed } = tracker();
    t.setRegion(['a', 'b']);
    t.setRegion(['a']);
    vi.advanceTimersByTime(5_000);
    t.setRegion(['a', 'b']);
    vi.advanceTimersByTime(60_000);
    expect(unsubscribed).toEqual([]);
    expect(subscribed).toEqual([['a', 'b']]);
  });

  test('a board leaving again restarts its 10 s', () => {
    const { t, unsubscribed } = tracker();
    t.setRegion(['a', 'b']);
    t.setRegion(['a']);
    vi.advanceTimersByTime(5_000);
    t.setRegion(['a', 'b']);
    t.setRegion(['a']);
    vi.advanceTimersByTime(9_999);
    expect(unsubscribed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(unsubscribed).toEqual([['b']]);
  });

  test('never holds more than max: boards waiting out their linger go first, before the new ones are subscribed', () => {
    const calls: string[] = [];
    const t = new SubscriptionTracker({
      subscribe: (ids) => calls.push(`+${ids.join(',')}`),
      unsubscribe: (ids) => calls.push(`-${ids.join(',')}`),
      max: 3,
    });
    t.setRegion(['a', 'b']);
    t.setRegion(['c']); // a and b linger
    vi.advanceTimersByTime(1_000);
    t.setRegion(['d']); // c lingers too: four held, one over
    expect(calls).toEqual(['+a,b', '+c', '-a', '+d']);
    expect(t.subscribed().sort()).toEqual(['b', 'c', 'd']);
    // b's linger runs on without a; it ends as before.
    vi.advanceTimersByTime(9_000);
    expect(calls.at(-1)).toBe('-b');
    expect(vi.getTimerCount()).toBe(1);
  });

  test('dispose stops every pending unsubscribe', () => {
    const { t, unsubscribed } = tracker();
    t.setRegion(['a', 'b']);
    t.setRegion([]);
    t.dispose();
    vi.advanceTimersByTime(60_000);
    expect(unsubscribed).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test('a board with a card open stays in view wherever the view went; the others follow the region', () => {
  const frames = new Map([
    ['near', { x: 0, y: 0, w: 1000, h: 600 }],
    ['far', { x: 50_000, y: 0, w: 1000, h: 600 }],
    ['open', { x: 90_000, y: 0, w: 1000, h: 600 }],
  ]);
  const vp = { x: 0, y: 0, zoom: 1 };
  const pane = { width: 1200, height: 800 };
  expect(boardsInView(vp, pane, frames, [])).toEqual(['near']);
  expect(boardsInView(vp, pane, frames, ['open'])).toEqual(['near', 'open']);
  expect(boardsInView(vp, pane, frames, ['near'])).toEqual(['near']);
});

test('at most 64 boards: those with a card open first, then the nearest to the view centre', () => {
  // 80 boards in a row, 100 apart; the view is centred on board 40, zoomed out so that all of them are in the region.
  const frames = new Map<Id, Rect>(
    Array.from({ length: 80 }, (_, i) => [`b${i}`, { x: i * 100, y: 0, w: 80, h: 80 }] as [Id, Rect]),
  );
  const pane = { width: 1000, height: 600 };
  const zoom = 0.1;
  const vp = { x: pane.width / 2 - 4040 * zoom, y: pane.height / 2 - 40 * zoom, zoom };
  expect(subscriptionRegion(vp, pane, frames)).toHaveLength(80);
  const ids = boardsInView(vp, pane, frames, ['b79', 'b0']);
  expect(ids).toHaveLength(64);
  expect(ids.slice(0, 2)).toEqual(['b79', 'b0']);
  // The other 62: b40, then the 61 nearest it (30 on each side, and one more 31 away).
  const rest = ids.slice(2).map((id) => Number(id.slice(1)));
  expect(rest[0]).toBe(40);
  expect(Math.max(...rest.map((i) => Math.abs(i - 40)))).toBe(31);
  expect(new Set(ids).size).toBe(64);
  // Under the cap nothing changes.
  expect(boardsInView(vp, pane, new Map([...frames].slice(0, 5)), ['b3'])).toEqual(['b0', 'b1', 'b2', 'b3', 'b4']);
});

describe('boardsInView with clone owners', () => {
  const pane = { width: 1200, height: 800 };
  const vp = { x: 0, y: 0, zoom: 1 };
  const frames = new Map<Id, Rect>([
    ['host', { x: 0, y: 0, w: 1000, h: 600 }],
    ['owner', { x: 50_000, y: 0, w: 1000, h: 600 }],
    ['unrelated', { x: 90_000, y: 0, w: 1000, h: 600 }],
  ]);
  const ownersOf = (ids: readonly Id[]) => (ids.includes('host') ? ['owner'] : []);

  test('the owners of the clones in the region are subscribed after the region', () => {
    expect(boardsInView(vp, pane, frames, [], undefined, ownersOf)).toEqual(['host', 'owner']);
    expect(boardsInView(vp, pane, frames, ['unrelated'], undefined, ownersOf)).toEqual(['host', 'owner', 'unrelated']);
    // No clones in the region: nothing added.
    expect(boardsInView({ x: -50_000, y: 0, zoom: 1 }, pane, frames, [], undefined, ownersOf)).toEqual(['owner']);
  });

  test('within the cap the region comes before its owners', () => {
    const many = new Map<Id, Rect>(
      Array.from({ length: 5 }, (_, i) => [`b${i}`, { x: i * 100, y: 0, w: 80, h: 80 }] as [Id, Rect]),
    );
    many.set('far-owner', { x: 90_000, y: 0, w: 80, h: 80 });
    const ids = boardsInView(vp, pane, many, [], 3, (ids) => (ids.length ? ['far-owner'] : []));
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain('far-owner');
    expect(boardsInView(vp, pane, many, ['far-owner'], 3, () => [])[0]).toBe('far-owner');
  });
});

describe('SubscriptionTracker onChange (roll-ups: which boards are subscribed)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function seen(max?: number) {
    const sets: Id[][] = [];
    const t = new SubscriptionTracker({
      subscribe: () => {},
      unsubscribe: () => {},
      onChange: (current) => sets.push([...current].sort()),
      max,
    });
    return { t, sets };
  }

  test('is told the current set when it changes, lingering boards included, and only then', () => {
    const { t, sets } = seen();
    t.setRegion(['a', 'b']);
    t.setRegion(['a', 'b']); // no change
    expect(sets).toEqual([['a', 'b']]);
    t.setRegion(['a']); // b lingers: still held
    expect(sets).toEqual([['a', 'b']]);
    vi.advanceTimersByTime(10_000);
    expect(sets).toEqual([['a', 'b'], ['a']]);
  });

  test('is told when a lingering board is let go early to stay within max', () => {
    const { t, sets } = seen(3);
    t.setRegion(['a', 'b']);
    t.setRegion(['c']);
    t.setRegion(['d']);
    expect(sets.at(-1)).toEqual(['b', 'c', 'd']);
  });

  test('a board coming back within its linger changes nothing', () => {
    const { t, sets } = seen();
    t.setRegion(['a', 'b']);
    t.setRegion(['a']);
    t.setRegion(['a', 'b']);
    expect(sets).toEqual([['a', 'b']]);
  });
});
