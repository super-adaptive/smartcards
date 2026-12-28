// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AltDrag, dragCloneMarks, dragMode } from './dragMode';

describe('dragMode (M11)', () => {
  test('⌥ over another board that would take a clone clones', () => {
    expect(dragMode(true, 'b', 'a', true)).toBe('clone');
  });
  test('without ⌥, over the own board, over no board or a board that takes no clone it is a plain drag', () => {
    expect(dragMode(false, 'b', 'a', true)).toBe('plain');
    expect(dragMode(true, 'a', 'a', true)).toBe('plain');
    expect(dragMode(true, null, 'a', true)).toBe('plain');
    expect(dragMode(true, 'b', 'a', false)).toBe('plain');
  });
});

describe('AltDrag', () => {
  const drags: AltDrag[] = [];
  const start = (wouldCloneOn: (boardId: string) => boolean) => {
    const d = new AltDrag(wouldCloneOn);
    drags.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of drags.splice(0)) d.end();
  });
  const key = (type: 'keydown' | 'keyup') =>
    window.dispatchEvent(new KeyboardEvent(type, { key: 'Alt', altKey: type === 'keydown' }));

  test('the mark follows ⌥ pressed and released mid-drag, without a pointer move', () => {
    const d = start(() => true);
    d.move({ altKey: false }, ['a/c1', 'a/c2'], 'b', 'a');
    expect(d.mode()).toBe('plain');
    expect(dragCloneMarks.has('a/c1')).toBe(false);
    key('keydown');
    expect(d.mode()).toBe('clone');
    expect(dragCloneMarks.has('a/c1')).toBe(true);
    expect(dragCloneMarks.has('a/c2')).toBe(true);
    key('keyup');
    expect(d.mode()).toBe('plain');
    expect(dragCloneMarks.has('a/c1')).toBe(false);
  });

  test('⌥ read from the drag event marks at once; ending the drag clears the marks and stops listening', () => {
    const d = start(() => true);
    d.move({ altKey: true }, ['a/c1'], 'b', 'a');
    expect(dragCloneMarks.has('a/c1')).toBe(true);
    expect(d.end()).toBe('clone');
    expect(dragCloneMarks.has('a/c1')).toBe(false);
    key('keydown');
    expect(dragCloneMarks.has('a/c1')).toBe(false);
  });

  test('whether a board takes a clone is asked once per board the pointer enters, not on every move', () => {
    const wouldCloneOn = vi.fn((boardId: string) => boardId === 'b');
    const d = start(wouldCloneOn);
    d.move({ altKey: true }, ['a/c1'], 'b', 'a');
    d.move({ altKey: true }, ['a/c1'], 'b', 'a');
    expect(wouldCloneOn).toHaveBeenCalledTimes(1);
    d.move({ altKey: true }, ['a/c1'], 'c', 'a');
    expect(d.mode()).toBe('plain');
    d.move({ altKey: true }, ['a/c1'], 'a', 'a');
    expect(d.mode()).toBe('plain');
    expect(wouldCloneOn).toHaveBeenCalledTimes(2);
  });

  test('a card subscribed to its mark is told only when its own mark changes', () => {
    const d = start(() => true);
    const mine = vi.fn();
    const theirs = vi.fn();
    const offMine = dragCloneMarks.subscribe('a/c1', mine);
    const offTheirs = dragCloneMarks.subscribe('a/c9', theirs);
    d.move({ altKey: true }, ['a/c1'], 'b', 'a');
    d.move({ altKey: true }, ['a/c1'], 'b', 'a');
    expect(mine).toHaveBeenCalledTimes(1);
    expect(theirs).not.toHaveBeenCalled();
    offMine();
    offTheirs();
  });
});
