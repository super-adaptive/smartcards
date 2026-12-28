import { describe, expect, test, vi } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import type { Clone } from '../../shared/clones';
import { boardLayout, CARD_H, CARD_W } from '../../shared/layout';
import { slotX, slotY } from '../../shared/storyMap';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import type { CardFlowNode } from './CardNode';
import {
  archivedSendText,
  cardTargets,
  cloneDrops,
  crossDrop,
  didNotFitText,
  dropAcross,
  dropChoices,
  letGo,
  menuCloneCommand,
  menuMovePlace,
  moveDrops,
  NO_CARDS_ONTO_STORY_MAP,
  placeRefusedText,
  STORY_CARDS_REACH_MAIN_BY_RELEASE,
  sendNeedsAdminText,
} from './cloneActing';
import { dragMode } from './dragMode';

const stamp = { by: asPerson, at: '2026-11-09T10:00:00.000Z' };
const shown: Clone = {
  id: 'k1',
  of: { boardId: 'a', cardId: 'c1' },
  laneId: 'lane-a',
  zoneId: null,
  x: 0,
  y: 0,
  createdBy: stamp,
};
const host: Board = { ...makeBoard(), id: 'b', clones: [shown] };
const node = (boardId: string, id: string, clone?: boolean) =>
  ({
    id: `${boardId}/${id}`,
    position: { x: 10, y: 20 },
    data: { boardId, card: cardFixture({ id }), ...(clone && { clone: { of: { boardId: 'a', cardId: 'c9' } } }) },
  }) as unknown as CardFlowNode;
const rectOf = () => ({ x: 1, y: 2, w: 3, h: 4 });

describe('cloneDrops', () => {
  test('a dropped card of another board becomes a drop of that card, where it was let go', () => {
    expect(cloneDrops(host, [node('a', 'c2')], rectOf)).toEqual([
      { of: { boardId: 'a', cardId: 'c2' }, rect: { x: 1, y: 2, w: 3, h: 4 } },
    ]);
  });

  test('a clone in the selection snaps back (it is no drop), and so does a card the host already shows', () => {
    expect(cloneDrops(host, [node('a', 'k9', true), node('a', 'c1')], rectOf)).toEqual([]);
  });

  test('a card of the host itself is no drop', () => {
    expect(cloneDrops(host, [node('b', 'h1')], rectOf)).toEqual([]);
  });
});

describe('crossDrop', () => {
  const main = (id: string): Board => ({ ...makeBoard(), id, title: id });
  const storyMap = (id: string, mainBoardId: string): Board => ({
    ...makeBoard(),
    id,
    title: id,
    type: 'story-map',
    storyMap: { mainBoardId, columns: {}, slice: 0 },
  });
  const decide = (home: Board, host: Board) => crossDrop(home, host, BUILT_IN_BOARD_TYPES);

  test('crossDrop refuses every drop from or onto a story map and clones main to main', () => {
    const delivery = main('delivery');
    const other = main('other');
    const map = storyMap('delivery-map', 'delivery');
    const unrelated = storyMap('other-map', 'other');
    // A story map card onto its own main board, onto another main board and onto another story map.
    expect(decide(map, delivery)).toEqual({ refused: STORY_CARDS_REACH_MAIN_BY_RELEASE });
    expect(decide(map, other)).toEqual({ refused: STORY_CARDS_REACH_MAIN_BY_RELEASE });
    expect(decide(map, unrelated)).toEqual({ refused: STORY_CARDS_REACH_MAIN_BY_RELEASE });
    // A main card onto its story map and onto an unrelated story map.
    expect(decide(delivery, map)).toEqual({ refused: NO_CARDS_ONTO_STORY_MAP });
    expect(decide(delivery, unrelated)).toEqual({ refused: NO_CARDS_ONTO_STORY_MAP });
    // Main to main is PR 9's clone.
    expect(decide(delivery, other)).toBe('clone');
  });

  test("the words of the two refusals are the design's", () => {
    expect(STORY_CARDS_REACH_MAIN_BY_RELEASE).toBe('Cards reach the main board by releasing a slice');
    expect(NO_CARDS_ONTO_STORY_MAP).toBe('A story map takes no cards from other boards');
  });

  test('a board of a type this build does not know is dropped on as a main board is', () => {
    const odd: Board = { ...main('odd'), type: 'kanban' };
    expect(decide(main('a'), odd)).toBe('clone');
  });
});

describe('moveDrops', () => {
  test('the real cards of home are moved, also one the host already shows as a clone; clones and other boards are not', () => {
    const home: Board = { ...makeBoard(), id: 'a' };
    expect(moveDrops(home, [node('a', 'c1'), node('a', 'c2'), node('a', 'k9', true), node('b', 'h1')], rectOf)).toEqual(
      [
        { cardId: 'c1', rect: { x: 1, y: 2, w: 3, h: 4 } },
        { cardId: 'c2', rect: { x: 1, y: 2, w: 3, h: 4 } },
      ],
    );
  });
});

describe('dropChoices (M10)', () => {
  const main = (id: string): Board => ({ ...makeBoard(), id, title: id });
  const map: Board = {
    ...main('map'),
    type: 'story-map',
    storyMap: { mainBoardId: 'a', columns: {}, slice: 0 },
  };
  const both = { writeHome: true, writeHost: true };

  test('an editor of both boards may move and clone', () => {
    expect(dropChoices(main('a'), main('b'), [node('a', 'c2')], both)).toEqual({ move: true, clone: true });
  });

  test('a viewer of home may only clone', () => {
    expect(dropChoices(main('a'), main('b'), [node('a', 'c2')], { writeHome: false, writeHost: true })).toEqual({
      move: false,
      clone: true,
    });
  });

  test('a viewer of the host may do neither, and is told why', () => {
    expect(dropChoices(main('a'), main('b'), [node('a', 'c2')], { writeHome: true, writeHost: false })).toEqual({
      move: false,
      clone: false,
      refused: placeRefusedText('b'),
    });
  });

  test('a story map, either way, offers neither and says its words', () => {
    expect(dropChoices(map, main('a'), [node('map', 'm1')], both)).toEqual({
      move: false,
      clone: false,
      refused: STORY_CARDS_REACH_MAIN_BY_RELEASE,
    });
    expect(dropChoices(main('a'), map, [node('a', 'c1')], both)).toEqual({
      move: false,
      clone: false,
      refused: NO_CARDS_ONTO_STORY_MAP,
    });
  });

  test('clones in the drag are ignored: a drag of only clones offers nothing and says nothing', () => {
    expect(dropChoices(main('a'), main('b'), [node('a', 'k9', true)], both)).toEqual({ move: false, clone: false });
  });

  test('a card the host already shows may move (the server removes that clone) but not be cloned again', () => {
    expect(dropChoices(main('a'), host, [node('a', 'c1')], both)).toEqual({ move: true, clone: false });
  });
});

describe('dropAcross', () => {
  const map: Board = {
    ...makeBoard(),
    id: 'map',
    title: 'Map',
    type: 'story-map',
    storyMap: { mainBoardId: 'main', columns: {}, slice: 0 },
  };
  const main: Board = { ...makeBoard(), id: 'main', title: 'Main' };
  const both = { writeHome: true, writeHost: true };
  const scope = (board: Board) => ({
    board,
    handlers: { snapBack: vi.fn(), notice: vi.fn(), placeClones: vi.fn(), moveCards: vi.fn() },
  });

  test('cards cross between a story map and other boards only by release: both directions snap back with the notice and offer nothing', () => {
    const home = scope(map);
    const host = scope(main);
    expect(dropAcross(home, host, [node('map', 'm1')], rectOf, both)).toBeNull();
    expect(home.handlers.snapBack).toHaveBeenCalledTimes(1);
    expect(home.handlers.notice).toHaveBeenCalledWith(STORY_CARDS_REACH_MAIN_BY_RELEASE);
    expect(host.handlers.placeClones).not.toHaveBeenCalled();

    const mainHome = scope(main);
    const mapHost = scope(map);
    expect(dropAcross(mainHome, mapHost, [node('main', 'c1')], rectOf, both)).toBeNull();
    expect(mainHome.handlers.snapBack).toHaveBeenCalledTimes(1);
    expect(mainHome.handlers.notice).toHaveBeenCalledWith(NO_CARDS_ONTO_STORY_MAP);
    expect(mapHost.handlers.moveCards).not.toHaveBeenCalled();
  });

  test('main to main snaps the cards back and offers both; nothing is sent until one is picked', () => {
    const home = scope(main);
    const host = scope({ ...makeBoard(), id: 'other', title: 'Other' });
    const offer = dropAcross(home, host, [node('main', 'c1')], rectOf, both);
    expect(home.handlers.snapBack).toHaveBeenCalledTimes(1);
    expect(home.handlers.notice).not.toHaveBeenCalled();
    expect(offer?.move).toBeTypeOf('function');
    expect(offer?.clone).toBeTypeOf('function');
    expect(host.handlers.placeClones).not.toHaveBeenCalled();
    expect(home.handlers.moveCards).not.toHaveBeenCalled();
    offer?.clone?.();
    expect(host.handlers.placeClones).toHaveBeenCalledWith([
      { of: { boardId: 'main', cardId: 'c1' }, rect: { x: 1, y: 2, w: 3, h: 4 } },
    ]);
  });

  test('Move sends the home board one move with the places the host lanes give, keyed by card', () => {
    const home = scope(main);
    const other = { ...makeBoard(), id: 'other', title: 'Other' };
    const host = scope(other);
    const lane = other.lanes[0]!;
    // A card let go inside the first lane, past the header: it lands where it was let go, in the host's coordinates.
    const inLane = () => ({ x: 400, y: 30, w: 220, h: 120 });
    const offer = dropAcross(home, host, [node('main', 'c1'), node('main', 'k9', true)], inLane, both);
    offer?.move?.();
    expect(home.handlers.moveCards).toHaveBeenCalledTimes(1);
    const [to, places] = home.handlers.moveCards.mock.calls[0]!;
    expect(to).toBe('other');
    expect(places).toEqual([{ cardId: 'c1', laneId: lane.id, zoneId: 'must', x: 140, y: 30 }]);
  });

  test('a viewer of home is offered only Clone', () => {
    const offer = dropAcross(
      scope(main),
      scope({ ...makeBoard(), id: 'o', title: 'O' }),
      [node('main', 'c1')],
      rectOf,
      {
        writeHome: false,
        writeHost: true,
      },
    );
    expect(offer?.move).toBeUndefined();
    expect(offer?.clone).toBeTypeOf('function');
  });

  // A rect per card id: c1 inside the first lane, c2 left in the header column (no lane takes it).
  const rects = (n: CardFlowNode) =>
    n.data.card.id === 'c2' ? { x: 0, y: 30, w: 220, h: 120 } : { x: 400, y: 30, w: 220, h: 120 };

  test('a move that leaves cards outside every lane sends the rest and says how many did not fit', () => {
    const home = scope(main);
    const host = scope({ ...makeBoard(), id: 'other', title: 'Other' });
    dropAcross(home, host, [node('main', 'c1'), node('main', 'c2')], rects, both)?.move?.();
    expect(home.handlers.moveCards).toHaveBeenCalledTimes(1);
    expect(home.handlers.moveCards.mock.calls[0]![1].map((p: { cardId: string }) => p.cardId)).toEqual(['c1']);
    expect(home.handlers.notice).toHaveBeenCalledWith("1 card didn't fit a lane on Other");
  });

  test('a move where no card gets a place sends nothing and says so', () => {
    const home = scope(main);
    const host = scope({ ...makeBoard(), id: 'other', title: 'Other' });
    const header = () => ({ x: 0, y: 30, w: 220, h: 120 });
    dropAcross(home, host, [node('main', 'c2'), node('main', 'c3')], header, both)?.move?.();
    expect(home.handlers.moveCards).not.toHaveBeenCalled();
    expect(home.handlers.notice).toHaveBeenCalledWith("2 cards didn't fit a lane on Other");
  });

  test('the words of a card that did not fit', () => {
    expect(didNotFitText(1, 'B')).toBe("1 card didn't fit a lane on B");
    expect(didNotFitText(3, 'B')).toBe("3 cards didn't fit a lane on B");
  });

  test('let go with ⌥ over a board that takes a clone: the clone is placed at once and no pop-up opens', () => {
    const home = scope(main);
    const host = scope({ ...makeBoard(), id: 'other', title: 'Other' });
    const offer = dropAcross(home, host, [node('main', 'c1')], rectOf, both);
    const open = vi.fn();
    letGo(offer, dragMode(true, 'other', 'main', true), open);
    expect(host.handlers.placeClones).toHaveBeenCalledTimes(1);
    expect(home.handlers.moveCards).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  test('let go without ⌥: the pop-up opens with the offer and nothing is sent', () => {
    const home = scope(main);
    const host = scope({ ...makeBoard(), id: 'other', title: 'Other' });
    const offer = dropAcross(home, host, [node('main', 'c1')], rectOf, both);
    const open = vi.fn();
    letGo(offer, dragMode(false, 'other', 'main', true), open);
    expect(open).toHaveBeenCalledWith(offer);
    expect(host.handlers.placeClones).not.toHaveBeenCalled();
  });

  test('let go with ⌥ where only Move is offered: the pop-up opens (⌥ never moves)', () => {
    const offer = { move: vi.fn() };
    const open = vi.fn();
    letGo(offer, 'clone', open);
    expect(open).toHaveBeenCalledWith(offer);
    expect(offer.move).not.toHaveBeenCalled();
    letGo(null, 'clone', open);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('menu move and clone commands', () => {
  const withColumns: Board = {
    ...makeBoard(),
    id: 'b',
    zones: [
      { id: 'must', name: 'Must', x: 0, width: 900 },
      { id: 'nice', name: 'Nice', x: 900, width: 500 },
    ],
  };
  test('a move lands in the column it sits in, at the default point', () => {
    const place = menuMovePlace(withColumns, 'c2', 'lane-b');
    expect(place).toMatchObject({ cardId: 'c2', laneId: 'lane-b', zoneId: 'must' });
    expect(place.x).toBeGreaterThanOrEqual(0);
  });
  test('a clone is added with the same lane, zone and point', () => {
    const cmd = menuCloneCommand(withColumns, { boardId: 'a', cardId: 'c2' }, 'lane-b');
    const place = menuMovePlace(withColumns, 'c2', 'lane-b');
    expect(cmd).toEqual({
      type: 'clone.add',
      clone: { of: { boardId: 'a', cardId: 'c2' }, laneId: 'lane-b', zoneId: 'must', x: place.x, y: place.y },
    });
  });
  test('a board without columns keeps no zone', () => {
    expect(menuMovePlace({ ...withColumns, zones: [] }, 'c2', 'lane-a').zoneId).toBeNull();
  });
});

describe('cardTargets (M12)', () => {
  const main = (id: string, extra: Partial<Board> = {}): Board => ({ ...makeBoard(), id, title: `T-${id}`, ...extra });
  const map = main('map', { type: 'story-map', storyMap: { mainBoardId: 'a', columns: {}, slice: 0 } });
  const may = (ids: string[]) => (id: string) => ids.includes(id);
  const home = main('a');
  const card = cardFixture({ id: 'c2' });

  test('lists the boards the viewer may write, with their open lanes by name', () => {
    const closedLane = {
      ...home.lanes[1]!,
      valueCards: [{ id: 'v1', title: 'V', achieved: stamp }],
    } as unknown as Board['lanes'][number];
    const b = main('b', { lanes: [home.lanes[0]!, closedLane] });
    const out = cardTargets(home, [home, b, main('c')], card, true, may(['b']));
    expect(out).toEqual([
      { boardId: 'b', title: 'T-b', lanes: [{ id: 'lane-a', name: 'Lane A' }], move: true, clone: true },
    ]);
  });

  test('a story map offers neither; a board already showing the card offers no clone', () => {
    const shownOn = main('b', { clones: [{ ...shown, of: { boardId: 'a', cardId: 'c2' } }] });
    expect(cardTargets(home, [map], card, true, may(['map']))).toEqual([]);
    expect(cardTargets(home, [shownOn], card, true, may(['b']))[0]).toMatchObject({ move: true, clone: false });
  });

  test('a viewer of home may only clone', () => {
    expect(cardTargets(home, [main('b')], card, false, may(['b']))[0]).toMatchObject({ move: false, clone: true });
  });
});

describe('sending from a brainstorm board (§8)', () => {
  const brain: Board = { ...makeBoard(), id: 'br', title: 'Ideas', type: 'brainstorm' };
  const main: Board = { ...makeBoard(), id: 'main', title: 'Main' };
  const admin = { writeHome: true, writeHost: true, adminHome: true };
  const scope = (board: Board) => ({
    board,
    handlers: { snapBack: vi.fn(), notice: vi.fn(), placeClones: vi.fn(), moveCards: vi.fn() },
  });
  // A story map the way the store builds one: lane `story`, columns a and b.
  const map: Board = {
    ...makeBoard(),
    id: 'map',
    title: 'Map',
    type: 'story-map',
    lanes: [{ id: 'story', title: 'Story map', height: 2000, valueCards: [] }],
    zones: [
      { id: 'a', name: 'A', x: 0, width: 300 },
      { id: 'b', name: 'B', x: 300, width: 300 },
    ],
    storyMap: { mainBoardId: 'main', columns: { a: 'lane-a', b: 'lane-b' }, slice: 0 },
  };
  const header = boardLayout(map).headerWidth;

  test('a drop from a brainstorm board onto a main board sends at once: only Move is offered, flagged as a send', () => {
    expect(dropChoices(brain, main, [node('br', 's1')], admin)).toEqual({ move: true, clone: false, send: true });
  });

  test('a brainstorm board never clones elsewhere, so ⌥ has nothing to place', () => {
    const offer = dropAcross(
      scope(brain),
      scope(main),
      [node('br', 's1')],
      () => ({ x: 400, y: 30, w: 220, h: 120 }),
      admin,
    );
    expect(offer?.clone).toBeUndefined();
    expect(offer?.send).toBe(true);
  });

  test('letGo sends without opening the drop pop-up, whatever ⌥ says', () => {
    const move = vi.fn();
    const open = vi.fn();
    letGo({ move, send: true }, dragMode(false, 'main', 'br', false), open);
    letGo({ move, send: true }, dragMode(true, 'main', 'br', true), open);
    expect(move).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
  });

  test('a send needs board admin of the brainstorm board and write on the target, and says which is missing', () => {
    const c = dropChoices(brain, main, [node('br', 's1')], { writeHome: true, writeHost: true, adminHome: false });
    expect(c).toEqual({ move: false, clone: false, refused: sendNeedsAdminText('Ideas') });
    const d = dropChoices(brain, main, [node('br', 's1')], { writeHome: true, writeHost: false, adminHome: true });
    expect(d).toEqual({ move: false, clone: false, refused: placeRefusedText('Main') });
  });

  test('an archived brainstorm board sends nothing', () => {
    const old = { ...brain, archived: stamp };
    const c = dropChoices(old, main, [node('br', 's1')], admin);
    expect(c.move).toBe(false);
    expect(c.refused).toBe(archivedSendText('Ideas'));
  });

  test('a refused send shows its message in the notice and snaps the card back', () => {
    const home = scope(brain);
    const offer = dropAcross(home, scope(main), [node('br', 's1')], rectOf, { ...admin, adminHome: false });
    expect(offer).toBeNull();
    expect(home.handlers.snapBack).toHaveBeenCalledTimes(1);
    expect(home.handlers.notice).toHaveBeenCalledWith(sendNeedsAdminText('Ideas'));
  });

  test('onto a story map each card lands in the slot under its centre, as a slot rect', () => {
    const home = scope(brain);
    const offer = dropAcross(
      home,
      scope(map),
      [node('br', 's1')],
      // Centre inside column b at slot 2.
      () => ({ x: 360 + header, y: slotY(2), w: CARD_W, h: CARD_H }),
      admin,
    );
    offer?.move?.();
    const [to, places] = home.handlers.moveCards.mock.calls[0]!;
    expect(to).toBe('map');
    expect(places).toEqual([{ cardId: 's1', laneId: 'story', zoneId: 'b', x: slotX(map, 'b'), y: slotY(2) }]);
  });

  test('two cards let go on one slot take it and the next, top first', () => {
    const home = scope(brain);
    const at = (n: CardFlowNode) => ({
      x: 30 + header,
      y: n.data.card.id === 's1' ? slotY(0) : slotY(0) + 10,
      w: CARD_W,
      h: CARD_H,
    });
    dropAcross(home, scope(map), [node('br', 's1'), node('br', 's2')], at, admin)?.move?.();
    const places = home.handlers.moveCards.mock.calls[0]![1] as { cardId: string; y: number }[];
    expect(places.map((p) => [p.cardId, p.y])).toEqual([
      ['s1', slotY(0)],
      ['s2', slotY(1)],
    ]);
  });

  test('a card let go outside the columns of a story map stays home and the notice counts it', () => {
    const home = scope(brain);
    dropAcross(home, scope(map), [node('br', 's1')], () => ({ x: 0, y: 30, w: CARD_W, h: CARD_H }), admin)?.move?.();
    expect(home.handlers.moveCards).not.toHaveBeenCalled();
    expect(home.handlers.notice).toHaveBeenCalledWith("1 card didn't fit a lane on Map");
  });

  test('the menu offers Send only to boards the viewer may send to', () => {
    const t = cardTargets(brain, [main, map], cardFixture({ id: 's1' }), true, () => true, undefined, true);
    expect(t.map((x) => [x.boardId, x.move, x.clone, x.send])).toEqual([
      ['main', true, false, true],
      ['map', true, false, true],
    ]);
    expect(cardTargets(brain, [main], cardFixture({ id: 's1' }), true, () => true, undefined, false)).toEqual([]);
  });
});
