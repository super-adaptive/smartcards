import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import type { Clone } from '../../shared/clones';
import { applyCommand } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import { boardLayout, CARD_H, CARD_W, GAP } from '../../shared/layout';
import { initStoryMap, MAX_SLOTS, SLOT_PITCH, slotX, slotY, storyMapId } from '../../shared/storyMap';
import { asPerson, cardFixture, ctx } from '../../shared/testing';
import type { Board, Command, Id } from '../../shared/types';
import type { CloneView } from '../canvas/clones';
import {
  columnLaneTitle,
  planStoryDrop,
  releaseCount,
  releasedNote,
  sliceAt,
  sliceY,
  slotAt,
  slotTargetFor,
  storyCreate,
  storyMains,
  storyMapsOf,
} from './storyMap';

const stamp = { by: asPerson, at: '2026-11-09T10:00:00.000Z' };

const mainBoard = (): Board => {
  const b = createBoard('main', 'Delivery');
  b.lanes = [
    { id: 'l1', title: 'Discovery', height: 240, valueCards: [] },
    { id: 'l2', title: 'Build', height: 240, valueCards: [] },
  ];
  return b;
};

/** A story map with columns `a` (feeds l1) and `b` (feeds l2), built the way the store builds one. */
const storyMap = (): Board => {
  const made = initStoryMap(createBoard('map', 'Map'), { linked: mainBoard() });
  if (Array.isArray(made)) throw new Error(made.join('; '));
  made.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
  let board = made;
  for (const [id, laneId] of [
    ['a', 'l1'],
    ['b', 'l2'],
  ] as const) {
    const cmd: Command = { type: 'storyMap.addColumn', column: { id, name: `Column ${id}` }, laneId };
    board = applyCommand(board, cmd, {
      actor: asPerson,
      ...ctx(),
      boardTypes: BUILT_IN_BOARD_TYPES,
      linkedLanes: () => ['l1', 'l2'],
    }).board;
  }
  return board;
};

const withCards = (board: Board, cards: Record<Id, [zoneId: Id, slot: number]>): Board => {
  const b = structuredClone(board);
  for (const [id, [zoneId, slot]] of Object.entries(cards)) {
    b.cards.push(cardFixture({ id, laneId: 'story', zoneId, x: slotX(b, zoneId), y: slotY(slot) }));
  }
  b.lanes[0]!.height = 2000;
  return b;
};

/** The flow point (relative to the board's origin) at the middle of `slot` in column `zoneId`. */
const pointAt = (board: Board, zoneId: Id, slot: number) => {
  const zone = board.zones.find((z) => z.id === zoneId)!;
  return {
    x: boardLayout(board).headerWidth + zone.x + GAP + CARD_W / 2,
    y: slotY(slot) + CARD_H / 2,
  };
};
const rectAt = (board: Board, zoneId: Id, slot: number) => {
  const p = pointAt(board, zoneId, slot);
  return { x: p.x - CARD_W / 2, y: p.y - CARD_H / 2, w: CARD_W, h: CARD_H };
};

describe('slotAt', () => {
  test('slotAt finds the column and slot under a point and null outside the columns', () => {
    const board = storyMap();
    expect(slotAt(board, pointAt(board, 'a', 0))).toEqual({ zoneId: 'a', slot: 0 });
    expect(slotAt(board, pointAt(board, 'b', 3))).toEqual({ zoneId: 'b', slot: 3 });
    // The value column to the left of the first column, and the column header row above the lane, are no slots.
    expect(slotAt(board, { x: 10, y: 100 })).toBeNull();
    expect(slotAt(board, { ...pointAt(board, 'a', 0), y: -5 })).toBeNull();
    // Past the last slot.
    expect(slotAt(board, { ...pointAt(board, 'a', 0), y: slotY(MAX_SLOTS) + 50 })).toBeNull();
  });

  test('a point between the middle of two slot rows belongs to the row whose band holds it', () => {
    const board = storyMap();
    const x = pointAt(board, 'a', 0).x;
    // A slot's band runs from half a gap above its card to half a gap above the next one's.
    expect(slotAt(board, { x, y: GAP / 2 })).toEqual({ zoneId: 'a', slot: 0 });
    expect(slotAt(board, { x, y: GAP / 2 + SLOT_PITCH - 1 })).toEqual({ zoneId: 'a', slot: 0 });
    expect(slotAt(board, { x, y: GAP / 2 + SLOT_PITCH })).toEqual({ zoneId: 'a', slot: 1 });
    expect(slotAt(board, { x, y: 1 })).toEqual({ zoneId: 'a', slot: 0 });
  });
});

describe('slotAt at the last slot', () => {
  test('the last slot is valid and the one after it is not', () => {
    const board = storyMap();
    const x = pointAt(board, 'a', 0).x;
    expect(slotAt(board, { x, y: slotY(MAX_SLOTS - 1) + CARD_H / 2 })).toEqual({ zoneId: 'a', slot: MAX_SLOTS - 1 });
    expect(slotAt(board, { x, y: slotY(MAX_SLOTS) })).toBeNull();
  });
});

describe('planStoryDrop', () => {
  test('a drop on a story map is one storyMap.place in the slot under the card', () => {
    const board = withCards(storyMap(), { s1: ['a', 0], s2: ['a', 1] });
    const plan = planStoryDrop(board, [{ cardId: 's2', rect: rectAt(board, 'b', 2) }]);
    expect(plan).toEqual({
      command: { type: 'storyMap.place', itemId: 's2', zoneId: 'b', slot: 2 },
      snapBack: [],
    });
  });

  test('a selection is one batch of places, top to bottom', () => {
    const board = withCards(storyMap(), { s1: ['a', 0], s2: ['a', 1], s3: ['a', 2] });
    const plan = planStoryDrop(board, [
      { cardId: 's3', rect: rectAt(board, 'b', 5) },
      { cardId: 's1', rect: rectAt(board, 'b', 1) },
      { cardId: 's2', rect: rectAt(board, 'b', 3) },
    ]);
    expect(plan.snapBack).toEqual([]);
    expect(plan.command).toEqual({
      type: 'batch',
      commands: [
        { type: 'storyMap.place', itemId: 's1', zoneId: 'b', slot: 1 },
        { type: 'storyMap.place', itemId: 's2', zoneId: 'b', slot: 3 },
        { type: 'storyMap.place', itemId: 's3', zoneId: 'b', slot: 5 },
      ],
    });
  });

  test('a drop outside the columns snaps back and sends nothing', () => {
    const board = withCards(storyMap(), { s1: ['a', 0], s2: ['a', 1] });
    const outside = { x: 10, y: 100, w: CARD_W, h: CARD_H };
    expect(planStoryDrop(board, [{ cardId: 's1', rect: outside }])).toEqual({ command: null, snapBack: ['s1'] });
    const mixed = planStoryDrop(board, [
      { cardId: 's1', rect: outside },
      { cardId: 's2', rect: rectAt(board, 'b', 0) },
    ]);
    expect(mixed.snapBack).toEqual(['s1']);
    expect(mixed.command).toEqual({ type: 'storyMap.place', itemId: 's2', zoneId: 'b', slot: 0 });
  });

  test('a card let go on its own slot, or one the board does not hold, snaps back without a command', () => {
    const board = withCards(storyMap(), { s1: ['a', 2] });
    expect(planStoryDrop(board, [{ cardId: 's1', rect: rectAt(board, 'a', 2) }])).toEqual({
      command: null,
      snapBack: ['s1'],
    });
    expect(planStoryDrop(board, [{ cardId: 'ghost', rect: rectAt(board, 'a', 0) }])).toEqual({
      command: null,
      snapBack: ['ghost'],
    });
  });

  test('a released item (a clone) is placed like a card', () => {
    const board = storyMap();
    const k: Clone = {
      id: 'k1',
      of: { boardId: 'main', cardId: 'm1' },
      laneId: 'story',
      zoneId: 'a',
      x: slotX(board, 'a'),
      y: slotY(0),
      createdBy: stamp,
    };
    const withClone = { ...board, clones: [k] };
    expect(planStoryDrop(withClone, [{ cardId: 'k1', rect: rectAt(withClone, 'b', 4) }]).command).toEqual({
      type: 'storyMap.place',
      itemId: 'k1',
      zoneId: 'b',
      slot: 4,
    });
  });
});

describe('storyCreate', () => {
  test('storyCreate inserts at the slot under the pointer', () => {
    const board = storyMap();
    expect(storyCreate(board, pointAt(board, 'b', 2), 'New story')).toEqual({
      type: 'storyMap.add',
      card: { title: 'New story' },
      zoneId: 'b',
      slot: 2,
    });
  });

  test('storyCreate answers null outside the columns', () => {
    expect(storyCreate(storyMap(), { x: 10, y: 100 }, 'Nope')).toBeNull();
  });
});

describe('slice', () => {
  test('sliceAt snaps to slot rows and clamps', () => {
    expect(sliceAt(sliceY(3))).toBe(3);
    expect(sliceAt(sliceY(3) + SLOT_PITCH * 0.4)).toBe(3);
    expect(sliceAt(sliceY(3) + SLOT_PITCH * 0.6)).toBe(4);
    expect(sliceAt(-500)).toBe(0);
    expect(sliceAt(1e9)).toBe(MAX_SLOTS);
    expect(sliceY(0)).toBe(GAP / 2);
    expect(sliceY(2)).toBe(2 * SLOT_PITCH + GAP / 2);
  });

  test('releaseCount counts unreleased cards above the line only', () => {
    let board = withCards(storyMap(), { s0: ['a', 0], s1: ['a', 1], s2: ['a', 2], t0: ['b', 0], t3: ['b', 3] });
    const k: Clone = {
      id: 'k1',
      of: { boardId: 'main', cardId: 'm1' },
      laneId: 'story',
      zoneId: 'a',
      x: slotX(board, 'a'),
      y: slotY(3),
      createdBy: stamp,
    };
    board = { ...board, clones: [k], storyMap: { ...board.storyMap!, slice: 3 } };
    // s0, s1, s2, t0 are above the line; the clone and t3 are not (and a clone is released already).
    expect(releaseCount(board)).toBe(4);
    expect(releaseCount({ ...board, storyMap: { ...board.storyMap!, slice: 0 } })).toBe(0);
    // A clone above the line is not counted either, and it holds its slot: s0 is gone here, the clone sits at slot 0.
    const high: Board = {
      ...board,
      cards: board.cards.filter((c) => c.id !== 's0'),
      clones: [{ ...k, y: slotY(0) }],
      storyMap: { ...board.storyMap!, slice: 4 },
    };
    expect(releaseCount(high)).toBe(4);
  });

  test('releaseCount leaves out a card in a column that feeds no lane', () => {
    const board = withCards(storyMap(), { s0: ['a', 0], t0: ['b', 0] });
    const { b: _unlinked, ...columns } = board.storyMap!.columns;
    const unlinked = { ...board, storyMap: { ...board.storyMap!, columns, slice: 2 } };
    expect(releaseCount(unlinked)).toBe(1);
  });

  test('releaseCount is zero for a board that is no story map', () => {
    expect(releaseCount(mainBoard())).toBe(0);
  });
});

describe('releasedNote and columnLaneTitle', () => {
  const view = (over: Partial<CloneView> = {}): CloneView => ({
    clone: {
      id: 'k1',
      of: { boardId: 'main', cardId: 'm1' },
      laneId: 'story',
      zoneId: 'a',
      x: 0,
      y: 0,
      createdBy: stamp,
    },
    card: cardFixture({ id: 'k1', laneId: 'story' }),
    gone: null,
    ownerTitle: 'Delivery',
    laneTitle: 'Discovery',
    ...over,
  });
  const mainWith = (laneId: Id): Board => ({
    ...mainBoard(),
    cards: [cardFixture({ id: 'm1', laneId, zoneId: null })],
  });

  test('releasedNote names the lane only when it differs', () => {
    const map = storyMap();
    // Column a feeds l1.
    expect(releasedNote(view(), map, mainWith('l1'))).toBeNull();
    expect(releasedNote(view(), map, mainWith('l2'))).toEqual({ laneTitle: 'Build' });
  });

  test('releasedNote says nothing without the main board, a main card, or a column link', () => {
    const map = storyMap();
    expect(releasedNote(view(), map, undefined)).toBeNull();
    expect(releasedNote(view({ gone: 'card', card: null, laneTitle: null }), map, mainWith('l2'))).toBeNull();
    expect(releasedNote(view(), map, mainBoard())).toBeNull();
    const k = view();
    expect(releasedNote({ ...k, clone: { ...k.clone, zoneId: 'nowhere' } }, map, mainWith('l2'))).toBeNull();
  });

  test("columnLaneTitle follows the main board's lane title", () => {
    const map = storyMap();
    const main = mainBoard();
    expect(columnLaneTitle(map, 'a', main)).toBe('Discovery');
    expect(columnLaneTitle(map, 'b', main)).toBe('Build');
    const renamed = { ...main, lanes: main.lanes.map((l) => (l.id === 'l1' ? { ...l, title: 'Framing' } : l)) };
    expect(columnLaneTitle(map, 'a', renamed)).toBe('Framing');
  });

  test('columnLaneTitle is null while the main board is missing, or for an unlinked column or lane', () => {
    const map = storyMap();
    expect(columnLaneTitle(map, 'a', undefined)).toBeNull();
    expect(columnLaneTitle(map, 'nowhere', mainBoard())).toBeNull();
    expect(columnLaneTitle(map, 'a', { ...mainBoard(), lanes: [] })).toBeNull();
    expect(columnLaneTitle(mainBoard(), 'a', mainBoard())).toBeNull();
  });
});

describe('storyMains', () => {
  const boards = (main: Board | 'loading' | null): ReadonlyMap<Id, Board | 'loading'> =>
    new Map<Id, Board | 'loading'>([['map', storyMap()], ...(main ? [['main', main] as const] : [])]);
  const delivery = (): Board => ({ ...mainBoard(), id: 'main' });
  const linked = (): Board => {
    const m = storyMap();
    return { ...m, id: 'map', storyMap: { ...m.storyMap!, mainBoardId: 'main' } };
  };
  const all = (main: Board | 'loading' | null) =>
    new Map<Id, Board | 'loading'>([['map', linked()], ...(main ? [['main', main] as const] : [])]);

  test("names each story map's main board by title and lanes", () => {
    const mains = storyMains(all(delivery()));
    expect(mains.get('map')).toEqual({
      title: 'Delivery',
      lanes: [
        { id: 'l1', title: 'Discovery' },
        { id: 'l2', title: 'Build' },
      ],
    });
  });

  test('a main board still loading, or missing, gives no entry', () => {
    expect(storyMains(all('loading')).has('map')).toBe(false);
    expect(storyMains(all(null)).has('map')).toBe(false);
    expect(storyMains(boards(null)).size).toBe(0);
  });

  test('keeps the entry, and the whole map, while the titles are the same (a main card changing renders nothing)', () => {
    const first = storyMains(all(delivery()));
    const main = delivery();
    main.cards.push(cardFixture({ id: 'x' }));
    expect(storyMains(all(main), first)).toBe(first);
    const renamed = { ...delivery(), lanes: delivery().lanes.map((l) => ({ ...l, title: 'Z' })) };
    const second = storyMains(all(renamed), first);
    expect(second).not.toBe(first);
    expect(second.get('map')?.lanes[0]?.title).toBe('Z');
  });

  test('a canvas without story maps answers one constant', () => {
    const plain = new Map<Id, Board | 'loading'>([['main', delivery()]]);
    expect(storyMains(plain)).toBe(storyMains(new Map([['other', delivery()]])));
  });
});

describe('releasedNote cost', () => {
  const noted = () => {
    const main = mainBoard();
    main.cards = [cardFixture({ id: 'c1', laneId: 'l2' }), cardFixture({ id: 'c2', laneId: 'l2' })];
    const map = storyMap();
    const clone: Clone = {
      id: 'k1',
      of: { boardId: main.id, cardId: 'c1' },
      laneId: 'story',
      zoneId: 'a',
      x: 0,
      y: 0,
      createdBy: stamp,
    };
    const view = { clone, card: null, gone: null, ownerTitle: 'Delivery', laneTitle: 'Build' } as CloneView;
    return { main, map, view };
  };
  /** The board with its cards behind a Proxy that counts `find` and `map` (the index build). */
  const spied = (main: Board) => {
    const calls = { find: 0, map: 0 };
    const cards = new Proxy(main.cards, {
      get(target, key, receiver) {
        if (key === 'find') calls.find++;
        if (key === 'map') calls.map++;
        return Reflect.get(target, key, receiver);
      },
    });
    return { board: { ...main, cards }, calls };
  };

  test('looks the main card up in the shared index: never a scan, one index per board object', () => {
    const { main, map, view } = noted();
    const { board, calls } = spied(main);
    expect(releasedNote(view, map, board)).toEqual({ laneTitle: 'Build' });
    for (let i = 0; i < 5; i++) releasedNote(view, map, board);
    expect(calls.find).toBe(0);
    expect(calls.map).toBe(1);
    const next = spied(structuredClone(main));
    releasedNote(view, map, next.board);
    releasedNote(view, map, next.board);
    expect(next.calls).toEqual({ find: 0, map: 1 });
  });
});

describe('storyMapId', () => {
  test('is the main board id and "-map", then "-map-2", "-map-3" … when taken', () => {
    expect(storyMapId('delivery', new Set())).toBe('delivery-map');
    expect(storyMapId('delivery', new Set(['delivery-map']))).toBe('delivery-map-2');
    expect(storyMapId('delivery', new Set(['delivery-map', 'delivery-map-2']))).toBe('delivery-map-3');
  });

  test("is cut to a board id's length by shortening the main part, not the suffix", () => {
    const long = 'a'.repeat(63);
    const id = storyMapId(long, new Set());
    expect(id).toHaveLength(63);
    expect(id.endsWith('-map')).toBe(true);
    const second = storyMapId(long, new Set([id]));
    expect(second).toHaveLength(63);
    expect(second.endsWith('-map-2')).toBe(true);
    expect(second).not.toBe(id);
  });
});

describe('storyMapsOf', () => {
  const boards = (): Map<Id, Board | 'loading'> => {
    const map = storyMap();
    return new Map<Id, Board | 'loading'>([
      ['main', mainBoard()],
      ['map', map],
      ['gone-map', 'loading'],
    ]);
  };

  test('names each story map by its main board; a board still loading names nothing', () => {
    expect(storyMapsOf(boards())).toEqual(new Map([['main', 'map']]));
  });

  test('keeps its identity while the answer is the same, and is one constant without story maps', () => {
    const first = storyMapsOf(boards());
    expect(storyMapsOf(boards(), first)).toBe(first);
    const none = storyMapsOf(new Map([['main', mainBoard()]]));
    expect(storyMapsOf(new Map([['other', mainBoard()]]))).toBe(none);
  });
});

describe('slotTargetFor', () => {
  const board = () => withCards(storyMap(), { s1: ['a', 0], s2: ['a', 1] });
  const centre = (zoneId: Id, slot: number) => rectAt(board(), zoneId, slot);

  test('names the slot under the pointer while a card of this story map is dragged', () => {
    expect(slotTargetFor(board(), [{ boardId: 'map', cardId: 's1' }], centre('b', 3))).toEqual({
      boardId: 'map',
      zoneId: 'b',
      slot: 3,
    });
    // A taken slot too: that is where it inserts.
    expect(slotTargetFor(board(), [{ boardId: 'map', cardId: 's1' }], centre('a', 1))).toMatchObject({ slot: 1 });
  });

  test('is null outside the columns', () => {
    expect(slotTargetFor(board(), [{ boardId: 'map', cardId: 's1' }], { x: 5, y: 5, w: CARD_W, h: CARD_H })).toBeNull();
  });

  test('is null when the drop would be a no-op: the one dragged card on its own slot', () => {
    expect(slotTargetFor(board(), [{ boardId: 'map', cardId: 's1' }], centre('a', 0))).toBeNull();
  });

  test('is null when the drop would be refused: a card of another board', () => {
    expect(slotTargetFor(board(), [{ boardId: 'main', cardId: 'c1' }], centre('b', 3))).toBeNull();
    expect(
      slotTargetFor(
        board(),
        [
          { boardId: 'map', cardId: 's1' },
          { boardId: 'main', cardId: 'c1' },
        ],
        centre('b', 3),
      ),
    ).toBeNull();
  });

  test('names the slot for cards sent from a brainstorm board, but not when mixed with the map own', () => {
    const sends = (id: Id) => id === 'brain';
    expect(slotTargetFor(board(), [{ boardId: 'brain', cardId: 'x1' }], centre('b', 3), sends)).toEqual({
      boardId: 'map',
      zoneId: 'b',
      slot: 3,
    });
    expect(
      slotTargetFor(
        board(),
        [
          { boardId: 'brain', cardId: 'x1' },
          { boardId: 'map', cardId: 's1' },
        ],
        centre('b', 3),
        sends,
      ),
    ).toBeNull();
  });

  test('is null on a board that is not a story map', () => {
    expect(
      slotTargetFor(mainBoard(), [{ boardId: 'main', cardId: 'c1' }], { x: 300, y: 100, w: CARD_W, h: CARD_H }),
    ).toBeNull();
  });

  test('a card grabbed off-centre is outlined at the slot the drop takes: its centre decides, not an edge', () => {
    const b = board();
    const itemId = 's1';
    for (const dy of [-60, -30, -10, 0, 10, 30, 60, 90]) {
      const rect = { ...rectAt(b, 'b', 3), y: rectAt(b, 'b', 3).y + dy };
      const dropped = planStoryDrop(b, [{ cardId: itemId, rect }]).command;
      const outlined = slotTargetFor(b, [{ boardId: 'map', cardId: itemId }], rect);
      expect(outlined?.slot).toBe(dropped?.type === 'storyMap.place' ? dropped.slot : undefined);
    }
    // A card whose top edge is in slot 2 but whose centre is in slot 3.
    const low = { ...rectAt(b, 'b', 3), y: rectAt(b, 'b', 3).y - 40 };
    expect(slotTargetFor(b, [{ boardId: 'map', cardId: itemId }], low)?.slot).toBe(3);
  });
});
