import { describe, expect, test } from 'vitest';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { createBoard } from './defaults';
import { boardLayout, CARD_H, CARD_W, DEFAULT_HEADER_WIDTH, GAP } from './layout';
import { planDrop } from './placement';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command } from './types';
import { validateBoard } from './validate';

const c = (n = 0): ApplyContext => ({ actor: asPerson, ...ctx(n) });
const run = (board: Board, command: Command, context = c()) => applyCommand(board, command, context);

function expectError(fn: () => unknown, code: CommandError['code'], pattern?: RegExp) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommandError);
    expect((e as CommandError).code).toBe(code);
    if (pattern) expect((e as CommandError).message).toMatch(pattern);
    return;
  }
  throw new Error(`expected CommandError(${code})`);
}

function withCards(): Board {
  const b = makeBoard();
  b.cards.push(cardFixture({ id: 'c1', x: 40, y: 40 }), cardFixture({ id: 'c2', x: 400, y: 60 }));
  return b;
}

const positions = (b: Board) => b.cards.map((x) => [x.id, x.laneId, x.zoneId, x.x, x.y]);

describe('batch command', () => {
  const drop: Command = {
    type: 'batch',
    commands: [
      { type: 'lane.update', laneId: 'lane-a', patch: { height: 300 } },
      { type: 'card.move', cardId: 'c2', laneId: 'lane-a', zoneId: 'must', x: 400, y: 120 },
      { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 40, y: GAP },
    ],
  };

  test('applies the inner commands in order; cardIds are the union', () => {
    const r = run(withCards(), drop);
    expect(r.board.lanes[0]!.height).toBe(300);
    expect(positions(r.board)).toEqual([
      ['c1', 'lane-a', 'must', 40, GAP],
      ['c2', 'lane-a', 'must', 400, 120],
    ]);
    expect(r.cardIds.sort()).toEqual(['c1', 'c2']);
    expect(r.resolved).toEqual(drop);
  });

  test('the inverse is a batch of the inner inverses in reverse order and round-trips', () => {
    const before = withCards();
    const r = run(before, drop);
    expect(r.inverse).toEqual({
      type: 'batch',
      commands: [
        { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 40, y: 40 },
        { type: 'card.move', cardId: 'c2', laneId: 'lane-a', zoneId: 'must', x: 400, y: 60 },
        { type: 'lane.update', laneId: 'lane-a', patch: { height: 240 } },
      ],
    });
    const back = run(r.board, r.inverse!).board;
    expect(positions(back)).toEqual(positions(before));
    expect(back.lanes).toEqual(before.lanes);
  });

  test('is atomic: one failing inner command fails the batch and leaves the board unchanged', () => {
    const before = withCards();
    const snapshot = structuredClone(before);
    expectError(
      () =>
        run(before, {
          type: 'batch',
          commands: [
            { type: 'lane.update', laneId: 'lane-a', patch: { height: 300 } },
            { type: 'card.move', cardId: 'nope', laneId: 'lane-a', zoneId: null, x: 0, y: 0 },
          ],
        }),
      'not_found',
    );
    expect(before).toEqual(snapshot);
  });

  test('refuses nested batches, check-in commands, empty and malformed batches', () => {
    const b = withCards();
    expectError(() => run(b, { type: 'batch', commands: [drop] }), 'invalid', /nested/);
    expectError(() => run(b, { type: 'batch', commands: [{ type: 'checkIn.end' }] }), 'invalid', /checkIn/);
    expectError(
      () => run(b, { type: 'batch', commands: [{ type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } }] }),
      'invalid',
    );
    expectError(() => run(b, { type: 'batch', commands: [] }), 'invalid');
    expectError(() => run(b, { type: 'batch', commands: 'x' } as unknown as Command), 'invalid');
  });

  test('board.retireLegacy cannot be part of a batch', () => {
    const b = withCards();
    expectError(
      () => run(b, { type: 'batch', commands: [{ type: 'board.retireLegacy' }] }),
      'invalid',
      /^board\.retireLegacy cannot be part of a batch$/,
    );
  });

  test('replay is deterministic: the resolved batch carries generated ids', () => {
    const cmd: Command = {
      type: 'batch',
      commands: [
        { type: 'card.create', card: { laneId: 'lane-a', title: 'New' } },
        { type: 'lane.update', laneId: 'lane-a', patch: { height: 400 } },
      ],
    };
    const first = run(makeBoard(), cmd);
    const other: ApplyContext = { actor: asPerson, now: first.board.cards[0]!.updatedAt, newId: () => 'other-id' };
    const replayed = applyCommand(makeBoard(), first.resolved, other);
    expect(replayed.board).toEqual(first.board);
    expect(first.cardIds).toEqual(['id-1']);
  });
});

describe('board layout', () => {
  test('createBoard sets the default layout', () => {
    expect(createBoard('b', 'B').layout).toEqual({ headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: 1400 });
    expect(DEFAULT_HEADER_WIDTH).toBe(260);
  });

  test('an old board without layout reads as the defaults and still takes commands', () => {
    const old = withCards() as Partial<Board> as Board;
    delete (old as { layout?: unknown }).layout;
    expect(boardLayout(old)).toEqual({ headerWidth: 260, contentWidth: 1400 });
    old.zones = [{ id: 'wide', name: 'Wide', x: 0, width: 1800 }];
    old.cards = [];
    expect(boardLayout(old).contentWidth).toBe(1800);
    expect(validateBoard(old)).toEqual([]);
    const r = run(old, { type: 'lane.update', laneId: 'lane-a', patch: { title: 'Still works' } });
    expect(r.board.lanes[0]!.title).toBe('Still works');
  });

  test('config.update layout is allowed and undoable, also on an old board', () => {
    const old = withCards();
    delete (old as { layout?: unknown }).layout;
    const r = run(old, { type: 'config.update', patch: { layout: { headerWidth: 320, contentWidth: 1600 } } });
    expect(boardLayout(r.board)).toEqual({ headerWidth: 320, contentWidth: 1600 });
    expect(r.inverse).toEqual({ type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 1400 } } });
    expect(boardLayout(run(r.board, r.inverse!).board)).toEqual({ headerWidth: 260, contentWidth: 1400 });
  });

  test('validateBoard checks the layout bounds and finite numbers', () => {
    const at = (layout: Board['layout']) => validateBoard({ ...makeBoard(), layout });
    expect(at({ headerWidth: 180, contentWidth: 600 })).toEqual([]);
    expect(at({ headerWidth: 600, contentWidth: 5000 })).toEqual([]);
    expect(at({ headerWidth: 179, contentWidth: 1400 }).join()).toMatch(/headerWidth/);
    expect(at({ headerWidth: 601, contentWidth: 1400 }).join()).toMatch(/headerWidth/);
    expect(at({ headerWidth: Number.NaN, contentWidth: 1400 }).join()).toMatch(/headerWidth/);
    expect(at({ headerWidth: 260, contentWidth: 599 }).join()).toMatch(/contentWidth/);
    expect(at({ headerWidth: 260, contentWidth: Number.POSITIVE_INFINITY }).join()).toMatch(/contentWidth/);
    const extra = { headerWidth: 260, contentWidth: 1400, zoom: 3 } as Board['layout'];
    expect(at(extra).join()).toMatch(/layout: unknown key "zoom"/);
  });

  test('a layout change may not cut off a card or a zone', () => {
    const b = withCards(); // c2 right edge = 600, zones end at 1400
    b.zones = [{ id: 'must', name: 'Must', x: 0, width: 700 }];
    b.cards[1]!.x = 900; // right edge 1100
    const width = (contentWidth: number) =>
      run(b, { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth } } });
    expect(boardLayout(width(1100 + GAP).board).contentWidth).toBe(1100 + GAP);
    expectError(() => width(1100 + GAP - 1), 'invalid', /contentWidth/);
    b.cards.pop();
    expectError(() => width(699), 'invalid', /contentWidth/);
  });

  test('inside a batch the layout check runs on the final board, whatever the order', () => {
    const b = withCards();
    b.zones = [{ id: 'must', name: 'Must', x: 0, width: 900 }];
    b.cards[1]!.x = 1300; // right edge 1500: beyond the 1400 width (an agent placed it)
    const shrink: Command = { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 1000 } } };
    const pullBack: Command = { type: 'card.move', cardId: 'c2', laneId: 'lane-a', zoneId: 'must', x: 300, y: 60 };
    expect(boardLayout(run(b, { type: 'batch', commands: [shrink, pullBack] }).board).contentWidth).toBe(1000);
    expectError(() => run(b, shrink), 'invalid', /contentWidth/);
  });
});

describe('layout changes never block width-neutral or growing edits', () => {
  test('resizing the value column works with a card right at the edge', () => {
    const b = withCards();
    b.cards[1]!.x = 1190; // right edge 1390: inside 1400, but within GAP of it
    const r = run(b, { type: 'config.update', patch: { layout: { headerWidth: 320, contentWidth: 1400 } } });
    expect(boardLayout(r.board).headerWidth).toBe(320);
  });

  test('growing the width is allowed even while a stray card still sticks out', () => {
    const b = withCards();
    b.cards[1]!.x = 1500; // placed by an agent past the 1400 edge
    const r = run(b, { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 1450 } } });
    expect(boardLayout(r.board).contentWidth).toBe(1450);
    expectError(
      () => run(r.board, { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 1420 } } }),
      'invalid',
      /contentWidth/,
    );
  });
});

describe('lane.growUp', () => {
  test('grows the lane and shifts its cards down, without counting them as changed', () => {
    const b = withCards();
    b.cards.push(cardFixture({ id: 'other', laneId: 'lane-b', y: 10 }));
    const r = run(b, { type: 'lane.growUp', laneId: 'lane-a', by: 50 });
    expect(r.board.lanes[0]!.height).toBe(290);
    expect(r.board.cards.map((x) => [x.id, x.y])).toEqual([
      ['c1', 90],
      ['c2', 110],
      ['other', 10],
    ]);
    expect(r.board.cards.map((x) => x.updatedAt)).toEqual(b.cards.map((x) => x.updatedAt));
    expect(r.cardIds).toEqual([]);
    expect(r.inverse).toEqual({ type: 'lane.growUp', laneId: 'lane-a', by: -50 });
    const back = run(r.board, r.inverse!).board;
    expect(positions(back)).toEqual(positions(b));
    expect(back.lanes).toEqual(b.lanes);
  });

  test('refuses a zero or non-finite amount and unknown lanes', () => {
    expectError(() => run(withCards(), { type: 'lane.growUp', laneId: 'lane-a', by: 0 }), 'invalid');
    expectError(() => run(withCards(), { type: 'lane.growUp', laneId: 'lane-a', by: Number.NaN }), 'invalid');
    expectError(() => run(withCards(), { type: 'lane.growUp', laneId: 'nope', by: 10 }), 'not_found');
  });

  test('a top-growth drop marks only the dropped card as changed', () => {
    const b = withCards();
    const plan = planDrop(b, 'c1', { x: 260 + 100, y: -40, w: CARD_W, h: CARD_H });
    if (!('commands' in plan)) throw new Error('expected a plan');
    const r = run(b, { type: 'batch', commands: plan.commands });
    expect(r.cardIds).toEqual(['c1']);
    expect(r.board.cards.find((x) => x.id === 'c2')!.y).toBe(60 + 40 + GAP);
  });
});
