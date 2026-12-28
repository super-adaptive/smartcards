// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { CanvasChangeEntry, CanvasCommand } from '../../shared/canvas';
import type { CanvasLink } from '../../shared/links';
import { asPerson, makeBoard } from '../../shared/testing';
import { type Send, UndoStack } from '../interaction/undo';
import { rolesOf, testLink } from './linkTesting';
import type { Roles } from './roles';
import { useLinkActions } from './useLinkActions';

afterEach(cleanup);

const link = testLink('l1', { state: 'active', approval: null });

/** A canvas that holds `link`, answering each command with the entry the server would log. */
function setup(roles: Roles | null) {
  let stored: CanvasLink[] = [link];
  const sendCanvas = vi.fn(async (command: CanvasCommand): Promise<CanvasChangeEntry> => {
    if (command.type === 'link.remove') {
      stored = [];
      return {
        seq: 2,
        at: '',
        actor: asPerson,
        command,
        inverse: { type: 'link.add', link: structuredClone(link), via: 'from' },
      };
    }
    stored = [link];
    return { seq: 3, at: '', actor: asPerson, command, inverse: { type: 'link.remove', linkId: 'l1', boardId: 'a' } };
  });
  const undo = new UndoStack();
  const say = vi.fn();
  const view = renderHook(() =>
    useLinkActions({
      sendCanvas,
      undo,
      meRef: { current: asPerson },
      roles,
      links: stored,
      boardOf: () => makeBoard(),
      say,
    }),
  );
  const send: Send = (_target, command) => sendCanvas(command as CanvasCommand);
  return { view, sendCanvas, undo, send, say };
}

test('Delete on a selected link removes it and undo brings it back', async () => {
  const { view, sendCanvas, undo, send } = setup(rolesOf({ a: 'editor', b: 'viewer' }));
  act(() => view.result.current.select('l1'));
  let handled = false;
  act(() => {
    handled = view.result.current.removeSelected();
  });
  expect(handled).toBe(true);
  expect(sendCanvas).toHaveBeenCalledWith({ type: 'link.remove', linkId: 'l1', boardId: 'a' }, asPerson);
  expect(view.result.current.selectedId).toBeNull();
  await act(async () => {
    await undo.undo(send);
  });
  expect(sendCanvas).toHaveBeenLastCalledWith({ type: 'link.add', link, via: 'from' });
});

test("Delete on a selected link does nothing for a VIEWER, and the key is still the link's", () => {
  const { view, sendCanvas } = setup(rolesOf({ a: 'viewer', b: 'viewer' }));
  act(() => view.result.current.select('l1'));
  let handled = false;
  act(() => {
    handled = view.result.current.removeSelected();
  });
  expect(handled).toBe(true);
  expect(sendCanvas).not.toHaveBeenCalled();
});

test('with no link selected Delete is left to the board', () => {
  const { view, sendCanvas } = setup(null);
  expect(view.result.current.removeSelected()).toBe(false);
  expect(sendCanvas).not.toHaveBeenCalled();
});

test('a connection between boards opens the link picker only from a board one may write', () => {
  const viewer = setup(rolesOf({ a: 'viewer', b: 'editor' }));
  act(() => viewer.view.result.current.draw('a/a1', 'b/b1', { x: 5, y: 6 }));
  expect(viewer.view.result.current.picker).toBeNull();
  const editor = setup(rolesOf({ a: 'editor', b: 'viewer' }));
  act(() => editor.view.result.current.draw('a/a1', 'b/b1', { x: 5, y: 6 }));
  expect(editor.view.result.current.picker).toMatchObject({
    fromTitle: expect.any(String),
    toTitle: expect.any(String),
  });
  expect(editor.view.result.current.picker?.outcome).toMatch(/^Waits for an EDITOR of /);
  act(() => editor.view.result.current.picker?.onPick('blocks'));
  expect(editor.sendCanvas).toHaveBeenCalledWith(
    {
      type: 'link.add',
      link: { typeId: 'blocks', from: { boardId: 'a', cardId: 'a1' }, to: { boardId: 'b', cardId: 'b1' } },
      via: 'from',
    },
    asPerson,
  );
});

test('undoing a decision sends the previous state back', async () => {
  const { view, sendCanvas, undo, send } = setup(rolesOf({ a: 'editor', b: 'editor' }));
  sendCanvas.mockImplementationOnce(async (command) => ({
    seq: 4,
    at: '',
    actor: asPerson,
    command,
    inverse: { type: 'link.decide', linkId: 'l1', state: 'pending' },
  }));
  await act(async () => {
    await view.result.current.sendLink({ type: 'link.decide', linkId: 'l1', state: 'active' });
  });
  await act(async () => {
    await undo.undo(send);
  });
  expect(sendCanvas).toHaveBeenLastCalledWith({ type: 'link.decide', linkId: 'l1', state: 'pending' });
});
