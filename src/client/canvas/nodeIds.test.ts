import { expect, test } from 'vitest';
import { areaNodeId, edgeId, frameId, nodeId, parseNodeId } from './nodeIds';

test('a node id splits at its first slash, so a card id may hold slashes', () => {
  expect(parseNodeId(nodeId('ops', 'a/b'))).toEqual({ boardId: 'ops', id: 'a/b' });
  expect(parseNodeId(edgeId('ops', 'r1'))).toEqual({ boardId: 'ops', id: 'r1' });
});

test('a frame id is no card id', () => {
  expect(frameId('ops')).toBe('frame:ops');
  expect(parseNodeId('frame:ops')).toBeNull();
  expect(parseNodeId('ops')).toBeNull();
});

test('an area node id is no card id', () => {
  expect(areaNodeId('a1')).toBe('area:a1');
  expect(parseNodeId(areaNodeId('a1'))).toBeNull();
});
