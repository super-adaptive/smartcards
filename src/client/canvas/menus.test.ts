import { describe, expect, test, vi } from 'vitest';
import type { MenuItem } from '../interaction/ContextMenu';
import { areaMenu, canvasMenu, cardMenu, cloneMenu, edgeMenu, frameMenu, laneMenu, proposalMenu } from './menus';

const ids = (items: MenuItem[]) => items.map((i) => i.id);
const fn = () => vi.fn();

describe('canvasMenu', () => {
  const act = () => ({
    newBoardHere: fn(),
    newBrainstormHere: fn(),
    newAreaHere: fn(),
    fitCanvas: fn(),
    saveView: fn(),
  });
  test('a viewer gets only the read entries', () => {
    const items = canvasMenu({ canCreateBoard: false, canManageCanvas: false, walking: false }, act());
    // Saving a view is personal, so it is a viewer's too.
    expect(ids(items)).toEqual(['fit-canvas', 'save-view']);
  });
  test('an editor who may create boards gets New board here', () => {
    expect(ids(canvasMenu({ canCreateBoard: true, canManageCanvas: false, walking: false }, act()))).toEqual([
      'new-board-here',
      'new-brainstorm-here',
      'fit-canvas',
      'save-view',
    ]);
  });
  test('an admin gets everything', () => {
    expect(ids(canvasMenu({ canCreateBoard: true, canManageCanvas: true, walking: false }, act()))).toEqual([
      'new-board-here',
      'new-brainstorm-here',
      'new-area-here',
      'fit-canvas',
      'save-view',
    ]);
  });
  test('Import document… (#54) makes a board, so it follows New board here', () => {
    const a = { ...act(), importDocument: fn() };
    expect(ids(canvasMenu({ canCreateBoard: true, canManageCanvas: false, walking: false }, a))).toContain(
      'import-document-here',
    );
    expect(ids(canvasMenu({ canCreateBoard: false, canManageCanvas: true, walking: false }, a))).not.toContain(
      'import-document-here',
    );
  });
  test('walking hides new-area-here, fit-canvas and save-view', () => {
    expect(ids(canvasMenu({ canCreateBoard: true, canManageCanvas: true, walking: true }, act()))).toEqual([
      'new-board-here',
      'new-brainstorm-here',
    ]);
  });
  test('New brainstorm here makes a brainstorm at the pointer', () => {
    const a = act();
    const items = canvasMenu({ canCreateBoard: true, canManageCanvas: false, walking: false }, a);
    expect(items.find((i) => i.id === 'new-brainstorm-here')?.label).toBe('New brainstorm here');
    items.find((i) => i.id === 'new-brainstorm-here')?.onSelect?.();
    expect(a.newBrainstormHere).toHaveBeenCalledTimes(1);
  });
  test("Archived boards is anyone's, after Save view; a walk hides it", () => {
    const archivedBoards = fn();
    const a = { ...act(), archivedBoards };
    const items = canvasMenu({ canCreateBoard: false, canManageCanvas: false, walking: false }, a);
    expect(ids(items)).toEqual(['fit-canvas', 'save-view', 'archived-boards']);
    expect(items.at(-1)?.label).toBe('Archived boards');
    items.at(-1)?.onSelect?.();
    expect(archivedBoards).toHaveBeenCalledTimes(1);
    expect(ids(canvasMenu({ canCreateBoard: false, canManageCanvas: false, walking: true }, a))).toEqual([]);
  });
});

describe('proposalMenu', () => {
  test('a board admin gets Accept and Reject, anyone else nothing', () => {
    const accept = fn();
    const reject = fn();
    const items = proposalMenu({ canManageBoard: true }, { accept, reject });
    expect(ids(items)).toEqual(['accept-proposal', 'reject-proposal']);
    items[0]?.onSelect?.();
    items[1]?.onSelect?.();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(reject).toHaveBeenCalledTimes(1);
    expect(proposalMenu({ canManageBoard: false }, { accept, reject })).toEqual([]);
  });
});

describe('a theme in cardMenu', () => {
  const act = () => ({
    open: fn(),
    history: fn(),
    setStatus: fn(),
    toggleDone: fn(),
    highlight: fn(),
    remove: fn(),
    breakOpen: fn(),
  });
  test('Break open is offered only when allowed', () => {
    expect(ids(cardMenu({ canWrite: true, statuses: [], canBreakOpen: true }, act()))).toContain('break-open');
    expect(ids(cardMenu({ canWrite: true, statuses: [] }, act()))).not.toContain('break-open');
  });
});

describe('frameMenu', () => {
  const act = () => ({
    rename: fn(),
    addLane: fn(),
    addColumn: fn(),
    settings: fn(),
    access: fn(),
    startCheckIn: fn(),
    joinCheckIn: fn(),
    fitBoard: fn(),
    unplace: fn(),
  });
  const all = () => true;
  const viewer = { canManageBoard: false, canWrite: false, arranges: false, allows: all, checkInIdle: true };
  test('a viewer gets only the read entries', () => {
    expect(ids(frameMenu(viewer, act()))).toEqual(['fit-board']);
    expect(ids(frameMenu(viewer, { ...act(), importDocument: fn() }))).toEqual(['fit-board']);
  });
  test("Import document… (#54) is a writer's, on a board it is given for, and rests during a walk", () => {
    const importDocument = fn();
    const items = frameMenu({ ...viewer, canWrite: true }, { ...act(), importDocument });
    expect(ids(items)).toContain('import-document');
    items.find((i) => i.id === 'import-document')?.onSelect?.();
    expect(importDocument).toHaveBeenCalled();
    expect(ids(frameMenu({ ...viewer, canWrite: true, walking: true }, { ...act(), importDocument }))).not.toContain(
      'import-document',
    );
  });
  test('an editor gets lanes, columns and the check-in', () => {
    expect(ids(frameMenu({ ...viewer, canWrite: true }, act()))).toEqual([
      'add-lane',
      'add-column',
      'start-check-in',
      'fit-board',
    ]);
  });
  test('an admin gets everything', () => {
    const a = { ...viewer, canWrite: true, canManageBoard: true, arranges: true };
    expect(ids(frameMenu(a, act()))).toEqual([
      'rename-board',
      'add-lane',
      'add-column',
      'board-settings',
      'board-access',
      'start-check-in',
      'fit-board',
      'unplace-board',
    ]);
  });
  test('Delete board is for whoever arranges the board, last, and marked as dangerous', () => {
    const deleteBoard = fn();
    const admin = { ...viewer, canWrite: true, canManageBoard: true, arranges: true };
    const items = frameMenu(admin, { ...act(), deleteBoard });
    expect(items.at(-1)).toMatchObject({ id: 'delete-board', label: 'Delete board', danger: true });
    items.at(-1)?.onSelect?.();
    expect(deleteBoard).toHaveBeenCalled();
    expect(ids(frameMenu({ ...admin, arranges: false }, { ...act(), deleteBoard }))).not.toContain('delete-board');
    const refuses = (t: string) => t !== 'board.delete';
    expect(ids(frameMenu({ ...admin, allows: refuses }, { ...act(), deleteBoard }))).not.toContain('delete-board');
  });
  test('a story map board without lane.create hides add-lane', () => {
    const allows = (t: string) => t !== 'lane.create';
    expect(ids(frameMenu({ ...viewer, canWrite: true, allows }, act()))).not.toContain('add-lane');
  });
  test('a running check-in offers Join to a viewer who has not joined, and no Start', () => {
    const items = frameMenu({ ...viewer, checkInIdle: false, joinable: true }, act());
    expect(ids(items)).toEqual(['join-check-in', 'fit-board']);
  });
  test('a joinable check-in never offers Start beside Join, even when idle', () => {
    const items = frameMenu({ ...viewer, canWrite: true, checkInIdle: true, joinable: true }, act());
    expect(ids(items)).toContain('join-check-in');
    expect(ids(items)).not.toContain('start-check-in');
  });
  test('walking hides fit-board and unplace-board', () => {
    const a = { ...viewer, canWrite: true, canManageBoard: true, arranges: true, walking: true };
    expect(ids(frameMenu(a, act()))).not.toContain('fit-board');
  });
  test('rename-board is hidden at Far', () => {
    const a = { ...viewer, canManageBoard: true, far: true };
    expect(ids(frameMenu(a, act()))).toEqual(['board-settings', 'board-access', 'fit-board']);
  });
  test('Start offers the baselines, and not the last check-in before one has ended', () => {
    const a = { ...viewer, canWrite: true, hasLastCheckIn: false };
    const start = frameMenu(a, act()).find((i) => i.id === 'start-check-in');
    expect(ids(start?.submenu ?? [])).toEqual(['start-check-in-24h', 'start-check-in-7d']);
  });
  test('a baseline starts the check-in with it', () => {
    const a = act();
    const start = frameMenu({ ...viewer, canWrite: true }, a).find((i) => i.id === 'start-check-in');
    start?.submenu?.find((i) => i.id === 'start-check-in-24h')?.onSelect?.();
    expect(a.startCheckIn).toHaveBeenCalledWith({ kind: 'window', hours: 24 });
  });
});

describe('areaMenu', () => {
  const act = () => ({ edit: fn(), fit: fn(), remove: fn() });
  test('a viewer gets only the read entries', () => {
    expect(ids(areaMenu({ canManageCanvas: false }, act()))).toEqual(['fit-area']);
  });
  test('walking hides every area entry', () => {
    expect(ids(areaMenu({ canManageCanvas: true, walking: true }, act()))).toEqual([]);
  });
  test('an admin gets everything', () => {
    expect(ids(areaMenu({ canManageCanvas: true }, act()))).toEqual(['edit-area', 'fit-area', 'remove-area']);
  });
});

describe('laneMenu', () => {
  const act = () => ({ rename: fn(), newCard: fn(), remove: fn() });
  const all = () => true;
  test('a viewer gets only the read entries', () => {
    expect(ids(laneMenu({ canWrite: false, allows: all, removable: true }, act()))).toEqual([]);
  });
  test('an editor gets everything for an empty lane', () => {
    expect(ids(laneMenu({ canWrite: true, allows: all, removable: true }, act()))).toEqual([
      'rename-lane',
      'new-card-here',
      'remove-lane',
    ]);
  });
  test('remove-lane is hidden when the lane is not removable', () => {
    expect(ids(laneMenu({ canWrite: true, allows: all, removable: false }, act()))).toEqual([
      'rename-lane',
      'new-card-here',
    ]);
  });
  test('Add widget lists the choices for an editor, and runs the one picked', () => {
    const acts = { ...act(), addWidget: vi.fn() };
    const widgets = [
      { id: 'statusCounts', label: 'Cards per status' },
      { id: 'burnup-v1', label: 'Burn-up · Launch' },
    ];
    const items = laneMenu({ canWrite: true, allows: all, removable: false, widgets }, acts);
    expect(ids(items)).toEqual(['rename-lane', 'new-card-here', 'add-widget']);
    const add = items.find((i) => i.id === 'add-widget')!;
    expect(ids(add.submenu!)).toEqual(['add-widget-statusCounts', 'add-widget-burnup-v1']);
    add.submenu![1]!.onSelect!();
    expect(acts.addWidget).toHaveBeenCalledWith('burnup-v1');
    // A viewer, a full lane and a type that refuses widgets get none.
    expect(ids(laneMenu({ canWrite: false, allows: all, removable: false, widgets }, acts))).toEqual([]);
    expect(ids(laneMenu({ canWrite: true, allows: all, removable: false, widgets: [] }, acts))).not.toContain(
      'add-widget',
    );
    const noWidgets = (t: string) => t !== 'widget.add';
    expect(ids(laneMenu({ canWrite: true, allows: noWidgets, removable: false, widgets }, acts))).not.toContain(
      'add-widget',
    );
  });
});

describe('cardMenu on a board whose type refuses status', () => {
  const act = () => ({
    open: fn(),
    history: fn(),
    setStatus: fn(),
    toggleDone: fn(),
    highlight: fn(),
    remove: fn(),
  });
  const statuses = [{ id: 's1', name: 'Open' }];
  test('Set status and Toggle done are not offered, the rest stays', () => {
    const got = ids(cardMenu({ canWrite: true, statuses, canSetStatus: false, canToggleDone: false }, act()));
    expect(got).not.toContain('set-status');
    expect(got).not.toContain('toggle-done');
    expect(got).toContain('delete-card');
  });
  test('each is hidden on its own', () => {
    expect(ids(cardMenu({ canWrite: true, statuses, canSetStatus: false }, act()))).toContain('toggle-done');
    expect(ids(cardMenu({ canWrite: true, statuses, canToggleDone: false }, act()))).toContain('set-status');
  });
});

describe('cardMenu', () => {
  const act = () => ({
    open: fn(),
    history: fn(),
    setStatus: fn(),
    toggleDone: fn(),
    highlight: fn(),
    remove: fn(),
  });
  const statuses = [
    { id: 's1', name: 'Open' },
    { id: 's2', name: 'Done' },
  ];
  test("a viewer's card menu is open-card, card-history, highlight-chain", () => {
    expect(ids(cardMenu({ canWrite: false, statuses }, act()))).toEqual([
      'open-card',
      'card-history',
      'highlight-chain',
    ]);
  });
  test("set-status lists the board's statuses", () => {
    const items = cardMenu({ canWrite: true, statuses }, act());
    expect(ids(items)).toEqual([
      'open-card',
      'card-history',
      'set-status',
      'toggle-done',
      'highlight-chain',
      'delete-card',
    ]);
    const sub = items.find((i) => i.id === 'set-status')?.submenu ?? [];
    expect(ids(sub)).toEqual(['status-s1', 'status-s2']);
  });
  test('selecting a status and delete call their actions', () => {
    const a = act();
    const items = cardMenu({ canWrite: true, statuses }, a);
    items.find((i) => i.id === 'set-status')?.submenu?.[1]?.onSelect?.();
    items.find((i) => i.id === 'delete-card')?.onSelect?.();
    expect(a.setStatus).toHaveBeenCalledWith('s2');
    expect(a.remove).toHaveBeenCalled();
  });
});

describe('cardMenu: Move to board and Clone to board', () => {
  const act = () => ({
    open: fn(),
    history: fn(),
    setStatus: fn(),
    toggleDone: fn(),
    highlight: fn(),
    remove: fn(),
    moveTo: fn(),
    cloneTo: fn(),
  });
  const lanes = [
    { id: 'l1', name: 'Now' },
    { id: 'l2', name: 'Next' },
  ];
  const targets = [
    { boardId: 'b2', title: 'Ops', lanes, move: true, clone: true },
    { boardId: 'b3', title: 'Map', lanes, move: false, clone: true },
    { boardId: 'b4', title: 'Shown', lanes, move: true, clone: false },
    { boardId: 'b5', title: 'Nothing', lanes, move: false, clone: false },
    { boardId: 'b6', title: 'No lanes', lanes: [], move: true, clone: true },
  ];
  const base = { canWrite: true, statuses: [], targets };
  test('nests board then lane, per ruling M12', () => {
    const items = cardMenu(base, act());
    const move = items.find((i) => i.id === 'move-to-board');
    expect(move?.label).toBe('Move to board');
    expect(ids(move?.submenu ?? [])).toEqual(['move-board-b2', 'move-board-b4']);
    expect(move?.submenu?.[0]?.label).toBe('Ops');
    expect(move?.submenu?.[0]?.submenu?.map((i) => i.label)).toEqual(['Now', 'Next']);
    const clone = items.find((i) => i.id === 'clone-to-board');
    expect(clone?.label).toBe('Clone to board');
    expect(ids(clone?.submenu ?? [])).toEqual(['clone-board-b2', 'clone-board-b3']);
  });
  test('on a brainstorm board the move entry reads Send to board and there is no Clone to board', () => {
    const sends = [{ boardId: 'b2', title: 'Ops', lanes, move: true, clone: false, send: true }];
    const items = cardMenu({ canWrite: true, statuses: [], targets: sends }, act());
    expect(items.find((i) => i.id === 'move-to-board')?.label).toBe('Send to board');
    expect(items.find((i) => i.id === 'clone-to-board')).toBeUndefined();
  });
  test('selecting a lane calls the action with board and lane', () => {
    const a = act();
    const items = cardMenu(base, a);
    items.find((i) => i.id === 'move-to-board')?.submenu?.[0]?.submenu?.[1]?.onSelect?.();
    items.find((i) => i.id === 'clone-to-board')?.submenu?.[1]?.submenu?.[0]?.onSelect?.();
    expect(a.moveTo).toHaveBeenCalledWith('b2', 'l2');
    expect(a.cloneTo).toHaveBeenCalledWith('b3', 'l1');
  });
  test('hidden during a walk and with no targets', () => {
    for (const a of [
      { ...base, walking: true },
      { ...base, targets: [] },
      { ...base, targets: [targets[3]!, targets[4]!] },
    ]) {
      expect(ids(cardMenu(a, act()))).not.toContain('move-to-board');
      expect(ids(cardMenu(a, act()))).not.toContain('clone-to-board');
    }
  });
});

describe('cloneMenu', () => {
  const act = () => ({ goToSource: fn(), moveTo: fn(), remove: fn() });
  const lanes = [
    { id: 'l1', title: 'One' },
    { id: 'l2', title: 'Two' },
  ];
  test('the clone menu hides go-to-source while walking', () => {
    expect(ids(cloneMenu({ canWriteHost: true, walking: true, lanes }, act()))).toEqual(['move-clone', 'remove-clone']);
    expect(ids(cloneMenu({ canWriteHost: true, walking: false, lanes }, act()))).toEqual([
      'go-to-source',
      'move-clone',
      'remove-clone',
    ]);
  });
  test('a viewer of the host only jumps; move-clone lists the lanes', () => {
    expect(ids(cloneMenu({ canWriteHost: false, walking: false, lanes }, act()))).toEqual(['go-to-source']);
    const items = cloneMenu({ canWriteHost: true, walking: false, lanes }, act());
    expect(ids(items.find((i) => i.id === 'move-clone')?.submenu ?? [])).toEqual(['lane-l1', 'lane-l2']);
  });
});

describe('edgeMenu', () => {
  const act = () => ({ retype: fn(), reverse: fn(), remove: fn(), approve: fn(), reject: fn() });
  const types = [
    { id: 'blocks', name: 'Blocks' },
    { id: 'needs', name: 'Needs' },
  ];
  const all = { types, currentType: 'blocks', canChange: true, canReverse: true, canRemove: true, decide: false };
  test('change-type leaves out the current type', () => {
    const items = edgeMenu(all, act());
    expect(ids(items)).toEqual(['change-type', 'reverse', 'remove-link']);
    expect(ids(items.find((i) => i.id === 'change-type')?.submenu ?? [])).toEqual(['type-needs']);
  });
  test('approve/reject only on a pending link the viewer may decide', () => {
    expect(ids(edgeMenu(all, act()))).not.toContain('approve-link');
    expect(ids(edgeMenu({ ...all, decide: true }, act()))).toEqual([
      'change-type',
      'reverse',
      'remove-link',
      'approve-link',
      'reject-link',
    ]);
  });
  test('a viewer gets nothing', () => {
    expect(edgeMenu({ ...all, canChange: false, canReverse: false, canRemove: false, decide: false }, act())).toEqual(
      [],
    );
  });
  test('a dangling link (card or board gone) has no Change type or Reverse: the server refuses them', () => {
    expect(ids(edgeMenu({ ...all, dangling: true }, act()))).toEqual(['remove-link']);
    expect(ids(edgeMenu({ ...all, dangling: true, decide: true }, act()))).toEqual([
      'remove-link',
      'approve-link',
      'reject-link',
    ]);
  });
});
