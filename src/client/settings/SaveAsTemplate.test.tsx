// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SaveAsTemplate } from './SaveAsTemplate';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const MINE = {
  id: 'mt',
  name: 'MT template',
  description: 'd',
  boardType: 'main',
  version: 3,
  builtIn: false,
  outline: { lanes: [], types: [] },
};
const BUILT = { ...MINE, id: 'builtin-x', name: 'Built', builtIn: true };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/templates' && !init?.method) return json([BUILT, MINE]);
    if (path === '/api/templates' && init?.method === 'POST') return json({ ...MINE, id: 'new' }, 201);
    if (path === '/api/templates/mt' && init?.method === 'PUT') return json({ ...MINE, version: 4 });
    return json({ error: 'nope' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('saves a new template from the board', async () => {
  const onSaved = vi.fn();
  render(<SaveAsTemplate boardId="b1" onSaved={onSaved} onClose={() => {}} />);
  await userEvent.type(screen.getByLabelText('Name'), 'MT template');
  await userEvent.type(screen.getByLabelText('Description'), 'ours');
  await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const post = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
  expect(JSON.parse(post?.[1].body)).toEqual({ fromBoard: 'b1', name: 'MT template', description: 'ours' });
});

test('replaces an organisation template (never a built-in)', async () => {
  const onSaved = vi.fn();
  render(<SaveAsTemplate boardId="b1" onSaved={onSaved} onClose={() => {}} />);
  await userEvent.click(await screen.findByRole('radio', { name: 'Replace "MT template"' }));
  expect(screen.queryByRole('radio', { name: /Built/ })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const put = fetchMock.mock.calls.find((c) => c[1]?.method === 'PUT');
  expect(put?.[0]).toBe('/api/templates/mt');
  expect(JSON.parse(put?.[1].body)).toEqual({ fromBoard: 'b1' });
});
