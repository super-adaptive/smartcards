import { describe, expect, test } from 'vitest';
import { fixtureType, registryOf } from './cardTypes/fixture';
import { applyCommand } from './commands';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';

// Value-card links (#4) and code card types (#8) both fold extra steps into one change: reactions first, then settle.
const registry = registryOf(fixtureType);
const run = (b: Board, cmd: Command) =>
  applyCommand(b, cmd, { actor: asPerson, ...ctx(), cardTypes: registry, settle: true });

function board(): Board {
  const b = makeBoard();
  b.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
  b.lanes[0]!.valueCards = [{ id: 'v1', title: 'Goal', target: null, achieved: null }];
  b.cards = [
    cardFixture({
      id: 'c1',
      typeId: 'fx',
      valueCardIds: ['v1'],
      typeData: { fixture: { v: '1', data: { count: 1 } } },
    }),
    cardFixture({ id: 'c2', valueCardIds: ['v1'], statusId: b.doneStatusId }),
  ];
  return b;
}

describe('settle with code card types', () => {
  test('a typed linked card moving lanes reacts, drops its link and achieves the old goal in one undo step', () => {
    const before = board();
    const r = run(before, { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 0, y: 0 });
    const c1 = r.board.cards.find((c) => c.id === 'c1')!;
    expect(c1.typeData?.fixture?.data.moves).toBe(1);
    expect(c1.valueCardIds ?? []).toEqual([]);
    expect(r.board.lanes[0]!.valueCards[0]!.achieved).not.toBeNull();
    expect(r.resolved.type).toBe('batch');

    const back = applyCommand(r.board, r.inverse!, {
      actor: asPerson,
      ...ctx(),
      cardTypes: registry,
      skipReactions: true,
    });
    expect(back.board.cards).toEqual(before.cards);
    expect(back.board.lanes[0]!.valueCards[0]!.achieved).toBeNull();
  });

  test('a refused reaction stops the write before settle achieves anything', () => {
    const b = board();
    b.cards[0]!.typeData = { fixture: { v: '1', data: { count: 0 } } };
    expect(() => run(b, { type: 'card.setStatus', cardId: 'c1', statusId: b.doneStatusId })).toThrow(/count first/);
  });
});
