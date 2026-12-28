import { EMPTY_FILTER } from '../../shared/defaults';
import type { Board } from '../../shared/types';
import type { BoardScope } from './scopes';

const none = new Set<string>();
const noop = () => {};

/** A board's scope for tests that render cards, frames or lines; `parts` replaces what a test cares about. */
export function testScope(board: Board, parts: Partial<BoardScope> = {}): BoardScope {
  return {
    board,
    boardRef: { current: board },
    lookups: { statuses: board.statuses, types: board.types, people: board.people, agents: board.agents },
    ui: { flipped: none, editingId: null, finishEdit: noop, run: noop, changedIds: none, newIds: none },
    celebrating: { popIds: none, glowIds: none, closingLaneIds: none },
    vcFocus: { active: null, hover: noop, toggle: noop },
    presence: null,
    lane: {} as BoardScope['lane'],
    collapsed: none,
    nodes: [],
    edges: [],
    decor: { focusCardId: null },
    far: { board, collapsed: none },
    endDrop: null,
    handlers: {} as BoardScope['handlers'],
    frame: {} as BoardScope['frame'],
    writes: { current: { run: noop, boardRef: { current: board } } },
    busy: false,
    zoomLocked: false,
    walking: false,
    openCardId: null,
    openCardBoardId: null,
    filter: EMPTY_FILTER,
    hiddenTypeIds: EMPTY_FILTER.hiddenRelationTypeIds,
    focusRoot: null,
    setFilter: noop,
    ...parts,
  };
}
