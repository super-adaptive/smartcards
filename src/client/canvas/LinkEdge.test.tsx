// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { Position, ReactFlowProvider } from '@xyflow/react';
import { afterEach, expect, test } from 'vitest';
import { type CanvasLink, LINK_TYPES } from '../../shared/links';
import { asPerson } from '../../shared/testing';
import { LinkEdge } from './LinkEdge';
import type { LinkFlowEdge } from './links';

afterEach(cleanup);

const type = { ...LINK_TYPES[0]!, color: '#112233', line: 'dotted' as const };
const link: CanvasLink = {
  id: 'l1',
  typeId: type.id,
  from: { boardId: 'a', cardId: 'a1' },
  to: { boardId: 'b', cardId: 'b1' },
  state: 'active',
  askedFrom: 'from',
  approval: null,
  createdBy: { by: asPerson, at: '2026-11-08T10:00:00.000Z' },
  decidedBy: null,
};

function draw(pending: boolean, dimmed = false) {
  const data: LinkFlowEdge['data'] = {
    link: { ...link, state: pending ? 'pending' : 'active' },
    type,
    pending,
    dimmed,
  };
  const props = {
    id: 'link:l1',
    source: 'a/a1',
    target: 'b/b1',
    sourceX: 0,
    sourceY: 0,
    targetX: 600,
    targetY: 40,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    data,
  } as unknown as Parameters<typeof LinkEdge>[0];
  const { getByTestId } = render(
    <svg aria-hidden="true">
      <title>test</title>
      <ReactFlowProvider>
        <LinkEdge {...props} />
      </ReactFlowProvider>
    </svg>,
  );
  return {
    path: getByTestId('link-edge-l1').querySelector('path.react-flow__edge-path') as SVGPathElement,
    label: getByTestId('link-label-l1'),
  };
}

test("LinkEdge draws a pending link dashed and an active one in its type's line", () => {
  const active = draw(false).path;
  expect(active.style.stroke).toBe('rgb(17, 34, 51)');
  expect(active.style.strokeDasharray).toBe('1 3');
  expect(active.style.opacity).toBe('1');
  cleanup();
  const pending = draw(true).path;
  expect(pending.style.stroke).toBe('rgb(17, 34, 51)');
  expect(pending.style.strokeDasharray).toBe('6 4');
  expect(pending.style.opacity).toBe('0.5');
  cleanup();
  expect(draw(true, true).path.style.opacity).toBe('0.25');
});

test('a link line says its verb, and a pending one says it is pending', () => {
  expect(draw(false).label.textContent).toBe('blocks');
  cleanup();
  expect(draw(true).label.textContent).toBe('blocks (pending)');
});
