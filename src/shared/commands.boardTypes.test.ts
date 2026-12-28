import { describe, expect, test } from 'vitest';
import type { BoardType } from './boardTypes/api';
import { STRIP, stripBoardType, stripRegistry } from './boardTypes/fixture';
import { mainBoardType } from './boardTypes/main';
import { BUILT_IN_BOARD_TYPES, boardTypeRegistry } from './boardTypes/registry';
import { type ApplyContext, applyCommand } from './commands';
import { createBoard } from './defaults';
import { initStoryMap } from './storyMap';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';

const strip = (): Board => {
  const b = makeBoard();
  b.id = 'strip';
  b.type = STRIP;
  b.zones = [];
  b.lanes = [{ id: 'l1', title: 'One', height: 240, valueCards: [] }];
  return b;
};
const onStrip = (): ApplyContext => ({ actor: asPerson, ...ctx(), boardTypes: stripRegistry, settle: true });
const refusal = (board: Board, command: Command, c: ApplyContext): string => {
  try {
    applyCommand(board, command, c);
  } catch (e) {
    expect((e as { code?: string }).code).toBe('invalid');
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
};
const card = (laneId: string, x: number, title = 'C'): Command => ({
  type: 'card.create',
  card: { laneId, title, x, y: 0, zoneId: null },
});

describe('the apply asks the board type', () => {
  test("a command the type doesn't allow is refused with the board, type and command named", () => {
    const b = strip();
    const cmds: Command[] = [
      { type: 'relation.add', relation: { typeId: 'blocks', from: 'a', to: 'b' } },
      { type: 'zone.add', zone: { name: 'Z' } },
      { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } },
    ];
    for (const c of cmds) {
      expect(refusal(b, c, onStrip())).toBe(`board "strip" is a "test-strip" board, which does not allow "${c.type}"`);
    }
  });

  test("a batch step the type doesn't allow is refused the same way", () => {
    expect(
      refusal(
        strip(),
        { type: 'batch', commands: [card('l1', 500), { type: 'lane.reorder', laneIds: ['l1'] }] },
        onStrip(),
      ),
    ).toBe('board "strip" is a "test-strip" board, which does not allow "lane.reorder"');
  });

  test("an inverse the type doesn't allow is refused when the change is written", () => {
    const noLaneDelete: BoardType = {
      ...stripBoardType,
      commands: (stripBoardType.commands as string[]).filter((c) => c !== 'lane.delete') as BoardType['commands'],
    };
    const empty = strip();
    empty.lanes = []; // a second lane would be refused by validate before the inverse is looked at
    const c = { ...onStrip(), boardTypes: boardTypeRegistry(mainBoardType, noLaneDelete) };
    expect(refusal(empty, { type: 'lane.create', lane: { title: 'L' } }, c)).toBe(
      'board "strip" is a "test-strip" board, which could not log "lane.create": it does not allow "lane.delete"',
    );
  });

  test("a settle step the type doesn't allow is refused", () => {
    const reorders: BoardType = { ...stripBoardType, settle: [() => [{ type: 'lane.reorder', laneIds: ['l1'] }]] };
    const c = { ...onStrip(), boardTypes: boardTypeRegistry(mainBoardType, reorders) };
    expect(refusal(strip(), card('l1', 500), c)).toBe(
      'board "strip" is a "test-strip" board, which could not log "card.create": it does not allow "lane.reorder"',
    );
  });

  test('a strip board refuses a second lane and a column', () => {
    expect(refusal(strip(), { type: 'lane.create', lane: { title: 'Two' } }, onStrip())).toBe(
      'a strip board has at most one lane',
    );
    // zone.add is refused by the type first, so the column arrives through config.update
    expect(
      refusal(
        strip(),
        { type: 'config.update', patch: { zones: [{ id: 'z', name: 'Z', x: 0, width: 600 }] } },
        onStrip(),
      ),
    ).toBe('a strip board has no columns');
    // `relatedTo` only places a card next to others; a relation can arrive only through relation.add, refused above
    const placed = applyCommand(
      strip(),
      { type: 'card.create', card: { laneId: 'l1', title: 'C', relatedTo: ['x'] } },
      onStrip(),
    );
    expect(placed.board.relations).toEqual([]);
  });

  test('a strip board refuses value-card links arriving through card.update', () => {
    const b = strip();
    b.cards = [cardFixture({ id: 'c1', laneId: 'l1', zoneId: null, x: 20, y: 20 })];
    expect(refusal(b, { type: 'card.update', cardId: 'c1', patch: { valueCardIds: ['ghost'] } }, onStrip())).toContain(
      'a strip board has no value cards',
    );
  });

  test('a strip board packs its cards in one change and undo restores them', () => {
    const b = strip();
    const made = applyCommand(b, { type: 'batch', commands: [card('l1', 500, 'A'), card('l1', 600, 'B')] }, onStrip());
    const [a, c] = made.board.cards;
    expect([a!.x, c!.x]).toEqual([20, 240]);
    expect(made.board.cards.map((x) => x.y)).toEqual([20, 20]);

    const moved = applyCommand(
      made.board,
      { type: 'card.move', cardId: a!.id, laneId: 'l1', zoneId: null, x: 400, y: 0 },
      onStrip(),
    );
    expect(moved.board.cards.map((x) => [x.id, x.x])).toEqual([
      [a!.id, 240],
      [c!.id, 20],
    ]);

    const undoMove = applyCommand(moved.board, moved.inverse!, onStrip());
    expect(undoMove.board.cards).toEqual(made.board.cards);
    const undoMake = applyCommand(made.board, made.inverse!, onStrip());
    expect(undoMake.board.cards).toEqual([]);
  });

  test('no type check on replay', () => {
    const b = strip();
    b.cards = [
      cardFixture({ id: 'a', laneId: 'l1', zoneId: null }),
      cardFixture({ id: 'b', laneId: 'l1', zoneId: null }),
    ];
    const replayCtx: ApplyContext = { actor: asPerson, ...ctx() };
    const r = applyCommand(
      b,
      { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' } },
      replayCtx,
    );
    expect(r.board.relations).toHaveLength(1);
  });

  test("an unknown command type keeps the apply's own refusal", () => {
    const c: ApplyContext = { actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true };
    expect(refusal(makeBoard(), { type: 'foo.bar' } as unknown as Command, c)).toBe(
      'malformed command: unknown type "foo.bar"',
    );
  });

  test("a malformed batch keeps main's own refusal", () => {
    const c: ApplyContext = { actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true };
    for (const commands of ['x', []]) {
      expect(refusal(makeBoard(), { type: 'batch', commands } as unknown as Command, c)).toBe(
        'batch must contain at least one command',
      );
    }
  });

  test("a board of a type the registry doesn't know is refused", () => {
    const b = makeBoard();
    b.type = 'nope';
    const c: ApplyContext = { actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true };
    expect(refusal(b, card('lane-a', 0), c)).toBe(`board "b1" is of type "nope", which this server does not know`);
  });
});

/** Characterisation: main through the registry is main without it. */
describe('main through the registry', () => {
  const seeded = (): Board => {
    const b = makeBoard();
    b.lanes[0]!.valueCards = [{ id: 'v1', title: 'Goal', target: null, achieved: null }];
    b.cards = [
      cardFixture({ id: 'c1', laneId: 'lane-a', valueCardIds: ['v1'], x: 10, y: 10 }),
      cardFixture({ id: 'c2', laneId: 'lane-a', valueCardIds: ['v1'], x: 300, y: 10 }),
      cardFixture({ id: 'c3', laneId: 'lane-b', x: 10, y: 10 }),
    ];
    return b;
  };
  const corpus: Command[] = [
    card('lane-a', 700, 'New'),
    { type: 'card.update', cardId: 'c3', patch: { title: 'Renamed' } },
    { type: 'card.update', cardId: 'c3', patch: { valueCardIds: ['v1'] } },
    { type: 'card.update', cardId: 'c1', patch: { valueCardIds: ['ghost'] } },
    { type: 'card.setStatus', cardId: 'c1', statusId: 'done' },
    { type: 'card.toggleDone', cardId: 'c2' },
    { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 400, y: 20 },
    { type: 'card.delete', cardId: 'c1' },
    { type: 'lane.create', lane: { title: 'Third' } },
    { type: 'lane.reorder', laneIds: ['lane-b', 'lane-a'] },
    { type: 'lane.delete', laneId: 'lane-b' },
    { type: 'valueCard.add', laneId: 'lane-b', valueCard: { title: 'Another' } },
    { type: 'valueCard.setAchieved', laneId: 'lane-a', valueCardId: 'v1', achieved: true },
    { type: 'valueCard.remove', laneId: 'lane-a', valueCardId: 'v1' },
    { type: 'zone.add', zone: { name: 'Later' } },
    { type: 'zone.move', zoneId: 'nice', step: -1 },
    { type: 'config.update', patch: { title: 'Retitled' } },
    { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' },
    { type: 'checkIn.end' },
    {
      type: 'batch',
      commands: [
        { type: 'card.setStatus', cardId: 'c1', statusId: 'done' },
        { type: 'card.setStatus', cardId: 'c2', statusId: 'done' },
      ],
    },
    { type: 'batch', commands: [{ type: 'card.move', cardId: 'c2', laneId: 'lane-b', zoneId: 'must', x: 0, y: 0 }] },
  ];

  test('gives the same board, resolved change, inverse and card ids', () => {
    let compared = 0;
    for (const command of corpus) {
      const run = (extra: Partial<ApplyContext>) => {
        try {
          return applyCommand(seeded(), command, { actor: asPerson, ...ctx(), settle: true, ...extra });
        } catch (e) {
          return { error: (e as Error).message };
        }
      };
      expect(run({ boardTypes: BUILT_IN_BOARD_TYPES }), command.type).toEqual(run({}));
      compared++;
    }
    expect(compared).toBe(corpus.length);
  });

  test('the corpus reaches the settle pass: a goal is achieved and a link dropped', () => {
    const base = { actor: asPerson, ...ctx(), settle: true, boardTypes: BUILT_IN_BOARD_TYPES };
    const b = seeded();
    b.cards[1]!.statusId = 'done';
    const achieved = applyCommand(b, { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, base);
    expect(achieved.board.lanes[0]!.valueCards[0]!.achieved).toBeTruthy();
    const dropped = applyCommand(
      seeded(),
      { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 400, y: 20 },
      base,
    );
    expect(dropped.board.cards.find((c) => c.id === 'c1')!.valueCardIds).toEqual([]);
  });
});

describe('story map commands and main', () => {
  const mainBoard = (): Board => {
    const b = makeBoard();
    b.cards = [cardFixture({ id: 'c1', laneId: 'lane-a', x: 10, y: 10 })];
    return b;
  };
  const newWrite = (): ApplyContext => ({ actor: asPerson, ...ctx(), settle: true, boardTypes: BUILT_IN_BOARD_TYPES });

  test("main refuses storyMap commands with PR 7's message", () => {
    expect(refusal(mainBoard(), { type: 'storyMap.setSlice', slice: 1 }, newWrite())).toBe(
      'board "b1" is a "main" board, which does not allow "storyMap.setSlice"',
    );
    expect(
      refusal(mainBoard(), { type: 'batch', commands: [{ type: 'storyMap.setSlice', slice: 1 }] }, newWrite()),
    ).toBe('board "b1" is a "main" board, which does not allow "storyMap.setSlice"');
  });

  test('replay applies storyMap commands without boardTypes', () => {
    const made = initStoryMap(createBoard('map', 'Map'), { linked: mainBoard() });
    if (Array.isArray(made)) throw new Error(made.join('; '));
    made.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
    const write = (b: Board, command: Command) =>
      applyCommand(b, command, { ...newWrite(), linkedLanes: () => ['lane-a'] });
    const column = write(made, { type: 'storyMap.addColumn', column: { id: 'a', name: 'A' }, laneId: 'lane-a' });
    const story = write(column.board, {
      type: 'storyMap.add',
      card: { id: 's1', title: 'S1' },
      zoneId: 'a',
      slot: 0,
    });
    const placed = write(story.board, { type: 'storyMap.place', itemId: 's1', zoneId: 'a', slot: 2 });
    // Mutation check: dispatching through ctx.boardTypes makes this throw `unknown type` (no registry on replay).
    const replayCtx = (): ApplyContext => ({ actor: asPerson, ...ctx() });
    let board = made;
    for (const done of [column, story, placed]) board = applyCommand(board, done.resolved, replayCtx()).board;
    expect(board).toEqual(placed.board);
  });

  test("main's answers are unchanged with the story map registered", () => {
    const corpus: Command[] = [
      card('lane-a', 700, 'New'),
      { type: 'card.setStatus', cardId: 'c1', statusId: 'done' },
      { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 400, y: 20 },
      { type: 'lane.create', lane: { title: 'Third' } },
      { type: 'zone.add', zone: { name: 'Later' } },
      { type: 'config.update', patch: { title: 'Retitled' } },
      { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' }, id: 'ci1' },
      { type: 'batch', commands: [{ type: 'card.setStatus', cardId: 'c1', statusId: 'done' }] },
    ];
    for (const command of corpus) {
      const run = (extra: Partial<ApplyContext>) => {
        try {
          return applyCommand(mainBoard(), command, { actor: asPerson, ...ctx(), settle: true, ...extra });
        } catch (e) {
          return { error: (e as Error).message };
        }
      };
      expect(run({ boardTypes: BUILT_IN_BOARD_TYPES }), command.type).toEqual(run({}));
    }
  });
});
