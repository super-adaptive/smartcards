// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { getBezierPath, Position, ReactFlowProvider } from '@xyflow/react';
import { afterEach, expect, test } from 'vitest';
import { labelFractions, labelScale } from './EdgeLabel';
import { RelationEdge, type RelationEdgeData } from './RelationEdge';

afterEach(cleanup);

const blocks = { id: 'blocks', name: 'Blocks', inverse: 'Blocked by', color: '#d64545', line: 'dashed' as const };

function draw(
  id: string,
  data: Partial<RelationEdgeData>,
  ends = { sourceX: 0, sourceY: 0, targetX: 600, targetY: 40 },
) {
  const props = {
    id: `b/${id}`,
    source: 'b/a',
    target: 'b/b',
    ...ends,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    data: { boardId: '', type: blocks, dimmed: false, ...data },
  } as unknown as Parameters<typeof RelationEdge>[0];
  const { getByTestId } = render(
    <svg aria-hidden="true">
      <title>test</title>
      <ReactFlowProvider>
        <RelationEdge {...props} />
      </ReactFlowProvider>
    </svg>,
  );
  return getByTestId(`relation-label-${id}`);
}

test('a relation line carries its verb at the midpoint in the type colour', () => {
  const ends = { sourceX: 0, sourceY: 0, targetX: 600, targetY: 40 };
  const label = draw('r1', {}, ends);
  const [, labelX, labelY] = getBezierPath({
    ...ends,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
  });
  expect(label.textContent).toBe('blocks');
  expect(label.getAttribute('fill')).toBe('#d64545');
  expect(Number(label.getAttribute('x'))).toBeCloseTo(labelX);
  expect(Number(label.getAttribute('y'))).toBeCloseTo(labelY);
});

test('two lines between the same two cards keep their labels apart', () => {
  const at = labelFractions([
    { id: 'r1', from: 'a', to: 'b' },
    { id: 'r2', from: 'b', to: 'a' },
  ]);
  const one = draw('r1', { labelAt: at.get('r1') });
  const x1 = Number(one.getAttribute('x'));
  const y1 = Number(one.getAttribute('y'));
  cleanup();
  // r2 runs the other way: the same two dots, source and target swapped.
  const two = draw('r2', { labelAt: at.get('r2') }, { sourceX: 600, sourceY: 40, targetX: 0, targetY: 0 });
  const dx = Math.abs(x1 - Number(two.getAttribute('x')));
  const dy = Math.abs(y1 - Number(two.getAttribute('y')));
  expect(Math.max(dx, dy)).toBeGreaterThanOrEqual(14);
});

test('labelFractions: a lone line sits in the middle, a pair is spread either side of it', () => {
  expect(labelFractions([{ id: 'r1', from: 'a', to: 'b' }]).get('r1')).toBe(0.5);
  const pair = labelFractions([
    { id: 'r1', from: 'a', to: 'b' },
    { id: 'r2', from: 'a', to: 'b' },
  ]);
  expect(pair.get('r1')).toBeCloseTo(0.4);
  expect(pair.get('r2')).toBeCloseTo(0.6);
});

test('the label is 11 px at full size and at least twice that at Mid zoom', () => {
  expect(draw('r1', {}).style.fontSize).toBe('11px');
  expect(labelScale(1)).toBe(1);
  expect(labelScale(0.4) * 11).toBeGreaterThanOrEqual(22);
  expect(labelScale(0.02)).toBeLessThanOrEqual(4);
});
