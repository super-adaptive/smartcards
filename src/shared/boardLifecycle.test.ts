import { describe, expect, test } from 'vitest';
import { deletedOf } from './boardLifecycle';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { applyCommand } from './commands';
import { asAgentSelf, asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';
import { validateBoard } from './validate';

/** A new write, as the store makes it: the board types and the settle pass. */
const fresh = (actor = asPerson) => ({ ...ctx(1), actor, settle: true, boardTypes: BUILT_IN_BOARD_TYPES });
/** Replay of a logged entry: no board types. */
const replay = () => ({ ...ctx(9), actor: asAgentSelf });

const board = (): Board => ({ ...makeBoard(), cards: [cardFixture()] });

describe('board.delete and board.restore', () => {
  test('a deletion stamps the board, logs the stamp and is undone by a restore', () => {
    const r = applyCommand(board(), { type: 'board.delete' }, fresh());
    const stamp = { by: asPerson, at: '2026-10-28T20:00:01.000Z' };
    expect(deletedOf(r.board)).toEqual(stamp);
    expect(r.resolved).toEqual({ type: 'board.delete', deleted: stamp });
    expect(r.inverse).toEqual({ type: 'board.restore' });
    expect(r.board.cards).toEqual(board().cards);
    expect(validateBoard(r.board)).toEqual([]);
    const back = applyCommand(r.board, { type: 'board.restore' }, fresh());
    expect(back.board.deleted).toBeUndefined();
    expect(back.inverse).toEqual({ type: 'board.delete' });
  });

  test('replay takes the logged stamp; a new write refuses one sent', () => {
    const logged: Command = { type: 'board.delete', deleted: { by: asPerson, at: '2026-01-01T00:00:00.000Z' } };
    expect(applyCommand(board(), logged, replay()).board.deleted).toEqual(logged.deleted);
    expect(() => applyCommand(board(), logged, fresh())).toThrow('a deletion is stamped by the server');
  });

  test('a deleted board takes no new write but its restore; replay is not held to that', () => {
    const gone = applyCommand(board(), { type: 'board.delete' }, fresh()).board;
    const rename: Command = { type: 'card.update', cardId: 'c1', patch: { title: 'X' } };
    expect(() => applyCommand(gone, rename, fresh())).toThrow('board "b1" not found');
    expect(() => applyCommand(gone, { type: 'batch', commands: [rename] }, fresh())).toThrow('board "b1" not found');
    expect(() => applyCommand(gone, { type: 'board.delete' }, fresh())).toThrow('board "b1" is already deleted');
    expect(applyCommand(gone, rename, replay()).board.cards[0]!.title).toBe('X');
    expect(() => applyCommand(board(), { type: 'board.restore' }, fresh())).toThrow('board "b1" is not deleted');
  });

  test('neither joins the board: whoever deletes or restores it need not be on its people', () => {
    const stranger = { kind: 'person', personId: 'u-stranger' } as const;
    const gone = applyCommand(board(), { type: 'board.delete' }, fresh(stranger)).board;
    expect(gone.people.map((p) => p.id)).toEqual(['p-dylan']);
    expect(applyCommand(gone, { type: 'board.restore' }, fresh(stranger)).board.people).toEqual(gone.people);
  });

  test('a new batch may not hold either', () => {
    for (const type of ['board.delete', 'board.restore'] as const) {
      expect(() => applyCommand(board(), { type: 'batch', commands: [{ type }] }, fresh())).toThrow(
        `${type} cannot be part of a batch`,
      );
    }
  });

  test('a stored deletion must be a stamp', () => {
    expect(validateBoard({ ...board(), deleted: 'yes' as never })).toContain('deleted must be a stamp');
  });
});
