import { describe, expect, test } from 'vitest';
import { celebrationFor } from './celebrate';
import { applyCommand } from './commands';
import { asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Actor, Board, ChangeEntry, Command } from './types';

function setup(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [
    { id: 'g1', title: 'G1', target: null, achieved: null },
    { id: 'g2', title: 'G2', target: null, achieved: { by: asPerson, at: 'x' } },
  ];
  b.lanes[1]!.valueCards = [
    { id: 'g3', title: 'G3', target: null, achieved: null },
    { id: 'g4', title: 'G4', target: null, achieved: null },
  ];
  b.cards = [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2', statusId: 'done' })];
  return b;
}

function celebrate(before: Board, command: Command, actor: Actor) {
  const r = applyCommand(before, command, { actor, ...ctx() });
  const change: ChangeEntry = {
    seq: 1,
    at: ctx().now,
    actor,
    checkInId: null,
    command: r.resolved,
    inverse: r.inverse,
    cardIds: r.cardIds,
  };
  return celebrationFor(before, r.board, change);
}

describe('celebrationFor', () => {
  test('card done → cardDone; last goal by person → laneClosed; by agent → cardDone at most', () => {
    const b = setup();
    expect(celebrate(b, { type: 'card.toggleDone', cardId: 'c1' }, asPerson)).toBe('cardDone');
    expect(celebrate(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, asPerson)).toBe('cardDone');
    expect(
      celebrate(b, { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true }, asPerson),
    ).toBe('laneClosed');
    expect(
      celebrate(b, { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g1', achieved: true }, asAgentSelf),
    ).toBe('cardDone');
    expect(celebrate(b, { type: 'card.toggleDone', cardId: 'c1' }, asAgentSelf)).toBe('cardDone');
  });

  test('goal that does not close its lane is goalAchieved; non-events are none', () => {
    const b = setup();
    expect(
      celebrate(b, { type: 'valueCard.setAchieved', laneId: 'lane-b', valueCardId: 'g3', achieved: true }, asPerson),
    ).toBe('goalAchieved');
    expect(celebrate(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' }, asPerson)).toBe('none');
    expect(celebrate(b, { type: 'card.toggleDone', cardId: 'c2' }, asPerson)).toBe('none'); // reopening
    expect(
      celebrate(b, { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'g2', achieved: false }, asPerson),
    ).toBe('none');
  });
});
