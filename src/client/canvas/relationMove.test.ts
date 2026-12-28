import { describe, expect, test } from 'vitest';
import { applyCommand } from '../../shared/commands';
import { asPerson, cardFixture, ctx, makeBoard } from '../../shared/testing';
import type { Board, Relation } from '../../shared/types';
import { reattachCommand } from './relationMove';

const relation: Relation = { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' };

function board(): Board {
  const b = makeBoard();
  b.cards = ['a', 'b', 'c'].map((id) => cardFixture({ id }));
  b.relations = [structuredClone(relation)];
  return b;
}

describe('reattachCommand', () => {
  test('moving the `to` end keeps the id, the type and the other end', () => {
    const cmd = reattachCommand(relation, 'to', 'c');
    const { board: next } = applyCommand(board(), cmd!, { actor: asPerson, ...ctx() });
    expect(next.relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'a', to: 'c' }]);
  });

  test('moving the `from` end keeps the id, the type and the other end', () => {
    const cmd = reattachCommand(relation, 'from', 'c');
    const { board: next } = applyCommand(board(), cmd!, { actor: asPerson, ...ctx() });
    expect(next.relations).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c', to: 'b' }]);
  });

  test('is one undo step that restores the relation', () => {
    const cmd = reattachCommand(relation, 'to', 'c');
    const context = { actor: asPerson, ...ctx() };
    const moved = applyCommand(board(), cmd!, context);
    const { board: back } = applyCommand(moved.board, moved.inverse!, context);
    expect(back.relations).toEqual([relation]);
  });

  test('dropping on the card it is already on changes nothing', () => {
    expect(reattachCommand(relation, 'to', 'b')).toBeNull();
    expect(reattachCommand(relation, 'from', 'a')).toBeNull();
  });

  test('a relation cannot be pulled onto its own other end', () => {
    expect(reattachCommand(relation, 'to', 'a')).toBeNull();
    expect(reattachCommand(relation, 'from', 'b')).toBeNull();
  });
});
