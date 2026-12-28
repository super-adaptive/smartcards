import { describe, expect, test } from 'vitest';
import type { Clone } from '../../shared/clones';
import { applyCommand } from '../../shared/commands';
import type { Rect } from '../../shared/layout';
import { asPerson, cardFixture, ctx, makeBoard } from '../../shared/testing';
import type { Board, Command, Id } from '../../shared/types';
import { boardsInView } from '../live/subscriptions';
import {
  type CloneBoards,
  type CloneView,
  clonedOn,
  clonedOnText,
  cloneMarkText,
  cloneOwners,
  cloneTarget,
  cloneViews,
  farClones,
  goneText,
} from './clones';

const stamp = { by: asPerson, at: '2026-11-09T10:00:00.000Z' };
const clone = (id: Id, of: { boardId: Id; cardId: Id }, over: Partial<Clone> = {}): Clone => ({
  id,
  of,
  laneId: 'lane-b',
  zoneId: 'nice',
  x: 40,
  y: 60,
  createdBy: stamp,
  ...over,
});

const owner = (): Board => ({
  ...makeBoard(),
  id: 'prep',
  title: 'Prep',
  cards: [
    cardFixture({ id: 'p1', title: 'Order trays', statusId: 'in-progress', description: 'Thirty trays' }),
    cardFixture({ id: 'p2', title: 'Book room' }),
  ],
});
const host = (clones: Clone[]): Board => ({ ...makeBoard(), id: 'host', title: 'Host', clones });

/** The next board the way the feed makes it: `applyCommand` on the previous one, which clones the whole board. */
const next = (board: Board, command: Command): Board =>
  applyCommand(board, command, { actor: asPerson, ...ctx() }).board;

const boardsOf = (...boards: (Board | [Id, 'loading'])[]): CloneBoards =>
  new Map<Id, Board | 'loading'>(boards.map((b) => (Array.isArray(b) ? b : [b.id, b])));

describe('cloneViews', () => {
  test("gives the owner's card at the clone's place", () => {
    const k = clone('k1', { boardId: 'prep', cardId: 'p1' });
    const view = cloneViews(boardsOf(owner(), host([k]))).get('host')?.[0];
    expect(view?.gone).toBeNull();
    expect(view?.card).toMatchObject({
      id: 'k1',
      title: 'Order trays',
      statusId: 'in-progress',
      description: 'Thirty trays',
      laneId: 'lane-b',
      zoneId: 'nice',
      x: 40,
      y: 60,
    });
    expect(view?.ownerTitle).toBe('Prep');
    expect(view?.laneTitle).toBe('Lane A');
    expect(view?.clone).toEqual(k);
  });

  test('draws a placeholder only for a loaded board', () => {
    const ks = [
      clone('deleted', { boardId: 'prep', cardId: 'nope' }),
      clone('loading', { boardId: 'busy', cardId: 'x' }),
      clone('away', { boardId: 'away', cardId: 'x' }),
    ];
    const views = cloneViews(boardsOf(owner(), ['busy', 'loading'], host(ks))).get('host') ?? [];
    expect(views.map((v) => [v.clone.id, v.gone, v.card])).toEqual([
      ['deleted', 'card', null],
      ['away', 'board', null],
    ]);
    expect(views[0]?.ownerTitle).toBe('Prep');
    expect(views[0]?.laneTitle).toBeNull();
  });

  test('keeps view identity when nothing it shows changed', () => {
    const k1 = clone('k1', { boardId: 'prep', cardId: 'p1' });
    const k2 = clone('k2', { boardId: 'prep', cardId: 'p2' });
    const h = host([k1, k2]);
    const o = owner();
    const first = cloneViews(boardsOf(o, h));
    // Another card changed: every board object is new (the feed clones it), the two views are not.
    const o2 = next(o, { type: 'card.setStatus', cardId: 'p2', statusId: 'done' });
    const h2 = next(h, { type: 'lane.create', lane: { id: 'l9', title: 'L9', height: 240 } });
    expect(o2.cards[0]).not.toBe(o.cards[0]);
    const second = cloneViews(boardsOf(o2, h2), first);
    expect(second.get('host')?.[0]).toBe(first.get('host')?.[0]);
    expect(second.get('host')?.[1]).not.toBe(first.get('host')?.[1]);
    expect(second.get('host')?.[1]?.card?.statusId).toBe('done');
    // Nothing shown changed: the host's array and the whole map are kept.
    const o3 = next(o2, { type: 'lane.create', lane: { id: 'l9', title: 'L9', height: 240 } });
    const third = cloneViews(boardsOf(o3, structuredClone(h2)), second);
    expect(third.get('host')).toBe(second.get('host'));
    expect(third).toBe(second);
  });

  test('a canvas without clones gives one constant result', () => {
    const a = cloneViews(boardsOf(owner(), host([])));
    expect(a.size).toBe(0);
    expect(cloneViews(boardsOf(owner()))).toBe(a);
    expect(clonedOn(boardsOf(owner()))).toBe(clonedOn(boardsOf(owner(), host([]))));
  });
});

describe('clonedOn', () => {
  test('lists the hosts per card and keeps identity', () => {
    const k1 = clone('k1', { boardId: 'prep', cardId: 'p1' });
    const k2 = clone('k2', { boardId: 'prep', cardId: 'p1' }, { x: 5 });
    const h1 = { ...host([k1]), id: 'h1' };
    const h2 = { ...host([k2]), id: 'h2' };
    const o = owner();
    const first = clonedOn(boardsOf(o, h1, h2));
    expect(first.get('prep')?.get('p1')).toEqual([
      { boardId: 'h1', cloneId: 'k1' },
      { boardId: 'h2', cloneId: 'k2' },
    ]);
    // A clone.move on h1 changes nothing an owner shows.
    const moved = next(h1, { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: 'must', x: 1, y: 2 });
    const second = clonedOn(
      boardsOf(next(o, { type: 'card.setStatus', cardId: 'p2', statusId: 'done' }), moved, h2),
      first,
    );
    expect(second).toBe(first);
    // Another clone of the card changes it.
    const third = clonedOn(boardsOf(o, h1, { ...h2, clones: [] }), first);
    expect(third.get('prep')?.get('p1')).toEqual([{ boardId: 'h1', cloneId: 'k1' }]);
  });
});

describe('cloneTarget and cloneOwners', () => {
  test('maps a clone to its owner and a card to itself', () => {
    const card = cardFixture({ id: 'k1' });
    expect(cloneTarget({ boardId: 'host', card, clone: { of: { boardId: 'prep', cardId: 'p1' } } })).toEqual({
      boardId: 'prep',
      cardId: 'p1',
    });
    expect(cloneTarget({ boardId: 'host', card })).toEqual({ boardId: 'host', cardId: 'k1' });
  });

  test('cloneOwners names the boards that own the clones of the given hosts, once', () => {
    const h = host([
      clone('k1', { boardId: 'prep', cardId: 'p1' }),
      clone('k2', { boardId: 'prep', cardId: 'p2' }),
      clone('k3', { boardId: 'other', cardId: 'o1' }),
    ]);
    const boards = boardsOf(owner(), h);
    expect(cloneOwners(['host'], boards)).toEqual(['prep', 'other']);
    expect(cloneOwners(['prep'], boards)).toEqual([]);
    expect(cloneOwners([], boards)).toEqual([]);
  });
});

describe('farClones', () => {
  const view = (id: Id, gone: CloneView['gone']): CloneView => ({
    clone: clone(id, { boardId: 'prep', cardId: 'p1' }, { x: 7, y: 9 }),
    card: gone ? null : cardFixture({ id, statusId: 'done' }),
    gone,
    ownerTitle: 'Prep',
    laneTitle: null,
  });

  test('is a point, a colour and a gone flag per clone, kept for the same views', () => {
    const views = [view('k1', null), view('k2', 'card')];
    const colorOf = (v: CloneView) => (v.card ? 'green' : 'grey');
    const out = farClones(views, colorOf);
    expect(out).toEqual([
      { id: 'k1', laneId: 'lane-b', x: 7, y: 9, color: 'green', gone: false },
      { id: 'k2', laneId: 'lane-b', x: 7, y: 9, color: 'grey', gone: true },
    ]);
    expect(farClones(views, colorOf)).toBe(out);
  });
});

describe('texts', () => {
  test('the source chip names one host, or the first and how many more', () => {
    expect(clonedOnText(['Test'])).toBe('Test');
    expect(clonedOnText(['Test', 'Ops', 'Finance'])).toBe('Test +2');
  });

  test('the mark and gone texts word every case', () => {
    const base: CloneView = {
      clone: clone('k1', { boardId: 'prep', cardId: 'p1' }),
      card: cardFixture(),
      gone: null,
      ownerTitle: 'Prep',
      laneTitle: 'Lane A',
    };
    expect(cloneMarkText(base)).toEqual({ title: 'Linked clone: the card lives on Prep', location: 'Prep · Lane A' });
    expect(cloneMarkText({ ...base, laneTitle: null })).toEqual({
      title: 'Linked clone: the card lives on Prep',
      location: 'Prep',
    });
    expect(goneText('card', 'Prep')).toBe('Deleted on Prep');
    expect(goneText('board', 'Prep')).toBe("Its board isn't on this canvas");
  });
});

describe('cloneOwners for story maps', () => {
  const mapOf = (id: Id, mainBoardId: Id): Board => ({
    ...makeBoard(),
    id,
    type: 'story-map',
    storyMap: { mainBoardId, columns: {}, slice: 0 },
  });

  test("cloneOwners includes a story map's main board, once", () => {
    const map = mapOf('map', 'delivery');
    const boards = boardsOf(map, { ...makeBoard(), id: 'delivery' });
    expect(cloneOwners(['map'], boards)).toEqual(['delivery']);
    // Its clones name the same board: still once.
    const withClone = { ...map, clones: [clone('k1', { boardId: 'delivery', cardId: 'd1' })] };
    expect(cloneOwners(['map'], boardsOf(withClone))).toEqual(['delivery']);
  });

  test('the main board is named even while the story map has no clones, and while the main board is loading', () => {
    const boards = boardsOf(mapOf('map', 'delivery'), ['delivery', 'loading']);
    expect(cloneOwners(['map'], boards)).toEqual(['delivery']);
  });

  test('a main board that is itself in view is not named as an owner of its own', () => {
    expect(cloneOwners(['delivery'], boardsOf({ ...makeBoard(), id: 'delivery' }))).toEqual([]);
  });

  test('a story map naming itself as its main board names nobody', () => {
    expect(cloneOwners(['map'], boardsOf(mapOf('map', 'map')))).toEqual([]);
  });

  test('cloneOwners includes the main board within the cap: boardsInView drops owners last', () => {
    const frames = new Map<Id, Rect>([['map', { x: 0, y: 0, w: 100, h: 100 }]]);
    const boards = boardsOf(mapOf('map', 'delivery'));
    const ownersOf = (ids: readonly Id[]) => cloneOwners(ids, boards);
    const view = { x: 0, y: 0, zoom: 1 };
    const pane = { width: 100, height: 100 };
    expect(boardsInView(view, pane, frames, [], 10, ownersOf)).toEqual(['map', 'delivery']);
    expect(boardsInView(view, pane, frames, [], 1, ownersOf)).toEqual(['map']);
    expect(boardsInView(view, pane, frames, ['other'], 2, ownersOf)).toEqual(['other', 'map']);
  });

  test('a canvas without story maps costs one read of storyMap per host and never walks cards', () => {
    const reads = { storyMap: 0, cards: 0 };
    const spied = (id: Id): Board => {
      const b = { ...makeBoard(), id };
      Object.defineProperty(b, 'storyMap', {
        get() {
          reads.storyMap++;
          return undefined;
        },
        enumerable: true,
      });
      Object.defineProperty(b, 'cards', {
        get() {
          reads.cards++;
          return [];
        },
        enumerable: true,
      });
      return b;
    };
    const ids = ['h1', 'h2', 'h3', 'h4'];
    const boards = boardsOf(...ids.map(spied));
    expect(cloneOwners(ids, boards)).toEqual([]);
    expect(reads).toEqual({ storyMap: ids.length, cards: 0 });
  });
});

describe('released views on a story map', () => {
  const main = (cardLane = 'build'): Board => ({
    ...makeBoard(),
    id: 'delivery',
    title: 'Delivery',
    lanes: [
      { id: 'discovery', title: 'Discovery', height: 240, valueCards: [] },
      { id: 'build', title: 'Build', height: 240, valueCards: [] },
    ],
    cards: [cardFixture({ id: 'd1', title: 'Search', laneId: cardLane })],
  });
  const map = (): Board => ({
    ...makeBoard(),
    id: 'map',
    type: 'story-map',
    storyMap: { mainBoardId: 'delivery', columns: { colA: 'build' }, slice: 1 },
    clones: [clone('d1', { boardId: 'delivery', cardId: 'd1' }, { laneId: 'story', zoneId: 'colA' })],
  });

  test('a released view carries the lane its main card moved to, and nothing while it is in its column lane', () => {
    expect(cloneViews(boardsOf(main('build'), map())).get('map')?.[0]?.movedTo).toBeNull();
    expect(cloneViews(boardsOf(main('discovery'), map())).get('map')?.[0]?.movedTo).toBe('Discovery');
  });

  test('a deleted main card is a placeholder with no note', () => {
    const gone = { ...main(), cards: [] };
    const view = cloneViews(boardsOf(gone, map())).get('map')?.[0];
    expect(view?.gone).toBe('card');
    expect(view?.movedTo).toBeNull();
  });

  test('a clone on a board that is not a story map never has a note', () => {
    const plain = { ...map(), type: undefined, storyMap: undefined };
    expect(cloneViews(boardsOf(main('discovery'), plain)).get('map')?.[0]?.movedTo ?? null).toBeNull();
  });

  test('a renamed main lane gives the note the new title, a main change elsewhere keeps the view by value', () => {
    const first = cloneViews(boardsOf(main('discovery'), map()));
    const renamed = { ...main('discovery'), lanes: main().lanes.map((l) => ({ ...l, title: `${l.title}!` })) };
    expect(cloneViews(boardsOf(renamed, map()), first).get('map')?.[0]?.movedTo).toBe('Discovery!');
    const same = cloneViews(boardsOf(structuredClone(main('discovery')), structuredClone(map())), first);
    expect(same).toBe(first);
  });
});
