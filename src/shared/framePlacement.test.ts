import { describe, expect, test } from 'vitest';
import { besideBoard, createCanvasDoc, placementOf } from './canvas';
import { type BoardFrameSize, UNPLACED_GAP } from './framePlacement';

const doc = (placements: Record<string, { x: number; y: number }> = {}, areas: unknown[] = []) => ({
  ...createCanvasDoc('c', 'C', '', null),
  placements: Object.fromEntries(Object.entries(placements).map(([id, p]) => [id, { ...p, areaId: null }])),
  areas: areas as ReturnType<typeof createCanvasDoc>['areas'],
});
const frame = (id: string, width = 1000, height = 600): BoardFrameSize => ({ id, width, height });

describe('besideBoard', () => {
  const main = { x: 5000, y: 200 };
  const frames = [frame('main'), frame('map', 800, 500)];

  test('besideBoard places it left, then right, then below, then in the row', () => {
    // Left of main with the gap between, top edges aligned.
    expect(besideBoard(doc({ main }), frames, 'main', 'map')).toEqual({
      x: 5000 - UNPLACED_GAP - 800,
      y: 200,
    });
    // A board in the way on the left: to the right.
    const leftBlocked = doc({ main, x: { x: 3500, y: 200 } });
    const withX = [...frames, frame('x', 1000, 600)];
    expect(besideBoard(leftBlocked, withX, 'main', 'map')).toEqual({ x: 5000 + 1000 + UNPLACED_GAP, y: 200 });
    // Both sides blocked: below.
    const sides = doc({ main, x: { x: 3500, y: 200 }, z: { x: 6400, y: 200 } });
    const withXZ = [...withX, frame('z', 1000, 600)];
    expect(besideBoard(sides, withXZ, 'main', 'map')).toEqual({ x: 5000, y: 200 + 600 + UNPLACED_GAP });
    // Below blocked too: the unplaced row.
    const all = doc({ main, x: { x: 3500, y: 200 }, z: { x: 6400, y: 200 }, q: { x: 5000, y: 1200 } });
    const withAll = [...withXZ, frame('q', 1000, 600)];
    const row = placementOf(all, withAll).get('map')!;
    expect(besideBoard(all, withAll, 'main', 'map')).toEqual({ x: row.x, y: row.y });
  });

  test("an area in the way is passed like a board's frame", () => {
    const area = { id: 'a1', title: 'A', x: 3600, y: 0, width: 1000, height: 1000 };
    expect(besideBoard(doc({ main }, [area]), frames, 'main', 'map')).toEqual({
      x: 5000 + 1000 + UNPLACED_GAP,
      y: 200,
    });
  });

  test("besideBoard reads an unplaced main board's slot", () => {
    // Nothing is placed (as seeded boards are): the row puts main at 0, the story map beside it at its right.
    const empty = doc();
    const slot = placementOf(empty, frames).get('main')!;
    expect(slot).toMatchObject({ x: 0, y: 0 });
    expect(besideBoard(empty, frames, 'main', 'map')).toEqual({ x: slot.x - UNPLACED_GAP - 800, y: slot.y });
  });

  test('only placed boards and areas are in the way: an unplaced neighbour in the row is not', () => {
    // x and z are placed; a-unplaced and main are not. The row puts a-unplaced, then main, to the right of everything.
    const placed = doc({ x: { x: 0, y: 0 }, z: { x: 0, y: 5000 } });
    const all = [frame('x'), frame('z', 3000, 600), frame('a-unplaced'), frame('main'), frame('map', 800, 500)];
    const slot = placementOf(placed, all).get('main')!;
    expect(placementOf(placed, all).get('a-unplaced')!.x).toBeLessThan(slot.x);
    expect(besideBoard(placed, all, 'main', 'map')).toEqual({ x: slot.x - UNPLACED_GAP - 800, y: slot.y });
  });
});
