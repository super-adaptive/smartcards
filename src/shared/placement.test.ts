import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import type { Clone } from './clones';
import { applyCommand } from './commands';
import {
  boardLayout,
  CARD_H,
  CARD_W,
  COLLAPSED_HEAD_H,
  COLLAPSED_ROW_H,
  cardRect,
  collapsedLaneHeight,
  DEFAULT_HEADER_WIDTH,
  DEFAULT_LANE_H,
  GAP,
  laneAt,
  laneTops,
  MIN_LANE_H,
  minContentWidth,
  minLaneHeight,
  placedItems,
  statusRole,
  zoneAt,
} from './layout';
import { placeCard, planClones, planDrop, planDrops, planFit, tidyLane, tidyLanePlan } from './placement';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';

describe('placeCard', () => {
  test('first card goes to the top-left slot of its zone', () =>
    expect(placeCard(makeBoard(), 'lane-a', 'nice', [])).toEqual({ x: 900 + GAP, y: GAP }));

  test('skips occupied slots', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ x: GAP, y: GAP }));
    expect(placeCard(b, 'lane-a', 'must', [])).toEqual({ x: GAP * 2 + CARD_W, y: GAP });
  });

  test('ignores cards in other lanes', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ laneId: 'lane-b', x: GAP, y: GAP }));
    expect(placeCard(b, 'lane-a', 'must', [])).toEqual({ x: GAP, y: GAP });
  });

  test('places near a related card when given', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'rel', x: 600, y: GAP }));
    // row 0 slots at x 460 and 680 overlap the related card; the free slot right below it (x 680, row 1) is closest
    expect(placeCard(b, 'lane-a', 'must', ['rel'])).toEqual({ x: GAP + 3 * (CARD_W + GAP), y: GAP * 2 + CARD_H });
  });

  test('grows into a new row when the zone row is full', () => {
    const b = makeBoard();
    for (let i = 0; i < 4; i++) b.cards.push(cardFixture({ id: `c${i}`, x: GAP + i * (CARD_W + GAP), y: GAP }));
    expect(placeCard(b, 'lane-a', 'must', [])).toEqual({ x: GAP, y: GAP * 2 + CARD_H });
  });

  test('no zones: row width is the whole content width of the board layout', () => {
    const b = makeBoard();
    b.zones = [];
    for (let i = 0; i < 6; i++)
      b.cards.push(cardFixture({ id: `c${i}`, zoneId: null, x: GAP + i * (CARD_W + GAP), y: GAP }));
    expect(placeCard(b, 'lane-a', null, [])).toEqual({ x: GAP, y: GAP * 2 + CARD_H });
    b.layout = { headerWidth: 260, contentWidth: 1700 };
    expect(placeCard(b, 'lane-a', null, [])).toEqual({ x: GAP + 6 * (CARD_W + GAP), y: GAP });
  });
});

describe('tidyLane', () => {
  test('orders attention first, then priority, then title, row-major per zone', () => {
    const b = makeBoard();
    b.cards.push(
      cardFixture({ id: 'a', title: 'B plain', priority: null }),
      cardFixture({ id: 'b', title: 'A plain', priority: null }),
      cardFixture({ id: 'c', title: 'Z p1', priority: 1 }),
      cardFixture({ id: 'd', title: 'Z blocked', statusId: 'blocked', priority: 3 }),
      cardFixture({ id: 'e', title: 'Nice one', zoneId: 'nice' }),
      cardFixture({ id: 'f', title: 'Other lane', laneId: 'lane-b' }),
    );
    const col = (i: number) => GAP + i * (CARD_W + GAP);
    expect(tidyLane(b, 'lane-a')).toEqual([
      { cardId: 'd', x: col(0), y: GAP },
      { cardId: 'c', x: col(1), y: GAP },
      { cardId: 'b', x: col(2), y: GAP },
      { cardId: 'a', x: col(3), y: GAP },
      { cardId: 'e', x: 900 + GAP, y: GAP },
    ]);
  });

  /** Three cards of one column, titled so the default order is C, B, A. */
  const abc = () => {
    const b = makeBoard();
    b.cards.push(
      cardFixture({ id: 'a', title: 'Z A' }),
      cardFixture({ id: 'b', title: 'Y B' }),
      cardFixture({ id: 'c', title: 'X C' }),
    );
    return b;
  };
  const order = (b: Board, sort: 'default' | 'goal' | 'dependency') => tidyLane(b, 'lane-a', sort).map((p) => p.cardId);

  test('by dependency: A blocks B and B blocks C go A, B, C; a cycle keeps the default order (#49)', () => {
    const b = abc();
    expect(order(b, 'default')).toEqual(['c', 'b', 'a']);
    b.relations = [
      { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' },
      { id: 'r2', typeId: 'blocks', from: 'b', to: 'c' },
    ];
    expect(order(b, 'dependency')).toEqual(['a', 'b', 'c']);
    b.relations.push({ id: 'r3', typeId: 'blocks', from: 'c', to: 'a' });
    expect(order(b, 'dependency')).toEqual(['c', 'b', 'a']);
  });

  test('by goal: cards of one goal together, in the lane goal order, cards of none last (#49)', () => {
    const b = abc();
    b.cards.push(cardFixture({ id: 'd', title: 'W D' }));
    b.lanes[0]!.valueCards = [
      { id: 'g1', title: 'First', target: null, achieved: null },
      { id: 'g2', title: 'Second', target: null, achieved: null },
    ];
    b.cards.find((c) => c.id === 'a')!.valueCardIds = ['g2'];
    b.cards.find((c) => c.id === 'c')!.valueCardIds = ['g2'];
    b.cards.find((c) => c.id === 'b')!.valueCardIds = ['g1'];
    expect(order(b, 'goal')).toEqual(['b', 'c', 'a', 'd']);
  });

  test('the plan moves only what changes, as card.move steps', () => {
    const b = abc();
    // C comes first and already stands in the first slot: only A and B move.
    Object.assign(b.cards.find((c) => c.id === 'c')!, { x: GAP, y: GAP });
    const steps = tidyLanePlan(b, 'lane-a');
    expect(steps.map((s) => [s.type, 'cardId' in s ? s.cardId : null])).toEqual([
      ['card.move', 'b'],
      ['card.move', 'a'],
    ]);
    expect(
      tidyLanePlan(applyCommand(b, { type: 'batch', commands: steps }, { actor: asPerson, ...ctx() }).board, 'lane-a'),
    ).toEqual([]);
  });
});

describe('planFit (#49)', () => {
  const height = (b: Board, laneId: string) => b.lanes.find((l) => l.id === laneId)!.height;
  const fitted = (b: Board) =>
    applyCommand(b, { type: 'batch', commands: planFit(b) }, { actor: asPerson, ...ctx() }).board;

  test('shrinks a tall lane (never under the minimum), grows a short one and sets the content width', () => {
    const b = makeBoard();
    b.layout = { headerWidth: 260, contentWidth: 3000 };
    b.lanes[0]!.height = 1220;
    b.cards = [cardFixture({ id: 'low', laneId: 'lane-b', zoneId: 'nice', x: 920, y: 500 })];
    const after = fitted(b);
    expect(height(after, 'lane-a')).toBe(MIN_LANE_H);
    expect(height(after, 'lane-b')).toBe(500 + CARD_H + GAP);
    expect(after.layout).toEqual({ headerWidth: 260, contentWidth: minContentWidth(after) });
    expect(planFit(after)).toEqual([]);
  });

  test('a lane holding a clone lower than its cards fits the clone', () => {
    const b = makeBoard();
    b.layout = { headerWidth: 260, contentWidth: 1400 };
    b.cards = [cardFixture({ id: 'c1', y: GAP })];
    b.clones = [
      {
        id: 'k1',
        of: { boardId: 'other', cardId: 'x' },
        laneId: 'lane-a',
        zoneId: 'must',
        x: 300,
        y: 400,
        createdBy: { by: asPerson, at: '2026-11-16T09:00:00.000Z' },
      } as Clone,
    ];
    expect(planFit(b)).toContainEqual({ type: 'lane.update', laneId: 'lane-a', patch: { height: 400 + CARD_H + GAP } });
  });
});

describe('layout geometry', () => {
  test('a closed lane is a header row plus one compact row per value card, well under a normal lane', () => {
    expect(collapsedLaneHeight(1)).toBe(COLLAPSED_HEAD_H + COLLAPSED_ROW_H);
    expect(collapsedLaneHeight(3)).toBe(COLLAPSED_HEAD_H + 3 * COLLAPSED_ROW_H);
    expect(collapsedLaneHeight(2)).toBeLessThan(DEFAULT_LANE_H / 2);
    const b = makeBoard();
    const lane = b.lanes[0];
    if (!lane) throw new Error('no lane');
    lane.valueCards = [1, 2, 3].map((n) => ({ id: `v${n}`, title: `Goal ${n}`, target: null, achieved: null }));
    expect(laneTops(b, new Set(['lane-a'])).get('lane-a')?.height).toBe(collapsedLaneHeight(3));
  });

  test('laneAt/zoneAt map flow coordinates, closed lanes are collapsed', () => {
    const b = makeBoard();
    const closed = new Set(['lane-a']);
    const tops = laneTops(b, closed);
    const collapsed = collapsedLaneHeight(b.lanes[0]?.valueCards.length ?? 0);
    expect(tops.get('lane-a')).toEqual({ top: 0, height: collapsed });
    expect(tops.get('lane-b')).toEqual({ top: collapsed, height: 240 });
    expect(laneAt(b, closed, 10)).toBe('lane-a');
    expect(laneAt(b, closed, collapsed + 1)).toBe('lane-b');
    expect(laneAt(b, closed, 5000)).toBeNull();
    expect(laneAt(b, closed, -1)).toBeNull();
    expect(zoneAt(b, 0)).toBe('must');
    expect(zoneAt(b, 899)).toBe('must');
    expect(zoneAt(b, 900)).toBe('nice');
    expect(zoneAt(b, 1400)).toBeNull();
  });

  test('cardRect is in flow coordinates', () => {
    const tops = laneTops(makeBoard(), new Set());
    const card = cardFixture({ laneId: 'lane-b', x: 30, y: 40 });
    expect(cardRect(card, tops, boardLayout(makeBoard()))).toEqual({
      x: DEFAULT_HEADER_WIDTH + 30,
      y: 240 + 40,
      w: CARD_W,
      h: CARD_H,
    });
  });

  test('statusRole reads the role; unknown status id throws', () => {
    const b = makeBoard();
    expect(statusRole(b, 'blocked')).toBe('attention');
    expect(() => statusRole(b, 'nope')).toThrow(/nope/);
  });
});

describe('planDrop (50% rule)', () => {
  // makeBoard: lane-a top 0, lane-b top 240 (both 240 high), header 260, content 1400, zones must 0–900 / nice 900–1400.
  const H = DEFAULT_HEADER_WIDTH;
  const rectAt = (contentX: number, flowY: number) => ({ x: H + contentX, y: flowY, w: CARD_W, h: CARD_H });
  function board() {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c1', x: 40, y: 40 }), cardFixture({ id: 'c2', x: 400, y: 60 }));
    return b;
  }
  const applies = (b: Board, commands: Command[]) =>
    applyCommand(b, { type: 'batch', commands }, { actor: { kind: 'person', personId: 'p-dylan' }, ...ctx() }).board;

  test('a drop that fits is just a move, zone from the card centre', () => {
    expect(planDrop(board(), 'c1', rectAt(800, 50))).toEqual({
      commands: [{ type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'nice', x: 800, y: 50 }],
    });
  });

  test('more than half in the next lane moves the card there (and that lane grows upward)', () => {
    const y = 240 - Math.round(CARD_H * 0.3); // 70% inside lane-b, 30% sticking out of its top
    const plan = planDrop(board(), 'c1', rectAt(100, y));
    if (!('commands' in plan)) throw new Error('expected a plan');
    const d = GAP + Math.round(CARD_H * 0.3);
    expect(plan.commands).toEqual([
      { type: 'lane.growUp', laneId: 'lane-b', by: d },
      { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'must', x: 100, y: GAP },
    ]);
  });

  test('less than half over the bottom keeps the lane and grows it taller', () => {
    const y = 240 - Math.round(CARD_H * 0.7); // 30% sticks into lane-b
    const plan = planDrop(board(), 'c1', rectAt(100, y));
    expect(plan).toEqual({
      commands: [
        { type: 'lane.update', laneId: 'lane-a', patch: { height: y + CARD_H + GAP } },
        { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 100, y },
      ],
    });
  });

  test('overflow at the top grows the lane upward and shifts its other cards down', () => {
    const out = Math.round(CARD_H * 0.3);
    const plan = planDrop(board(), 'c1', rectAt(100, -out));
    if (!('commands' in plan)) throw new Error('expected a plan');
    const d = out + GAP;
    expect(plan.commands).toEqual([
      { type: 'lane.growUp', laneId: 'lane-a', by: d },
      { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 100, y: GAP },
    ]);
    const after = applies(board(), plan.commands);
    const [c1, c2] = after.cards;
    // c1 was dropped `out` above the lane top, 60 + out above c2: that distance stays.
    expect(c2!.y - c1!.y).toBe(60 + out);
    expect(after.lanes[0]!.height).toBe(240 + d);
  });

  test('overflow at the right grows the shared content width', () => {
    const plan = planDrop(board(), 'c1', rectAt(1250, 40));
    expect(plan).toEqual({
      commands: [
        { type: 'config.update', patch: { layout: { headerWidth: H, contentWidth: 1250 + CARD_W + GAP } } },
        { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'nice', x: 1250, y: 40 },
      ],
    });
    if ('commands' in plan) expect(boardLayout(applies(board(), plan.commands)).contentWidth).toBe(1470);
  });

  test('a card within GAP of the right edge grows the width so the edge keeps its margin', () => {
    expect(planDrop(board(), 'c1', rectAt(1190, 40))).toEqual({
      commands: [
        { type: 'config.update', patch: { layout: { headerWidth: H, contentWidth: 1190 + CARD_W + GAP } } },
        { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'nice', x: 1190, y: 40 },
      ],
    });
  });

  test('a right-overflow drop next to a stray far-right card grows past the stray card', () => {
    const b = board();
    b.cards.push(cardFixture({ id: 'stray', laneId: 'lane-b', zoneId: null, x: 1450, y: 10 }));
    const plan = planDrop(b, 'c1', rectAt(1250, 40));
    if (!('commands' in plan)) throw new Error('expected a plan');
    expect(plan.commands[0]).toEqual({
      type: 'config.update',
      patch: { layout: { headerWidth: H, contentWidth: 1450 + CARD_W + GAP } },
    });
    expect(boardLayout(applies(b, plan.commands)).contentWidth).toBe(1670);
  });

  test('overflow into the value column (centre still in the content) clamps x to GAP', () => {
    expect(planDrop(board(), 'c1', rectAt(-60, 40))).toEqual({
      commands: [{ type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: GAP, y: 40 }],
    });
  });

  test('snaps back when the centre is in the value column, beyond the right edge or outside every lane', () => {
    expect(planDrop(board(), 'c1', rectAt(-150, 40))).toEqual({ snapBack: true });
    expect(planDrop(board(), 'c1', rectAt(1400 - CARD_W / 2 + 1, 40))).toEqual({ snapBack: true });
    expect(planDrop(board(), 'c1', rectAt(100, 480))).toEqual({ snapBack: true });
    expect(planDrop(board(), 'c1', rectAt(100, -CARD_H))).toEqual({ snapBack: true });
  });

  test('snaps back onto a closed lane', () => {
    const b = board();
    b.lanes[1]!.valueCards = [{ id: 'v', title: 'Goal', target: null, achieved: { by: asPerson, at: 'x' } }];
    expect(planDrop(b, 'c1', rectAt(100, 250))).toEqual({ snapBack: true });
  });

  test('a closed lane the viewer unfolded is laid out open and takes drops', () => {
    const b = board();
    b.lanes[0]!.valueCards = [{ id: 'v', title: 'Goal', target: null, achieved: { by: asPerson, at: 'x' } }];
    const drop = [{ cardId: 'c1', rect: rectAt(100, 60) }];
    // Collapsed, lane-a is short and the card centre lands in lane-b; drawn open, the card stays in lane-a.
    expect(planDrops(b, drop).commands).toContainEqual(expect.objectContaining({ laneId: 'lane-b' }));
    expect(planDrops(b, drop, new Set()).commands).toEqual([
      { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 100, y: 60 },
    ]);
  });

  test('uses the board layout: a wider value column shifts the content', () => {
    const b = board();
    b.layout = { headerWidth: 400, contentWidth: 1400 };
    expect(planDrop(b, 'c1', { x: 400 + 100, y: 40, w: CARD_W, h: CARD_H })).toEqual({
      commands: [{ type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 100, y: 40 }],
    });
  });

  test('a multi-card drop grows each lane once and keeps the dropped cards together', () => {
    const b = board();
    b.cards.push(cardFixture({ id: 'c3', x: 700, y: 100 }));
    const plan = planDrops(b, [
      { cardId: 'c1', rect: rectAt(100, -30) },
      { cardId: 'c2', rect: rectAt(400, -10) },
      { cardId: 'c3', rect: rectAt(100, 900) },
    ]);
    const d = 30 + GAP;
    expect(plan.snapBack).toEqual(['c3']);
    expect(plan.commands).toEqual([
      { type: 'lane.growUp', laneId: 'lane-a', by: d },
      { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 100, y: GAP },
      { type: 'card.move', cardId: 'c2', laneId: 'lane-a', zoneId: 'must', x: 400, y: 20 + GAP },
    ]);
  });
});

describe('lane and width minimums', () => {
  test('minLaneHeight is the lowest card bottom + GAP, at least MIN_LANE_H', () => {
    const b = makeBoard();
    expect(minLaneHeight(b, 'lane-a')).toBe(MIN_LANE_H);
    b.cards.push(cardFixture({ y: 200 }), cardFixture({ id: 'c2', laneId: 'lane-b', y: 900 }));
    expect(minLaneHeight(b, 'lane-a')).toBe(200 + CARD_H + GAP);
  });

  test('minContentWidth covers every card and zone, at least 600', () => {
    const b = makeBoard();
    b.zones = [];
    expect(minContentWidth(b)).toBe(600);
    b.zones = [{ id: 'z', name: 'Z', x: 0, width: 700 }];
    expect(minContentWidth(b)).toBe(700);
    b.cards.push(cardFixture({ laneId: 'lane-b', zoneId: null, x: 800 }));
    expect(minContentWidth(b)).toBe(800 + CARD_W + GAP);
  });
});

describe('placement with linked clones', () => {
  const clone = (over: Partial<Clone> = {}): Clone => ({
    id: 'k1',
    of: { boardId: 'own', cardId: 'c1' },
    laneId: 'lane-a',
    zoneId: 'must',
    x: GAP,
    y: GAP,
    createdBy: { by: asPerson, at: '2026-10-28T20:00:00.000Z' },
    ...over,
  });
  const withClone = (k: Partial<Clone> = {}): Board => {
    const b = makeBoard();
    b.clones = [clone(k)];
    return b;
  };
  const drop = (x: number, y: number) => ({ x, y, w: CARD_W, h: CARD_H });
  const LANE_A_Y = 0; // the lane stack starts at y = 0; the value column is 260 wide on a default layout

  test('placeCard keeps clear of clones', () => {
    expect(placeCard(withClone(), 'lane-a', 'must', [])).toEqual({ x: GAP * 2 + CARD_W, y: GAP });
    // A clone in another lane takes no room here.
    expect(placeCard(withClone({ laneId: 'lane-b' }), 'lane-a', 'must', [])).toEqual({ x: GAP, y: GAP });
  });

  test('planDrops turns a dropped clone into clone.move, and a card into card.move', () => {
    const b = withClone();
    b.cards.push(cardFixture({ id: 'c5', x: 500, y: GAP }));
    const header = boardLayout(b).headerWidth;
    const plan = planDrops(b, [
      { cardId: 'k1', rect: drop(header + 300, LANE_A_Y + 40) },
      { cardId: 'c5', rect: drop(header + 600, LANE_A_Y + 40) },
    ]);
    expect(plan.snapBack).toEqual([]);
    expect(plan.commands).toEqual([
      { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: 'must', x: 300, y: 40 },
      { type: 'card.move', cardId: 'c5', laneId: 'lane-a', zoneId: 'must', x: 600, y: 40 },
    ]);
    // Applied as a batch it moves both, and the clone key stays.
    const r = applyCommand(b, { type: 'batch', commands: plan.commands }, { actor: asPerson, ...ctx() });
    expect(r.board.clones?.[0]).toMatchObject({ x: 300, y: 40 });
  });

  test('planClones grows the lane and adds a clone where it was let go, and snaps back outside every lane', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c5', y: 60 }));
    const header = boardLayout(b).headerWidth;
    const a = { boardId: 'own', cardId: 'c1' };
    const out = { boardId: 'own', cardId: 'c2' };
    const plan = planClones(b, [
      // Half a card above lane A's top: the lane grows up by GAP + 30 and its cards shift down.
      { of: a, rect: drop(header + 300, LANE_A_Y - 30) },
      { of: out, rect: drop(0, 40) }, // centre in the value column
    ]);
    expect(plan.snapBack).toEqual([out]);
    expect(plan.commands).toEqual([
      { type: 'lane.growUp', laneId: 'lane-a', by: GAP + 30 },
      { type: 'clone.add', clone: { of: a, laneId: 'lane-a', zoneId: 'must', x: 300, y: GAP } },
    ]);
    const r = applyCommand(
      b,
      { type: 'batch', commands: plan.commands },
      {
        actor: asPerson,
        ...ctx(),
        cloneSource: () => ({ boardType: 'main', card: 'card' }),
        boardTypes: BUILT_IN_BOARD_TYPES,
      },
    );
    expect(r.board.clones?.[0]).toMatchObject({ of: a, x: 300, y: GAP });
    expect(r.board.cards[0]!.y).toBe(60 + GAP + 30);
  });

  test('planClones grows the lane downward and the content to the right to fit the clone', () => {
    const b = makeBoard();
    const header = boardLayout(b).headerWidth;
    const plan = planClones(b, [{ of: { boardId: 'own', cardId: 'c1' }, rect: drop(header + 1250, 150) }]);
    expect(plan.commands.map((c) => c.type)).toEqual(['lane.update', 'config.update', 'clone.add']);
  });
});

describe('tidyLane with clones', () => {
  const stamp = (at: string) => ({ by: asPerson, at });
  const lane = (order: 'ab' | 'ba' = 'ab'): Board => {
    const b = makeBoard();
    for (let i = 0; i < 3; i++) b.cards.push(cardFixture({ id: `c${i}`, title: `T${i}`, x: 700 + i, y: 100 }));
    const ks: Clone[] = [
      {
        id: 'ka',
        of: { boardId: 'own', cardId: 'a' },
        laneId: 'lane-a',
        zoneId: 'must',
        x: 3,
        y: 3,
        createdBy: stamp('2026-10-28T20:00:02.000Z'),
      },
      {
        id: 'kb',
        of: { boardId: 'own', cardId: 'b' },
        laneId: 'lane-a',
        zoneId: 'must',
        x: 4,
        y: 4,
        createdBy: stamp('2026-10-28T20:00:01.000Z'),
      },
      {
        id: 'kc',
        of: { boardId: 'own', cardId: 'c' },
        laneId: 'lane-b',
        zoneId: 'must',
        x: 5,
        y: 5,
        createdBy: stamp('2026-10-28T20:00:01.000Z'),
      },
    ];
    b.clones = order === 'ab' ? ks : [...ks].reverse();
    b.cards.push(cardFixture({ id: 'other', laneId: 'lane-b', x: 9, y: 9 }));
    return b;
  };
  const laneIds = (b: Board) =>
    placedItems(b)
      .filter((i) => i.laneId === 'lane-a')
      .map((i) => i.id);

  test('the ids equal the placed items of the lane, none missing or doubled', () => {
    const ids = tidyLane(lane(), 'lane-a').map((e) => e.cardId);
    expect([...ids].sort()).toEqual([...laneIds(lane())].sort());
  });

  test('clones sort after the cards, by createdBy.at then id', () => {
    expect(tidyLane(lane(), 'lane-a').map((e) => e.cardId)).toEqual(['c0', 'c1', 'c2', 'kb', 'ka']);
  });

  test('slots are distinct and nothing overlaps', () => {
    const entries = tidyLane(lane(), 'lane-a');
    for (const a of entries)
      for (const b of entries)
        if (a !== b)
          expect(a.x < b.x + CARD_W && b.x < a.x + CARD_W && a.y < b.y + CARD_H && b.y < a.y + CARD_H).toBe(false);
  });

  test('placeCard still finds a free spot afterwards, clear of every card and clone', () => {
    const b = lane();
    for (const e of tidyLane(b, 'lane-a')) {
      const item = [...b.cards, ...(b.clones ?? [])].find((i) => i.id === e.cardId)!;
      item.x = e.x;
      item.y = e.y;
    }
    const p = placeCard(b, 'lane-a', 'must', []);
    for (const i of placedItems(b).filter((i) => i.laneId === 'lane-a')) {
      expect(p.x < i.x + CARD_W && i.x < p.x + CARD_W && p.y < i.y + CARD_H && i.y < p.y + CARD_H).toBe(false);
    }
  });

  test('the result does not depend on the order of the clones', () => {
    expect(tidyLane(lane('ba'), 'lane-a')).toEqual(tidyLane(lane('ab'), 'lane-a'));
  });

  test('other lanes are untouched', () => {
    const ids = tidyLane(lane(), 'lane-a').map((e) => e.cardId);
    expect(ids).not.toContain('kc');
    expect(ids).not.toContain('other');
  });
});
