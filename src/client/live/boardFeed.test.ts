// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyCommand } from '../../shared/commands';
import { asPerson, ctx, makeBoard } from '../../shared/testing';
import type { Board, ChangeEntry, Command } from '../../shared/types';
import { BoardFeed } from './boardFeed';

function entry(seq: number, command: Command): ChangeEntry {
  return { seq, at: '2026-10-28T20:00:00.000Z', actor: asPerson, checkInId: null, command, inverse: null, cardIds: [] };
}
const laneCmd = (id: string): Command => ({ type: 'lane.create', lane: { id, title: id, height: 240 } });
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

let served: Board;
let boardFetches: number;
let changesServed: ChangeEntry[];
let changeQueries: number[];
let failChanges: boolean;
let deferred: { resolve: (b: Board) => void }[] | null;
let posted: ChangeEntry | null;
let postGate: Promise<void> | null;
let feeds: BoardFeed[];

beforeEach(() => {
  served = makeBoard();
  boardFetches = 0;
  changesServed = [];
  changeQueries = [];
  failChanges = false;
  deferred = null;
  posted = null;
  postGate = null;
  feeds = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      await postGate;
      return new Response(JSON.stringify({ board: served, change: posted }), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(() => {
  for (const f of feeds) f.dispose();
  vi.unstubAllGlobals();
});

function make() {
  const updates = vi.fn();
  const errors: (string | null)[] = [];
  const feed = new BoardFeed('b1', {
    fetchBoard: async () => {
      boardFetches++;
      if (deferred) return new Promise<Board>((resolve) => deferred?.push({ resolve }));
      return structuredClone(served);
    },
    fetchChanges: async (_id, { afterSeq }) => {
      changeQueries.push(afterSeq ?? -1);
      if (failChanges) throw new Error('offline');
      return changesServed.filter((c) => c.seq > (afterSeq ?? 0));
    },
    onUpdate: updates,
    onError: (m) => errors.push(m),
  });
  feeds.push(feed);
  return { feed, updates, errors };
}

async function loaded() {
  const made = make();
  await made.feed.load();
  return made;
}

/** A change streamed in over the socket, and the frame it is shown on. */
async function shown(feed: BoardFeed, e: ChangeEntry) {
  feed.receive(e, true, true);
  await nextFrame();
}

test('a burst of streamed changes is shown together, on the next frame', async () => {
  const { feed, updates } = await loaded();
  const seen = vi.fn();
  feed.onChange(seen);
  updates.mockClear();
  for (let i = 1; i <= 5; i++) feed.receive(entry(i, laneCmd(`l${i}`)), true, true);
  expect(feed.board()?.version).toBe(0); // not shown yet
  expect(updates).not.toHaveBeenCalled();
  await nextFrame();
  expect(feed.board()?.version).toBe(5);
  expect(feed.changes().map((c) => c.seq)).toEqual([1, 2, 3, 4, 5]);
  expect(updates).toHaveBeenCalledTimes(1);
  expect(seen).toHaveBeenCalledTimes(5); // every change still reaches the listeners, in order
});

test('applies sequential entries and refetches on a gap', async () => {
  const { feed } = await loaded();
  const base = feed.board()?.lanes.length ?? 0;

  await shown(feed, entry(1, laneCmd('l1')));
  expect(feed.board()?.version).toBe(1);
  expect(feed.board()?.lanes).toHaveLength(base + 1);

  // seq 3 arrives while version is 1: a gap, so the board is refetched instead of applied.
  served = applyCommand(makeBoard(), laneCmd('x'), { actor: asPerson, ...ctx() }).board;
  served.version = 3;
  const before = boardFetches;
  const tick = feed.syncTick();
  expect(feed.receive(entry(3, laneCmd('l3')), true, true)).toBe(false);
  await settle();
  expect(feed.board()?.version).toBe(3);
  expect(boardFetches).toBe(before + 1);
  expect(feed.syncTick()).toBe(tick + 1);
});

test('ignores entries it already has', async () => {
  const { feed } = await loaded();
  const seen = vi.fn();
  feed.onChange(seen);
  await shown(feed, entry(1, laneCmd('l1')));
  await shown(feed, entry(1, laneCmd('l1')));
  expect(feed.board()?.version).toBe(1);
  expect(feed.board()?.lanes.filter((l) => l.id === 'l1')).toHaveLength(1);
  expect(seen).toHaveBeenCalledTimes(1);
  expect(feed.changes().map((c) => c.seq)).toEqual([1]);
});

test('catches up with /changes after its version', async () => {
  changesServed = [entry(1, laneCmd('l1'))];
  const { feed } = await loaded();
  await feed.catchUp();
  expect(feed.board()?.version).toBe(1);
  expect(changeQueries).toEqual([0]);
});

test('a catch-up asked for before the board loaded runs once it has', async () => {
  changesServed = [entry(1, laneCmd('l1'))];
  const { feed } = make();
  await feed.catchUp();
  expect(changeQueries).toEqual([]);
  await feed.load();
  await settle();
  expect(changeQueries).toEqual([0]);
  expect(feed.board()?.version).toBe(1);
});

test('a board resubscribed catches up from its version', async () => {
  const { feed } = await loaded();
  await shown(feed, entry(1, laneCmd('l1')));
  // Unsubscribed meanwhile: entries 2 and 3 went by unseen.
  changesServed = [entry(1, laneCmd('l1')), entry(2, laneCmd('l2')), entry(3, laneCmd('l3'))];
  await feed.catchUp();
  expect(changeQueries).toEqual([1]);
  expect(feed.board()?.version).toBe(3);
  expect(feed.changes().map((c) => c.seq)).toEqual([1, 2, 3]);
});

test('entries replayed by the catch-up are flagged as not live; streamed ones are live', async () => {
  const { feed } = await loaded();
  const seen = vi.fn();
  feed.onChange(seen);
  await shown(feed, entry(1, laneCmd('l1')));
  changesServed = [entry(1, laneCmd('l1')), entry(2, laneCmd('l2'))];
  await feed.catchUp();
  expect(seen.mock.calls.map((c) => [c[2].seq, c[3]])).toEqual([
    [1, { live: true }],
    [2, { live: false }],
  ]);
});

test('applies our own change once when the socket echo follows the POST response', async () => {
  const { feed } = await loaded();
  const seen = vi.fn();
  feed.onChange(seen);
  posted = entry(1, laneCmd('l1'));
  await feed.apply(laneCmd('l1'), asPerson);
  await shown(feed, entry(1, laneCmd('l1')));
  expect(feed.board()?.version).toBe(1);
  expect(seen).toHaveBeenCalledTimes(1);
  expect(feed.changes().map((c) => c.seq)).toEqual([1]);
});

test('applies our own change once when the socket echo arrives before the POST response', async () => {
  const { feed } = await loaded();
  const seen = vi.fn();
  feed.onChange(seen);
  posted = entry(1, laneCmd('l1'));
  let release = () => {};
  postGate = new Promise<void>((r) => {
    release = r;
  });
  const sent = feed.apply(laneCmd('l1'), asPerson);
  await shown(feed, entry(1, laneCmd('l1'))); // the echo wins the race
  expect(feed.board()?.version).toBe(1);
  release();
  await sent;
  expect(feed.board()?.version).toBe(1);
  expect(feed.board()?.lanes.filter((l) => l.id === 'l1')).toHaveLength(1);
  expect(seen).toHaveBeenCalledTimes(1);
  expect(feed.changes().map((c) => c.seq)).toEqual([1]);
});

test('apply posts to the board and passes the undo flag', async () => {
  const { feed } = await loaded();
  posted = entry(1, laneCmd('l1'));
  await feed.apply(laneCmd('l1'), asPerson, { undo: true });
  const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
  expect(url).toBe('/api/boards/b1/commands');
  expect(JSON.parse(String(init.body))).toMatchObject({ undo: true });
});

test('a stale refetch result never overwrites a board that has moved on', async () => {
  const { feed } = await loaded();
  deferred = [];
  await shown(feed, entry(2, laneCmd('l2'))); // gap: refetch starts, held open
  expect(deferred).toHaveLength(1);
  await shown(feed, entry(1, laneCmd('l1')));
  expect(feed.board()?.version).toBe(1);
  deferred[0]?.resolve(makeBoard()); // answers with version 0
  await settle();
  expect(feed.board()?.version).toBe(1);
  await shown(feed, entry(1, laneCmd('l1')));
  expect(feed.changes().map((c) => c.seq)).toEqual([1]);
});

test('a gap seen while a refetch is in flight triggers one more refetch', async () => {
  const { feed } = await loaded();
  deferred = [];
  await shown(feed, entry(2, laneCmd('l2')));
  expect(deferred).toHaveLength(1);
  await shown(feed, entry(5, laneCmd('l5')));
  expect(deferred).toHaveLength(1);
  const newer = makeBoard();
  newer.version = 5;
  deferred[0]?.resolve(makeBoard());
  await settle();
  expect(deferred).toHaveLength(2);
  deferred[1]?.resolve(newer);
  await settle();
  expect(feed.board()?.version).toBe(5);
});

test('a throwing onChange listener does not fail an applied change or cause a refetch', async () => {
  const { feed } = await loaded();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  feed.onChange(() => {
    throw new Error('boom');
  });
  const good = vi.fn();
  feed.onChange(good);
  const before = boardFetches;
  await shown(feed, entry(1, laneCmd('l1')));
  expect(feed.board()?.version).toBe(1);
  expect(good).toHaveBeenCalledTimes(1);
  expect(boardFetches).toBe(before);
  expect(error).toHaveBeenCalledTimes(1);
  error.mockRestore();
});

test('reports a lost catch-up and clears it when one gets through', async () => {
  const { feed, errors } = await loaded();
  expect(errors).toEqual([null]);
  failChanges = true;
  await feed.catchUp();
  expect(errors.at(-1)).toBe('Connection lost — retrying');
  failChanges = false;
  await feed.catchUp();
  expect(errors.at(-1)).toBeNull();
});

test('a board that cannot be loaded reports why', async () => {
  const { feed, errors } = make();
  deferred = null;
  const failing = new BoardFeed('b2', {
    fetchBoard: async () => {
      throw new Error('board "b2" not found');
    },
    fetchChanges: async () => [],
    onUpdate: () => {},
    onError: (m) => errors.push(m),
  });
  feeds.push(failing);
  await failing.load();
  expect(errors).toEqual(['board "b2" not found']);
  expect(failing.board()).toBeNull();
  expect(feed.board()).toBeNull();
});

test('after dispose nothing is applied or reported', async () => {
  const { feed, updates, errors } = make();
  deferred = [];
  const loading = feed.load();
  feed.dispose();
  deferred[0]?.resolve(makeBoard());
  await loading;
  expect(feed.board()).toBeNull();
  expect(updates).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
});

describe('clone.noted and version()', () => {
  const notedCmd: Command = {
    type: 'clone.noted',
    owner: { boardId: 'prep', seq: 4, command: 'card.setStatus' },
    cloneIds: ['k1'],
  };

  test('version() is the applied version, ahead of the shown board until the next frame', async () => {
    const { feed } = make();
    expect(feed.version()).toBeNull();
    await feed.load();
    expect(feed.version()).toBe(0);
    feed.receive(entry(1, laneCmd('l1')), true, true);
    expect(feed.board()?.version).toBe(0);
    expect(feed.version()).toBe(1);
    await nextFrame();
    expect(feed.board()?.version).toBe(1);
  });

  test("applies a clone.noted with an actor off the host's roster without refetching", async () => {
    const { feed } = await loaded();
    const before = boardFetches;
    const stranger = { kind: 'person', personId: 'p-olga' } as const;
    const e = { ...entry(1, notedCmd), actor: stranger };
    expect(feed.receive(e)).toBe(true);
    expect(boardFetches).toBe(before);
    expect(feed.version()).toBe(1);
    expect(feed.board()?.people.map((p) => p.id)).toEqual(['p-dylan']);
    const agent = { ...entry(2, notedCmd), actor: { kind: 'agent', agentId: 'a-new', initiative: 'self' } as const };
    expect(feed.receive(agent)).toBe(true);
    expect(feed.board()?.agents.map((a) => a.id)).toEqual(['a-bot']);
    expect(boardFetches).toBe(before);
  });
});
