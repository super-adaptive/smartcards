import { expect, test } from 'vitest';
import { shownAreaRect } from './areaNodes';
import { boardToFit, canvasBounds, fitRect, lodFor, nearestLaneId, PRESET_ZOOM, zoomKeepingCentre } from './zoom';

test('lodFor thresholds with hysteresis', () => {
  expect(lodFor(0.2, 'mid')).toBe('far'); // 40 px
  expect(lodFor(0.31, 'far')).toBe('far'); // 62 px < 66
  expect(lodFor(0.34, 'far')).toBe('mid'); // 68 px
  expect(lodFor(0.68, 'mid')).toBe('mid'); // 136 px
  expect(lodFor(0.78, 'mid')).toBe('close'); // 156 px >= 154
});

test('lodFor holds the current level inside the hysteresis band', () => {
  expect(lodFor(0.28, 'mid')).toBe('mid'); // 56 px, mid -> far needs < 54
  expect(lodFor(0.26, 'mid')).toBe('far'); // 52 px
  expect(lodFor(0.7, 'close')).toBe('close'); // 140 px, close -> mid needs < 126
  expect(lodFor(0.6, 'close')).toBe('mid'); // 120 px
  expect(lodFor(0.75, 'mid')).toBe('mid'); // 150 px < 154
});

test('presets map to far, mid and close', () => {
  expect(lodFor(PRESET_ZOOM.far, 'close')).toBe('far');
  expect(lodFor(PRESET_ZOOM.mid, 'far')).toBe('mid');
  expect(lodFor(PRESET_ZOOM.close, 'mid')).toBe('close');
});

test('zoomKeepingCentre keeps the flow point under the viewport centre', () => {
  const vp = { x: -300, y: 80, zoom: 0.5 };
  const size = { width: 1000, height: 600 };
  const flowAtCentre = (v: typeof vp) => ({ x: (500 - v.x) / v.zoom, y: (300 - v.y) / v.zoom });
  const next = zoomKeepingCentre(vp, size, 1);
  expect(next.zoom).toBe(1);
  expect(flowAtCentre(next).x).toBeCloseTo(flowAtCentre(vp).x);
  expect(flowAtCentre(next).y).toBeCloseTo(flowAtCentre(vp).y);
});

test('nearestLaneId picks the lane under the point, else the nearest one', () => {
  const tops = new Map([
    ['a', { top: 0, height: 240 }],
    ['b', { top: 240, height: 64 }],
  ]);
  const ids = ['a', 'b'];
  expect(nearestLaneId(ids, tops, 100)).toBe('a');
  expect(nearestLaneId(ids, tops, 250)).toBe('b');
  expect(nearestLaneId(ids, tops, -500)).toBe('a');
  expect(nearestLaneId(ids, tops, 9999)).toBe('b');
  expect(nearestLaneId([], tops, 0)).toBeUndefined();
});

test('fitRect fits a rect into the pane minus the insets and centres it in what is left', () => {
  const pane = { width: 1000, height: 800 };
  const insets = { top: 60, bottom: 140, side: 20 };
  // Height-bound: 600 px of room for a 300-high rect.
  const vp = fitRect({ x: 0, y: 100, width: 400, height: 300 }, pane, insets, { min: 0.05, max: 2 });
  expect(vp.zoom).toBeCloseTo(2);
  expect(vp.y + 100 * vp.zoom).toBeCloseTo(60); // top edge right under the top inset
  expect(vp.y + 400 * vp.zoom).toBeCloseTo(660); // bottom edge right above the bottom inset
  expect(vp.x + 200 * vp.zoom).toBeCloseTo(500); // centred horizontally
  // Width-bound: the rect sits in the middle of the free band, not the middle of the pane.
  const wide = fitRect({ x: 0, y: 0, width: 1920, height: 200 }, pane, insets, { min: 0.05, max: 2 });
  expect(wide.zoom).toBeCloseTo(0.5);
  expect(wide.y + 100 * wide.zoom).toBeCloseTo(360);
});

test('canvasBounds is the union of the frames', () => {
  expect(
    canvasBounds([
      { x: 0, y: 0, w: 500, h: 400 },
      { x: 900, y: -100, w: 300, h: 200 },
      { x: -50, y: 600, w: 100, h: 100 },
    ]),
  ).toEqual({ x: -50, y: -100, w: 1250, h: 800 });
});

test('canvasBounds covers areas and frames', () => {
  // An area round the first frame starts its title band above it; a loose frame lies to the right.
  const member = { x: 48, y: 112, w: 1756, h: 584 };
  const area = shownAreaRect({ x: 0, y: 0, width: 1900, height: 1100 }, [member]);
  const loose = { x: 2400, y: 200, w: 1756, h: 584 };
  expect(canvasBounds([member, loose, area])).toEqual({ x: 0, y: 0, w: 4156, h: 1100 });
});

test('canvasBounds is null without frames', () => {
  expect(canvasBounds([])).toBeNull();
});

test('boardToFit: the asked board, else the own one when the asked one is not drawn', () => {
  const own = { x: 0, y: 0, width: 10, height: 10 };
  const other = { x: 100, y: 0, width: 20, height: 20 };
  const lanesOf = (id: string) => (id === 'b' ? other : null);
  expect(boardToFit('a', undefined, own, lanesOf)).toBe(own);
  expect(boardToFit('a', 'a', own, lanesOf)).toBe(own);
  expect(boardToFit('a', 'b', own, lanesOf)).toBe(other);
  expect(boardToFit('a', 'gone', own, lanesOf)).toBe(own);
});
