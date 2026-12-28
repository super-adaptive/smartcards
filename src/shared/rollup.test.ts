import { describe, expect, test } from 'vitest';
import { createBoard } from './defaults';
import type { CanvasLink } from './links';
import {
  addFigures,
  areaTileFigures,
  areaTiles,
  blockingLinks,
  boardFigures,
  boardTileFigures,
  type Figures,
  linkBlocked,
  pctDone,
  type RollUpBoard,
  rollUp,
  sharePct,
  ZERO_FIGURES,
} from './rollup';
import type { Board, Card, Id, Stamp } from './types';

const stamp = { by: { kind: 'person', id: 'p' }, at: '2026-11-10T10:00:00Z' } as unknown as Stamp;

const card = (id: Id, statusId = 'not-started', over: Partial<Card> = {}): Card =>
  ({
    id,
    laneId: 'l1',
    zoneId: null,
    x: 0,
    y: 0,
    title: id,
    typeId: null,
    statusId,
    previousStatusId: null,
    priority: null,
    owner: null,
    description: '',
    fields: {},
    notes: [],
    link: null,
    createdBy: stamp,
    updatedAt: '',
    ...over,
  }) as Card;

const boardWith = (id: Id, cards: Card[], over: Partial<Board> = {}): Board => ({
  ...createBoard(id, id),
  lanes: [{ id: 'l1', title: 'L1', height: 300, valueCards: [] }],
  cards,
  ...over,
});

const rel = (id: Id, typeId: Id, from: Id, to: Id) => ({ id, typeId, from, to });
const link = (id: Id, typeId: Id, from: [Id, Id], to: [Id, Id], state: CanvasLink['state'] = 'active'): CanvasLink =>
  ({
    id,
    typeId,
    from: { boardId: from[0], cardId: from[1] },
    to: { boardId: to[0], cardId: to[1] },
    state,
  }) as CanvasLink;

const fig = (over: Partial<Figures> = {}): Figures => ({ ...ZERO_FIGURES, ...over });
const sumOf = (list: Figures[]) => list.reduce(addFigures, ZERO_FIGURES);

const area = (id: Id, title = id) => ({ id, title });
/** No other board is held: a link's far end can't be checked, so it counts. */
const notHeld = (_id: Id): Board | undefined => undefined;
const rb = (id: Id, areaId: Id | null, figures: Figures | null = fig({ cards: 1, open: 1 })): RollUpBoard => ({
  id,
  title: id,
  areaId,
  summary: figures
    ? {
        figures,
        topGoals: [],
        storyMap: null,
        statuses: [],
        internal: { total: 0, types: [] },
        external: { total: 0, out: [], in: [] },
      }
    : null,
});

describe('boardFigures counts by role, goals and blocked', () => {
  test('boardFigures counts by role, goals and blocked', () => {
    const board = boardWith(
      'b',
      [
        card('c1'),
        card('c2'),
        card('c3', 'in-progress'),
        card('c4', 'blocked'),
        card('c5', 'needs-decision'),
        card('c6', 'done'),
        card('c7', 'done'),
        card('c8', 'dropped'),
      ],
      {
        lanes: [
          {
            id: 'l1',
            title: 'L1',
            height: 300,
            valueCards: [
              { id: 'v1', title: 'one', target: null, achieved: stamp },
              { id: 'v2', title: 'two', target: null, achieved: null },
            ],
          },
          {
            id: 'l2',
            title: 'L2',
            height: 300,
            valueCards: [{ id: 'v3', title: 'three', target: null, achieved: null }],
          },
          {
            id: 'l3',
            title: 'L3',
            height: 300,
            valueCards: [{ id: 'v4', title: 'four', target: null, achieved: null }],
          },
        ],
      },
    );
    board.statuses.push({ id: 'dropped', name: 'Dropped', color: '#999', badge: '–', key: '6', role: 'dropped' });
    // c3 once was blocked: the previous status never counts.
    board.cards[2] = card('c3', 'in-progress', { previousStatusId: 'blocked' });
    const { figures, topGoals, storyMap } = boardFigures(board, new Set());
    expect(figures).toMatchObject({ cards: 8, open: 3, attention: 2, done: 2, dropped: 1 });
    expect(figures.open + figures.attention + figures.done + figures.dropped).toBe(figures.cards);
    expect(figures).toMatchObject({ goalsOpen: 3, goalsAchieved: 1 });
    expect(topGoals).toEqual([
      { laneId: 'l1', valueCardId: 'v2', title: 'two' },
      { laneId: 'l2', valueCardId: 'v3', title: 'three' },
    ]);
    expect(storyMap).toBeNull();
  });

  test('two value cards over two lanes, one achieved', () => {
    const board = boardWith('b', [], {
      lanes: [
        {
          id: 'l1',
          title: 'L1',
          height: 300,
          valueCards: [
            { id: 'v1', title: 'one', target: null, achieved: stamp },
            { id: 'v2', title: 'two', target: null, achieved: null },
          ],
        },
        {
          id: 'l2',
          title: 'L2',
          height: 300,
          valueCards: [{ id: 'v3', title: 'three', target: null, achieved: null }],
        },
      ],
    });
    expect(boardFigures(board, new Set()).figures).toMatchObject({ goalsOpen: 2, goalsAchieved: 1 });
  });
});

describe('blocked follows blocks and needs, over active links only, through relation cycles', () => {
  const blockedOf = (b: Board, set: ReadonlySet<Id> = new Set()) => boardFigures(b, set).figures.blocked;

  test('blocks blocks its target while the source is open', () => {
    const open = boardWith('b', [card('a'), card('b')], { relations: [rel('r', 'blocks', 'a', 'b')] });
    expect(blockedOf(open)).toBe(1);
    const closed = boardWith('b', [card('a', 'done'), card('b')], { relations: [rel('r', 'blocks', 'a', 'b')] });
    expect(blockedOf(closed)).toBe(0);
  });

  test('needs blocks its source while the target is open', () => {
    const b = boardWith('b', [card('x'), card('z'), card('y')], {
      relations: [rel('r1', 'needs', 'x', 'y'), rel('r2', 'needs', 'z', 'y')],
    });
    expect(blockedOf(b)).toBe(2);
    const done = boardWith('b', [card('x'), card('y', 'done')], { relations: [rel('r', 'needs', 'x', 'y')] });
    expect(blockedOf(done)).toBe(0);
  });

  test('a card blocked twice counts once, and a closed card is never blocked', () => {
    const twice = boardWith('b', [card('a1'), card('a2'), card('b')], {
      relations: [rel('r1', 'blocks', 'a1', 'b'), rel('r2', 'blocks', 'a2', 'b')],
    });
    expect(blockedOf(twice)).toBe(1);
    const closed = boardWith('b', [card('a'), card('b', 'done')], { relations: [rel('r', 'blocks', 'a', 'b')] });
    expect(blockedOf(closed)).toBe(0);
  });

  test('a relation cycle blocks both once, and relates-to blocks nothing', () => {
    const cycle = boardWith('b', [card('e'), card('f')], {
      relations: [rel('r1', 'blocks', 'e', 'f'), rel('r2', 'blocks', 'f', 'e')],
    });
    expect(blockedOf(cycle)).toBe(2);
    const loose = boardWith('b', [card('a'), card('b')], { relations: [rel('r', 'relates-to', 'a', 'b')] });
    expect(blockedOf(loose)).toBe(0);
  });

  test('a board without the blocks and needs types has no blocked cards', () => {
    const b = boardWith('b', [card('a'), card('b')], {
      relations: [rel('r', 'blocks', 'a', 'b')],
      relationTypes: [{ id: 'relates-to', name: 'Relates to', color: '#888', line: 'dotted' }],
    });
    expect(blockedOf(b)).toBe(0);
  });

  test('an active blocks link from an open card on another board blocks its target', () => {
    const a = boardWith('ba', [card('a1')]);
    const b = boardWith('bb', [card('b1'), card('b2')]);
    const boards = new Map([
      ['ba', a],
      ['bb', b],
    ]);
    const blocked = linkBlocked([link('k1', 'blocks', ['ba', 'a1'], ['bb', 'b1'])], (id) => boards.get(id));
    expect([...blocked.keys()]).toEqual(['bb']);
    expect(blocked.get('bb')).toEqual(new Set(['b1']));
    expect(boardFigures(b, blocked.get('bb') ?? new Set()).figures.blocked).toBe(1);
  });

  test('an active needs link blocks the from end while the to card is open', () => {
    const a = boardWith('ba', [card('a1')]);
    const b = boardWith('bb', [card('b1'), card('b2', 'done')]);
    const boards = new Map([
      ['ba', a],
      ['bb', b],
    ]);
    const open = linkBlocked([link('k1', 'needs', ['ba', 'a1'], ['bb', 'b1'])], (id) => boards.get(id));
    expect(open.get('ba')).toEqual(new Set(['a1']));
    expect(open.has('bb')).toBe(false);
    const closed = linkBlocked([link('k2', 'needs', ['ba', 'a1'], ['bb', 'b2'])], (id) => boards.get(id));
    expect(closed.size).toBe(0);
  });

  test('a cycle over two active links blocks both once', () => {
    const a = boardWith('ba', [card('a1')]);
    const b = boardWith('bb', [card('b1')]);
    const boards = new Map([
      ['ba', a],
      ['bb', b],
    ]);
    const blocked = linkBlocked(
      [link('k1', 'blocks', ['ba', 'a1'], ['bb', 'b1']), link('k2', 'blocks', ['bb', 'b1'], ['ba', 'a1'])],
      (id) => boards.get(id),
    );
    expect(boardFigures(a, blocked.get('ba') ?? new Set()).figures.blocked).toBe(1);
    expect(boardFigures(b, blocked.get('bb') ?? new Set()).figures.blocked).toBe(1);
  });

  test('pending, rejected, dangling and relates-to links block nothing', () => {
    const a = boardWith('ba', [card('a1')]);
    const b = boardWith('bb', [card('b1')]);
    const boards = new Map([
      ['ba', a],
      ['bb', b],
    ]);
    const of = (id: Id) => boards.get(id);
    expect(linkBlocked([link('k', 'blocks', ['ba', 'a1'], ['bb', 'b1'], 'pending')], of).size).toBe(0);
    expect(linkBlocked([link('k', 'blocks', ['ba', 'a1'], ['bb', 'b1'], 'rejected')], of).size).toBe(0);
    expect(linkBlocked([link('k', 'blocks', ['ba', 'gone'], ['bb', 'b1'])], of).size).toBe(0);
    expect(linkBlocked([link('k', 'blocks', ['nope', 'a1'], ['bb', 'b1'])], of).size).toBe(0);
    expect(linkBlocked([link('k', 'blocks', ['ba', 'a1'], ['nope', 'b1'])], of).size).toBe(0);
    expect(linkBlocked([link('k', 'relates-to', ['ba', 'a1'], ['bb', 'b1'])], of).size).toBe(0);
  });
});

describe('clones are never counted and story maps are shown apart', () => {
  const clone = (id: Id) =>
    ({
      id,
      of: { boardId: 'main', cardId: 'm1' },
      laneId: 'l1',
      zoneId: null,
      x: 0,
      y: 0,
      createdBy: stamp,
    }) as NonNullable<Board['clones']>[number];

  test('clones are never counted', () => {
    const b = boardWith('b', [card('a'), card('b'), card('c')], { clones: [clone('k1'), clone('k2')] });
    expect(boardFigures(b, new Set()).figures.cards).toBe(3);
  });

  test('a story map shows its stories and released items apart, with zero figures', () => {
    const sm = boardWith('sm', [card('s1'), card('s2'), card('s3'), card('s4')], {
      clones: [clone('k1'), clone('k2'), clone('k3')],
      storyMap: { mainBoardId: 'main', columns: {}, slice: 0 },
    });
    const out = boardFigures(sm, new Set());
    expect(out.storyMap).toEqual({ stories: 4, released: 3 });
    expect(out.figures).toEqual(ZERO_FIGURES);
  });

  test('the main board counts the released cards and the totals are the main board alone', () => {
    const mainBoard = boardWith('main', [card('m1'), card('m2', 'done'), card('m3')]);
    const sm = boardWith('sm', [card('s1'), card('s2')], {
      clones: [clone('k1')],
      storyMap: { mainBoardId: 'main', columns: {}, slice: 0 },
    });
    const main = boardTileFigures(mainBoard, [], new Set(), notHeld);
    const boards: RollUpBoard[] = [
      { id: 'main', title: 'Main', areaId: 'team', summary: main },
      { id: 'sm', title: 'Map', areaId: 'team', summary: boardTileFigures(sm, [], new Set(), notHeld) },
    ];
    const out = rollUp({ areas: [area('team')], boards }, 'team');
    expect(out.totals).toEqual(main.figures);
    expect(out.rows.find((r) => r.kind === 'board')).toMatchObject({ boardId: 'main', figures: main.figures });
    expect(out.rows.find((r) => r.kind === 'storyMap')).toMatchObject({ boardId: 'sm', stories: 2, released: 1 });
  });
});

describe('a brainstorm board (call 13)', () => {
  test('a brainstorm board adds nothing to a roll-up', () => {
    // Stickies carry no status (R10): a hundred of them, a theme and some relation must not count anywhere.
    const stickies = Array.from({ length: 100 }, (_, i) => card(`s${i}`));
    const ideas = boardWith('ideas', [...stickies, card('t', 'not-started', { gathered: [card('g')] })], {
      type: 'brainstorm',
      brainstorm: { proposals: [] },
      relations: [rel('r1', 'relates-to', 's1', 's2')],
      lanes: [{ id: 'l1', title: 'Ideas', height: 2400, valueCards: [{ id: 'v', title: 'Goal' } as never] }],
    });
    const own = boardFigures(ideas, new Set(['s3']));
    expect(own).toEqual({ figures: ZERO_FIGURES, topGoals: [], storyMap: null, brainstorm: true });
    // Its own tile, if drawn, has no status bars and no relations.
    const tile = boardTileFigures(ideas, [], new Set(), notHeld);
    expect(tile.statuses).toEqual([]);
    expect(tile.internal).toEqual({ total: 0, types: [] });
    expect(tile.figures).toEqual(ZERO_FIGURES);

    const main = boardWith('main', [card('m1'), card('m2', 'done')]);
    const mainTile = boardTileFigures(main, [], new Set(), notHeld);
    const boards: RollUpBoard[] = [
      { id: 'main', title: 'Main', areaId: 'team', summary: mainTile },
      { id: 'ideas', title: 'Ideas', areaId: 'team', summary: tile },
    ];
    const held = new Map([
      ['main', main],
      ['ideas', ideas],
    ]);
    const out = rollUp({ areas: [area('team')], boards, held: (id) => held.get(id), links: [] }, 'team');
    // No row, nothing in the totals, not missing; the area's type figures are main's alone.
    expect(out.rows.map((r) => r.boardId)).toEqual(['main']);
    expect(out.totals).toEqual(mainTile.figures);
    expect(out.missing).toBe(0);
    expect(out.figures).toEqual(areaTileFigures([main], [], notHeld));
    expect(areaTileFigures([main, ideas], [], notHeld)).toEqual(areaTileFigures([main], [], notHeld));
  });

  test('a brainstorm board not held yet is no missing row, and does not hold back the area figures', () => {
    const main = boardWith('main', [card('m1'), card('m2', 'done')]);
    const mainTile = boardTileFigures(main, [], new Set(), notHeld);
    const boards: RollUpBoard[] = [
      { id: 'main', title: 'Main', areaId: 'team', summary: mainTile },
      { id: 'ideas', title: 'Ideas', areaId: 'team', summary: null, brainstorm: true },
    ];
    const held = new Map([['main', main]]);
    const out = rollUp({ areas: [area('team')], boards, held: (id) => held.get(id), links: [] }, 'team');
    expect(out.rows.map((r) => r.boardId)).toEqual(['main']);
    expect(out.missing).toBe(0);
    expect(out.figures).toEqual(areaTileFigures([main], [], notHeld));
  });
});

describe('roll-ups are cut by area', () => {
  const areas = [area('north', 'North'), area('south', 'South'), area('empty', 'Empty')];
  const boards = [
    rb('s2', 'south', fig({ cards: 3, open: 2, attention: 1, goalsOpen: 1 })),
    rb('n1', 'north', fig({ cards: 2, done: 2, goalsAchieved: 1 })),
    rb('n2', 'north', fig({ cards: 4, open: 3, dropped: 1, blocked: 1 })),
    rb('loose', null, fig({ cards: 9, open: 9 })),
  ];

  test('one tile per area that holds boards, in area order; a board outside every area has no area tile', () => {
    const tiles = areaTiles(areas, boards);
    expect(tiles).toEqual([
      { areaId: 'north', boardIds: ['n1', 'n2'] },
      { areaId: 'south', boardIds: ['s2'] },
    ]);
    expect(tiles.flatMap((t) => t.boardIds)).not.toContain('loose');
  });

  test('a board in an area that is gone has no tile', () => {
    expect(areaTiles(areas, [rb('x', 'deleted')])).toEqual([]);
  });

  test('a canvas without areas derives no tiles', () => {
    expect(areaTiles([], boards)).toEqual([]);
  });

  test('rollUp gives one row per board of the area, by title, and their sum', () => {
    const out = rollUp({ areas, boards }, 'north');
    expect(out.rows.map((r) => (r.kind === 'board' ? r.boardId : ''))).toEqual(['n1', 'n2']);
    expect(out.totals).toEqual(
      sumOf([fig({ cards: 2, done: 2, goalsAchieved: 1 }), fig({ cards: 4, open: 3, dropped: 1, blocked: 1 })]),
    );
    expect(out).toMatchObject({ areaId: 'north', name: 'North', boardIds: ['n1', 'n2'], missing: 0 });
  });

  test('the tiles of two areas add up to the boards inside areas and leave the loose board out', () => {
    const total = areaTiles(areas, boards).reduce(
      (sum, t) => addFigures(sum, rollUp({ areas, boards }, t.areaId).totals),
      ZERO_FIGURES,
    );
    expect(total).toEqual(sumOf(boards.filter((b) => b.areaId).map((b) => b.summary?.figures ?? ZERO_FIGURES)));
  });

  test('own boards sort by title with a numeric collation, then id', () => {
    const list = ['T10', 'T2', 'T1'].map((title, i) => ({ ...rb(`b${i}`, 'north'), title }));
    const out = rollUp({ areas, boards: list }, 'north');
    expect(out.rows.map((r) => (r.kind === 'board' ? r.title : ''))).toEqual(['T1', 'T2', 'T10']);
  });

  test('a missing board is a row without figures', () => {
    const withMissing = [...boards, rb('gone', 'south', null)];
    const out = rollUp({ areas, boards: withMissing }, 'south');
    expect(out.rows.map((r) => r.kind).sort()).toEqual(['board', 'missing']);
    expect(out.missing).toBe(1);
    expect(out.totals).toEqual(boards[0]?.summary?.figures);
    expect(out.boardIds).toContain('gone');
  });

  test('rollUp reads nothing but its input', () => {
    const copy = structuredClone({ areas, boards });
    rollUp({ areas, boards }, 'north');
    expect({ areas, boards }).toEqual(copy);
  });
});

describe('board and area tile figures', () => {
  const none: ReadonlySet<Id> = new Set();

  test('sharePct rounds and is 0 for an empty total', () => {
    expect(sharePct(2, 3)).toBe(67);
    expect(sharePct(1, 3)).toBe(33);
    expect(sharePct(0, 0)).toBe(0);
  });

  test('statuses keep the board order with counts and percentages', () => {
    const base = createBoard('b', 'b');
    const b = boardWith('b', [card('c1'), card('c2'), card('c3'), card('c4', 'in-progress')], {
      statuses: base.statuses.slice(0, 4),
    });
    const t = boardTileFigures(b, [], none, notHeld);
    expect(t.statuses.map((s) => [s.id, s.count, s.pct])).toEqual([
      ['not-started', 3, 75],
      ['in-progress', 1, 25],
      ['blocked', 0, 0],
      ['needs-decision', 0, 0],
    ]);
    expect(t.statuses[0]?.color).toBe(base.statuses[0]?.color);
    expect(t.figures.cards).toBe(4);
  });

  test('internal relations count per type in board order, only types with a count', () => {
    const b = boardWith('b', [card('a'), card('b'), card('c')], {
      relations: [rel('r1', 'blocks', 'a', 'b'), rel('r2', 'blocks', 'b', 'c'), rel('r3', 'relates-to', 'a', 'c')],
    });
    const { internal } = boardTileFigures(b, [], none, notHeld);
    expect(internal.total).toBe(3);
    expect(internal.types.map((t) => [t.id, t.count, t.pct])).toEqual([
      ['blocks', 2, 67],
      ['relates-to', 1, 33],
    ]);
  });

  test('external counts active links on this board out and in; pending, rejected and dangling are skipped', () => {
    const b = boardWith('b', [card('c1'), card('c2'), card('c3'), card('c4'), card('c5')]);
    const links = [
      link('k1', 'blocks', ['b', 'c1'], ['x', 'x1']),
      link('k2', 'needs', ['x', 'x2'], ['b', 'c2']),
      link('k3', 'blocks', ['b', 'c3'], ['x', 'x3'], 'pending'),
      link('k4', 'blocks', ['b', 'c4'], ['x', 'x4'], 'rejected'),
      link('k5', 'blocks', ['b', 'gone'], ['x', 'x5']),
      link('k6', 'blocks', ['y', 'y1'], ['x', 'x6']),
    ];
    const { external } = boardTileFigures(b, links, none, notHeld);
    expect(external.total).toBe(2);
    expect(external.out.map((r) => [r.id, r.name, r.count, r.pct])).toEqual([['blocks', 'Blocks', 1, 50]]);
    expect(external.in.map((r) => [r.id, r.name, r.count, r.pct])).toEqual([['needs', 'Needed by', 1, 50]]);
  });

  test('a link to a deleted card on a held board counts on neither board (B6, Review Focus 3)', () => {
    const b = boardWith('b', [card('b1')]);
    const x = boardWith('x', [card('x1')]);
    const held = new Map([
      ['b', b],
      ['x', x],
    ]);
    const boardOf = (id: Id) => held.get(id);
    const links = [link('k1', 'blocks', ['b', 'gone'], ['x', 'x1']), link('k2', 'blocks', ['x', 'x1'], ['b', 'b1'])];
    const onX = boardTileFigures(x, links, none, boardOf).external;
    expect(onX.total).toBe(1);
    expect(onX.out.map((r) => [r.id, r.count])).toEqual([['blocks', 1]]);
    expect(onX.in).toEqual([]);
    expect(boardTileFigures(b, links, none, boardOf).external.total).toBe(1);
    // Blocked agrees: the dangling link blocks nothing, the live one blocks b1.
    expect(linkBlocked(links, boardOf)).toEqual(new Map([['b', new Set(['b1'])]]));
    // The far board not held: the link can't be known to dangle, so it counts.
    expect(boardTileFigures(x, links, none, (id) => (id === 'x' ? x : undefined)).external.total).toBe(2);
  });

  test('a clone of another board card adds nothing', () => {
    const b = boardWith('b', [card('c1')], {
      clones: [{ id: 'cl', cardId: 'o1', ownerBoardId: 'o' }] as unknown as Board['clones'],
    });
    const t = boardTileFigures(b, [link('k', 'blocks', ['o', 'o1'], ['x', 'x1'])], none, notHeld);
    expect(t.figures.cards).toBe(1);
    expect(t.external.total).toBe(0);
  });

  test('a story map shows stories and released only', () => {
    const b = boardWith('s', [card('c1'), card('c2')], {
      storyMap: { mainBoardId: 'main', columns: {}, slice: 0 },
      clones: [{ id: 'cl' }] as unknown as Board['clones'],
    });
    const t = boardTileFigures(b, [], none, notHeld);
    expect(t.statuses).toEqual([]);
    expect(t.storyMap).toEqual({ stories: 2, released: 1 });
  });

  test('an empty board has zero percentages', () => {
    const t = boardTileFigures(boardWith('b', []), [], none, notHeld);
    expect(t.statuses.every((s) => s.count === 0 && s.pct === 0)).toBe(true);
    expect(t.internal).toEqual({ total: 0, types: [] });
    expect(t.external).toEqual({ total: 0, out: [], in: [] });
  });

  test('an area counts a link between its boards as internal and only crossing links as external', () => {
    const a = boardWith('a', [card('a1'), card('a2')], { relations: [rel('r1', 'relates-to', 'a1', 'a2')] });
    const b = boardWith('b', [card('b1')]);
    const links = [
      link('k1', 'blocks', ['a', 'a1'], ['b', 'b1']),
      link('k2', 'blocks', ['a', 'a2'], ['c', 'c1']),
      link('k3', 'needs', ['c', 'c1'], ['b', 'b1']),
      link('k4', 'blocks', ['a', 'a1'], ['c', 'c1'], 'pending'),
    ];
    const t = areaTileFigures([a, b], links, notHeld);
    expect(t.internal.total).toBe(2);
    expect(t.internal.types.map((r) => [r.id, r.count])).toEqual([
      ['blocks', 1],
      ['relates-to', 1],
    ]);
    expect(t.external.total).toBe(2);
    expect(t.external.out.map((r) => [r.id, r.count, r.pct])).toEqual([['blocks', 1, 50]]);
    expect(t.external.in.map((r) => [r.id, r.name, r.count])).toEqual([['needs', 'Needed by', 1]]);
  });

  test('an area skips a crossing link whose card outside the area is gone from a held board', () => {
    const a = boardWith('a', [card('a1')]);
    const c = boardWith('c', [card('c1')]);
    const links = [link('k1', 'blocks', ['a', 'a1'], ['c', 'gone']), link('k2', 'needs', ['c', 'gone'], ['a', 'a1'])];
    const dropped = areaTileFigures([a], links, (id) => (id === 'c' ? c : undefined));
    expect(dropped.external).toEqual({ total: 0, out: [], in: [] });
    expect(areaTileFigures([a], links, notHeld).external.total).toBe(2);
  });

  test('rollUp carries area figures only while every board of the area is held', () => {
    const a = boardWith('a', [card('a1')]);
    const b = boardWith('b', [card('b1')]);
    const held = new Map([['a', a]]);
    const input = {
      areas: [area('z')],
      boards: [rb('a', 'z'), rb('b', 'z')],
      held: (id: Id) => held.get(id),
      links: [],
    };
    expect(rollUp(input, 'z').figures).toBeNull();
    held.set('b', b);
    expect(rollUp(input, 'z').figures).toEqual({
      internal: { total: 0, types: [] },
      external: { total: 0, out: [], in: [] },
    });
    expect(rollUp({ areas: [area('z')], boards: [rb('a', 'z')] }, 'z').figures).toBeNull();
  });
});

describe('pctDone', () => {
  test('rounds down and leaves dropped cards out', () => {
    expect(pctDone({ ...ZERO_FIGURES, cards: 14, done: 3 })).toBe(21);
    expect(pctDone({ ...ZERO_FIGURES, cards: 10, done: 2, dropped: 2 })).toBe(25);
    expect(pctDone({ ...ZERO_FIGURES, cards: 3, done: 2 })).toBe(66);
  });

  test('is null when no card counts', () => {
    expect(pctDone({ ...ZERO_FIGURES, cards: 3, dropped: 3 })).toBeNull();
    expect(pctDone(ZERO_FIGURES)).toBeNull();
  });
});

describe('blockingLinks', () => {
  const a = boardWith('ba', [card('a1'), card('a2', 'done')]);
  const b = boardWith('bb', [card('b1'), card('b2', 'done')]);
  const boards = new Map([
    ['ba', a],
    ['bb', b],
  ]);
  const of = (id: Id) => boards.get(id);

  test('a blocks link makes its from end the blocker', () => {
    expect(blockingLinks([link('k', 'blocks', ['ba', 'a1'], ['bb', 'b1'])], of)).toEqual([
      { linkId: 'k', blockerBoard: 'ba', blockerCard: 'a1', waitingBoard: 'bb', waitingCard: 'b1' },
    ]);
  });

  test('a needs link makes its to end the blocker', () => {
    expect(blockingLinks([link('k', 'needs', ['ba', 'a1'], ['bb', 'b1'])], of)).toEqual([
      { linkId: 'k', blockerBoard: 'bb', blockerCard: 'b1', waitingBoard: 'ba', waitingCard: 'a1' },
    ]);
  });

  test('pending, rejected, relates-to, closed, deleted and unheld ends give nothing', () => {
    const none = (l: CanvasLink) => expect(blockingLinks([l], of)).toEqual([]);
    none(link('k', 'blocks', ['ba', 'a1'], ['bb', 'b1'], 'pending'));
    none(link('k', 'blocks', ['ba', 'a1'], ['bb', 'b1'], 'rejected'));
    none(link('k', 'relates-to', ['ba', 'a1'], ['bb', 'b1']));
    none(link('k', 'blocks', ['ba', 'a2'], ['bb', 'b1']));
    none(link('k', 'blocks', ['ba', 'a1'], ['bb', 'b2']));
    none(link('k', 'blocks', ['ba', 'gone'], ['bb', 'b1']));
    none(link('k', 'blocks', ['ba', 'a1'], ['nope', 'b1']));
  });
});
