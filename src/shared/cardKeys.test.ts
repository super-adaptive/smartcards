import { describe, expect, test } from 'vitest';
import { keyErrors, validKey } from './cardKeys';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { describeEntry } from './history';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';
import { validateBoard } from './validate';

const c = (): ApplyContext => ({ actor: asPerson, ...ctx() });
const run = (b: Board, cmd: Command) => applyCommand(b, cmd, c());
const create = (id: string, key: string): Command => ({
  type: 'card.create',
  card: { id, laneId: 'lane-a', title: id.toUpperCase(), key, x: 20, y: 20 },
});
function conflict(fn: () => unknown, message: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    expect((e as CommandError).code).toBe('conflict');
    expect((e as CommandError).message).toBe(message);
    return;
  }
  throw new Error('expected a conflict');
}

describe('card keys (#52)', () => {
  test('a key is stored on create; a second card with it is refused, naming the holder', () => {
    const one = run(makeBoard(), create('c1', 'MEM-482'));
    expect(one.board.cards[0]!.key).toBe('MEM-482');
    conflict(() => run(one.board, create('c2', 'MEM-482')), 'key "MEM-482" is already card "c1"\'s (C1)');
  });

  test('update sets, refuses a taken key, and clears; undo puts it back; history names it', () => {
    let b = run(makeBoard(), create('c1', 'MEM-482')).board;
    b = run(b, { type: 'card.create', card: { id: 'c2', laneId: 'lane-a', title: 'C2', x: 240, y: 20 } }).board;
    conflict(
      () => run(b, { type: 'card.update', cardId: 'c2', patch: { key: 'MEM-482' } }),
      'key "MEM-482" is already card "c1"\'s (C1)',
    );
    const set = run(b, { type: 'card.update', cardId: 'c2', patch: { key: 'MEM-508' } });
    const cleared = run(set.board, { type: 'card.update', cardId: 'c2', patch: { key: '' } });
    expect('key' in cleared.board.cards[1]!).toBe(false);
    expect(run(cleared.board, cleared.inverse!).board.cards[1]!.key).toBe('MEM-508');
    const titles = { card: () => null, board: () => null, linkType: () => null };
    expect(describeEntry(set.resolved, set.inverse, 'c2', set.board, titles)).toContain('Key: none → MEM-508');
  });

  test('a deleted card whose key was taken since cannot be restored', () => {
    const made = run(makeBoard(), create('c1', 'MEM-482'));
    const deleted = run(made.board, { type: 'card.delete', cardId: 'c1' });
    const retaken = run(deleted.board, create('c2', 'MEM-482'));
    conflict(() => run(retaken.board, deleted.inverse!), 'key "MEM-482" is already card "c2"\'s (C2)');
  });

  test('the key rules, and two cards with one key name both', () => {
    expect(['MEM-482', 'a'.repeat(64)].every(validKey)).toBe(true);
    expect(['', 'a b', 'ext:X', '$x', 'a'.repeat(65)].some(validKey)).toBe(false);
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'a', key: 'K' }), cardFixture({ id: 'b', key: 'K', x: 300 })];
    expect(keyErrors(b)).toEqual(['cards "a" and "b" both have key "K"']);
    expect(validateBoard(b)).toContain('cards "a" and "b" both have key "K"');
  });
});
