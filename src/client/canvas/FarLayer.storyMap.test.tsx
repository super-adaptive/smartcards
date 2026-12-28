// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { type FarBoard, FarLayer } from './FarLayer';

const dashes: number[][] = [];

beforeEach(() => {
  dashes.length = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => {
    cb(0);
    return 1;
  });
  const ctx = new Proxy(
    {},
    {
      get: (_t, key) => (key === 'setLineDash' ? (d: number[]) => dashes.push(d) : () => {}),
      set: () => true,
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const far = (board: Board): FarBoard => ({
  board,
  collapsed: new Set(),
  origin: { x: 0, y: 0 },
  frame: { x: 0, y: 0, w: 3000, h: 3000 },
});
const draw = (board: Board) =>
  render(
    <ReactFlowProvider initialWidth={2000} initialHeight={2000}>
      <FarLayer boards={[far(board)]} />
    </ReactFlowProvider>,
  );

describe('the Far layer on a story map', () => {
  test('draws the slice line with the board, and no dashed line on a main board', () => {
    draw({
      ...makeBoard(),
      type: 'story-map',
      storyMap: { mainBoardId: 'main', columns: {}, slice: 1 },
      lanes: [{ id: 'story', title: 'Story map', height: 900, valueCards: [] }],
    });
    expect(dashes).toContainEqual([24, 16]);
    cleanup();
    dashes.length = 0;
    draw(makeBoard());
    expect(dashes).not.toContainEqual([24, 16]);
  });
});
