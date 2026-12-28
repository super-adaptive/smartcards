import { describe, expect, it } from 'vitest';
import { pinAfterJump, pinOneIn, shownLevel, shownLevelNumber } from './pin';

describe('the roll-up pin', () => {
  it('the pin overrides the zoom at every zoom', () => {
    expect(shownLevelNumber(2, 0, { kind: 'rollUp', depth: 1 }, false)).toBe(2);
    expect(shownLevelNumber(1, 0, { kind: 'boardTiles' }, false)).toBe(1);
    expect(shownLevelNumber(1, 1, { kind: 'boards' }, false)).toBe(0);
    expect(shownLevelNumber(1, 1, { kind: 'rollUp', depth: 1 }, true)).toBe(0);
    expect(shownLevelNumber(1, 1, null, true)).toBe(0);
  });

  it('a pin deeper than the canvas`s levels is capped at them; the pin itself is not changed', () => {
    const areas = { kind: 'rollUp', depth: 1 } as const;
    expect(shownLevelNumber(1, 0, areas, false)).toBe(1);
    expect(shownLevelNumber(1, 2, areas, false)).toBe(1);
    expect(shownLevelNumber(2, 0, areas, false)).toBe(2);
    expect(shownLevelNumber(1, 0, { kind: 'boardTiles' }, false)).toBe(1);
    expect(shownLevelNumber(0, 0, { kind: 'boardTiles' }, false)).toBe(0);
  });

  it('a stored depth from 1 up reads as the area level, depth 0 too', () => {
    expect(shownLevelNumber(2, 0, { kind: 'rollUp', depth: 3 }, false)).toBe(2);
    expect(shownLevelNumber(2, 0, { kind: 'rollUp', depth: 199 }, false)).toBe(2);
    expect(shownLevelNumber(2, 0, { kind: 'rollUp', depth: 0 }, false)).toBe(2);
  });

  it('without a pin the level is the zoom level`s, and a canvas without levels never has one', () => {
    expect(shownLevelNumber(1, 0, null, false)).toBe(0);
    expect(shownLevelNumber(1, 1, null, false)).toBe(1);
    expect(shownLevelNumber(2, 2, null, false)).toBe(2);
    expect(shownLevelNumber(1, 2, null, false)).toBe(1);
    expect(shownLevelNumber(0, 1, null, false)).toBe(0);
    expect(shownLevelNumber(0, 0, { kind: 'rollUp', depth: 1 }, false)).toBe(0);
  });

  it('a jump target under a pinned tile lifts the pin', () => {
    const pin = { kind: 'rollUp', depth: 1 } as const;
    const replaced = (id: string) => id === 'gone';
    expect(pinAfterJump(pin, { kind: 'board', id: 'gone' }, replaced)).toBeNull();
    expect(pinAfterJump(pin, { kind: 'lane', boardId: 'gone', laneId: 'l' }, replaced)).toBeNull();
    expect(pinAfterJump(pin, { kind: 'board', id: 'stays' }, replaced)).toBe(pin);
    expect(pinAfterJump(pin, { kind: 'lane', boardId: 'stays', laneId: 'l' }, replaced)).toBe(pin);
    expect(pinAfterJump(pin, { kind: 'viewport', x: 0, y: 0, zoom: 0.1 }, replaced)).toBe(pin);
    expect(pinAfterJump(pin, { kind: 'area', id: 'a' }, replaced)).toBe(pin);
    expect(pinAfterJump(null, { kind: 'board', id: 'gone' }, replaced)).toBeNull();
  });

  it('a pinned board-tile level is lifted the same way; a pinned Boards level never is', () => {
    const pin = { kind: 'boardTiles' } as const;
    const replaced = (id: string) => id === 'gone';
    expect(pinAfterJump(pin, { kind: 'board', id: 'gone' }, replaced)).toBeNull();
    expect(pinAfterJump(pin, { kind: 'lane', boardId: 'gone', laneId: 'l' }, replaced)).toBeNull();
    expect(pinAfterJump(pin, { kind: 'board', id: 'stays' }, replaced)).toBe(pin);
    const boards = { kind: 'boards' } as const;
    expect(pinAfterJump(boards, { kind: 'board', id: 'gone' }, () => true)).toBe(boards);
  });

  it('pinOneIn goes from the areas to board tiles to boards', () => {
    expect(pinOneIn({ kind: 'rollUp', depth: 1 })).toEqual({ kind: 'boardTiles' });
    expect(pinOneIn({ kind: 'boardTiles' })).toEqual({ kind: 'boards' });
    expect(pinOneIn({ kind: 'boards' })).toEqual({ kind: 'boards' });
    expect(pinOneIn(null)).toBeNull();
  });

  it('shownLevel is the pin when set, else boards at level 0, else the area level; saving writes depth 1', () => {
    expect(shownLevel({ kind: 'rollUp', depth: 1 }, 0)).toEqual({ kind: 'rollUp', depth: 1 });
    expect(shownLevel({ kind: 'rollUp', depth: 3 }, 0)).toEqual({ kind: 'rollUp', depth: 1 });
    expect(shownLevel({ kind: 'boards' }, 1)).toEqual({ kind: 'boards' });
    expect(shownLevel(null, 0)).toEqual({ kind: 'boards' });
    expect(shownLevel(null, 1)).toEqual({ kind: 'boardTiles' });
    expect(shownLevel(null, 2)).toEqual({ kind: 'rollUp', depth: 1 });
    expect(shownLevel({ kind: 'boardTiles' }, 2)).toEqual({ kind: 'boardTiles' });
  });
});
