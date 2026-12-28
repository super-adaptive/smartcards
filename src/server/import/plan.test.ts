import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import { applyCommand } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import type { Board, Command } from '../../shared/types';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { parseDocument } from './parse';
import { type Columns, MAX_IMPORT_CARDS, planDocument, type Subheadings, UNSECTIONED_LANE } from './plan';
import { ROADMAP, roadmapMarkdown } from './roadmapFixture';

let n = 0;
const newId = () => `id-${++n}`;
const plan = (board: Board, md: string, opts: { columns?: Columns; subheadings?: Subheadings } = {}) =>
  planDocument(board, parseDocument(md), { ...opts, newId });
const run = (board: Board, commands: Command[]) =>
  commands.length
    ? applyCommand(
        board,
        { type: 'batch', commands },
        {
          actor: MIGRATION_ACTOR,
          now: '2026-11-16T09:00:00.000Z',
          newId,
          settle: true,
          boardTypes: BUILT_IN_BOARD_TYPES,
        },
      ).board
    : board;
const empty = () => createBoard('b', 'Board');
const byKey = (b: Board, key: string) => b.cards.find((c) => c.key === key)!;

describe('planDocument (#54)', () => {
  test('the roadmap: 7 lanes, a goal per theme, 159 keyed cards and 42 needs relations', () => {
    const { plan: p, commands } = plan(empty(), roadmapMarkdown());
    expect(p.lanes.map((l) => l.title)).toEqual([1, 2, 3, 4, 5, 6, 7].map((w) => `Wave ${w}`));
    expect(p.goals).toHaveLength(ROADMAP.themes);
    expect(p.cards).toMatchObject({ new: ROADMAP.cards, updated: 0, unchanged: 0 });
    expect(p.relations).toEqual({ new: ROADMAP.relations, removed: 0, unchanged: 0 });
    // No Title column: the description is the title.
    expect(p.columns).toEqual({
      key: 'Ticket',
      title: 'Description',
      description: null,
      status: 'Status',
      link: null,
      after: 'After',
    });
    expect(p.warnings).toEqual([]);
    const b = run(empty(), commands);
    expect(b.lanes).toHaveLength(ROADMAP.lanes);
    expect(b.lanes.flatMap((l) => l.valueCards)).toHaveLength(ROADMAP.themes);
    expect(b.cards.filter((c) => c.key)).toHaveLength(ROADMAP.cards);
    expect(b.relations.filter((r) => r.typeId === 'needs')).toHaveLength(ROADMAP.relations);
    // "T-2 After T-1": T-2 needs T-1.
    const t2 = byKey(b, 'T-2');
    expect(b.relations).toContainEqual(
      expect.objectContaining({ typeId: 'needs', from: t2.id, to: byKey(b, 'T-1').id }),
    );
    expect(t2.title).toBe('Ticket 2 | part 1');
    expect(t2.valueCardIds).toEqual([b.lanes[0]!.valueCards[0]!.id]);
    expect(t2.statusId).toBe('done');
  });

  test('planned again on the board it made, nothing is left to do', () => {
    const b = run(empty(), plan(empty(), roadmapMarkdown()).commands);
    const again = plan(b, roadmapMarkdown());
    expect(again.commands).toEqual([]);
    expect(again.plan.cards).toMatchObject({ new: 0, updated: 0, unchanged: ROADMAP.cards });
    expect(again.plan.relations).toEqual({ new: 0, removed: 0, unchanged: ROADMAP.relations });
    expect(again.plan.lanes.every((l) => !l.new)).toBe(true);
    expect(again.plan.goals!.every((g) => !g.new)).toBe(true);
    expect(again.plan.missing).toEqual([]);
  });

  test('one changed status and one dropped row: 1 updated, 1 missing, only that status changes', () => {
    const b = run(empty(), plan(empty(), roadmapMarkdown()).commands);
    const next = plan(b, roadmapMarkdown({ status: { 'T-5': 'Done' }, drop: ['T-100'] }));
    expect(next.plan.cards).toMatchObject({ new: 0, updated: 1, unchanged: ROADMAP.cards - 2 });
    expect(next.plan.cards.items.find((i) => i.outcome === 'updated')).toEqual({
      key: 'T-5',
      title: 'Ticket 5 | part 1',
      lane: 'Wave 1',
      outcome: 'updated',
      changes: ['status'],
    });
    expect(next.plan.missing).toEqual([{ key: 'T-100', title: 'Ticket 100 | part 20', lane: 'Wave 4' }]);
    expect(next.commands).toEqual([{ type: 'card.setStatus', cardId: byKey(b, 'T-5').id, statusId: 'done' }]);
  });

  test('a changed "After" adds and removes the import\'s own relations; others stay', () => {
    const md = (after: string) =>
      `## L\n| Key | Title | After |\n|---|---|---|\n| A | a | ${after} |\n| B | b | |\n| C | c | |`;
    let b = run(empty(), plan(empty(), md('B')).commands);
    // A hand-made relation of another type is not the import's.
    b = run(b, [
      { type: 'relation.add', relation: { typeId: 'blocks', from: byKey(b, 'A').id, to: byKey(b, 'C').id } },
    ]);
    const next = plan(b, md('C'));
    expect(next.plan.relations).toEqual({ new: 1, removed: 1, unchanged: 0 });
    expect(next.plan.cards.items.find((i) => i.key === 'A')?.changes).toEqual(['relations']);
    b = run(b, next.commands);
    expect(b.relations.map((r) => [r.typeId, r.from, r.to])).toEqual([
      ['blocks', byKey(b, 'A').id, byKey(b, 'C').id],
      ['needs', byKey(b, 'A').id, byKey(b, 'C').id],
    ]);
  });

  test('a card that moved section moves lane and goal; a hand-linked goal of the new lane stays', () => {
    const md = (lane: string) =>
      `## One\n**G1**\n| Key | Title |\n|---|---|\n| K | k |\n## ${lane}\n**G2**\n| Key | Title |\n|---|---|\n| J | j |`;
    let b = run(empty(), plan(empty(), md('Two')).commands);
    const moved = `## One\n**G1**\n| Key | Title |\n|---|---|\n| J | j |\n## Two\n**G2**\n| Key | Title |\n|---|---|\n| K | k |`;
    const next = plan(b, moved);
    expect(next.plan.cards.items.map((i) => [i.key, i.changes])).toEqual([
      ['J', ['lane', 'goal']],
      ['K', ['lane', 'goal']],
    ]);
    b = run(b, next.commands);
    expect(b.lanes.find((l) => l.id === byKey(b, 'K').laneId)?.title).toBe('Two');
    expect(byKey(b, 'K').valueCardIds).toEqual([b.lanes[1]!.valueCards[0]!.id]);
  });

  test('the preview names unknown statuses, unknown "After" keys, duplicate keys and keyless tables', () => {
    const md = [
      '## L',
      '| Key | Title | Status | After |',
      '|---|---|---|---|',
      '| A | a | Someday | X-9 |',
      '| A | again | Done | |',
      '| B | b | done | A |',
      '| has space | c | | |',
      '## M',
      '| Title |',
      '|---|',
      '| keyless |',
    ].join('\n');
    const { plan: p, commands } = plan(empty(), md);
    expect(p.warnings).toEqual([
      'duplicate key "A" on lines 4 and 5: the later row is skipped',
      `line 7: "has space" can't be a key (1 to 64 characters, no spaces), so the card gets none`,
      'the table at line 9 has no key column: importing it again creates its cards again',
      'line 4: "After" names "X-9", which is not in the document or on the board',
      'unknown status "Someday": new cards get "Not started", known cards keep theirs',
    ]);
    expect(p.cards.new).toBe(4);
    const b = run(empty(), commands);
    expect(byKey(b, 'A').statusId).toBe('not-started');
    expect(byKey(b, 'B').statusId).toBe('done');
    // Keyless rows always create: the same document twice makes them twice.
    expect(plan(b, md).plan.cards.new).toBe(2);
  });

  test('sub-headings as groups; rows before any ## go to the Imported lane', () => {
    const md = '| Key | Title |\n|---|---|\n| Z | z |\n## L\n### Calendar\n| Key | Title |\n|---|---|\n| A | a |';
    const { plan: p, commands } = plan(empty(), md, { subheadings: 'group' });
    expect(p.lanes.map((l) => l.title)).toEqual([UNSECTIONED_LANE, 'L']);
    expect(p.groups).toEqual([{ lane: 'L', title: 'Calendar', cards: 1 }]);
    expect(p.goals).toBeUndefined();
    const b = run(empty(), commands);
    expect(byKey(b, 'A').group).toBe('Calendar');
    expect(b.lanes.flatMap((l) => l.valueCards)).toEqual([]);
  });

  test('columns named by the caller win over the defaults; a null drops one', () => {
    const md =
      '## L\n| Ref | Name | Notes | Status | Link |\n|---|---|---|---|---|\n| R1 | One | more | Done | [x](https://e.test/1) |';
    const { plan: p, commands } = plan(empty(), md, { columns: { key: 'ref', status: null } });
    expect(p.columns).toMatchObject({ key: 'Ref', title: 'Name', status: null, link: 'Link' });
    const b = run(empty(), commands);
    expect(byKey(b, 'R1')).toMatchObject({ title: 'One', statusId: 'not-started', link: 'https://e.test/1' });
  });

  test('lanes and goals already on the board are matched by title, not made again', () => {
    let b = run(empty(), [
      { type: 'lane.create', lane: { id: 'l1', title: 'Now' } },
      { type: 'valueCard.add', laneId: 'l1', valueCard: { id: 'v1', title: 'Payments' } },
    ]);
    const { plan: p, commands } = plan(b, '## Now\n**payments**\n| Key | Title |\n|---|---|\n| A | a |');
    expect(p.lanes).toEqual([{ title: 'Now', new: false, cards: 1 }]);
    expect(p.goals).toEqual([{ lane: 'Now', title: 'payments', new: false, cards: 1 }]);
    b = run(b, commands);
    expect(byKey(b, 'A')).toMatchObject({ laneId: 'l1', valueCardIds: ['v1'] });
  });

  test(`more than ${MAX_IMPORT_CARDS} rows are refused with the count`, () => {
    const rows = Array.from({ length: MAX_IMPORT_CARDS + 1 }, (_, i) => `| K-${i} | t |`);
    const md = ['## L', '| Key | Title |', '|---|---|', ...rows].join('\n');
    expect(() => plan(empty(), md)).toThrow('the document has 1,001 rows; at most 1,000 cards');
  });
});
