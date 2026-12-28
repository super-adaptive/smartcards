// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Area } from '../../shared/areas';
import type { CanvasCommand } from '../../shared/canvas';
import { AreaEditor } from './AreaEditor';

afterEach(cleanup);

const AREA: Area = {
  id: 'a1',
  title: 'Payments',
  description: 'Money',
  image: 'data:image/png;base64,iVBORw0KGgo=',
  x: 0,
  y: 0,
  width: 1900,
  height: 1100,
};

function setup(over: Partial<Parameters<typeof AreaEditor>[0]> = {}) {
  const send = vi.fn<(c: CanvasCommand) => void>();
  const onFit = vi.fn();
  const onClose = vi.fn();
  const props = { area: AREA, members: 2, anchor: { left: 10, bottom: 10 }, send, onFit, onClose, ...over };
  const ui = (p: typeof props) => <AreaEditor {...p} />;
  const view = render(ui(props));
  return { send, onFit, onClose, rerender: (next: Partial<typeof props>) => view.rerender(ui({ ...props, ...next })) };
}
const lastSent = (send: ReturnType<typeof vi.fn>) => send.mock.calls.at(-1)?.[0] as CanvasCommand;

test('typing a title and leaving the field sends one area.update with it trimmed', () => {
  const { send } = setup();
  const title = screen.getByLabelText('Area title');
  fireEvent.change(title, { target: { value: '  Billing  ' } });
  expect(send).not.toHaveBeenCalled();
  fireEvent.blur(title);
  expect(send).toHaveBeenCalledTimes(1);
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { title: 'Billing' } });
});

test('Enter in the title saves it', () => {
  const { send } = setup();
  const title = screen.getByLabelText('Area title');
  title.focus();
  fireEvent.change(title, { target: { value: 'Billing' } });
  fireEvent.keyDown(title, { key: 'Enter' });
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { title: 'Billing' } });
});

test('an empty title keeps the old one and sends nothing', () => {
  const { send } = setup();
  const title = screen.getByLabelText<HTMLInputElement>('Area title');
  fireEvent.change(title, { target: { value: '   ' } });
  fireEvent.blur(title);
  expect(send).not.toHaveBeenCalled();
  expect(title.value).toBe('Payments');
});

test('a description is saved on blur, and emptied it clears with null', () => {
  const { send } = setup();
  const d = screen.getByLabelText('Area description');
  fireEvent.change(d, { target: { value: '' } });
  fireEvent.blur(d);
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { description: null } });
});

test('choosing an icon sends { icon }; removing the logo sends { image: null }; a tint sends { color }', () => {
  const { send } = setup();
  fireEvent.click(screen.getByLabelText('Icon Users'));
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { icon: 'Users' } });
  fireEvent.click(screen.getByText('Remove logo'));
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { image: null } });
  fireEvent.click(screen.getByLabelText('Teal'));
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { color: 'teal' } });
  fireEvent.click(screen.getByLabelText('No colour'));
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { color: null } });
});

test('an SVG upload shows the message and sends nothing', async () => {
  const { send } = setup();
  const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
  fireEvent.change(screen.getByLabelText('Upload logo'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Use a PNG, JPEG or WebP image.'));
  expect(send).not.toHaveBeenCalled();
});

test('Fit to boards is disabled without members and calls onFit with them', () => {
  const { onFit } = setup({ members: 0 });
  expect((screen.getByTestId('fit-area') as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  const again = setup();
  fireEvent.click(screen.getByTestId('fit-area'));
  expect(again.onFit).toHaveBeenCalledTimes(1);
  expect(onFit).not.toHaveBeenCalled();
});

test('during a walk Fit to boards is disabled, and text and look edits still work', () => {
  const { send, onFit } = setup({ walking: true });
  const fit = screen.getByTestId('fit-area') as HTMLButtonElement;
  expect(fit.disabled).toBe(true);
  fireEvent.click(fit);
  expect(onFit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Teal'));
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { color: 'teal' } });
});

test('Delete names how many boards stay, sends area.remove and closes; it is never refused', () => {
  const { send, onClose } = setup({ members: 3 });
  expect(screen.getByTestId('area-editor').textContent).toContain('Its 3 boards stay where they are');
  fireEvent.click(screen.getByTestId('delete-area'));
  expect(lastSent(send)).toEqual({ type: 'area.remove', areaId: 'a1' });
  expect(onClose).toHaveBeenCalled();
});

test('Delete says nothing about boards when there are none, and has no move buttons', () => {
  setup({ members: 0 });
  expect(screen.getByTestId('area-editor').textContent).not.toContain('stay where they are');
  expect(screen.queryByLabelText(/Move/)).toBeNull();
});

test('a field not typed in follows a remote title change', () => {
  const { rerender, send } = setup();
  rerender({ area: { ...AREA, title: 'Remote', description: 'Changed' } });
  expect(screen.getByLabelText<HTMLInputElement>('Area title').value).toBe('Remote');
  expect(screen.getByLabelText<HTMLTextAreaElement>('Area description').value).toBe('Changed');
  fireEvent.blur(screen.getByLabelText('Area title'));
  expect(send).not.toHaveBeenCalled();
});

test('Esc closes it, saving what was typed first', () => {
  const { send, onClose } = setup();
  const title = screen.getByLabelText('Area title');
  title.focus();
  fireEvent.change(title, { target: { value: 'Billing' } });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(lastSent(send)).toEqual({ type: 'area.update', areaId: 'a1', patch: { title: 'Billing' } });
  expect(onClose).toHaveBeenCalled();
});

test('autoFocusTitle focuses the title with its text selected', () => {
  setup({ autoFocusTitle: true });
  const title = screen.getByLabelText<HTMLInputElement>('Area title');
  expect(document.activeElement).toBe(title);
  expect(title.selectionStart).toBe(0);
  expect(title.selectionEnd).toBe(title.value.length);
});

test('title and description have the limits the server holds', () => {
  setup();
  expect(screen.getByLabelText<HTMLInputElement>('Area title').maxLength).toBe(120);
  expect(screen.getByLabelText<HTMLTextAreaElement>('Area description').maxLength).toBe(2000);
});

test('the popover stays on screen when its anchor is near or past the window edge', () => {
  setup({ anchor: { left: 99999, bottom: 99999 } });
  const editor = screen.getByTestId('area-editor');
  expect(Number.parseInt(editor.style.left, 10)).toBeLessThanOrEqual(window.innerWidth - 8);
  expect(Number.parseInt(editor.style.top, 10)).toBeLessThanOrEqual(window.innerHeight - 8);
  expect(Number.parseInt(editor.style.top, 10)).toBeGreaterThanOrEqual(8);
});
