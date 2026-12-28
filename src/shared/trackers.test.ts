import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { applyCommand, CommandError } from './commands';
import { describeEntry } from './history';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import {
  type CardExternal,
  externalMark,
  lockedCard,
  ownsIssueKey,
  parseMapping,
  parseSync,
  parseTrackerConnection,
  providerForm,
  publicConnection,
  type SyncLock,
  syncLockOf,
  type TrackerConnection,
} from './trackers';
import type { Board, Command } from './types';
import { validateBoard } from './validate';

const ext = (n: number, over: Partial<CardExternal> = {}): CardExternal => ({
  provider: 'github',
  key: `acme/web#${n}`,
  url: `https://github.com/acme/web/issues/${n}`,
  importedVersion: '2026-11-14T09:00:00Z',
  exportedVersion: null,
  syncedAt: '2026-11-14T09:00:01.000Z',
  ...over,
});

const board = (): Board => {
  const b = makeBoard();
  b.cards = [cardFixture({ id: 'c1' }), cardFixture({ id: 'c2', x: 300 })];
  return b;
};
/** A new write as an import or export run makes it (the store sets `trackerRun` for those alone). */
const apply = (b: Board, command: Command) =>
  applyCommand(b, command, {
    actor: asPerson,
    ...ctx(),
    boardTypes: BUILT_IN_BOARD_TYPES,
    settle: true,
    trackerRun: true,
  });
/** A new write from a request: no run marker. */
const asRequest = (b: Board, command: Command, verifiedExternal?: () => boolean) =>
  applyCommand(b, command, {
    actor: asPerson,
    ...ctx(),
    boardTypes: BUILT_IN_BOARD_TYPES,
    settle: true,
    ...(verifiedExternal ? { verifiedExternal } : {}),
  });

describe('who may link a card (security review: a link names what export updates with the board credential)', () => {
  test('a request may not set a link, in a batch neither', () => {
    const set: Command = { type: 'card.setExternal', cardId: 'c1', external: ext(12) };
    expect(() => asRequest(board(), set)).toThrow(/set only by an import or export/);
    expect(() => asRequest(board(), { type: 'batch', commands: [set] })).toThrow(/set only by an import or export/);
    try {
      asRequest(board(), set);
    } catch (e) {
      expect((e as CommandError).code).toBe('forbidden');
    }
  });

  test('a request may clear a link', () => {
    const linked = apply(board(), { type: 'card.setExternal', cardId: 'c1', external: ext(12) }).board;
    const r = asRequest(linked, { type: 'card.setExternal', cardId: 'c1', external: null });
    expect(r.board.cards[0]).not.toHaveProperty('external');
  });

  test('an undo may set back exactly a link the log recorded for that card', () => {
    const seen = ext(12);
    const verified = (cardId: string, e: CardExternal) => cardId === 'c1' && JSON.stringify(e) === JSON.stringify(seen);
    const ok = applyCommand(
      board(),
      { type: 'card.setExternal', cardId: 'c1', external: seen },
      {
        actor: asPerson,
        ...ctx(),
        boardTypes: BUILT_IN_BOARD_TYPES,
        verifiedExternal: verified,
      },
    );
    expect(ok.board.cards[0]?.external).toEqual(seen);
    expect(() =>
      applyCommand(
        board(),
        { type: 'card.setExternal', cardId: 'c1', external: ext(13) },
        {
          actor: asPerson,
          ...ctx(),
          boardTypes: BUILT_IN_BOARD_TYPES,
          verifiedExternal: verified,
        },
      ),
    ).toThrow(/set only by an import or export/);
  });

  test('replay takes a logged link as it is', () => {
    const r = applyCommand(
      board(),
      { type: 'card.setExternal', cardId: 'c1', external: ext(12) },
      {
        actor: asPerson,
        ...ctx(),
      },
    );
    expect(r.board.cards[0]?.external).toEqual(ext(12));
  });
});

describe('card.setExternal', () => {
  test('links a card and undoes back to no link', () => {
    const r = apply(board(), { type: 'card.setExternal', cardId: 'c1', external: ext(12) });
    expect(r.board.cards[0]?.external).toEqual(ext(12));
    expect(r.inverse).toEqual({ type: 'card.setExternal', cardId: 'c1', external: null });
    const undone = apply(r.board, r.inverse as Command);
    expect(undone.board.cards[0]).not.toHaveProperty('external');
  });

  test('the inverse of a change restores the previous link', () => {
    const linked = apply(board(), { type: 'card.setExternal', cardId: 'c1', external: ext(12) }).board;
    const r = apply(linked, { type: 'card.setExternal', cardId: 'c1', external: ext(12, { exportedVersion: 'v2' }) });
    expect(r.inverse).toEqual({ type: 'card.setExternal', cardId: 'c1', external: ext(12) });
  });

  test('refuses a malformed link and a javascript: url', () => {
    const bad = { ...ext(1), url: 'javascript:alert(1)' };
    expect(() => apply(board(), { type: 'card.setExternal', cardId: 'c1', external: bad })).toThrow(/http\(s\) URL/);
    const extra = { ...ext(1), secret: 'x' } as CardExternal;
    expect(() => apply(board(), { type: 'card.setExternal', cardId: 'c1', external: extra })).toThrow(/unknown key/);
  });

  test('two cards of a board may not link the same issue', () => {
    const linked = apply(board(), { type: 'card.setExternal', cardId: 'c1', external: ext(12) }).board;
    expect(() => apply(linked, { type: 'card.setExternal', cardId: 'c2', external: ext(12) })).toThrow(
      /already linked to card c1/,
    );
    const b = board();
    b.cards[0]!.external = ext(3);
    b.cards[1]!.external = ext(3);
    expect(validateBoard(b).join()).toMatch(/already linked/);
  });

  test('history says linked, synced and unlinked', () => {
    const titles = { card: () => null, board: () => null, linkType: () => null };
    const a = apply(board(), { type: 'card.setExternal', cardId: 'c1', external: ext(12) });
    expect(describeEntry(a.resolved, a.inverse, 'c1', a.board, titles)).toEqual(['Linked to GitHub acme/web#12']);
    const b = apply(a.board, { type: 'card.setExternal', cardId: 'c1', external: ext(12, { exportedVersion: 'v' }) });
    expect(describeEntry(b.resolved, b.inverse, 'c1', b.board, titles)).toEqual(['Synced with GitHub acme/web#12']);
    const c = apply(b.board, { type: 'card.setExternal', cardId: 'c1', external: null });
    expect(describeEntry(c.resolved, c.inverse, 'c1', c.board, titles)).toEqual(['Unlinked from GitHub acme/web#12']);
  });

  test('a story map does not allow it', () => {
    const b = board();
    b.type = 'story-map';
    expect(() => apply(b, { type: 'card.setExternal', cardId: 'c1', external: ext(1) })).toThrow(CommandError);
  });
});

describe('mapping and connection', () => {
  test('parseMapping makes a request canonical and refuses bad rows', () => {
    expect(parseMapping(undefined)).toEqual({ laneId: null, statuses: [], types: [], people: [] });
    expect(
      parseMapping({
        laneId: 'lane-a',
        statuses: [{ statusId: 'done', state: 'closed', label: '', extra: 1 }],
        types: [{ typeId: 'bug', label: ' bug ' }],
        people: [{ personId: 'p-dylan', login: 'dylan' }],
      }),
    ).toEqual({
      laneId: 'lane-a',
      statuses: [{ statusId: 'done', state: 'closed', label: null }],
      types: [{ typeId: 'bug', label: 'bug' }],
      people: [{ personId: 'p-dylan', login: 'dylan' }],
    });
    // Any state name passes here (Linear's workflow states); the server checks it against the provider's list on save.
    expect(parseMapping({ statuses: [{ statusId: 'x', state: ' In Progress ' }] }).statuses).toEqual([
      { statusId: 'x', state: 'In Progress', label: null },
    ]);
    expect(() => parseMapping({ statuses: [{ statusId: 'x', state: '' }] })).toThrow(/state must be 1 to/);
    expect(() => parseMapping({ statuses: [{ statusId: 'x', state: 3 }] })).toThrow(/state must be 1 to/);
    expect(() => parseMapping({ types: 'bug' })).toThrow(/list/);
  });

  test('the public connection never carries the secret', () => {
    const c: TrackerConnection = {
      boardId: 'b1',
      provider: 'github',
      target: 'acme/web',
      mapping: parseMapping(undefined),
      secret: 'ghp_secret',
      updatedAt: 'now',
      updatedBy: 'u-1',
    };
    const p = publicConnection(c);
    expect(JSON.stringify(p)).not.toContain('ghp_secret');
    expect(p.hasSecret).toBe(true);
    expect(parseTrackerConnection(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(() => parseTrackerConnection({ ...c, secret: 1 })).toThrow(/secret/);
  });

  test('the front mark is short', () => {
    expect(externalMark(ext(12))).toBe('GH #12');
    expect(externalMark({ provider: 'jira', key: 'ABC-7' })).toBe('JI ABC-7');
    // A Linear identifier names itself.
    expect(externalMark({ provider: 'linear', key: 'MEM-482' })).toBe('MEM-482');
  });

  test('an issue key belongs to its target: a repository on GitHub, a team (with or without a project) on Linear', () => {
    expect(ownsIssueKey('github', 'acme/web', 'acme/web#12')).toBe(true);
    expect(ownsIssueKey('github', 'acme/web', 'acme/website#12')).toBe(false);
    expect(ownsIssueKey('github', 'acme/web', 'acme/web#')).toBe(false);
    expect(ownsIssueKey('linear', 'MEM', 'MEM-482')).toBe(true);
    expect(ownsIssueKey('linear', 'mem/Roadmap', 'MEM-482')).toBe(true);
    expect(ownsIssueKey('linear', 'ME', 'MEM-482')).toBe(false);
    expect(ownsIssueKey('linear', 'MEM', 'ENG-482')).toBe(false);
    expect(providerForm('linear')).toEqual({ target: 'team', states: 'listed' });
    expect(providerForm('github')).toEqual({ target: 'repository', states: 'fixed' });
    expect(providerForm('unknown')).toEqual({ target: 'repository', states: 'fixed' });
  });

  test('a stored GitHub connection loads unchanged: its states are the names "open" and "closed"', () => {
    const stored = {
      boardId: 'b1',
      provider: 'github',
      target: 'acme/web',
      mapping: {
        laneId: null,
        statuses: [
          { statusId: 'in-progress', state: 'open', label: 'status:doing' },
          { statusId: 'done', state: 'closed', label: null },
        ],
        types: [],
        people: [],
      },
      secret: 'ghp_secret',
      updatedAt: 'now',
      updatedBy: 'u-1',
    };
    expect(parseTrackerConnection(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });
});

describe("a sync from Linear locks the team's cards", () => {
  test('lockedCard reads the key by the provider: "MEM-12" is the team MEM\'s, with or without a project', () => {
    const card = { external: { ...ext(12), provider: 'linear', key: 'MEM-12' } };
    const fields: SyncLock['fields'] = ['title'];
    expect(lockedCard(card, { provider: 'linear', target: 'MEM', fields })).toBe(true);
    expect(lockedCard(card, { provider: 'linear', target: 'MEM/Roadmap', fields })).toBe(true);
    expect(lockedCard(card, { provider: 'linear', target: 'ENG', fields })).toBe(false);
    expect(lockedCard(card, { provider: 'github', target: 'MEM', fields })).toBe(false);
  });
});

describe('a sync from the tracker locks its fields on linked cards (T2)', () => {
  const lock: SyncLock = { provider: 'github', target: 'acme/web', fields: ['title', 'description', 'status'] };
  const linked = () => apply(board(), { type: 'card.setExternal', cardId: 'c1', external: ext(12) }).board;
  const asUser = (b: Board, command: Command, run = false) =>
    applyCommand(b, command, {
      actor: asPerson,
      ...ctx(),
      boardTypes: BUILT_IN_BOARD_TYPES,
      syncLock: lock,
      ...(run ? { trackerRun: true } : {}),
    });

  test('synced fields of a linked card are refused for a request, with the reason', () => {
    const b = linked();
    for (const command of [
      { type: 'card.update', cardId: 'c1', patch: { title: 'Mine' } },
      { type: 'card.update', cardId: 'c1', patch: { description: 'x' } },
      { type: 'card.setStatus', cardId: 'c1', statusId: 'done' },
      { type: 'card.toggleDone', cardId: 'c1' },
      { type: 'batch', commands: [{ type: 'card.update', cardId: 'c1', patch: { title: 'Mine' } }] },
    ] as Command[]) {
      let error: unknown;
      try {
        asUser(b, command);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(CommandError);
      expect((error as CommandError).code).toBe('forbidden');
      expect((error as Error).message).toMatch(/^"(title|description|status)" is synced from GitHub$/);
    }
  });

  test('board-only fields, unlinked cards, unlocked fields and the run itself stay free', () => {
    const b = linked();
    expect(asUser(b, { type: 'card.update', cardId: 'c1', patch: { priority: 2 } }).board.cards[0]!.priority).toBe(2);
    expect(
      asUser(b, { type: 'card.move', cardId: 'c1', laneId: b.lanes[0]!.id, zoneId: null, x: 9, y: 9 }).board,
    ).toBeTruthy();
    expect(asUser(b, { type: 'card.update', cardId: 'c2', patch: { title: 'Free' } }).board.cards[1]!.title).toBe(
      'Free',
    );
    expect(asUser(b, { type: 'card.update', cardId: 'c1', patch: { typeId: null } }).board).toBeTruthy();
    expect(asUser(b, { type: 'card.update', cardId: 'c1', patch: { title: 'Run' } }, true).board.cards[0]!.title).toBe(
      'Run',
    );
  });

  test('the link of a locked card can not be cleared or changed by a request (security review)', () => {
    const b = linked();
    expect(() => asUser(b, { type: 'card.setExternal', cardId: 'c1', external: null })).toThrow(
      /the link is synced from GitHub: change the sync direction or remove the connection to unlink/,
    );
    // An unlinked card stays free to clear; the run itself may relink.
    expect(asUser(b, { type: 'card.setExternal', cardId: 'c1', external: ext(13) }, true).board).toBeTruthy();
  });

  test('a batch is judged on the cards as it found them: unlinking first frees nothing', () => {
    const b = linked();
    const sneaky: Command = {
      type: 'batch',
      commands: [
        { type: 'card.setExternal', cardId: 'c1', external: null },
        { type: 'card.update', cardId: 'c1', patch: { title: 'Mine' } },
      ],
    };
    expect(() => asUser(b, sneaky)).toThrow(/synced from GitHub/);
  });

  test('a card a batch brings back already linked is locked for its later steps (security review)', () => {
    const b = linked();
    const gone = asUser(b, { type: 'card.delete', cardId: 'c1' });
    const restore = gone.inverse as Command;
    expect(() =>
      asUser(gone.board, {
        type: 'batch',
        commands: [restore, { type: 'card.update', cardId: 'c1', patch: { title: 'Mine' } }],
      }),
    ).toThrow(/"title" is synced from GitHub/);
  });

  test('replay (no lock in the context) takes the logged entry as it is', () => {
    const b = linked();
    const r = applyCommand(
      b,
      { type: 'card.update', cardId: 'c1', patch: { title: 'Old' } },
      { actor: asPerson, ...ctx() },
    );
    expect(r.board.cards[0]!.title).toBe('Old');
  });

  test('only direction "in" locks; type and owner only when mapped', () => {
    const base = { provider: 'github', target: 'acme/web', mapping: parseMapping({}) };
    expect(syncLockOf({ ...base, sync: null })).toBeNull();
    expect(syncLockOf({ ...base, sync: { direction: 'out', everyMinutes: 5 } })).toBeNull();
    expect(syncLockOf({ ...base, sync: { direction: 'in', everyMinutes: 5 } })?.fields).toEqual([
      'title',
      'description',
      'status',
    ]);
    const mapped = parseMapping({ types: [{ typeId: 't', label: 'bug' }], people: [{ personId: 'p', login: 'l' }] });
    expect(syncLockOf({ ...base, mapping: mapped, sync: { direction: 'in', everyMinutes: 5 } })?.fields).toEqual([
      'title',
      'description',
      'status',
      'type',
      'owner',
    ]);
  });

  test('parseSync: direction, a default of 5 minutes, at least 2', () => {
    expect(parseSync(null)).toBeNull();
    expect(parseSync({ direction: 'in' })).toEqual({ direction: 'in', everyMinutes: 5 });
    expect(() => parseSync({ direction: 'sideways' })).toThrow(/direction/);
    expect(() => parseSync({ direction: 'out', everyMinutes: 1 })).toThrow(/from 2/);
    expect(() => parseSync({ direction: 'out', everyMinutes: 2.5 })).toThrow(/whole number/);
  });
});
