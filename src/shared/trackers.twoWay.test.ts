import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { applyCommand } from './commands';
import { describeEntry } from './history';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import { type CardExternal, externalErrors, parseMapping, parseSync, reversibleProblem, syncHash } from './trackers';
import type { Board, Command } from './types';
import { validateBoard } from './validate';

const ext = (over: Partial<CardExternal> = {}): CardExternal => ({
  provider: 'github',
  key: 'acme/web#1',
  url: 'https://github.com/acme/web/issues/1',
  importedVersion: '2026-11-14T09:00:00Z',
  exportedVersion: null,
  syncedAt: '2026-11-14T09:00:01.000Z',
  ...over,
});
const board = (): Board => {
  const b = makeBoard();
  b.cards = [cardFixture({ id: 'c1' })];
  return b;
};
const run = (b: Board, command: Command, trackerRun: boolean) =>
  applyCommand(b, command, {
    actor: asPerson,
    ...ctx(),
    boardTypes: BUILT_IN_BOARD_TYPES,
    settle: true,
    ...(trackerRun ? { trackerRun: true } : {}),
  });

describe('two-way sync (T3)', () => {
  const statuses = makeBoard().statuses;
  const full = parseMapping({
    statuses: statuses.map((s, i) => ({
      statusId: s.id,
      state: s.role === 'done' || s.role === 'dropped' ? 'closed' : 'open',
      label: i === 0 ? null : `status:${s.id}`,
    })),
  });

  test('Linear: workflow state names are compared without regard to case, and a shared one names both statuses', () => {
    const names = ['Backlog', 'Todo', 'In Progress', 'In Review', 'Done', 'Canceled', 'Archive'];
    const linear = parseMapping({ statuses: statuses.map((s, i) => ({ statusId: s.id, state: names[i] })) });
    expect(reversibleProblem(statuses, linear)).toBeNull();
    const shared = parseMapping({
      statuses: statuses.map((s, i) => ({ statusId: s.id, state: i === 1 ? 'todo' : names[i] })),
    });
    // "Todo" and "todo" are one state: two statuses can't both read as it.
    shared.statuses[1]!.state = 'TODO';
    shared.statuses[0]!.state = 'Todo';
    expect(reversibleProblem(statuses, shared)).toMatch(/both read as TODO/);
  });

  test('a mapping runs both ways only when every status has its own state and label', () => {
    expect(reversibleProblem(statuses, full)).toBeNull();
    expect(reversibleProblem(statuses, { statuses: full.statuses.slice(1) })).toMatch(/"Not started" has no state/);
    const twice = { statuses: full.statuses.map((r, i) => (i === 1 ? { ...r, label: null } : r)) };
    expect(reversibleProblem(statuses, twice)).toMatch(/"Not started" and "In progress" both read as open/);
    const byCase = {
      statuses: [...full.statuses, { statusId: 'x', state: 'open' as const, label: 'STATUS:IN-PROGRESS' }],
    };
    expect(reversibleProblem([...statuses, { id: 'x', name: 'X' }], byCase)).toMatch(/both read as open/);
    expect(parseSync({ direction: 'both' })).toEqual({ direction: 'both', everyMinutes: 5 });
  });

  test("a note is the run's alone; marks clear by any editor; undo puts them back", () => {
    const note = {
      kind: 'conflict' as const,
      field: 'title' as const,
      lost: { side: 'tracker' as const, value: 'Theirs', at: '2026-11-14T09:00:00Z' },
      kept: { side: 'board' as const, at: '2026-11-14T09:01:00Z' },
    };
    const marks = [{ kind: 'conflict' as const, field: 'title' as const, at: '2026-11-14T09:02:00Z' }];
    const cmd: Command = { type: 'card.syncMarks', cardId: 'c1', marks, note };
    expect(() => run(board(), cmd, false)).toThrow(/written only by a tracker sync/);
    const marked = run(board(), cmd, true);
    expect(marked.board.cards[0]!.syncMarks).toEqual(marks);
    expect(validateBoard(marked.board)).toEqual([]);
    const titles = { card: () => null, board: () => null, linkType: () => null };
    expect(describeEntry(marked.resolved, marked.inverse, 'c1', marked.board, titles)).toEqual([
      "Sync conflict on title: the board's later change was kept; the tracker's “Theirs” was overwritten",
    ]);
    const cleared = run(marked.board, { type: 'card.syncMarks', cardId: 'c1', marks: null }, false);
    expect(cleared.board.cards[0]).not.toHaveProperty('syncMarks');
    expect(describeEntry(cleared.resolved, cleared.inverse, 'c1', cleared.board, titles)).toEqual([
      'Sync marks cleared',
    ]);
    expect(run(cleared.board, cleared.inverse as Command, false).board.cards[0]!.syncMarks).toEqual(marks);
    const odd = { type: 'card.syncMarks', cardId: 'c1', marks: [{ kind: 'odd', field: 'title', at: 'x' }] };
    expect(() => run(board(), odd as never, false)).toThrow(/syncMarks\[0\] is invalid/);
  });

  test('a link may carry the agreed hashes; anything else in base is refused', () => {
    expect(externalErrors(ext({ base: { title: syncHash('A'), status: syncHash('done') } }), 'c')).toEqual([]);
    expect(externalErrors(ext({ base: { colour: 'x' } as never }), 'c')).toEqual([
      'c: external base must map synced fields to hashes',
    ]);
    expect(syncHash('A')).not.toBe(syncHash('B'));
    expect(syncHash('A')).toBe(syncHash('A'));
  });
});
