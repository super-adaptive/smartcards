import { describe, expect, test } from 'vitest';
import { type BoardAccessCommand, boardAccessOf } from './boardAccess';
import { applyCommand, CommandError } from './commands';
import { asPerson, ctx, makeBoard } from './testing';
import type { Board } from './types';
import { validateBoard } from './validate';

const run = (board: Board, command: BoardAccessCommand) => applyCommand(board, command, { actor: asPerson, ...ctx() });
const withAccess = (access: Board['access']): Board => ({ ...makeBoard(), access });
const open = withAccess({ admins: ['u-ann'], editors: [], editing: 'everyone' });

describe('boardAccessOf', () => {
  test('absent means no admins and everyone edits', () => {
    expect(boardAccessOf(makeBoard())).toEqual({ admins: [], editors: [], editing: 'everyone' });
  });
});

describe('board access commands', () => {
  test.each<[string, Board, BoardAccessCommand, Board['access']]>([
    [
      'addAdmin',
      open,
      { type: 'board.addAdmin', userId: 'u-bob' },
      { admins: ['u-ann', 'u-bob'], editors: [], editing: 'everyone' },
    ],
    [
      'addEditor keeps the list sorted',
      withAccess({ admins: ['u-ann'], editors: ['u-dan'], editing: 'named' }),
      { type: 'board.addEditor', userId: 'u-carol' },
      { admins: ['u-ann'], editors: ['u-carol', 'u-dan'], editing: 'named' },
    ],
    [
      'removeEditor',
      withAccess({ admins: ['u-ann'], editors: ['u-carol'], editing: 'named' }),
      { type: 'board.removeEditor', userId: 'u-carol' },
      { admins: ['u-ann'], editors: [], editing: 'named' },
    ],
    [
      'removeAdmin of one of two',
      withAccess({ admins: ['u-ann', 'u-bob'], editors: [], editing: 'everyone' }),
      { type: 'board.removeAdmin', userId: 'u-bob' },
      { admins: ['u-ann'], editors: [], editing: 'everyone' },
    ],
    [
      'setEditing',
      open,
      { type: 'board.setEditing', editing: 'named' },
      { admins: ['u-ann'], editors: [], editing: 'named' },
    ],
  ])('%s', (_name, board, command, expected) => {
    const r = run(board, command);
    expect(r.board.access).toEqual(expected);
    expect(validateBoard(r.board)).toEqual([]);
  });

  test.each<[string, Board, BoardAccessCommand]>([
    ['addAdmin', open, { type: 'board.addAdmin', userId: 'u-bob' }],
    ['addEditor on a board without access', makeBoard(), { type: 'board.addEditor', userId: 'u-carol' }],
    [
      'removeEditor',
      withAccess({ admins: ['u-ann'], editors: ['u-carol', 'u-dan'], editing: 'named' }),
      { type: 'board.removeEditor', userId: 'u-carol' },
    ],
    [
      'removeAdmin of one of two',
      withAccess({ admins: ['u-ann', 'u-bob'], editors: [], editing: 'everyone' }),
      { type: 'board.removeAdmin', userId: 'u-ann' },
    ],
    ['setEditing on a board without access', makeBoard(), { type: 'board.setEditing', editing: 'named' }],
  ])('the inverse of %s re-applies to the original board, deep-equal', (_name, board, command) => {
    const first = run(board, command);
    expect(first.inverse).not.toBeNull();
    const back = applyCommand(first.board, first.inverse!, { actor: asPerson, ...ctx() });
    expect(back.board.access).toEqual(board.access);
    // the whole board, apart from the version and the actor roster the apply touches
    expect({ ...back.board, version: 0, people: [] }).toEqual({ ...board, version: 0, people: [] });
  });

  test.each<[string, Board, BoardAccessCommand, string]>([
    ['the only admin', open, { type: 'board.removeAdmin', userId: 'u-ann' }, 'a board keeps at least one board admin'],
    [
      'a second add',
      withAccess({ admins: ['u-ann'], editors: ['u-carol'], editing: 'named' }),
      { type: 'board.addEditor', userId: 'u-carol' },
      '"u-carol" is already a named editor',
    ],
    ['an admin added twice', open, { type: 'board.addAdmin', userId: 'u-ann' }, '"u-ann" is already a board admin'],
    ['a non-admin removed', open, { type: 'board.removeAdmin', userId: 'u-bob' }, '"u-bob" is not a board admin'],
    ['a non-editor removed', open, { type: 'board.removeEditor', userId: 'u-bob' }, '"u-bob" is not a named editor'],
  ])('refuses %s', (_name, board, command, message) => {
    expect(() => run(board, command)).toThrow(new CommandError('invalid', message));
  });

  test('a board admin may also be a named editor', () => {
    const r = run(open, { type: 'board.addEditor', userId: 'u-ann' });
    expect(r.board.access?.editors).toEqual(['u-ann']);
  });
});
