import { describe, expect, test } from 'vitest';
import { type ApplyContext, applyCommand } from './commands';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';

const c = (): ApplyContext => ({ actor: asPerson, ...ctx() });
const run = (board: Board, command: Command) => applyCommand(board, command, c());

function boardWithCard() {
  const b = makeBoard();
  b.types.push({ id: 'risk-code', name: 'Risk', icon: '⚠️', codeType: 'risk' });
  b.cards.push(cardFixture({ id: 'c1', typeId: 'risk-code' }));
  return b;
}

describe('type data on cards', () => {
  test('stores type data on create and update, with an inverse that removes it', () => {
    const b = boardWithCard();
    const r = run(b, {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { likelihood: 3 } } } },
    });
    expect(r.board.cards[0]!.typeData?.risk?.data.likelihood).toBe(3);
    expect(r.inverse).toEqual({
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { likelihood: null } } } },
    });
    const back = run(r.board, r.inverse!);
    expect(back.board.cards[0]!.typeData).toBeUndefined();

    const created = run(b, {
      type: 'card.create',
      card: {
        laneId: 'lane-a',
        title: 'New',
        typeId: 'risk-code',
        typeData: { risk: { v: '1', data: { impact: 2 } } },
      },
    });
    expect(created.board.cards.at(-1)!.typeData?.risk?.data.impact).toBe(2);
  });

  test('merges per type id', () => {
    const b = boardWithCard();
    b.cards[0]!.typeData = { other: { v: '1', data: { a: 1 } }, risk: { v: '1', data: { likelihood: 1 } } };
    const r = run(b, {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { likelihood: 4 } } } },
    });
    expect(r.board.cards[0]!.typeData?.other?.data.a).toBe(1);
    expect(r.board.cards[0]!.typeData?.risk?.data.likelihood).toBe(4);
    expect(r.inverse).toEqual({
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { likelihood: 1 } } } },
    });
  });

  test("keeps another type's data when the type changes", () => {
    const b = boardWithCard();
    b.cards[0]!.typeData = { risk: { v: '1', data: { likelihood: 3 } } };
    const away = run(b, { type: 'card.update', cardId: 'c1', patch: { typeId: 'decision' } });
    expect(away.board.cards[0]!.typeData?.risk?.data.likelihood).toBe(3);
    const back = run(away.board, { type: 'card.update', cardId: 'c1', patch: { typeId: 'risk-code' } });
    expect(back.board.cards[0]!.typeData?.risk?.data.likelihood).toBe(3);
  });

  test('refuses unsafe type data keys', () => {
    const b = boardWithCard();
    expect(() =>
      run(b, {
        type: 'card.update',
        cardId: 'c1',
        patch: JSON.parse('{"typeData":{"__proto__":{"v":"1","data":{}}}}'),
      }),
    ).toThrow(/cannot be patched/);
  });
});

describe('code types on a board', () => {
  test('refuses disabling a code type in use', () => {
    const b = boardWithCard();
    const without = b.types.filter((t) => t.id !== 'risk-code');
    expect(() => run(b, { type: 'config.update', patch: { types: without } })).toThrow(
      'type "risk-code" is used by 1 card',
    );
  });

  test('disabling an unused code type is fine', () => {
    const b = boardWithCard();
    b.cards = [];
    const r = run(b, { type: 'config.update', patch: { types: b.types.filter((t) => t.id !== 'risk-code') } });
    expect(r.board.types.some((t) => t.codeType)).toBe(false);
  });

  test('a simple type can become a code type, but a code type cannot change or lose its link', () => {
    const b = boardWithCard();
    const enabled = run(b, {
      type: 'config.update',
      patch: { types: b.types.map((t) => (t.id === 'decision' ? { ...t, codeType: 'decision-code' } : t)) },
    });
    expect(enabled.board.types.find((t) => t.id === 'decision')?.codeType).toBe('decision-code');
    expect(() =>
      run(b, {
        type: 'config.update',
        patch: { types: b.types.map((t) => (t.id === 'risk-code' ? { ...t, codeType: 'other' } : t)) },
      }),
    ).toThrow(/cannot be changed/);
    expect(() =>
      run(b, {
        type: 'config.update',
        patch: { types: b.types.map((t) => (t.id === 'risk-code' ? { id: t.id, name: t.name, icon: t.icon } : t)) },
      }),
    ).toThrow(/cannot be changed/);
  });
});

describe('type data merges per field', () => {
  test('two simultaneous field edits both stay, and undo reverts only its own field', () => {
    const b = boardWithCard();
    const likelihood = run(b, {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { likelihood: 3 } } } },
    });
    const impact = run(likelihood.board, {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { impact: 4 } } } },
    });
    expect(impact.board.cards[0]!.typeData?.risk?.data).toEqual({ likelihood: 3, impact: 4 });
    // Undoing the first edit after the second leaves the second alone.
    const undone = run(impact.board, likelihood.inverse!);
    expect(undone.board.cards[0]!.typeData?.risk?.data).toEqual({ impact: 4 });
  });

  test('null deletes a key and the inverse brings it back exactly', () => {
    const b = boardWithCard();
    b.cards[0]!.typeData = { risk: { v: '1', data: { likelihood: 3, impact: 4 } } };
    const cleared = run(b, {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { impact: null } } } },
    });
    expect(cleared.board.cards[0]!.typeData?.risk?.data).toEqual({ likelihood: 3 });
    const back = run(cleared.board, cleared.inverse!);
    expect(back.board.cards[0]!.typeData).toEqual(b.cards[0]!.typeData);
  });

  test('undo of a first score removes the entry again', () => {
    const b = boardWithCard();
    const scored = run(b, {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { likelihood: 3 } } } },
    });
    const back = run(scored.board, scored.inverse!);
    expect(back.board.cards[0]!.typeData).toBeUndefined();
  });
});
