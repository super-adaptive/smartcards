import { describe, expect, test } from 'vitest';
import { burndownBars, MAX_DAYS } from './burndown';
import type { Burnup, BurnupPoint } from './burnup';

const DAY = 24 * 3600 * 1000;
const T0 = Date.parse('2026-10-01T00:00:00.000Z');
const at = (day: number, hour = 12) => new Date(T0 + day * DAY + hour * 3600 * 1000).toISOString();
const dayOf = (day: number) => at(day).slice(0, 10);
const p = (day: number, scope: number, remaining: number, hour = 12): BurnupPoint => ({
  at: at(day, hour),
  scope,
  remaining,
});

/** A burn-up as the server sends it: the counts now are the last point's. */
function burnupOf(points: BurnupPoint[], now: string, weeks = 4): Burnup {
  const last = points.at(-1);
  const scope = last?.scope ?? 0;
  const remaining = last?.remaining ?? 0;
  return {
    valueCardId: 'v1',
    title: 'Goal',
    laneId: 'lane-a',
    now,
    weeks,
    scope,
    done: scope - remaining,
    remaining,
    points,
    weekly: [],
    velocity: 0,
    added: 0,
    removed: 0,
    estimate: null,
  };
}

describe('burndownBars', () => {
  test('bars per UTC day, carried over, today from now', () => {
    const r = burndownBars(burnupOf([p(0, 4, 4, 9), p(0, 5, 5, 15), p(2, 5, 4, 10)], at(3)));
    expect(r.original).toBe(5);
    expect(r.days).toEqual([
      { day: dayOf(0), top: 5, bottom: 0 },
      { day: dayOf(1), top: 5, bottom: 0 },
      { day: dayOf(2), top: 4, bottom: 0 },
      { day: dayOf(3), top: 4, bottom: 0 },
    ]);
  });

  test('added cards sink the bottom, dropped ones lift it', () => {
    const r = burndownBars(burnupOf([p(0, 5, 5), p(1, 7, 7), p(2, 6, 6)], at(2)));
    expect(r.days.map((d) => d.bottom)).toEqual([0, -2, -1]);
    expect(r.days.map((d) => d.top)).toEqual([5, 5, 5]);
    expect(r.added).toBe(1);
  });

  test('a reopened card raises the top', () => {
    const r = burndownBars(burnupOf([p(0, 3, 3), p(1, 3, 2), p(2, 3, 3)], at(2)));
    expect(r.days.map((d) => d.top)).toEqual([3, 2, 3]);
  });

  test('converging lines give the crossing day', () => {
    const r = burndownBars(
      burnupOf(
        [0, 1, 2, 3, 4].map((d) => p(d, 10, 10 - d)),
        at(4),
      ),
    );
    expect(r.status).toBe('estimate');
    expect(r.top!.slope).toBeCloseTo(-1);
    expect(r.top!.intercept).toBeCloseTo(10);
    expect(r.bottom!.slope).toBeCloseTo(0);
    expect(r.estimate).toBe(dayOf(10));
  });

  test('nothing done in the window is stalled, not "scope grows as fast"', () => {
    const r = burndownBars(burnupOf([p(0, 5, 5)], at(2)));
    expect(r.days).toHaveLength(3);
    expect(r.status).toBe('stalled');
    expect(r.fitDays).toBe(3);
    expect(r.estimate).toBeNull();
    expect(r.top).not.toBeNull();
    expect(r.bottom).not.toBeNull();
  });

  test('scope growing as fast as work is done never converges', () => {
    const r = burndownBars(burnupOf([p(0, 10, 10), p(1, 11, 10), p(2, 12, 10)], at(2)));
    expect(r.days.map((d) => [d.top, d.bottom])).toEqual([
      [10, 0],
      [9, -1],
      [8, -2],
    ]);
    expect(r.status).toBe('no-end');
  });

  test('one day of history is too short for lines', () => {
    const r = burndownBars(burnupOf([p(0, 2, 2, 9), p(0, 3, 3, 10)], at(0, 15)));
    expect(r.days).toHaveLength(1);
    expect(r.status).toBe('too-short');
    expect(r.top).toBeNull();
    expect(r.estimate).toBeNull();
  });

  test('the fit uses only the last weeks', () => {
    const r = burndownBars(burnupOf([p(0, 10, 10), p(1, 10, 5)], at(22), 1));
    expect(r.days).toHaveLength(23);
    expect(r.status).toBe('stalled');
    expect(r.fitDays).toBe(7);
  });

  test('a crossing in the past while work remains is today', () => {
    const r = burndownBars(burnupOf([p(0, 100, 100), p(1, 100, 1)], at(5)));
    expect(r.status).toBe('estimate');
    expect(r.estimate).toBe(dayOf(5));
  });

  test('nothing left is all done', () => {
    const r = burndownBars(burnupOf([p(0, 2, 2), p(1, 2, 0)], at(1)));
    expect(r.status).toBe('done');
    expect(r.estimate).toBeNull();
    expect(r.remaining).toBe(0);
  });

  test('no points: no bars', () => {
    const r = burndownBars(burnupOf([], at(1)));
    expect(r).toMatchObject({ status: 'empty', days: [], top: null, bottom: null, estimate: null });
  });

  test(`only the last ${MAX_DAYS} days, lines relative to the first one shown, the baseline kept`, () => {
    const points = Array.from({ length: 90 }, (_, d) => p(d, 90, 90 - d));
    const r = burndownBars(burnupOf(points, at(89)));
    expect(r.days).toHaveLength(MAX_DAYS);
    expect(r.days[0]).toEqual({ day: dayOf(30), top: 60, bottom: 0 });
    expect(r.original).toBe(90);
    expect(r.top!.intercept).toBeCloseTo(60);
    expect(r.estimate).toBe(dayOf(90));
  });

  test('added is net: a dropped card lifts the bottom above zero', () => {
    const r = burndownBars(burnupOf([p(0, 5, 5), p(1, 4, 4)], at(1)));
    expect(r.added).toBe(-1);
    expect(r.days.at(-1)).toEqual({ day: dayOf(1), top: 5, bottom: 1 });
  });

  test('nearly parallel lines crossing more than a year out are no end, not a date', () => {
    // One card done a day, and one added on every day but one: the lines meet years from now.
    const points: BurnupPoint[] = [p(0, 100, 100)];
    for (let d = 1; d < 28; d++) {
      const scope = 100 + d - (d > 14 ? 1 : 0);
      points.push(p(d, scope, scope - d));
    }
    const r = burndownBars(burnupOf(points, at(27)));
    expect(r.status).toBe('no-end');
    expect(r.estimate).toBeNull();
  });
});
