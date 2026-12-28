// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { CheckInSummary } from '../../shared/checkin';
import { asAgentSelf, asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Card, ChangeEntry, Command } from '../../shared/types';
import { type CheckInSend, useCheckIn } from './useCheckIn';

afterEach(cleanup);

const STARTED_AT = '2026-10-28T21:00:00.000Z';

/** Lane A is closed (its goal achieved); lanes B and C are open. */
function board(cards: Card[] = defaultCards(), active = true): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [{ id: 'g1', title: 'Goal', target: null, achieved: { by: asPerson, at: 'x' } }];
  b.lanes.push({ id: 'lane-c', title: 'Lane C', height: 240, valueCards: [] });
  b.cards = cards;
  b.activeCheckIn = active
    ? { id: 'ci-1', startedAt: STARTED_AT, startedBy: asPerson, baseline: { kind: 'lastCheckIn' } }
    : null;
  return b;
}

function defaultCards(): Card[] {
  return [
    cardFixture({ id: 'a1', laneId: 'lane-a' }),
    cardFixture({ id: 'b-p2', laneId: 'lane-b', priority: 2, y: 0 }),
    cardFixture({ id: 'b-p1', laneId: 'lane-b', priority: 1, y: 10 }),
    cardFixture({ id: 'b-done', laneId: 'lane-b', statusId: 'done', y: 20 }),
    cardFixture({ id: 'c1', laneId: 'lane-c' }),
  ];
}

const entry = (command: Command): ChangeEntry => ({
  seq: 1,
  at: STARTED_AT,
  actor: asPerson,
  checkInId: 'ci-1',
  command,
  inverse: null,
  cardIds: [],
});

function setup(initial: Board, summary?: CheckInSummary, log: ChangeEntry[] = []) {
  const send = vi.fn<CheckInSend>(async (command) => ({ change: entry(command), summary }));
  const loadChanges = vi.fn(async (_boardId: string, _since: string) => log);
  const view = renderHook(({ b }) => useCheckIn(b, send, loadChanges), { initialProps: { b: initial } });
  return { send, loadChanges, view };
}

/** Starts a check-in on a board without one, then lets the server's answer (the active check-in) arrive. */
async function started(cards?: Card[]) {
  const s = setup(board(cards, false));
  await act(() => s.view.result.current.start({ kind: 'window', hours: 24 }));
  s.view.rerender({ b: board(cards) });
  return s;
}

test('start sends checkIn.start with the chosen baseline and stops at the first open lane', async () => {
  const { send, view } = await started();
  expect(send).toHaveBeenCalledWith({ type: 'checkIn.start', baseline: { kind: 'window', hours: 24 } });
  expect(view.result.current.active).toBe(true);
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: null });
});

test('next/prev walk lanes and cards in order and skip closed lanes', async () => {
  const { view } = await started();
  const walk = () => {
    act(() => view.result.current.next());
    return view.result.current.pos;
  };
  expect(walk()).toEqual({ laneId: 'lane-b', cardId: 'b-p1' });
  expect(walk()).toEqual({ laneId: 'lane-b', cardId: 'b-p2' });
  expect(walk()).toEqual({ laneId: 'lane-c', cardId: null });
  expect(walk()).toEqual({ laneId: 'lane-c', cardId: 'c1' });
  expect(walk()).toEqual({ laneId: 'lane-c', cardId: 'c1' }); // the end: stays on the last stop
  act(() => view.result.current.prev());
  act(() => view.result.current.prev());
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: 'b-p2' });
});

test('focused card stays focused when an agent reorders the lane', async () => {
  const { view } = await started();
  act(() => view.result.current.next());
  act(() => view.result.current.next());
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: 'b-p2' });
  // An agent blocks b-p1 and adds a P1 card: both now rank before the focused card.
  const reordered = defaultCards().map((c) => (c.id === 'b-p1' ? { ...c, statusId: 'blocked' } : c));
  reordered.push(
    cardFixture({ id: 'b-new', laneId: 'lane-b', priority: 1, createdBy: { by: asAgentSelf, at: STARTED_AT } }),
  );
  view.rerender({ b: board(reordered) });
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: 'b-p2' });
});

test('focused card marked done moves focus to the next stop', async () => {
  const { view } = await started();
  act(() => view.result.current.next());
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: 'b-p1' });
  view.rerender({ b: board(defaultCards().map((c) => (c.id === 'b-p1' ? { ...c, statusId: 'done' } : c))) });
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: 'b-p2' });
});

test('the last card marked done keeps the walk on the last stop that is left', async () => {
  const { view } = await started();
  for (let i = 0; i < 4; i++) act(() => view.result.current.next());
  expect(view.result.current.pos).toEqual({ laneId: 'lane-c', cardId: 'c1' });
  view.rerender({ b: board(defaultCards().map((c) => (c.id === 'c1' ? { ...c, statusId: 'done' } : c))) });
  expect(view.result.current.pos).toEqual({ laneId: 'lane-c', cardId: null });
});

test('cards created after the check-in started are flagged new', async () => {
  const cards = [
    ...defaultCards(),
    cardFixture({ id: 'fresh', laneId: 'lane-c', createdBy: { by: asAgentSelf, at: '2026-10-28T21:04:51.664Z' } }),
  ];
  const { view } = await started(cards);
  expect([...view.result.current.newIds]).toEqual(['fresh']);
});

test('a check-in started elsewhere can be joined at the first stop', () => {
  const { send, view } = setup(board());
  expect(view.result.current.active).toBe(false);
  expect(view.result.current.joinable).toBe(true);
  act(() => view.result.current.join());
  expect(view.result.current.active).toBe(true);
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: null });
  expect(send).not.toHaveBeenCalled();
});

test('a check-in ended elsewhere ends the walk here and shows the summary built from the change log', async () => {
  const log: ChangeEntry[] = [
    {
      ...entry({ type: 'card.toggleDone', cardId: 'b-p1' }),
      seq: 2,
      inverse: { type: 'card.setStatus', cardId: 'b-p1', statusId: 'not-started' },
    },
    { ...entry({ type: 'card.create', card: { id: 'x', laneId: 'lane-c', title: 'x' } }), seq: 3, actor: asAgentSelf },
    { ...entry({ type: 'checkIn.end' }), seq: 4 },
  ];
  const s = setup(board(undefined, false), undefined, log);
  await act(() => s.view.result.current.start({ kind: 'window', hours: 24 }));
  s.view.rerender({ b: board() });
  const ended = board(
    defaultCards().map((c) => (c.id === 'b-p1' ? { ...c, statusId: 'done' } : c)),
    false,
  );
  s.view.rerender({ b: ended });
  expect(s.view.result.current.active).toBe(false);
  expect(s.view.result.current.pos).toBeNull();
  await waitFor(() => expect(s.view.result.current.summary).not.toBeNull());
  expect(s.loadChanges).toHaveBeenCalledWith('b1', expect.any(String));
  expect(s.view.result.current.summary).toMatchObject({
    statusChanges: [{ cardId: 'b-p1', from: 'not-started', to: 'done', byAgent: false }],
    byPeople: 1,
    byAgents: 1,
  });
  act(() => s.view.result.current.closeSummary());
  expect(s.view.result.current.summary).toBeNull();
  expect(s.view.result.current.idle).toBe(true);
});

test('a walk that found every lane closed picks up a lane that opens later', () => {
  const closedAll = board();
  closedAll.lanes = closedAll.lanes.map((l) => ({
    ...l,
    valueCards: [{ id: `g-${l.id}`, title: 'Goal', target: null, achieved: { by: asPerson, at: 'x' } }],
  }));
  const { view } = setup(closedAll);
  act(() => view.result.current.join());
  expect(view.result.current.active).toBe(true);
  expect(view.result.current.pos).toBeNull();
  view.rerender({ b: board() });
  expect(view.result.current.pos).toEqual({ laneId: 'lane-b', cardId: null });
});

test('while a start is in flight the walk is pending: no join offer, no start button', async () => {
  let release: () => void = () => {};
  const s = setup(board(undefined, false));
  s.send.mockImplementationOnce((command) => new Promise((done) => (release = () => done({ change: entry(command) }))));
  let pending: Promise<void> = Promise.resolve();
  act(() => {
    pending = s.view.result.current.start({ kind: 'lastCheckIn' });
  });
  s.view.rerender({ b: board() }); // the SSE echo lands before the HTTP answer
  expect(s.view.result.current.joinable).toBe(false);
  expect(s.view.result.current.idle).toBe(false);
  await act(async () => {
    release();
    await pending;
  });
  expect(s.view.result.current.active).toBe(true);
});

test('"New" flags only show on a client that walks the check-in', () => {
  const cards = [
    ...defaultCards(),
    cardFixture({ id: 'fresh', laneId: 'lane-c', createdBy: { by: asAgentSelf, at: '2026-10-28T21:04:51.664Z' } }),
  ];
  const { view } = setup(board(cards));
  expect(view.result.current.newIds.size).toBe(0);
  act(() => view.result.current.join());
  expect([...view.result.current.newIds]).toEqual(['fresh']);
});

test('end sends checkIn.end and returns the server summary', async () => {
  const summary: CheckInSummary = {
    statusChanges: [],
    newCards: [],
    goalsAchieved: [],
    goalsUnachieved: [],
    stillBlocked: [],
    byPeople: 3,
    byAgents: 1,
  };
  const s = setup(board(undefined, false), summary);
  await act(() => s.view.result.current.start({ kind: 'lastCheckIn' }));
  s.view.rerender({ b: board() });
  let got: CheckInSummary | undefined;
  await act(async () => {
    got = await s.view.result.current.end();
  });
  expect(s.send).toHaveBeenLastCalledWith({ type: 'checkIn.end' });
  expect(got).toEqual(summary);
  expect(s.view.result.current.summary).toEqual(summary);
  expect(s.view.result.current.active).toBe(false);
  expect(s.loadChanges).not.toHaveBeenCalled(); // the ending client has the server's summary
});

test('an end that lost the race to another client leaves the walk idle, not stuck on a check-in that is gone', async () => {
  const s = setup(board(undefined, false), undefined, []);
  await act(() => s.view.result.current.start({ kind: 'lastCheckIn' }));
  s.view.rerender({ b: board() });
  let reject!: (e: Error) => void;
  s.send.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
  let ending!: Promise<unknown>;
  act(() => {
    ending = s.view.result.current.end().catch((e: Error) => e);
  });
  expect(s.view.result.current.ending).toBe(true);
  s.view.rerender({ b: board(undefined, false) }); // the other client's end arrives first
  await act(async () => {
    reject(new Error('no active check-in'));
    expect(await ending).toEqual(new Error('no active check-in'));
  });
  expect(s.view.result.current.active).toBe(false);
  expect(s.view.result.current.ending).toBe(false);
  // Back to idle, and the summary of the check-in the other client ended is rebuilt from the log.
  await waitFor(() => expect(s.view.result.current.summary).not.toBeNull());
  expect(s.loadChanges).toHaveBeenCalled();
  expect(s.view.result.current.pos).toBeNull();
});

describe('clones', () => {
  const clone = (id: string, at: string) => ({
    id,
    of: { boardId: 'owner', cardId: 'x' },
    laneId: 'lane-c',
    zoneId: null,
    x: 0,
    y: 0,
    createdBy: { by: asAgentSelf, at },
  });

  // F25: the "New" flag is for what arrived during the walk, a linked clone as much as a card.
  test('a clone made during the check-in is flagged new, one made before is not', () => {
    const b = board();
    b.clones = [clone('k-new', '2026-10-28T21:04:51.664Z'), clone('k-old', '2026-10-28T20:00:00.000Z')];
    const { view } = setup(b);
    act(() => view.result.current.join());
    expect([...view.result.current.newIds]).toEqual(['k-new']);
  });
});
