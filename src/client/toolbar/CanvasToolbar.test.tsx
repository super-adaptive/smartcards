// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, expect, test, vi } from 'vitest';
import { makeBoard } from '../../shared/testing';
import { CanvasToolsContext } from '../canvas/boardContexts';
import { ContextMenuHost } from '../interaction/ContextMenu';
import { WithSession } from '../testSession';
import { CanvasToolbar } from './CanvasToolbar';

afterEach(cleanup);

const show = (notice: string | null, tools = { addArea: vi.fn(), toggleViews: vi.fn() }) =>
  render(
    <WithSession>
      <ReactFlowProvider>
        <ContextMenuHost>
          <CanvasToolsContext.Provider value={tools}>
            <CanvasToolbar
              canvasId="ops"
              focused={{ ...makeBoard(), title: 'Delivery' }}
              notice={notice}
              presence={null}
              onFitBoard={vi.fn()}
              onCreated={vi.fn()}
            />
          </CanvasToolsContext.Provider>
        </ContextMenuHost>
      </ReactFlowProvider>
    </WithSession>,
  );

test("CanvasToolbar shows the focused board's notice in span.error", () => {
  show('board "x" already exists');
  const bar = screen.getByTestId('canvas-toolbar');
  expect(bar.classList.contains('toolbar')).toBe(true);
  expect(bar.querySelector('span.error')?.textContent).toBe('board "x" already exists');
  cleanup();
  show(null);
  expect(screen.getByTestId('canvas-toolbar').querySelector('.error')).toBeNull();
});

test('it holds the canvas items and none of the board ones', () => {
  show(null);
  const bar = screen.getByTestId('canvas-toolbar');
  expect(bar.querySelector('strong')?.textContent).toBe('Delivery');
  for (const id of ['breadcrumb', 'new-board', 'add-area', 'views-button'])
    expect(screen.getByTestId(id), id).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Animations/ })).toBeTruthy();
  expect(screen.queryByText('+ Lane')).toBeNull();
  expect(screen.queryByText(/^Filters/)).toBeNull();
  expect(screen.queryByTestId('column-add')).toBeNull();
});
