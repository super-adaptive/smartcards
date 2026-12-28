import type { HistoryLogs } from '../shared/history';
import type { BoardStore } from './store';

/**
 * The logs card history reads, straight from the store without copying them (a history reads several boards' logs per
 * request). Boards are never deleted, so every board id the logs name resolves.
 */
export function storeHistoryLogs(store: BoardStore): HistoryLogs {
  return {
    board: (id) => store.peek(id),
    boardsOn: (canvasId) => store.boardIdsOn(canvasId),
    canvasChanges: (canvasId) => store.canvases.peekChanges(canvasId),
  };
}
