// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_POLICIES } from '../../shared/org';
import type { BoardRole as EffectiveRole } from '../../shared/roles';
import { makeBoard } from '../../shared/testing';
import type { FilterState, Id } from '../../shared/types';
import { type PersonalView, type View, type ViewCommand, type ViewFilter, viewWorld } from '../../shared/views';
import { ApiError } from '../api';
import { UndoStack } from '../interaction/undo';
import { ViewsButton } from '../toolbar/CanvasToolbar';
import { CanvasToolsContext } from './boardContexts';
import type { Roles } from './roles';
import { CanvasViewPicker, type SaveChoices, trackedViewSend, ViewPicker, type ViewWrites } from './ViewPicker';
import {
  captureFilter,
  frameOptions,
  type ScopeNames,
  shareOptions,
  updateToCurrent,
  type ViewCapture,
  type ViewFocus,
} from './views';

afterEach(cleanup);

const names: ScopeNames = {
  board: (id) => ({ b1: 'Platform', b2: 'Payments' })[id],
  area: () => undefined,
};
const stamp: View['createdBy'] = { by: { kind: 'person', personId: 'u' }, at: '2026-11-07T10:00:00Z' };
const shared = (id: Id, name: string, boardId = 'b1', scope: View['scope'] = { kind: 'board', boardId }): View => ({
  id,
  name,
  target: { kind: 'board', id: boardId },
  filter: null,
  scope,
  createdBy: stamp,
});
const mine = (id: Id, name: string): PersonalView => ({
  id,
  ownerId: 'u',
  canvasId: 'c',
  name,
  target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
  filter: null,
  updatedAt: '',
});
const world = viewWorld({ id: 'c', areas: [] }, ['b1', 'b2'], () => []);
const focus: ViewFocus = { boardId: 'b1', areaId: null };

const here = { kind: 'viewport', x: 100, y: 50, zoom: 0.8 } as const;
const noDone: FilterState = {
  hiddenStatusIds: ['done'],
  hiddenTypeIds: [],
  priorities: null,
  ownerIds: null,
  laneIds: null,
  zoneIds: null,
  provenance: null,
  changedOnly: false,
  hiddenRelationTypeIds: [],
  mode: 'hide',
};
const filtered: ViewFilter = { board: { boardId: 'b1', state: noDone } };
const capture = (now: Partial<ViewCapture> = {}) => vi.fn(() => ({ viewport: here, filter: filtered, ...now }));
const choices = (parts: Partial<SaveChoices> = {}): SaveChoices => ({
  share: ['personal', { kind: 'board', boardId: 'b1' }, { kind: 'canvas' }],
  frames: [
    { target: here, label: 'Exact position' },
    { target: { kind: 'board', id: 'b1' }, label: 'Board "Platform"' },
  ],
  filterActive: true,
  capture: capture(),
  ...parts,
});
const fakeWrites = (): ViewWrites & { shared: ReturnType<typeof vi.fn> } => ({
  shared: vi.fn(async () => {}),
  personal: {
    create: vi.fn(async (v) => ({ ...mine('m-new', v.name), ...v })),
    patch: vi.fn(async (id) => mine(id, 'patched')),
    remove: vi.fn(async () => {}),
  },
});

function open(parts: Partial<Parameters<typeof ViewPicker>[0]> = {}) {
  const onJump = vi.fn();
  const onClose = vi.fn();
  const writes = (parts.writes as ReturnType<typeof fakeWrites> | undefined) ?? fakeWrites();
  const element = (more: Partial<Parameters<typeof ViewPicker>[0]>) => (
    <ViewPicker
      open
      onClose={onClose}
      shared={[shared('v-a', 'Alpha'), shared('v-b', 'Beta'), shared('v-q3', 'Q3 review', 'b2')]}
      personal={[mine('m-1', 'My spot')]}
      focus={focus}
      names={names}
      world={world}
      canManage={() => true}
      onJump={onJump}
      save={choices()}
      {...parts}
      {...more}
      writes={writes}
    />
  );
  const view = render(element({}));
  /** The same picker, given new props (as a live change gives it). */
  const rerender = (more: Partial<Parameters<typeof ViewPicker>[0]>) => view.rerender(element(more));
  return { onJump, onClose, view, writes, rerender };
}

const search = () => screen.getByTestId('view-search') as HTMLInputElement;
/** The button of a row by its name. */
const within = (row: HTMLElement, name: string) =>
  [...row.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  ) as HTMLElement;

test('a digit pressed while my views are loading waits for them, so it neither searches nor jumps to the wrong view', () => {
  const { onJump, onClose, rerender } = open({ loading: true, personal: [] });
  expect(fireEvent.keyDown(search(), { key: '1' })).toBe(false); // not typed into the search
  expect(onJump).not.toHaveBeenCalled();
  rerender({ loading: false, personal: [mine('m-1', 'My spot')] });
  expect(onJump.mock.calls.map(([v]) => v.id)).toEqual(['m-1']);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a held digit that names no view becomes the search, and another key drops it', () => {
  const none = open({ loading: true, personal: [], shared: [] });
  fireEvent.keyDown(search(), { key: '4' });
  none.rerender({ loading: false, personal: [], shared: [] });
  expect(search().value).toBe('4');
  cleanup();
  const dropped = open({ loading: true, personal: [] });
  fireEvent.keyDown(search(), { key: '1' });
  fireEvent.keyDown(search(), { key: 'a' });
  dropped.rerender({ loading: false, personal: [mine('m-1', 'My spot')] });
  expect(dropped.onJump).not.toHaveBeenCalled();
});

test('opening it puts focus in the search', () => {
  open();
  expect(screen.getByTestId('view-picker')).toBeTruthy();
  expect(document.activeElement).toBe(search());
});

test('rows are numbered across the sections in order, Elsewhere with their scope', () => {
  open();
  expect(screen.getByTestId('view-section-mine').textContent).toContain('My spot');
  expect(screen.getByTestId('view-row-m-1').textContent).toMatch(/^1/);
  expect(screen.getByTestId('view-row-v-a').textContent).toMatch(/^2/);
  expect(screen.getByTestId('view-row-v-b').textContent).toMatch(/^3/);
  expect(screen.getByTestId('view-section-elsewhere').textContent).toContain('Payments · board');
  expect(screen.getByTestId('view-row-v-q3').textContent).toMatch(/^4/);
});

test('1–9 jump while the search is empty and type once it has text', async () => {
  const { onJump, onClose } = open();
  await userEvent.keyboard('2');
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'v-a' }));
  expect(onClose).toHaveBeenCalled();
  expect(search().value).toBe('');

  cleanup();
  const again = open();
  await userEvent.keyboard('q3');
  expect(search().value).toBe('q3');
  expect(again.onJump).not.toHaveBeenCalled();
  // Only the match is left, numbered 1.
  expect(screen.queryByTestId('view-row-v-a')).toBeNull();
  expect(screen.getByTestId('view-row-v-q3').textContent).toMatch(/^1/);
});

test('↑/↓ and Enter jump to the highlighted', async () => {
  const first = open();
  await userEvent.keyboard('{Enter}');
  expect(first.onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-1' }));

  cleanup();
  const { onJump } = open();
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}');
  expect(screen.getByTestId('view-row-v-b').getAttribute('aria-selected')).toBe('true');
  await userEvent.keyboard('{Enter}');
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'v-b' }));

  // Typing starts again at the first match.
  cleanup();
  const typed = open();
  await userEvent.keyboard('{ArrowDown}be{Enter}');
  expect(typed.onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'v-b' }));
});

test('a click jumps', () => {
  const { onJump } = open();
  fireEvent.click(screen.getByTestId('view-row-v-q3'));
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'v-q3' }));
});

test('Escape closes and gives focus back', async () => {
  const before = document.createElement('button');
  document.body.append(before);
  before.focus();
  const { onClose, onJump, view } = open();
  expect(document.activeElement).toBe(search());
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalled();
  expect(onJump).not.toHaveBeenCalled();
  view.unmount();
  expect(document.activeElement).toBe(before);
  before.remove();
});

test('unavailable views are absent for a reader, last and unjumpable for who may manage them', async () => {
  const gone = shared('v-gone', 'Old board', 'b-gone', { kind: 'canvas' });
  const list = [shared('v-a', 'Alpha'), gone];
  open({ shared: list, canManage: () => false });
  expect(screen.queryByTestId('view-unavailable')).toBeNull();
  expect(screen.queryByText('Old board')).toBeNull();

  cleanup();
  const { onJump } = open({ shared: list, canManage: (v) => v.id === 'v-gone' });
  const section = screen.getByTestId('view-unavailable');
  expect(section.textContent).toContain('Unavailable (1)');
  expect(screen.getByTestId('view-reason-v-gone').textContent).toBe('board not on this canvas');
  // Not numbered, not reached by the keys.
  expect(screen.queryByTestId('view-row-v-gone')).toBeNull();
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'v-a' }));
});

test('not open: nothing', () => {
  open({ open: false });
  expect(screen.queryByTestId('view-picker')).toBeNull();
});

test('the Views button opens the picker, and rests during a check-in walk', () => {
  const toggleViews = vi.fn();
  const show = (walking: boolean) =>
    render(
      <CanvasToolsContext.Provider value={{ addArea: null, toggleViews, walking }}>
        <ViewsButton />
      </CanvasToolsContext.Provider>,
    );
  show(false);
  fireEvent.click(screen.getByTestId('views-button'));
  expect(toggleViews).toHaveBeenCalledTimes(1);
  cleanup();
  show(true);
  const b = screen.getByTestId('views-button') as HTMLButtonElement;
  expect(b.disabled).toBe(true);
  expect(b.title).toBe('Views rest during a check-in walk');
  fireEvent.click(b);
  expect(toggleViews).toHaveBeenCalledTimes(1);
});

// --- saving and managing (views design, Saving and Managing) --------------------------------------------------------

const rolesOf = (boards: Record<Id, EffectiveRole>, canvasAdmin = false): Roles => ({
  roles: new Map(Object.entries(boards)),
  canvas: canvasAdmin ? 'admin' : 'member',
  orgAdmin: false,
  override: null,
  policies: DEFAULT_POLICIES,
});
const deep: ViewFocus = { boardId: 'b1', areaId: 'north' };

test('an EDITOR can only save for themselves', () => {
  expect(shareOptions(deep, rolesOf({ b1: 'editor' }))).toEqual(['personal']);
  expect(shareOptions(deep, rolesOf({ b1: 'viewer' }))).toEqual(['personal']);
});

test('a board admin can share with the board, not the area or the canvas', () => {
  const options = shareOptions(deep, rolesOf({ b1: 'admin' }));
  expect(options).toEqual(['personal', { kind: 'board', boardId: 'b1' }]);

  // The form offers exactly those, Just me first.
  open({ save: choices({ share: options }) });
  const share = screen.getByLabelText('Share with') as HTMLSelectElement;
  expect([...share.options].map((o) => o.text)).toEqual(['Just me', 'Board "Platform"']);
  expect(share.selectedOptions[0]?.text).toBe('Just me');
});

test('a canvas admin gets the area and the canvas, and the board only as its board admin', () => {
  expect(shareOptions(deep, rolesOf({ b1: 'admin' }, true))).toEqual([
    'personal',
    { kind: 'board', boardId: 'b1' },
    { kind: 'area', areaId: 'north' },
    { kind: 'canvas' },
  ]);
  expect(shareOptions(deep, rolesOf({}, true))).toEqual([
    'personal',
    { kind: 'area', areaId: 'north' },
    { kind: 'canvas' },
  ]);
  // No focused board: Just me and the canvas.
  expect(shareOptions({ boardId: null, areaId: null }, rolesOf({}, true))).toEqual(['personal', { kind: 'canvas' }]);
});

test('login off offers every scope', () => {
  expect(shareOptions(deep, null)).toEqual(shareOptions(deep, rolesOf({ b1: 'admin' }, true)));
});

test('Frame offers the exact position first, then the nearest lane, the board and its area', () => {
  const lanes = [
    { id: 'now', rect: { x: 0, y: 0, width: 400, height: 40 } },
    { id: 'next', rect: { x: 0, y: 40, width: 400, height: 40 } },
  ];
  expect(frameOptions(deep, lanes, { kind: 'viewport', x: 50, y: 70, zoom: 1 })).toEqual([
    { kind: 'viewport', x: 50, y: 70, zoom: 1 },
    { kind: 'lane', boardId: 'b1', laneId: 'next' },
    { kind: 'board', id: 'b1' },
    { kind: 'area', id: 'north' },
  ]);
  // Below every lane: the nearest is the last one. No board in focus: only the exact position.
  expect(frameOptions(deep, lanes, { kind: 'viewport', x: 50, y: 500, zoom: 1 })[1]).toEqual({
    kind: 'lane',
    boardId: 'b1',
    laneId: 'next',
  });
  expect(frameOptions({ boardId: null, areaId: null }, lanes, here)).toEqual([here]);
});

test('Include filters is on when a filter is active and disabled when none is', () => {
  open({ save: choices({ filterActive: true }) });
  const box = screen.getByLabelText('Include filters') as HTMLInputElement;
  expect(box.checked).toBe(true);
  expect(box.disabled).toBe(false);

  cleanup();
  open({ save: choices({ filterActive: false }) });
  const off = screen.getByLabelText('Include filters') as HTMLInputElement;
  expect(off.checked).toBe(false);
  expect(off.disabled).toBe(true);
});

test('a view takes the focused board’s filter, or none', () => {
  expect(captureFilter({ boardId: 'b1', state: noDone })).toEqual({ board: { boardId: 'b1', state: noDone } });
  expect(captureFilter(null)).toBeNull();
});

test('saving for myself is one Enter: the exact position now, with its filters, and nothing shared', async () => {
  const save = choices();
  const { writes } = open({ save });
  await userEvent.click(screen.getByLabelText('View name'));
  await userEvent.keyboard('No done{Enter}');
  expect(writes.personal.create).toHaveBeenCalledTimes(1);
  expect(writes.personal.create).toHaveBeenCalledWith({ name: 'No done', target: here, filter: filtered });
  expect(writes.shared).not.toHaveBeenCalled();
  // Read at the moment of saving, and the field empties for the next one.
  expect(save.capture).toHaveBeenCalled();
  await waitFor(() => expect((screen.getByLabelText('View name') as HTMLInputElement).value).toBe(''));
  // Typing a digit or pressing Enter in the name never jumped.
  await userEvent.keyboard('1{Enter}');
  expect(writes.personal.create).toHaveBeenCalledTimes(2);
});

test('saving a shared view sends one view.add and pushes it on the undo stack', async () => {
  const undo = new UndoStack();
  const send = vi.fn(async (command: ViewCommand) => ({
    seq: 7,
    command,
    inverse: { type: 'view.remove', viewId: 'v-new', scope: { kind: 'board', boardId: 'b1' } } as ViewCommand,
  }));
  const writes = { ...fakeWrites(), shared: vi.fn(trackedViewSend(undo, send)) };
  open({ writes });
  await userEvent.selectOptions(screen.getByLabelText('Frame'), 'Board "Platform"');
  await userEvent.selectOptions(screen.getByLabelText('Share with'), 'Board "Platform"');
  await userEvent.click(screen.getByLabelText('Include filters')); // off
  await userEvent.type(screen.getByLabelText('View name'), 'Standup{Enter}');
  await waitFor(() => expect(undo.canUndo).toBe(true));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    type: 'view.add',
    view: {
      name: 'Standup',
      target: { kind: 'board', id: 'b1' },
      filter: null,
      scope: { kind: 'board', boardId: 'b1' },
    },
  });
  expect(writes.personal.create).not.toHaveBeenCalled();
  // ⌘Z sends the server's inverse to the canvas.
  const stepBack: ViewCommand = { type: 'view.remove', viewId: 'v-new', scope: { kind: 'board', boardId: 'b1' } };
  const sendUndo = vi.fn(async () => ({ seq: 8, command: stepBack, inverse: null }));
  await undo.undo(sendUndo);
  expect(sendUndo).toHaveBeenCalledWith(
    { kind: 'canvas' },
    { type: 'view.remove', viewId: 'v-new', scope: { kind: 'board', boardId: 'b1' } },
    { undo: true },
  );
});

test('Rename sends one view.update of name', async () => {
  const { writes } = open();
  const row = screen.getByTestId('view-row-v-a');
  await userEvent.click(within(row, 'Rename'));
  const field = screen.getByLabelText('Rename view') as HTMLInputElement;
  expect(document.activeElement).toBe(field);
  await userEvent.clear(field);
  await userEvent.keyboard('  Alpha 2 {Enter}');
  expect(writes.shared).toHaveBeenCalledTimes(1);
  expect(writes.shared).toHaveBeenCalledWith({
    type: 'view.update',
    viewId: 'v-a',
    scope: { kind: 'board', boardId: 'b1' },
    patch: { name: 'Alpha 2' },
  });
  // Escape in the field leaves the name as it was, and the picker open.
  cleanup();
  const again = open();
  await userEvent.click(within(screen.getByTestId('view-row-m-1'), 'Rename'));
  await userEvent.keyboard('x{Escape}');
  expect(screen.queryByLabelText('Rename view')).toBeNull();
  expect(again.onClose).not.toHaveBeenCalled();
  expect(again.writes.personal.patch).not.toHaveBeenCalled();
  expect(again.onJump).not.toHaveBeenCalled();
});

test('Update to current re-captures an exact position, and keeps a framing target while re-capturing its filter', async () => {
  const now: ViewCapture = { viewport: { kind: 'viewport', x: 9, y: 9, zoom: 1.5 }, filter: filtered };
  expect(updateToCurrent({ target: here, filter: null }, now)).toEqual({ target: now.viewport });
  expect(updateToCurrent({ target: here, filter: { board: { boardId: 'b2', state: noDone } } }, now)).toEqual({
    target: now.viewport,
    filter: filtered,
  });
  const lane = { kind: 'lane', boardId: 'b1', laneId: 'l' } as const;
  expect(updateToCurrent({ target: lane, filter: { board: { boardId: 'b2', state: noDone } } }, now)).toEqual({
    filter: filtered,
  });
  // Nothing to re-capture: no button.
  expect(updateToCurrent({ target: lane, filter: null }, now)).toBeNull();

  const { writes } = open({ save: choices({ capture: capture(now) }) });
  expect(screen.getByTestId('view-row-v-a').querySelector('[aria-label="Update to current"]')).toBeNull();
  await userEvent.click(within(screen.getByTestId('view-row-m-1'), 'Update to current'));
  expect(writes.personal.patch).toHaveBeenCalledWith('m-1', { target: now.viewport });
  expect(writes.shared).not.toHaveBeenCalled();
});

test('Delete asks inline once, then sends view.remove', async () => {
  const { writes, onJump } = open();
  const button = screen.getByTestId('view-delete-v-b');
  await userEvent.click(button);
  expect(button.textContent).toBe('Delete?');
  expect(writes.shared).not.toHaveBeenCalled();
  expect(onJump).not.toHaveBeenCalled();
  await userEvent.click(button);
  expect(writes.shared).toHaveBeenCalledTimes(1);
  expect(writes.shared).toHaveBeenCalledWith({
    type: 'view.remove',
    viewId: 'v-b',
    scope: { kind: 'board', boardId: 'b1' },
  });
  // A personal one is gone from my list; no dialog anywhere.
  await userEvent.click(screen.getByTestId('view-delete-m-1'));
  await userEvent.click(screen.getByTestId('view-delete-m-1'));
  expect(writes.personal.remove).toHaveBeenCalledWith('m-1');
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test('undoing a shared delete sends back the exact view the server logged', async () => {
  const undo = new UndoStack();
  const stored = { ...shared('v-b', 'Beta'), createdBy: { by: { kind: 'person', personId: 'x' }, at: 't' } } as View;
  const send = vi.fn(async (command: ViewCommand) => ({
    seq: 3,
    command,
    inverse: { type: 'view.add', view: stored } as ViewCommand,
  }));
  open({ writes: { ...fakeWrites(), shared: vi.fn(trackedViewSend(undo, send)) } });
  await userEvent.click(screen.getByTestId('view-delete-v-b'));
  await userEvent.click(screen.getByTestId('view-delete-v-b'));
  await waitFor(() => expect(undo.canUndo).toBe(true));
  const sendUndo = vi.fn(async () => ({ seq: 4, command: stored as never, inverse: null }));
  await undo.undo(sendUndo);
  expect(sendUndo).toHaveBeenCalledWith({ kind: 'canvas' }, { type: 'view.add', view: stored }, { undo: true });
});

test('the Unavailable section shows the reason and Remove to those who may manage, and nothing to readers', async () => {
  const goneWorld = viewWorld({ id: 'c', areas: [] }, ['b1'], () => []);
  const list = [
    shared('v-a', 'Alpha'),
    { ...shared('v-area', 'North'), target: { kind: 'area', id: 'gone' } } as View,
    { ...shared('v-lane', 'Now'), target: { kind: 'lane', boardId: 'b1', laneId: 'gone' } } as View,
  ];
  open({ shared: list, world: goneWorld, canManage: () => false });
  expect(screen.queryByTestId('view-unavailable')).toBeNull();
  // A reader manages nothing shared: no Rename, Update or Delete on their rows.
  expect(screen.getByTestId('view-row-v-a').querySelector('button')).toBeNull();

  cleanup();
  const { writes } = open({ shared: list, world: goneWorld, canManage: () => true });
  expect(screen.getByTestId('view-reason-v-area').textContent).toBe('area removed');
  expect(screen.getByTestId('view-reason-v-lane').textContent).toBe('lane removed');
  const remove = screen.getByTestId('view-remove-v-area');
  await userEvent.click(remove);
  expect(remove.textContent).toBe('Remove?');
  await userEvent.click(remove);
  expect(writes.shared).toHaveBeenCalledWith({
    type: 'view.remove',
    viewId: 'v-area',
    scope: { kind: 'board', boardId: 'b1' },
  });
});

test('a refusal shows in the notice line', async () => {
  const writes = fakeWrites();
  writes.shared.mockRejectedValueOnce(new ApiError(403, 'forbidden: that needs an organisation admin'));
  open({ writes });
  await userEvent.selectOptions(screen.getByLabelText('Share with'), 'Canvas');
  await userEvent.type(screen.getByLabelText('View name'), 'Everyone{Enter}');
  expect((await screen.findByTestId('view-notice')).textContent).toBe('forbidden: that needs an organisation admin');
  // The name stays, to try again.
  expect((screen.getByLabelText('View name') as HTMLInputElement).value).toBe('Everyone');
});

test('focus stays inside the open picker: Tab and Shift-Tab wrap, a press on blank space keeps it', async () => {
  const { onClose } = open();
  const first = search();
  const submit = screen.getByRole('button', { name: 'Save current view' }) as HTMLButtonElement;
  await userEvent.type(screen.getByLabelText('View name'), 'x'); // enables the last control
  submit.focus();
  await userEvent.tab();
  expect(document.activeElement).toBe(first);
  await userEvent.tab({ shift: true });
  expect(document.activeElement).toBe(submit);
  // A press on a section label or the blank space does not take focus to the page.
  const label = screen.getByTestId('view-section-mine').querySelector('.view-section-label') as HTMLElement;
  expect(fireEvent.mouseDown(label)).toBe(false);
  expect(fireEvent.mouseDown(screen.getByTestId('view-picker'))).toBe(false);
  expect(fireEvent.mouseDown(screen.getByLabelText('View name'))).toBe(true);
  // Escape from anywhere in it still closes.
  act(() => submit.focus());
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalled();
});

test('a second Enter while a save is on its way saves nothing more', async () => {
  const writes = fakeWrites();
  writes.personal.create = vi.fn(() => new Promise<never>(() => {}));
  open({ writes });
  await userEvent.type(screen.getByLabelText('View name'), 'Twice{Enter}{Enter}');
  expect(writes.personal.create).toHaveBeenCalledTimes(1);
});

test('Share with and Frame keep the chosen option when the options change, and fall back to the defaults, shown', async () => {
  const { writes, rerender } = open();
  await userEvent.selectOptions(screen.getByLabelText('Share with'), 'Canvas');
  await userEvent.selectOptions(screen.getByLabelText('Frame'), 'Board "Platform"');
  // A live role change takes the board scope away: Canvas, before it in the list, stays chosen.
  rerender({ save: choices({ share: ['personal', { kind: 'canvas' }] }) });
  const share = screen.getByLabelText('Share with') as HTMLSelectElement;
  expect(share.selectedOptions[0]?.text).toBe('Canvas');
  await userEvent.type(screen.getByLabelText('View name'), 'All{Enter}');
  await waitFor(() => expect(writes.shared).toHaveBeenCalledTimes(1));
  expect(writes.shared).toHaveBeenCalledWith({
    type: 'view.add',
    view: { name: 'All', target: { kind: 'board', id: 'b1' }, filter: filtered, scope: { kind: 'canvas' } },
  });

  // Canvas and the board frame go too: Just me and Exact position, as the form shows them.
  rerender({ save: choices({ share: ['personal'], frames: [{ target: here, label: 'Exact position' }] }) });
  expect(share.selectedOptions[0]?.text).toBe('Just me');
  expect((screen.getByLabelText('Frame') as HTMLSelectElement).selectedOptions[0]?.text).toBe('Exact position');
  await userEvent.type(screen.getByLabelText('View name'), 'Mine{Enter}');
  await waitFor(() => expect(writes.personal.create).toHaveBeenCalledTimes(1));
  expect(writes.personal.create).toHaveBeenCalledWith({ name: 'Mine', target: here, filter: filtered });
  expect(writes.shared).toHaveBeenCalledTimes(1);
});

test('a refused rename keeps the field open with the typed name, and says why', async () => {
  const writes = fakeWrites();
  writes.shared.mockRejectedValueOnce(new ApiError(409, 'view "v-a" belongs to another scope'));
  open({ writes });
  await userEvent.click(within(screen.getByTestId('view-row-v-a'), 'Rename'));
  const field = screen.getByLabelText('Rename view') as HTMLInputElement;
  await userEvent.clear(field);
  await userEvent.keyboard('Alpha 2{Enter}');
  expect((await screen.findByTestId('view-notice')).textContent).toBe('view "v-a" belongs to another scope');
  const still = screen.getByLabelText('Rename view') as HTMLInputElement;
  expect(still.value).toBe('Alpha 2');
  expect(document.activeElement).toBe(still);
  // Enter again tries again; once taken, the field closes and focus goes back to the search.
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByLabelText('Rename view')).toBeNull());
  expect(writes.shared).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(search());
});

test('the highlighted row stays on a row when the list shrinks while open', async () => {
  const { onJump, rerender } = open();
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  rerender({ shared: [], personal: [mine('m-1', 'My spot')] });
  expect(screen.getByTestId('view-row-m-1').getAttribute('aria-selected')).toBe('true');
  await userEvent.keyboard('{Enter}');
  expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-1' }));
});

describe('views with a level (PR11-RF7, F16, F22)', () => {
  const pinnedLevel = { kind: 'rollUp', depth: 1 } as const;
  const offer = (pinned: boolean) => ({ label: 'Platform, Product', pinned });
  const levelChoices = (pinned: boolean, parts: Partial<SaveChoices> = {}) =>
    choices({ level: offer(pinned), capture: capture({ level: pinnedLevel }), ...parts });
  const withLevel = { ...mine('m-1', 'My spot'), level: { kind: 'rollUp', depth: 0 } } as PersonalView;

  test('the save form offers "Pin level: <label>" only on a canvas with levels, on while a level is pinned', () => {
    open();
    expect(screen.queryByTestId('view-save-level')).toBeNull();
    cleanup();
    open({ save: levelChoices(false) });
    const box = screen.getByTestId('view-save-level') as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByLabelText('Pin level: Platform, Product')).toBe(box);
    cleanup();
    open({ save: levelChoices(true) });
    expect((screen.getByTestId('view-save-level') as HTMLInputElement).checked).toBe(true);
  });

  test('saving captures the level shown only when asked', async () => {
    const off = open({ save: levelChoices(false) });
    await userEvent.type(screen.getByLabelText('View name'), 'Plain{Enter}');
    await waitFor(() => expect(off.writes.personal.create).toHaveBeenCalledTimes(1));
    expect(vi.mocked(off.writes.personal.create).mock.calls[0]?.[0]).not.toHaveProperty('level');
    cleanup();

    const on = open({ save: levelChoices(false) });
    await userEvent.click(screen.getByTestId('view-save-level'));
    await userEvent.type(screen.getByLabelText('View name'), 'Pinned{Enter}');
    await waitFor(() => expect(on.writes.personal.create).toHaveBeenCalledTimes(1));
    expect(on.writes.personal.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Pinned', level: pinnedLevel }),
    );
  });

  test('a pinned level is saved by default, and a shared view takes it in its view.add', async () => {
    const { writes } = open({ save: levelChoices(true) });
    await userEvent.selectOptions(screen.getByLabelText('Share with'), 'Canvas');
    await userEvent.type(screen.getByLabelText('View name'), 'Org{Enter}');
    await waitFor(() => expect(writes.shared).toHaveBeenCalledTimes(1));
    expect(vi.mocked(writes.shared).mock.calls[0]?.[0]).toMatchObject({
      type: 'view.add',
      view: { name: 'Org', level: pinnedLevel, scope: { kind: 'canvas' } },
    });
  });

  test('"Update to current" re-captures the level of a view that has one, and leaves a view without out', async () => {
    const level = { kind: 'boards' } as const;
    const save = choices({ capture: capture({ level }) });
    const first = open({ personal: [withLevel], save });
    await userEvent.click(within(screen.getByTestId('view-row-m-1'), 'Update to current'));
    expect(first.writes.personal.patch).toHaveBeenCalledWith('m-1', { target: here, level });
    cleanup();

    const second = open({ personal: [mine('m-1', 'My spot')], save });
    await userEvent.click(within(screen.getByTestId('view-row-m-1'), 'Update to current'));
    const patch = vi.mocked(second.writes.personal.patch).mock.calls[0]?.[1];
    expect(patch).toEqual({ target: here });
    expect(patch).not.toHaveProperty('level');
  });

  test('a framing view that pins a level can be updated, and its row says what it pins', () => {
    const framed = { ...shared('v-a', 'Alpha'), level: { kind: 'rollUp', depth: 0 } } as View;
    open({
      shared: [framed, shared('v-b', 'Beta')],
      personal: [withLevel],
      levelName: (level) => (level.kind === 'boards' ? 'Boards' : 'Platform, Product'),
    });
    expect(within(screen.getByTestId('view-row-v-a'), 'Update to current')).toBeTruthy();
    expect(within(screen.getByTestId('view-row-v-b'), 'Update to current')).toBeUndefined();
    expect(screen.getByTestId('view-row-v-a').textContent).toContain('· pins Platform, Product');
    expect(screen.getByTestId('view-row-m-1').textContent).toContain('· pins Platform, Product');
    expect(screen.getByTestId('view-row-v-b').textContent).not.toContain('pins');
  });
});

test("only: a board's own views, and none of mine (Board views on the decorator)", async () => {
  const fetchMock = vi.fn(async () => Response.json([mine('m-1', 'Mine')]));
  vi.stubGlobal('fetch', fetchMock);
  const doc = {
    id: 'c',
    areas: [],
    placements: {},
    views: [shared('v-a', 'Alpha'), shared('v-b', 'Beta', 'b2'), shared('v-c', 'Whole', 'b1', { kind: 'canvas' })],
  };
  const boards = [
    { ...makeBoard(), id: 'b1', title: 'Platform' },
    { ...makeBoard(), id: 'b2', title: 'Payments' },
  ];
  const props = {
    doc: doc as never,
    boards,
    focused: boards[0] ?? null,
    here: () => ({ viewport: here, filter: null, filterActive: false, lanes: [] }),
    sendView: vi.fn(),
    onClose: vi.fn(),
    onJump: vi.fn(),
  };
  render(<CanvasViewPicker {...props} only={(v) => v.scope.kind === 'board' && v.scope.boardId === 'b1'} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(screen.getByTestId('view-row-v-a')).toBeTruthy();
  expect(screen.queryByTestId('view-row-v-b')).toBeNull();
  expect(screen.queryByTestId('view-row-v-c')).toBeNull();
  expect(screen.queryByTestId('view-row-m-1')).toBeNull();
  cleanup();
  // Without it the picker lists every view, mine too.
  render(<CanvasViewPicker {...props} />);
  expect(await screen.findByTestId('view-row-m-1')).toBeTruthy();
  expect(screen.getByTestId('view-row-v-b')).toBeTruthy();
  vi.unstubAllGlobals();
});
