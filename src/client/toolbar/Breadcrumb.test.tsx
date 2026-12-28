// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { CanvasSummary } from '../../shared/canvas';
import { ContextMenuHost } from '../interaction/ContextMenu';
import { Breadcrumb } from './Breadcrumb';

afterEach(cleanup);

const canvases: CanvasSummary[] = [
  { id: 'default', name: 'Default canvas', description: '', version: 0, boards: 2, changedAt: null },
  { id: 'ops', name: 'Operations', description: '', version: 3, boards: 1, changedAt: null },
  { id: 'sales', name: 'Sales', description: '', version: 1, boards: 4, changedAt: null },
];

const show = (over: Partial<Parameters<typeof Breadcrumb>[0]> = {}) => {
  const props = {
    canvasId: 'ops',
    canvases,
    board: { id: 'b1', title: 'Delivery' },
    onFitBoard: vi.fn(),
    go: vi.fn(),
    ...over,
  };
  render(
    <ContextMenuHost>
      <Breadcrumb {...props} />
    </ContextMenuHost>,
  );
  return props;
};

test('Breadcrumb shows Overview › canvas › board', () => {
  show();
  const crumb = screen.getByTestId('breadcrumb');
  expect(crumb.textContent).toBe('Overview›Operations›Delivery');
  expect(screen.getByTestId('breadcrumb-overview').getAttribute('href')).toBe('/');
  // The board segment is the focused board's title, in a <strong> the specs find, with the full title on hover.
  const strong = crumb.querySelector('strong');
  expect(strong?.textContent).toBe('Delivery');
  expect(strong?.getAttribute('title')).toBe('Delivery');
});

test('before the list arrives the canvas segment shows the id; without a focused board there is no board segment', () => {
  show({ canvases: [], board: null });
  expect(screen.getByTestId('breadcrumb').textContent).toBe('Overview›ops');
});

test('the canvas segment lists the other canvases and navigates', () => {
  const { go } = show();
  fireEvent.click(screen.getByTestId('breadcrumb-canvas'));
  const menu = screen.getByRole('menu', { name: 'Canvases' });
  expect([...menu.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent)).toEqual([
    'Default canvas',
    'Sales',
  ]);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sales' }));
  expect(go).toHaveBeenCalledWith('/?canvas=sales');
  expect(screen.queryByRole('menu')).toBeNull();
});

test('the board segment fits the board', () => {
  const { onFitBoard } = show();
  fireEvent.click(screen.getByRole('button', { name: 'Delivery' }));
  expect(onFitBoard).toHaveBeenCalledTimes(1);
});
