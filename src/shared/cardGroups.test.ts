import { describe, expect, test } from 'vitest';
import { groupsOf, MAX_GROUP_LENGTH } from './cardGroups';
import { type ApplyContext, applyCommand, CommandError } from './commands';
import { cardVisibility, normalizeFilter } from './filters';
import { describeEntry } from './history';
import { CARD_H, CARD_W, GAP } from './layout';
import { placeCard, tidyLane } from './placement';
import { mapCardTo } from './storyMapRelease';
import { asPerson, cardFixture as baseCard, ctx, makeBoard } from './testing';
import type { Board, Card, Command } from './types';
import { validateBoard } from './validate';

const c = (): ApplyContext => ({ actor: asPerson, ...ctx() });
const run = (b: Board, cmd: Command) => applyCommand(b, cmd, c());
const col = (i: number) => GAP + i * (CARD_W + GAP);
const row = (i: number) => GAP + i * (CARD_H + GAP);
/** A card of the "must" column (0–900: four cards a row) in lane-a. */
const card = (id: string, i: number, group?: string): Card =>
  baseCard({ id, zoneId: 'must', x: col(i % 4), y: row(Math.floor(i / 4)), ...(group && { group }) });

describe('placement by group (#50)', () => {
  test('a group card lands right after its group; a new group starts an empty row; nothing moves', () => {
    const b = makeBoard();
    b.lanes[0]!.height = 2000;
    // Row 0: A A A B; row 1: B . . .
    b.cards = [card('a1', 0, 'A'), card('a2', 1, 'A'), card('a3', 2, 'A'), card('b1', 3, 'B'), card('b2', 4, 'B')];
    const before = structuredClone(b.cards);
    // The slot right after a3 is b1's and the row is full: A goes on the first empty row, never among B.
    expect(placeCard(b, 'lane-a', 'must', [], 'A')).toEqual({ x: col(0), y: row(2) });
    // A new group: the first completely empty row.
    expect(placeCard(b, 'lane-a', 'must', [], 'C')).toEqual({ x: col(0), y: row(2) });
    // A free slot right after the group is taken.
    b.cards = b.cards.filter((x) => x.id !== 'b1');
    expect(placeCard(b, 'lane-a', 'must', [], 'A')).toEqual({ x: col(3), y: row(0) });
    expect(b.cards.map((x) => [x.x, x.y])).toEqual(before.filter((x) => x.id !== 'b1').map((x) => [x.x, x.y]));
  });

  test('related_to wins over the group; no group is the first free slot', () => {
    const b = makeBoard();
    // x sits far right on the second row: next to it beats right after a1.
    b.cards = [card('a1', 0, 'A'), card('x', 7)];
    expect(placeCard(b, 'lane-a', 'must', ['x'], 'A')).not.toEqual({ x: col(1), y: row(0) });
    expect(placeCard(b, 'lane-a', 'must', [], 'A')).toEqual({ x: col(1), y: row(0) });
    expect(placeCard(b, 'lane-a', 'must', [])).toEqual({ x: col(1), y: row(0) });
  });

  test('card.create places by its group and keeps it', () => {
    const b = makeBoard();
    b.cards = [card('a1', 0, 'A'), card('b1', 1, 'B')];
    const r = run(b, { type: 'card.create', card: { laneId: 'lane-a', zoneId: 'must', title: 'New', group: 'A' } });
    const made = r.board.cards.find((x) => x.title === 'New')!;
    expect(made).toMatchObject({ group: 'A', x: col(2), y: row(0) });
  });
});

describe('the group field (#50)', () => {
  test('card.update sets and clears it; undo puts the old value back; history names it', () => {
    const b = makeBoard();
    b.cards = [card('c1', 0)];
    const set = run(b, { type: 'card.update', cardId: 'c1', patch: { group: 'Calendar' } });
    expect(set.board.cards[0]!.group).toBe('Calendar');
    const cleared = run(set.board, { type: 'card.update', cardId: 'c1', patch: { group: '' } });
    expect('group' in cleared.board.cards[0]!).toBe(false);
    const back = run(cleared.board, cleared.inverse!);
    expect(back.board.cards[0]!.group).toBe('Calendar');
    const undone = run(set.board, set.inverse!);
    expect('group' in undone.board.cards[0]!).toBe(false);
    const titles = { card: () => null, board: () => null, linkType: () => null };
    expect(describeEntry(set.resolved, set.inverse, 'c1', set.board, titles)).toContain('Group: none → Calendar');
    expect(describeEntry(cleared.resolved, cleared.inverse, 'c1', cleared.board, titles)).toContain(
      'Group: Calendar → none',
    );
  });

  test('a group longer than 60 characters, or untrimmed, is refused', () => {
    const b = makeBoard();
    b.cards = [card('c1', 0)];
    const long = 'x'.repeat(MAX_GROUP_LENGTH + 1);
    expect(() => run(b, { type: 'card.update', cardId: 'c1', patch: { group: long } })).toThrow(CommandError);
    expect(() => run(b, { type: 'card.update', cardId: 'c1', patch: { group: ' Calendar' } })).toThrow(CommandError);
    expect(validateBoard({ ...b, cards: [card('c1', 0, 'x'.repeat(MAX_GROUP_LENGTH))] })).toEqual([]);
  });

  test('a filter by group shows its cards, "" standing for no group; a filter saved before has none', () => {
    const b = makeBoard();
    b.cards = [card('a', 0, 'A'), card('b', 1, 'B'), card('n', 2)];
    const vis = (groups: string[]) => {
      const f = normalizeFilter({ groups });
      return b.cards.filter((x) => cardVisibility(b, x, f, new Set()) === 'visible').map((x) => x.id);
    };
    expect(vis(['A'])).toEqual(['a']);
    expect(vis(['B', ''])).toEqual(['b', 'n']);
    expect('groups' in normalizeFilter({})).toBe(false);
  });

  test('tidy by group keeps each group together within its column', () => {
    const b = makeBoard();
    b.cards = [card('a1', 0, 'A'), card('b1', 1, 'B'), card('a2', 2, 'A'), card('n', 3), card('b2', 4, 'B')];
    const order = tidyLane(b, 'lane-a', 'group').map((p) => p.cardId);
    const groupOf = (id: string) => b.cards.find((x) => x.id === id)!.group ?? '';
    expect(order.map(groupOf)).toEqual(['A', 'A', 'B', 'B', '']);
  });

  test('groupsOf lists the groups top to bottom; a released story keeps its group', () => {
    const b = makeBoard();
    b.cards = [card('b1', 1, 'B'), card('a1', 0, 'A'), card('b2', 4, 'B')];
    expect(groupsOf(b)).toEqual(['A', 'B']);
    expect(
      mapCardTo(makeBoard(), {
        ...card('s', 0, 'Calendar'),
        createdBy: { by: asPerson, at: '2026-11-16T10:00:00.000Z' },
      }).group,
    ).toBe('Calendar');
  });
});
