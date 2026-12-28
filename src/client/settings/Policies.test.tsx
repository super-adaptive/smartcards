// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiError } from '../api';
import { SessionProvider } from '../session';
import { testMe } from '../testSession';

const api = vi.hoisted(() => ({ setPolicy: vi.fn() }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), ...api }));

import { Policies } from './Policies';

afterEach(cleanup);
beforeEach(() => api.setPolicy.mockReset().mockResolvedValue({ createCanvas: 'orgAdmins', createBoard: 'members' }));

const show = (policies = { createCanvas: 'orgAdmins', createBoard: 'members' } as const) => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(
    <SessionProvider session={{ ...testMe(), policies }} refresh={refresh}>
      <Policies />
    </SessionProvider>,
  );
  return refresh;
};

test('shows the organisation defaults', () => {
  show();
  expect((screen.getByLabelText('Who may create a canvas') as HTMLSelectElement).value).toBe('orgAdmins');
  expect((screen.getByLabelText('Who may create a board') as HTMLSelectElement).value).toBe('members');
});

test('a changed policy is sent at once and the session is read again', async () => {
  const refresh = show();
  await userEvent.selectOptions(screen.getByLabelText('Who may create a board'), 'canvasAdmins');
  expect(api.setPolicy).toHaveBeenCalledWith('createBoard', 'canvasAdmins');
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});

test('the options are named in words', () => {
  show();
  const board = screen.getByLabelText('Who may create a board') as HTMLSelectElement;
  expect([...board.options].map((o) => o.textContent)).toEqual(['Members', 'Canvas admins of the canvas']);
  const canvas = screen.getByLabelText('Who may create a canvas') as HTMLSelectElement;
  expect([...canvas.options].map((o) => o.textContent)).toEqual(['Organisation admins', 'Members']);
});

test('a refusal is said', async () => {
  api.setPolicy.mockRejectedValueOnce(new ApiError(403, 'your role does not allow this'));
  show();
  await userEvent.selectOptions(screen.getByLabelText('Who may create a canvas'), 'members');
  expect((await screen.findByRole('alert')).textContent).toBe('Your role has changed: this was not saved.');
});
