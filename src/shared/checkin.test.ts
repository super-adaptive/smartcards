import { describe, expect, test } from 'vitest';
import {
  checkInOrder,
  firstStop,
  lastStop,
  nextStop,
  prevStop,
  resolveStop,
  summarizeCheckIn,
  walkProgress,
} from './checkin';
import { applyCommand } from './commands';
import { asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Actor, Board, ChangeEntry, Command } from './types';

function board(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [{ id: 'g1', title: 'Goal', target: null, achieved: { by: asPerson, at: 'x' } }]; // lane-a closed
  b.cards = [
    cardFixture({ id: 'open-none', laneId: 'lane-b', y: 0 }),
    cardFixture({ id: 'open-p2', laneId: 'lane-b', priority: 2, y: 10 }),
    cardFixture({ id: 'open-p1', laneId: 'lane-b', priority: 1, y: 20 }),
    cardFixture({ id: 'decide-p1', laneId: 'lane-b', priority: 1, statusId: 'needs-decision', y: 30 }),
    cardFixture({ id: 'blocked-p3', laneId: 'lane-b', priority: 3, statusId: 'blocked', y: 40 }),
    cardFixture({ id: 'done-1', laneId: 'lane-b', statusId: 'done', y: 50 }),
  ];
  return b;
}

describe('check-in walk', () => {
  test('checkInOrder: blocked, needs-decision, P1, P2, none; done cards excluded', () => {
    expect(checkInOrder(board(), 'lane-b')).toEqual(['blocked-p3', 'decide-p1', 'open-p1', 'open-p2', 'open-none']);
  });

  test('checkInOrder breaks ties by y then x', () => {
    const b = makeBoard();
    b.cards = [
      cardFixture({ id: 'c', x: 5, y: 10 }),
      cardFixture({ id: 'b', x: 0, y: 10 }),
      cardFixture({ id: 'a', x: 99, y: 0 }),
    ];
    expect(checkInOrder(b, 'lane-a')).toEqual(['a', 'b', 'c']);
  });

  test('walk skips closed lanes and stops at each lane header first', () => {
    const b = board();
    expect(firstStop(b)).toEqual({ laneId: 'lane-b', cardId: null });
    expect(nextStop(b, { laneId: 'lane-b', cardId: null })).toEqual({ laneId: 'lane-b', cardId: 'blocked-p3' });
    expect(nextStop(b, { laneId: 'lane-b', cardId: 'open-none' })).toBeNull();
    expect(prevStop(b, { laneId: 'lane-b', cardId: 'blocked-p3' })).toEqual({ laneId: 'lane-b', cardId: null });
    expect(prevStop(b, { laneId: 'lane-b', cardId: null })).toBeNull();
  });

  test('lastStop is the last card of the last open lane, or its header when it has no open cards', () => {
    const b = board();
    expect(lastStop(b)).toEqual({ laneId: 'lane-b', cardId: 'open-none' });
    b.cards = b.cards.filter((c) => c.statusId === 'done');
    expect(lastStop(b)).toEqual({ laneId: 'lane-b', cardId: null });
    b.lanes[1]!.valueCards = [{ id: 'g2', title: 'Goal', target: null, achieved: { by: asPerson, at: 'x' } }];
    expect(lastStop(b)).toBeNull();
  });

  test('walkProgress counts open lanes and the open cards of the stop lane (0 = header)', () => {
    const b = board();
    b.lanes.push({ id: 'lane-c', title: 'Lane C', height: 240, valueCards: [] });
    expect(walkProgress(b, { laneId: 'lane-b', cardId: null })).toEqual({ lane: 1, lanes: 2, card: 0, cards: 5 });
    expect(walkProgress(b, { laneId: 'lane-b', cardId: 'open-p1' })).toEqual({ lane: 1, lanes: 2, card: 3, cards: 5 });
    expect(walkProgress(b, { laneId: 'lane-c', cardId: null })).toEqual({ lane: 2, lanes: 2, card: 0, cards: 0 });
  });

  test('walk visits every open lane top-down, header then cards', () => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'x', laneId: 'lane-a' })];
    expect(nextStop(b, { laneId: 'lane-a', cardId: 'x' })).toEqual({ laneId: 'lane-b', cardId: null });
  });

  test('resolveStop keeps the focused card when others reorder, moves on when it becomes done', () => {
    const b = board();
    const pos = { laneId: 'lane-b', cardId: 'open-p1' };
    const reordered = structuredClone(b);
    reordered.cards.find((c) => c.id === 'open-none')!.priority = 1;
    expect(resolveStop(reordered, pos)).toEqual(pos);

    const done = structuredClone(b);
    done.cards.find((c) => c.id === 'open-p1')!.statusId = 'done';
    expect(resolveStop(done, pos)).toEqual({ laneId: 'lane-b', cardId: 'open-p2' }); // next in rank order
  });

  test('resolveStop falls back to the next lane when nothing follows', () => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'x', laneId: 'lane-a', y: 0 }), cardFixture({ id: 'z', laneId: 'lane-b' })];
    const done = structuredClone(b);
    done.cards[0]!.statusId = 'done';
    expect(resolveStop(done, { laneId: 'lane-a', cardId: 'x' })).toEqual({ laneId: 'lane-b', cardId: null });
  });

  test('resolveStop for a deleted card goes to the first card stop of its lane, else the next lane header', () => {
    const b = makeBoard();
    b.cards = [
      cardFixture({ id: 'x', laneId: 'lane-a', y: 0 }),
      cardFixture({ id: 'y', laneId: 'lane-a', y: 10 }),
      cardFixture({ id: 'z', laneId: 'lane-b' }),
    ];
    const gone = structuredClone(b);
    gone.cards.shift();
    expect(resolveStop(gone, { laneId: 'lane-a', cardId: 'x' })).toEqual({ laneId: 'lane-a', cardId: 'y' });
    gone.cards = gone.cards.filter((c) => c.id !== 'y');
    expect(resolveStop(gone, { laneId: 'lane-a', cardId: 'x' })).toEqual({ laneId: 'lane-b', cardId: null });
  });

  test('resolveStop for a card moved to another lane continues after its rank, not at the lane header', () => {
    const b = board();
    const moved = structuredClone(b);
    moved.cards.find((c) => c.id === 'open-p2')!.laneId = 'lane-a'; // lane-a is closed, so the card leaves the walk
    expect(resolveStop(moved, { laneId: 'lane-b', cardId: 'open-p2' })).toEqual({
      laneId: 'lane-b',
      cardId: 'open-none',
    });
  });

  test('resolveStop falls back to the first stop when the lane no longer exists', () => {
    const b = board();
    expect(resolveStop(b, { laneId: 'vanished', cardId: null })).toEqual(firstStop(b));
    expect(resolveStop(b, { laneId: 'vanished', cardId: 'open-p1' })).toEqual(firstStop(b));
  });
});

function recorder(start: Board) {
  let b = start;
  const entries: ChangeEntry[] = [];
  let n = 0;
  return {
    get board() {
      return b;
    },
    entries,
    run(command: Command, actor: Actor, checkInId: string | null = 'ci1') {
      const r = applyCommand(b, command, { actor, ...ctx(n++ % 10) });
      b = r.board;
      entries.push({
        seq: entries.length + 1,
        at: ctx().now,
        actor,
        checkInId,
        command: r.resolved,
        inverse: r.inverse,
        cardIds: r.cardIds,
      });
    },
  };
}

describe('summarizeCheckIn', () => {
  test('summarizeCheckIn collapses status changes and splits people/agents', () => {
    const start = makeBoard();
    start.lanes[0]!.valueCards = [{ id: 'g1', title: 'Goal', target: null, achieved: null }];
    start.cards = [
      cardFixture({ id: 'c1' }),
      cardFixture({ id: 'c2' }),
      cardFixture({ id: 'c3', statusId: 'blocked' }),
      cardFixture({ id: 'c4' }),
    ];
    const r = recorder(start);
    r.run({ type: 'card.setStatus', cardId: 'c1', statusId: 'in-progress' }, asPerson);
    r.run({ type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' }, asAgentSelf);
    r.run({ type: 'card.toggleDone', cardId: 'c2' }, asPerson);
    r.run({ type: 'card.setStatus', cardId: 'c3', statusId: 'in-progress' }, asPerson);
    r.run({ type: 'card.setStatus', cardId: 'c3', statusId: 'blocked' }, asPerson); // back where it began: dropped
    r.run({ type: 'card.create', card: { laneId: 'lane-b', title: 'New', id: 'n1' } }, asAgentSelf);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true }, asPerson);
    r.run({ type: 'card.setStatus', cardId: 'c4', statusId: 'in-progress' }, asPerson, 'other'); // other check-in: ignored

    const s = summarizeCheckIn(r.board, r.entries, 'ci1');
    expect(s.statusChanges).toEqual([
      { cardId: 'c1', from: 'not-started', to: 'blocked', byAgent: true },
      { cardId: 'c2', from: 'not-started', to: 'done', byAgent: false },
    ]);
    expect(s.newCards).toEqual([{ cardId: 'n1', byAgent: true }]);
    expect(s.goalsAchieved).toEqual([{ laneId: 'lane-a', valueCardId: 'g1' }]);
    expect(s.stillBlocked).toEqual(['c1', 'c3']);
    expect(s.byPeople).toBe(5);
    expect(s.byAgents).toBe(2);
  });

  test('checkIn.start and checkIn.end are bookkeeping, not counted as changes', () => {
    const r = recorder(makeBoard());
    r.run({ type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' }, asPerson);
    r.run({ type: 'card.create', card: { laneId: 'lane-a', title: 'New', id: 'n1' } }, asAgentSelf);
    r.run({ type: 'checkIn.end' }, asPerson);
    const s = summarizeCheckIn(r.board, r.entries, 'ci1');
    expect(s.byPeople).toBe(0);
    expect(s.byAgents).toBe(1);
  });

  test('goals that were un-achieved again are not listed', () => {
    const start = makeBoard();
    start.lanes[0]!.valueCards = [{ id: 'g1', title: 'Goal', target: null, achieved: null }];
    const r = recorder(start);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true }, asPerson);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: false }, asPerson);
    expect(summarizeCheckIn(r.board, r.entries, 'ci1').goalsAchieved).toEqual([]);
  });

  // The reported meeting: the last open goal of a lane is achieved (closing it), then a goal achieved before the
  // meeting is un-achieved. Only the first used to show up, so it read as if the undo had not counted.
  test('a goal achieved before the check-in and un-achieved during it is listed as no longer achieved', () => {
    const start = makeBoard();
    start.lanes[0]!.valueCards = [
      { id: 'g1', title: 'Earlier goal', target: null, achieved: { by: asPerson, at: 'before' } },
      { id: 'g2', title: 'Last goal', target: null, achieved: null },
    ];
    const r = recorder(start);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g2', achieved: true }, asPerson);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: false }, asPerson);
    const s = summarizeCheckIn(r.board, r.entries, 'ci1');
    expect(s.goalsAchieved).toEqual([{ laneId: 'lane-a', valueCardId: 'g2' }]);
    expect(s.goalsUnachieved).toEqual([{ laneId: 'lane-a', valueCardId: 'g1' }]);
  });

  test('goals are reported by their net change, like statuses: un-achieved and re-achieved is no change', () => {
    const start = makeBoard();
    start.lanes[0]!.valueCards = [
      { id: 'g1', title: 'Goal', target: null, achieved: { by: asPerson, at: 'before' } },
      { id: 'g2', title: 'Other', target: null, achieved: null },
    ];
    const r = recorder(start);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: false }, asPerson);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true }, asPerson);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g2', achieved: false }, asPerson); // no-op
    const s = summarizeCheckIn(r.board, r.entries, 'ci1');
    expect(s.goalsAchieved).toEqual([]);
    expect(s.goalsUnachieved).toEqual([]);
  });

  test('commands inside a batch are summarized one by one; the batch counts as one change', () => {
    const start = makeBoard();
    start.lanes[0]!.valueCards = [{ id: 'g1', title: 'Goal', target: null, achieved: null }];
    start.cards = [cardFixture({ id: 'c1' })];
    const r = recorder(start);
    r.run(
      {
        type: 'batch',
        commands: [
          { type: 'card.setStatus', cardId: 'c1', statusId: 'done' },
          { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true },
          { type: 'card.create', card: { laneId: 'lane-b', title: 'New', id: 'n1' } },
        ],
      },
      asAgentSelf,
    );
    const s = summarizeCheckIn(r.board, r.entries, 'ci1');
    expect(s.statusChanges).toEqual([{ cardId: 'c1', from: 'not-started', to: 'done', byAgent: true }]);
    expect(s.goalsAchieved).toEqual([{ laneId: 'lane-a', valueCardId: 'g1' }]);
    expect(s.newCards).toEqual([{ cardId: 'n1', byAgent: true }]);
    expect(s.byAgents).toBe(1);
  });

  test('a goal removed during the check-in is not listed, whichever way it changed first', () => {
    const start = makeBoard();
    start.lanes[0]!.valueCards = [
      { id: 'g1', title: 'Achieved here', target: null, achieved: null },
      { id: 'g2', title: 'Undone here', target: null, achieved: { by: asPerson, at: 'before' } },
    ];
    const r = recorder(start);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true }, asPerson);
    r.run({ type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g2', achieved: false }, asPerson);
    r.run({ type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'g1' }, asPerson);
    r.run({ type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'g2' }, asPerson);
    const s = summarizeCheckIn(r.board, r.entries, 'ci1');
    expect(s.goalsAchieved).toEqual([]);
    expect(s.goalsUnachieved).toEqual([]);
  });
});
