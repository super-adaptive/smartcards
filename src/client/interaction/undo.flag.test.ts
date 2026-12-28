import { expect, test, vi } from 'vitest';
import { asPerson } from '../../shared/testing';
import type { ChangeEntry, Command } from '../../shared/types';
import { UndoStack, type UndoTarget } from './undo';

const board: UndoTarget = { kind: 'board', boardId: 'b1' };

const setStatus = (statusId: string): Command => ({ type: 'card.setStatus', cardId: 'c1', statusId });
const entry = (seq: number, command: Command, inverse: Command): ChangeEntry => ({
  seq,
  at: '2026-10-28T20:00:00.000Z',
  actor: asPerson,
  checkInId: null,
  command,
  inverse,
  cardIds: ['c1'],
});

test('undo and redo send the undo flag, so the server never re-runs card type reactions', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), board);
  const send = vi.fn(async (_t: UndoTarget, c: unknown) => entry(2, c as Command, setStatus('blocked')));
  await stack.undo(send);
  expect(send).toHaveBeenLastCalledWith(board, setStatus('not-started'), { undo: true });
  await stack.redo(send);
  expect(send).toHaveBeenLastCalledWith(board, setStatus('blocked'), { undo: true });
});
