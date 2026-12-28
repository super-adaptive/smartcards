import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { applyCommand } from './commands';
import { columnBands, minContentWidth, zoneAt } from './layout';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Board, Command, ZoneDef } from './types';

const zone = (id: string, x: number, width: number): ZoneDef => ({ id, name: id.toUpperCase(), x, width });
const setZones = (zones: ZoneDef[]): Command => ({ type: 'config.update', patch: { zones } });
const run = (board: Board, cmd: Command) => applyCommand(board, cmd, { actor: asPerson, ...ctx(1) });

function twoColumns(): Board {
  const b = makeBoard();
  b.zones = [zone('a', 0, 400), zone('b', 400, 400)];
  b.layout = { headerWidth: 260, contentWidth: 1400 };
  b.cards = [
    cardFixture({ id: 'c1', zoneId: 'a', x: 20 }),
    cardFixture({ id: 'c2', zoneId: 'b', x: 450 }),
    cardFixture({ id: 'c3', zoneId: null, x: 1000 }),
  ];
  return b;
}

/** The two columns without the card that has no column. */
function withoutStray(): Board {
  const b = twoColumns();
  b.cards = b.cards.filter((c) => c.id !== 'c3');
  return b;
}

const xs = (b: Board) => Object.fromEntries(b.cards.map((c) => [c.id, c.x]));

describe('column writes grow the content width (#46)', () => {
  const live = { actor: asPerson, ...ctx(1), settle: true, boardTypes: BUILT_IN_BOARD_TYPES };
  const board = (): Board => ({ ...makeBoard(), layout: { headerWidth: 260, contentWidth: 1400 } });

  test('zone.add past the content width grows it; undo restores the old width', () => {
    const r = applyCommand(board(), { type: 'zone.add', zone: { id: 'later', name: 'Later' } }, live);
    expect(r.board.layout!.contentWidth).toBeGreaterThanOrEqual(minContentWidth(r.board));
    expect(r.board.layout!.contentWidth).toBeGreaterThan(1400);
    const back = applyCommand(r.board, r.inverse!, live);
    expect(back.board.layout).toEqual({ headerWidth: 260, contentWidth: 1400 });
    expect(back.board.zones.map((z) => z.id)).toEqual(['must', 'nice']);
  });

  test('a widening zone.update grows the content width', () => {
    const r = applyCommand(board(), { type: 'zone.update', zoneId: 'nice', patch: { width: 800 } }, live);
    expect(r.board.layout).toEqual({ headerWidth: 260, contentWidth: 1700 });
    const back = applyCommand(r.board, r.inverse!, live);
    expect(back.board.layout).toEqual({ headerWidth: 260, contentWidth: 1400 });
  });

  test('a write that leaves the columns inside the content changes nothing else', () => {
    const r = applyCommand(board(), { type: 'zone.update', zoneId: 'nice', patch: { name: 'Nicer' } }, live);
    expect(r.resolved.type).toBe('zone.update');
  });
});

describe('cards follow their column', () => {
  test('moving a column moves its cards, and undo moves them back', () => {
    const before = twoColumns();
    const { board, inverse, cardIds } = run(before, setZones([zone('a', 0, 600), zone('b', 600, 400)]));
    expect(xs(board)).toEqual({ c1: 20, c2: 650, c3: 1000 });
    expect(cardIds).toEqual([]);
    expect(board.cards.map((c) => c.updatedAt)).toEqual(before.cards.map((c) => c.updatedAt));
    const undone = run(board, inverse!);
    expect(xs(undone.board)).toEqual({ c1: 20, c2: 450, c3: 1000 });
  });

  test('reordering columns moves both sets of cards', () => {
    const { board } = run(twoColumns(), setZones([zone('b', 0, 400), zone('a', 400, 400)]));
    expect(xs(board)).toEqual({ c1: 420, c2: 50, c3: 1000 });
  });

  test('a renamed column moves nothing', () => {
    const b = twoColumns();
    const { board } = run(b, setZones([{ ...zone('a', 0, 400), name: 'Team A' }, zone('b', 400, 400)]));
    expect(xs(board)).toEqual(xs(b));
  });

  test('zone.update edits one column from the board as it is now, so edits made at the same time both stay', () => {
    const b = withoutStray();
    // Two editors, both looking at `b`: one renames, the other widens and tints. Applied in turn, both survive.
    const renamed = run(b, { type: 'zone.update', zoneId: 'a', patch: { name: 'Team A' } }).board;
    const both = run(renamed, { type: 'zone.update', zoneId: 'a', patch: { width: 500, color: 'teal' } }).board;
    expect(both.zones[0]).toEqual({ id: 'a', name: 'Team A', x: 0, width: 500, color: 'teal' });
    expect(both.zones[1]).toMatchObject({ x: 500 });
    expect(xs(both)).toEqual({ c1: 20, c2: 550 });
  });

  test('undo of zone.update restores only the fields it touched', () => {
    const b = withoutStray();
    const tinted = run(b, { type: 'zone.update', zoneId: 'a', patch: { color: 'teal', width: 500 } });
    const renamed = run(tinted.board, { type: 'zone.update', zoneId: 'a', patch: { name: 'Team A' } }).board;
    const undone = run(renamed, tinted.inverse!).board;
    expect(undone.zones[0]).toEqual({ id: 'a', name: 'Team A', x: 0, width: 400 });
    expect(xs(undone)).toEqual(xs(b));
  });

  test('an icon replaces a logo and the other way round; undo brings the old one back', () => {
    const b = twoColumns();
    b.zones[0] = { ...(b.zones[0] as ZoneDef), image: 'data:image/png;base64,iVBORw0KGgo=' };
    const r = run(b, { type: 'zone.update', zoneId: 'a', patch: { icon: 'Users' } });
    expect(r.board.zones[0]).toMatchObject({ icon: 'Users' });
    expect(r.board.zones[0]?.image).toBeUndefined();
    expect(run(r.board, r.inverse!).board.zones[0]).toEqual(b.zones[0]);
  });

  test("the last column reaches the lanes' edge: a card left right of it joins it at the next column change", () => {
    const b = twoColumns(); // b ends at 800, the lanes at 1400; c3 (no column) sits at 1000
    expect(columnBands(b).at(-1)).toMatchObject({ id: 'b', x: 400, width: 1000 });
    expect(zoneAt(b, 1100)).toBe('b');
    const { board } = run(b, { type: 'zone.update', zoneId: 'a', patch: { color: 'teal' } });
    expect(board.cards.find((c) => c.id === 'c3')).toMatchObject({ zoneId: 'b', x: 1000 });
  });

  test('a column never narrows past one of its cards', () => {
    expect(() => run(twoColumns(), { type: 'zone.update', zoneId: 'b', patch: { width: 200 } })).toThrow(
      /at least 270/,
    );
  });

  test('zone.add appends at the right with a fresh id; two adds made at once give two columns', () => {
    const b = twoColumns();
    const one = run(b, { type: 'zone.add', zone: { name: 'C' } });
    const two = run(one.board, { type: 'zone.add', zone: { id: 'd', name: 'D' } });
    expect(two.board.zones.map((z) => [z.name, z.x, z.width])).toEqual([
      ['A', 0, 400],
      ['B', 400, 400],
      ['C', 800, 400],
      ['D', 1200, 400],
    ]);
    expect(one.resolved).toMatchObject({ type: 'zone.add', zone: { id: expect.any(String), name: 'C' } });
  });

  test('zone.move swaps neighbours and takes the cards along; zone.remove refuses a column with cards', () => {
    const { board } = run(twoColumns(), { type: 'zone.move', zoneId: 'b', step: -1 });
    expect(xs(board)).toEqual({ c1: 420, c2: 50, c3: 1000 });
    expect(() => run(twoColumns(), { type: 'zone.remove', zoneId: 'a' })).toThrow(/used by 1 card/);
  });

  test('the first columns adopt the cards under their centre; undo gives them back to no column', () => {
    const b = makeBoard();
    b.zones = [];
    b.cards = [cardFixture({ id: 'c1', zoneId: null, x: 100 }), cardFixture({ id: 'c2', zoneId: null, x: 900 })];
    const { board, inverse } = run(b, setZones([zone('a', 0, 600), zone('b', 600, 600)]));
    expect(board.cards.map((c) => c.zoneId)).toEqual(['a', 'b']);
    const undone = run(board, inverse!);
    expect(undone.board.zones).toEqual([]);
    expect(undone.board.cards.map((c) => [c.zoneId, c.x])).toEqual([
      [null, 100],
      [null, 900],
    ]);
  });
});

describe('a batch with a config.update that adopts cards', () => {
  // Mutation check: without the core batch's flatten the inverse nests (config.update's own inverse is a batch when it
  // adopts cards) and the undo is refused as a nested batch.
  test('a batch whose config.update adopts cards undoes exactly, with a flat inverse, and redoes', () => {
    const b = makeBoard();
    b.zones = [];
    b.cards = [cardFixture({ id: 'c1', zoneId: null, x: 100 }), cardFixture({ id: 'c2', zoneId: null, x: 900 })];
    const batch: Command = {
      type: 'batch',
      commands: [
        setZones([zone('a', 0, 600), zone('b', 600, 600)]),
        { type: 'card.move', cardId: 'c1', laneId: b.cards[0]!.laneId, zoneId: 'b', x: 700, y: b.cards[0]!.y },
      ],
    };
    const done = run(b, batch);
    expect(done.inverse?.type).toBe('batch');
    const steps = (done.inverse as Extract<Command, { type: 'batch' }>).commands;
    expect(steps.some((s) => s.type === 'batch')).toBe(false);
    expect(steps.map((s) => s.type)).toEqual(['card.move', 'card.move', 'card.move', 'config.update']);
    const undone = run(done.board, done.inverse!);
    expect(undone.board.zones).toEqual(b.zones);
    expect(undone.board.cards).toEqual(b.cards.map((c) => ({ ...c, updatedAt: expect.any(String) })));
    const redone = run(undone.board, undone.inverse!);
    expect(redone.board.zones).toEqual(done.board.zones);
    expect(redone.board.cards.map((c) => [c.id, c.zoneId, c.x])).toEqual(
      done.board.cards.map((c) => [c.id, c.zoneId, c.x]),
    );
  });
});
