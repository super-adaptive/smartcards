import { expect, test } from 'vitest';
import type { Area } from '../../shared/areas';
import { type CanvasDoc, createCanvasDoc } from '../../shared/canvas';
import type { Rect } from '../../shared/layout';
import type { Id } from '../../shared/types';
import { areaFlowNodes, nestFrames, shownAreaRect, toNodePosition } from './areaNodes';
import type { BoardFrameNode } from './BoardFrame';
import { frameId } from './nodeIds';

const AREA: Area = { id: 'a1', title: 'Payments', x: 100, y: 200, width: 1900, height: 1100 };

/** Area a1 holds board in1 at (148, 312); board out is loose at (3000, 0). */
function canvasDoc(): CanvasDoc {
  return {
    ...createCanvasDoc('c1', 'Canvas', '', null),
    areas: [AREA],
    placements: {
      in1: { x: 148, y: 312, areaId: 'a1' },
      out: { x: 3000, y: 0, areaId: null },
    },
  };
}

const frameNode = (boardId: Id, x: number, y: number): BoardFrameNode => ({
  id: frameId(boardId),
  type: 'board',
  position: { x, y },
  width: 1756,
  height: 584,
  data: { boardId },
});

const framesOf = (entries: [Id, Rect][]) => new Map<Id, Rect>(entries);

test('toNodePosition is relative for members and absolute for loose boards', () => {
  const doc = canvasDoc();
  expect(toNodePosition(doc, 'in1', { x: 148, y: 312 })).toEqual({ x: 48, y: 112 });
  expect(toNodePosition(doc, 'out', { x: 3000, y: 0 })).toEqual({ x: 3000, y: 0 });
  // A board the doc has never placed (the unplaced row) is loose.
  expect(toNodePosition(doc, 'new', { x: 5, y: 6 })).toEqual({ x: 5, y: 6 });
});

test('nestFrames gives members a parent and a relative position', () => {
  const [member] = nestFrames([frameNode('in1', 148, 312)], canvasDoc());
  expect(member?.parentId).toBe('area:a1');
  expect(member?.position).toEqual({ x: 48, y: 112 });
  expect(member?.data).toEqual({ boardId: 'in1' });
});

test('loose frames stay top-level', () => {
  const loose = frameNode('out', 3000, 0);
  const unplaced = frameNode('new', 6000, 0);
  const nested = nestFrames([loose, unplaced], canvasDoc());
  expect(nested[0]).toBe(loose);
  expect(nested[1]).toBe(unplaced);
});

test('areaFlowNodes sizes an area to its grown member', () => {
  const doc = canvasDoc();
  const opts = { draggable: false, dropTarget: null, cache: new Map() };
  // As stored: the member fits.
  const [stored] = areaFlowNodes(doc, framesOf([['in1', { x: 148, y: 312, w: 1756, h: 584 }]]), opts);
  expect(stored).toMatchObject({
    id: 'area:a1',
    type: 'area',
    position: { x: 100, y: 200 },
    width: 1900,
    height: 1100,
    dragHandle: '.area-title',
    selectable: false,
    focusable: false,
    draggable: false,
    zIndex: -1,
    style: { pointerEvents: 'none' },
    data: { areaId: 'a1', dropTarget: false },
  });
  // The member grew through its lanes, past the stored rect: the area is drawn round it.
  const [grown] = areaFlowNodes(doc, framesOf([['in1', { x: 148, y: 312, w: 2400, h: 1200 }]]), opts);
  expect(grown?.position).toEqual({ x: 100, y: 200 });
  expect(grown?.width).toBe(48 + 2400 + 48);
  expect(grown?.height).toBe(112 + 1200 + 48);
  // A loose frame never grows an area.
  const [notMine] = areaFlowNodes(doc, framesOf([['out', { x: 0, y: 0, w: 9000, h: 9000 }]]), opts);
  expect(notMine?.width).toBe(1900);
});

test('shownAreaRect is the stored rect grown round its member frames', () => {
  expect(shownAreaRect(AREA, [])).toEqual({ x: 100, y: 200, w: 1900, h: 1100 });
  expect(shownAreaRect(AREA, [{ x: 148, y: 312, w: 2400, h: 584 }])).toEqual({ x: 100, y: 200, w: 2496, h: 1100 });
});

test('area nodes keep their data object while unchanged', () => {
  const doc = canvasDoc();
  const frames = framesOf([['in1', { x: 148, y: 312, w: 1756, h: 584 }]]);
  const cache = new Map();
  const [a] = areaFlowNodes(doc, frames, { draggable: false, dropTarget: null, cache });
  const [b] = areaFlowNodes({ ...doc, version: 7 }, framesOf([['in1', { x: 148, y: 312, w: 1800, h: 584 }]]), {
    draggable: true,
    dropTarget: null,
    cache,
  });
  expect(b?.data).toBe(a?.data);
  const [lit] = areaFlowNodes(doc, frames, { draggable: false, dropTarget: 'a1', cache });
  expect(lit?.data).toEqual({ areaId: 'a1', dropTarget: true });
  expect(lit?.data).not.toBe(a?.data);
  const [again] = areaFlowNodes(doc, frames, { draggable: false, dropTarget: null, cache });
  expect(again?.data).toBe(a?.data);
  // A removed area's data is let go of.
  expect([...cache.keys()]).toEqual(['a1']);
  areaFlowNodes({ ...doc, areas: [] }, frames, { draggable: false, dropTarget: null, cache });
  expect(cache.size).toBe(0);
});
