import { describe, expect, test } from 'vitest';
import { type CanvasDoc, createCanvasDoc } from '../../shared/canvas';
import type { BoardFrameSize } from '../../shared/framePlacement';
import type { Actor } from '../../shared/types';
import { afterDrops, areaDrop, canvasUndoNotice, dropNotice, dryRun } from './areaDrag';

const ME: Actor = { kind: 'person', personId: 'p1' };
const sizes: BoardFrameSize[] = [
  { id: 'in1', width: 500, height: 400 },
  { id: 'out', width: 500, height: 400 },
];
// Area a1 holds in1; area a2 lies to its right, board out below both.
const doc: CanvasDoc = {
  ...createCanvasDoc('c1', 'Canvas', '', null),
  areas: [
    { id: 'a1', title: 'Payments', x: 0, y: 0, width: 1000, height: 800 },
    { id: 'a2', title: 'Platform', x: 2000, y: 0, width: 1000, height: 800 },
  ],
  placements: { in1: { x: 48, y: 112, areaId: 'a1' }, out: { x: 0, y: 2000, areaId: null } },
};

describe('areaDrop', () => {
  test('an area drop is one rounded area.move', () => {
    expect(areaDrop(doc, sizes, 'a1', { x: 100.4, y: -0.4 }, ME)).toEqual({
      type: 'area.move',
      areaId: 'a1',
      x: 100,
      y: 0,
    });
  });

  test('no move is null', () => {
    expect(areaDrop(doc, sizes, 'a1', { x: 0.3, y: -0.2 }, ME)).toBeNull();
    expect(areaDrop(doc, sizes, 'gone', { x: 10, y: 10 }, ME)).toBeNull();
  });

  test(`onto another area it is refused with "Areas can't overlap"`, () => {
    expect(areaDrop(doc, sizes, 'a1', { x: 1500, y: 0 }, ME)).toEqual({ refused: "Areas can't overlap" });
    // Onto a loose board.
    expect(areaDrop(doc, sizes, 'a1', { x: 0, y: 1500 }, ME)).toEqual({ refused: "Boards can't overlap" });
  });
});

describe('dryRun', () => {
  test('null when the server would take it, else its message', () => {
    expect(dryRun(doc, sizes, { type: 'area.move', areaId: 'a1', x: 0, y: -1000 }, ME)).toBeNull();
    expect(dryRun(doc, sizes, { type: 'area.move', areaId: 'a1', x: 1500, y: 0 }, ME)).toBe(
      'area "a1" would overlap area "a2"',
    );
  });
});

describe('dropNotice', () => {
  test('dropNotice maps each phrase, and would overlap area by loose', () => {
    expect(dropNotice('board "b" would overlap board "c"', { loose: true })).toBe("Boards can't overlap");
    expect(dropNotice('area "a" would overlap board "c"', { loose: false })).toBe("Boards can't overlap");
    expect(dropNotice('board "b" would overlap area "a"', { loose: true })).toBe(
      'Drop a board inside an area or clear of it',
    );
    expect(dropNotice('area "a" would overlap area "x"', { loose: false })).toBe("Areas can't overlap");
    expect(dropNotice('board "b" is not inside area "a"', { loose: false })).toBe('That area has moved');
    // Anything else is the server's own message, `is in area` included (not mistaken for `is not inside area`).
    expect(dropNotice('board "b" is in area "a"', { loose: false })).toBe('board "b" is in area "a"');
    expect(dropNotice('area "a" not found', { loose: false })).toBe('area "a" not found');
  });
});

describe('afterDrops', () => {
  test('the doc as it is once the pending drops are in; one the server would refuse is left out', () => {
    const moved = afterDrops(
      doc,
      sizes,
      [
        { type: 'area.move', areaId: 'a1', x: 0, y: -1000 },
        { type: 'area.move', areaId: 'a2', x: 0, y: -1000 },
      ],
      ME,
    );
    expect(moved.areas.find((a) => a.id === 'a1')).toMatchObject({ x: 0, y: -1000 });
    expect(moved.placements.in1).toEqual({ x: 48, y: -888, areaId: 'a1' });
    // a2 would now meet a1: it stays where the doc has it.
    expect(moved.areas.find((a) => a.id === 'a2')).toMatchObject({ x: 2000, y: 0 });
    expect(afterDrops(doc, sizes, [], ME)).toBe(doc);
  });
});

describe('canvasUndoNotice', () => {
  test('a refused canvas undo or redo says the canvas notice, not the server phrase', () => {
    const intoArea = { type: 'canvas.placeBoard', boardId: 'b', x: 0, y: 0, areaId: 'a' } as const;
    const loose = { type: 'canvas.placeBoard', boardId: 'b', x: 0, y: 0, areaId: null } as const;
    expect(canvasUndoNotice('undo', 'board "b" is not inside area "a"', intoArea)).toBe(
      "Can't undo: That area has moved",
    );
    expect(
      canvasUndoNotice('redo', 'area "a" would overlap area "c"', { type: 'area.move', areaId: 'a', x: 0, y: 0 }),
    ).toBe("Can't redo: Areas can't overlap");
    expect(canvasUndoNotice('undo', 'board "b" would overlap area "a"', loose)).toBe(
      "Can't undo: Drop a board inside an area or clear of it",
    );
    expect(canvasUndoNotice('undo', 'board "b" would overlap board "c"', intoArea)).toBe(
      "Can't undo: Boards can't overlap",
    );
    expect(canvasUndoNotice('undo', 'area "a" not found', { type: 'area.remove', areaId: 'a' })).toBe(
      'Can\'t undo: area "a" not found',
    );
  });
});
