// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasDoc } from '../../shared/canvas';
import { ApiError } from '../api';

const api = vi.hoisted(() => ({ fetchPeople: vi.fn() }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { CanvasAdmins } from './CanvasAdmins';

afterEach(cleanup);
beforeEach(() =>
  api.fetchPeople.mockReset().mockResolvedValue([
    { id: 'u-ann', name: 'Ann', email: 'ann@example.test', kind: 'member', disabled: false },
    { id: 'u-dana', name: 'Dana', email: 'dana@example.test', kind: 'member', disabled: false },
    { id: 'u-vera', name: 'Vera', email: null, kind: 'viewer', disabled: false },
  ]),
);

const docOf = (admins: string[]) => ({ id: 'obeya', name: 'Obeya', admins }) as unknown as CanvasDoc;

test('adding Dana sends canvas.addAdmin; viewer accounts are not offered', async () => {
  const send = vi.fn().mockResolvedValue({});
  render(<CanvasAdmins doc={docOf(['u-ann'])} send={send} onClose={() => {}} />);
  const pick = (await screen.findByLabelText('Person to add')) as HTMLSelectElement;
  expect([...pick.options].map((o) => o.textContent)).toEqual(['Choose a person…', 'Dana']);
  await userEvent.selectOptions(pick, 'u-dana');
  await userEvent.click(screen.getByRole('button', { name: 'Add person' }));
  expect(send).toHaveBeenCalledWith({ type: 'canvas.addAdmin', userId: 'u-dana' });
});

test('the last canvas admin cannot be removed, another can', async () => {
  const send = vi.fn().mockResolvedValue({});
  const { rerender } = render(<CanvasAdmins doc={docOf(['u-ann'])} send={send} onClose={() => {}} />);
  const only = within(await screen.findByTestId('canvas-admin-u-ann')).getByRole('button', {
    name: 'Remove',
  }) as HTMLButtonElement;
  expect(only.disabled).toBe(true);
  expect(only.title).toBe('A canvas keeps at least one canvas admin');
  rerender(<CanvasAdmins doc={docOf(['u-ann', 'u-dana'])} send={send} onClose={() => {}} />);
  await userEvent.click(
    within(await screen.findByTestId('canvas-admin-u-dana')).getByRole('button', { name: 'Remove' }),
  );
  expect(send).toHaveBeenCalledWith({ type: 'canvas.removeAdmin', userId: 'u-dana' });
});

test('a refusal is said in the dialog', async () => {
  const send = vi.fn().mockRejectedValue(new ApiError(400, '"u-dana" is already a canvas admin'));
  render(<CanvasAdmins doc={docOf(['u-ann'])} send={send} onClose={() => {}} />);
  await userEvent.selectOptions(await screen.findByLabelText('Person to add'), 'u-dana');
  await userEvent.click(screen.getByRole('button', { name: 'Add person' }));
  expect((await screen.findByRole('alert')).textContent).toBe('"u-dana" is already a canvas admin');
});
