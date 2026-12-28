// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiError, type Me } from '../api';
import { SessionProvider } from '../session';
import { testMe } from '../testSession';

const api = vi.hoisted(() => ({ startOverride: vi.fn(), stopOverride: vi.fn() }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { OverrideBanner, OverrideDialog } from './Override';

afterEach(cleanup);
beforeEach(() => {
  api.startOverride.mockReset().mockResolvedValue({ id: 'o-1', until: '2026-11-11T11:00:00' });
  api.stopOverride.mockReset().mockResolvedValue(undefined);
});

const inSession = (ui: React.ReactElement, me: Me = testMe(), refresh = vi.fn().mockResolvedValue(undefined)) => {
  render(
    <SessionProvider session={me} refresh={refresh}>
      {ui}
    </SessionProvider>,
  );
  return refresh;
};

test('Switch on stays disabled until the reason is not blank, then posts it', async () => {
  const onClose = vi.fn();
  const refresh = inSession(<OverrideDialog onClose={onClose} />);
  expect(screen.getByRole('heading', { name: 'Emergency override' })).toBeTruthy();
  expect(
    screen.getByText(
      'For one hour you act as board admin and canvas admin everywhere. Every change is logged with your reason.',
    ),
  ).toBeTruthy();
  const on = screen.getByRole('button', { name: 'Switch on' }) as HTMLButtonElement;
  expect(on.disabled).toBe(true);
  await userEvent.type(screen.getByLabelText('Reason'), '   ');
  expect(on.disabled).toBe(true);
  await userEvent.type(screen.getByLabelText('Reason'), 'Ann is away');
  expect(on.disabled).toBe(false);
  await userEvent.click(on);
  expect(api.startOverride).toHaveBeenCalledWith('Ann is away');
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(refresh).toHaveBeenCalled();
});

test('a refusal is said and the dialog stays', async () => {
  api.startOverride.mockRejectedValue(new ApiError(409, 'an override is already on'));
  const onClose = vi.fn();
  inSession(<OverrideDialog onClose={onClose} />);
  await userEvent.type(screen.getByLabelText('Reason'), 'Ann is away');
  await userEvent.click(screen.getByRole('button', { name: 'Switch on' }));
  expect((await screen.findByRole('alert')).textContent).toBe('an override is already on');
  expect(onClose).not.toHaveBeenCalled();
});

test('the banner names the end in 24-hour time and Stop ends the override', async () => {
  const refresh = inSession(<OverrideBanner />, { ...testMe(), override: { id: 'o-1', until: '2026-11-11T11:00:00' } });
  expect(screen.getByRole('status').textContent).toContain('Override on until 11:00');
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(api.stopOverride).toHaveBeenCalled();
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});

test('the session is read again when the override runs out, so the banner can go', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-11T10:00:00'));
    const refresh = inSession(<OverrideBanner />, {
      ...testMe(),
      override: { id: 'o-1', until: '2026-11-11T11:00:00' },
    });
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test('no banner without an override', () => {
  inSession(<OverrideBanner />, { ...testMe(), override: null });
  expect(screen.queryByRole('status')).toBeNull();
});
