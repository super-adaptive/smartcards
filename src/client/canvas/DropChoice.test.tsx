// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { type Shortcuts, useShortcuts } from '../interaction/useShortcuts';
import { DropChoice } from './DropChoice';

/** The board's own keys (N, ⌘Z, Esc …), as the canvas listens for them. */
function Board({ shortcuts }: { shortcuts: Shortcuts }) {
  useShortcuts(shortcuts);
  return null;
}

describe('DropChoice (M10)', () => {
  afterEach(cleanup);
  const open = (props: { move?: () => void; clone?: () => void } = { move: vi.fn(), clone: vi.fn() }) => {
    const onClose = vi.fn();
    render(<DropChoice at={{ x: 40, y: 50 }} {...props} onClose={onClose} />);
    return onClose;
  };
  const labels = () => Array.from(screen.getByTestId('drop-choice').querySelectorAll('button'), (b) => b.textContent);

  test('it offers Move here (M), Clone here (C) and Cancel (Esc), at the drop point', () => {
    open();
    expect(labels()).toEqual(['Move here (M)', 'Clone here (C)', 'Cancel (Esc)']);
    const el = screen.getByTestId('drop-choice');
    expect(el.style.left).toBe('40px');
    expect(el.style.top).toBe('50px');
  });

  test('only the choices given are shown; Cancel always is', () => {
    open({ clone: vi.fn() });
    expect(labels()).toEqual(['Clone here (C)', 'Cancel (Esc)']);
  });

  test('M and C pick without a click, and close it', () => {
    const move = vi.fn();
    const clone = vi.fn();
    const onClose = open({ move, clone });
    fireEvent.keyDown(window, { key: 'm' });
    expect(move).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'C' });
    expect(clone).toHaveBeenCalledTimes(1);
  });

  test('a key for a choice that is not offered does nothing', () => {
    const clone = vi.fn();
    const onClose = open({ clone });
    fireEvent.keyDown(window, { key: 'm' });
    expect(onClose).not.toHaveBeenCalled();
  });

  test('Esc, Cancel and a press outside close it without picking', async () => {
    const move = vi.fn();
    const onEsc = open({ move });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onEsc).toHaveBeenCalledTimes(1);
    cleanup();

    const onCancel = open({ move });
    await userEvent.click(screen.getByRole('menuitem', { name: 'Cancel (Esc)' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    cleanup();

    const onOutside = open({ move });
    fireEvent.pointerDown(document.body);
    expect(onOutside).toHaveBeenCalledTimes(1);
    expect(move).not.toHaveBeenCalled();
  });

  test('while open, N makes no card and cancels it; no other key reaches the board either', () => {
    const board = { onNewCard: vi.fn(), onFlip: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onEscape: vi.fn() };
    render(<Board shortcuts={board} />);
    const move = vi.fn();
    const onClose = open({ move });
    fireEvent.keyDown(window, { key: 'n' });
    expect(board.onNewCard).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(move).not.toHaveBeenCalled();
    // A lone modifier neither closes it nor reaches the board; the chord it starts (⌘Z) cancels it, and nothing is undone.
    fireEvent.keyDown(window, { key: 'Meta', metaKey: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(board.onUndo).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(board.onEscape).not.toHaveBeenCalled();
    // Once it is gone, the board has its keys back.
    cleanup();
    render(<Board shortcuts={board} />);
    fireEvent.keyDown(window, { key: 'n' });
    expect(board.onNewCard).toHaveBeenCalledTimes(1);
  });

  test('a click on a choice picks it', async () => {
    const clone = vi.fn();
    const onClose = open({ clone });
    await userEvent.click(screen.getByRole('menuitem', { name: 'Clone here (C)' }));
    expect(clone).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('it is no modal: no backdrop, nothing but the pop-up itself is drawn', () => {
    const { container } = render(<DropChoice at={{ x: 0, y: 0 }} move={vi.fn()} onClose={vi.fn()} />);
    const el = screen.getByTestId('drop-choice');
    expect(el.getAttribute('aria-modal')).toBeNull();
    expect(document.querySelectorAll('.backdrop, [class*="backdrop"], [aria-modal]')).toHaveLength(0);
    // Rendered in place (the caller decides where), as one element.
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild).toBe(el);
  });
});
