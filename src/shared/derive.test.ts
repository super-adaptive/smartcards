import { describe, expect, test } from 'vitest';
import {
  baselineTime,
  changedCardIds,
  closedLaneIds,
  isClosedStatus,
  isLaneClosed,
  isReadyToClose,
  laneCards,
  laneRollup,
  linkedCardIds,
  linkedProgress,
  relationChain,
} from './derive';
import { asPerson, cardFixture, makeBoard } from './testing';
import type { Board, ChangeEntry } from './types';

const stamp = { by: asPerson, at: '2026-10-28T20:00:00.000Z' };

function board(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [
    { id: 'v1', title: 'G1', target: null, achieved: null },
    { id: 'v2', title: 'G2', target: null, achieved: null },
  ];
  return b;
}

describe('derive', () => {
  test('isClosedStatus is true for done and dropped roles only', () => {
    const b = board();
    b.statuses.push({ id: 'dropped', name: 'Dropped', color: '#999999', badge: '–', key: '6', role: 'dropped' });
    expect(isClosedStatus(b, 'done')).toBe(true);
    expect(isClosedStatus(b, 'dropped')).toBe(true);
    expect(isClosedStatus(b, 'blocked')).toBe(false);
  });

  test('lane closes only when every value card is achieved', () => {
    const b = board();
    const lane = b.lanes[0]!;
    expect(isLaneClosed(lane)).toBe(false);
    lane.valueCards[0]!.achieved = stamp;
    expect(isLaneClosed(lane)).toBe(false);
    lane.valueCards[1]!.achieved = stamp;
    expect(isLaneClosed(lane)).toBe(true);
    expect([...closedLaneIds(b)]).toEqual(['lane-a']);
    lane.valueCards[0]!.achieved = null;
    expect(isLaneClosed(lane)).toBe(false);
    expect(isLaneClosed(b.lanes[1]!)).toBe(false); // no value cards: never closed
  });

  test('isReadyToClose when all cards are done or dropped but goals not achieved', () => {
    const b = board();
    expect(isReadyToClose(b, 'lane-a')).toBe(false); // no cards
    b.cards = [cardFixture({ id: 'c1', statusId: 'done' }), cardFixture({ id: 'c2', statusId: 'in-progress' })];
    expect(isReadyToClose(b, 'lane-a')).toBe(false);
    b.cards[1]!.statusId = 'done';
    expect(isReadyToClose(b, 'lane-a')).toBe(true);
    for (const v of b.lanes[0]!.valueCards) v.achieved = stamp;
    expect(isReadyToClose(b, 'lane-a')).toBe(false); // already closed
    expect(isReadyToClose(b, 'missing')).toBe(false);
  });

  test('laneRollup counts per status in status order', () => {
    const b = board();
    b.cards = [
      cardFixture({ id: 'c1', statusId: 'done' }),
      cardFixture({ id: 'c2', statusId: 'not-started' }),
      cardFixture({ id: 'c3', statusId: 'done' }),
      cardFixture({ id: 'c4', laneId: 'lane-b', statusId: 'blocked' }),
    ];
    expect(laneCards(b, 'lane-a').map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    expect(laneRollup(b, 'lane-a')).toEqual([
      { statusId: 'not-started', count: 1 },
      { statusId: 'done', count: 2 },
    ]);
  });

  test('relationChain follows both directions transitively and stops at cycles', () => {
    const b = makeBoard();
    b.cards = ['a', 'b', 'c', 'd', 'e'].map((id) => cardFixture({ id }));
    b.relations = [
      { id: 'r1', typeId: 'needs', from: 'a', to: 'b' },
      { id: 'r2', typeId: 'needs', from: 'b', to: 'c' },
      { id: 'r3', typeId: 'needs', from: 'c', to: 'a' }, // cycle
      { id: 'r4', typeId: 'needs', from: 'd', to: 'b' }, // sibling upstream of b
    ];
    expect([...relationChain(b, 'b')].sort()).toEqual(['a', 'b', 'c', 'd']);
    expect([...relationChain(b, 'e')]).toEqual(['e']);
  });

  test('changedCardIds collects cardIds from entries after the given time', () => {
    const entry = (seq: number, at: string, cardIds: string[]): ChangeEntry => ({
      seq,
      at,
      actor: asPerson,
      checkInId: null,
      command: { type: 'checkIn.end' },
      inverse: null,
      cardIds,
    });
    const changes = [
      entry(1, '2026-10-28T20:00:00.000Z', ['old']),
      entry(2, '2026-10-28T21:00:00.000Z', ['x', 'y']),
      entry(3, '2026-10-28T21:50:06.424Z', ['y', 'z']),
    ];
    expect([...changedCardIds(changes, '2026-10-28T20:00:00.000Z')].sort()).toEqual(['x', 'y', 'z']);
    expect(changedCardIds(changes, '2026-10-28T21:50:06.424Z').size).toBe(0);
  });

  test('baselineTime: lastCheckIn gives endedAt or null; window subtracts hours', () => {
    const b = makeBoard();
    const now = '2026-10-28T22:39:27.981Z';
    expect(baselineTime(b, { kind: 'lastCheckIn' }, now)).toBeNull();
    b.lastCheckIn = { id: 'ci', endedAt: '2026-10-27T21:00:00.000Z' };
    expect(baselineTime(b, { kind: 'lastCheckIn' }, now)).toBe('2026-10-27T21:00:00.000Z');
    expect(baselineTime(b, { kind: 'window', hours: 2 }, now)).toBe(
      new Date(new Date(now).getTime() - 2 * 3600_000).toISOString(),
    );
  });
});

describe('linkedProgress', () => {
  const linked = () => {
    const b = board();
    b.statuses.push({ id: 'dropped', name: 'Dropped', color: '#999999', badge: '-', key: '6', role: 'dropped' });
    const mk = (id: string, statusId: string) => cardFixture({ id, statusId, valueCardIds: ['v1'] });
    b.cards = [mk('a', 'done'), mk('b', 'done'), mk('c', 'done'), mk('d', 'dropped'), mk('e', 'not-started')];
    return b;
  };
  test('excludes dropped cards from both sides', () => {
    expect(linkedProgress(linked(), 'lane-a', 'v1')).toEqual({ done: 3, total: 4 });
  });
  test('is null without links', () => {
    expect(linkedProgress(linked(), 'lane-a', 'v2')).toBeNull();
  });
  test('all dropped gives 0/0', () => {
    const b = linked();
    for (const c of b.cards) c.statusId = 'dropped';
    expect(linkedProgress(b, 'lane-a', 'v1')).toEqual({ done: 0, total: 0 });
  });
  test('linkedCardIds lists the linked cards', () => {
    expect(linkedCardIds(linked(), 'v1')).toHaveLength(5);
  });
});
