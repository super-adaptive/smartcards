import { describe, expect, test } from 'vitest';
import { applyCommand, CommandError } from './commands';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';

const run = (board: Board, command: Command) => applyCommand(board, command, { actor: asPerson, ...ctx(0) });

function withGoal(): Board {
  const b = makeBoard();
  b.lanes[0]!.valueCards = [{ id: 'v1', title: 'Goal', target: null, achieved: null }];
  return b;
}

function expectRejected(board: Board, command: unknown, message: string) {
  const before = structuredClone(board);
  try {
    run(board, command as Command);
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    expect((e as CommandError).code).toBe('invalid');
    expect((e as CommandError).message).toBe(message);
    expect(board).toEqual(before);
    return;
  }
  throw new Error('expected CommandError(invalid)');
}

describe('patch allowlists', () => {
  test.each(['cards', 'version', 'activeCheckIn', 'id', 'lanes', 'lastCheckIn', 'relations'])(
    'config.update rejects %s',
    (key) => {
      expectRejected(
        makeBoard(),
        { type: 'config.update', patch: { title: 'ok', [key]: null } },
        `board field "${key}" cannot be patched`,
      );
    },
  );

  test('config.update still accepts every allowed key', () => {
    const b = makeBoard();
    const r = run(b, {
      type: 'config.update',
      patch: { title: 'T', description: 'D', statuses: b.statuses, people: b.people, views: b.views },
    });
    expect(r.board.title).toBe('T');
  });

  test.each(['valueCards', 'id', 'index'])('lane.update rejects %s', (key) => {
    expectRejected(
      makeBoard(),
      { type: 'lane.update', laneId: 'lane-a', patch: { title: 'x', [key]: [] } },
      `lane field "${key}" cannot be patched`,
    );
  });

  test.each(['achieved', 'id'])('valueCard.update rejects %s', (key) => {
    expectRejected(
      withGoal(),
      { type: 'valueCard.update', laneId: 'lane-a', valueCardId: 'v1', patch: { title: 'x', [key]: 'y' } },
      `value card field "${key}" cannot be patched`,
    );
  });

  test('card.update checks keys before looking up the card', () => {
    expectRejected(
      makeBoard(),
      { type: 'card.update', cardId: 'missing', patch: { statusId: 'done' } },
      'card field "statusId" cannot be patched',
    );
  });

  test.each(['__proto__', 'constructor', 'prototype'])('card.update rejects custom field key %s', (key) => {
    const b = makeBoard();
    b.cards.push(cardFixture());
    const patch = JSON.parse(`{"fields":{"${key}":"x"}}`);
    expectRejected(b, { type: 'card.update', cardId: 'c1', patch }, `card custom field "${key}" cannot be patched`);
    expect(Object.getPrototypeOf(b.cards[0]!.fields)).toBe(Object.prototype);
  });
});
