import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { burnup } from './burnup';
import { applyCommand } from './commands';
import { asPerson, cardFixture, makeBoard } from './testing';
import type { Board, ChangeEntry, Command } from './types';

const DAY = 24 * 3600 * 1000;
const T0 = Date.parse('2026-10-01T09:00:00.000Z');
const day = (n: number) => new Date(T0 + n * DAY).toISOString();

/** A board with goal `v1` on lane-a, then each step applied as a new write at its day; the log as the store keeps it. */
function history(steps: [number, Command][], start: Board = goalBoard()) {
  let board = start;
  const changes: ChangeEntry[] = [];
  let n = 0;
  for (const [d, command] of steps) {
    const r = applyCommand(board, command, {
      actor: asPerson,
      now: day(d),
      newId: () => `id-${++n}`,
      boardTypes: BUILT_IN_BOARD_TYPES,
      settle: true,
    });
    board = { ...r.board, version: board.version + 1 };
    changes.push({
      seq: board.version,
      at: day(d),
      actor: asPerson,
      checkInId: null,
      command: r.resolved,
      inverse: r.inverse,
      cardIds: r.cardIds,
    });
  }
  return { board, changes };
}

function goalBoard(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [
    { id: 'v1', title: 'Launch', target: null, achieved: null },
    { id: 'v2', title: 'Other', target: null, achieved: null },
  ];
  b.statuses.push({ id: 'dropped', name: 'Dropped', color: '#999999', badge: '–', key: '6', role: 'dropped' });
  return b;
}

const create = (id: string, links = ['v1'], statusId = 'not-started'): Command => ({
  type: 'card.create',
  card: { id, laneId: 'lane-a', title: id, valueCardIds: links, statusId },
});
const done = (cardId: string): Command => ({ type: 'card.setStatus', cardId, statusId: 'done' });

describe('burnup', () => {
  test('a goal nothing was ever linked to has no series and no estimate', () => {
    const { board, changes } = history([[0, create('c1', [])]]);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(3) });
    expect(r).toMatchObject({ title: 'Launch', laneId: 'lane-a', scope: 0, done: 0, remaining: 0, points: [] });
    expect(r.estimate).toBeNull();
    expect(r.velocity).toBe(0);
  });

  test('remaining falls as linked cards are done; velocity and the estimate come from the last weeks', () => {
    const { board, changes } = history([
      [0, create('c1')],
      [0, create('c2')],
      [0, create('c3')],
      [0, create('x', ['v2'])],
      [7, done('c1')],
      [14, done('c2')],
      [15, done('x')],
    ]);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(21) });
    expect(r).toMatchObject({ scope: 3, done: 2, remaining: 1, weeks: 4 });
    expect(r.points).toEqual([
      { at: day(0), scope: 1, remaining: 1 },
      { at: day(0), scope: 2, remaining: 2 },
      { at: day(0), scope: 3, remaining: 3 },
      { at: day(7), scope: 3, remaining: 2 },
      { at: day(14), scope: 3, remaining: 1 },
      { at: day(21), scope: 3, remaining: 1 },
    ]);
    // The goal is three weeks old, so three weeks count: (day 0, 7], (7, 14], (14, 21].
    expect(r.weekly).toEqual([1, 1, 0]);
    expect(r.velocity).toBeCloseTo(2 / 3);
    expect(r.estimate).toEqual({
      at: new Date(Date.parse(day(21)) + 1.5 * 7 * DAY).toISOString(),
      earliest: day(28),
      latest: null,
    });
    expect(r).toMatchObject({ added: 3, removed: 0 });
  });

  test('the window is the widget weeks, and the range runs from the fastest to the slowest week', () => {
    const steps: [number, Command][] = [];
    for (let i = 0; i < 10; i++) steps.push([0, create(`c${i}`)]);
    steps.push([1, done('c0')], [8, done('c1')], [9, done('c2')], [15, done('c3')]);
    const { board, changes } = history(steps);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(21), weeks: 2 });
    expect(r.weekly).toEqual([2, 1]);
    expect(r.velocity).toBe(1.5);
    expect(r.remaining).toBe(6);
    expect(r.estimate).toEqual({
      at: new Date(Date.parse(day(21)) + 4 * 7 * DAY).toISOString(),
      earliest: day(21 + 21),
      latest: day(21 + 42),
    });
  });

  test('dropped cards leave the scope, and a reopened card counts minus one', () => {
    const { board, changes } = history([
      [0, create('c1')],
      [0, create('c2')],
      [1, done('c1')],
      [2, { type: 'card.setStatus', cardId: 'c2', statusId: 'dropped' }],
      [3, { type: 'card.setStatus', cardId: 'c1', statusId: 'in-progress' }],
    ]);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(4) });
    expect(r).toMatchObject({ scope: 1, done: 0, remaining: 1, added: 2, removed: 1 });
    expect(r.weekly).toEqual([0]);
    expect(r.points.map((p) => [p.scope, p.remaining])).toEqual([
      [1, 1],
      [2, 2],
      [2, 1],
      [1, 0],
      [1, 1],
      [1, 1],
    ]);
  });

  test('a link added later is a scope step; an unlink and a delete take scope away, a restore brings it back', () => {
    const { board, changes } = history([
      [0, create('c1')],
      [0, create('c2', [])],
      [2, { type: 'card.update', cardId: 'c2', patch: { valueCardIds: ['v1'] } }],
      [3, { type: 'card.delete', cardId: 'c1' }],
      [4, { type: 'card.update', cardId: 'c2', patch: { valueCardIds: [] } }],
    ]);
    const restored = history(
      [
        [
          5,
          {
            type: 'card.restore',
            card: cardFixture({ id: 'c1', laneId: 'lane-a', valueCardIds: ['v1'] }),
            relations: [],
          },
        ],
      ],
      board,
    );
    const r = burnup(
      restored.board,
      [...changes, ...restored.changes.map((c) => ({ ...c, seq: c.seq }))],
      { valueCardId: 'v1' },
      {
        now: day(6),
      },
    );
    expect(r.points.map((p) => p.scope)).toEqual([1, 2, 1, 0, 1, 1]);
    expect(r.scope).toBe(1);
  });

  test('a card moved to another lane loses its link through the settle pass, in the same change', () => {
    const { board, changes } = history([
      [0, create('c1')],
      [1, { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 0, y: 0 }],
    ]);
    expect(changes[1]!.command.type).toBe('batch');
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(2) });
    expect(r.points.map((p) => p.scope)).toEqual([1, 0, 0]);
    expect(r.removed).toBe(1);
  });

  test('cards on the board before its log began are the starting scope', () => {
    const start = goalBoard();
    start.cards = [
      cardFixture({ id: 'old1', valueCardIds: ['v1'] }),
      cardFixture({ id: 'old2', valueCardIds: ['v1'], statusId: 'done' }),
    ];
    const { board, changes } = history([[3, done('old1')]], start);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(4) });
    expect(r.points).toEqual([
      { at: day(3), scope: 2, remaining: 1 },
      { at: day(3), scope: 2, remaining: 0 },
      { at: day(4), scope: 2, remaining: 0 },
    ]);
    expect(r.estimate).toBeNull();
    expect(r.remaining).toBe(0);
  });

  test('cards a move took away were in scope before it', () => {
    const { board, changes } = history([
      [0, create('c1')],
      [0, create('c2')],
    ]);
    const moved = structuredClone(board.cards.find((c) => c.id === 'c1')!);
    const after = { ...board, cards: board.cards.filter((c) => c.id !== 'c1'), version: board.version + 1 };
    const move: ChangeEntry = {
      seq: after.version,
      at: day(2),
      actor: asPerson,
      checkInId: null,
      command: {
        type: 'card.moveToBoard',
        to: 'b2',
        places: [{ cardId: 'c1', laneId: 'l', zoneId: null, x: 0, y: 0 }],
        moved: { toSeq: 1, cards: [moved], relations: [], valueRefs: [], heights: [] },
      },
      inverse: { type: 'card.moveBack', moveSeq: after.version },
      cardIds: ['c1'],
    };
    const r = burnup(after, [...changes, move], { valueCardId: 'v1' }, { now: day(3) });
    expect(r.points.map((p) => p.scope)).toEqual([1, 2, 1, 1]);
  });

  test('a goal that is gone still has its history, without a title', () => {
    const { board, changes } = history([
      [0, create('c1')],
      [1, { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' }],
    ]);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(2) });
    expect(r.title).toBeNull();
    expect(r.laneId).toBeNull();
  });

  test('a lane scope counts every card of the lane, linked or not, dropped ones left out', () => {
    const { board, changes } = history([
      [0, create('c1', [])],
      [0, create('c2')],
      [0, { type: 'card.create', card: { id: 'b1', laneId: 'lane-b', title: 'b1' } }],
      [1, done('c1')],
      [2, create('c3', [], 'dropped')],
    ]);
    const r = burnup(board, changes, { laneId: 'lane-a' }, { now: day(3) });
    expect(r).toMatchObject({ valueCardId: null, laneId: 'lane-a', title: 'Lane A', scope: 2, done: 1, remaining: 1 });
    expect(r.points.map((p) => [p.scope, p.remaining])).toEqual([
      [1, 1],
      [2, 2],
      [2, 1],
      [2, 1],
    ]);
  });

  test('a card moved out of the lane leaves its scope, one moved in joins it', () => {
    const { board, changes } = history([
      [0, create('c1', [])],
      [0, { type: 'card.create', card: { id: 'b1', laneId: 'lane-b', title: 'b1' } }],
      [1, { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: null, x: 0, y: 0 }],
      [2, { type: 'card.move', cardId: 'b1', laneId: 'lane-a', zoneId: null, x: 0, y: 0 }],
    ]);
    const r = burnup(board, changes, { laneId: 'lane-a' }, { now: day(3) });
    expect(r.points.map((p) => p.scope)).toEqual([1, 0, 1, 1]);
    expect(r).toMatchObject({ scope: 1, added: 2, removed: 1 });
  });

  test('cards that arrived and left again were in the lane in between', () => {
    const { board, changes } = history([[0, create('c1', [])]]);
    const arrived = cardFixture({ id: 'r1', laneId: 'lane-a', statusId: 'in-progress' });
    const entry = (seq: number, d: number, command: Command, inverse: Command): ChangeEntry => ({
      seq,
      at: day(d),
      actor: asPerson,
      checkInId: null,
      command,
      inverse,
      cardIds: ['r1'],
    });
    const arrive: Command = { type: 'card.arrive', from: { boardId: 'map', seq: 1 }, cards: [arrived], heights: [] };
    const depart: Command = { type: 'card.depart', to: { boardId: 'map', seq: 2 }, cardIds: ['r1'], heights: [] };
    const log = [...changes, entry(2, 1, arrive, depart), entry(3, 2, depart, arrive)];
    const r = burnup({ ...board, version: 3 }, log, { laneId: 'lane-a' }, { now: day(3) });
    expect(r.points.map((p) => p.scope)).toEqual([1, 2, 1, 1]);
  });

  test('a lane that is gone has no title', () => {
    const { board, changes } = history([[0, create('c1', [])]]);
    expect(burnup(board, changes, { laneId: 'nowhere' }, { now: day(1) }).title).toBeNull();
  });

  test('weeks are clamped to 1 to 12, and long histories keep the last point of each hour', () => {
    const steps: [number, Command][] = [[0, create('c0')]];
    for (let i = 0; i < 500; i++) {
      steps.push([i / 100, { type: 'card.setStatus', cardId: 'c0', statusId: i % 2 ? 'not-started' : 'done' }]);
    }
    const { board, changes } = history(steps);
    const r = burnup(board, changes, { valueCardId: 'v1' }, { now: day(6), weeks: 40 });
    expect(r.weeks).toBe(12);
    expect(r.points.length).toBeLessThanOrEqual(400);
    expect(r.points.at(-1)).toEqual({ at: day(6), scope: 1, remaining: 1 });
    expect(burnup(board, changes, { valueCardId: 'v1' }, { now: day(6), weeks: 0 }).weeks).toBe(1);
  });
});
