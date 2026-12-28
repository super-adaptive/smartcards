import { expect, test, vi } from 'vitest';
import { NEW_AREA_H, NEW_AREA_W } from '../../shared/areas';
import type { CanvasDoc } from '../../shared/canvas';
import { UNPLACED_GAP } from '../../shared/framePlacement';
import { addNewArea, DEFAULT_FRAME, fitCommand, obstacleFrames, revealMove, spotBelow } from './newArea';

const doc = (placements: CanvasDoc['placements']): CanvasDoc =>
  ({ id: 'c', version: 1, areas: [], placements }) as unknown as CanvasDoc;

test('a loaded board is an obstacle at its real frame, an unloaded one at the largest known frame', () => {
  const d = doc({ a: { x: 0, y: 0, areaId: null }, b: { x: 5000, y: 100, areaId: null } });
  const frames = new Map([['a', { x: 0, y: 0, w: 3000, h: 2000 }]]);
  expect(obstacleFrames(d, frames)).toEqual([
    { x: 0, y: 0, w: 3000, h: 2000 },
    { x: 5000, y: 100, w: 3000, h: 2000 },
  ]);
});

test('with no board loaded an unloaded one is the default frame; a loaded unplaced frame is kept', () => {
  const d = doc({ b: { x: 10, y: 20, areaId: null } });
  const unplaced = { x: 0, y: 900, w: 10, h: 10 };
  expect(obstacleFrames(d, new Map([['u', unplaced]]))).toEqual([
    { x: 10, y: 20, ...{ w: DEFAULT_FRAME.w, h: DEFAULT_FRAME.h } },
    unplaced,
  ]);
});

test('the spot below sits at the left of everything and a gap under the lowest', () => {
  const d = doc({});
  expect(spotBelow(d, [{ x: -100, y: 0, w: 500, h: 700 }])).toEqual({ x: -100, y: 700 + UNPLACED_GAP });
});

test('fitCommand turns the fitted rect of the member frames into area.resize', () => {
  const c = fitCommand('a1', [{ x: 100, y: 200, w: 1000, h: 800 }]);
  expect(c).toEqual({ type: 'area.resize', areaId: 'a1', x: 52, y: 88, width: 1096, height: 960 });
});

test('the view stays when the area is in it, pans (zoom kept) when it fits, fits when it is larger than the pane', () => {
  const pane = { width: 2000, height: 1200 };
  const rect = { x: 0, y: 0, w: 1000, h: 600 };
  expect(revealMove(rect, { x: 0, y: 0, zoom: 1 }, pane)).toEqual({ type: 'none' });
  expect(revealMove(rect, { x: -3000, y: 0, zoom: 1 }, pane)).toEqual({ type: 'center', x: 500, y: 300 });
  expect(revealMove({ x: 0, y: 0, w: 1900, h: 1100 }, { x: 0, y: 0, zoom: 1.5 }, pane)).toEqual({ type: 'fit' });
});

test('a new area is added at the wanted spot, and the error of another kind is passed on', async () => {
  const send = vi.fn().mockResolvedValue({ seq: 1 });
  const d = doc({});
  await addNewArea(send, d, [], { x: 5, y: 6 });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    type: 'area.add',
    area: { x: 5, y: 6, width: NEW_AREA_W, height: NEW_AREA_H },
  });
  const fails = vi.fn().mockRejectedValue(new Error('a canvas holds at most 64 areas'));
  await expect(addNewArea(fails, d, [], { x: 0, y: 0 })).rejects.toThrow('64 areas');
  expect(fails).toHaveBeenCalledTimes(1);
});

test('an overlap refusal is retried once below all placements', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('area "x" would overlap board "far-away"'))
    .mockResolvedValueOnce({ seq: 2 });
  const d = doc({ far: { x: 0, y: 0, areaId: null } });
  const entry = await addNewArea(send, d, [{ x: 0, y: 0, w: 100, h: 1000 }], { x: 0, y: 0 });
  expect(entry).toEqual({ seq: 2 });
  expect(send.mock.calls[1]?.[0]).toMatchObject({ area: { x: 0, y: 1000 + UNPLACED_GAP } });
  const again = vi.fn().mockRejectedValue(new Error('area "x" would overlap board "far-away"'));
  await expect(addNewArea(again, d, [], { x: 0, y: 0 })).rejects.toThrow('overlap');
  expect(again).toHaveBeenCalledTimes(2);
});
