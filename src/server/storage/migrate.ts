import { isDeepStrictEqual } from 'node:util';
import type { Id } from '../../shared/types';
import type { StorageBackend } from './backend';

/** A migration that stopped. `copied` boards are complete in the target; `failed` ones are not there at all. */
export class MigrationError extends Error {
  constructor(
    message: string,
    public readonly copied: Id[],
    public readonly failed: Id[],
  ) {
    super(message);
    this.name = 'MigrationError';
  }
}

/** `copied`: the target had no users and got the source's; `identical`: it already held exactly those; `none`: the source has no users. */
export type AccountsOutcome = 'copied' | 'identical' | 'none';

const list = (ids: Id[]) => ids.map((id) => `"${id}"`).join(', ');

export interface CanvasesOutcome {
  copied: Id[];
  skipped: Id[];
}

/**
 * Copies every board of `from` (log, snapshots and all) into `to`, then its canvases (with their logs), then its accounts: users, roles, token hashes, the
 * organisation log and policies, but not sessions, so everyone signs in again. Opening both takes both locks, so neither storage can be
 * written meanwhile; a storage that is in use is refused. Boards are copied one at a time, each atomically.
 * An id that already exists in `to` stops the migration before anything is copied, unless `skipExisting` is set; a
 * canvas that is deep-equal to the source's (a re-run) is never a clash and counts as skipped.
 * Accounts are never merged: if `to` already has users the migration is refused before anything is copied, unless its
 * accounts are identical to the source's (a re-run), and `skipExisting` does not change that.
 */
export async function migrateStorage(
  from: StorageBackend,
  to: StorageBackend,
  { skipExisting = false }: { skipExisting?: boolean } = {},
): Promise<{ copied: Id[]; skipped: Id[]; accounts: AccountsOutcome; canvases: CanvasesOutcome }> {
  const copied: Id[] = [];
  const skipped: Id[] = [];
  const canvases: CanvasesOutcome = { copied: [], skipped: [] };
  // open() takes the lock and loads (and validates) every board, which is all the migration reads besides snapshots.
  const source = await from.open();
  try {
    const target = await to.open();
    try {
      const sourceCanvases = await from.openCanvases();
      const targetCanvases = new Map((await to.openCanvases()).map((c) => [c.doc.id, c]));
      const differing = sourceCanvases
        .filter((c) => {
          const there = targetCanvases.get(c.doc.id);
          return there && !isDeepStrictEqual(there, c);
        })
        .map((c) => c.doc.id);
      if (differing.length && !skipExisting) {
        throw new MigrationError(
          `the target already holds canvas ${list(differing)} with different content; nothing was copied. ` +
            'Re-run with --skip-existing to leave those canvases as they are',
          [],
          differing,
        );
      }
      const existing = new Set(target.map((b) => b.board.id));
      const clashes = source.map((b) => b.board.id).filter((id) => existing.has(id));
      if (clashes.length && !skipExisting) {
        throw new MigrationError(
          `the target already holds ${list(clashes)}; nothing was copied. Re-run with --skip-existing to leave those boards as they are`,
          [],
          clashes,
        );
      }
      const accounts = await from.accounts.exportAll();
      const present = await to.accounts.exportAll();
      const identical = isDeepStrictEqual(present, accounts);
      if (present.users.length && !identical) {
        throw new MigrationError(
          `the target already has ${present.users.length} user(s) that differ from the source's; accounts are never merged, ` +
            'so nothing was copied. Migrate into storage without users, or remove the target accounts first',
          [],
          [],
        );
      }
      // Canvases first: a board must never land on a canvas the target doesn't hold, so every partial state opens.
      for (const canvas of sourceCanvases) {
        if (targetCanvases.has(canvas.doc.id)) {
          canvases.skipped.push(canvas.doc.id);
          continue;
        }
        try {
          await to.importCanvas(canvas);
        } catch (e) {
          throw new MigrationError(
            `copying canvas "${canvas.doc.id}" failed after ${canvases.copied.length} canvases` +
              `${canvases.copied.length ? ` (${list(canvases.copied)})` : ''}; no board was copied yet: ${(e as Error).message}. ` +
              `Nothing of canvas "${canvas.doc.id}" was written; fix the cause and re-run with --skip-existing`,
            [],
            [canvas.doc.id],
          );
        }
        canvases.copied.push(canvas.doc.id);
      }
      for (const { board, changes } of source) {
        if (existing.has(board.id)) {
          skipped.push(board.id);
          continue;
        }
        try {
          await to.importBoard({ board, changes, snapshots: await from.listSnapshots(board.id) });
        } catch (e) {
          throw new MigrationError(
            `copying "${board.id}" failed after ${copied.length} board(s)${copied.length ? ` (${list(copied)})` : ''}: ` +
              `${(e as Error).message}. Nothing of "${board.id}" was written; fix the cause and re-run with --skip-existing`,
            copied,
            [board.id],
          );
        }
        copied.push(board.id);
      }
      if (!accounts.users.length) return { copied, skipped, accounts: 'none', canvases };
      if (identical) return { copied, skipped, accounts: 'identical', canvases };
      try {
        await to.accounts.importAll(accounts);
      } catch (e) {
        throw new MigrationError(
          `copying the accounts failed after ${copied.length} board(s): ${(e as Error).message}. ` +
            'No account was written; re-run with --skip-existing',
          copied,
          [],
        );
      }
      return { copied, skipped, accounts: 'copied', canvases };
    } finally {
      await to.close();
    }
  } finally {
    await from.close();
  }
}
