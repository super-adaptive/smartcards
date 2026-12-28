import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { fixtureType, registryOf } from './cardTypes/fixture';
import { clonesOf } from './clones';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { createBoard } from './defaults';
import { CARD_H, CARD_W, DEFAULT_LANE_H, GAP } from './layout';
import type { CanvasLink } from './links';
import { PITCH_X, placeCard } from './placement';
import {
  initStoryMap,
  itemsOf,
  MAX_SLOTS,
  placeItem,
  SLOT_PITCH,
  STORY_COLUMN_W,
  STORY_MAP_TYPE,
  slotErrors,
  slotX,
  slotY,
  storyMapOf,
  vetoLinkedLaneDelete,
} from './storyMap';
import { mapCardTo, planRelease, planUnrelease, releaseSpots } from './storyMapRelease';
import { asAgentSelf, asPerson, cardFixture, ctx } from './testing';
import type { Board, Card, ChangeEntry, Command, Id } from './types';
import { validateBoard } from './validate';

const STAMP = { by: asPerson, at: '2026-10-28T20:00:00.000Z' };

const mainBoard = (): Board => {
  const b = createBoard('main', 'Main');
  b.lanes = [
    { id: 'l1', title: 'Lane 1', height: 240, valueCards: [] },
    { id: 'l2', title: 'Lane 2', height: 240, valueCards: [] },
  ];
  b.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
  return b;
};

/** An empty story map for `main`, with the actor on its roster (the store does that when a person first writes). */
const emptyMap = (): Board => {
  const made = initStoryMap(createBoard('map', 'Map'), { linked: mainBoard() });
  if (Array.isArray(made)) throw new Error(made.join('; '));
  made.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
  return made;
};

/** A new write, as the store applies it, with the main board's lanes answering for `linkedLanes`. */
const write = (over: Partial<ApplyContext> = {}): ApplyContext => ({
  actor: asPerson,
  ...ctx(),
  boardTypes: BUILT_IN_BOARD_TYPES,
  linkedLanes: () => ['l1', 'l2'],
  ...over,
});
const replay = (): ApplyContext => ({ actor: asPerson, ...ctx() });

const run = (board: Board, cmd: Command, over: Partial<ApplyContext> = {}) => applyCommand(board, cmd, write(over));
const applied = (board: Board, cmd: Command, over: Partial<ApplyContext> = {}) => run(board, cmd, over).board;
const refusal = (board: Board, cmd: Command, over: Partial<ApplyContext> = {}) => {
  try {
    run(board, cmd, over);
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a refusal');
};

const addColumn = (id: string, laneId = 'l1', index?: number, width?: number): Command => ({
  type: 'storyMap.addColumn',
  column: { id, name: `Column ${id}`, ...(width ? { width } : {}) },
  laneId,
  ...(index === undefined ? {} : { index }),
});
const withColumns = (...ids: string[]): Board => ids.reduce((b, id) => applied(b, addColumn(id)), emptyMap());
const addStory = (id: string, zoneId: string, slot: number): Command => ({
  type: 'storyMap.add',
  card: { id, title: `Story ${id}` },
  zoneId,
  slot,
});
const place = (itemId: string, zoneId: string, slot: number): Command => ({
  type: 'storyMap.place',
  itemId,
  zoneId,
  slot,
});
/** Stories placed straight on slots (the way a store seeded them), in `zoneId`. */
const withStories = (board: Board, zoneId: string, slots: Record<string, number>): Board => {
  const b = structuredClone(board);
  const zone = b.zones.find((z) => z.id === zoneId)!;
  for (const [id, slot] of Object.entries(slots)) {
    b.cards.push(cardFixture({ id, laneId: b.lanes[0]!.id, zoneId, x: zone.x + GAP, y: slotY(slot), title: id }));
  }
  const lowest = Math.max(...Object.values(slots));
  b.lanes[0]!.height = Math.max(b.lanes[0]!.height, GAP + (lowest + 2) * SLOT_PITCH);
  return b;
};
const slotsIn = (board: Board, zoneId: string): Record<string, number> =>
  Object.fromEntries(
    itemsOf(board)
      .filter((i) => i.zoneId === zoneId)
      .map((i) => [i.id, i.slot]),
  );

describe('initStoryMap', () => {
  test('initStoryMap makes one lane, no columns, the main board vocabulary and slice 0', () => {
    const main = mainBoard();
    main.statuses = [
      ...main.statuses,
      { id: 'refined', name: 'Refined', color: '#112233', badge: 'R', key: '6', role: 'open' },
    ];
    main.fields = [{ id: 'f-size', name: 'Size', kind: 'text' }];
    main.agents = [{ id: 'a-bot', name: 'bot' }];
    const made = initStoryMap(createBoard('map', 'Map'), { linked: main });
    if (Array.isArray(made)) throw new Error(made.join('; '));
    expect(made.type).toBe(STORY_MAP_TYPE);
    expect(made.lanes).toEqual([
      { id: expect.any(String), title: 'Story map', height: DEFAULT_LANE_H, valueCards: [] },
    ]);
    expect(made.zones).toEqual([]);
    expect(made.statuses).toEqual(main.statuses);
    expect(made.doneStatusId).toBe(main.doneStatusId);
    expect(made.types).toEqual(main.types);
    expect(made.fields).toEqual(main.fields);
    expect(made.people).toEqual([]);
    expect(made.agents).toEqual([]);
    expect(storyMapOf(made)).toEqual({ mainBoardId: 'main', columns: {}, slice: 0 });
    expect(validateBoard(made)).toEqual([]);
    expect(slotErrors(made)).toEqual([]);
    // A copy: editing the story map's vocabulary never edits the main board's.
    made.statuses[0]!.name = 'Changed';
    expect(main.statuses[0]!.name).not.toBe('Changed');
  });

  test('a missing or non-main linked board refuses the creation', () => {
    expect(initStoryMap(createBoard('map', 'Map'), { linked: null })).toEqual([
      'a story map needs a main board to feed',
    ]);
    const other = mainBoard();
    other.type = 'story-map';
    expect(initStoryMap(createBoard('map', 'Map'), { linked: other })).toEqual([
      'a story map feeds a main board, not a "story-map" board',
    ]);
  });
});

describe('story map columns', () => {
  test('storyMap.addColumn links a column to a main board lane', () => {
    const one = run(emptyMap(), addColumn('a', 'l1'));
    expect(one.board.zones).toEqual([{ id: 'a', name: 'Column a', x: 0, width: STORY_COLUMN_W }]);
    expect(storyMapOf(one.board)!.columns).toEqual({ a: 'l1' });
    expect(one.resolved).toMatchObject({
      type: 'storyMap.addColumn',
      laneId: 'l1',
      index: 0,
      column: { id: 'a', x: 0, width: STORY_COLUMN_W },
    });
    // Two columns may feed one lane; a second lands at the end, a third at an index shifts the ones to its right.
    const two = applied(applied(emptyMap(), addColumn('a', 'l1')), addColumn('b', 'l1', undefined, 300));
    expect(two.zones.map((z) => [z.id, z.x, z.width])).toEqual([
      ['a', 0, STORY_COLUMN_W],
      ['b', STORY_COLUMN_W, 300],
    ]);
    expect(storyMapOf(two)!.columns).toEqual({ a: 'l1', b: 'l1' });
    const inserted = applied(withStories(two, 'b', { s1: 0 }), addColumn('c', 'l2', 1));
    expect(inserted.zones.map((z) => [z.id, z.x])).toEqual([
      ['a', 0],
      ['c', STORY_COLUMN_W],
      ['b', 2 * STORY_COLUMN_W],
    ]);
    // The items of the shifted column went with it.
    expect(inserted.cards[0]!.x).toBe(2 * STORY_COLUMN_W + GAP);
    expect(validateBoard(inserted)).toEqual([]);
  });

  test('storyMap.addColumn is refused for a lane the main board does not have, an unchecked write, a taken id and a bad look', () => {
    const b = withColumns('a');
    expect(refusal(b, addColumn('b', 'nope'))).toEqual({
      code: 'not_found',
      message: 'lane "nope" is not on board "main"',
    });
    // Mutation check: dropping the guard lets an unchecked write through.
    expect(refusal(b, addColumn('b'), { linkedLanes: undefined })).toEqual({
      code: 'invalid',
      message: "story map columns can't be checked here",
    });
    expect(refusal(b, addColumn('b'), { linkedLanes: () => null }).code).toBe('not_found');
    expect(refusal(b, addColumn('a'))).toEqual({ code: 'conflict', message: 'column "a" already exists' });
    expect(
      refusal(b, { type: 'storyMap.addColumn', column: { id: 'b', name: 'B', icon: 'Nope' }, laneId: 'l1' }).message,
    ).toContain('unknown icon "Nope"');
    expect(refusal(b, addColumn('b', 'l1', 7)).code).toBe('invalid');
    expect(refusal(b, addColumn('b', 'l1', undefined, 100)).message).toContain('must be at least');
  });

  test('replay takes the logged addColumn as it is: no board types, no linked lanes', () => {
    const start = emptyMap();
    const { resolved, board } = run(start, addColumn('a', 'l1'));
    expect(applyCommand(start, resolved, replay()).board).toEqual(board);
  });

  test('storyMap.addColumn never stretches a first column', () => {
    const first = applied(emptyMap(), addColumn('a'));
    // Mutation check: calling appendColumn would make the first column the content width (1,400).
    expect(first.zones[0]).toMatchObject({ x: 0, width: STORY_COLUMN_W });
    const second = applied(first, addColumn('b'));
    expect(second.zones[1]).toMatchObject({ x: STORY_COLUMN_W, width: STORY_COLUMN_W });
  });

  test('storyMap.removeColumn removes an empty column and refuses one with cards', () => {
    const three = withColumns('a', 'b', 'c');
    const full = withStories(three, 'b', { s1: 0, s2: 1 });
    expect(refusal(full, { type: 'storyMap.removeColumn', zoneId: 'b' })).toEqual({
      code: 'conflict',
      message: 'column "Column b" still holds 2 cards',
    });
    expect(refusal(three, { type: 'storyMap.removeColumn', zoneId: 'nope' }).code).toBe('not_found');

    // Items of the columns to its right are packed left with them.
    const start = withStories(three, 'c', { s1: 0, s2: 3 });
    const { board, resolved } = run(start, { type: 'storyMap.removeColumn', zoneId: 'b' });
    expect(board.zones.map((z) => [z.id, z.x])).toEqual([
      ['a', 0],
      ['c', STORY_COLUMN_W],
    ]);
    expect(storyMapOf(board)!.columns).toEqual({ a: 'l1', c: 'l1' });
    expect(board.cards.map((c) => c.x)).toEqual([STORY_COLUMN_W + GAP, STORY_COLUMN_W + GAP]);
    expect(resolved).toMatchObject({
      type: 'storyMap.removeColumn',
      zoneId: 'b',
      moves: [{ zoneId: 'c', x: STORY_COLUMN_W }],
    });
    expect(validateBoard(board)).toEqual([]);
  });
});

describe('insert and push', () => {
  const board = () => withStories(withColumns('a', 'b'), 'a', { s0: 0, s1: 1, s2: 2, s4: 4 });

  test('insert and push moves the run down to the first empty slot', () => {
    const { board: b, resolved } = run(board(), addStory('n', 'a', 1));
    expect(slotsIn(b, 'a')).toEqual({ s0: 0, n: 1, s1: 2, s2: 3, s4: 4 });
    // Mutation check: pushing every item at or below the slot (not only the run) would move s4 and list it.
    const moves = (resolved as Extract<Command, { type: 'storyMap.add' }>).moves!;
    expect(moves.map((m) => m.id).sort()).toEqual(['n', 's1', 's2']);
    expect(moves.find((m) => m.id === 'n')).toEqual({ id: 'n', from: null, to: { zoneId: 'a', slot: 1 } });
    expect(moves.find((m) => m.id === 's1')).toEqual({
      id: 's1',
      from: { zoneId: 'a', slot: 1 },
      to: { zoneId: 'a', slot: 2 },
    });
    expect(validateBoard(b)).toEqual([]);
  });

  test('an empty slot takes the item without pushing', () => {
    const b = applied(board(), place('s4', 'b', 0));
    expect(slotsIn(b, 'a')).toEqual({ s0: 0, s1: 1, s2: 2 });
    expect(slotsIn(b, 'b')).toEqual({ s4: 0 });
    const x = b.cards.find((c) => c.id === 's4')!;
    expect(x.zoneId).toBe('b');
    expect(x.x).toBe(slotX(b, 'b'));
  });

  test('moving an item down within its own column frees its old slot first', () => {
    const b = applied(board(), place('s0', 'a', 2));
    expect(slotsIn(b, 'a')).toEqual({ s1: 1, s0: 2, s2: 3, s4: 4 });
  });

  test('the lane grows to two rows below the lowest item and never shrinks', () => {
    const empty = withColumns('a');
    const grown = applied(empty, addStory('n', 'a', 5));
    expect(grown.lanes[0]!.height).toBe(GAP + 7 * SLOT_PITCH);
    const back = applied(grown, place('n', 'a', 0));
    expect(back.lanes[0]!.height).toBe(GAP + 7 * SLOT_PITCH);
    const small = applied(empty, addStory('n', 'a', 0));
    expect(small.lanes[0]!.height).toBe(GAP + 2 * SLOT_PITCH);
  });

  test('storyMap.add creates a card in a slot, with the refusals of card.create', () => {
    const { board: b, resolved } = run(withColumns('a'), {
      type: 'storyMap.add',
      card: { id: 'n', title: 'New one', description: 'why' },
      zoneId: 'a',
      slot: 0,
    });
    const made = b.cards[0]!;
    expect(made).toMatchObject({ id: 'n', title: 'New one', description: 'why', laneId: b.lanes[0]!.id, zoneId: 'a' });
    expect([made.x, made.y]).toEqual([slotX(b, 'a'), slotY(0)]);
    expect(resolved).toMatchObject({ type: 'storyMap.add', zoneId: 'a', slot: 0, card: { id: 'n' } });
    expect(
      refusal(withColumns('a'), {
        type: 'storyMap.add',
        card: { id: 'n', title: 'T', statusId: 'nope' },
        zoneId: 'a',
        slot: 0,
      }).code,
    ).toBe('invalid');
    expect(refusal(b, addStory('n', 'a', 1)).code).toBe('conflict');
    expect(refusal(b, addStory('m', 'nope', 0)).code).toBe('not_found');
    for (const slot of [-1, 1.5, MAX_SLOTS, '3' as never]) {
      expect(refusal(b, addStory('m', 'a', slot)).message).toBe('slot must be an integer from 0 to 499');
    }
  });

  test('a released clone can be pushed like a card', () => {
    const b = withStories(withColumns('a'), 'a', { s0: 0 });
    b.clones = [
      {
        id: 'k1',
        of: { boardId: 'main', cardId: 'm1' },
        laneId: b.lanes[0]!.id,
        zoneId: 'a',
        x: slotX(b, 'a'),
        y: slotY(1),
        createdBy: STAMP,
      },
    ];
    const next = applied(b, place('s0', 'a', 1));
    expect(slotsIn(next, 'a')).toEqual({ k1: 2, s0: 1 });
    expect(next.clones![0]!.y).toBe(slotY(2));
    expect(itemsOf(next).find((i) => i.id === 'k1')!.released).toBe(true);
  });

  test('a full column refuses the push', () => {
    const slots = Object.fromEntries(Array.from({ length: MAX_SLOTS }, (_, i) => [`s${i}`, i]));
    const full = withStories(withColumns('a'), 'a', slots);
    expect(refusal(full, addStory('n', 'a', 0))).toEqual({ code: 'invalid', message: 'column "Column a" is full' });
  });

  test('placeItem on a parked item reports where it went', () => {
    const b = withStories(withColumns('a'), 'a', { s0: 0 });
    const plan = placeItem(b, 's0', 'a', 1, { error: (code, message) => new CommandError(code, message) });
    expect(plan.moves).toEqual([{ id: 's0', from: { zoneId: 'a', slot: 0 }, to: { zoneId: 'a', slot: 1 } }]);
    expect(slotsIn(b, 'a')).toEqual({ s0: 1 });
  });
});

describe('storyMap.setSlice', () => {
  test('sets the line and refuses what is not a slot count', () => {
    const { board, inverse } = run(emptyMap(), { type: 'storyMap.setSlice', slice: 3 });
    expect(storyMapOf(board)!.slice).toBe(3);
    expect(inverse).toEqual({ type: 'storyMap.setSlice', slice: 0 });
    for (const slice of [-1, 1.5, MAX_SLOTS + 1, 'x' as never]) {
      expect(refusal(emptyMap(), { type: 'storyMap.setSlice', slice }).code).toBe('invalid');
    }
    expect(storyMapOf(applied(emptyMap(), { type: 'storyMap.setSlice', slice: MAX_SLOTS }))!.slice).toBe(MAX_SLOTS);
  });
});

describe('story map inverses', () => {
  const roundTrip = (start: Board, cmd: Command) => {
    const done = run(start, cmd);
    expect(done.inverse).not.toBeNull();
    const undone = run(done.board, done.inverse!);
    expect(undone.board).toEqual(start);
    return done;
  };

  test('inverses undo exactly', () => {
    const start = withStories(withColumns('a', 'b', 'c'), 'a', { s0: 0, s1: 1, s2: 2, s4: 4 });
    roundTrip(start, addStory('n', 'a', 1));
    // A place with a push and a lane growth.
    const tall = withStories(withColumns('a', 'b'), 'a', { s0: 0, s1: 1 });
    tall.lanes[0]!.height = GAP + 3 * SLOT_PITCH;
    const placed = roundTrip(tall, place('s0', 'b', 5));
    expect(placed.board.lanes[0]!.height).toBeGreaterThan(tall.lanes[0]!.height);
    roundTrip(withStories(withColumns('a', 'b'), 'a', { s0: 0, s1: 1, s2: 2 }), place('s2', 'a', 0));
    roundTrip(emptyMap(), { type: 'storyMap.setSlice', slice: 4 });
    roundTrip(withColumns('a', 'b'), addColumn('c', 'l2'));
    roundTrip(withStories(withColumns('a', 'b'), 'b', { s1: 0 }), addColumn('c', 'l2', 1));
    // removeColumn of a middle column with items to its right: the packing is undone too.
    const packed = withStories(withColumns('a', 'b', 'c'), 'c', { s1: 0, s2: 2 });
    storyMapOf(packed)!.columns.b = 'l2';
    const removed = roundTrip(packed, { type: 'storyMap.removeColumn', zoneId: 'b' });
    expect(removed.board.zones.map((z) => z.id)).toEqual(['a', 'c']);
  });

  test("storyMap.add's inverse puts the lane height back", () => {
    const start = withColumns('a');
    const done = roundTrip(start, addStory('n', 'a', 5));
    // Mutation check: leaving laneHeightBack out of addStory leaves the grown lane behind.
    expect(done.board.lanes[0]!.height).toBeGreaterThan(start.lanes[0]!.height);
  });

  describe('a selection (a batch of steps whose inverses are batches)', () => {
    /** Undo, then redo (the undo's own inverse), the way the client's undo stack does. */
    const undoRedo = (start: Board, steps: Command[]) => {
      const done = run(start, { type: 'batch', commands: steps });
      const undone = run(done.board, done.inverse!);
      expect(undone.board).toEqual(start);
      const redone = run(undone.board, undone.inverse!);
      expect(redone.board).toEqual(done.board);
      // The inverse is one flat batch: each step's own inverse, the steps last to first.
      const own = steps.reduce<{ board: Board; inverses: Command[][] }>(
        (acc, step) => {
          const r = run(acc.board, step);
          const inv = r.inverse!;
          return { board: r.board, inverses: [...acc.inverses, inv.type === 'batch' ? inv.commands : [inv]] };
        },
        { board: start, inverses: [] },
      );
      expect(done.inverse).toEqual({ type: 'batch', commands: own.inverses.reverse().flat() });
    };

    // Mutation check: without the flatten in the core batch, the inverse nests and is refused as a nested batch.
    test('two storyMap.place in one batch undo exactly and redo', () => {
      const start = withStories(withColumns('a', 'b'), 'a', { s0: 0, s1: 1, s2: 2 });
      undoRedo(start, [place('s0', 'b', 3), place('s1', 'b', 4)]);
      // A push inside the selection: the second step pushes the first one's card down.
      undoRedo(start, [place('s2', 'b', 0), place('s1', 'b', 0)]);
    });

    test('two storyMap.add in one batch undo exactly and redo', () => {
      const start = withStories(withColumns('a'), 'a', { s0: 0, s1: 1 });
      undoRedo(start, [addStory('n1', 'a', 1), addStory('n2', 'a', 6)]);
    });
  });

  test("a place onto the item's own slot changes nothing and has no inverse, so no undo entry exists for it", () => {
    const start = withStories(withColumns('a'), 'a', { s0: 0, s1: 1 });
    const done = run(start, place('s1', 'a', 1));
    expect(done.board).toEqual(start);
    expect((done.resolved as { moves: unknown[] }).moves).toEqual([]);
    // The client's undo stack skips an entry whose inverse is null (interaction/undo.ts push), unlike an empty batch.
    expect(done.inverse).toBeNull();
  });
});

describe('story map replay', () => {
  test('replay applies the logged moves', () => {
    const start = withStories(withColumns('a'), 'a', { s0: 0, s1: 1 });
    const { resolved } = run(start, addStory('n', 'a', 0));
    // The board was edited by hand since: insert and push would now push s0 and s1 and put n at 0.
    const edited = structuredClone(start);
    edited.cards.find((c) => c.id === 's0')!.y = slotY(7);
    edited.lanes[0]!.height = 2000;
    // Mutation check: re-running placeItem on replay would take a different route and fail this.
    const replayed = applyCommand(edited, resolved, replay()).board;
    expect(slotsIn(replayed, 'a')).toEqual({ n: 0, s0: 1, s1: 2 });
    const placeLogged = run(start, place('s1', 'a', 0)).resolved;
    const swapped = applyCommand(edited, placeLogged, replay()).board;
    expect(slotsIn(swapped, 'a')).toEqual({ s1: 0, s0: 1 });
  });

  test('replay applies a logged column removal and addition without choosing anything', () => {
    const start = withColumns('a', 'b', 'c');
    const removal = run(start, { type: 'storyMap.removeColumn', zoneId: 'b' });
    expect(applyCommand(start, removal.resolved, replay()).board).toEqual(removal.board);
  });
});

describe('story map content width', () => {
  const six = () => withColumns('a', 'b', 'c', 'd', 'e');

  test('adding columns past the lane width widens the layout, so later writes are not refused', () => {
    const five = six();
    expect(five.layout!.contentWidth).toBe(1400);
    // Mutation check: skipping the widening leaves 1,400 under a sixth column and the batch below is refused.
    const wide = applied(five, addColumn('f'));
    expect(wide.layout!.contentWidth).toBe(6 * STORY_COLUMN_W);
    expect(validateBoard(wide)).toEqual([]);
    const batch: Command = {
      type: 'batch',
      commands: [addStory('s1', 'f', 0), addStory('s2', 'f', 1)],
    };
    expect(applied(wide, batch).cards).toHaveLength(2);
    // A column that still fits changes nothing.
    expect(applied(emptyMap(), addColumn('a')).layout!.contentWidth).toBe(1400);
  });

  test('the inverses restore the width exactly', () => {
    const start = six();
    const added = run(start, addColumn('f'));
    expect(run(added.board, added.inverse!).board).toEqual(start);
    // Removing the widening column with its inverse comes back to the wide layout too.
    const removed = run(added.board, { type: 'storyMap.removeColumn', zoneId: 'f' });
    expect(removed.board.layout!.contentWidth).toBe(6 * STORY_COLUMN_W);
    expect(run(removed.board, removed.inverse!).board).toEqual(added.board);
  });

  const setWidth = (b: Board, contentWidth: number) =>
    applied(b, { type: 'config.update', patch: { layout: { ...b.layout!, contentWidth } } });

  test('an undo keeps a width someone set since the add (the lane-height rule)', () => {
    const start = six();
    const added = run(start, addColumn('f'));
    // The undo of an add with the width as the add set it: the plain case restores it (covered above).
    // A manual width since: the undo keeps it. Mutation check: restoring unconditionally drops it to 1,400.
    const manual = setWidth(added.board, 2000);
    const undone = run(manual, added.inverse!).board;
    expect(undone.zones.map((z) => z.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(undone.layout!.contentWidth).toBe(2000);
  });

  test("an undo of one add is not refused by another user's later add", () => {
    const first = run(six(), addColumn('f'));
    const second = run(first.board, addColumn('g'));
    const undone = run(second.board, first.inverse!).board;
    expect(undone.zones.map((z) => z.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'g']);
    expect(undone.layout!.contentWidth).toBe(7 * STORY_COLUMN_W);
    expect(validateBoard(undone)).toEqual([]);
  });

  test('the width an undo restores never goes below what fits', () => {
    const wide = run(six(), addColumn('f')).board;
    const removed = run(wide, {
      type: 'storyMap.removeColumn',
      zoneId: 'f',
      contentWidth: 600,
      ifWidth: wide.layout!.contentWidth,
    });
    expect(removed.board.layout!.contentWidth).toBe(5 * STORY_COLUMN_W);
    expect((removed.resolved as { contentWidth: number }).contentWidth).toBe(5 * STORY_COLUMN_W);
  });

  test('replay uses the logged width, not a recomputed one', () => {
    const start = six();
    const added = run(start, addColumn('f'));
    const edited = structuredClone(start);
    edited.layout!.contentWidth = 2000;
    expect(applyCommand(edited, added.resolved, replay()).board.layout!.contentWidth).toBe(6 * STORY_COLUMN_W);
  });
});

describe('story map column replay', () => {
  test('replay takes the logged column positions, not the board as it is now', () => {
    const start = withColumns('a', 'b');
    const added = run(start, addColumn('c', 'l2', 0));
    const edited = structuredClone(start);
    edited.zones[0]!.x = 7;
    edited.zones[1]!.x = 400;
    // Mutation check: recomputing x and the shifted columns on replay gives 7 / 247 / 647.
    const again = applyCommand(edited, added.resolved, replay()).board;
    expect(again.zones.map((z) => [z.id, z.x])).toEqual([
      ['c', 0],
      ['a', STORY_COLUMN_W],
      ['b', 2 * STORY_COLUMN_W],
    ]);

    const three = withColumns('a', 'b', 'c');
    const removed = run(three, { type: 'storyMap.removeColumn', zoneId: 'b' });
    const hand = structuredClone(three);
    hand.zones[2]!.x = 999;
    // Mutation check: recomputing the packing on replay would leave c at 999 - width.
    const packed = applyCommand(hand, removed.resolved, replay()).board;
    expect(packed.zones.map((z) => [z.id, z.x])).toEqual([
      ['a', 0],
      ['c', STORY_COLUMN_W],
    ]);
  });

  test('removeColumn counts a released item (a clone) in the column and refuses', () => {
    const b = withColumns('a', 'b');
    b.clones = [
      {
        id: 'k1',
        of: { boardId: 'main', cardId: 'm1' },
        laneId: b.lanes[0]!.id,
        zoneId: 'a',
        x: slotX(b, 'a'),
        y: slotY(0),
        createdBy: STAMP,
      },
    ];
    expect(refusal(b, { type: 'storyMap.removeColumn', zoneId: 'a' })).toEqual({
      code: 'conflict',
      message: 'column "Column a" still holds 1 card',
    });
  });
});

describe('batches and imports', () => {
  test("the release pair, addColumn and the arrivals can't be batch steps", () => {
    const step = (c: Command): Command => ({ type: 'batch', commands: [c] });
    const b = withColumns('a');
    // Mutation check: dropping one from the exclusion list lets it reach the type's apply, which answers differently.
    for (const c of [
      { type: 'storyMap.release' },
      { type: 'storyMap.unrelease', releaseSeq: 1 },
      addColumn('z'),
    ] as Command[]) {
      expect(refusal(b, step(c))).toEqual({ code: 'invalid', message: `${c.type} cannot be part of a batch` });
    }
  });

  test('a release is resolved by the server until Task 2 lands', () => {
    expect(refusal(withColumns('a'), { type: 'storyMap.release' }).message).toBe('a release is resolved by the server');
  });

  test("the type module doesn't import commands.ts", () => {
    for (const file of ['storyMap.ts', 'boardTypes/storyMap.ts']) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      const imports = source.split('\n').filter((l) => /^import\b/.test(l) || /^} from /.test(l));
      expect(imports.filter((l) => /commands'/.test(l) && !/^import type\b/.test(l) && !/^} from/.test(l))).toEqual([]);
      // Multi-line value imports end in `} from '…/commands'`; those must be `import type { … }` blocks.
      expect(source).not.toMatch(/^import \{[^}]*\} from '(\.\.?\/)+commands';/m);
    }
  });
});

describe('the slot invariant', () => {
  const base = () => withStories(withColumns('a', 'b'), 'a', { s0: 0, s1: 1 });
  const move = (cardId: string, zoneId: string | null, x: number, y: number): Command => ({
    type: 'card.move',
    cardId,
    laneId: base().lanes[0]!.id,
    zoneId,
    x,
    y,
  });

  test('refuses a card off a slot, two items in one slot, a card outside every column, a second lane and a narrow column', () => {
    const b = base();
    expect(refusal(b, move('s0', 'a', slotX(b, 'a') + 3, slotY(2))).message).toContain(
      '"s0" is not on a slot of column "Column a"',
    );
    expect(refusal(b, move('s0', 'a', slotX(b, 'a'), slotY(2) + 5)).message).toContain(
      '"s0" is not on a slot of column "Column a"',
    );
    expect(refusal(b, move('s0', 'a', slotX(b, 'a'), slotY(1))).message).toContain(
      'slot 1 of column "Column a" holds "s0" and "s1"',
    );
    expect(refusal(b, move('s0', null, 5, slotY(2))).message).toContain('"s0" must sit in a column');
    expect(refusal(b, { type: 'lane.create', lane: { id: 'l9', title: 'Two' } }).message).toBe(
      'board "map" is a "story-map" board, which does not allow "lane.create"',
    );
    const second = structuredClone(b);
    second.lanes.push({ id: 'l9', title: 'Two', height: 240, valueCards: [] });
    expect(slotErrors(second)).toContain('a story map has exactly one lane');
    const narrow = structuredClone(b);
    narrow.zones[0]!.width = STORY_COLUMN_W - 1;
    expect(slotErrors(narrow)).toContain(`column "Column a" must be at least ${STORY_COLUMN_W} wide`);
    const short = structuredClone(b);
    short.lanes[0]!.height = slotY(1) + CARD_H - 1;
    expect(slotErrors(short).join()).toContain('lane');
  });

  test('a card.move exactly onto an empty slot lands; a card.create into an empty slot lands, into a taken one is refused', () => {
    const b = base();
    const moved = applied(b, move('s0', 'b', slotX(b, 'b'), slotY(2)));
    expect(slotsIn(moved, 'b')).toEqual({ s0: 2 });
    const lane = b.lanes[0]!.id;
    const create = (slot: number): Command => ({
      type: 'card.create',
      card: { id: 'n', title: 'N', laneId: lane, zoneId: 'b', x: slotX(b, 'b'), y: slotY(slot) },
    });
    expect(slotsIn(applied(b, create(0)), 'b')).toEqual({ n: 0 });
    const taken = applied(b, create(0));
    expect(
      refusal(taken, {
        ...create(0),
        card: { ...(create(0) as { card: object }).card, id: 'm', title: 'M' },
      } as Command).message,
    ).toContain('slot 0 of column "Column b" holds');
  });

  test('refuses relations, value cards and a check-in on a story map', () => {
    const b = base();
    b.relations.push({ id: 'r1', typeId: 'blocks', from: 's0', to: 's1' });
    expect(slotErrors(b)).toContain('a story map has no relations');
    const v = base();
    v.lanes[0]!.valueCards.push({ id: 'v1', title: 'Goal', target: null, achieved: null });
    expect(slotErrors(v)).toContain('a story map has no value cards');
  });

  test("the story map refuses what it doesn't list", () => {
    const b = base();
    const cmds: Command[] = [
      { type: 'relation.add', relation: { typeId: 'blocks', from: 's0', to: 's1' } },
      { type: 'valueCard.add', laneId: b.lanes[0]!.id, valueCard: { title: 'G' } },
      { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } },
      { type: 'lane.create', lane: { title: 'L' } },
      { type: 'lane.delete', laneId: b.lanes[0]!.id },
      { type: 'zone.add', zone: { name: 'Z' } },
      { type: 'zone.remove', zoneId: 'a' },
      { type: 'clone.add', clone: { of: { boardId: 'main', cardId: 'm1' }, laneId: b.lanes[0]!.id } },
    ];
    for (const c of cmds) {
      expect(refusal(b, c)).toEqual({
        code: 'invalid',
        message: `board "map" is a "story-map" board, which does not allow "${c.type}"`,
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// PR 10, Task 2: release, its undo, the server-only arrivals and the lane veto. Own fixtures, own describes (rule F11).
// ---------------------------------------------------------------------------------------------------------------------

const MAP_V = 6;
const MAIN_V = 3;

/** A story map with column `a` feeding `l1` and column `b` feeding `l2`, at version 6. */
const mapAB = (): Board => {
  let b = applied(emptyMap(), addColumn('a', 'l1'));
  b = applied(b, addColumn('b', 'l2'));
  b.version = MAP_V;
  return b;
};
/** The main board at version 3, with two columns (`m-left` first by x, then `m-right`). */
const mainWithColumns = (): Board => {
  const b = mainBoard();
  b.version = MAIN_V;
  b.zones = [
    { id: 'm-left', name: 'Left', x: 0, width: 700 },
    { id: 'm-right', name: 'Right', x: 700, width: 700 },
  ];
  return b;
};
const plainMain = (): Board => ({ ...mainBoard(), version: MAIN_V });

const planCtx = (over: Record<string, unknown> = {}) => ({
  ...ctx(),
  actor: asPerson,
  registry: BUILT_IN_BOARD_TYPES,
  seq: MAP_V + 1,
  // The store's login lookup; a `u-` id with no record is refused. Legacy ids are copied from the story map's roster.
  personFor: (_id: string): { id: string; name: string; initials: string } | undefined => undefined,
  ...over,
});

/** The store's free-id test, as the design's F3 rules it: a card or clone, a clone elsewhere, or a log entry naming it. */
const takenOn =
  (main: Board, opts: { log?: ChangeEntry[]; cloned?: string[]; mapId?: string } = {}) =>
  (id: string): boolean =>
    main.cards.some((c) => c.id === id) ||
    clonesOf(main).some((k) => k.id === id) ||
    (opts.cloned ?? []).includes(id) ||
    (opts.log ?? []).some((e) => {
      const own =
        (e.command.type === 'card.arrive' && e.command.from.boardId === opts.mapId) ||
        (e.command.type === 'card.depart' && e.command.to.boardId === opts.mapId);
      return !own && e.cardIds.includes(id);
    });

const planRefusal = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a refusal');
};

const entryOf = (seq: number, r: { resolved: Command; inverse: Command | null; cardIds: Id[] }): ChangeEntry => ({
  seq,
  at: '2026-10-28T20:00:00.000Z',
  actor: asPerson,
  checkInId: null,
  command: r.resolved,
  inverse: r.inverse,
  cardIds: r.cardIds,
});

/** A clone of a card of main, in a column slot of the story map (what an earlier release left). */
const cloneAt = (map: Board, id: string, zoneId: string, slot: number, cardId = `m-${id}`): Board => {
  const b = structuredClone(map);
  b.clones = [
    ...(b.clones ?? []),
    {
      id,
      of: { boardId: 'main', cardId },
      laneId: b.lanes[0]!.id,
      zoneId,
      x: slotX(b, zoneId),
      y: slotY(slot),
      createdBy: STAMP,
    },
  ];
  return b;
};

/** Plans a release, applies both sides as the store does, and returns both boards (versions moved) with their logs. */
function releaseBoth(map: Board, main: Board, cmd: { cardIds?: string[] } = {}, taken = takenOn(main)) {
  const seq = map.version + 1;
  const plan = planRelease(map, main, cmd, planCtx({ seq }), taken);
  const m = applyCommand(map, plan.release, write({ serverNote: true, seq }));
  const a = applyCommand(main, plan.arrive, write({ serverNote: true }));
  return {
    plan,
    map: { ...m.board, version: seq },
    main: { ...a.board, version: main.version + 1 },
    mapLog: [entryOf(seq, m)],
    mainLog: [entryOf(main.version + 1, a)],
  };
}

const noRefs = {
  clonesOf: () => [] as { boardId: string; cloneId: string }[],
  linksNaming: () => [] as CanvasLink[],
  boardTitle: (id: string) => id,
};

function unreleaseBoth(
  r: ReturnType<typeof releaseBoth>,
  over: { refs?: typeof noRefs; mapLog?: ChangeEntry[]; mainLog?: ChangeEntry[]; map?: Board; main?: Board } = {},
) {
  const map = over.map ?? r.map;
  const main = over.main ?? r.main;
  const seq = map.version + 1;
  const plan = planUnrelease(
    over.mapLog ?? r.mapLog,
    over.mainLog ?? r.mainLog,
    map,
    main,
    MAP_V + 1,
    over.refs ?? noRefs,
    seq,
    asPerson,
  );
  const m = applyCommand(map, plan.unrelease, write({ serverNote: true, seq }));
  const a = applyCommand(main, plan.depart, write({ serverNote: true }));
  return { plan, map: m.board, main: a.board, mapResult: m, mainResult: a };
}

const editOnMain = (seq: number, cardId: string): ChangeEntry => ({
  seq,
  at: '2026-10-28T20:00:01.000Z',
  actor: asPerson,
  checkInId: null,
  command: { type: 'card.update', cardId, patch: { title: 'Edited' } },
  inverse: null,
  cardIds: [cardId],
});

/** Story map `a` holds s0, s1, s3 (slots 0, 1, 3), `b` holds a clone in slot 0; the slice is 2. */
const sliceMap = (): Board => {
  let b = withStories(mapAB(), 'a', { s0: 0, s1: 1, s3: 3 });
  b = cloneAt(b, 'k0', 'b', 0, 'm9');
  b.storyMap!.slice = 2;
  return b;
};

describe('planRelease', () => {
  test('picks the unreleased cards above the line and places them on a free row', () => {
    const main = mainWithColumns();
    // `l1` already holds a card at the top of its first column: its bottom edge is GAP + CARD_H.
    main.cards.push(cardFixture({ id: 'old', laneId: 'l1', zoneId: 'm-left', x: GAP, y: GAP }));
    const { release, arrive } = planRelease(sliceMap(), main, {}, planCtx(), takenOn(main));
    // Cards A0 and A1 are released: not slot 3, and not the clone.
    expect((release as { items: { id: string }[] }).items.map((i) => i.id)).toEqual(['s0', 's1']);
    const cards = (arrive as { cards: Card[] }).cards;
    expect(cards.map((c) => [c.id, c.laneId, c.zoneId])).toEqual([
      ['s0', 'l1', 'm-left'],
      ['s1', 'l1', 'm-left'],
    ]);
    // The free row is one gap below the lowest item, left to right (three fit in a 700 wide column).
    const rowY = GAP + CARD_H + GAP;
    expect(cards.map((c) => [c.x, c.y])).toEqual([
      [GAP, rowY],
      [GAP + PITCH_X, rowY],
    ]);
    // The lane grows to fit the lowest new card: 170 + 130 + 20 = 320.
    expect((arrive as { heights: unknown[] }).heights).toEqual([{ laneId: 'l1', from: 240, to: rowY + CARD_H + GAP }]);
  });

  test('an empty first column starts at the top, and a board without columns gives no column', () => {
    const left = mainWithColumns();
    const { arrive } = planRelease(sliceMap(), left, {}, planCtx(), takenOn(left));
    expect((arrive as { cards: Card[] }).cards.map((c) => [c.x, c.y])).toEqual([
      [GAP, GAP],
      [GAP + PITCH_X, GAP],
    ]);
    // It fits in the lane as it is: no growth.
    expect((arrive as { heights: unknown[] }).heights).toEqual([]);

    const flat = plainMain();
    const plan = planRelease(sliceMap(), flat, {}, planCtx(), takenOn(flat));
    expect((plan.arrive as { cards: Card[] }).cards.map((c) => c.zoneId)).toEqual([null, null]);
  });

  test('releases each lane into its own free row, in column then slot order', () => {
    const main = mainWithColumns();
    const map = withStories(withStories(mapAB(), 'a', { a0: 0 }), 'b', { b0: 0, b1: 2 });
    map.storyMap!.slice = 3;
    const { arrive, release } = planRelease(map, main, {}, planCtx(), takenOn(main));
    expect((release as { items: { id: string }[] }).items.map((i) => i.id)).toEqual(['a0', 'b0', 'b1']);
    expect((arrive as { cards: Card[] }).cards.map((c) => [c.id, c.laneId, c.x, c.y])).toEqual([
      ['a0', 'l1', GAP, GAP],
      ['b0', 'l2', GAP, GAP],
      ['b1', 'l2', GAP + PITCH_X, GAP],
    ]);
  });

  test('releaseSpots uses the leftmost column by x, not the first in the array (F13)', () => {
    const main = mainWithColumns();
    main.zones.reverse(); // `m-right` is now zones[0]
    // Mutation check: reading main.zones[0] lands the spots in the right column.
    const { spots } = releaseSpots(main, 'l1', 2);
    expect(spots.map((s) => [s.zoneId, s.x])).toEqual([
      ['m-left', GAP],
      ['m-left', GAP + PITCH_X],
    ]);
    const map = sliceMap();
    const plan = planRelease(map, main, {}, planCtx(), takenOn(main));
    expect((plan.arrive as { cards: Card[] }).cards.every((c) => c.zoneId === 'm-left')).toBe(true);
  });

  test("a single column's band reaches the content edge and holds as many per row as placeCard would (F13)", () => {
    const main = mainBoard();
    main.zones = [{ id: 'only', name: 'Only', x: 0, width: 300 }];
    const { spots } = releaseSpots(main, 'l1', 8);
    // placeCard, asked eight times with the earlier cards in place, is the reference.
    const reference = structuredClone(main);
    const expected: { x: number; y: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const p = placeCard(reference, 'l1', 'only', []);
      expected.push(p);
      reference.cards.push(cardFixture({ id: `r${i}`, laneId: 'l1', zoneId: 'only', ...p }));
    }
    expect(spots.map((s) => ({ x: s.x, y: s.y }))).toEqual(expected);
    expect(Math.max(...spots.map((s) => s.x)) + CARD_W).toBeGreaterThan(300);
  });

  test('a release past 500 released items is refused with the story map’s message (F4)', () => {
    let map = withStories(mapAB(), 'b', { c0: 0, c1: 1 });
    for (let i = 0; i < 499; i++) map = cloneAt(map, `k${i}`, 'a', i);
    map.storyMap!.slice = 2;
    const main = mainWithColumns();
    // Mutation check: dropping the up-front check surfaces PR 9's "a board holds at most 500 linked clones" instead.
    expect(planRefusal(() => planRelease(map, main, {}, planCtx(), takenOn(main)))).toEqual({
      code: 'invalid',
      message: 'a story map shows at most 500 released cards; this release would make 501',
    });
    map.storyMap!.slice = 1;
    expect(() => planRelease(map, main, {}, planCtx(), takenOn(main))).not.toThrow();
  });

  test('nothing to release is refused', () => {
    const map = sliceMap();
    map.storyMap!.slice = 0;
    const main = mainWithColumns();
    expect(planRefusal(() => planRelease(map, main, {}, planCtx(), takenOn(main)))).toEqual({
      code: 'invalid',
      message: 'nothing above the slice line to release',
    });
    expect(planRefusal(() => planRelease(map, main, { cardIds: [] }, planCtx(), takenOn(main))).code).toBe('invalid');
  });

  test('cardIds naming a released or unknown card is refused; with cardIds the slice is not asked (a redo)', () => {
    const map = sliceMap();
    map.storyMap!.slice = 0;
    const main = mainWithColumns();
    const gone = (id: string) => planRefusal(() => planRelease(map, main, { cardIds: [id] }, planCtx(), takenOn(main)));
    for (const id of ['nope', 'k0']) {
      expect(gone(id)).toEqual({
        code: 'conflict',
        message: `card "${id}" can't be released: it is not an unreleased card of this story map`,
      });
    }
    const redo = planRelease(map, main, { cardIds: ['s3', 's0'] }, planCtx(), takenOn(main));
    // Column then slot order, whatever order the ids came in.
    expect((redo.release as { items: { id: string }[] }).items.map((i) => i.id)).toEqual(['s0', 's3']);
  });

  test('a story map whose types do not consent is refused', () => {
    const main = mainWithColumns();
    const closed = { ...BUILT_IN_BOARD_TYPES, get: (id: string) => BUILT_IN_BOARD_TYPES.get(id), list: () => [] };
    const noConsent = {
      get: (id: string) => {
        const t = closed.get(id);
        return t && id === 'story-map' ? { ...t, crossBoard: { ...t.crossBoard, transferTo: [] } } : t;
      },
      list: () => [],
    };
    expect(
      planRefusal(() => planRelease(sliceMap(), main, {}, planCtx({ registry: noConsent }), takenOn(main))).code,
    ).toBe('invalid');
  });

  test('the card arrives whole and mapped by id (call 9, F14)', () => {
    const main = plainMain();
    main.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
    main.fields = [
      { id: 'f-shared', name: 'Shared', kind: 'text' },
      { id: 'f-url', name: 'Url', kind: 'link' },
    ];
    const map = withStories(mapAB(), 'a', { s0: 0, s1: 1 });
    map.storyMap!.slice = 2;
    // The story map has more vocabulary than main: a status, a type, two fields (one a text there, a link on main).
    map.statuses.push({ id: 'extra', name: 'Extra', color: '#112233', badge: 'x', key: 'x', role: 'open' });
    map.types.push({ id: 'only-map', name: 'Only', icon: 'O', codeType: 'only' });
    // Main has that code type under another id: the data goes because the card's type is mapped to none, not for want of it.
    main.types.push({ id: 'other', name: 'Other', icon: 'X', codeType: 'only' });
    map.fields = [
      { id: 'f-shared', name: 'Shared', kind: 'text' },
      { id: 'f-gone', name: 'Gone', kind: 'text' },
      { id: 'f-url', name: 'Url', kind: 'text' },
    ];
    map.people.push({ id: 'p-x', name: 'X', initials: 'X' });
    const note = { id: 'n1', text: 'a note', by: asPerson, at: '2026-10-28T20:00:00.000Z' };
    const s0 = map.cards.find((c) => c.id === 's0')!;
    Object.assign(s0, {
      statusId: 'extra',
      previousStatusId: 'also-gone',
      typeId: 'only-map',
      typeData: { only: { v: '1', data: { a: 1 } } },
      fields: { 'f-shared': 'kept', 'f-gone': 'x', 'f-url': 'not a url' },
      owner: { kind: 'person', id: 'p-x' },
      valueCardIds: ['v1'],
      notes: [note],
      description: 'Why',
      priority: 2,
      link: 'https://example.com',
      createdBy: { by: asPerson, at: '2026-10-27T10:00:00.000Z' },
      updatedAt: '2026-10-28T21:00:00.000Z',
    });
    const s1 = map.cards.find((c) => c.id === 's1')!;
    Object.assign(s1, {
      statusId: 'in-progress',
      previousStatusId: 'blocked',
      typeId: 'risk',
      fields: { 'f-url': 'https://example.com/x' },
      owner: { kind: 'person', id: 'p-dylan' },
    });
    const { arrive } = planRelease(map, main, {}, planCtx(), takenOn(main));
    expect((arrive as { from: unknown }).from).toEqual({ boardId: 'map', seq: MAP_V + 1 });
    const [a, b] = (arrive as { cards: Card[] }).cards;
    expect(a).toMatchObject({
      id: 's0',
      title: 's0',
      description: 'Why',
      priority: 2,
      link: 'https://example.com',
      notes: [note],
      statusId: 'not-started', // main's first
      previousStatusId: null,
      typeId: null,
      fields: { 'f-shared': 'kept' }, // f-gone is not on main, f-url's value is refused by main's definition
      owner: null,
      createdBy: { by: asPerson, at: '2026-10-27T10:00:00.000Z' },
      updatedAt: '2026-10-28T21:00:00.000Z',
    });
    expect(a).not.toHaveProperty('typeData');
    expect(a).not.toHaveProperty('valueCardIds');
    expect(b).toMatchObject({
      statusId: 'in-progress',
      previousStatusId: 'blocked',
      typeId: 'risk',
      fields: { 'f-url': 'https://example.com/x' },
      owner: { kind: 'person', id: 'p-dylan' },
    });
  });

  test('a story-map-only author joins the main roster with the card (ruling B); an agent is registered', () => {
    const olga = { id: 'p-olga', name: 'Olga', initials: 'OL' };
    const stranger = { kind: 'person', personId: 'p-olga' } as const;
    const map = sliceMap();
    map.people.push(olga);
    map.cards.find((c) => c.id === 's0')!.createdBy = { by: stranger, at: STAMP.at };
    // A note author is an author too, listed once however many cards name them.
    map.cards.find((c) => c.id === 's1')!.notes = [{ id: 'n', text: 't', by: stranger, at: STAMP.at }];
    const main = plainMain();
    const r = releaseBoth(map, main);
    expect((r.plan.arrive as { people: unknown[] }).people).toEqual([olga]);
    expect(r.main.people.map((p) => p.id)).toEqual(['p-dylan', 'p-olga']);
    expect(validateBoard(r.main)).toEqual([]);
    // The undo takes exactly them off again: both boards deep-equal what they were.
    const u = unreleaseBoth(r);
    expect((u.plan.depart as { people: string[] }).people).toEqual(['p-olga']);
    expect(u.main).toEqual({ ...main, version: r.main.version });
    // Replay applies both as logged, the departure removing the logged people and agents.
    expect(applyCommand(main, r.plan.arrive, replay()).board.people).toHaveLength(2);
    expect(applyCommand(r.main, u.mainResult.resolved, replay()).board).toEqual(u.main);

    const bot = sliceMap();
    bot.agents.push({ id: 'a-bot', name: 'bot' });
    bot.cards.find((c) => c.id === 's0')!.createdBy = { by: asAgentSelf, at: STAMP.at };
    const b = releaseBoth(bot, plainMain());
    expect(b.main.agents.map((a) => a.id)).toEqual(['a-bot']);
    expect(validateBoard(b.main)).toEqual([]);
  });

  test('the undo keeps an added person that main names elsewhere by then', () => {
    const olga = { id: 'p-olga', name: 'Olga', initials: 'OL' };
    const map = sliceMap();
    map.people.push(olga);
    map.cards.find((c) => c.id === 's0')!.createdBy = { by: { kind: 'person', personId: 'p-olga' }, at: STAMP.at };
    const r = releaseBoth(map, plainMain());
    // Mutation check: dropping the "named elsewhere" guard removes her and main no longer validates.
    const other = cardFixture({
      id: 'later',
      laneId: 'l1',
      zoneId: null,
      createdBy: { by: { kind: 'person', personId: 'p-olga' }, at: STAMP.at },
    });
    const main = { ...r.main, cards: [...r.main.cards, other] };
    const u = unreleaseBoth(r, { main });
    expect(u.main.people.map((p) => p.id)).toEqual(['p-dylan', 'p-olga']);
    expect(validateBoard(u.main)).toEqual([]);
  });

  test('a forged card.arrive carrying people is refused without the server note', () => {
    const forged: Command = {
      type: 'card.arrive',
      from: { boardId: 'map', seq: 1 },
      cards: [],
      heights: [],
      people: [{ id: 'p-evil', name: 'Evil', initials: 'EV' }],
    };
    const main = plainMain();
    expect(refusal(main, forged)).toEqual({ code: 'invalid', message: '"card.arrive" is written by the server only' });
    expect(main.people.map((p) => p.id)).toEqual(['p-dylan']);
  });

  test('the main card keeps its id when free and gets a new one when taken (call 10)', () => {
    const main = plainMain();
    main.cards.push(cardFixture({ id: 's0', laneId: 'l1', zoneId: null }));
    const { release, arrive } = planRelease(sliceMap(), main, {}, planCtx(), takenOn(main));
    const items = (release as { items: { id: string; mainCardId: string }[] }).items;
    expect(items.map((i) => [i.id, i.mainCardId])).toEqual([
      ['s0', 'id-1'],
      ['s1', 's1'],
    ]);
    expect((arrive as { cards: Card[] }).cards.map((c) => c.id)).toEqual(['id-1', 's1']);
  });

  test('an id main deleted, still cloned elsewhere or restorable there, gets a new id (F3)', () => {
    const main = plainMain();
    const deleted = (id: string): ChangeEntry => ({
      ...editOnMain(MAIN_V, id),
      command: { type: 'card.delete', cardId: id },
    });
    const ids = (taken: (id: string) => boolean) => {
      const { release } = planRelease(sliceMap(), main, {}, planCtx(), taken);
      return (release as { items: { mainCardId: string }[] }).items.map((i) => i.mainCardId);
    };
    // Mutation check: a `taken` that looks only at main.cards (and a planner that did the same) gives the old id back.
    expect(ids(takenOn(main, { log: [deleted('s0')] }))).toEqual(['id-1', 's1']);
    expect(ids(takenOn(main, { cloned: ['s1'] }))).toEqual(['s0', 'id-1']);
    // A redo: main's log names the id only in this story map's arrival and departure, so it is free again.
    const arrival: ChangeEntry = {
      ...editOnMain(MAIN_V, 's0'),
      command: { type: 'card.arrive', from: { boardId: 'map', seq: 5 }, cards: [], heights: [] },
    };
    const departure: ChangeEntry = {
      ...editOnMain(MAIN_V + 1, 's0'),
      command: { type: 'card.depart', to: { boardId: 'map', seq: 6 }, cardIds: ['s0'], heights: [] },
    };
    expect(ids(takenOn(main, { log: [arrival, departure], mapId: 'map' }))).toEqual(['s0', 's1']);
    // Another story map's arrival is not this one's.
    expect(ids(takenOn(main, { log: [arrival], mapId: 'other' }))).toEqual(['id-1', 's1']);
  });

  test('the resolved release replaces each card by a clone with its own id, and replays as logged', () => {
    const map = sliceMap();
    const main = mainWithColumns();
    const r = releaseBoth(map, main);
    expect(r.map.cards.map((c) => c.id)).toEqual(['s3']);
    expect(r.map.clones!.map((k) => [k.id, k.of, k.zoneId, k.x, k.y])).toEqual([
      ['k0', { boardId: 'main', cardId: 'm9' }, 'b', slotX(map, 'b'), slotY(0)],
      ['s0', { boardId: 'main', cardId: 's0' }, 'a', slotX(map, 'a'), slotY(0)],
      ['s1', { boardId: 'main', cardId: 's1' }, 'a', slotX(map, 'a'), slotY(1)],
    ]);
    expect(r.map.clones![1]!.createdBy).toEqual({ by: asPerson, at: ctx().now });
    expect(r.main.cards.map((c) => c.id)).toEqual(['s0', 's1']);
    // Both replay without boardTypes to the same boards.
    const mapReplay = applyCommand(map, r.plan.release, replay()).board;
    const mainReplay = applyCommand(main, r.plan.arrive, replay()).board;
    expect(mapReplay).toEqual({ ...r.map, version: map.version });
    expect(mainReplay).toEqual({ ...r.main, version: main.version });
    // The released items sit in the same slots, one item each.
    expect(slotsIn(r.map, 'a')).toEqual({ s0: 0, s1: 1, s3: 3 });
    expect(validateBoard(r.map)).toEqual([]);
    expect(validateBoard(r.main)).toEqual([]);
  });

  test('a release sent without serverNote is refused, on new writes only', () => {
    const map = sliceMap();
    const main = mainWithColumns();
    const { release } = planRelease(map, main, {}, planCtx(), takenOn(main));
    expect(refusal(map, release, { seq: 7 })).toEqual({
      code: 'invalid',
      message: 'a release is resolved by the server',
    });
    expect(() => applyCommand(map, release, replay())).not.toThrow();
  });

  test('a release without its seq is refused, and the inverse names its own (F7)', () => {
    const map = sliceMap();
    const main = mainWithColumns();
    const { release } = planRelease(map, main, {}, planCtx(), takenOn(main));
    expect(refusal(map, release, { serverNote: true })).toEqual({
      code: 'invalid',
      message: 'a release needs its seq',
    });
    expect(run(map, release, { serverNote: true, seq: 9 }).inverse).toEqual({
      type: 'storyMap.unrelease',
      releaseSeq: 9,
    });
  });
});

describe('mapCardTo', () => {
  test('maps by id: unknown previous status, owner off the roster and values the definition refuses', () => {
    const main = plainMain();
    const card = cardFixture({
      id: 'x',
      statusId: 'done',
      previousStatusId: 'nope',
      owner: { kind: 'agent', id: 'a-nobody' },
      valueCardIds: ['v'],
    });
    const out = mapCardTo(main, card);
    expect(out).toMatchObject({ statusId: 'done', previousStatusId: null, owner: null });
    expect(out).not.toHaveProperty('valueCardIds');
    // Pure: the input is untouched.
    expect(card.valueCardIds).toEqual(['v']);
  });

  test('the identity on a board with the same vocabulary', () => {
    const main = plainMain();
    const card = cardFixture({ id: 'x', statusId: 'in-progress', previousStatusId: 'blocked', typeId: 'risk' });
    expect(mapCardTo(main, card)).toEqual(card);
  });
});

describe('planUnrelease', () => {
  const twoCards = () => releaseBoth(sliceMap(), mainWithColumns());

  test('refuses an unknown seq, an entry that is no release, and a release already undone', () => {
    const r = twoCards();
    const call = (seq: number, mapLog = r.mapLog) =>
      planRefusal(() => planUnrelease(mapLog, r.mainLog, r.map, r.main, seq, noRefs, 8, asPerson));
    expect(call(99)).toEqual({ code: 'not_found', message: 'no release at change 99 of this story map' });
    const other: ChangeEntry = { ...r.mapLog[0]!, seq: 5, command: { type: 'storyMap.setSlice', slice: 1 } };
    expect(call(5, [other, ...r.mapLog])).toEqual({
      code: 'not_found',
      message: 'no release at change 5 of this story map',
    });
    const undone: ChangeEntry = {
      ...r.mapLog[0]!,
      seq: 8,
      command: { type: 'storyMap.unrelease', releaseSeq: 7, items: [] },
    };
    expect(call(7, [...r.mapLog, undone])).toEqual({
      code: 'conflict',
      message: 'that release was already undone',
    });
  });

  test("refuses once a released card changed on the main board, by the main board's log", () => {
    const r = twoCards();
    const mainSeq = MAIN_V + 1;
    const call = (log: ChangeEntry[], mapLog = r.mapLog) =>
      planRefusal(() => planUnrelease(mapLog, log, r.map, r.main, 7, noRefs, 8, asPerson));
    // Mutation check: reading the story map's log instead of the main board's lets a main edit through.
    expect(call([...r.mainLog, editOnMain(mainSeq + 1, 's1')])).toEqual({
      code: 'conflict',
      message: '"s1" changed on Main since the release, so the release can\'t be undone',
    });
    // The same edit only in the story map's log is not a change of the main card.
    expect(() => call([...r.mainLog], [...r.mapLog, editOnMain(8, 's1')])).toThrow('expected a refusal');
    // An entry that names another card does not refuse.
    expect(() => call([...r.mainLog, editOnMain(mainSeq + 1, 'other')])).toThrow('expected a refusal');
  });

  test('refuses a released clone removed from the story map, or showing another card', () => {
    const r = twoCards();
    const without = { ...r.map, clones: r.map.clones!.filter((k) => k.id !== 's1') };
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, without, r.main, 7, noRefs, 8, asPerson))).toEqual({
      code: 'conflict',
      message: '"s1" is no longer on the story map, so the release can\'t be undone',
    });
    const other = structuredClone(r.map);
    other.clones!.find((k) => k.id === 's1')!.of.cardId = 'else';
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, other, r.main, 7, noRefs, 8, asPerson)).code).toBe(
      'conflict',
    );
  });

  test('a storyMap.place that moved a released clone after the release does not refuse', () => {
    const r = twoCards();
    const moved = applyCommand(r.map, place('s0', 'a', 2), write()).board;
    expect(() => planUnrelease(r.mapLog, r.mainLog, moved, r.main, 7, noRefs, 8, asPerson)).not.toThrow();
  });

  test('refuses a released card cloned on another board, and one a canvas link names (F2)', () => {
    const r = twoCards();
    const titles: Record<string, string> = { h: 'Delivery', map: 'Map', main: 'Main', z: 'Other' };
    const refs = {
      boardTitle: (id: string) => titles[id] ?? id,
      clonesOf: (ref: { boardId: string; cardId: string }) =>
        ref.cardId === 's0'
          ? [
              { boardId: 'map', cloneId: 's0' },
              { boardId: 'h', cloneId: 'kk' },
            ]
          : [],
      linksNaming: (ref: { boardId: string; cardId: string }) =>
        ref.cardId === 's1'
          ? [
              {
                id: 'ln',
                typeId: 'needs',
                from: { boardId: 'z', cardId: 'zz' },
                to: { boardId: 'main', cardId: 's1' },
                state: 'pending',
                askedFrom: 'from',
                approval: null,
                createdBy: STAMP,
                decidedBy: null,
              } satisfies CanvasLink,
            ]
          : [],
    };
    // Mutation check: dropping the refs checks lets both through.
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, r.map, r.main, 7, refs, 8, asPerson))).toEqual({
      code: 'conflict',
      message: '"s0" is also shown on Delivery, so the release can\'t be undone',
    });
    const linkOnly = { ...refs, clonesOf: () => [{ boardId: 'map', cloneId: 's0' }] };
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, r.map, r.main, 7, linkOnly, 8, asPerson))).toEqual({
      code: 'conflict',
      message: '"s1" is linked from Other, so the release can\'t be undone',
    });
    // The story map's own clone alone is not another board.
    const own = { ...noRefs, clonesOf: () => [{ boardId: 'map', cloneId: 's0' }] };
    expect(() => planUnrelease(r.mapLog, r.mainLog, r.map, r.main, 7, own, 8, asPerson)).not.toThrow();
  });

  test('a clone on a brainstorm board reads as a card sent on from it, its link now on main (brainstorm §8)', () => {
    const r = twoCards();
    const titles: Record<string, string> = { b: 'Ideas', h: 'Delivery', main: 'Main' };
    const refsWith = (hostId: string) => ({
      ...noRefs,
      boardTitle: (id: string) => titles[id] ?? id,
      boardType: (id: string) => (id === 'b' ? 'brainstorm' : undefined),
      clonesOf: (ref: { boardId: string; cardId: string }) =>
        ref.cardId === 's0' ? [{ boardId: hostId, cloneId: 's0' }] : [],
    });
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, r.map, r.main, 7, refsWith('b'), 8, asPerson))).toEqual(
      {
        code: 'conflict',
        message: '"s0" was sent on from brainstorm Ideas; its link now points at Main, so the release can\'t be undone',
      },
    );
    // Any other board keeps the plain wording.
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, r.map, r.main, 7, refsWith('h'), 8, asPerson))).toEqual(
      { code: 'conflict', message: '"s0" is also shown on Delivery, so the release can\'t be undone' },
    );
  });

  test('reads mainCardId, which differs from the story map id after a collision (F2)', () => {
    const main = mainWithColumns();
    main.cards.push(cardFixture({ id: 's0', laneId: 'l2', zoneId: 'm-left', title: 'Unrelated' }));
    const r = releaseBoth(sliceMap(), main);
    const mainId = (r.plan.release as { items: { id: string; mainCardId: string }[] }).items[0]!.mainCardId;
    expect(mainId).toBe('id-1');
    const mainSeq = MAIN_V + 1;
    const call = (id: string) =>
      planRefusal(() =>
        planUnrelease(r.mapLog, [...r.mainLog, editOnMain(mainSeq + 1, id)], r.map, r.main, 7, noRefs, 8, asPerson),
      );
    // Mutation check: scanning for the story map id inverts both.
    expect(call(mainId).code).toBe('conflict');
    expect(() => call('s0')).toThrow('expected a refusal');
  });

  test("restores each card at its clone's slot (F16), and replay applies what was logged", () => {
    const r = twoCards();
    // Push the clone s0 down one slot after the release: it now sits on slot 1 and pushes s1 to slot 2.
    const moved = applyCommand(r.map, place('s0', 'a', 1), write());
    const map = { ...moved.board, version: r.map.version + 1 };
    const u = unreleaseBoth(r, { map, mapLog: [...r.mapLog, entryOf(8, moved)] });
    const items = (u.plan.unrelease as { items: { id: string; zoneId: string; x: number; y: number }[] }).items;
    expect(items.map((i) => [i.id, i.zoneId, i.x, i.y])).toEqual([
      ['s0', 'a', slotX(map, 'a'), slotY(1)],
      ['s1', 'a', slotX(map, 'a'), slotY(2)],
    ]);
    expect(slotsIn(u.map, 'a')).toEqual({ s0: 1, s1: 2, s3: 3 });
    expect(u.map.cards.map((c) => c.id).sort()).toEqual(['s0', 's1', 's3']);
    // Depart removes the main cards.
    expect(u.main.cards.map((c) => c.id)).toEqual([]);
    // Replay applies them as logged.
    expect(applyCommand(map, u.plan.unrelease, replay()).board).toEqual(u.map);
    expect(applyCommand(r.main, u.plan.depart, replay()).board).toEqual(u.main);
    expect(u.mapResult.inverse).toEqual({ type: 'storyMap.release', cardIds: ['s0', 's1'] });
  });

  test('with nothing touched both boards deep-equal their state before the release (AC 6)', () => {
    const map = sliceMap();
    const main = mainWithColumns();
    main.cards.push(cardFixture({ id: 'old', laneId: 'l1', zoneId: 'm-left', x: GAP, y: GAP }));
    // A card between the released ones in the story map's order: the undo must put them back in place.
    map.cards.splice(1, 0, cardFixture({ id: 'mid', laneId: 'story', zoneId: 'a', x: slotX(map, 'a'), y: slotY(5) }));
    map.lanes[0]!.height = GAP + 7 * SLOT_PITCH;
    const r = releaseBoth(map, main);
    const u = unreleaseBoth(r);
    // (The store moves the versions; the apply leaves them.)
    expect(u.map).toEqual({ ...map, version: r.map.version });
    expect(u.main).toEqual({ ...main, version: r.main.version });
  });

  test('an unrelease leaves no empty clones key (F15)', () => {
    const map = withStories(mapAB(), 'a', { s0: 0 });
    map.storyMap!.slice = 1;
    expect('clones' in map).toBe(false);
    const r = releaseBoth(map, mainWithColumns());
    expect(r.map.clones).toHaveLength(1);
    const u = unreleaseBoth(r);
    // Mutation check: leaving `clones: []` fails this.
    expect('clones' in u.map).toBe(false);
    expect(u.map).toEqual({ ...map, version: r.map.version });
  });

  test('a lane resized after the release keeps its height on undo (F10)', () => {
    const main = mainWithColumns();
    main.cards.push(
      cardFixture({ id: 'o1', laneId: 'l1', zoneId: 'm-left', x: GAP, y: GAP }),
      cardFixture({ id: 'o2', laneId: 'l2', zoneId: 'm-left', x: GAP, y: GAP }),
    );
    const map = withStories(withStories(mapAB(), 'a', { s0: 0 }), 'b', { t0: 0 });
    map.storyMap!.slice = 1;
    const r = releaseBoth(map, main);
    const heights = (r.plan.arrive as { heights: { laneId: string; from: number; to: number }[] }).heights;
    expect(heights.map((h) => [h.laneId, h.from, h.to])).toEqual([
      ['l1', 240, 320],
      ['l2', 240, 320],
    ]);
    // Someone resized l1 after the release.
    const resized = applyCommand(r.main, { type: 'lane.update', laneId: 'l1', patch: { height: 500 } }, write()).board;
    const u = unreleaseBoth(r, { main: { ...resized, version: r.main.version + 1 } });
    expect((u.plan.depart as { heights: unknown[] }).heights).toEqual([{ laneId: 'l2', height: 240 }]);
    expect(u.main.lanes.map((l) => [l.id, l.height])).toEqual([
      ['l1', 500],
      ['l2', 240],
    ]);
  });

  test('maps a status the story map no longer has (F16): the undo is not refused', () => {
    const map = withStories(mapAB(), 'a', { s0: 0 });
    map.statuses.push({ id: 'extra', name: 'Extra', color: '#112233', badge: 'x', key: 'x', role: 'open' });
    map.cards[0]!.statusId = 'extra';
    map.cards[0]!.previousStatusId = 'extra';
    map.storyMap!.slice = 1;
    const r = releaseBoth(map, mainWithColumns());
    const trimmed = { ...r.map, statuses: r.map.statuses.filter((s) => s.id !== 'extra') };
    const u = unreleaseBoth(r, { map: trimmed });
    expect(u.map.cards[0]).toMatchObject({ id: 's0', statusId: 'not-started', previousStatusId: null });
    expect(validateBoard(u.map)).toEqual([]);
  });

  test('the depart names the story map and the unrelease’s own seq', () => {
    const r = twoCards();
    const u = unreleaseBoth(r);
    expect(u.plan.depart).toMatchObject({ type: 'card.depart', to: { boardId: 'map', seq: 8 }, cardIds: ['s0', 's1'] });
    expect(u.plan.unrelease).toMatchObject({ releaseSeq: 7, mainBoardId: 'main', mainSeq: MAIN_V + 1 });
  });
});

describe('card.arrive and card.depart', () => {
  const arriving = (): { main: Board; arrive: Command } => {
    const main = mainWithColumns();
    const plan = planRelease(sliceMap(), main, {}, planCtx(), takenOn(main));
    return { main, arrive: plan.arrive };
  };

  test('are the server’s only: refused on a new write without serverNote, accepted on replay', () => {
    const { main, arrive } = arriving();
    const depart: Command = {
      type: 'card.depart',
      to: { boardId: 'map', seq: 8 },
      cardIds: ['s0', 's1'],
      heights: [],
    };
    expect(refusal(main, arrive)).toEqual({ code: 'invalid', message: '"card.arrive" is written by the server only' });
    const arrived = applyCommand(main, arrive, replay()).board;
    expect(arrived.cards.map((c) => c.id)).toEqual(['s0', 's1']);
    expect(refusal(arrived, depart)).toEqual({
      code: 'invalid',
      message: '"card.depart" is written by the server only',
    });
    expect(applyCommand(arrived, depart, replay()).board.cards).toEqual([]);
    expect(run(main, arrive, { serverNote: true }).board.cards).toHaveLength(2);
  });

  test('never register their actor on the roster', () => {
    const { main, arrive } = arriving();
    const stranger = { kind: 'person', personId: 'p-stranger' } as const;
    const done = applyCommand(main, arrive, { ...write({ serverNote: true }), actor: stranger });
    expect(done.board.people).toEqual(main.people);
    const agent = applyCommand(main, arrive, { ...write({ serverNote: true }), actor: asAgentSelf });
    expect(agent.board.agents).toEqual(main.agents);
  });

  test('are never batch steps (F6)', () => {
    const { main, arrive } = arriving();
    const depart: Command = { type: 'card.depart', to: { boardId: 'map', seq: 8 }, cardIds: [], heights: [] };
    // Mutation check: dropping one from the exclusion list lets it through (the apply would accept it).
    for (const c of [arrive, depart]) {
      expect(refusal(main, { type: 'batch', commands: [c] }, { serverNote: true })).toEqual({
        code: 'invalid',
        message: `${c.type} cannot be part of a batch`,
      });
    }
  });

  test('card.arrive refuses an id main holds, a lane or column it lacks, and a lane that moved', () => {
    const { main, arrive } = arriving();
    const arriveCmd = arrive as Extract<Command, { type: 'card.arrive' }>;
    const taken = structuredClone(main);
    taken.cards.push(cardFixture({ id: 's0', laneId: 'l1', zoneId: null }));
    expect(refusal(taken, arrive, { serverNote: true })).toEqual({
      code: 'conflict',
      message: 'card "s0" already exists',
    });
    const noLane: Command = { ...arriveCmd, cards: [{ ...arriveCmd.cards[0]!, laneId: 'zz' }] };
    expect(refusal(main, noLane, { serverNote: true }).code).toBe('not_found');
    const moved = structuredClone(main);
    moved.lanes[0]!.height = 999;
    const grows: Command = { ...arriveCmd, heights: [{ laneId: 'l1', from: 240, to: 400 }] };
    expect(refusal(moved, grows, { serverNote: true }).code).toBe('conflict');
  });

  test('card.arrive validates the mapped type data on a new write, as card.create does', () => {
    const main = plainMain();
    main.types.push({ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' });
    const card = (count: number) =>
      cardFixture({
        id: 'z',
        laneId: 'l1',
        zoneId: null,
        typeId: 'fx',
        typeData: { fixture: { v: '1', data: { count } } },
      });
    const arrive = (count: number): Command => ({
      type: 'card.arrive',
      from: { boardId: 'map', seq: 7 },
      cards: [card(count)],
      heights: [],
    });
    const fresh = write({ serverNote: true, cardTypes: registryOf(fixtureType) });
    expect(() => applyCommand(main, arrive(5), fresh)).not.toThrow();
    expect(() => applyCommand(main, arrive(99), fresh)).toThrow(/count/);
    // Replay never gives the registry, so it never looks at the data.
    expect(() => applyCommand(main, arrive(99), replay())).not.toThrow();
  });
});

describe('vetoLinkedLaneDelete', () => {
  const map = (): Board => {
    const b = mapAB();
    b.title = 'Roadmap';
    return b;
  };
  const main = (): Board => {
    const b = mainBoard();
    b.lanes.push({ id: 'l3', title: 'Lane 3', height: 240, valueCards: [] });
    return b;
  };

  test("refuses a linked lane's deletion, alone and in a batch (AC 7)", () => {
    const message = 'lane "Lane 1" feeds column "Column a" of story map "Roadmap": remove that column first';
    expect(vetoLinkedLaneDelete(map(), main(), { type: 'lane.delete', laneId: 'l1' })).toEqual([message]);
    expect(
      vetoLinkedLaneDelete(map(), main(), {
        type: 'batch',
        commands: [
          { type: 'lane.update', laneId: 'l3', patch: { title: 'x' } },
          { type: 'lane.delete', laneId: 'l1' },
        ],
      }),
    ).toEqual([message]);
    expect(vetoLinkedLaneDelete(map(), main(), { type: 'lane.delete', laneId: 'l3' })).toEqual([]);
    expect(vetoLinkedLaneDelete(map(), main(), { type: 'lane.update', laneId: 'l1', patch: { title: 'x' } })).toEqual(
      [],
    );
  });

  test('names every column that feeds the lane', () => {
    const b = map();
    b.storyMap!.columns.b = 'l1';
    expect(vetoLinkedLaneDelete(b, main(), { type: 'lane.delete', laneId: 'l1' })).toHaveLength(2);
  });
});

describe('the roster of a release: agents, owners, impersonation and the undo (review round)', () => {
  const olga = { id: 'p-olga', name: 'Olga', initials: 'OL' };
  const byOlga = { kind: 'person', personId: 'p-olga' } as const;
  const bot = { id: 'a-bot', name: 'Release bot' };
  const withOlga = (): Board => {
    const map = sliceMap();
    map.people.push(olga);
    return map;
  };
  const withBot = (): Board => {
    const map = sliceMap();
    map.agents.push(bot);
    map.cards.find((c) => c.id === 's0')!.createdBy = { by: asAgentSelf, at: STAMP.at };
    return map;
  };
  const stampBy = (by: Card['createdBy']['by']) => ({ by, at: STAMP.at });

  test('an agent author joins main with the story map’s name and leaves again on the undo (I1)', () => {
    const main = plainMain();
    const map = withBot();
    map.people.push(olga);
    map.cards.find((c) => c.id === 's1')!.createdBy = stampBy(byOlga);
    const r = releaseBoth(map, main);
    expect(r.main.agents).toEqual([bot]);
    expect((r.mainLog[0]!.command as { agents: unknown[] }).agents).toEqual([bot]);
    const u = unreleaseBoth(r);
    expect((u.mainResult.resolved as { agents: string[]; people: string[] }).agents).toEqual(['a-bot']);
    expect((u.mainResult.resolved as { people: string[] }).people).toEqual(['p-olga']);
    expect(u.main).toEqual({ ...main, version: r.main.version });
    // Replay applies the logged lists without looking at the board: a replay that removed nobody would fail this.
    const replayed = applyCommand(r.main, u.mainResult.resolved, replay()).board;
    expect(replayed).toEqual(u.main);
    expect(replayed.people).toEqual(main.people);
    expect(replayed.agents).toEqual(main.agents);
  });

  test('the undo keeps an agent main still names, and logs only what it removed (I1, M7)', () => {
    const r = releaseBoth(withBot(), plainMain());
    const other = cardFixture({ id: 'later', laneId: 'l1', zoneId: null, owner: { kind: 'agent', id: 'a-bot' } });
    const u = unreleaseBoth(r, { main: { ...r.main, cards: [...r.main.cards, other] } });
    expect(u.main.agents).toEqual([bot]);
    expect((u.mainResult.resolved as { agents: string[]; people: string[] }).agents).toEqual([]);
    // Mutation check: dropping the isAgent guard removes it and main stops validating.
    expect(validateBoard(u.main)).toEqual([]);
  });

  test('an agent that reads as a person on main is refused (I3)', () => {
    const main = plainMain();
    const attempt = (agent: { id: string; name: string }) => {
      const map = sliceMap();
      map.agents.push(agent);
      map.cards.find((c) => c.id === 's0')!.createdBy = stampBy({
        kind: 'agent',
        agentId: agent.id,
        initiative: 'self',
      });
      return planRefusal(() => planRelease(map, main, {}, planCtx(), takenOn(main)));
    };
    for (const agent of [
      { id: 'a-1', name: 'Dylan' }, // a name on main's roster
      { id: 'p-dylan', name: 'x' }, // an id on main's roster
      { id: 'U-abc', name: 'x' }, // reads as a signed-in user
      { id: 'a-2', name: ' u-xyz ' },
    ]) {
      expect(attempt(agent), agent.id).toEqual({
        code: 'invalid',
        message: expect.stringMatching(/^an agent may not arrive on "Main" as ".*": it reads as a person$/),
      });
    }
    expect(() => attempt({ id: 'a-ok', name: 'Fine bot' })).toThrow('expected a refusal');
  });

  test('a person who arrives with the cards counts for the impersonation rule too', () => {
    const map = withOlga();
    map.cards.find((c) => c.id === 's0')!.createdBy = stampBy(byOlga);
    map.agents.push({ id: 'a-2', name: 'Olga' });
    map.cards.find((c) => c.id === 's1')!.createdBy = stampBy({ kind: 'agent', agentId: 'a-2', initiative: 'self' });
    const main = plainMain();
    expect(planRefusal(() => planRelease(map, main, {}, planCtx(), takenOn(main))).code).toBe('invalid');
  });

  test('a u- author is copied from the login record, and refused without one; legacy ids come from the story map', () => {
    const main = plainMain();
    const map = sliceMap();
    map.people.push({ id: 'u-ann', name: 'Planted Name', initials: 'PN' });
    map.cards.find((c) => c.id === 's0')!.createdBy = stampBy({ kind: 'person', personId: 'u-ann' });
    map.cards.find((c) => c.id === 's1')!.createdBy = stampBy({ kind: 'person', personId: 'p-old' });
    map.people.push({ id: 'p-old', name: 'Old', initials: 'OL' });
    const asked: string[] = [];
    const personFor = (id: string) => {
      asked.push(id);
      return id === 'u-ann' ? { id, name: 'Ann Real', initials: 'AR' } : undefined;
    };
    const { arrive } = planRelease(map, main, {}, planCtx({ personFor }), takenOn(main));
    expect((arrive as { people: unknown[] }).people).toEqual([
      { id: 'u-ann', name: 'Ann Real', initials: 'AR' },
      { id: 'p-old', name: 'Old', initials: 'OL' },
    ]);
    expect(asked).toEqual(['u-ann']);
    expect(planRefusal(() => planRelease(map, main, {}, planCtx(), takenOn(main)))).toEqual({
      code: 'conflict',
      message: '"s0" was written by "u-ann", who has no login record',
    });
    // A name that collides with a person already on main is allowed.
    const collide = (id: string) => ({ id, name: 'Dylan', initials: 'DV' });
    expect(() => planRelease(map, main, {}, planCtx({ personFor: collide }), takenOn(main))).not.toThrow();
  });

  test('an author named only through onBehalfOf joins main (authorsOf)', () => {
    const map = withOlga();
    map.agents.push(bot);
    map.cards.find((c) => c.id === 's0')!.createdBy = stampBy({
      kind: 'agent',
      agentId: 'a-bot',
      initiative: 'request',
      onBehalfOf: 'p-olga',
    });
    // Mutation check: leaving onBehalfOf out of authorsOf leaves main without her and invalid.
    const r = releaseBoth(map, plainMain());
    expect(r.main.people.map((p) => p.id)).toEqual(['p-dylan', 'p-olga']);
    expect(validateBoard(r.main)).toEqual([]);
  });

  test('the undo keeps a person a value card or the check-in names (otherActors)', () => {
    const map = withOlga();
    map.cards.find((c) => c.id === 's0')!.createdBy = stampBy(byOlga);
    const r = releaseBoth(map, plainMain());
    const achieved = structuredClone(r.main);
    achieved.lanes[0]!.valueCards.push({ id: 'v1', title: 'V', target: null, achieved: stampBy(byOlga) });
    const keptByValueCard = unreleaseBoth(r, { main: achieved });
    expect(keptByValueCard.main.people.map((p) => p.id)).toContain('p-olga');
    expect(validateBoard(keptByValueCard.main)).toEqual([]);
    const checkedIn = structuredClone(r.main);
    checkedIn.activeCheckIn = {
      id: 'ci',
      startedAt: STAMP.at,
      startedBy: byOlga,
      baseline: { kind: 'last' } as never,
    };
    const keptByCheckIn = unreleaseBoth(r, { main: checkedIn });
    expect(keptByCheckIn.main.people.map((p) => p.id)).toContain('p-olga');
    expect((keptByCheckIn.mainResult.resolved as { people: string[] }).people).toEqual([]);
  });

  test('the undo keeps an agent a value card or the check-in names (otherActors)', () => {
    const r = releaseBoth(withBot(), plainMain());
    const achieved = structuredClone(r.main);
    achieved.lanes[0]!.valueCards.push({ id: 'v1', title: 'V', target: null, achieved: stampBy(asAgentSelf) });
    expect(unreleaseBoth(r, { main: achieved }).main.agents).toEqual([bot]);
    const checkedIn = structuredClone(r.main);
    checkedIn.activeCheckIn = {
      id: 'ci',
      startedAt: STAMP.at,
      startedBy: asAgentSelf,
      baseline: { kind: 'last' } as never,
    };
    expect(unreleaseBoth(r, { main: checkedIn }).main.agents).toEqual([bot]);
  });

  test('the arrival logs only the people and agents it actually added', () => {
    const main = plainMain();
    main.agents.push(bot);
    const map = withOlga();
    map.agents.push(bot);
    map.cards.find((c) => c.id === 's0')!.createdBy = stampBy(byOlga);
    map.cards.find((c) => c.id === 's1')!.createdBy = stampBy(asAgentSelf);
    const { arrive } = planRelease(map, main, {}, planCtx(), takenOn(main));
    // The plan lists Olga only (the bot is on main already); a stale plan that lists both logs just who joined.
    const stale = {
      ...(arrive as object),
      people: [olga, { id: 'p-dylan', name: 'Dylan', initials: 'DV' }],
      agents: [bot],
    } as Command;
    const done = run(main, stale, { serverNote: true });
    expect((done.resolved as { people: unknown[]; agents: unknown[] }).people).toEqual([olga]);
    expect((done.resolved as { agents: unknown[] }).agents).toEqual([]);
  });

  test('the arrival is found by its own seq: another release of this map at mainSeq is not it (M3)', () => {
    const r = releaseBoth(sliceMap(), plainMain());
    const other = structuredClone(r.mainLog);
    (other[0]!.command as { from: { seq: number } }).from.seq = 99;
    expect(planRefusal(() => planUnrelease(r.mapLog, other, r.map, r.main, 7, noRefs, 8, asPerson))).toEqual({
      code: 'conflict',
      message: 'the arrival of this release is not in the log of "Main", so it can\'t be undone',
    });
  });

  test('a card keeps its owner when that person or agent is on main after the arrival', () => {
    const map = withOlga();
    map.agents.push(bot);
    const [s0, s1] = [map.cards.find((c) => c.id === 's0')!, map.cards.find((c) => c.id === 's1')!];
    s0.createdBy = stampBy(byOlga);
    s0.owner = { kind: 'person', id: 'p-olga' }; // added by this very arrival
    s1.owner = { kind: 'person', id: 'p-dylan' }; // already there
    map.cards.find((c) => c.id === 's3')!.owner = { kind: 'person', id: 'p-olga' };
    map.storyMap!.slice = 4;
    const main = plainMain();
    const r = releaseBoth(map, main);
    const owners = Object.fromEntries(r.main.cards.map((c) => [c.id, c.owner]));
    expect(owners).toEqual({
      s0: { kind: 'person', id: 'p-olga' },
      s1: { kind: 'person', id: 'p-dylan' },
      s3: { kind: 'person', id: 'p-olga' },
    });
    expect(validateBoard(r.main)).toEqual([]);
    // An owner on neither roster is dropped as before; the undo restores the original from the log.
    const stray = withOlga();
    stray.cards.find((c) => c.id === 's0')!.owner = { kind: 'person', id: 'p-olga' };
    const dropped = releaseBoth(stray, main);
    expect(dropped.main.cards[0]!.owner).toBeNull();
    expect(unreleaseBoth(dropped).map).toEqual({ ...stray, version: dropped.map.version });
  });

  test('an unrelease after an author left the story map roster is refused plainly (M4)', () => {
    const map = withOlga();
    map.cards.find((c) => c.id === 's0')!.createdBy = stampBy(byOlga);
    const r = releaseBoth(map, plainMain());
    const gone = { ...r.map, people: r.map.people.filter((p) => p.id !== 'p-olga') };
    expect(planRefusal(() => planUnrelease(r.mapLog, r.mainLog, gone, r.main, 7, noRefs, 8, asPerson))).toEqual({
      code: 'conflict',
      message: '"s0" was written by "p-olga", who is no longer on this story map, so the release can\'t be undone',
    });
    const agentGone = releaseBoth(withBot(), plainMain());
    const noBot = { ...agentGone.map, agents: agentGone.map.agents.filter((a) => a.id !== 'a-bot') };
    expect(
      planRefusal(() =>
        planUnrelease(agentGone.mapLog, agentGone.mainLog, noBot, agentGone.main, 7, noRefs, 8, asPerson),
      ).code,
    ).toBe('conflict');
  });

  test('a unrelease without the server note is refused on a new write, and replays (I2)', () => {
    const r = releaseBoth(sliceMap(), plainMain());
    const plan = planUnrelease(r.mapLog, r.mainLog, r.map, r.main, 7, noRefs, 8, asPerson);
    // Mutation check: dropping the serverNote gate lets a client's resolved unrelease apply.
    expect(refusal(r.map, plan.unrelease, { seq: 8 })).toEqual({
      code: 'invalid',
      message: 'a release is resolved by the server',
    });
    expect(() => applyCommand(r.map, plan.unrelease, replay())).not.toThrow();
  });

  test('a card that overhung its lane before the release does not keep the lane grown (AC 6)', () => {
    const main = mainWithColumns();
    // Bottom edge 330, past the lane's 240: only a clone's cut-off is refused, so this must not hold the lane up.
    main.cards.push(cardFixture({ id: 'tall', laneId: 'l1', zoneId: 'm-left', x: GAP, y: 200 }));
    const map = withStories(mapAB(), 'a', { s0: 0 });
    map.storyMap!.slice = 1;
    const r = releaseBoth(map, main);
    expect(r.main.lanes[0]!.height).toBeGreaterThan(240);
    const u = unreleaseBoth(r);
    expect(u.main).toEqual({ ...main, version: r.main.version });
  });

  test('a lane stays as tall as a clone moved into the area the release grew needs (M6)', () => {
    const main = mainWithColumns();
    main.cards.push(cardFixture({ id: 'o1', laneId: 'l1', zoneId: 'm-left', x: GAP, y: GAP }));
    const map = withStories(mapAB(), 'a', { s0: 0 });
    map.storyMap!.slice = 1;
    const r = releaseBoth(map, main);
    // A host clone of some main card sits in the grown part of l1 (y 300 needs 430 of the 320 the release gave).
    const host = structuredClone(r.main);
    host.clones = [
      {
        id: 'kk',
        of: { boardId: 'other', cardId: 'z' },
        laneId: 'l1',
        zoneId: 'm-left',
        x: GAP,
        y: 250,
        createdBy: STAMP,
      },
    ];
    expect(host.lanes[0]!.height).toBe(320);
    const u = unreleaseBoth(r, { main: host });
    expect((u.plan.depart as { heights: unknown[] }).heights).toEqual([]);
    expect(u.main.lanes[0]!.height).toBe(320);
    // The command itself is a layout change, so a depart that would cut a clone off is refused too.
    const cut: Command = {
      type: 'card.depart',
      to: { boardId: 'map', seq: 8 },
      cardIds: [],
      heights: [{ laneId: 'l1', height: 240 }],
    };
    expect(refusal(host, cut, { serverNote: true }).message).toMatch(/cut off/);
  });

  test('a lane stays as tall as a main card placed in the grown area after the release needs (final review M1)', () => {
    const main = mainWithColumns();
    main.cards.push(cardFixture({ id: 'o1', laneId: 'l1', zoneId: 'm-left', x: GAP, y: GAP }));
    const map = withStories(mapAB(), 'a', { s0: 0 });
    map.storyMap!.slice = 1;
    const r = releaseBoth(map, main);
    expect(r.main.lanes[0]!.height).toBe(320);
    // Someone presses N in the space the release grew (its bottom edge 180 + 130 = 310 is past the old 240), logged.
    const created = applyCommand(
      r.main,
      { type: 'card.create', card: { id: 'late', title: 'Late', laneId: 'l1', zoneId: 'm-left', x: GAP, y: 180 } },
      write(),
    );
    const seq = r.main.version + 1;
    const after = { ...created.board, version: seq };
    const mainLog = [...r.mainLog, entryOf(seq, created)];
    // Mutation check: counting clones only sends the lane back to 240 and the new card hangs into the lane below.
    const u = unreleaseBoth(r, { main: after, mainLog });
    expect((u.plan.depart as { heights: unknown[] }).heights).toEqual([]);
    expect(u.main.lanes[0]!.height).toBe(320);
    expect(u.main.cards.map((c) => c.id)).toEqual(['o1', 'late']);
  });
});

describe("the releasing actor holds to main's people (review round)", () => {
  const impostor = (agentId: string) => ({ kind: 'agent' as const, agentId, initiative: 'self' as const });

  test('a release by an agent that reads as a person on main is refused', () => {
    const main = plainMain();
    for (const agentId of ['Dylan', 'p-dylan', 'U-abc']) {
      expect(
        planRefusal(() => planRelease(sliceMap(), main, {}, planCtx({ actor: impostor(agentId) }), takenOn(main))),
        agentId,
      ).toEqual({
        code: 'invalid',
        message: expect.stringMatching(/^an agent may not .* "Main" as ".*": it reads as a person$/),
      });
    }
    expect(() =>
      planRelease(sliceMap(), main, {}, planCtx({ actor: impostor('a-fine-bot') }), takenOn(main)),
    ).not.toThrow();
  });

  test('so is the undo of a release', () => {
    const r = releaseBoth(sliceMap(), plainMain());
    const undo = (agentId: string) =>
      planUnrelease(r.mapLog, r.mainLog, r.map, r.main, MAP_V + 1, noRefs, r.map.version + 1, impostor(agentId));
    expect(planRefusal(() => undo('Dylan')).code).toBe('invalid');
    expect(() => undo('a-fine-bot')).not.toThrow();
  });
});
