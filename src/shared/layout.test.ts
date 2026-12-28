import { describe, expect, test } from 'vitest';
import {
  boardFrameSize,
  boardOrigin,
  COLUMN_HEAD_H,
  collapsedLaneHeight,
  FRAME_MARGIN,
  FRAME_TITLE_H,
  layoutProblems,
  MAX_LAYOUT_PROBLEMS,
  newLayoutProblems,
  rectsOverlap,
} from './layout';
import { cardFixture, makeBoard } from './testing';
import type { Board } from './types';

const noColumns = () => ({ ...makeBoard(), zones: [] });
const oneColumn = () => ({ ...makeBoard(), zones: [{ id: 'z', name: 'Z', x: 0, width: 600 }] });

describe('board frames', () => {
  test('boardFrameSize wraps the lanes with margin and title bar', () => {
    expect(FRAME_MARGIN).toBe(48);
    expect(FRAME_TITLE_H).toBe(56);
    const base = { width: 48 + 260 + 1400 + 48, height: 56 + 480 + 48 };
    expect(boardFrameSize(noColumns(), new Set())).toEqual(base);
    expect(boardFrameSize(oneColumn(), new Set())).toEqual({ ...base, height: base.height + COLUMN_HEAD_H });
    expect(boardFrameSize(noColumns(), new Set(['lane-b'])).height).toBe(56 + 240 + collapsedLaneHeight(0) + 48);
  });

  test('boardOrigin is below the title bar and column header row', () => {
    expect(boardOrigin({ x: 100, y: 200 }, noColumns())).toEqual({ x: 148, y: 256 });
    expect(boardOrigin({ x: 100, y: 200 }, oneColumn())).toEqual({ x: 148, y: 300 });
  });

  test('rectsOverlap ignores shared edges', () => {
    expect(rectsOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBe(false);
    expect(rectsOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 9, y: 9, w: 10, h: 10 })).toBe(true);
  });
});

describe('layout problems (#47)', () => {
  /** Lanes of 240, columns must 0–900 and nice 900–1400, content 1400; one card in each column, all fitting. */
  const clean = (): Board => ({
    ...makeBoard(),
    layout: { headerWidth: 260, contentWidth: 1400 },
    cards: [
      cardFixture({ id: 'a', title: 'Alpha', zoneId: 'must', x: 20, y: 20 }),
      cardFixture({ id: 'b', title: 'Beta', zoneId: 'nice', x: 920, y: 20 }),
    ],
  });
  const kinds = (b: Board) => layoutProblems(b).map((p) => [p.kind, p.cardId, p.otherCardId, p.laneId, p.zoneId]);

  test('a clean board has none', () => {
    expect(layoutProblems(clean())).toEqual([]);
  });

  test('a card past its lane bottom or the content edge is cut off', () => {
    const b = clean();
    b.cards[0]!.y = 200;
    expect(kinds(b)).toEqual([['cutOff', 'a', undefined, 'lane-a', undefined]]);
    expect(layoutProblems(b)[0]!.message).toBe('card a ("Alpha") is cut off: bottom 330 > lane "Lane A" height 240');
    const wide = clean();
    wide.cards[1]!.x = 1250;
    expect(kinds(wide)).toEqual([['cutOff', 'b', undefined, 'lane-a', undefined]]);
    expect(layoutProblems(wide)[0]!.message).toContain('right edge 1450 > content width 1400');
  });

  test('columns past the content width overflow', () => {
    const b = clean();
    b.zones = [...b.zones, { id: 'later', name: 'Later', x: 1400, width: 400 }];
    expect(kinds(b)).toEqual([['columnsOverflow', undefined, undefined, undefined, undefined]]);
    expect(layoutProblems(b)[0]!.message).toBe('columns need contentWidth 1800, layout has 1400');
  });

  test('a card filed under another column than the one it stands in', () => {
    const b = clean();
    b.cards[1]!.zoneId = 'must';
    expect(kinds(b)).toEqual([['wrongColumn', 'b', undefined, 'lane-a', 'must']]);
    expect(layoutProblems(b)[0]!.message).toBe('card b ("Beta") stands in column "Nice" but is filed under "Must"');
  });

  test('two cards of one lane that overlap, named once in id order', () => {
    const b = clean();
    b.cards.push(cardFixture({ id: 'c', title: 'Gamma', zoneId: 'must', x: 120, y: 60 }));
    expect(kinds(b)).toEqual([['overlap', 'a', 'c', 'lane-a', undefined]]);
    // The same cards in another lane don't overlap these.
    b.cards[2]!.laneId = 'lane-b';
    expect(layoutProblems(b)).toEqual([]);
  });

  test('a crowded lane stops at the cap, quickly', () => {
    const b = clean();
    b.lanes[0]!.height = 200_000;
    b.cards = Array.from({ length: 5000 }, (_, i) => cardFixture({ id: `s${i}`, zoneId: 'must', x: 20, y: 20 }));
    const started = performance.now();
    expect(layoutProblems(b)).toHaveLength(MAX_LAYOUT_PROBLEMS);
    expect(performance.now() - started).toBeLessThan(1000);
    // Spread out without overlaps, every card is still looked at and nothing is found.
    b.cards = b.cards.map((c, i) => ({ ...c, x: 20 + (i % 4) * 220, y: 20 + Math.floor(i / 4) * 150 }));
    expect(layoutProblems(b)).toEqual([]);
  });

  test('a story map has none; the lane filter checks only those lanes', () => {
    const b = clean();
    b.cards[0]!.y = 200;
    expect(layoutProblems({ ...b, type: 'story-map' })).toEqual([]);
    expect(layoutProblems(b, new Set(['lane-b']))).toEqual([]);
    expect(layoutProblems(b, new Set(['lane-a']))).toHaveLength(1);
  });

  test('new problems: only what the write added, in the lanes it changed', () => {
    const before = clean();
    before.cards.push(cardFixture({ id: 'old', laneId: 'lane-b', zoneId: 'must', y: 500 }));
    // Unrelated write: the old cut-off card is not reported.
    const renamed = structuredClone(before);
    renamed.cards[0]!.title = 'Renamed';
    expect(newLayoutProblems(before, renamed)).toEqual([]);
    const moved = structuredClone(before);
    moved.cards[0]!.y = 200;
    expect(newLayoutProblems(before, moved).map((p) => [p.kind, p.cardId])).toEqual([['cutOff', 'a']]);
    const shrunk = structuredClone(before);
    shrunk.lanes[0]!.height = 160;
    shrunk.cards[1]!.y = 40;
    expect(newLayoutProblems(before, shrunk).map((p) => [p.kind, p.cardId])).toEqual([['cutOff', 'b']]);
  });
});
