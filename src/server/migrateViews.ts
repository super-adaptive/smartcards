import { canvasOf } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import { legacyView, MAX_SHARED_VIEWS, sameLegacyView } from '../shared/views';
import { MIGRATION_ACTOR } from './migrateRoles';
import type { BoardStore } from './store';

/** Thrown by the queue-turn check when the canvas already has the view: nothing to write. */
class AlreadyThere extends Error {}
/** Thrown by the queue-turn check when another view has the migrated id. */
class Taken extends Error {}
/** Thrown by the queue-turn check when the canvas holds `MAX_SHARED_VIEWS` views. */
class CanvasFull extends Error {}

/**
 * Turns every board's stage-1 saved views into shared views of that board on its canvas, then empties the board's list
 * (views design, The migration). Boards go in id order, each on its own. A view the canvas already has, exactly as
 * the migration makes it, is skipped, checked inside the canvas's queue turn, so a rerun writes nothing and a crash part
 * way repeats only what is missing; a different view under that id is logged and the saved view stays on the board.
 * A board's list is emptied only once all its views are on the canvas: a full canvas, or a view the canvas refuses,
 * leaves the list as it is and says so through `log`, and the server still opens.
 */
export async function migrateViews(store: BoardStore, log: (line: string) => void = console.warn): Promise<void> {
  for (const { id: boardId } of store.list()) {
    const board = store.get(boardId);
    if (board.views.length === 0) continue;
    const canvasId = canvasOf(board);
    let complete = true;
    for (const [i, saved] of board.views.entries()) {
      const view = legacyView(board, saved);
      try {
        await store.canvases.apply(canvasId, { type: 'view.add', view }, MIGRATION_ACTOR, {
          migration: true,
          check: (doc) => {
            const there = doc.views.find((v) => v.id === view.id);
            if (there) throw sameLegacyView(there, view) ? new AlreadyThere() : new Taken();
            if (doc.views.length >= MAX_SHARED_VIEWS) throw new CanvasFull();
          },
        });
      } catch (e) {
        if (e instanceof AlreadyThere) continue;
        complete = false;
        if (e instanceof CanvasFull) {
          const there = new Set(store.canvases.get(canvasId).views.map((v) => v.id));
          const left = board.views.slice(i).filter((s) => !there.has(legacyView(board, s).id)).length;
          log(
            `saved views of board "${boardId}": ${left} not migrated: ` +
              `canvas "${canvasId}" holds ${MAX_SHARED_VIEWS} views, the most it can`,
          );
          break;
        }
        if (e instanceof Taken) {
          log(
            `saved view "${saved.id}" of board "${boardId}" not migrated: view id "${view.id}" is taken by a different view`,
          );
          continue;
        }
        if (!(e instanceof CommandError)) throw e;
        log(`saved view "${saved.id}" of board "${boardId}" not migrated: ${e.message}`);
      }
    }
    if (complete) await store.apply(boardId, { type: 'config.update', patch: { views: [] } }, MIGRATION_ACTOR);
  }
}
