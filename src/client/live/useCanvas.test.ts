// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CanvasChangeEntry, CanvasDoc } from '../../shared/canvas';
import { asPerson, makeBoard } from '../../shared/testing';
import type { Board, ChangeEntry, Command, Id } from '../../shared/types';
import { login } from '../api';
import { useCanvas } from './useCanvas';

class FakeSocket {
  static all: FakeSocket[] = [];
  binaryType = '';
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason?: string }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(d: unknown) {
    this.sent.push(d);
  }
  close() {}
  open() {
    this.onopen?.();
  }
  message(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  json() {
    return this.sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d as string));
  }
}

const socket = () => FakeSocket.all.at(-1) as FakeSocket;

function boardOf(id: Id): Board {
  const board = makeBoard();
  board.id = id;
  board.title = id.toUpperCase();
  board.canvasId = 'cv';
  return board;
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
const laneCmd = (id: string): Command => ({ type: 'lane.create', lane: { id, title: id, height: 240 } });
const entry = (seq: number, command: Command): ChangeEntry => ({
  seq,
  at: '2026-10-28T20:00:00.000Z',
  actor: asPerson,
  checkInId: null,
  command,
  inverse: null,
  cardIds: [],
});

let boards: Map<Id, Board>;
let calls: string[];
/** What `/api/boards/<id>/changes` answers, by board (entries after the asked seq). */
let history: Map<Id, ChangeEntry[]>;
/** Boards whose GET answers 500. */
let failing: Set<Id>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  FakeSocket.all = [];
  calls = [];
  history = new Map();
  failing = new Set();
  boards = new Map(['a', 'b', 'c'].map((id) => [id, boardOf(id)]));
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url === '/api/canvases/cv') return json(doc);
      if (url === '/api/boards?canvas=cv' && failing.has('list')) return json({ error: 'list is down' }, 500);
      if (url === '/api/boards?canvas=cv')
        return json([...boards.values()].map((b) => ({ id: b.id, title: b.title, canvasId: 'cv' })));
      const changes = url.match(/^\/api\/boards\/([^/?]+)\/changes\?afterSeq=(\d+)/);
      if (changes) return json((history.get(changes[1] as string) ?? []).filter((e) => e.seq > Number(changes[2])));
      const board = url.match(/^\/api\/boards\/([^/?]+)$/);
      if (board && failing.has(board[1] as string)) return json({ error: 'storage is down' }, 500);
      const found = board && boards.get(decodeURIComponent(board[1] as string));
      return found ? json(found) : json({ error: 'not found' }, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function opened() {
  const hook = renderHook(() => useCanvas('cv', asPerson));
  await waitFor(() => expect(hook.result.current.boards.size).toBe(3));
  await waitFor(() => expect([...hook.result.current.boards.values()].every((f) => f.board())).toBe(true));
  act(() => hook.result.current.setInView(['a', 'b', 'c']));
  await act(async () => socket().open());
  for (const b of ['a', 'b', 'c'])
    await act(async () => socket().message({ t: 'welcome', b, connectionId: `${b}-1`, presence: [] }));
  return hook;
}

test('loads the doc and every board of the canvas, then subscribes the boards in view', async () => {
  const hook = await opened();
  expect(hook.result.current.doc?.name).toBe('Canvas');
  expect([...hook.result.current.boards.keys()].sort()).toEqual(['a', 'b', 'c']);
  expect(hook.result.current.boards.get('b')?.board()?.title).toBe('B');
  expect(socket().url).toMatch(/\/api\/canvases\/cv\/live$/);
  expect(socket().json()).toEqual([{ t: 'subscribe', boards: ['a', 'b', 'c'] }]);
  // Each welcome catches its board up from its version.
  await waitFor(() =>
    expect(calls.filter((u) => u.includes('/changes?afterSeq=0')).sort()).toEqual([
      '/api/boards/a/changes?afterSeq=0',
      '/api/boards/b/changes?afterSeq=0',
      '/api/boards/c/changes?afterSeq=0',
    ]),
  );
});

test("a change for b reaches only b's feed", async () => {
  const hook = await opened();
  const version = hook.result.current.version;
  await act(async () => {
    socket().message({ t: 'change', b: 'b', change: entry(1, laneCmd('l1')) });
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
  const { boards: feeds } = hook.result.current;
  expect(feeds.get('b')?.board()?.version).toBe(1);
  expect(feeds.get('a')?.board()?.version).toBe(0);
  expect(feeds.get('c')?.board()?.version).toBe(0);
  expect(hook.result.current.version).toBeGreaterThan(version);
});

test('a canvas.change placing a board the client does not hold fetches it and adds it', async () => {
  const hook = await opened();
  boards.set('d', boardOf('d'));
  const change: CanvasChangeEntry = {
    seq: 1,
    at: '2026-10-28T20:00:00.000Z',
    actor: asPerson,
    command: { type: 'canvas.placeBoard', boardId: 'd', x: 4000, y: 0 },
    inverse: { type: 'canvas.unplaceBoard', boardId: 'd' },
  };
  await act(async () => socket().message({ t: 'canvas.change', change }));
  await waitFor(() => expect(hook.result.current.boards.get('d')?.board()?.title).toBe('D'));
  expect(hook.result.current.doc?.placements.d).toEqual({ x: 4000, y: 0, areaId: null });
  expect(hook.result.current.doc?.version).toBe(1);
});

test("messages with b reach that board's LiveHandle only", async () => {
  const hook = await opened();
  const live = hook.result.current.live;
  if (!live) throw new Error('no live');
  const a = live.board('a');
  const b = live.board('b');
  expect(live.board('a')).toBe(a); // one handle per board
  expect(a.boardId).toBe('a');
  const presence = [{ key: 'person:ana', name: 'Ana', kind: 'person', cardIds: ['c1'] }];
  await act(async () => socket().message({ t: 'presence', b: 'b', presence }));
  expect(b.presence.forCard('c1').map((e) => e.name)).toEqual(['Ana']);
  expect(a.presence.forCard('c1')).toEqual([]);
  const pointers = {
    t: 'pointers',
    b: 'a',
    at: 1000,
    moved: [{ id: 'x1', key: 'person:ana', name: 'Ana', a: { laneId: 'lane-a', x: 1, dy: 2 } }],
    gone: [],
  };
  await act(async () => socket().message(pointers));
  expect([...a.pointers.keys()]).toEqual(['x1']);
  expect(b.pointers.size).toBe(0);
});

test('boards that leave the view are unsubscribed after 10 s; a lost socket shows and clears the banner', async () => {
  const hook = await opened();
  vi.useFakeTimers();
  try {
    act(() => hook.result.current.setInView(['a']));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(socket().json().at(-1)).toEqual({ t: 'unsubscribe', boards: ['b', 'c'] });
  } finally {
    vi.useRealTimers();
  }
  expect(hook.result.current.error).toBeNull();
  await act(async () => socket().onclose?.({ code: 1006 }));
  expect(hook.result.current.error).toBe('Connection lost — retrying');
  // The connection waits up to a second before its next socket.
  await waitFor(() => expect(FakeSocket.all).toHaveLength(2), { timeout: 2000 });
  await act(async () => socket().open());
  expect(hook.result.current.error).toBeNull();
  expect(socket().json()).toEqual([{ t: 'subscribe', boards: ['a'] }]);
});

test('a dropped socket asks /api/me, and a 401 there sends the browser to sign in', async () => {
  const go = vi.spyOn(login, 'go').mockImplementation(() => {});
  await opened();
  const fetched = vi.mocked(fetch).getMockImplementation();
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input) === '/api/me'
      ? new Response('{"error":"sign in required"}', { status: 401 })
      : (fetched as typeof fetch)(input, init),
  );
  await act(async () => socket().onclose?.({ code: 4401 }));
  await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
  expect(vi.mocked(fetch).mock.calls.filter(([u]) => u === '/api/me')).toHaveLength(1);
  go.mockRestore();
});

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

test('after the socket drops and reopens, a welcome catches the board up from its version', async () => {
  const hook = await opened();
  await act(async () => {
    socket().message({ t: 'change', b: 'b', change: entry(1, laneCmd('l1')) });
    await nextFrame();
  });
  expect(hook.result.current.boards.get('b')?.board()?.version).toBe(1);
  await act(async () => socket().onclose?.({ code: 1006 }));
  await waitFor(() => expect(FakeSocket.all).toHaveLength(2), { timeout: 2000 });
  await act(async () => socket().open());
  calls = [];
  await act(async () => socket().message({ t: 'welcome', b: 'b', connectionId: 'b-2', presence: [] }));
  await waitFor(() => expect(calls).toContain('/api/boards/b/changes?afterSeq=1'));
});

test('unsubscribed after 10 s, a missed change comes back with one catch-up on resubscribing, never twice', async () => {
  const hook = await opened();
  vi.useFakeTimers();
  try {
    act(() => hook.result.current.setInView(['a']));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
  } finally {
    vi.useRealTimers();
  }
  expect(socket().json().at(-1)).toEqual({ t: 'unsubscribe', boards: ['b', 'c'] });
  // The server still sent this before the unsubscribe reached it: the client drops it.
  const missed = entry(1, laneCmd('l1'));
  history.set('b', [missed]);
  await act(async () => {
    socket().message({ t: 'change', b: 'b', change: missed });
    await nextFrame();
  });
  const feed = hook.result.current.boards.get('b');
  expect(feed?.board()?.version).toBe(0);
  calls = [];
  act(() => hook.result.current.setInView(['a', 'b']));
  expect(socket().json().at(-1)).toEqual({ t: 'subscribe', boards: ['b'] });
  await act(async () => socket().message({ t: 'welcome', b: 'b', connectionId: 'b-2', presence: [] }));
  await waitFor(() => expect(feed?.board()?.version).toBe(1));
  // The live stream resumes; an echo of the caught-up seq is ignored.
  await act(async () => {
    socket().message({ t: 'change', b: 'b', change: missed });
    socket().message({ t: 'change', b: 'b', change: entry(2, laneCmd('l2')) });
    await nextFrame();
  });
  expect(feed?.board()?.version).toBe(2);
  expect(feed?.changes().map((c) => c.seq)).toEqual([1, 2]);
  expect(calls.filter((u) => u.startsWith('/api/boards/b/changes'))).toEqual(['/api/boards/b/changes?afterSeq=0']);
});

test("a board that fails to load has its own error, never another board's view; a reconnect retries it", async () => {
  failing.add('c');
  const hook = renderHook(() => useCanvas('cv', asPerson));
  await waitFor(() => expect(hook.result.current.boardErrors.get('c')).toBe('storage is down'));
  expect(hook.result.current.error).toBeNull();
  expect(hook.result.current.boards.get('a')?.board()?.title).toBe('A');
  expect(hook.result.current.boardErrors.has('a')).toBe(false);
  await act(async () => socket().open());
  failing.delete('c');
  await act(async () => socket().onclose?.({ code: 1006 }));
  await waitFor(() => expect(FakeSocket.all).toHaveLength(2), { timeout: 2000 });
  await act(async () => socket().open());
  await waitFor(() => expect(hook.result.current.boards.get('c')?.board()?.title).toBe('C'));
  expect(hook.result.current.boardErrors.has('c')).toBe(false);
});

test('the board list is not taken as empty before it arrives; a failed load (list or board) can be retried', async () => {
  failing.add('list');
  failing.add('a');
  const hook = renderHook(() => useCanvas('cv', asPerson));
  await waitFor(() => expect(hook.result.current.error).toBe('list is down'));
  expect(hook.result.current.doc).not.toBeNull();
  expect(hook.result.current.listed).toBe(false);
  failing.delete('list');
  act(() => hook.result.current.retry());
  await waitFor(() => expect(hook.result.current.listed).toBe(true));
  expect(hook.result.current.error).toBeNull();
  await waitFor(() => expect(hook.result.current.boardErrors.get('a')).toBe('storage is down'));
  failing.delete('a');
  act(() => hook.result.current.retry());
  await waitFor(() => expect(hook.result.current.boards.get('a')?.board()?.title).toBe('A'));
});

test('a denied board shows "Not live" and is forgotten, so a new socket does not ask for it', async () => {
  const hook = await opened();
  const feed = hook.result.current.boards.get('c');
  await act(async () => socket().message({ t: 'denied', b: 'c', reason: 'at most 64 boards per socket' }));
  expect(hook.result.current.boardErrors.get('c')).toBe('Not live: at most 64 boards per socket');
  expect(hook.result.current.boardErrors.has('a')).toBe(false);
  expect(hook.result.current.live?.connection.subscribed().sort()).toEqual(['a', 'b']);
  // A later catch-up of the feed doesn't clear it: the board is still not live.
  await act(async () => feed?.catchUp());
  expect(hook.result.current.boardErrors.get('c')).toBe('Not live: at most 64 boards per socket');
  await act(async () => socket().onclose?.({ code: 1006 }));
  await waitFor(() => expect(FakeSocket.all).toHaveLength(2), { timeout: 2000 });
  await act(async () => socket().open());
  expect(socket().json()).toEqual([{ t: 'subscribe', boards: ['a', 'b'] }]);
  expect(hook.result.current.boardErrors.get('c')).toBe('Not live: at most 64 boards per socket');
});

test('a refused board out of view loses its error, and is asked for again when it comes back', async () => {
  const hook = await opened();
  await act(async () => socket().message({ t: 'denied', b: 'c', reason: 'not on this canvas' }));
  expect(hook.result.current.boardErrors.get('c')).toBe('Not live: not on this canvas');
  vi.useFakeTimers();
  try {
    act(() => hook.result.current.setInView(['a', 'b']));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
  } finally {
    vi.useRealTimers();
  }
  expect(hook.result.current.boardErrors.has('c')).toBe(false);
  // Nothing to unsubscribe on the server: it never subscribed c.
  expect(
    socket()
      .json()
      .filter((m) => m.t === 'unsubscribe'),
  ).toEqual([]);
  act(() => hook.result.current.setInView(['a', 'b', 'c']));
  expect(socket().json().at(-1)).toEqual({ t: 'subscribe', boards: ['c'] });
  await act(async () => socket().message({ t: 'denied', b: 'c', reason: 'not on this canvas' }));
  expect(hook.result.current.boardErrors.get('c')).toBe('Not live: not on this canvas');
});

test("4403 sets canvasLost with its reason and doesn't reconnect", async () => {
  const hook = await opened();
  expect(hook.result.current.canvasLost).toBeNull();
  await act(async () => socket().onclose?.({ code: 4403, reason: 'access removed' }));
  expect(hook.result.current.canvasLost).toBe('access removed');
  // Stopped for good: no socket waits to be made.
  expect(hook.result.current.live?.connection.state).toBe('closed');
  expect(FakeSocket.all).toHaveLength(1);
});

test('1008 is not a lost canvas: it retries, and never says access is gone', async () => {
  const hook = await opened();
  await act(async () => socket().onclose?.({ code: 1008, reason: 'too many frames' }));
  expect(hook.result.current.canvasLost).toBeNull();
  // Waiting (up to 30 s) for its next socket, not stopped.
  expect(hook.result.current.live?.connection.state).toBe('connecting');
});

test('access refetches me', async () => {
  const hook = await opened();
  const before = hook.result.current.accessVersion;
  await act(async () => socket().message({ t: 'access', orgAdmin: true }));
  expect(hook.result.current.accessVersion).toBe(before + 1);
  // A canvas change does too (membership and access live in the doc); a lane does not.
  await act(async () =>
    socket().message({
      t: 'canvas.change',
      change: {
        seq: 1,
        at: '2026-11-07T10:00:00.000Z',
        actor: asPerson,
        command: { type: 'canvas.update', patch: { name: 'Renamed' } },
        inverse: null,
      },
    }),
  );
  expect(hook.result.current.accessVersion).toBe(before + 2);
  await act(async () => socket().message({ t: 'change', b: 'b', change: entry(1, laneCmd('l1')) }));
  expect(hook.result.current.accessVersion).toBe(before + 2);
});

test('an access change caught up over REST (the board was not subscribed) refetches me', async () => {
  const hook = await opened();
  const before = hook.result.current.accessVersion;
  history.set('c', [entry(1, laneCmd('l1')), entry(2, { type: 'board.setEditing', editing: 'named' })]);
  await act(async () => hook.result.current.boards.get('c')?.catchUp());
  expect(hook.result.current.boards.get('c')?.board()?.access?.editing).toBe('named');
  expect(hook.result.current.accessVersion).toBe(before + 1);
});

test('an access change seen only in a refetched board refetches me; an unchanged access does not', async () => {
  const hook = await opened();
  const before = hook.result.current.accessVersion;
  const moved = boardOf('c');
  moved.version = 5;
  moved.access = { admins: [], editors: [], editing: 'named' };
  boards.set('c', moved);
  // A gap in the socket's entries refetches the board.
  await act(async () => socket().message({ t: 'change', b: 'c', change: entry(5, laneCmd('l1')) }));
  await waitFor(() => expect(hook.result.current.boards.get('c')?.board()?.access?.editing).toBe('named'));
  expect(hook.result.current.accessVersion).toBe(before + 1);
  const same = boardOf('a');
  same.version = 5;
  boards.set('a', same);
  await act(async () => socket().message({ t: 'change', b: 'a', change: entry(5, laneCmd('l1')) }));
  await waitFor(() => expect(hook.result.current.boards.get('a')?.board()?.version).toBe(5));
  expect(hook.result.current.accessVersion).toBe(before + 1);
});

test('an access change over the socket refetches me once', async () => {
  const hook = await opened();
  const before = hook.result.current.accessVersion;
  await act(async () =>
    socket().message({ t: 'change', b: 'b', change: entry(1, { type: 'board.setEditing', editing: 'named' }) }),
  );
  await waitFor(() => expect(hook.result.current.boards.get('b')?.board()?.access?.editing).toBe('named'));
  expect(hook.result.current.accessVersion).toBe(before + 1);
});

test('link steps do not refetch me (F29)', async () => {
  const hook = await opened();
  const before = hook.result.current.accessVersion;
  const cmd = {
    type: 'link.remove',
    boardId: 'b',
    linkId: 'nope',
  } as const;
  await act(async () =>
    socket().message({
      t: 'canvas.change',
      change: { seq: 1, at: '2026-11-07T10:00:00.000Z', actor: asPerson, command: cmd, inverse: null },
    }),
  );
  expect(hook.result.current.accessVersion).toBe(before);
});

// A host `a` is told about changes of its owner `b` by `clone.noted` reference entries.
const noted = (seq: number, ownerSeq: number): ChangeEntry =>
  entry(seq, {
    type: 'clone.noted',
    owner: { boardId: 'b', seq: ownerSeq, command: 'card.setStatus' },
    cloneIds: ['k1'],
  });
const fromHost = (e: ChangeEntry) => socket().message({ t: 'change', b: 'a', change: e });
const ownerFetches = () => calls.filter((u) => u.startsWith('/api/boards/b/changes'));

describe('a clone.noted catches its owner up', () => {
  test('a newer one fetches the owner after its applied version, and an older one nothing', async () => {
    const hook = await opened();
    history.set('b', [entry(1, laneCmd('x')), entry(2, laneCmd('y'))]);
    await waitFor(() => expect(hook.result.current.boards.get('b')?.version()).toBe(0));
    calls.length = 0;
    await act(async () => fromHost(noted(1, 2)));
    await waitFor(() => expect(hook.result.current.boards.get('b')?.version()).toBe(2));
    expect(ownerFetches()).toEqual(['/api/boards/b/changes?afterSeq=0']);
    await act(async () => fromHost(noted(2, 2)));
    await act(async () => fromHost(noted(3, 1)));
    expect(ownerFetches()).toHaveLength(1);
  });

  test('an owner entry that was applied but not shown yet fetches nothing', async () => {
    const hook = await opened();
    calls.length = 0;
    await act(async () => {
      socket().message({ t: 'change', b: 'b', change: entry(1, laneCmd('x')) });
      // Applied to the feed, shown on the next frame: `board()` still has version 0.
      expect(hook.result.current.boards.get('b')?.board()?.version).toBe(0);
      expect(hook.result.current.boards.get('b')?.version()).toBe(1);
      fromHost(noted(1, 1));
    });
    expect(ownerFetches()).toEqual([]);
  });

  test('two noted entries during one catch-up fetch once more, not twice', async () => {
    const hook = await opened();
    const original = globalThis.fetch;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let gated = true;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const answer = original(input); // answered as of now; the response is held back
      if (gated && String(input).startsWith('/api/boards/b/changes')) {
        gated = false;
        await gate;
      }
      return answer;
    });
    history.set('b', [entry(1, laneCmd('x'))]);
    calls.length = 0;
    await act(async () => fromHost(noted(1, 1)));
    history.set('b', [entry(1, laneCmd('x')), entry(2, laneCmd('y')), entry(3, laneCmd('z'))]);
    await act(async () => {
      fromHost(noted(2, 2));
      fromHost(noted(3, 3));
    });
    expect(ownerFetches()).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(hook.result.current.boards.get('b')?.version()).toBe(3));
    expect(ownerFetches()).toEqual(['/api/boards/b/changes?afterSeq=0', '/api/boards/b/changes?afterSeq=1']);
  });
});

describe('subscribed and known (roll-ups)', () => {
  beforeEach(() => {
    // The canvas's board list as the server sends it, with each board's owner.
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) !== '/api/boards?canvas=cv') return base(input, init);
      calls.push(String(input));
      return json([...boards.values()].map((b) => ({ id: b.id, title: b.title, canvasId: 'cv' })));
    });
  });

  test('follows the tracker: a board out of view is not in it until its linger ends, a lingering one still is', async () => {
    const hook = await opened();
    act(() => hook.result.current.watchSubscribed(true));
    expect([...hook.result.current.subscribed].sort()).toEqual(['a', 'b', 'c']);
    vi.useFakeTimers();
    try {
      act(() => hook.result.current.setInView(['a', 'b']));
      expect([...hook.result.current.subscribed].sort()).toEqual(['a', 'b', 'c']);
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
    } finally {
      vi.useRealTimers();
    }
    expect([...hook.result.current.subscribed].sort()).toEqual(['a', 'b']);
  });

  test('unwatched, a tracker change renders nothing; watching again renders once with the set as it is (final review I2)', async () => {
    const hook = await opened();
    const state = hook.result.current;
    vi.useFakeTimers();
    try {
      act(() => hook.result.current.setInView(['a', 'b']));
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
    } finally {
      vi.useRealTimers();
    }
    expect(hook.result.current).toBe(state);
    act(() => hook.result.current.watchSubscribed(true));
    expect([...hook.result.current.subscribed].sort()).toEqual(['a', 'b']);
  });

  test("a denied board leaves the set, and a later welcome brings it back; the set's identity moves only with its content", async () => {
    const hook = await opened();
    const before = hook.result.current.subscribed;
    await act(async () => socket().message({ t: 'denied', b: 'c', reason: 'at most 64 boards per socket' }));
    const denied = hook.result.current.subscribed;
    expect([...denied].sort()).toEqual(['a', 'b']);
    // A render for another reason (a board's change) hands the same set.
    await act(async () => socket().message({ t: 'change', b: 'a', change: entry(1, laneCmd('l9')) }));
    expect(hook.result.current.subscribed).toBe(denied);
    // Asked for again (as a reconnect does), the server accepts it this time.
    act(() => hook.result.current.live?.connection.subscribe(['c']));
    await act(async () => socket().message({ t: 'welcome', b: 'c', connectionId: 'c-2', presence: [] }));
    expect([...hook.result.current.subscribed].sort()).toEqual(['a', 'b', 'c']);
    expect(hook.result.current.subscribed).not.toBe(denied);
    expect([...before].sort()).toEqual([...hook.result.current.subscribed].sort());
  });

  test("keeps the canvas's board list (id, title) as known, the same array while it is the same", async () => {
    const hook = await opened();
    expect(hook.result.current.known).toEqual([
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
      { id: 'c', title: 'C' },
    ]);
    const known = hook.result.current.known;
    await act(async () => socket().onclose?.({ code: 1006 }));
    await waitFor(() => expect(FakeSocket.all).toHaveLength(2), { timeout: 2000 });
    await act(async () => socket().open());
    await waitFor(() => expect(calls.filter((u) => u === '/api/boards?canvas=cv').length).toBeGreaterThan(1));
    expect(hook.result.current.known).toBe(known);
  });
});

test('archived boards never load on the canvas', async () => {
  const archived = { by: asPerson, at: '2026-11-14T10:00:00.000Z' };
  boards.set('z', { ...boardOf('z'), archived });
  const listed = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input) => {
    // Listed as `?archived=1` would list it: the client leaves it out whatever the list says.
    if (String(input) === '/api/boards?canvas=cv') {
      calls.push(String(input));
      return json(
        [...boards.values()].map((b) => ({ id: b.id, title: b.title, canvasId: 'cv', archived: !!b.archived })),
      );
    }
    return listed(input);
  });
  const hook = await opened();
  expect([...hook.result.current.boards.keys()].sort()).toEqual(['a', 'b', 'c']);
  expect(hook.result.current.known.map((k) => k.id)).toEqual(['a', 'b', 'c']);
  expect(calls).not.toContain('/api/boards/z');
  // Archived while open: the board leaves the canvas for everyone who holds it, live.
  boards.set('b', { ...boards.get('b')!, archived, version: 1 });
  const archive = entry(1, { type: 'brainstorm.archive', archived } as Command);
  await act(async () => {
    socket().message({ t: 'change', b: 'b', change: archive });
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
  await waitFor(() => expect([...hook.result.current.boards.keys()].sort()).toEqual(['a', 'c']));
  expect(hook.result.current.known.map((k) => k.id)).toEqual(['a', 'c']);
});
