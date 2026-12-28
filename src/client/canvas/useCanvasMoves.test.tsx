// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { type CanvasChangeEntry, type CanvasDoc, createCanvasDoc } from '../../shared/canvas';
import type { Actor } from '../../shared/types';
import type { UndoStack } from '../interaction/undo';
import type { AreaFlowNode } from './areaNodes';
import type { BoardFrameNode } from './BoardFrame';
import { areaNodeId, frameId } from './nodeIds';
import { useCanvasMoves } from './useCanvasMoves';

afterEach(cleanup);

const ME: Actor = { kind: 'person', personId: 'p1' };
type Opts = Parameters<typeof useCanvasMoves>[0];
type Flow = Parameters<Opts['setFlow']>[0];
type Nodes = (BoardFrameNode | AreaFlowNode)[];

// Board in1 sits in area a1 (stored at 100, 200); board out lies to its right, outside the area.
const doc: CanvasDoc = {
  ...createCanvasDoc('c1', 'Canvas', '', null),
  areas: [{ id: 'a1', title: 'Payments', x: 100, y: 200, width: 1900, height: 1100 }],
  placements: { in1: { x: 148, y: 312, areaId: 'a1' }, out: { x: 3000, y: 0, areaId: null } },
};
const sizes = [
  { id: 'in1', width: 1756, height: 584 },
  { id: 'out', width: 1756, height: 584 },
];
// The frame nodes at their canvas positions, as CanvasView keeps them before nesting.
const frameAt = (boardId: string, x: number, y: number): BoardFrameNode => ({
  id: frameId(boardId),
  type: 'board',
  position: { x, y },
  data: { boardId },
});
const atCanvas = [frameAt('in1', 148, 312), frameAt('out', 3000, 0)];
const areaNode: AreaFlowNode = {
  id: areaNodeId('a1'),
  type: 'area',
  position: { x: 100, y: 200 },
  data: { areaId: 'a1', dropTarget: false },
};
const entry = (command: CanvasChangeEntry['command']): CanvasChangeEntry => ({
  seq: 1,
  at: '',
  actor: ME,
  command,
  inverse: null,
});

function setup(nodes: Nodes, sendCanvas: Opts['sendCanvas']) {
  const flow = { current: { derived: [], nodes } as { derived: never[]; nodes: Nodes } };
  const setFlow = (a: Flow) => {
    flow.current = (typeof a === 'function' ? a(flow.current as never) : a) as typeof flow.current;
  };
  const undo = { push: vi.fn(), track: vi.fn(<T,>(p: Promise<T>) => p) };
  const { result } = renderHook(() =>
    useCanvasMoves({
      doc,
      sizes,
      sendCanvas,
      undo: undo as unknown as UndoStack,
      meRef: { current: ME },
      frameNodesRef: { current: atCanvas },
      setFlow,
    }),
  );
  const node = (id: string) => flow.current.nodes.find((n) => n.id === id);
  return { result, node, undo };
}

/** A promise answered later, by hand. */
function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('a refused drop of a member frame settles at its parent-relative position', () => {
  const sendCanvas = vi.fn();
  // React Flow's copy: nested in the area, dragged onto the other board.
  const { result, node } = setup(
    [areaNode, { ...atCanvas[0]!, parentId: 'area:a1', position: { x: 2900, y: -100 }, dragging: true }],
    sendCanvas,
  );
  // Dropped (on the canvas) over board out: refused before sending.
  act(() => result.current.dropFrame('in1', { x: 3000, y: 100 }));
  expect(sendCanvas).not.toHaveBeenCalled();
  expect(result.current.notice).toBe("Boards can't overlap");
  // Back at its placement less the area's top-left, not at the placement itself.
  expect(node(frameId('in1'))?.position).toEqual({ x: 48, y: 112 });
  expect(node(frameId('in1'))?.dragging).toBe(false);
});

test('a refused drop puts the frame back with its notice', async () => {
  // The area moved on the server before the drop got there.
  const answer = deferred<CanvasChangeEntry>();
  const sendCanvas = vi.fn(() => answer.promise);
  const { result, node, undo } = setup([areaNode, atCanvas[1]!], sendCanvas);
  act(() => result.current.dropFrame('out', { x: 1500, y: 900 }));
  expect(sendCanvas).toHaveBeenCalledWith(
    { type: 'canvas.placeBoard', boardId: 'out', x: 1500, y: 900, areaId: 'a1' },
    ME,
  );
  expect(node(frameId('out'))?.position).toEqual({ x: 1500, y: 900 });
  await act(async () => {
    answer.reject(new Error('board "out" is not inside area "a1"'));
    await answer.promise.catch(() => {});
  });
  expect(result.current.notice).toBe('That area has moved');
  expect(node(frameId('out'))?.position).toEqual({ x: 3000, y: 0 });
  expect(result.current.moving.size).toBe(0);
  expect(undo.push).not.toHaveBeenCalled();
});

test('a rejected loose drop says "Drop a board inside an area or clear of it"', async () => {
  const answer = deferred<CanvasChangeEntry>();
  const { result } = setup(
    [areaNode, atCanvas[1]!],
    vi.fn(() => answer.promise),
  );
  act(() => result.current.dropFrame('out', { x: 3000, y: 2000 }));
  await act(async () => {
    answer.reject(new Error('board "out" would overlap area "a9"'));
    await answer.promise.catch(() => {});
  });
  expect(result.current.notice).toBe('Drop a board inside an area or clear of it');
});

test('a successful area drop pushes one canvas entry', async () => {
  const command = { type: 'area.move', areaId: 'a1', x: 100, y: -1000 } as const;
  const sendCanvas = vi.fn(() => Promise.resolve(entry(command)));
  const { result, undo } = setup([areaNode], sendCanvas);
  await act(async () => result.current.dropArea('a1', { x: 100.3, y: -1000.2 }));
  expect(sendCanvas).toHaveBeenCalledTimes(1);
  expect(sendCanvas).toHaveBeenCalledWith(command, ME);
  expect(undo.push).toHaveBeenCalledTimes(1);
  expect(undo.push).toHaveBeenCalledWith(entry(command), { kind: 'canvas' });
});

test('a drop is tracked on the undo stack until its step is pushed', async () => {
  const command = { type: 'area.move', areaId: 'a1', x: 100, y: -1000 } as const;
  const sendCanvas = vi.fn(() => Promise.resolve(entry(command)));
  const { result, undo } = setup([areaNode], sendCanvas);
  act(() => result.current.dropArea('a1', { x: 100, y: -1000 }));
  expect(undo.track).toHaveBeenCalledTimes(1);
  expect(undo.push).not.toHaveBeenCalled();
  await act(async () => {
    await undo.track.mock.results[0]?.value;
  });
  expect(undo.push).toHaveBeenCalledTimes(1); // the tracked promise covers the push
});

test('an area dropped onto a board goes back with "Boards can\'t overlap"', () => {
  const sendCanvas = vi.fn();
  const { result, node } = setup([{ ...areaNode, position: { x: 2500, y: -300 } }], sendCanvas);
  act(() => result.current.dropArea('a1', { x: 2500, y: -300 }));
  expect(sendCanvas).not.toHaveBeenCalled();
  expect(result.current.notice).toBe("Boards can't overlap");
  expect(node(areaNodeId('a1'))?.position).toEqual({ x: 100, y: 200 });
});

test('the dropped position is held until the answer', async () => {
  const answer = deferred<CanvasChangeEntry>();
  const { result, node } = setup(
    [areaNode],
    vi.fn(() => answer.promise),
  );
  act(() => result.current.dropArea('a1', { x: 100, y: -1000 }));
  expect(result.current.moving.get(areaNodeId('a1'))).toMatchObject({ x: 100, y: -1000 });
  expect(node(areaNodeId('a1'))?.position).toEqual({ x: 100, y: -1000 });
  // Until then the canvas is drawn as the drop leaves it: the area and its board moved.
  expect(result.current.shown?.areas[0]).toMatchObject({ x: 100, y: -1000 });
  expect(result.current.shown?.placements.in1).toEqual({ x: 148, y: -888, areaId: 'a1' });
  await act(async () => {
    answer.resolve(entry({ type: 'area.move', areaId: 'a1', x: 100, y: -1000 }));
    await answer.promise;
  });
  expect(result.current.moving.size).toBe(0);
  expect(result.current.shown).toBe(doc);
});

test('a board dropped out of its area is drawn out of it until the answer', () => {
  const { result } = setup(
    [areaNode],
    vi.fn(() => new Promise<CanvasChangeEntry>(() => {})),
  );
  act(() => result.current.dropFrame('in1', { x: 6000, y: 0 }));
  // No longer a member: the area is not drawn round it while the server answers.
  expect(result.current.shown?.placements.in1).toEqual({ x: 6000, y: 0, areaId: null });
  expect(result.current.moving.has(frameId('in1'))).toBe(true);
});

test('the area under a frame top-left corner is the drop target', () => {
  const { result } = setup([areaNode], vi.fn());
  expect(result.current.dropTargetFor('out', { x: 1999, y: 1299 })).toBe('a1');
  expect(result.current.dropTargetFor('out', { x: 2000, y: 500 })).toBeNull();
});
