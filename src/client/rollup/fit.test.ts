import { describe, expect, it } from 'vitest';
import {
  AREA_LAYOUTS,
  type AreaFitContent,
  areaLayoutSize,
  areaRowChoices,
  BOARD_LAYOUTS,
  type BoardFitContent,
  barFit,
  boardLayoutSize,
  MIN_W,
  pickAreaLayout,
  pickBoardLayout,
  ROW_PX,
  ROW_TEXT,
  STORY_LAYOUTS,
} from './fit';

const WIDTHS = Array.from({ length: 57 }, (_, i) => 40 + i * 10);
const HEIGHTS = Array.from({ length: 68 }, (_, i) => 30 + i * 10);
const boxes = WIDTHS.flatMap((w) => HEIGHTS.map((h) => ({ w, h })));

const solo: AreaFitContent = { boards: 1, storyMaps: 0, linkRows: 0, solo: true };
const mixed: AreaFitContent = { boards: 2, storyMaps: 1, linkRows: 4, solo: false };
const crowd: AreaFitContent = { boards: 15, storyMaps: 0, linkRows: 6, solo: false };
const areaContents = [solo, mixed, crowd];
const boardContents: BoardFitContent[] = [
  { loaded: true, story: false, topGoals: 2, statuses: 5, externalRows: 3, internalRows: 2 },
  { loaded: true, story: true, topGoals: 0, statuses: 0, externalRows: 0, internalRows: 0 },
  { loaded: false, story: false, topGoals: 0, statuses: 0, externalRows: 0, internalRows: 0 },
];

/** The layouts the picker may choose, richest first (a full-links layout with no links equals full). */
const candidates = (c: AreaFitContent) => AREA_LAYOUTS.filter((l) => l !== 'full-links' || c.linkRows > 0);
const fits = (s: { w: number; h: number }, b: { w: number; h: number }) => s.w <= b.w && s.h <= b.h;

describe('pickAreaLayout', () => {
  it('picks a layout that fits, and no richer one fits at any row count', () => {
    for (const c of areaContents)
      for (const box of boxes) {
        const { layout, rows } = pickAreaLayout(c, box);
        expect(fits(areaLayoutSize(layout, c, rows), box)).toBe(true);
        const richer = candidates(c).slice(0, candidates(c).indexOf(layout));
        for (const r of richer)
          for (const n of areaRowChoices(r, c)) expect(fits(areaLayoutSize(r, c, n), box)).toBe(false);
      }
  });

  it('picks every layout somewhere, and the bar for a 1 px box', () => {
    const seen = new Set<string>();
    for (const c of areaContents) for (const box of boxes) seen.add(pickAreaLayout(c, box).layout);
    expect([...seen].sort()).toEqual([...AREA_LAYOUTS].sort());
    for (const c of areaContents) expect(pickAreaLayout(c, { w: 1, h: 1 }).layout).toBe('bar');
  });

  it('cuts full and line to at least three rows, and never cuts short or bars', () => {
    const c = crowd;
    for (const box of boxes) {
      const { layout, rows } = pickAreaLayout(c, box);
      if (layout === 'full' || layout === 'line') expect(rows).toBeGreaterThanOrEqual(3);
      if (layout === 'short' || layout === 'bars') expect(rows).toBe(c.boards);
      if (layout === 'full-links') expect(rows).toBe(c.boards);
    }
  });

  it('falls to total or bar when neither 3 rows (full or line) nor every bar fit', () => {
    const c = crowd;
    const tooSmall = (b: { w: number; h: number }) =>
      !fits(areaLayoutSize('full', c, 3), b) &&
      !fits(areaLayoutSize('line', c, 3), b) &&
      !fits(areaLayoutSize('bars', c, c.boards), b);
    const picks = boxes.filter(tooSmall).map((b) => pickAreaLayout(c, b).layout);
    expect(picks.length).toBeGreaterThan(0);
    for (const l of picks) expect(['total', 'bar']).toContain(l);
  });

  it('shows story maps only in the two richest layouts', () => {
    const c = mixed;
    expect(areaLayoutSize('full', c, 3).h).toBeGreaterThan(areaLayoutSize('full', c, 2).h);
    expect(areaLayoutSize('line', c, 2).h).toBe(areaLayoutSize('line', { ...c, storyMaps: 0 }, 2).h);
  });
});

describe('pickBoardLayout', () => {
  it('picks a layout that fits, and no richer one fits', () => {
    for (const c of boardContents)
      for (const box of boxes) {
        const picked = pickBoardLayout(c, box);
        expect(fits(boardLayoutSize(picked, c), box)).toBe(true);
        const order: readonly string[] = !c.loaded ? ['not-loaded'] : c.story ? STORY_LAYOUTS : BOARD_LAYOUTS;
        // 'bar' is the fallback of the story and not-loaded orders: everything in them is richer.
        const at = order.indexOf(picked);
        const richer = order.slice(0, at < 0 ? order.length : at);
        for (const r of richer)
          expect(fits(boardLayoutSize(r as Parameters<typeof boardLayoutSize>[0], c), box)).toBe(false);
      }
  });

  it('picks every board layout somewhere, and the bar for a 1 px box', () => {
    const seen = new Set<string>();
    for (const c of boardContents) for (const box of boxes) seen.add(pickBoardLayout(c, box));
    for (const l of [...BOARD_LAYOUTS, ...STORY_LAYOUTS, 'not-loaded']) expect(seen.has(l)).toBe(true);
    for (const c of boardContents) expect(pickBoardLayout(c, { w: 1, h: 1 })).toBe('bar');
  });
});

describe('barFit', () => {
  it('is the bar layout as measured when the box holds it', () => {
    expect(barFit({ w: MIN_W.bar, h: 2 * ROW_PX.pad + ROW_PX.bar })).toEqual({ pad: ROW_PX.pad, bar: ROW_PX.bar });
    expect(barFit({ w: 400, h: 300 })).toEqual({ pad: ROW_PX.pad, bar: ROW_PX.bar });
  });

  it('gives way, the padding first, so the bar fits a box smaller than it measured', () => {
    for (let w = 0; w <= 40; w += 0.5)
      for (let h = 0; h <= 30; h += 0.25) {
        const { pad, bar } = barFit({ w, h });
        expect(pad).toBeGreaterThanOrEqual(0);
        expect(bar).toBeGreaterThanOrEqual(0);
        expect(2 * pad + bar).toBeLessThanOrEqual(h + 1e-9);
        expect(2 * pad).toBeLessThanOrEqual(w / 2);
        if (h >= ROW_PX.bar) expect(bar).toBe(ROW_PX.bar);
      }
  });
});

describe('ROW_PX', () => {
  it('holds the text of every text row with 1 px to spare', () => {
    for (const [row, { fontPx, lineHeight }] of Object.entries(ROW_TEXT))
      expect(fontPx * lineHeight, row).toBeLessThanOrEqual(ROW_PX[row as keyof typeof ROW_TEXT] - 1);
  });
});

describe('the line layout at its least width', () => {
  // Widths measured in Chromium with the app's font stack (system-ui), rounded up, screen px.
  const W = { pctDone: 82, pill3: 83, blocked3: 79, pct: 37, nameStub: 31, gap: 6 };
  const inner = MIN_W.line - 2 * ROW_PX.pad;

  it('holds the header worst case: "100% done" and a three-digit pill, the not-live count given way', () => {
    // % done, the spacer, the not-live count (truncated to nothing) and the pill: three gaps.
    expect(W.pctDone + W.pill3 + 3 * W.gap).toBeLessThanOrEqual(inner);
  });

  it('gives every layout that shares the area header room for its worst case', () => {
    for (const layout of ['full-links', 'full', 'line'] as const)
      expect(W.pctDone + W.pill3 + 3 * W.gap, layout).toBeLessThanOrEqual(MIN_W[layout] - 2 * ROW_PX.pad);
  });

  it('holds a row worst case: a name, "123 blocked" and "100%"', () => {
    expect(W.nameStub + W.blocked3 + W.pct + 2 * W.gap).toBeLessThanOrEqual(inner);
  });
});
