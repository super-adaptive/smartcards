import { describe, expect, test } from 'vitest';
import { boardFrameSize } from '../layout';
import { BOARD_COMMAND_ACTIONS } from '../permissions';
import { cardFixture, makeBoard } from '../testing';
import type { BoardType } from './api';
import { STRIP, stripBoardType, stripRegistry } from './fixture';
import { mainBoardType } from './main';
import {
  BOARD_TYPE_ID,
  BUILT_IN_BOARD_TYPES,
  boardTypeOf,
  boardTypeRegistry,
  CLONE_HOST_COMMANDS,
  COMMAND_OWNER,
  crossBoard,
  frameSizeOf,
  REQUIRED_COMMANDS,
  stepTypes,
  typeAllows,
} from './registry';
import { storyMapBoardType } from './storyMap';

const ANY = mainBoardType.crossBoard;
const listing = (id: string, commands: BoardType['commands'], extra: Partial<BoardType> = {}): BoardType => ({
  ...stripBoardType,
  id,
  commands,
  ...extra,
});

describe('board type basics', () => {
  test('boardTypeOf reads a missing type as main', () => {
    expect(boardTypeOf(makeBoard())).toBe('main');
    expect(boardTypeOf({ type: STRIP })).toBe(STRIP);
  });

  test("COMMAND_OWNER names every command type; the seven storyMap.* are the story map's, the rest core", () => {
    expect(Object.keys(COMMAND_OWNER).sort()).toEqual(Object.keys(BOARD_COMMAND_ACTIONS).sort());
    for (const [command, owner] of Object.entries(COMMAND_OWNER)) {
      expect(owner, command).toBe(
        command.startsWith('storyMap.') ? 'story-map' : command.startsWith('brainstorm.') ? 'brainstorm' : 'core',
      );
    }
    expect(Object.keys(COMMAND_OWNER).filter((c) => c.startsWith('storyMap.'))).toHaveLength(7);
  });

  test("typeAllows: main allows every core command, a list only its own, and an unknown command type is not the type's to refuse", () => {
    for (const [t, owner] of Object.entries(COMMAND_OWNER))
      expect(typeAllows(mainBoardType, t), t).toBe(owner === 'core');
    expect(typeAllows(stripBoardType, 'card.move')).toBe(true);
    expect(typeAllows(stripBoardType, 'relation.add')).toBe(false);
    expect(typeAllows(stripBoardType, 'relation.reverse')).toBe(false);
    expect(typeAllows(mainBoardType, 'relation.reverse')).toBe(true);
    for (const unknown of ['foo.bar', '__proto__']) {
      expect(typeAllows(mainBoardType, unknown)).toBe(true);
      expect(typeAllows(stripBoardType, unknown)).toBe(true);
    }
  });

  test('stepTypes lists a command or each step of a batch, and survives malformed input', () => {
    expect(stepTypes(null)).toEqual([]);
    expect(stepTypes({ type: 'card.move', cardId: 'c', laneId: 'l', zoneId: null, x: 0, y: 0 })).toEqual(['card.move']);
    expect(
      stepTypes({
        type: 'batch',
        commands: [
          { type: 'lane.delete', laneId: 'l' },
          { type: 'batch', commands: [] },
        ],
      }),
    ).toEqual(['lane.delete']);
    expect(stepTypes({ type: 'batch', commands: 'x' } as never)).toEqual([]);
    expect(stepTypes({ type: 'batch', commands: [{}, null] } as never)).toEqual([]);
  });
});

describe('the registry', () => {
  test('the registry refuses a bad id, a duplicate, a missing main, a missing required command, an unknown or foreign command and a malformed consent', () => {
    expect(() => boardTypeRegistry(mainBoardType, listing('Bad', stripBoardType.commands))).toThrow(
      `board type "Bad": id must match ${BOARD_TYPE_ID}`,
    );
    expect(() => boardTypeRegistry(mainBoardType, mainBoardType)).toThrow('board type "main" is registered twice');
    expect(() => boardTypeRegistry(stripBoardType)).toThrow('a registry needs the "main" type');
    expect(() => boardTypeRegistry(mainBoardType, listing('x', ['batch', 'card.update', 'config.update']))).toThrow(
      'board type "x" must allow "board.addAdmin"',
    );
    const required = REQUIRED_COMMANDS;
    expect(() => boardTypeRegistry(mainBoardType, listing('x', [...required, 'nope' as never]))).toThrow(
      'board type "x" lists unknown command "nope"',
    );
    expect(() => boardTypeRegistry(mainBoardType, listing('x', [...required, '__proto__' as never]))).toThrow(
      'board type "x" lists unknown command "__proto__"',
    );
    expect(() =>
      boardTypeRegistry(mainBoardType, listing('x', required, { crossBoard: { ...ANY, linkTo: ['Bad'] } })),
    ).toThrow('board type "x": linkTo names "Bad", which is not a board type id');
  });

  test('a command owned by another type is refused on a type that lists it', () => {
    const table = COMMAND_OWNER as Record<string, string>;
    table['relation.add'] = 'story-map';
    try {
      expect(() => boardTypeRegistry(mainBoardType, listing('x', [...REQUIRED_COMMANDS, 'relation.add']))).toThrow(
        'board type "x" lists "relation.add", which belongs to "story-map"',
      );
      expect(typeAllows(mainBoardType, 'relation.add')).toBe(false);
    } finally {
      table['relation.add'] = 'core';
    }
  });

  test('the registry refuses core commands on any type other than main (fail closed)', () => {
    expect(() => boardTypeRegistry(mainBoardType, listing('x', 'core'))).toThrow(
      'board type "x" must list its commands: only "main" allows every core command',
    );
  });

  test('consents may name unregistered types', () => {
    expect(() =>
      boardTypeRegistry(
        mainBoardType,
        listing('x', stripBoardType.commands, { crossBoard: { ...ANY, cloneFrom: [], linkTo: ['later'] } }),
      ),
    ).not.toThrow();
  });

  test('test-strip registers next to main', () => {
    expect(stripRegistry.list().map((t) => t.id)).toEqual(['main', 'test-strip']);
    expect(BUILT_IN_BOARD_TYPES.list().map((t) => t.id)).toEqual(['main', 'story-map', 'brainstorm']);
  });
});

describe('frames and cross-board rules', () => {
  const stripBoard = () => {
    const b = makeBoard();
    b.type = STRIP;
    b.cards = ['a', 'b', 'c'].map((id) => cardFixture({ id }));
    return b;
  };

  test('frameSizeOf dispatches on the type and falls back to main', () => {
    const main = makeBoard();
    expect(frameSizeOf(main, new Set())).toEqual(boardFrameSize(main, new Set()));
    expect(frameSizeOf(stripBoard(), new Set(), stripRegistry)).toEqual({ width: 776, height: 344 });
    const unknown = makeBoard();
    unknown.type = 'nope';
    expect(frameSizeOf(unknown, new Set(), stripRegistry)).toEqual(boardFrameSize(unknown, new Set()));
    expect(frameSizeOf(unknown, new Set())).toEqual(boardFrameSize(unknown, new Set()));
  });

  test('crossBoard needs both consents', () => {
    for (const kind of ['clone', 'transfer', 'link'] as const)
      expect(crossBoard(stripRegistry, kind, 'main', 'main')).toBe(true);
    expect(crossBoard(stripRegistry, 'transfer', STRIP, 'main')).toBe(true);
    expect(crossBoard(stripRegistry, 'transfer', 'main', STRIP)).toBe(false);
    expect(crossBoard(stripRegistry, 'clone', STRIP, 'main')).toBe(false);
    expect(crossBoard(stripRegistry, 'link', STRIP, 'main')).toBe(true);
    expect(crossBoard(stripRegistry, 'link', 'main', STRIP)).toBe(true);
    expect(crossBoard(stripRegistry, 'link', 'main', 'nope')).toBe(false);
    expect(crossBoard(stripRegistry, 'link', 'nope', 'main')).toBe(false);
  });
});

describe('the clone rule', () => {
  const required = REQUIRED_COMMANDS;
  const takesClones = { crossBoard: { ...ANY, cloneFrom: ['main'] } };

  test('a type taking clones must allow what the store and undo need', () => {
    expect(CLONE_HOST_COMMANDS).toEqual([
      'clone.move',
      'clone.remove',
      'clone.restore',
      'clone.noted',
      'clone.repoint',
    ]);
    for (const missing of CLONE_HOST_COMMANDS) {
      const commands = [...required, ...CLONE_HOST_COMMANDS.filter((c) => c !== missing)];
      expect(() => boardTypeRegistry(mainBoardType, listing('x', commands, takesClones))).toThrow(
        `board type "x" takes clones, so it must allow "${missing}"`,
      );
    }
    // All four, without clone.add (clones only through its own flow), is accepted; so is a type that takes none.
    expect(() =>
      boardTypeRegistry(mainBoardType, listing('x', [...required, ...CLONE_HOST_COMMANDS], takesClones)),
    ).not.toThrow();
    expect(() => boardTypeRegistry(mainBoardType, listing('x', required))).not.toThrow();
  });

  test('main is unchanged by the clone rule', () => {
    expect(mainBoardType.commands).toBe('core');
    expect(mainBoardType.crossBoard.cloneFrom).toBe('any');
    expect(() => boardTypeRegistry(mainBoardType)).not.toThrow();
  });
});

describe('the story map in the registry', () => {
  const required = REQUIRED_COMMANDS;

  test('the registry holds the story map and refuses a type owning commands without apply, and apply on a type owning none', () => {
    expect(BUILT_IN_BOARD_TYPES.get('story-map')?.name).toBe('Story map');
    const table = COMMAND_OWNER as Record<string, string>;
    table['relation.add'] = 'x';
    try {
      expect(() => boardTypeRegistry(mainBoardType, listing('x', [...required, 'relation.add']))).toThrow(
        'board type "x" owns commands, so it must apply them',
      );
      const apply = () => {
        throw new Error('unused');
      };
      expect(() =>
        boardTypeRegistry(mainBoardType, listing('x', [...required, 'relation.add'], { apply })),
      ).not.toThrow();
    } finally {
      table['relation.add'] = 'core';
    }
    expect(() => boardTypeRegistry(mainBoardType, listing('x', required, { apply: () => ({}) as never }))).toThrow(
      'board type "x" applies commands but owns none',
    );
  });

  test('the story map takes clones and allows the host commands of PR 9', () => {
    const type = BUILT_IN_BOARD_TYPES.get('story-map')!;
    for (const command of CLONE_HOST_COMMANDS) expect(typeAllows(type, command), command).toBe(true);
    expect(typeAllows(type, 'clone.add')).toBe(false);
    expect(typeAllows(type, 'storyMap.place')).toBe(true);
    expect(typeAllows(type, 'relation.add')).toBe(false);
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'clone', 'main', 'story-map')).toBe(true);
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'transfer', 'story-map', 'main')).toBe(true);
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'clone', 'story-map', 'main')).toBe(false);
    expect(crossBoard(BUILT_IN_BOARD_TYPES, 'link', 'story-map', 'main')).toBe(false);
  });
});

test('typeAllows: main takes the cross-board move, a story map does not (and still moves cards within itself)', () => {
  expect(typeAllows(mainBoardType, 'card.moveToBoard')).toBe(true);
  expect(typeAllows(mainBoardType, 'card.moveBack')).toBe(true);
  expect(typeAllows(storyMapBoardType, 'card.moveToBoard')).toBe(false);
  expect(typeAllows(storyMapBoardType, 'card.moveBack')).toBe(false);
  expect(typeAllows(storyMapBoardType, 'card.move')).toBe(true);
  expect(typeAllows(storyMapBoardType, 'clone.repoint')).toBe(true);
});
