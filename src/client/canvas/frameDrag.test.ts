import { describe, expect, test } from 'vitest';
import { type CanvasDoc, createCanvasDoc } from '../../shared/canvas';
import { type BoardFrameSize, UNPLACED_GAP } from '../../shared/framePlacement';
import type { Actor } from '../../shared/types';
import { frameDrop } from './frameDrag';

const ME: Actor = { kind: 'person', personId: 'p1' };
const sizes: BoardFrameSize[] = [
  { id: 'a', width: 500, height: 400 },
  { id: 'b', width: 300, height: 200 },
];
const doc = (placements: Record<string, { x: number; y: number }>): CanvasDoc => ({
  ...createCanvasDoc('cv', 'Canvas', '', null),
  placements: Object.fromEntries(Object.entries(placements).map(([id, p]) => [id, { ...p, areaId: null }])),
});

describe('frameDrop', () => {
  test('a moved board gives one placeBoard', () => {
    const d = doc({ a: { x: 0, y: 0 }, b: { x: 1000, y: 0 } });
    expect(frameDrop(d, sizes, 'b', { x: 1200.4, y: 299.6 }, ME)).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'b',
      x: 1200,
      y: 300,
      areaId: null,
    });
  });

  test(`a drop onto another frame is refused with "Boards can't overlap"`, () => {
    const d = doc({ a: { x: 0, y: 0 }, b: { x: 1000, y: 0 } });
    expect(frameDrop(d, sizes, 'b', { x: 499, y: 100 }, ME)).toEqual({ refused: "Boards can't overlap" });
    // Sharing an edge is fine.
    expect(frameDrop(d, sizes, 'b', { x: 500, y: 100 }, ME)).toMatchObject({ type: 'canvas.placeBoard', x: 500 });
  });

  test('no move is null', () => {
    const d = doc({ a: { x: 0, y: 0 }, b: { x: 1000, y: 0 } });
    expect(frameDrop(d, sizes, 'b', { x: 1000.2, y: -0.3 }, ME)).toBeNull();
    // An unplaced board let go where it is drawn stays unplaced.
    expect(frameDrop(doc({}), sizes, 'b', { x: 500 + UNPLACED_GAP, y: 0 }, ME)).toBeNull();
  });

  test('the first move of an unplaced board places it where it is drawn plus the delta', () => {
    const d = doc({ a: { x: 0, y: 0 } });
    // b is drawn in the unplaced row: 400 px right of a.
    const drawn = { x: 500 + UNPLACED_GAP, y: 0 };
    expect(frameDrop(d, sizes, 'b', { x: drawn.x + 30, y: drawn.y + 50 }, ME)).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'b',
      x: drawn.x + 30,
      y: 50,
      areaId: null,
    });
  });
});

describe('frameDrop with areas', () => {
  // Area p holds a; b lies loose below it.
  const withArea: CanvasDoc = {
    ...doc({ b: { x: 0, y: 2000 } }),
    areas: [{ id: 'p', title: 'Payments', x: 0, y: 0, width: 1400, height: 800 }],
    placements: { a: { x: 48, y: 112, areaId: 'p' }, b: { x: 0, y: 2000, areaId: null } },
  };

  test('a board dropped with its top-left corner in an area joins it', () => {
    // Its top-left corner is just inside the right edge: most of the frame lies outside, and the area grows round it.
    expect(frameDrop(withArea, sizes, 'b', { x: 1350, y: 500 }, ME)).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'b',
      x: 1350,
      y: 500,
      areaId: 'p',
    });
  });

  test('over an area with the top-left corner outside is refused with "Drop a board inside an area or clear of it"', () => {
    expect(frameDrop(withArea, sizes, 'b', { x: -100, y: 700 }, ME)).toEqual({
      refused: 'Drop a board inside an area or clear of it',
    });
  });

  test('dropped on open canvas from an area it leaves', () => {
    expect(frameDrop(withArea, sizes, 'a', { x: 2000, y: 0 }, ME)).toEqual({
      type: 'canvas.placeBoard',
      boardId: 'a',
      x: 2000,
      y: 0,
      areaId: null,
    });
  });
});
