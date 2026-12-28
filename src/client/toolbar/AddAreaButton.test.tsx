// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { CanvasToolsContext } from '../canvas/boardContexts';
import { AddAreaButton } from './CanvasToolbar';

afterEach(cleanup);

const show = (tools: { addArea: (() => void) | null; walking?: boolean }) =>
  render(
    <CanvasToolsContext.Provider value={tools}>
      <AddAreaButton />
    </CanvasToolsContext.Provider>,
  );

test('no button without addArea', () => {
  show({ addArea: null });
  expect(screen.queryByTestId('add-area')).toBeNull();
});

test('+ Area adds an area', () => {
  const addArea = vi.fn();
  show({ addArea });
  fireEvent.click(screen.getByTestId('add-area'));
  expect(addArea).toHaveBeenCalledTimes(1);
});

test('during a check-in walk + Area is disabled and adds nothing', () => {
  const addArea = vi.fn();
  show({ addArea, walking: true });
  const b = screen.getByTestId('add-area') as HTMLButtonElement;
  expect(b.disabled).toBe(true);
  expect(b.title).toBe('Areas are not added during a check-in');
  fireEvent.click(b);
  expect(addArea).not.toHaveBeenCalled();
});
