import { describe, expect, it } from 'vitest';
import type { Rect } from '../../shared/layout';
import { areaTileRect, pushApart, shrinkApart } from './geometry';

describe('pushApart', () => {
  const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
  const clear = (a: Rect, b: Rect, gap: number) =>
    a.x + a.w + gap <= b.x + 1e-6 ||
    b.x + b.w + gap <= a.x + 1e-6 ||
    a.y + a.h + gap <= b.y + 1e-6 ||
    b.y + b.h + gap <= a.y + 1e-6;

  it('never changes a size, never moves a fixed tile, and leaves the gap', () => {
    const fixed = r(0, 0, 100, 100);
    const out = pushApart(
      [
        { id: 'f', rect: fixed, fixed: true },
        { id: 'a', rect: r(80, 10, 100, 60), fixed: false },
      ],
      5,
    );
    expect(out.get('f')).toEqual(fixed);
    expect(out.get('a')).toEqual(r(105, 10, 100, 60));
  });

  it("counts a tile's band above it: a tile above an area clears its title", () => {
    const out = pushApart(
      [
        { id: 'area', rect: r(0, 100, 100, 100), fixed: true, top: 30 },
        { id: 'b', rect: r(0, 0, 100, 90), fixed: false },
      ],
      0,
    );
    expect(out.get('b')).toEqual(r(0, -20, 100, 90));
  });

  it('settles a crowd with no overlap left, the same way every time', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({
      id: `t${i}`,
      rect: r((i % 3) * 40, Math.floor(i / 3) * 30, 100, 75),
      fixed: false,
    }));
    const out = pushApart(items, 4);
    const rects = [...out.values()];
    rects.forEach((a, i) => {
      for (const b of rects.slice(i + 1)) expect(clear(a, b, 4)).toBe(true);
    });
    expect([...pushApart(items, 4)]).toEqual([...out]);
  });
});

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
const centre = (a: Rect) => [a.x + a.w / 2, a.y + a.h / 2];

describe('areaTileRect', () => {
  it('is 4:3, keeps the area and the centre', () => {
    const t = areaTileRect(r(0, 0, 1200, 300));
    expect(t.w / t.h).toBeCloseTo(4 / 3);
    expect(t.w * t.h).toBeCloseTo(360000);
    expect(centre(t)[0]).toBeCloseTo(600);
    expect(centre(t)[1]).toBeCloseTo(150);
  });
});

describe('shrinkApart', () => {
  it('shrinks two overlapping rects by the same factor about their centres until they clear', () => {
    const a = r(0, 0, 100, 100);
    const b = r(80, 0, 100, 100);
    const out = shrinkApart([
      { id: 'a', rect: a, fixed: false },
      { id: 'b', rect: b, fixed: false },
    ]);
    const ra = out.get('a') as Rect;
    const rb = out.get('b') as Rect;
    expect(overlaps(ra, rb)).toBe(false);
    expect(centre(ra)).toEqual(centre(a));
    expect(centre(rb)).toEqual(centre(b));
    expect(ra.w / a.w).toBeCloseTo(rb.w / b.w);
    expect(ra.w).toBeLessThan(100);
  });

  it('returns a rect that overlaps nothing unchanged', () => {
    const c = r(1000, 0, 50, 50);
    const out = shrinkApart([
      { id: 'a', rect: r(0, 0, 100, 100), fixed: false },
      { id: 'b', rect: r(80, 0, 100, 100), fixed: false },
      { id: 'c', rect: c, fixed: false },
    ]);
    expect(out.get('c')).toEqual(c);
  });

  it('never changes a fixed rect; the shrinkable one clears it by shrinking only', () => {
    const fixed = r(80, 0, 100, 100);
    const a = r(0, 0, 100, 100);
    const out = shrinkApart([
      { id: 'a', rect: a, fixed: false },
      { id: 'f', rect: fixed, fixed: true },
    ]);
    expect(out.get('f')).toEqual(fixed);
    const ra = out.get('a') as Rect;
    expect(overlaps(ra, fixed)).toBe(false);
    expect(centre(ra)).toEqual(centre(a));
  });

  it('stops at the minimum scale when the centres coincide', () => {
    const out = shrinkApart([
      { id: 'a', rect: r(0, 0, 100, 100), fixed: false },
      { id: 'b', rect: r(0, 0, 100, 100), fixed: false },
    ]);
    expect((out.get('a') as Rect).w).toBeCloseTo(50);
    expect((out.get('b') as Rect).w).toBeCloseTo(50);
  });

  it('keeps the band above a tile (its title) clear of the tile above it', () => {
    // Stacked: b's rect clears a's, but b's title band (40 above b) runs into a.
    const a = r(0, 0, 100, 100);
    const b = r(0, 120, 100, 100);
    const out = shrinkApart([
      { id: 'a', rect: a, fixed: false, top: 40 },
      { id: 'b', rect: b, fixed: false, top: 40 },
    ]);
    const ra = out.get('a') as Rect;
    const rb = out.get('b') as Rect;
    expect(ra.y + ra.h).toBeLessThanOrEqual(rb.y - 40 + 1e-6);
    expect(centre(ra)).toEqual(centre(a));
    expect(centre(rb)).toEqual(centre(b));
  });

  it('keeps a title band clear of a fixed tile above it, and a fixed tile below needs no band', () => {
    const fixed = r(0, 0, 100, 100);
    const below = r(0, 110, 100, 100);
    const out = shrinkApart([
      { id: 'f', rect: fixed, fixed: true },
      { id: 'b', rect: below, fixed: false, top: 30 },
    ]);
    const rb = out.get('b') as Rect;
    expect(rb.y - 30).toBeGreaterThanOrEqual(100 - 1e-6);
    // A tile above a fixed one: the fixed tile has no band, so touching is enough.
    const above = r(0, 0, 100, 100);
    const out2 = shrinkApart([
      { id: 'a', rect: above, fixed: false, top: 30 },
      { id: 'f', rect: r(0, 100, 100, 100), fixed: true },
    ]);
    expect(out2.get('a')).toEqual(above);
  });

  it('is deterministic', () => {
    const items = [
      { id: 'a', rect: r(0, 0, 100, 100), fixed: false },
      { id: 'b', rect: r(60, 20, 100, 100), fixed: false },
      { id: 'c', rect: r(30, 70, 100, 100), fixed: true },
    ];
    expect([...shrinkApart(items)]).toEqual([...shrinkApart(items)]);
  });
});
