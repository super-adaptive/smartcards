import type { Baseline, Command, Id } from '../../shared/types';
import type { MenuItem } from '../interaction/ContextMenu';

/** Whether the board's type lets a command through (`boardAllows` with the board bound). */
type Allows = (type: Command['type']) => boolean;

const item = (id: string, label: string, onSelect: () => void, danger?: boolean): MenuItem => ({
  id,
  label,
  onSelect,
  ...(danger ? { danger } : {}),
});

/**
 * The menu of the canvas background: a board or an area made at the pointer, Fit canvas and Save view…. A check-in
 * walk owns the camera and the layout, so it hides the area, the fit and the view.
 */
export function canvasMenu(
  a: { canCreateBoard: boolean; canManageCanvas: boolean; walking: boolean },
  act: {
    newBoardHere: () => void;
    newBrainstormHere: () => void;
    newAreaHere: () => void;
    fitCanvas: () => void;
    saveView: () => void;
    /** "Archived boards" (§9): the canvas's archived boards, to open read-only or restore. */
    archivedBoards?: () => void;
    /** "Import document…" (#54): a Markdown document as a new board here. */
    importDocument?: () => void;
  },
): MenuItem[] {
  return [
    ...(a.canCreateBoard
      ? [
          item('new-board-here', 'New board here', act.newBoardHere),
          item('new-brainstorm-here', 'New brainstorm here', act.newBrainstormHere),
        ]
      : []),
    ...(a.canCreateBoard && act.importDocument && !a.walking
      ? [item('import-document-here', 'Import document…', act.importDocument)]
      : []),
    ...(a.canManageCanvas && !a.walking ? [item('new-area-here', 'New area here', act.newAreaHere)] : []),
    ...(a.walking ? [] : [item('fit-canvas', 'Fit canvas', act.fitCanvas)]),
    ...(a.walking ? [] : [item('save-view', 'Save view…', act.saveView)]),
    // A restore puts a board back on the canvas, which a walk owns.
    ...(act.archivedBoards && !a.walking ? [item('archived-boards', 'Archived boards', act.archivedBoards)] : []),
  ];
}

/** The baselines "Start check-in" offers, as the toolbar's choice does. */
const BASELINES: { id: string; label: string; baseline: Baseline }[] = [
  { id: 'start-check-in-last', label: 'Changed since the last check-in', baseline: { kind: 'lastCheckIn' } },
  { id: 'start-check-in-24h', label: 'Changed in the last 24 h', baseline: { kind: 'window', hours: 24 } },
  { id: 'start-check-in-7d', label: 'Changed in the last 7 days', baseline: { kind: 'window', hours: 168 } },
];

/**
 * The menu of a board's frame. `checkInIdle`: no check-in runs on the board (Start); `joinable`: one runs and the viewer
 * has not joined it (Join, the way in at Far, where the board's buttons are hidden). `hasLastCheckIn` is false for a
 * board whose first check-in has not ended: "since the last check-in" has nothing to compare with.
 */
export function frameMenu(
  a: {
    canManageBoard: boolean;
    canWrite: boolean;
    arranges: boolean;
    allows: Allows;
    checkInIdle: boolean;
    joinable?: boolean;
    hasLastCheckIn?: boolean;
    /** A check-in walk runs: it owns the camera, so Fit board rests. */
    walking?: boolean;
    /** Drawn at Far: the title is invisible there, so it cannot be edited in place. */
    far?: boolean;
  },
  act: {
    rename: () => void;
    addLane: () => void;
    addColumn: () => void;
    settings: () => void;
    access: () => void;
    startCheckIn: (baseline: Baseline) => void;
    joinCheckIn?: () => void;
    fitBoard: () => void;
    unplace: () => void;
    /** "Delete board": for whoever arranges it (its board admin or a canvas admin); ⌘Z brings it back. */
    deleteBoard?: () => void;
    /** "Import document…" (#54) into this board; given only for a board a document can go into. */
    importDocument?: () => void;
  },
): MenuItem[] {
  const start = a.checkInIdle && !a.joinable && a.canWrite && a.allows('checkIn.start');
  return [
    ...(a.canManageBoard && !a.far ? [item('rename-board', 'Rename', act.rename)] : []),
    ...(a.canWrite && a.allows('lane.create') ? [item('add-lane', '+ Lane', act.addLane)] : []),
    ...(a.canWrite && a.allows('zone.add') ? [item('add-column', '+ Column', act.addColumn)] : []),
    ...(a.canWrite && act.importDocument && !a.walking
      ? [item('import-document', 'Import document…', act.importDocument)]
      : []),
    ...(a.canManageBoard ? [item('board-settings', 'Settings', act.settings)] : []),
    ...(a.canManageBoard ? [item('board-access', 'Access…', act.access)] : []),
    ...(a.joinable && act.joinCheckIn ? [item('join-check-in', 'Join check-in', act.joinCheckIn)] : []),
    ...(start
      ? [
          {
            id: 'start-check-in',
            label: 'Start check-in',
            submenu: BASELINES.filter((b) => b.baseline.kind !== 'lastCheckIn' || a.hasLastCheckIn !== false).map((b) =>
              item(b.id, b.label, () => act.startCheckIn(b.baseline)),
            ),
          },
        ]
      : []),
    ...(a.walking ? [] : [item('fit-board', 'Fit board', act.fitBoard)]),
    ...(a.arranges ? [item('unplace-board', 'Move to unplaced row', act.unplace)] : []),
    ...(a.arranges && act.deleteBoard && a.allows('board.delete')
      ? [item('delete-board', 'Delete board', act.deleteBoard, true)]
      : []),
  ];
}

/** The menu of a pending proposal's card: Accept and Reject, for a board admin; each is one undo step. */
export function proposalMenu(
  a: { canManageBoard: boolean },
  act: { accept: () => void; reject: () => void },
): MenuItem[] {
  return a.canManageBoard
    ? [item('accept-proposal', 'Accept', act.accept), item('reject-proposal', 'Reject', act.reject, true)]
    : [];
}

/** The menu of an area's title band. */
export function areaMenu(
  a: { canManageCanvas: boolean; walking?: boolean },
  act: { edit: () => void; fit: () => void; remove: () => void },
): MenuItem[] {
  return [
    ...(a.canManageCanvas && !a.walking ? [item('edit-area', 'Edit…', act.edit)] : []),
    ...(a.walking ? [] : [item('fit-area', 'Fit area', act.fit)]),
    ...(a.canManageCanvas && !a.walking ? [item('remove-area', 'Remove', act.remove, true)] : []),
  ];
}

/** The menu of a lane's header. `removable`: no cards and no value cards, as the header's own Delete lane asks. */
export function laneMenu(
  a: {
    canWrite: boolean;
    allows: Allows;
    removable: boolean;
    /** The widgets the lane can still take (none when it is full): `Add widget ▸`. */
    widgets?: { id: string; label: string }[];
  },
  act: { rename: () => void; newCard: () => void; remove: () => void; addWidget?: (id: string) => void },
): MenuItem[] {
  const widgets = a.canWrite && a.allows('widget.add') && act.addWidget ? (a.widgets ?? []) : [];
  return [
    ...(a.canWrite ? [item('rename-lane', 'Rename', act.rename)] : []),
    ...(a.canWrite ? [item('new-card-here', 'New card here', act.newCard)] : []),
    ...(widgets.length
      ? [
          {
            id: 'add-widget',
            label: 'Add widget',
            submenu: widgets.map((w) => item(`add-widget-${w.id}`, w.label, () => act.addWidget!(w.id))),
          },
        ]
      : []),
    ...(a.canWrite && a.allows('lane.delete') && a.removable
      ? [item('remove-lane', 'Remove lane', act.remove, true)]
      : []),
  ];
}

/** A board a card could be sent to from its menu: the viewer's rights and the board types already worked out. */
export interface BoardTarget {
  boardId: Id;
  title: string;
  /** The open lanes, by name. */
  lanes: { id: Id; name: string }[];
  move: boolean;
  clone: boolean;
  /** The move is a send from a brainstorm board (§8): the menu says "Send to board". */
  send?: boolean;
}

/** `Move to board ▸ <board> ▸ <lane>` or `Clone to board ▸ …`: the boards that offer it, each with its lanes. */
const boardPicker = (
  kind: 'move' | 'clone',
  label: string,
  targets: BoardTarget[],
  pick: (boardId: Id, laneId: Id) => void,
): MenuItem[] => {
  const boards = targets.filter((t) => t[kind] && t.lanes.length > 0);
  if (boards.length === 0) return [];
  return [
    {
      id: `${kind}-to-board`,
      label,
      submenu: boards.map((t) => ({
        id: `${kind}-board-${t.boardId}`,
        label: t.title,
        submenu: t.lanes.map((l) => item(`${kind}-lane-${t.boardId}-${l.id}`, l.name, () => pick(t.boardId, l.id))),
      })),
    },
  ];
};

/**
 * The menu of a card. A viewer reads (Open, History, Highlight chain); a writer also sets the status, toggles Done and
 * deletes (at once: ⌘Z undoes it, a meeting never needs a dialog).
 */
export function cardMenu(
  a: {
    canWrite: boolean;
    statuses: { id: Id; name: string }[];
    /** The board's type takes `card.setStatus` / `card.toggleDone` (default true); a brainstorm board's stickies carry no status. */
    canSetStatus?: boolean;
    canToggleDone?: boolean;
    /** Other boards of the canvas (M12); hidden during a check-in walk, which owns the layout. */
    targets?: BoardTarget[];
    walking?: boolean;
    /** A theme on a brainstorm board, for its board admin: offers Break open. */
    canBreakOpen?: boolean;
  },
  act: {
    open: () => void;
    breakOpen?: () => void;
    history: () => void;
    setStatus: (id: Id) => void;
    toggleDone: () => void;
    highlight: () => void;
    remove: () => void;
    moveTo?: (boardId: Id, laneId: Id) => void;
    cloneTo?: (boardId: Id, laneId: Id) => void;
  },
): MenuItem[] {
  const targets = a.walking ? [] : (a.targets ?? []);
  return [
    item('open-card', 'Open', act.open),
    item('card-history', 'History', act.history),
    ...(a.canWrite && a.canSetStatus !== false && a.statuses.length > 0
      ? [
          {
            id: 'set-status',
            label: 'Set status',
            submenu: a.statuses.map((s) => item(`status-${s.id}`, s.name, () => act.setStatus(s.id))),
          },
        ]
      : []),
    ...(a.canWrite && a.canToggleDone !== false ? [item('toggle-done', 'Toggle done', act.toggleDone)] : []),
    ...boardPicker('move', targets.some((t) => t.send) ? 'Send to board' : 'Move to board', targets, (b, l) =>
      act.moveTo?.(b, l),
    ),
    ...boardPicker('clone', 'Clone to board', targets, (b, l) => act.cloneTo?.(b, l)),
    item('highlight-chain', 'Highlight chain', act.highlight),
    ...(a.canBreakOpen && act.breakOpen ? [item('break-open', 'Break open', act.breakOpen)] : []),
    ...(a.canWrite ? [item('delete-card', 'Delete', act.remove, true)] : []),
  ];
}

/**
 * The menu of a linked clone: Go to source (jumps leave the view alone during a walk), Move clone to a lane of the
 * host board, and Remove clone, both for whoever may write the host.
 */
export function cloneMenu(
  a: { canWriteHost: boolean; walking: boolean; lanes: { id: Id; title: string }[] },
  act: { goToSource: () => void; moveTo: (laneId: Id) => void; remove: () => void },
): MenuItem[] {
  return [
    ...(a.walking ? [] : [item('go-to-source', 'Go to source', act.goToSource)]),
    ...(a.canWriteHost && a.lanes.length > 0
      ? [
          {
            id: 'move-clone',
            label: 'Move clone',
            submenu: a.lanes.map((l) => item(`lane-${l.id}`, l.title, () => act.moveTo(l.id))),
          },
        ]
      : []),
    ...(a.canWriteHost ? [item('remove-clone', 'Remove clone', act.remove, true)] : []),
  ];
}

/**
 * The menu of a relation or link line. Change type lists the other types; Reverse and Remove are for whoever may
 * write; Approve and Reject are on a pending link the viewer may decide (`decide`). A dangling link (a card or board
 * gone) offers neither Change type nor Reverse, which the server refuses.
 */
export function edgeMenu(
  a: {
    types: { id: Id; name: string }[];
    currentType: Id;
    canChange: boolean;
    canReverse: boolean;
    canRemove: boolean;
    decide: boolean;
    dangling?: boolean;
  },
  act: { retype: (id: Id) => void; reverse: () => void; remove: () => void; approve: () => void; reject: () => void },
): MenuItem[] {
  const others = a.types.filter((t) => t.id !== a.currentType);
  return [
    ...(a.canChange && !a.dangling && others.length > 0
      ? [
          {
            id: 'change-type',
            label: 'Change type',
            submenu: others.map((t) => item(`type-${t.id}`, t.name, () => act.retype(t.id))),
          },
        ]
      : []),
    ...(a.canReverse && !a.dangling ? [item('reverse', 'Reverse direction', act.reverse)] : []),
    ...(a.canRemove ? [item('remove-link', 'Remove', act.remove, true)] : []),
    ...(a.decide
      ? [item('approve-link', 'Approve', act.approve), item('reject-link', 'Reject', act.reject, true)]
      : []),
  ];
}
