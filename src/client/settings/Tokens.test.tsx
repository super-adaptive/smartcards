// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TokenList, Tokens } from './Tokens';

const SECRET = 'sat_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
interface Listed {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
const TOKEN: Listed = {
  id: 't-1',
  name: 'My agent',
  createdAt: '2026-10-31T07:18:14.521Z',
  lastUsedAt: null,
  revokedAt: null,
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let tokens: Listed[];
let fetchMock: ReturnType<typeof vi.fn>;
const writeText = vi.fn();

beforeEach(() => {
  tokens = [];
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/tokens' && init?.method === 'POST') {
      tokens = [TOKEN];
      return json({ token: TOKEN, secret: SECRET, mcpUrl: 'https://board.example.com/mcp' }, 201);
    }
    if (path === '/api/tokens') return json(tokens);
    if (path === '/api/tokens/t-1' && init?.method === 'DELETE') {
      tokens = [{ ...TOKEN, revokedAt: '2026-10-31T07:31:48.514Z' }];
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

async function create() {
  fireEvent.change(screen.getByLabelText('New token name'), { target: { value: 'My agent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  await screen.findByText(SECRET);
}

test('Tokens shows the secret once, with a copy button, and never again', async () => {
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  const log = vi.spyOn(console, 'log');
  const { unmount } = render(<Tokens />);
  await create();
  expect(screen.getByTestId('token-secret').textContent).toMatch(/shown only once/i);
  // How to connect an agent, next to the secret: Claude Code first, with the URL and this token filled in.
  const connect = screen.getByRole('region', { name: 'Connect an agent' });
  expect(within(connect).getByRole('button', { name: 'Claude Code', pressed: true })).toBeTruthy();
  const command = connect.querySelector('pre')?.textContent ?? '';
  expect(command).toContain('claude mcp add --transport http --scope user smartcards https://board.example.com/mcp');
  expect(command).toContain(`--header "Authorization: Bearer ${SECRET}"`);
  fireEvent.click(within(connect).getByRole('button', { name: 'Copy command' }));
  expect(writeText).toHaveBeenCalledWith(command);
  fireEvent.click(within(connect).getByRole('button', { name: 'Claude Desktop' }));
  expect(connect.querySelector('pre')?.textContent).toContain('mcp-remote');
  fireEvent.click(within(connect).getByRole('button', { name: 'Other clients' }));
  expect(connect.querySelector('pre')?.textContent).toBe(
    `https://board.example.com/mcp\nAuthorization: Bearer ${SECRET}`,
  );
  writeText.mockClear();

  fireEvent.click(screen.getByRole('button', { name: 'Copy token' }));
  expect(writeText).toHaveBeenCalledWith(SECRET);
  await screen.findByRole('button', { name: 'Copied' });

  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(document.body.textContent).not.toContain(SECRET);

  unmount();
  render(<Tokens />);
  await screen.findByText('My agent');
  expect(document.body.textContent).not.toContain(SECRET);
  expect(setItem).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  setItem.mockRestore();
  log.mockRestore();
});

test('a clipboard that refuses says so and leaves the secret in view', async () => {
  writeText.mockRejectedValueOnce(new Error('denied'));
  render(<Tokens />);
  await create();
  fireEvent.click(screen.getByRole('button', { name: 'Copy token' }));
  await screen.findByText(/select it and copy by hand/i);
  expect(screen.getByText(SECRET)).toBeTruthy();
});

test('the list shows 24-hour times and revoking takes a second click', async () => {
  tokens = [TOKEN];
  render(<Tokens />);
  const row = (await screen.findByText('My agent')).closest('li') as HTMLElement;
  expect(row.textContent).toMatch(/\d{2}:18/);
  expect(row.textContent).toContain('Never');

  fireEvent.click(within(row).getByRole('button', { name: 'Revoke My agent' }));
  expect(fetchMock).not.toHaveBeenCalledWith('/api/tokens/t-1', expect.anything());
  fireEvent.click(within(row).getByRole('button', { name: 'Confirm revoking My agent' }));
  await waitFor(() => expect(row.textContent).toContain('Revoked'));
  expect(within(row).queryByRole('button', { name: /Revoke/ })).toBeNull();
});

test('a list that failed to load recovers on the next load', async () => {
  let fail = true;
  const load = async () => {
    if (fail) throw new Error('internal error');
    return [TOKEN];
  };
  const { rerender } = render(<TokenList load={load} version={0} />);
  expect((await screen.findByRole('alert')).textContent).toBe('internal error');
  fail = false;
  rerender(<TokenList load={load} version={1} />);
  await screen.findByText('My agent');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a refusal shows inline and keeps the name typed', async () => {
  fetchMock.mockImplementation(async (_path: string, init?: RequestInit) =>
    init?.method === 'POST' ? json({ error: 'a token needs a name' }, 400) : json([]),
  );
  render(<Tokens />);
  fireEvent.change(screen.getByLabelText('New token name'), { target: { value: 'x' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  expect((await screen.findByRole('alert')).textContent).toBe('a token needs a name');
  expect((screen.getByLabelText('New token name') as HTMLInputElement).value).toBe('x');
});
