// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { DropChoice } from '../canvas/DropChoice';
import { cardPointerAction } from './gestures';
import { type Shortcuts, useShortcuts } from './useShortcuts';

afterEach(cleanup);

function Harness({ handlers }: { handlers: Shortcuts }) {
  useShortcuts(handlers);
  return (
    <>
      <input aria-label="title" />
      <div data-no-shortcuts="">
        <button type="button">inside</button>
      </div>
      <button type="button">Outside</button>
      <div contentEditable suppressContentEditableWarning data-testid="ce" />
    </>
  );
}

const base = (): Shortcuts => ({
  onNewCard: vi.fn(),
  onFlip: vi.fn(),
  onUndo: vi.fn(),
  onRedo: vi.fn(),
  onEscape: vi.fn(),
});

function setup() {
  const h = {
    onNewCard: vi.fn(),
    onFlip: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onEscape: vi.fn(),
    onDelete: vi.fn(),
    onSettings: vi.fn(),
  };
  const view = render(<Harness handlers={h} />);
  return { h, view };
}

test('shortcuts fire from the page', async () => {
  const { h } = setup();
  await userEvent.keyboard('nf{Escape}');
  await userEvent.keyboard('{Meta>}z{/Meta}');
  await userEvent.keyboard('{Shift>}{Meta>}z{/Meta}{/Shift}');
  expect(h.onNewCard).toHaveBeenCalledTimes(1);
  expect(h.onFlip).toHaveBeenCalledTimes(1);
  expect(h.onEscape).toHaveBeenCalledTimes(1);
  expect(h.onUndo).toHaveBeenCalledTimes(1);
  expect(h.onRedo).toHaveBeenCalledTimes(1);
});

test('shortcuts ignored inside editable elements', async () => {
  const { h, view } = setup();
  const input = view.getByLabelText('title');
  await userEvent.click(input);
  await userEvent.keyboard('nf');
  await userEvent.keyboard('{Meta>}z{/Meta}');
  expect((input as HTMLInputElement).value).toContain('nf');
  expect(h.onNewCard).not.toHaveBeenCalled();
  expect(h.onFlip).not.toHaveBeenCalled();
  expect(h.onUndo).not.toHaveBeenCalled();

  const ce = view.getByTestId('ce');
  ce.focus();
  await userEvent.keyboard('n');
  expect(h.onNewCard).not.toHaveBeenCalled();
});

test('Backspace reaches onDelete only outside editable elements', async () => {
  const { h, view } = setup();
  await userEvent.keyboard('{Backspace}');
  expect(h.onDelete).toHaveBeenCalledTimes(1);
  await userEvent.click(view.getByLabelText('title'));
  await userEvent.keyboard('{Backspace}');
  expect(h.onDelete).toHaveBeenCalledTimes(1);
});

test('cardPointerAction maps modifiers', () => {
  const base = { ctrlKey: false, altKey: false, metaKey: false, button: 0 };
  expect(cardPointerAction({ ...base, type: 'contextmenu', ctrlKey: true })).toBe('statusPopup');
  expect(cardPointerAction({ ...base, type: 'click', altKey: true })).toBe('toggleDone');
  expect(cardPointerAction({ ...base, type: 'click' })).toBe('flip');
  expect(cardPointerAction({ ...base, type: 'contextmenu' })).toBe('none');
  expect(cardPointerAction({ ...base, type: 'click', metaKey: true })).toBe('openModal');
  expect(cardPointerAction({ ...base, type: 'click', button: 2 })).toBe('none');
});

test('keys do nothing while focus is inside a no-shortcuts zone (the settings panel)', async () => {
  const { h } = setup();
  await userEvent.click(screen.getByRole('button', { name: 'inside' }));
  await userEvent.keyboard('{Meta>}z{/Meta}');
  await userEvent.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}');
  await userEvent.keyboard('n');
  await userEvent.keyboard('{Backspace}');
  expect(h.onUndo).not.toHaveBeenCalled();
  expect(h.onRedo).not.toHaveBeenCalled();
  expect(h.onNewCard).not.toHaveBeenCalled();
  expect(h.onDelete).not.toHaveBeenCalled();
});

test('walk keys: → and Space step forward, ← back, only with handlers and never while typing', async () => {
  const onNext = vi.fn();
  const onPrev = vi.fn();
  const base = { onNewCard: vi.fn(), onFlip: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onEscape: vi.fn() };
  const view = render(<Harness handlers={{ ...base, onNext, onPrev }} />);
  await userEvent.keyboard('{ArrowRight}{ArrowLeft} ');
  expect(onNext).toHaveBeenCalledTimes(2);
  expect(onPrev).toHaveBeenCalledTimes(1);
  await userEvent.click(view.getByLabelText('title'));
  await userEvent.keyboard('{ArrowRight} ');
  expect(onNext).toHaveBeenCalledTimes(2);

  // Without walk handlers (no check-in) Space keeps its default action.
  cleanup();
  render(<Harness handlers={base} />);
  const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  window.dispatchEvent(space);
  expect(space.defaultPrevented).toBe(false);
});

test('⌘, and Ctrl+, open the settings, never while typing', async () => {
  const { h, view } = setup();
  await userEvent.keyboard('{Meta>},{/Meta}');
  await userEvent.keyboard('{Control>},{/Control}');
  expect(h.onSettings).toHaveBeenCalledTimes(2);
  await userEvent.keyboard(',');
  expect(h.onSettings).toHaveBeenCalledTimes(2);
  await userEvent.click(view.getByLabelText('title'));
  await userEvent.keyboard('{Meta>},{/Meta}');
  view.getByRole('button', { name: 'inside' }).focus();
  await userEvent.keyboard('{Control>},{/Control}');
  expect(h.onSettings).toHaveBeenCalledTimes(2);
});

test('read-only: N, ⌘Z, ⇧⌘Z and Delete do nothing, the keys that only look still work', async () => {
  const h = {
    onNewCard: vi.fn(),
    onFlip: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onEscape: vi.fn(),
    onDelete: vi.fn(),
  };
  render(<Harness handlers={{ ...h, readOnly: true }} />);
  await userEvent.keyboard('n{Meta>}z{/Meta}{Shift>}{Meta>}z{/Meta}{/Shift}{Delete}{Backspace}');
  expect(h.onNewCard).not.toHaveBeenCalled();
  expect(h.onUndo).not.toHaveBeenCalled();
  expect(h.onRedo).not.toHaveBeenCalled();
  expect(h.onDelete).not.toHaveBeenCalled();
  await userEvent.keyboard('f{Escape}');
  expect(h.onFlip).toHaveBeenCalledTimes(1);
  expect(h.onEscape).toHaveBeenCalledTimes(1);
});

test('without write access ⌥-click and ⌃-click mean nothing; flip and the modal stay', () => {
  const click = { altKey: false, ctrlKey: false, metaKey: false, button: 0, type: 'click' as const };
  expect(cardPointerAction({ ...click, altKey: true }, false)).toBe('none');
  expect(cardPointerAction({ ...click, ctrlKey: true }, false)).toBe('none');
  expect(cardPointerAction({ ...click, ctrlKey: true, type: 'contextmenu' }, false)).toBe('none');
  expect(cardPointerAction(click, false)).toBe('flip');
  expect(cardPointerAction({ ...click, metaKey: true }, false)).toBe('openModal');
  expect(cardPointerAction({ ...click, altKey: true }, true)).toBe('toggleDone');
});

test('V opens the views, never with a modifier (PR6-RF5)', async () => {
  const onViews = vi.fn();
  const base = { onNewCard: vi.fn(), onFlip: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onEscape: vi.fn() };
  render(<Harness handlers={{ ...base, onViews }} />);
  const v = new KeyboardEvent('keydown', { key: 'v', bubbles: true, cancelable: true });
  window.dispatchEvent(v);
  expect(onViews).toHaveBeenCalledTimes(1);
  // Kept from becoming text in the search field that takes the focus.
  expect(v.defaultPrevented).toBe(true);
  await userEvent.keyboard('{Shift>}V{/Shift}{Meta>}v{/Meta}{Control>}v{/Control}{Alt>}v{/Alt}');
  expect(onViews).toHaveBeenCalledTimes(1);
});

test('V does nothing while typing or in a no-shortcuts zone (PR6-RF5)', async () => {
  const onViews = vi.fn();
  const base = { onNewCard: vi.fn(), onFlip: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onEscape: vi.fn() };
  const view = render(<Harness handlers={{ ...base, onViews }} />);
  const input = view.getByLabelText('title');
  await userEvent.click(input);
  await userEvent.keyboard('v');
  expect((input as HTMLInputElement).value).toBe('v');
  view.getByTestId('ce').focus();
  await userEvent.keyboard('v');
  await userEvent.click(screen.getByRole('button', { name: 'inside' }));
  await userEvent.keyboard('v');
  expect(onViews).not.toHaveBeenCalled();
});

test('V does nothing during a check-in walk (PR6-RF5)', async () => {
  // The canvas passes no onViews while a walk runs: the key is then left alone, and no other key fires.
  const base = { onNewCard: vi.fn(), onFlip: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onEscape: vi.fn() };
  const onNext = vi.fn();
  const onGesture = vi.fn(() => true);
  render(<Harness handlers={{ ...base, onNext, onGesture }} />);
  const v = new KeyboardEvent('keydown', { key: 'v', bubbles: true, cancelable: true });
  window.dispatchEvent(v);
  expect(v.defaultPrevented).toBe(false);
  // v is reserved: a card type's gesture never gets it.
  expect(onGesture).not.toHaveBeenCalled();
  for (const fn of [...Object.values(base), onNext]) expect(fn).not.toHaveBeenCalled();
});

test('Enter accepts and Escape rejects the selected proposal', async () => {
  const onAccept = vi.fn();
  const onReject = vi.fn();
  const onEscape = vi.fn();
  render(<Harness handlers={{ ...base(), onAccept, onReject, onEscape }} />);
  await userEvent.keyboard('{Enter}');
  expect(onAccept).toHaveBeenCalledTimes(1);
  await userEvent.keyboard('{Escape}');
  expect(onReject).toHaveBeenCalledTimes(1);
  expect(onEscape).not.toHaveBeenCalled();
});

test('Tab and Shift+Tab cycle the pending proposals, and keep their default without any', async () => {
  const onCycle = vi.fn(() => true);
  const view = render(<Harness handlers={{ ...base(), onCycle }} />);
  await userEvent.tab();
  await userEvent.tab({ shift: true });
  expect(onCycle.mock.calls).toEqual([[1], [-1]]);
  view.unmount();
  // Nothing to cycle: Tab moves the focus as always.
  render(<Harness handlers={base()} />);
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByLabelText('title'));
});

test('Escape without a selected proposal does what it did', async () => {
  const onEscape = vi.fn();
  const onAccept = vi.fn();
  render(<Harness handlers={{ ...base(), onEscape }} />);
  await userEvent.keyboard('{Escape}{Enter}');
  expect(onEscape).toHaveBeenCalledTimes(1);
  expect(onAccept).not.toHaveBeenCalled();
});

test('Escape in an open DropChoice cancels the drop, not the proposal', async () => {
  const onReject = vi.fn();
  const onClose = vi.fn();
  render(
    <>
      <Harness handlers={{ ...base(), onReject, onAccept: vi.fn() }} />
      <DropChoice at={{ x: 0, y: 0 }} onClose={onClose} />
    </>,
  );
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onReject).not.toHaveBeenCalled();
});

test('Enter in the inline title edit is not an accept, and a focused button keeps Enter and Tab', async () => {
  const onAccept = vi.fn();
  const onCycle = vi.fn();
  const view = render(<Harness handlers={{ ...base(), onAccept, onCycle }} />);
  await userEvent.click(view.getByLabelText('title'));
  await userEvent.keyboard('{Enter}');
  expect(onAccept).not.toHaveBeenCalled();
  view.getByText('Outside').focus();
  await userEvent.keyboard('{Enter}');
  await userEvent.tab();
  expect(onAccept).not.toHaveBeenCalled();
  expect(onCycle).not.toHaveBeenCalled();
});

test('Tab keeps the browser default when onCycle does not take it', async () => {
  const onCycle = vi.fn(() => false);
  render(<Harness handlers={{ ...base(), onCycle }} />);
  await userEvent.tab();
  expect(onCycle).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(screen.getByLabelText('title'));
});

test('with no reject bound (legend open), Esc is onEscape and nothing is rejected', async () => {
  const onEscape = vi.fn();
  render(<Harness handlers={{ ...base(), onEscape }} />);
  await userEvent.keyboard('{Escape}');
  expect(onEscape).toHaveBeenCalledTimes(1);
});
