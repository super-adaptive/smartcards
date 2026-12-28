import { expect, test, vi } from 'vitest';
import type { CanvasCommand } from '../../shared/canvas';
import { asPerson } from '../../shared/testing';
import type { ChangeEntry, Command } from '../../shared/types';
import { ApiError } from '../api';
import { movesBoards, UndoStack, type UndoTarget } from './undo';

const A: UndoTarget = { kind: 'board', boardId: 'a' };
type AnyCommand = Command | CanvasCommand;

const setStatus = (statusId: string): Command => ({ type: 'card.setStatus', cardId: 'c1', statusId });
function entry(seq: number, command: AnyCommand, inverse: Command | null): ChangeEntry {
  return {
    seq,
    at: '2026-10-28T20:00:00.000Z',
    actor: asPerson,
    checkInId: null,
    command: command as Command,
    inverse,
    cardIds: ['c1'],
  };
}

test('undo sends the inverse and redo re-applies', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  expect(stack.canUndo).toBe(true);
  expect(stack.canRedo).toBe(false);

  const sent: AnyCommand[] = [];
  let seq = 1;
  const send = async (_t: UndoTarget, c: AnyCommand) => {
    sent.push(c);
    // the server answers with the inverse of what was just applied
    return entry(++seq, c, sent.length === 1 ? setStatus('blocked') : setStatus('not-started'));
  };

  await stack.undo(send);
  expect(sent).toEqual([setStatus('not-started')]);
  expect(stack.canUndo).toBe(false);
  expect(stack.canRedo).toBe(true);

  await stack.redo(send);
  expect(sent).toEqual([setStatus('not-started'), setStatus('blocked')]);
  expect(stack.canUndo).toBe(true);
  expect(stack.canRedo).toBe(false);
});

test('entries without an inverse are not pushed, and a new change clears redo', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, { type: 'checkIn.end' }, null), A);
  expect(stack.canUndo).toBe(false);

  stack.push(entry(2, setStatus('blocked'), setStatus('not-started')), A);
  await stack.undo(async (_t, c) => entry(3, c, setStatus('blocked')));
  expect(stack.canRedo).toBe(true);
  stack.push(entry(4, setStatus('done'), setStatus('not-started')), A);
  expect(stack.canRedo).toBe(false);
});

test('failed undo drops the entry and reports the message', async () => {
  const onError = vi.fn();
  const stack = new UndoStack(onError);
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  await stack.undo(async () => {
    throw new Error('card "c1" not found');
  });
  expect(onError).toHaveBeenCalledWith('Can\'t undo: card "c1" not found', {
    verb: 'undo',
    target: A,
    command: setStatus('not-started'),
    reason: 'card "c1" not found',
  });
  expect(stack.canUndo).toBe(false);
  expect(stack.canRedo).toBe(false);
});

test('drop removes an entry by seq from both stacks', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  stack.push(entry(2, setStatus('done'), setStatus('blocked')), A);
  stack.drop(A, 2);
  await stack.undo(async (_t, c) => entry(5, c, setStatus('blocked')));
  expect(stack.canUndo).toBe(false);
  stack.drop(A, 5);
  expect(stack.canRedo).toBe(false);
});

test('a failed undo leaves the redo stack intact', async () => {
  const onError = vi.fn();
  const stack = new UndoStack(onError);
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A); // A
  stack.push(entry(2, setStatus('done'), setStatus('blocked')), A); // B
  await stack.undo(async (_t, c) => entry(3, c, setStatus('done'))); // undo B ok
  await stack.undo(async () => {
    throw new Error('conflict');
  }); // undo A fails
  expect(onError).toHaveBeenCalledTimes(1);
  expect(stack.canRedo).toBe(true);
  const sent: AnyCommand[] = [];
  await stack.redo(async (_t, c) => {
    sent.push(c);
    return entry(4, c, setStatus('blocked'));
  });
  expect(sent).toEqual([setStatus('done')]);
});

test('push and drop during an in-flight undo are not lost', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('a'), setStatus('z')), A);
  stack.push(entry(2, setStatus('b'), setStatus('a')), A);
  stack.push(entry(3, setStatus('c'), setStatus('b')), A);
  let release: (e: ChangeEntry) => void = () => {};
  const flight = stack.undo(() => new Promise<ChangeEntry>((r) => (release = r))); // undoing 3
  stack.drop(A, 1);
  stack.push(entry(4, setStatus('d'), setStatus('c')), A);
  release(entry(5, setStatus('b'), setStatus('c')));
  await flight;
  // undos now hold 2 and 4 (1 was dropped); the new change cleared redo
  expect(stack.canRedo).toBe(false);
  const sent: AnyCommand[] = [];
  const send = async (_t: UndoTarget, c: AnyCommand) => {
    sent.push(c);
    return entry(10 + sent.length, c, null);
  };
  await stack.undo(send);
  await stack.undo(send);
  await stack.undo(send);
  expect(sent).toEqual([setStatus('c'), setStatus('a')]);
});

test('drop during an in-flight redo does not lose the redone entry', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('a'), setStatus('z')), A);
  stack.push(entry(2, setStatus('b'), setStatus('a')), A);
  await stack.undo(async (_t, c) => entry(3, c, setStatus('b'))); // 2 undone, redo holds it
  let release: (e: ChangeEntry) => void = () => {};
  const flight = stack.redo(() => new Promise<ChangeEntry>((r) => (release = r)));
  stack.drop(A, 99); // replaces the undo stack while the redo is in flight
  release(entry(4, setStatus('b'), setStatus('a')));
  await flight;
  expect(stack.canUndo).toBe(true);
  const sent: AnyCommand[] = [];
  await stack.undo(async (_t, c) => {
    sent.push(c);
    return entry(5, c, null);
  });
  expect(sent).toEqual([setStatus('a')]);
});

test('a refused undo (403) says so plainly, drops that step and carries on', async () => {
  const onError = vi.fn();
  const stack = new UndoStack(onError);
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  await stack.undo(async () => {
    throw new ApiError(403, 'a signed-in user joins a board by opening it');
  });
  expect(onError.mock.lastCall?.[0]).toBe("Can't undo: a signed-in user joins a board by opening it");
  expect(stack.canUndo).toBe(false);

  stack.push(entry(2, setStatus('done'), setStatus('blocked')), A);
  await stack.undo(async () => {
    throw new ApiError(403, 'your role does not allow this');
  });
  expect(onError.mock.lastCall?.[0]).toMatch(/^Can't undo: Your role has changed/);
  stack.push(entry(3, setStatus('done'), setStatus('blocked')), A);
  expect(stack.canUndo).toBe(true);
});

test('undo sends each item to its own target', async () => {
  const stack = new UndoStack();
  const canvas: UndoTarget = { kind: 'canvas' };
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  stack.push(
    {
      seq: 7,
      inverse: { type: 'canvas.unplaceBoard', boardId: 'a' },
    },
    canvas,
  );
  const sent: [UndoTarget, unknown][] = [];
  const send = async (target: UndoTarget, command: AnyCommand) => {
    sent.push([target, command]);
    return { seq: 100 + sent.length, command, inverse: null };
  };
  await stack.undo(send);
  expect(sent).toEqual([[canvas, { type: 'canvas.unplaceBoard', boardId: 'a' }]]);
  await stack.undo(send);
  expect(sent[1]).toEqual([A, setStatus('not-started')]);
});

test('drop only removes the step of its own target', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  stack.push(entry(1, setStatus('done'), setStatus('blocked')), { kind: 'board', boardId: 'b' });
  stack.drop({ kind: 'board', boardId: 'b' }, 1);
  const sent: UndoTarget[] = [];
  await stack.undo(async (t, c) => {
    sent.push(t);
    return entry(2, c, null);
  });
  expect(sent).toEqual([A]);
  expect(stack.canUndo).toBe(false);
});

test('peek tells where the next undo and redo go, and takes nothing', async () => {
  const stack = new UndoStack();
  const canvas: UndoTarget = { kind: 'canvas' };
  expect(stack.peek('undo')).toBeUndefined();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  stack.push(entry(2, setStatus('done'), setStatus('blocked')), canvas);
  expect(stack.peek('undo')).toEqual(canvas);
  expect(stack.peek('undo')).toEqual(canvas);
  await stack.undo(async (_t, c) => entry(3, c, setStatus('done')));
  expect(stack.peek('undo')).toEqual(A);
  expect(stack.peek('redo')).toEqual(canvas);
});

test('undo waits for my change still in flight, then undoes that one', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  // B is committed on the server, but its answer has not been handled yet.
  let answer!: () => void;
  const b = stack.track(
    new Promise<void>((resolve) => {
      answer = resolve;
    }).then(() => stack.push(entry(2, setStatus('done'), setStatus('blocked')), A)),
  );
  const sent: AnyCommand[] = [];
  const undone = stack.undo(async (_t, c) => {
    sent.push(c);
    return entry(3, c, setStatus('done'));
  });
  await Promise.resolve();
  expect(sent).toEqual([]); // nothing is decided while B is in flight
  answer();
  await b;
  await undone;
  expect(sent).toEqual([setStatus('blocked')]); // B's inverse, not A's
  expect(stack.canUndo).toBe(true); // A is still there
});

test('a failed send in flight does not hold undo back', async () => {
  const stack = new UndoStack();
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  let fail!: () => void;
  const b = stack.track(
    new Promise<void>((_resolve, reject) => {
      fail = () => reject(new Error('refused'));
    }),
  );
  const sent: AnyCommand[] = [];
  const undone = stack.undo(async (_t, c) => {
    sent.push(c);
    return entry(3, c, setStatus('blocked'));
  });
  fail();
  await expect(b).rejects.toThrow('refused');
  await undone;
  expect(sent).toEqual([setStatus('not-started')]);
});

test('a refused canvas redo tells its target, command and the server reason apart', async () => {
  const onError = vi.fn();
  const stack = new UndoStack(onError);
  const C: UndoTarget = { kind: 'canvas' };
  const back: CanvasCommand = { type: 'canvas.placeBoard', boardId: 'b', x: 0, y: 0, areaId: 'a' };
  stack.push({ seq: 1, inverse: { type: 'canvas.placeBoard', boardId: 'b', x: 900, y: 0, areaId: null } }, C);
  await stack.undo(async (_t, c) => ({ seq: 2, command: c, inverse: back }));
  await stack.redo(async () => {
    throw new Error('board "b" is not inside area "a"');
  });
  expect(onError).toHaveBeenCalledWith('Can\'t redo: board "b" is not inside area "a"', {
    verb: 'redo',
    target: C,
    command: back,
    reason: 'board "b" is not inside area "a"',
  });
});

test('refuse keeps the step on the stack, decided only once nothing is in flight', async () => {
  const stack = new UndoStack();
  const C: UndoTarget = { kind: 'canvas' };
  stack.push(entry(1, setStatus('blocked'), setStatus('not-started')), A);
  let answer!: () => void;
  stack.track(
    new Promise<void>((resolve) => {
      answer = resolve;
    }).then(() => stack.push({ seq: 1, inverse: { type: 'area.remove', areaId: 'x' } }, C)),
  );
  const seen: UndoTarget[] = [];
  const send = vi.fn();
  const undone = stack.undo(send, (t) => {
    seen.push(t);
    return t.kind === 'canvas';
  });
  answer();
  await undone;
  expect(seen).toEqual([C]); // the canvas step that arrived meanwhile, not board A's
  expect(send).not.toHaveBeenCalled();
  expect(stack.peek('undo')).toEqual(C);
});

test('refuse sees the command, so a walk can let link steps through', async () => {
  const stack = new UndoStack();
  const C: UndoTarget = { kind: 'canvas' };
  stack.push({ seq: 1, inverse: { type: 'link.remove', linkId: 'l', boardId: 'b' } }, C);
  const send = vi
    .fn()
    .mockResolvedValue({ seq: 2, command: { type: 'link.remove', linkId: 'l', boardId: 'b' }, inverse: null });
  await stack.undo(send, (_t, command) => command.type !== 'link.remove');
  expect(send).toHaveBeenCalledTimes(1);
});

test('a walk waits on board moves and area changes, not on link steps', () => {
  const C: UndoTarget = { kind: 'canvas' };
  expect(movesBoards(C, { type: 'canvas.placeBoard', boardId: 'b', x: 0, y: 0 })).toBe(true);
  expect(movesBoards(C, { type: 'area.remove', areaId: 'a' })).toBe(true);
  for (const command of [
    { type: 'link.remove', linkId: 'l', boardId: 'b' },
    { type: 'link.decide', linkId: 'l', state: 'pending' },
  ] as const)
    expect(movesBoards(C, command)).toBe(false);
});

// Characterisation (PR 10): a story map's release is an ordinary step. Its answer carries the inverse that undoes it
// across both boards, and the redo comes from the answer to that, so the stack needs nothing story map specific.
test('a release undoes with its unrelease on the story map and redoes with the release it names', async () => {
  const MAP: UndoTarget = { kind: 'board', boardId: 'map' };
  const stack = new UndoStack();
  stack.push(entry(7, { type: 'storyMap.release' }, { type: 'storyMap.unrelease', releaseSeq: 7 }), MAP);
  const send = vi.fn(async (_t: UndoTarget, c: AnyCommand) =>
    entry(
      8,
      c,
      c.type === 'storyMap.unrelease'
        ? { type: 'storyMap.release', cardIds: ['s1'] }
        : { type: 'storyMap.unrelease', releaseSeq: 9 },
    ),
  );
  await stack.undo(send);
  expect(send).toHaveBeenLastCalledWith(MAP, { type: 'storyMap.unrelease', releaseSeq: 7 }, { undo: true });
  await stack.redo(send);
  expect(send).toHaveBeenLastCalledWith(MAP, { type: 'storyMap.release', cardIds: ['s1'] }, { undo: true });
  expect(stack.peek('undo')).toEqual(MAP);
});

test('⌘Z after a send sends card.moveBack, and redo sends the move again', async () => {
  const BR: UndoTarget = { kind: 'board', boardId: 'br' };
  const places = [{ cardId: 's1', laneId: 'l1', zoneId: null, x: 10, y: 20 }];
  const stack = new UndoStack();
  stack.push(entry(7, { type: 'card.moveToBoard', to: 'main', places }, { type: 'card.moveBack', moveSeq: 7 }), BR);
  const send = vi.fn(async (_t: UndoTarget, c: AnyCommand) =>
    entry(8, c, c.type === 'card.moveBack' ? { type: 'card.moveToBoard', to: 'main', places } : null),
  );
  await stack.undo(send);
  expect(send).toHaveBeenLastCalledWith(BR, { type: 'card.moveBack', moveSeq: 7 }, { undo: true });
});

test("a refused unrelease is said with the server's words", async () => {
  const MAP: UndoTarget = { kind: 'board', boardId: 'map' };
  const onError = vi.fn();
  const stack = new UndoStack(onError);
  stack.push(entry(7, { type: 'storyMap.release' }, { type: 'storyMap.unrelease', releaseSeq: 7 }), MAP);
  await stack.undo(async () => {
    throw new ApiError(409, 'a released card changed on Delivery since the release');
  });
  expect(onError).toHaveBeenCalledWith(
    "Can't undo: a released card changed on Delivery since the release",
    expect.objectContaining({ verb: 'undo', target: MAP, status: 409 }),
  );
});

test('a refusal that already says it can’t undo is not prefixed twice', async () => {
  const onError = vi.fn();
  const stack = new UndoStack(onError);
  stack.push(entry(7, { type: 'card.toggleDone', cardId: 'c1' }, { type: 'card.moveBack', moveSeq: 7 }), A);
  await stack.undo(async () => {
    throw new ApiError(409, `Can't undo the move: "Card" changed on Delivery since`);
  });
  expect(onError.mock.lastCall?.[0]).toBe(`Can't undo the move: "Card" changed on Delivery since`);
});
