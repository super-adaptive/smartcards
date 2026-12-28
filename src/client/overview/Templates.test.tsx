// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TemplateSummary } from '../api';
import { Templates } from './Templates';

const BUILT_IN: TemplateSummary = {
  id: 'builtin-act-and-respond',
  name: 'Act & Respond',
  description: 'The routine',
  boardType: 'main',
  version: 1,
  builtIn: true,
  outline: { lanes: ['Inbox'], types: ['Action'] },
};
const MINE: TemplateSummary = {
  id: 'mt',
  name: 'MT template',
  description: 'ours',
  boardType: 'main',
  version: 3,
  builtIn: false,
  outline: { lanes: ['Now', 'Later'], types: [] },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/templates') return json([BUILT_IN, MINE]);
    if (path === '/api/templates/mt' && init?.method === 'PATCH')
      return json({ ...MINE, ...JSON.parse(init.body as string) });
    if (path === '/api/templates/mt' && init?.method === 'DELETE') return new Response(null, { status: 204 });
    return json({ error: 'not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('lists built-ins first, marked Built in and without actions', async () => {
  render(<Templates />);
  const items = await screen.findAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(within(items[0] as HTMLElement).getByText('Act & Respond')).toBeTruthy();
  expect(within(items[0] as HTMLElement).getByText('Built in')).toBeTruthy();
  expect(within(items[0] as HTMLElement).queryByRole('button')).toBeNull();
  expect(within(items[1] as HTMLElement).getByText('MT template')).toBeTruthy();
  expect(within(items[1] as HTMLElement).getByText('Lanes: Now, Later')).toBeTruthy();
});

test('renames and describes an organisation template', async () => {
  render(<Templates />);
  const row = (await screen.findByText('MT template')).closest('li') as HTMLElement;
  await userEvent.click(within(row).getByRole('button', { name: 'Edit MT template' }));
  const name = within(row).getByLabelText('Name');
  await userEvent.clear(name);
  await userEvent.type(name, 'Team template');
  await userEvent.click(within(row).getByRole('button', { name: 'Save' }));
  await screen.findByText('Team template');
  const patch = fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH');
  expect(patch?.[0]).toBe('/api/templates/mt');
  expect(JSON.parse(patch?.[1].body)).toEqual({ name: 'Team template', description: 'ours' });
});

test('deletes after a confirmation that says boards keep their setup', async () => {
  render(<Templates />);
  const row = (await screen.findByText('MT template')).closest('li') as HTMLElement;
  await userEvent.click(within(row).getByRole('button', { name: 'Delete MT template' }));
  expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);
  expect(within(row).getByText('Delete template "MT template"? Boards made from it keep their setup.')).toBeTruthy();
  await userEvent.click(within(row).getByRole('button', { name: 'Confirm deleting MT template' }));
  await waitFor(() => expect(screen.queryByText('MT template')).toBeNull());
});

test('shows a refusal inline', async () => {
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    path === '/api/templates' && !init?.method
      ? json([MINE])
      : json({ error: 'a template named "X" already exists' }, 409),
  );
  render(<Templates />);
  const row = (await screen.findByText('MT template')).closest('li') as HTMLElement;
  await userEvent.click(within(row).getByRole('button', { name: 'Edit MT template' }));
  await userEvent.click(within(row).getByRole('button', { name: 'Save' }));
  expect((await within(row).findByRole('alert')).textContent).toBe('a template named "X" already exists');
});

test('the delete confirmation can be cancelled, by button or Escape', async () => {
  render(<Templates />);
  const row = (await screen.findByText('MT template')).closest('li') as HTMLElement;
  await userEvent.click(within(row).getByRole('button', { name: 'Delete MT template' }));
  await userEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
  expect(within(row).queryByRole('button', { name: 'Confirm deleting MT template' })).toBeNull();
  expect(within(row).getByRole('button', { name: 'Delete MT template' })).toBeTruthy();
  await userEvent.click(within(row).getByRole('button', { name: 'Delete MT template' }));
  await userEvent.keyboard('{Escape}');
  expect(within(row).queryByRole('button', { name: 'Confirm deleting MT template' })).toBeNull();
  expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'DELETE')).toBe(false);
});

test('the description input is capped at 2000 characters', async () => {
  render(<Templates />);
  const row = (await screen.findByText('MT template')).closest('li') as HTMLElement;
  await userEvent.click(within(row).getByRole('button', { name: 'Edit MT template' }));
  expect(within(row).getByLabelText('Description').getAttribute('maxlength')).toBe('2000');
});
