// Deleting and restoring a board (#54 follow-up; design: docs/superpowers/specs/2026-11-16-delete-board-design.md). A
// soft delete, as a canvas's: the board keeps its cards and its log and only gains a stamp, so a restore is exact.

import { isObject } from './json';
import type { Board, Command, Stamp } from './types';

/** When the board was deleted, and by whom; null while it is live. */
export function deletedOf(board: Pick<Board, 'deleted'>): Stamp | null {
  return board.deleted ?? null;
}

/**
 * The writes a deleted board still takes: its restore, and the server's own entries for the linked clones it holds
 * (an owner's change still notes them, a move still repoints them), as an archived board does. A second deletion gets
 * through only to be answered that the board is already deleted.
 */
export const DELETED_WRITES: readonly string[] = ['board.restore', 'board.delete', 'clone.noted', 'clone.repoint'];

/** The step types of a new write a deleted board refuses; empty for a live board. */
export function refusedOnDeleted(board: Pick<Board, 'deleted'>, steps: readonly string[]): string[] {
  return deletedOf(board) ? steps.filter((t) => !DELETED_WRITES.includes(t)) : [];
}

/** A stored `deleted` must be a stamp. */
export function deletedShapeErrors(board: Board): string[] {
  const deleted: unknown = board.deleted;
  if (deleted === undefined) return [];
  return isObject(deleted) && typeof deleted.at === 'string' && isObject(deleted.by) ? [] : ['deleted must be a stamp'];
}

/** A board's delete or restore, which the store runs on its own (a restore re-places the board in the canvas queue). */
export const isLifecycleCommand = (c: Command): boolean =>
  typeof c === 'object' && c !== null && (c.type === 'board.delete' || c.type === 'board.restore');
