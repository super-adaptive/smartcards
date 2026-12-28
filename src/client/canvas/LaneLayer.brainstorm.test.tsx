// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { initBrainstorm } from '../../shared/brainstorm';
import { createBoard } from '../../shared/defaults';
import { asPerson } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { LaneLayer } from './LaneLayer';

afterEach(cleanup);

describe('the brainstorm lane layer', () => {
  test('has no value column: no header strip and no header resize handle', () => {
    const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
    if (Array.isArray(made)) throw new Error(made.join());
    // A board made before the fix still stores the main board's header width.
    const board: Board = { ...made, layout: { headerWidth: 260, contentWidth: 3200 } };
    render(
      <ReactFlowProvider>
        <LaneLayer
          board={board}
          collapsed={new Set()}
          unfolded={new Set()}
          onToggleFold={vi.fn()}
          me={asPerson}
          send={vi.fn()}
          preview={null}
          onPreview={vi.fn()}
        />
      </ReactFlowProvider>,
    );
    expect(screen.queryByTestId('header-resize')).toBeNull();
    expect(screen.getByTestId('lane-width-resize').style.left).toBe(`${3200 - 4}px`);
  });
});
