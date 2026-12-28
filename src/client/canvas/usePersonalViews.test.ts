// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PersonalView } from '../../shared/views';
import { usePersonalViews } from './usePersonalViews';

const target = { kind: 'board', id: 'b1' } as const;
const stored = (id: string, name = 'One'): PersonalView => ({
  id,
  ownerId: 'u',
  canvasId: 'c1',
  name,
  target,
  filter: null,
  updatedAt: 'T',
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test('it reads and writes through the my-views routes', async () => {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      if (method === 'GET') return json([stored('v1')]);
      if (method === 'POST') return json(stored('v2', 'Two'), 201);
      if (method === 'PATCH') return json(stored('v1', 'Renamed'));
      return new Response(null, { status: 204 }); // DELETE: an empty reply, nothing to parse
    }),
  );
  const { result } = renderHook(() => usePersonalViews('c1'));
  await waitFor(() => expect(result.current.views.map((v) => v.id)).toEqual(['v1']));
  await act(() => result.current.create({ name: 'Two', target, filter: null }));
  expect(result.current.views.map((v) => v.id)).toEqual(['v1', 'v2']);
  await act(() => result.current.patch('v1', { name: 'Renamed' }));
  expect(result.current.views[0]?.name).toBe('Renamed');
  await act(() => result.current.remove('v1'));
  expect(result.current.views.map((v) => v.id)).toEqual(['v2']);
  expect(calls).toEqual([
    { url: '/api/canvases/c1/my-views', method: 'GET' },
    { url: '/api/canvases/c1/my-views', method: 'POST' },
    { url: '/api/canvases/c1/my-views/v1', method: 'PATCH' },
    { url: '/api/canvases/c1/my-views/v1', method: 'DELETE' },
  ]);
  expect(localStorage.length).toBe(0);
});

test('a failed read reads as no views, a failed write rejects', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method ? json({ error: 'nope' }, 403) : json({ error: 'x' }, 500),
    ),
  );
  const { result } = renderHook(() => usePersonalViews('c1'));
  await act(() => result.current.reload());
  expect(result.current.views).toEqual([]);
  await expect(result.current.create({ name: 'A', target, filter: null })).rejects.toThrow('nope');
});

/** A server that keeps what it is sent, and says what was posted. */
function serverStub(refuse: (name: string) => boolean = () => false) {
  const posted: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (refuse(String(body.name))) return json({ error: 'too many views' }, 400);
        posted.push(body);
        return json({ ...stored(`n${posted.length}`, String(body.name)) }, 201);
      }
      return json(posted.map((p, i) => stored(`n${i + 1}`, String(p.name))));
    }),
  );
  return posted;
}

test('a list kept in this browser is posted once to my-views and its key removed', async () => {
  localStorage.setItem('sab.views.c1', JSON.stringify([stored('a', 'First'), stored('b', 'Second')]));
  localStorage.setItem('sab.views.c2', JSON.stringify([stored('z', 'Elsewhere')]));
  const posted = serverStub();
  const { result } = renderHook(() => usePersonalViews('c1'));
  await waitFor(() => expect(result.current.views.map((v) => v.name)).toEqual(['First', 'Second']));
  expect(posted.map((p) => p.name)).toEqual(['First', 'Second']);
  // The server's record has no owner or time of the browser's: only what it needs.
  expect(posted[0]).toEqual({ name: 'First', target, filter: null });
  expect(localStorage.getItem('sab.views.c1')).toBeNull();
  expect(localStorage.getItem('sab.views.c2')).not.toBeNull();
  renderHook(() => usePersonalViews('c1')).unmount();
  expect(posted).toHaveLength(2);
});

test('a view the server refuses with a 4xx is dropped with one warning, not retried on every mount', async () => {
  localStorage.setItem('sab.views.c1', JSON.stringify([stored('a', 'First'), stored('b', 'Refused')]));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const posted = serverStub((name) => name === 'Refused');
  const { result } = renderHook(() => usePersonalViews('c1'));
  await waitFor(() => expect(result.current.views.map((v) => v.name)).toEqual(['First']));
  expect(localStorage.getItem('sab.views.c1')).toBeNull();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]?.[0])).toContain('"Refused"');
  expect(posted.map((p) => p.name)).toEqual(['First']);
  warn.mockRestore();
});

test('a 5xx or a network error keeps the view in the key for the next load', async () => {
  localStorage.setItem('sab.views.c1', JSON.stringify([stored('a', 'Down'), stored('b', 'Offline')]));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return json([]);
      if (String(init.body).includes('Offline')) throw new TypeError('network');
      return json({ error: 'storage is down' }, 500);
    }),
  );
  const { result } = renderHook(() => usePersonalViews('c1'));
  await act(() => result.current.reload());
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem('sab.views.c1') ?? '[]').map((v: PersonalView) => v.name)).toEqual([
      'Down',
      'Offline',
    ]),
  );
});

test('a 401 or a 403 keeps the view in the key; another 4xx still drops its view with the warning', async () => {
  localStorage.setItem(
    'sab.views.c1',
    JSON.stringify([stored('a', 'Signed out'), stored('b', 'Forbidden'), stored('c', 'Bad')]),
  );
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const status: Record<string, number> = { 'Signed out': 401, Forbidden: 403, Bad: 400 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return json([]);
      const { name } = JSON.parse(String(init.body)) as { name: string };
      return json({ error: 'refused' }, status[name]);
    }),
  );
  const { result } = renderHook(() => usePersonalViews('c1'));
  await act(() => result.current.reload());
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem('sab.views.c1') ?? '[]').map((v: PersonalView) => v.name)).toEqual([
      'Signed out',
      'Forbidden',
    ]),
  );
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]?.[0])).toContain('"Bad"');
  expect(String(warn.mock.calls[0]?.[0])).not.toContain('Forbidden');
  warn.mockRestore();
});

test('StrictMode mounts the hook twice but each view is posted once', async () => {
  localStorage.setItem('sab.views.c1', JSON.stringify([stored('a', 'First'), stored('b', 'Second')]));
  const posted = serverStub();
  const { result } = renderHook(() => usePersonalViews('c1'), { wrapper: StrictMode });
  await waitFor(() => expect(result.current.views).toHaveLength(2));
  expect(posted.map((p) => p.name)).toEqual(['First', 'Second']);
  expect(localStorage.getItem('sab.views.c1')).toBeNull();
});

test('malformed, foreign and repeated entries are not imported; storage that throws is no list', async () => {
  const { ownerId: _o, ...noOwner } = stored('no-owner');
  localStorage.setItem(
    'sab.views.c1',
    JSON.stringify([
      stored('ok'),
      stored('bad id with spaces'),
      noOwner,
      { ...stored('elsewhere'), canvasId: 'c2' },
      stored('ok', 'Duplicate'),
      7,
    ]),
  );
  const posted = serverStub();
  const { result } = renderHook(() => usePersonalViews('c1'));
  await waitFor(() => expect(result.current.views).toHaveLength(1));
  expect(posted.map((p) => p.name)).toEqual(['One']);

  localStorage.setItem('sab.views.c3', '{not json');
  const junk = renderHook(() => usePersonalViews('c3'));
  await act(() => junk.result.current.reload());
  expect(junk.result.current.views.map((v) => v.name)).toEqual(['One']);
  expect(posted).toHaveLength(1);
});

test('a level kept in the browser list goes to the server with the view', async () => {
  const level = { kind: 'rollUp', depth: 1 } as const;
  localStorage.setItem('sab.views.c1', JSON.stringify([{ ...stored('a', 'Org'), level }]));
  const posted = serverStub();
  renderHook(() => usePersonalViews('c1'));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]?.level).toEqual(level);
});

describe('a personal view’s level (PR11-RF7, F10, F23)', () => {
  const canvas = 'c-level';
  const spot = { kind: 'viewport', x: 0, y: 0, zoom: 1 } as const;

  test('the null goes to the server as it is', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          bodies.push(JSON.parse(String(init.body)));
          return json({
            id: 'v1',
            ownerId: 'u',
            canvasId: canvas,
            name: 'Org',
            target: spot,
            filter: null,
            updatedAt: 'T',
          });
        }
        return json([]);
      }),
    );
    const { result } = renderHook(() => usePersonalViews(canvas));
    await act(() => result.current.patch('v1', { level: null }));
    expect(bodies).toEqual([{ level: null }]);
  });
});
