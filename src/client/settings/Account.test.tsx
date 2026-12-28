// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SessionProvider } from '../session';
import { AccountBadge } from './Account';

const session = (orgAdmin: boolean, hasPassword = true) =>
  ({
    user: {
      id: 'u-1',
      name: 'Sam Signed',
      orgAdmin,
      email: null,
      kind: 'member',
      mustChangePassword: false,
      hasPassword,
    },
    oidc: null,
  }) as const;
/** Opens the badge's menu and picks an entry. */
const choose = (name: string) => {
  fireEvent.click(screen.getByTestId('account-menu-button'));
  fireEvent.click(screen.getByRole('menuitem', { name }));
};
const menuEntries = () => {
  fireEvent.click(screen.getByTestId('account-menu-button'));
  return screen.getAllByRole('menuitem').map((e) => e.textContent);
};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('[]', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('without the organisation admin flag: My tokens and no Users, and no Organisation admin tag', async () => {
  render(
    <SessionProvider session={session(false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  expect(menuEntries()).toEqual(['My tokens', 'Change password', 'Source code (AGPL-3.0)', 'Sign out']);
  fireEvent.click(screen.getByTestId('account-menu-button'));
  choose('My tokens');
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByRole('tab', { name: 'Users' })).toBeNull();
  expect(screen.queryByText('Organisation admin')).toBeNull();
  await within(dialog).findByText('No tokens yet');
  expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/tokens']);
});

test('Esc and the backdrop leave a secret on screen alone, until Done', async () => {
  const SECRET = 'sat_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const token = { id: 't-1', name: 'Agent', createdAt: '2026-10-31T07:18:14.521Z', lastUsedAt: null, revokedAt: null };
  fetchMock.mockImplementation(async (_path: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? new Response(JSON.stringify({ token, secret: SECRET, mcpUrl: 'https://b.example/mcp' }), { status: 201 })
      : new Response(JSON.stringify([token]), { status: 200 }),
  );
  render(
    <SessionProvider session={session(false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  choose('My tokens');
  fireEvent.change(screen.getByLabelText('New token name'), { target: { value: 'Agent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  await screen.findByText(SECRET);
  const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;

  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.pointerDown(backdrop);
  fireEvent.pointerUp(backdrop);
  fireEvent.mouseDown(backdrop);
  fireEvent.mouseUp(backdrop);
  fireEvent.click(backdrop);
  expect(screen.getByText(SECRET)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Esc is ignored from the moment the secret is on screen, with no gap', async () => {
  const SECRET = 'sat_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const token = { id: 't-1', name: 'Agent', createdAt: '2026-10-31T07:18:14.521Z', lastUsedAt: null, revokedAt: null };
  fetchMock.mockImplementation(async (_path: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? new Response(JSON.stringify({ token, secret: SECRET, mcpUrl: 'https://b.example/mcp' }), { status: 201 })
      : new Response(JSON.stringify([token]), { status: 200 }),
  );
  render(
    <SessionProvider session={session(false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  choose('My tokens');
  fireEvent.change(screen.getByLabelText('New token name'), { target: { value: 'Agent' } });
  // Presses Esc in the microtask right after React puts the secret in the page, before anything scheduled can run.
  let pressed = false;
  const watcher = new MutationObserver(() => {
    if (pressed || !document.body.textContent?.includes(SECRET)) return;
    pressed = true;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  await screen.findByText(SECRET);
  await waitFor(() => expect(pressed).toBe(true));
  watcher.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByText(SECRET)).toBeTruthy();
});

test('the close button still closes with a secret on screen', async () => {
  const token = { id: 't-1', name: 'Agent', createdAt: '2026-10-31T07:18:14.521Z', lastUsedAt: null, revokedAt: null };
  fetchMock.mockImplementation(async (_path: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? new Response(JSON.stringify({ token, secret: 'sat_x', mcpUrl: 'https://b.example/mcp' }), { status: 201 })
      : new Response(JSON.stringify([token]), { status: 200 }),
  );
  render(
    <SessionProvider session={session(false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  choose('My tokens');
  fireEvent.change(screen.getByLabelText('New token name'), { target: { value: 'Agent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  await screen.findByText('sat_x');
  fireEvent.click(screen.getByRole('button', { name: 'Close account' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body.textContent).not.toContain('sat_x');
});

test('an organisation admin is tagged so and also gets a Users link, and Esc closes the panel', async () => {
  render(
    <SessionProvider session={session(true)}>
      <AccountBadge />
    </SessionProvider>,
  );
  // Not on the badge itself: it sits in the toolbar, which stays one line. The tag is in its menu and the dialog.
  expect(screen.queryByText('Organisation admin')).toBeNull();
  expect(menuEntries()).toEqual([
    'My tokens',
    'Users',
    'Emergency override…',
    'Change password',
    'Source code (AGPL-3.0)',
    'Sign out',
  ]);
  expect(screen.getByTestId('account-menu').textContent).toContain('Organisation admin');
  // Users is a link to the Overview's Users tab, not a dialog section.
  const link = screen.getByRole('menuitem', { name: 'Users' });
  expect(link.getAttribute('href')).toBe('/?tab=users');
  fireEvent.click(screen.getByTestId('account-menu-button'));
  choose('My tokens');
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Organisation admin')).toBeTruthy();
  expect(dialog.closest('[data-no-shortcuts]')).not.toBeNull();
  expect(within(dialog).queryByRole('tab', { name: 'Users' })).toBeNull();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Change password opens its dialog, for an account with a password', async () => {
  render(
    <SessionProvider session={session(false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  choose('Change password');
  const dialog = await screen.findByRole('dialog', { name: 'Change password' });
  expect(within(dialog).getByLabelText('Current password')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('an account without a password here has no Change password', () => {
  render(
    <SessionProvider session={session(false, false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  expect(menuEntries()).toEqual(['My tokens', 'Source code (AGPL-3.0)', 'Sign out']);
});

test('the menu closes on Escape and on a press outside, and the badge stays one button with the name', () => {
  render(
    <SessionProvider session={session(false)}>
      <AccountBadge />
    </SessionProvider>,
  );
  const button = screen.getByTestId('account-menu-button');
  expect(button.textContent).toBe('Sam Signed');
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(button);
  expect(screen.getByRole('menu')).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(button);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
});
