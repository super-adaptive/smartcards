// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChangePassword } from './ChangePassword';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let fetchMock: ReturnType<typeof vi.fn>;
let onClose: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
  onClose = vi.fn<() => void>();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fill(current: string, next: string, again = next) {
  const dialog = screen.getByRole('dialog', { name: 'Change password' });
  fireEvent.change(within(dialog).getByLabelText('Current password'), { target: { value: current } });
  fireEvent.change(within(dialog).getByLabelText('New password'), { target: { value: next } });
  fireEvent.change(within(dialog).getByLabelText('Repeat new password'), { target: { value: again } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Change password' }));
  return dialog;
}

test('sends current and next, then says the other sessions ended', async () => {
  render(<ChangePassword onClose={onClose} />);
  const dialog = fill('old password 123', 'a brand new password');
  expect((await within(dialog).findByRole('status')).textContent).toBe(
    'Password changed. Your other sessions are signed out.',
  );
  expect(fetchMock.mock.calls).toHaveLength(1);
  expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/me/password');
  expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
    method: 'POST',
    body: JSON.stringify({ current: 'old password 123', next: 'a brand new password' }),
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
  expect(onClose).toHaveBeenCalled();
});

test('a mismatch or a short password is said before anything is sent', async () => {
  render(<ChangePassword onClose={onClose} />);
  let dialog = fill('old password 123', 'a brand new password', 'a brand new passwort');
  expect((await within(dialog).findByRole('alert')).textContent).toBe('The new passwords do not match.');
  dialog = fill('old password 123', 'short');
  expect((await within(dialog).findByRole('alert')).textContent).toBe('Use at least 10 characters.');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a wrong current password and the limiter are said', async () => {
  fetchMock.mockImplementationOnce(async () => json({ ok: false, error: 'current password is wrong' }, 403));
  render(<ChangePassword onClose={onClose} />);
  let dialog = fill('not it at all', 'a brand new password');
  expect((await within(dialog).findByRole('alert')).textContent).toBe('The current password is wrong.');
  const limited = 'Too many failed sign-ins. Try again in 15 minutes.';
  fetchMock.mockImplementationOnce(async () => json({ ok: false, error: limited }, 429));
  dialog = fill('still not it', 'a brand new password');
  expect((await within(dialog).findByText(limited)).getAttribute('role')).toBe('alert');
});

test('Cancel and Esc close without sending', () => {
  render(<ChangePassword onClose={onClose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(fetchMock).not.toHaveBeenCalled();
});
