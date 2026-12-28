// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasDoc } from '../../shared/canvas';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { BoardRole as EffectiveRole } from '../../shared/roles';
import { asPerson, makeBoard } from '../../shared/testing';
import type { Id } from '../../shared/types';
import { type Me, sendCommand } from '../api';
import { useCanvas } from '../live/useCanvas';
import { SessionProvider } from '../session';
import {
  arrangesBoard,
  boardAccess,
  type Roles,
  RolesContext,
  useBoardAccess,
  useCanvasAccess,
  useRoles,
} from './roles';

const rolesOf = (roles: Record<Id, EffectiveRole>, over: Partial<Roles> = {}): Roles => ({
  roles: new Map(Object.entries(roles)),
  canvas: 'member',
  orgAdmin: false,
  override: null,
  policies: DEFAULT_POLICIES,
  ...over,
});

const withRoles = (value: Roles | null) => (props: { children: ReactNode }) => (
  <RolesContext.Provider value={value}>{props.children}</RolesContext.Provider>
);

test('useBoardAccess per board', () => {
  const roles = rolesOf({ v: 'viewer', e: 'editor', a: 'admin', named: 'viewer' });
  const access = (boardId: Id, value: Roles | null = roles) =>
    renderHook(() => useBoardAccess(boardId), { wrapper: withRoles(value) }).result.current;
  expect(access('v')).toMatchObject({ canWrite: false, canManageBoard: false, canApproveLinks: false });
  expect(access('e')).toMatchObject({ canWrite: true, canManageBoard: false, canApproveLinks: false });
  expect(access('a')).toMatchObject({ canWrite: true, canManageBoard: true, canApproveLinks: true });
  // A member on a board that lets only named editors write is its viewer: the server says so.
  expect(access('named')).toMatchObject({ canWrite: false, canManageBoard: false });
  // A board the roles don't know yet (made a moment ago) is nobody's until they are read again.
  expect(access('new')).toMatchObject({ canWrite: false, canManageBoard: false, canApproveLinks: false });
  // The organisation admin flag alone is no role on a board: the server's roles (with the override) say what it is.
  expect(access('new', rolesOf({}, { canvas: 'admin', orgAdmin: true }))).toMatchObject({ canWrite: false });
  // No context: every board writable.
  expect(access('v', null)).toMatchObject({ canWrite: true, canManageBoard: true, canApproveLinks: true });
});

test('useCanvasAccess follows the canvas role and the createBoard policy', () => {
  const access = (value: Roles | null) =>
    renderHook(() => useCanvasAccess(), { wrapper: withRoles(value) }).result.current;
  expect(access(rolesOf({}, { canvas: 'admin' }))).toEqual({ canManageCanvas: true, canCreateBoard: true });
  expect(access(rolesOf({}))).toEqual({ canManageCanvas: false, canCreateBoard: true });
  const strict = { ...DEFAULT_POLICIES, createBoard: 'canvasAdmins' as const };
  expect(access(rolesOf({}, { policies: strict }))).toEqual({ canManageCanvas: false, canCreateBoard: false });
  expect(access(rolesOf({}, { canvas: 'admin', policies: strict }))).toEqual({
    canManageCanvas: true,
    canCreateBoard: true,
  });
  expect(access(rolesOf({}, { canvas: 'viewer' }))).toEqual({ canManageCanvas: false, canCreateBoard: false });
  expect(access(null)).toEqual({ canManageCanvas: true, canCreateBoard: true });
});

test("a board's frame moves for its board admin or a canvas admin (arrangeBoard)", () => {
  const roles = (canvas: Roles['canvas']) => rolesOf({ a: 'admin', e: 'editor' }, { canvas });
  expect(arrangesBoard(roles('member'), 'a')).toBe(true);
  expect(arrangesBoard(roles('member'), 'e')).toBe(false);
  // A canvas admin arranges every board of the canvas, one with no admin of its own too.
  expect(arrangesBoard(roles('admin'), 'e')).toBe(true);
  expect(arrangesBoard(roles('admin'), 'new')).toBe(true);
  expect(arrangesBoard(roles('viewer'), 'e')).toBe(false);
  expect(arrangesBoard(null, 'e')).toBe(true);
});

// --- useRoles against a fake server -------------------------------------------------------------------------------
class FakeSocket {
  static all: FakeSocket[] = [];
  binaryType = '';
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason?: string }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send() {}
  close() {}
  message(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

const doc: CanvasDoc = {
  id: 'cv',
  name: 'Canvas',
  description: '',
  placements: {},
  areas: [],
  admins: [],
  views: [],
  links: [],
  version: 0,
  createdBy: null,
  deleted: null,
};
const board = { ...makeBoard(), id: 'b', canvasId: 'cv' };
const signedIn: Me = {
  user: {
    id: 'u-1',
    name: 'Sam',
    orgAdmin: false,
    email: null,
    kind: 'member',
    mustChangePassword: false,
    hasPassword: false,
  },
  oidc: null,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** What `/api/me?canvas=cv` answers now. */
let answer: { roles: Record<Id, EffectiveRole> };
/** While set, `/api/me?canvas=cv` answers this status instead. */
let meStatus: number | null;
const meCalls = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === '/api/me?canvas=cv').length;

beforeEach(() => {
  FakeSocket.all = [];
  answer = { roles: { b: 'viewer' } };
  meStatus = null;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/me?canvas=cv' && meStatus) return json({ error: 'storage is down' }, meStatus);
      if (url === '/api/me?canvas=cv') return json({ ...signedIn, ...answer });
      if (url === '/api/canvases/cv') return json(doc);
      if (url === '/api/boards?canvas=cv') return json([{ id: 'b', title: 'B', canvasId: 'cv' }]);
      if (url === '/api/boards/b/commands') return json({ error: 'your role does not allow this' }, 403);
      if (url.startsWith('/api/boards/b/changes')) return json([]);
      if (url === '/api/boards/b') return json(board);
      return json({ error: 'not found' }, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The canvas and the roles it provides, as CanvasView has them. */
function openCanvas() {
  return renderHook(
    () => {
      const canvas = useCanvas('cv', asPerson);
      return { canvas, roles: useRoles('cv', canvas.accessVersion) };
    },
    {
      wrapper: (props: { children: ReactNode }) => (
        <SessionProvider session={signedIn}>{props.children}</SessionProvider>
      ),
    },
  );
}

test('RolesContext keeps its identity when no role changes (PR5-RF5)', async () => {
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.ready).toBe(true));
  const first = hook.result.current.roles.value;
  expect(first?.roles.get('b')).toBe('viewer');
  await waitFor(() => expect(FakeSocket.all.length).toBe(1));
  const socket = FakeSocket.all[0] as FakeSocket;
  await act(async () => socket.onopen?.());
  // A canvas change that changes no role: read again, the same value kept.
  const change = (seq: number) => ({
    t: 'canvas.change',
    change: {
      seq,
      at: '2026-11-07T10:00:00.000Z',
      actor: asPerson,
      command: { type: 'canvas.update', patch: { name: `Canvas ${seq}` } },
      inverse: null,
    },
  });
  await act(async () => socket.message(change(1)));
  await waitFor(() => expect(meCalls()).toBe(2));
  await act(async () => {});
  expect(hook.result.current.roles.value).toBe(first);
  // One that does: a new value.
  answer = { roles: { b: 'editor' } };
  await act(async () => socket.message(change(2)));
  await waitFor(() => expect(hook.result.current.roles.value?.roles.get('b')).toBe('editor'));
  expect(hook.result.current.roles.value).not.toBe(first);
});

test('an access change refetches', async () => {
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.ready).toBe(true));
  await waitFor(() => expect(FakeSocket.all.length).toBe(1));
  const socket = FakeSocket.all[0] as FakeSocket;
  await act(async () => socket.onopen?.());
  act(() => hook.result.current.canvas.setInView(['b']));
  await act(async () => socket.message({ t: 'welcome', b: 'b', connectionId: 'c-1', presence: [] }));
  const before = meCalls();
  answer = { roles: { b: 'admin' } };
  await act(async () =>
    socket.message({
      t: 'change',
      b: 'b',
      change: {
        seq: board.version + 1,
        at: '2026-11-07T10:00:00.000Z',
        actor: asPerson,
        checkInId: null,
        command: { type: 'board.setEditing', editing: 'named' },
        inverse: { type: 'board.setEditing', editing: 'everyone' },
        cardIds: [],
      },
    }),
  );
  await waitFor(() => expect(meCalls()).toBe(before + 1));
  await waitFor(() => expect(hook.result.current.roles.value?.roles.get('b')).toBe('admin'));
});

test('a refusal for the role refetches', async () => {
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.ready).toBe(true));
  const before = meCalls();
  await act(async () => {
    await sendCommand('b', { type: 'card.toggleDone', cardId: 'c' }, asPerson).catch(() => {});
  });
  await waitFor(() => expect(meCalls()).toBe(before + 1));
});

test('a user with no role and no group reads as nothing on a board, never as full access', async () => {
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.ready).toBe(true));
  expect(boardAccess(hook.result.current.roles.value, 'unknown')).toMatchObject({
    role: null,
    canWrite: false,
    canManageBoard: false,
  });
  expect(boardAccess(hook.result.current.roles.value, 'b')).toMatchObject({ role: 'viewer', canWrite: false });
});

test('a failed first read says so, is retried, and recovers', async () => {
  meStatus = 500;
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.error).toMatch(/could not be read.*storage is down.*retrying/));
  // Not stuck on Loading…: ready, with no role meanwhile.
  expect(hook.result.current.roles.ready).toBe(true);
  expect(hook.result.current.roles.value?.roles.size).toBe(0);
  meStatus = null;
  // Retried a second later, without any trigger.
  await waitFor(() => expect(hook.result.current.roles.value?.roles.get('b')).toBe('viewer'), { timeout: 2500 });
  expect(hook.result.current.roles.error).toBeNull();
});

test('a failed later read keeps the last known roles, and the next trigger recovers', async () => {
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.value?.roles.get('b')).toBe('viewer'));
  const known = hook.result.current.roles.value;
  await waitFor(() => expect(FakeSocket.all.length).toBe(1));
  const socket = FakeSocket.all[0] as FakeSocket;
  await act(async () => socket.onopen?.());
  meStatus = 500;
  await act(async () => socket.message({ t: 'access', orgAdmin: false }));
  await waitFor(() => expect(hook.result.current.roles.error).not.toBeNull());
  expect(hook.result.current.roles.value).toBe(known);
  meStatus = null;
  await act(async () => socket.message({ t: 'access', orgAdmin: false }));
  await waitFor(() => expect(hook.result.current.roles.error).toBeNull());
  // The same roles as before: the same value, so no card renders again.
  expect(hook.result.current.roles.value).toBe(known);
});

test('a 404 is the canvas gone, not a failure: no notice, no retry', async () => {
  meStatus = 404;
  const hook = openCanvas();
  await waitFor(() => expect(hook.result.current.roles.ready).toBe(true));
  expect(hook.result.current.roles.error).toBeNull();
  await act(() => new Promise((r) => setTimeout(r, 1500)));
  expect(meCalls()).toBe(1);
});
