import { describe, expect, test, vi } from 'vitest';
import { applyCommand } from '../commands';
import { asPerson, cardFixture, ctx, makeBoard } from '../testing';
import type { Command } from '../types';
import type { BoardType } from './api';
import { packStrip, STRIP, stripBoardType, stripRegistry } from './fixture';
import { mainBoardType } from './main';
import { boardTypeRegistry, frameSizeOf } from './registry';

const strip = () => {
  const b = makeBoard();
  b.type = STRIP;
  b.zones = [];
  b.lanes = b.lanes.slice(0, 1);
  return b;
};

describe('test-strip', () => {
  test('packStrip moves cards to 20 + i × 220, 20 in x-then-id order', () => {
    const b = strip();
    b.cards = [
      cardFixture({ id: 'b', x: 500, y: 90 }),
      cardFixture({ id: 'a', x: 500, y: 0 }),
      cardFixture({ id: 'c', x: 10, y: 0 }),
    ];
    expect(packStrip(b)).toEqual([
      { type: 'card.move', cardId: 'c', laneId: 'lane-a', zoneId: 'must', x: 20, y: 20 },
      { type: 'card.move', cardId: 'a', laneId: 'lane-a', zoneId: 'must', x: 240, y: 20 },
      { type: 'card.move', cardId: 'b', laneId: 'lane-a', zoneId: 'must', x: 460, y: 20 },
    ]);
  });

  test('packStrip on a packed strip is empty', () => {
    const b = strip();
    b.cards = [cardFixture({ id: 'a', x: 20, y: 20 }), cardFixture({ id: 'b', x: 240, y: 20 })];
    expect(packStrip(b)).toEqual([]);
  });

  test('strip validate: at most one lane, no columns, no relations', () => {
    const b = strip();
    expect(stripBoardType.validate?.(b)).toEqual([]);
    b.lanes.push({ id: 'l2', title: 'Two', height: 240, valueCards: [] });
    expect(stripBoardType.validate?.(b)).toEqual(['a strip board has at most one lane']);
    b.lanes.pop();
    b.zones = [{ id: 'z', name: 'Z', x: 0, width: 900 }];
    expect(stripBoardType.validate?.(b)).toEqual(['a strip board has no columns']);
    b.zones = [];
    b.cards = [cardFixture({ id: 'a' }), cardFixture({ id: 'b' })];
    b.relations.push({ id: 'r1', typeId: 'blocks', from: 'a', to: 'b' });
    expect(stripBoardType.validate?.(b)).toEqual(['a strip board has no relations']);
  });

  test('strip validate refuses value-card links, which main guards in checkWrite', () => {
    const b = strip();
    b.cards = [cardFixture({ id: 'a', valueCardIds: ['ghost'] })];
    expect(stripBoardType.validate?.(b)).toEqual(['a strip board has no value cards']);
  });

  test("an empty strip's frame is 336 × 344", () => {
    expect(frameSizeOf(strip(), new Set(), stripRegistry)).toEqual({ width: 336, height: 344 });
  });
});

describe('a board type hook that throws', () => {
  const bad = (hooks: Partial<BoardType>) => {
    const type: BoardType = { ...stripBoardType, id: 'test-throws', ...hooks };
    const b = strip();
    b.type = 'test-throws';
    return { b, registry: boardTypeRegistry(mainBoardType, type) };
  };
  const update: Command = { type: 'config.update', patch: { title: 'x' } } as Command;
  const boom = () => {
    throw new TypeError('x is undefined');
  };

  test.each([
    ['validate', { validate: boom }],
    ['checkWrite', { checkWrite: boom }],
    ['settle', { settle: [boom] }],
  ] as const)('%s: names the type, not the sender', (_name, hooks) => {
    const { b, registry } = bad(hooks);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => applyCommand(b, update, { actor: asPerson, ...ctx(), boardTypes: registry, settle: true })).toThrow(
      'board type "test-throws" failed: x is undefined',
    );
    vi.restoreAllMocks();
  });
});
