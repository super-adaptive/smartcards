import { expect, test } from 'vitest';
import type { AreaFlowNode } from './areaNodes';
import type { BoardFrameNode } from './BoardFrame';
import { reconcile } from './reconcile';

const area = (id: string, x: number, y: number): AreaFlowNode => ({
  id: `area:${id}`,
  type: 'area',
  position: { x, y },
  data: { areaId: id, dropTarget: false },
});
const frame = (position: { x: number; y: number }, parentId?: string): BoardFrameNode => ({
  id: 'frame:b',
  type: 'board',
  position,
  data: { boardId: 'b' },
  ...(parentId ? { parentId } : {}),
});

test('an unchanged node is the one React Flow holds, and so is the array', () => {
  const prev = [area('a1', 0, 0), frame({ x: 48, y: 112 }, 'area:a1')];
  const same = prev.map((n) => ({ ...n }));
  expect(reconcile(prev, same)).toBe(prev);
});

test('a frame being dragged keeps following the pointer', () => {
  const prev = [{ ...frame({ x: 700, y: 50 }), dragging: true }];
  const [n] = reconcile(prev, [frame({ x: 0, y: 0 })]);
  expect(n?.position).toEqual({ x: 700, y: 50 });
  expect(n?.dragging).toBe(true);
});

test('a frame being dragged whose area changes meanwhile stays where it is drawn', () => {
  // Dragged inside a1 (at 100, 200) to 500, 300 on the canvas; then a1 is removed elsewhere: the frame is loose.
  const prev = [area('a1', 100, 200), { ...frame({ x: 400, y: 100 }, 'area:a1'), dragging: true }];
  const [loose] = reconcile(prev, [frame({ x: 148, y: 312 })]);
  expect(loose?.position).toEqual({ x: 500, y: 300 });
  // Or it is put in another area (at 1000, 0): relative to that one now.
  const [, nested] = reconcile(prev, [area('a2', 1000, 0), frame({ x: 48, y: 112 }, 'area:a2')]);
  expect(nested?.position).toEqual({ x: -500, y: 300 });
  // A loose frame being dragged that joins a1 (at 100, 200).
  const before = [area('a1', 100, 200), { ...frame({ x: 500, y: 300 }), dragging: true }];
  const [, joined] = reconcile(before, [area('a1', 100, 200), frame({ x: 48, y: 112 }, 'area:a1')]);
  expect(joined?.position).toEqual({ x: 400, y: 100 });
});
