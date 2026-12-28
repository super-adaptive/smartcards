// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCanvasDoc } from '../shared/canvas';
import type { BoardRole as EffectiveRole } from '../shared/roles';
import { makeBoard } from '../shared/testing';
import type { Board } from '../shared/types';
import { App } from './App';
import { login, type Me } from './api';
import { SessionGate, SessionProvider, useMe, useSession } from './session';

const oidc = (orgAdmin = false): Me => ({
  user: {
    id: 'u-1',
    name: 'Sam Signed',
    orgAdmin,
    email: null,
    kind: 'member',
    mustChangePassword: false,
    hasPassword: false,
  },
  oidc: null,
});
/** What `/api/me` answers. */
const wire = (orgAdmin: boolean) => ({ user: { id: 'u-1', name: 'Sam Signed', orgAdmin }, oidc: null });
const wrapper = (session: Me) => (props: { children: ReactNode }) => (
  <SessionProvider session={session}>{props.children}</SessionProvider>
);

test('a component outside the session is a mistake, not a no-login mode', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => renderHook(() => useSession())).toThrow(/SessionProvider/);
  quiet.mockRestore();
});

test.each([
  [false, false],
  [true, true],
] as const)('organisation admin %s may manage users: %s', (orgAdmin, manage) => {
  const { result } = renderHook(() => useSession(), { wrapper: wrapper(oidc(orgAdmin)) });
  expect(result.current).toMatchObject({ canManageUsers: manage });
});

const seen: { current: ReturnType<typeof useSession> | null } = { current: null };
function Probe() {
  seen.current = useSession();
  return null;
}

test('refresh replaces the session', async () => {
  let answer = wire(false);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })),
  );
  render(
    <SessionGate>
      <Probe />
    </SessionGate>,
  );
  await waitFor(() => expect(seen.current?.canManageUsers).toBe(false));
  answer = wire(true);
  await act(async () => seen.current?.refresh());
  expect(seen.current?.canManageUsers).toBe(true);
  expect(seen.current?.session).toEqual(wire(true));
});

test('useMe is the signed-in account, so its id is the acting person', () => {
  const { result } = renderHook(() => useMe(), { wrapper: wrapper(oidc()) });
  expect(result.current.user.id).toBe('u-1');
});

// The whole page, with a fake server behind fetch and a socket that never opens.
class FakeSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send() {}
  close() {}
}

let board: Board;
let me: Response;
/** Your role on the board, in what `/api/me?canvas=default` answers. */
let role: EffectiveRole;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  board = makeBoard();
  role = 'editor';
  window.history.pushState({}, '', '/?board=b1');
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'DOMMatrixReadOnly',
    class {
      m22 = 1;
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/me') return me.clone();
      if (url === '/api/me?canvas=default')
        return json({ ...(await me.clone().json()), canvas: { role: 'member' }, roles: { [board.id]: role } });
      if (url.includes('/changes')) return json([]);
      if (url === '/api/people') return json([]);
      if (url === '/api/canvases') return json([]);
      if (url === '/api/canvases/default') return json(createCanvasDoc('default', 'Default canvas', '', null));
      if (url === '/api/boards?canvas=default') return json([{ id: board.id, title: board.title }]);
      return json(board);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('the signed-in person is me, with no picker', async () => {
  me = json(wire(false));
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Filters' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: "Who's driving?" })).toBeNull();
  expect(screen.getByText('Sam Signed')).toBeTruthy();
});

test('a viewer sees no create or edit controls', async () => {
  me = json(wire(false));
  role = 'viewer';
  render(<App />);
  await screen.findByRole('button', { name: 'Filters' });
  // Not before the roles are in: the board waits for them rather than showing an editor's controls first.
  await waitFor(() =>
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u) === '/api/me?canvas=default')).toBe(true),
  );
  for (const name of ['+ Lane', '+ Column', 'Settings', '▶ Start check-in', '+ value card'] as const) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  expect(screen.queryByRole('button', { name: 'Delete lane' })).toBeNull();
  expect(screen.queryByTestId('lane-resize')).toBeNull();
  expect(screen.queryByTestId('header-resize')).toBeNull();
});

test('an editor keeps the meeting controls, without Settings', async () => {
  me = json(wire(false));
  render(<App />);
  expect(await screen.findByRole('button', { name: '+ Lane' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '▶ Start check-in' })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: '+ value card' }).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
});

test('a board admin gets Settings', async () => {
  me = json(wire(false));
  role = 'admin';
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Settings' })).toBeTruthy();
});

test('a member makes canvases only under the members policy; a viewer-kind account never does', async () => {
  board = makeBoard();
  window.history.pushState({}, '', '/');
  const answer = (createCanvas: string, kind: string) => {
    me = json({
      ...wire(false),
      user: { ...wire(false).user, kind },
      policies: { createCanvas, createBoard: 'members' },
    });
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = String(input);
      if (path === '/api/me') return me.clone();
      if (path === '/api/canvases')
        return json([
          { id: 'default', name: 'Default canvas', description: '', version: 0, boards: 1, changedAt: null },
        ]);
      if (path.startsWith('/api/me?canvas=')) return json({ ...wire(false), canvas: { role: 'member' }, roles: {} });
      return json([]);
    });
  };
  answer('orgAdmins', 'member');
  const first = render(<App />);
  expect(await screen.findByText('Default canvas')).toBeTruthy();
  expect(screen.queryByTestId('new-canvas')).toBeNull();
  first.unmount();
  answer('members', 'viewer');
  const second = render(<App />);
  expect(await screen.findByText('Default canvas')).toBeTruthy();
  expect(screen.queryByTestId('new-canvas')).toBeNull();
  second.unmount();
  answer('members', 'member');
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Create canvas' })).toBeTruthy();
});

test('a 401 on any API call sends the browser to /auth/login', async () => {
  const go = vi.spyOn(login, 'go').mockImplementation(() => {});
  me = json({ ok: false, error: 'sign in required' }, 401);
  render(<App />);
  await waitFor(() => expect(go).toHaveBeenCalledWith('/?board=b1'));
});

test('a flagged password session is sent to change its password, back to this page afterwards', async () => {
  const go = vi.spyOn(login, 'changePassword').mockImplementation(() => {});
  me = json({ ok: false, error: 'password change required' }, 403);
  render(<App />);
  await waitFor(() => expect(go).toHaveBeenCalledWith('/?board=b1'));
});

test('signing out posts to /auth/logout and lands on the signed-out page, not on sign-in', async () => {
  const go = vi.spyOn(login, 'go').mockImplementation(() => {});
  const signedOut = vi.spyOn(login, 'signedOut').mockImplementation(() => {});
  window.history.pushState({}, '', '/');
  me = json(wire(false));
  vi.mocked(fetch).mockImplementation(async (input) => {
    const path = String(input);
    if (path === '/api/me') return me.clone();
    return path === '/auth/logout' ? new Response(null, { status: 204 }) : json([]);
  });
  render(<App />);
  fireEvent.click(await screen.findByTestId('account-menu-button'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
  await waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
  expect(fetch).toHaveBeenCalledWith('/auth/logout', expect.objectContaining({ method: 'POST' }));
  expect(go).not.toHaveBeenCalled();
});

test('a sign-out that fails says so and stays, rather than looking signed out', async () => {
  const signedOut = vi.spyOn(login, 'signedOut').mockImplementation(() => {});
  window.history.pushState({}, '', '/');
  me = json(wire(false));
  vi.mocked(fetch).mockImplementation(async (input) => {
    const path = String(input);
    if (path === '/api/me') return me.clone();
    return path === '/auth/logout' ? json({ ok: false, error: 'internal error' }, 500) : json([]);
  });
  render(<App />);
  fireEvent.click(await screen.findByTestId('account-menu-button'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/could not sign out/i);
  expect(signedOut).not.toHaveBeenCalled();
});

test('a ?board= that failed to load can be retried without a reload', async () => {
  me = json(wire(false));
  let down = true;
  const fetched = vi.mocked(fetch).getMockImplementation();
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    down && String(input) === '/api/boards/b1'
      ? json({ ok: false, error: 'storage is down' }, 500)
      : (fetched as typeof fetch)(input, init),
  );
  render(<App />);
  expect(await screen.findByText('storage is down')).toBeTruthy();
  down = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('button', { name: 'Filters' })).toBeTruthy();
});
