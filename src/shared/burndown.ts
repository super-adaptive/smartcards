/**
 * The burn-down in bars (burn-down bars design): a goal's or a lane's history, one bar per UTC day, derived from its
 * burn-up series. A bar's top is the original plan (the scope at the end of day one) minus the cards done; its bottom is
 * the original plan minus the scope, so cards added push it below zero and cards dropped pull it back up. A
 * least-squares line through the tops and one through the bottoms, over the widget's weeks, cross where everything is
 * projected to be done.
 */
import type { Burnup } from './burnup';

export interface BurndownDay {
  /** YYYY-MM-DD, UTC. */
  day: string;
  top: number;
  bottom: number;
}

/** value(x) = intercept + slope · x, with x in days since the first day returned. */
export interface TrendLine {
  slope: number;
  intercept: number;
}

/**
 * `done`: nothing remains. `estimate`: the lines cross at `estimate`. `stalled`: the top did not fall over the days fitted
 * (nothing done). `no-end`: work is done, but the lines never meet, or only more than `HORIZON_DAYS` from today.
 * `too-short`: fewer than two days to fit. `empty`: nothing was ever in scope.
 */
export type BurndownStatus = 'done' | 'estimate' | 'stalled' | 'no-end' | 'too-short' | 'empty';

export interface BurndownBars {
  /** At most `MAX_DAYS`, oldest first. */
  days: BurndownDay[];
  /** The scope at the end of day one. */
  original: number;
  /** Net cards added since day one (scope now minus `original`); negative when more were dropped. */
  added: number;
  remaining: number;
  /** How many days the lines were fitted over (0 when there are no lines). */
  fitDays: number;
  /** Present when the status is `estimate`, `stalled` or `no-end`. */
  top: TrendLine | null;
  bottom: TrendLine | null;
  status: BurndownStatus;
  /** YYYY-MM-DD, never before today; only with status `estimate`. */
  estimate: string | null;
}

export const MAX_DAYS = 60;
/** A crossing further out than this is no end: a date years away would read as next month (the day has no year). */
export const HORIZON_DAYS = 365;

const DAY = 24 * 3600 * 1000;
const EPSILON = 1e-9;
const dayStart = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00.000Z`);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Ordinary least squares through (x, y); x has at least two distinct values. */
function leastSquares(xs: number[], ys: number[]): TrendLine {
  const n = xs.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx };
}

export function burndownBars(b: Burnup): BurndownBars {
  const empty: BurndownBars = {
    days: [],
    original: 0,
    added: 0,
    remaining: b.remaining,
    fitDays: 0,
    top: null,
    bottom: null,
    status: 'empty',
    estimate: null,
  };
  if (b.points.length === 0) return empty;

  // The state at the end of each day that had a change: the last point of that day wins.
  const ends = new Map<number, { scope: number; done: number }>();
  for (const pt of b.points) ends.set(dayStart(pt.at), { scope: pt.scope, done: pt.scope - pt.remaining });
  const first = dayStart(b.points[0]!.at);
  const today = dayStart(b.now);
  ends.set(today, { scope: b.scope, done: b.done });
  const original = ends.get(first)!.scope;

  const all: BurndownDay[] = [];
  let state = ends.get(first)!;
  for (let t = first; t <= today; t += DAY) {
    state = ends.get(t) ?? state;
    all.push({ day: isoDay(t), top: original - state.done, bottom: original - state.scope });
  }
  const days = all.slice(-MAX_DAYS);
  const shift = all.length - days.length;
  const base = { ...empty, days, original, added: b.scope - original, remaining: b.remaining };
  if (b.remaining === 0) return { ...base, status: 'done' };

  // Fit on true day indexes over the last weeks, then express the lines from the first day shown.
  const last = all.length - 1;
  const from = Math.max(0, last - b.weeks * 7 + 1);
  if (last - from < 1) return { ...base, status: 'too-short' };
  const xs = all.slice(from).map((_, i) => from + i - shift);
  const top = leastSquares(
    xs,
    all.slice(from).map((d) => d.top),
  );
  const bottom = leastSquares(
    xs,
    all.slice(from).map((d) => d.bottom),
  );
  const lines = { ...base, top, bottom, fitDays: xs.length };
  if (top.slope > -EPSILON) return { ...lines, status: 'stalled' };
  const closing = top.slope - bottom.slope;
  if (closing > -EPSILON) return { ...lines, status: 'no-end' };
  const x = (bottom.intercept - top.intercept) / closing;
  const at = Math.max(today, dayStart(days[0]!.day) + Math.ceil(x - EPSILON) * DAY);
  if (!Number.isFinite(at) || at > today + HORIZON_DAYS * DAY) return { ...lines, status: 'no-end' };
  return { ...lines, status: 'estimate', estimate: isoDay(at) };
}
