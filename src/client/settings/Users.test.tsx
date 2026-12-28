// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WithSession } from '../testSession';
import { Users } from './Users';

const ANN = {
  id: 'u-ann',
  name: 'Ann Admin',
  email: 'ann@example.com',
  orgAdmin: true,
  kind: 'member',
  disabled: false,
  mustChangePassword: false,
  local: true,
  lastLoginAt: '2026-10-31T07:18:14.521Z',
};
const BOB = { ...ANN, id: 'u-bob', name: 'Bob Viewer', email: null, orgAdmin: false };
const LAST_ADMIN = 'the last organisation admin cannot be removed or disabled';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let fetchMock: ReturnType<typeof vi.fn>;
let revokedAt: string | null;
const renderUsers = () =>
  render(
    <WithSession>
      <Users meId="u-ann" />
    </WithSession>,
  );

beforeEach(() => {
  revokedAt = null;
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/admin/users' && init?.method === 'POST') {
      const { email, name, kind, password } = JSON.parse(init.body as string);
      if (password.length < 10) return json({ error: 'Use at least 10 characters.' }, 400);
      return json({ ...BOB, id: 'u-cy', email, name, kind, mustChangePassword: true }, 201);
    }
    if (path === '/api/admin/users') return json([ANN, BOB]);
    if (path === '/api/admin/users/u-bob/password') return new Response(null, { status: 204 });
    if (path === '/api/admin/users/u-ann') return json({ error: LAST_ADMIN }, 409);
    if (path === '/api/admin/users/u-bob') return json({ ...BOB, ...JSON.parse(init?.body as string) });
    if (path === '/api/admin/users/u-bob/tokens') {
      return json([{ id: 't-1', name: 'Bob agent', createdAt: ANN.lastLoginAt, lastUsedAt: null, revokedAt }]);
    }
    if (path === '/api/tokens/t-1') {
      revokedAt = ANN.lastLoginAt;
      return new Response(null, { status: 204 });
    }
    return json({ error: 'not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rowOf = async (name: string) => (await screen.findByText(name)).closest('li') as HTMLElement;

test('Users shows the last-admin refusal inline', async () => {
  renderUsers();
  const row = await rowOf('Ann Admin');
  const box = screen.getByTestId('superadmin-u-ann') as HTMLInputElement;
  expect(box.checked).toBe(true);
  fireEvent.click(box);
  expect((await within(row).findByRole('alert')).textContent).toBe(LAST_ADMIN);
  expect(box.checked).toBe(true); // back to what the server holds

  fireEvent.click(within(row).getByRole('button', { name: 'Disable Ann Admin' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Confirm disabling Ann Admin' }));
  await waitFor(() => expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/admin/users/u-ann')).toHaveLength(2));
  expect((await within(row).findByRole('alert')).textContent).toBe(LAST_ADMIN);
  expect(within(row).queryByText('Disabled')).toBeNull();
});

test('the flag sends a orgAdmin patch and the row follows the answer', async () => {
  renderUsers();
  const row = await rowOf('Bob Viewer');
  const box = screen.getByTestId('superadmin-u-bob') as HTMLInputElement;
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  await waitFor(() => expect(box.checked).toBe(true));
  const call = fetchMock.mock.calls.find((c) => c[0] === '/api/admin/users/u-bob');
  expect(call?.[1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ orgAdmin: true }) });
  expect(row.textContent).not.toMatch(/refresh/i);
});

test('your own flag change says it applies straight away', async () => {
  fetchMock.mockImplementation(async (path: string) =>
    path === '/api/admin/users' ? json([ANN, BOB]) : json({ ...ANN, orgAdmin: false }),
  );
  renderUsers();
  const row = await rowOf('Ann Admin');
  fireEvent.click(screen.getByTestId('superadmin-u-ann'));
  expect(await within(row).findByText(/applies straight away/i)).toBeTruthy();
});

test('disabling and enabling go through the row, with 24-hour times', async () => {
  renderUsers();
  const row = await rowOf('Bob Viewer');
  expect(row.textContent).toMatch(/\d{2}:18/);
  fireEvent.click(within(row).getByRole('button', { name: 'Disable Bob Viewer' }));
  const patches = () => fetchMock.mock.calls.filter((c) => c[0] === '/api/admin/users/u-bob');
  expect(patches()).toEqual([]); // takes a second click, like revoking
  expect(within(row).queryByText(/signs you out/i)).toBeNull();
  fireEvent.click(within(row).getByRole('button', { name: 'Confirm disabling Bob Viewer' }));
  await within(row).findByRole('button', { name: 'Enable Bob Viewer' });
  expect(within(row).getByText('Disabled')).toBeTruthy();
  expect(patches()[0]?.[1]).toMatchObject({ body: JSON.stringify({ disabled: true }) });
});

test('disabling yourself takes the second click too, and says what it does', async () => {
  renderUsers();
  const row = await rowOf('Ann Admin');
  fireEvent.click(within(row).getByRole('button', { name: 'Disable Ann Admin' }));
  expect(within(row).getByText(/signs you out/i)).toBeTruthy();
  expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/admin/users/u-ann')).toEqual([]);
});

test('an admin opens someone’s tokens and revokes one', async () => {
  renderUsers();
  const row = await rowOf('Bob Viewer');
  fireEvent.click(within(row).getByRole('button', { name: 'Tokens of Bob Viewer' }));
  await within(row).findByText('Bob agent');
  fireEvent.click(within(row).getByRole('button', { name: 'Revoke Bob agent' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Confirm revoking Bob agent' }));
  await within(row).findByText(/^Revoked/);
  expect(fetchMock.mock.calls.some((c) => c[0] === '/api/tokens/t-1' && c[1]?.method === 'DELETE')).toBe(true);
});

test('a list that will not load says why', async () => {
  fetchMock.mockImplementation(async () => json({ error: 'internal error' }, 500));
  renderUsers();
  expect((await screen.findByRole('alert')).textContent).toBe('internal error');
});

test('the flag reads Organisation admin', async () => {
  renderUsers();
  const row = await rowOf('Bob Viewer');
  expect(within(row).getByLabelText('Organisation admin Bob Viewer')).toBe(screen.getByTestId('superadmin-u-bob'));
  expect(screen.getAllByText('Organisation admin').length).toBeGreaterThan(0);
  expect(screen.queryByText('Superadmin')).toBeNull();
});

test('New user creates a local account and adds its row', async () => {
  renderUsers();
  await rowOf('Bob Viewer');
  fireEvent.click(screen.getByRole('button', { name: 'New user' }));
  const form = screen.getByRole('form', { name: 'New user' });
  fireEvent.change(within(form).getByLabelText('E-mail'), { target: { value: 'cy@example.com' } });
  fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Cy Created' } });
  fireEvent.change(within(form).getByLabelText('Initial password'), { target: { value: 'short' } });
  fireEvent.change(within(form).getByLabelText('Kind'), { target: { value: 'viewer' } });
  expect((within(form).getByRole('option', { name: 'Member' }) as HTMLOptionElement).value).toBe('member');
  fireEvent.click(within(form).getByRole('button', { name: 'Create user' }));
  expect((await within(form).findByRole('alert')).textContent).toBe('Use at least 10 characters.');
  fireEvent.change(within(form).getByLabelText('Initial password'), { target: { value: 'long enough secret' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Create user' }));
  const row = await rowOf('Cy Created');
  expect(screen.queryByRole('form', { name: 'New user' })).toBeNull();
  expect((within(row).getByLabelText('Kind of Cy Created') as HTMLSelectElement).value).toBe('viewer');
  const sent = fetchMock.mock.calls.filter((c) => c[0] === '/api/admin/users' && c[1]?.method === 'POST');
  expect(JSON.parse(sent[1]?.[1].body)).toEqual({
    email: 'cy@example.com',
    name: 'Cy Created',
    password: 'long enough secret',
    kind: 'viewer',
  });
});

test('the Kind column sends kind on its own and follows the answer', async () => {
  renderUsers();
  const row = await rowOf('Bob Viewer');
  const kind = within(row).getByLabelText('Kind of Bob Viewer') as HTMLSelectElement;
  expect(kind.value).toBe('member');
  fireEvent.change(kind, { target: { value: 'viewer' } });
  await waitFor(() => expect(kind.value).toBe('viewer'));
  const call = fetchMock.mock.calls.find((c) => c[0] === '/api/admin/users/u-bob');
  expect(call?.[1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ kind: 'viewer' }) });
});

test('a refused kind shows on the row and the column keeps what the server holds', async () => {
  renderUsers();
  const row = await rowOf('Ann Admin');
  const kind = within(row).getByLabelText('Kind of Ann Admin') as HTMLSelectElement;
  fireEvent.change(kind, { target: { value: 'viewer' } });
  expect((await within(row).findByRole('alert')).textContent).toBe(LAST_ADMIN);
  expect(kind.value).toBe('member');
});

test('an account that signs in through its provider has no Reset password', async () => {
  const answer = fetchMock.getMockImplementation() as (path: string, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    path === '/api/admin/users' && init?.method !== 'POST' ? json([ANN, { ...BOB, local: false }]) : answer(path, init),
  );
  renderUsers();
  const bob = await rowOf('Bob Viewer');
  expect(within(bob).queryByRole('button', { name: 'Reset password of Bob Viewer' })).toBeNull();
  const ann = await rowOf('Ann Admin');
  expect(within(ann).getByRole('button', { name: 'Reset password of Ann Admin' })).toBeTruthy();
});

test('Reset password sets a new one and says what follows', async () => {
  renderUsers();
  const row = await rowOf('Bob Viewer');
  fireEvent.click(within(row).getByRole('button', { name: 'Reset password of Bob Viewer' }));
  fireEvent.change(within(row).getByLabelText('New password for Bob Viewer'), {
    target: { value: 'temporary secret 1' },
  });
  fireEvent.click(within(row).getByRole('button', { name: 'Set password' }));
  expect((await within(row).findByRole('status')).textContent).toBe(
    'Password set. Bob Viewer is signed out and must choose a new one at the next sign-in.',
  );
  const call = fetchMock.mock.calls.find((c) => c[0] === '/api/admin/users/u-bob/password');
  expect(call?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ password: 'temporary secret 1' }) });
  expect(within(row).queryByLabelText('New password for Bob Viewer')).toBeNull();
});

test('there is no per-canvas "Can view" any more, and the policies sit above the accounts', async () => {
  renderUsers();
  await rowOf('Bob Viewer');
  expect(screen.queryByText(/Can view/)).toBeNull();
  expect(screen.getByRole('heading', { name: 'Policies' })).toBeTruthy();
  expect(screen.getByLabelText('Who may create a board')).toBeTruthy();
});
