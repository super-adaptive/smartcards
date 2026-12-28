// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { DEFAULT_POLICIES } from '../../shared/org';
import { makeBoard } from '../../shared/testing';
import { boardAccess } from '../canvas/roles';
import { boardHandlers, type HandlerDeps } from '../canvas/useBoardHandlers';
import { cardPointerAction } from './gestures';

const click = (mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean }>) => ({
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  button: 0,
  clientX: 10,
  clientY: 10,
  target: document.createElement('div'),
  preventDefault: vi.fn(),
  ...mods,
});

test('gestures do nothing on a viewer board (⌥-click, ⌃-click, contextmenu with ⌃)', () => {
  const board = makeBoard();
  const viewer = boardAccess(
    {
      roles: new Map([[board.id, 'viewer']]),
      canvas: null,
      orgAdmin: false,
      override: null,
      policies: DEFAULT_POLICIES,
    },
    board.id,
  );
  const run = vi.fn();
  const exec = vi.fn();
  const setPopup = vi.fn();
  const setModalId = vi.fn();
  const toggleFlip = vi.fn();
  const deps = {
    board,
    offset: { x: 0, y: 0 },
    origin: { x: 0, y: 0 },
    closed: new Set(),
    canWrite: viewer.canWrite,
    canManageBoard: viewer.canManageBoard,
    lod: 'close',
    cardTypes: new Map(),
    rf: { screenToFlowPosition: (p: { x: number; y: number }) => p },
    writes: { exec, run, send: vi.fn(), say: vi.fn(), setNotice: vi.fn() },
    cards: { setSelectedEdgeId: vi.fn(), selected: [], selectedEdgeId: null },
    editingRef: { current: null },
    toggleFlip,
    setModalId,
    setPopup,
    setPicker: vi.fn(),
    pointer: { current: null },
    setSettingsOpen: vi.fn(),
    busy: false,
    checkIn: { active: false },
  } as unknown as HandlerDeps;
  const h = boardHandlers(deps);
  const cardId = board.cards[0]?.id ?? 'c1';

  h.onNodeClick(click({ altKey: true }) as never, cardId, true);
  h.onNodeClick(click({ ctrlKey: true }) as never, cardId, true);
  const menu = click({ ctrlKey: true });
  h.onNodeContextMenu(menu as never, cardId, true);
  expect(run).not.toHaveBeenCalled();
  expect(setPopup).not.toHaveBeenCalled();
  // The browser's own menu is left alone: nothing of ours opened.
  expect(menu.preventDefault).not.toHaveBeenCalled();
  // N and a card type's key do nothing either, and there is no Settings key.
  h.newCardAt({ x: 10, y: 10 });
  expect(h.gesture(cardId, 'r')).toBe(false);
  expect(exec).not.toHaveBeenCalled();
  expect(h.keys.settings).toBeUndefined();
  // Reading stays: a click flips and ⌘-click opens the card.
  h.onNodeClick(click({}) as never, cardId, true);
  h.onNodeClick(click({ metaKey: true }) as never, cardId, true);
  expect(toggleFlip).toHaveBeenCalledWith(cardId);
  expect(setModalId).toHaveBeenCalledWith(cardId);
  // The pure meaning, for the record: the same events on a board one may write.
  expect(cardPointerAction({ ...click({ altKey: true }), type: 'click' }, true)).toBe('toggleDone');
  expect(cardPointerAction({ ...click({ ctrlKey: true }), type: 'contextmenu' }, true)).toBe('statusPopup');
});

test('an editor has the gestures but no Settings key; an ADMIN has it', () => {
  const board = makeBoard();
  const of = (role: 'editor' | 'admin') =>
    boardAccess(
      { roles: new Map([[board.id, role]]), canvas: null, orgAdmin: false, override: null, policies: DEFAULT_POLICIES },
      board.id,
    );
  const handlers = (access: ReturnType<typeof of>) =>
    boardHandlers({
      board,
      canWrite: access.canWrite,
      canManageBoard: access.canManageBoard,
      cards: {},
      writes: {},
      setSettingsOpen: vi.fn(),
      checkIn: { active: false },
    } as unknown as HandlerDeps);
  expect(handlers(of('editor')).keys.settings).toBeUndefined();
  expect(handlers(of('admin')).keys.settings).toBeTypeOf('function');
});

test('cardPointerAction: a right-click opens the context menu, ⌃-click on macOS keeps the status pop-up', () => {
  const base = { altKey: false, metaKey: false, type: 'contextmenu' as const };
  for (const ctrlKey of [false, true])
    for (const write of [true, false])
      expect(cardPointerAction({ ...base, ctrlKey, button: 2 }, write)).toBe('contextMenu');
  expect(cardPointerAction({ ...base, ctrlKey: true, button: 0 }, true)).toBe('statusPopup');
  expect(cardPointerAction({ ...base, ctrlKey: true, button: 0 }, false)).toBe('none');
  expect(cardPointerAction({ ...base, ctrlKey: false, button: 0 })).toBe('none');
  const click = { altKey: false, metaKey: false, ctrlKey: false, button: 0, type: 'click' as const };
  expect(cardPointerAction(click)).toBe('flip');
  expect(cardPointerAction({ ...click, button: 2 })).toBe('none');
});

test('cardPointerAction: ⇧-click is the upstream chain, ⇧⌘-click the downstream one; the meeting gestures win', () => {
  const click = { altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, button: 0, type: 'click' as const };
  expect(cardPointerAction({ ...click, shiftKey: true })).toBe('chainUp');
  expect(cardPointerAction({ ...click, shiftKey: true, metaKey: true })).toBe('chainDown');
  expect(cardPointerAction({ ...click, metaKey: true })).toBe('openModal');
  // A viewer may look at chains too.
  expect(cardPointerAction({ ...click, shiftKey: true }, false)).toBe('chainUp');
  expect(cardPointerAction({ ...click, shiftKey: true, metaKey: true }, false)).toBe('chainDown');
  // ⌥ and ⌃ keep their meaning with ⇧ held.
  expect(cardPointerAction({ ...click, shiftKey: true, altKey: true })).toBe('toggleDone');
  expect(cardPointerAction({ ...click, shiftKey: true, ctrlKey: true })).toBe('statusPopup');
  expect(cardPointerAction({ ...click, shiftKey: true, button: 1 })).toBe('none');
});
