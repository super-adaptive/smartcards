import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import type { User } from '../shared/accounts';
import { boardAccessOf } from '../shared/boardAccess';
import { brainstormOf, IDEAS_LANE, isTheme } from '../shared/brainstorm';
import { CommandError } from '../shared/commands';
import { ROLE_DENIED } from '../shared/permissions';
import { slotX, slotY } from '../shared/storyMap';
import { asAgentSelf } from '../shared/testing';
import type { Actor, Board, ChangeEntry, Command, Id } from '../shared/types';
import { validateBoard } from '../shared/validate';
import { createApp } from './app';
import { type Authorize, createAuthorize, RoleDenied } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { ensureOnRoster, loginWrite } from './auth/roster';
import { createToken } from './auth/tokens';
import { createMcpHandler } from './mcp';
import { MIGRATION_ACTOR } from './migrateRoles';
import type { DocWrite, StorageBackend } from './storage/backend';
import type { BackendEnv } from './storage/contract';
import { opts } from './storage/contract';
import { FileBackend } from './storage/file';
import { migrateStorage } from './storage/migrate';
import { PostgresBackend } from './storage/postgres';
import { SqliteBackend } from './storage/sqlite';
import { BoardStore } from './store';
import { type SignedInApp, signedInApp, testAuth, testUser } from './testing/auth';

const RESTORE_MISMATCH = 'restore must match a recorded deletion';
const BOARD = 'ideas';

/** The backend matrix: every storage a brainstorm board must live in. Postgres only with TEST_POSTGRES_URL. */
const pgUrl = process.env.TEST_POSTGRES_URL;
const pgAdmin = pgUrl ? new SQL({ url: pgUrl, max: 2 }) : null;
afterAll(async () => {
  await pgAdmin?.close();
});
const MATRIX: [string, () => Promise<BackendEnv>][] = [
  [
    'file',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'sab-brainstorm-'));
      return { backend: () => new FileBackend(root), cleanup: () => rm(root, { recursive: true, force: true }) };
    },
  ],
  [
    'sqlite',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'sab-brainstorm-'));
      return {
        backend: () => new SqliteBackend(join(root, 'boards.db')),
        cleanup: () => rm(root, { recursive: true, force: true }),
      };
    },
  ],
  ...(pgUrl
    ? ([
        [
          'postgres',
          async () => {
            const schema = `sa_test_${Math.random().toString(36).slice(2, 10)}`;
            return {
              backend: () => new PostgresBackend({ url: pgUrl, schema }),
              cleanup: async () => {
                await pgAdmin!.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
              },
            };
          },
        ],
      ] as [string, () => Promise<BackendEnv>][])
    : []),
];
if (!pgUrl) console.warn('brainstorm.buntest: TEST_POSTGRES_URL is not set, the postgres backend is skipped');

const sticky = (id: string, x: number, y: number): Command => ({
  type: 'card.create',
  card: { id, laneId: IDEAS_LANE, title: id, x, y },
});
const propose = (cardIds: string[], title = 'Theme'): Command => ({
  type: 'brainstorm.propose',
  title,
  description: 'why',
  cardIds,
});
const move = (cardId: string, x: number, y: number): Command => ({
  type: 'card.move',
  cardId,
  laneId: IDEAS_LANE,
  zoneId: null,
  x,
  y,
});

/** A brainstorm board `ideas` with stickies s1 to s5 spread along the top of its lane. */
async function withStickies(store: BoardStore) {
  await store.create(BOARD, 'Ideas', { type: 'brainstorm' });
  for (let i = 1; i <= 5; i++) await store.apply(BOARD, sticky(`s${i}`, 100 + (i - 1) * 300, 100), asAgentSelf);
}
const MAIN = 'main';
const MAIN_LANE = 'lm';
/** A main board `main` with lane `lm` and card m1, on the brainstorm board's canvas. */
async function withMain(store: BoardStore, canvasId?: Id) {
  await store.create(MAIN, 'Main', canvasId ? { canvasId } : {});
  await store.apply(MAIN, { type: 'lane.create', lane: { id: MAIN_LANE, title: 'Lane' } }, asAgentSelf);
  await store.apply(MAIN, { type: 'card.create', card: { id: 'm1', laneId: MAIN_LANE, title: 'm1' } }, asAgentSelf);
}
const sendTo = (cardId: Id, to = MAIN, laneId = MAIN_LANE): Command => ({
  type: 'card.moveToBoard',
  to,
  places: [{ cardId, laneId, zoneId: null, x: 400, y: 20 }],
});
const stepsOf = (c: Command): Command[] => (c.type === 'batch' ? c.commands : [c]);
const proposals = (store: BoardStore) => brainstormOf(store.get(BOARD))!.proposals;
const run = (store: BoardStore, cmd: Command) => store.apply(BOARD, cmd, asAgentSelf).then((a) => a.change);
const undo = (store: BoardStore, change: ChangeEntry) =>
  store.apply(BOARD, change.inverse as Command, asAgentSelf, { undo: true }).then((a) => a.change);
const MAP = 'map';
/** A story map `map` feeding `main` (on the default canvas unless named), with column `ca` on lane `lm`. */
async function withMap(store: BoardStore, canvasId?: Id) {
  await store.create(MAP, 'Map', { type: 'story-map', mainBoardId: MAIN, ...(canvasId ? { canvasId } : {}) });
  const addColumn: Command = { type: 'storyMap.addColumn', column: { id: 'ca', name: 'Column' }, laneId: MAIN_LANE };
  await store.apply(MAP, addColumn, asAgentSelf);
}
/** A send of a card of the brainstorm board into a slot of column `ca` on the story map. */
const toSlot = (store: BoardStore, cardId: Id, slot: number): Command => {
  const map = store.get(MAP);
  const place = { cardId, laneId: map.lanes[0]!.id, zoneId: 'ca', x: slotX(map, 'ca'), y: slotY(slot) };
  return { type: 'card.moveToBoard', to: MAP, places: [place] };
};
const sendToSlot = (store: BoardStore, cardId: Id, slot: number) => run(store, toSlot(store, cardId, slot));
const releaseAll = (store: BoardStore) =>
  store.apply(MAP, { type: 'storyMap.release' }, asAgentSelf).then((a) => a.change);
/** s1 sent into slot 0 of the story map, the slice line under it. */
async function sentToMap(store: BoardStore) {
  await withStickies(store);
  await withMain(store);
  await withMap(store);
  await sendToSlot(store, 's1', 0);
  await store.apply(MAP, { type: 'storyMap.setSlice', slice: 1 }, asAgentSelf);
}
async function refusal(p: Promise<unknown>): Promise<CommandError> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  if (!(e instanceof CommandError)) throw new Error(`expected a CommandError, got ${String(e)}`);
  return e;
}

for (const [name, makeEnv] of MATRIX) {
  describe(`brainstorm boards on ${name}`, () => {
    let env: BackendEnv;
    let opened: BoardStore[];
    beforeEach(async () => {
      env = await makeEnv();
      opened = [];
    });
    afterEach(async () => {
      for (const s of opened) await s.close();
      await env.cleanup();
    });
    const open = async (backend: StorageBackend = env.backend()) => {
      const store = await BoardStore.open(backend, opts());
      opened.push(store);
      return store;
    };
    const reopen = async (store: BoardStore) => {
      opened.splice(opened.indexOf(store), 1);
      await store.close();
      return open();
    };

    test('a member creates a brainstorm board and is its board admin', async () => {
      let store = await open();
      await store.create(BOARD, 'Ideas', { type: 'brainstorm', admin: 'u-ann' });
      const check = (b: Board) => {
        expect(b.type).toBe('brainstorm');
        expect(boardAccessOf(b).admins).toEqual(['u-ann']);
        expect(boardAccessOf(b).editing).toBe('everyone');
        expect(brainstormOf(b)).toEqual({ proposals: [] });
      };
      check(store.get(BOARD));
      store = await reopen(store);
      check(store.get(BOARD));
      expect(store.list().find((b) => b.id === BOARD)?.type).toBe('brainstorm');
    });

    test('a move out and an accept sent together both land, in order', async () => {
      const store = await open();
      await withStickies(store);
      await run(store, propose(['s1', 's2', 's3']));
      const p = proposals(store)[0]!;
      const [moved, accepted] = await Promise.all([
        store.apply(BOARD, move('s3', 1500, 1500), asAgentSelf),
        store.apply(BOARD, { type: 'brainstorm.accept', proposalId: p.id }, asAgentSelf),
      ]);
      expect(accepted.change.seq).toBe(moved.change.seq + 1);
      // The move's settle pass pruned s3, so the theme holds only what was still in the proposal.
      expect(moved.change.command.type).toBe('batch');
      const theme = store.get(BOARD).cards.find(isTheme)!;
      expect(theme.gathered!.map((c) => c.id)).toEqual(['s1', 's2']);
      expect(store.get(BOARD).cards.find((c) => c.id === 's3')).toMatchObject({ x: 1500, y: 1500 });
      expect(proposals(store)).toEqual([]);
    });

    describe('undo payloads are checked against the log', () => {
      test('a proposal restore must be the logged inverse of its latest removal, once', async () => {
        const store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2']));
        const withdrawn = await run(store, { type: 'brainstorm.withdraw', proposalId: proposals(store)[0]!.id });
        const restore = withdrawn.inverse as Extract<Command, { type: 'brainstorm.restoreProposal' }>;
        // R4: the members a restore carries are the logged ones.
        const forged = { ...restore, proposal: { ...restore.proposal, cardIds: ['s1', 's2', 's4'] } };
        expect((await refusal(undo(store, { ...withdrawn, inverse: forged }))).message).toBe(RESTORE_MISMATCH);
        expect(proposals(store)).toEqual([]);
        await undo(store, withdrawn);
        expect(proposals(store).map((q) => q.cardIds)).toEqual([['s1', 's2']]);
        // Once: a second restore of the same removal is refused.
        expect((await refusal(undo(store, withdrawn))).message).toBe(RESTORE_MISMATCH);
      });

      test('a restore of a proposal that was accepted, never removed, is refused', async () => {
        const store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2']));
        const p = structuredClone(proposals(store)[0]!);
        await run(store, { type: 'brainstorm.accept', proposalId: p.id });
        const forged: Command = { type: 'brainstorm.restoreProposal', proposal: p, moves: [] };
        expect((await refusal(run(store, forged))).message).toBe(RESTORE_MISMATCH);
      });

      test('a prune undoes and redoes: the redo is the logged inverse of the undo', async () => {
        const store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2', 's3']));
        const moved = await run(store, move('s3', 1500, 1500));
        expect(proposals(store)[0]!.cardIds).toEqual(['s1', 's2']);
        const undone = await undo(store, moved);
        expect(proposals(store)[0]!.cardIds).toEqual(['s1', 's2', 's3']);
        const redone = await undo(store, undone);
        expect(proposals(store)[0]!.cardIds).toEqual(['s1', 's2']);
        await undo(store, redone);
        expect(proposals(store)[0]!.cardIds).toEqual(['s1', 's2', 's3']);
        expect(validateBoard(store.get(BOARD))).toEqual([]);
      });

      test('an unaccept must be the logged inverse of the latest accept of that theme', async () => {
        const store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2']));
        const accepted = await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
        const unaccept = accepted.inverse as Extract<Command, { type: 'brainstorm.unaccept' }>;
        const forged = { ...unaccept, proposal: { ...unaccept.proposal, title: 'Other' } };
        expect((await refusal(undo(store, { ...accepted, inverse: forged }))).message).toBe(RESTORE_MISMATCH);
        // A break open and its undo in between leave the accept the latest one of the theme.
        const broken = await run(store, { type: 'brainstorm.breakOpen', themeId: unaccept.themeId });
        await undo(store, broken);
        await undo(store, accepted);
        expect(proposals(store).map((q) => q.title)).toEqual(['Theme']);
        expect(store.get(BOARD).cards.some(isTheme)).toBe(false);
        // A redo accepts again; its undo is the new accept's inverse.
        const reaccepted = await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
        expect((await refusal(undo(store, accepted))).message).toBe(RESTORE_MISMATCH);
        await undo(store, reaccepted);
        expect(store.get(BOARD).cards.some(isTheme)).toBe(false);
      });

      test('a regather must be the logged inverse of the latest break open of that theme', async () => {
        const store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2']));
        const accepted = await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
        const themeId = (accepted.command as Extract<Command, { type: 'brainstorm.accept' }>).themeId!;
        const broken = await run(store, { type: 'brainstorm.breakOpen', themeId });
        const regather = broken.inverse as Extract<Command, { type: 'brainstorm.regather' }>;
        const forged = { ...regather, theme: { ...regather.theme, title: 'Renamed' } };
        expect((await refusal(undo(store, { ...broken, inverse: forged }))).message).toBe(RESTORE_MISMATCH);
        const regathered = await undo(store, broken);
        expect(store.get(BOARD).cards.find(isTheme)?.title).toBe('Theme');
        expect((await refusal(undo(store, broken))).message).toBe(RESTORE_MISMATCH);
        // Redo and undo again: the stickies' times changed when they were out, and the new inverse says so.
        const rebroken = await undo(store, regathered);
        await undo(store, rebroken);
        expect(
          store
            .get(BOARD)
            .cards.find(isTheme)
            ?.gathered?.map((c) => c.id),
        ).toEqual(['s1', 's2']);
        expect(validateBoard(store.get(BOARD))).toEqual([]);
      });

      test('an undo that takes a sticky out of another proposal settles: that proposal is pruned', async () => {
        const store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2']));
        const accepted = await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
        const themeId = (accepted.command as Extract<Command, { type: 'brainstorm.accept' }>).themeId!;
        const broken = await run(store, { type: 'brainstorm.breakOpen', themeId });
        await run(store, propose(['s1', 's4'], 'Other'));
        // Regathering takes s1 off the board: the settle pass runs on the undo and withdraws "Other".
        const regathered = await undo(store, broken);
        expect(regathered.command.type).toBe('batch');
        expect(proposals(store)).toEqual([]);
        expect(validateBoard(store.get(BOARD))).toEqual([]);
        // The unaccept still matches its accept, and the board stays valid.
        await undo(store, accepted);
        expect(proposals(store).map((q) => q.cardIds)).toEqual([['s1', 's2']]);
        expect(validateBoard(store.get(BOARD))).toEqual([]);
        // A redo accepts it again.
        await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
        expect(store.get(BOARD).cards.some(isTheme)).toBe(true);
      });
    });

    describe('sending across boards (§8)', () => {
      /** Every commitMany the backend is given from now on. */
      const spyMany = (backend: StorageBackend) => {
        const writes: DocWrite[][] = [];
        const commitMany = backend.commitMany.bind(backend);
        backend.commitMany = (w) => {
          writes.push([...w]);
          return commitMany(w);
        };
        return writes;
      };

      test('a send is one commitMany: the brainstorm board keeps a clone, the target has the card', async () => {
        const backend = env.backend();
        const store = await open(backend);
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2', 's3']));
        const many = spyMany(backend);
        const sent = await run(store, sendTo('s1'));

        expect(many).toHaveLength(1);
        expect(many[0]!.map((d) => `${d.kind}:${d.id}`).sort()).toEqual([`board:${BOARD}`, `board:${MAIN}`]);
        expect(stepsOf(sent.command).map((s) => s.type)).toEqual(['brainstorm.prune', 'card.moveToBoard']);
        const ideas = store.get(BOARD);
        expect(ideas.cards.map((c) => c.id)).not.toContain('s1');
        expect(ideas.clones?.map((k) => [k.id, k.of])).toEqual([['s1', { boardId: MAIN, cardId: 's1' }]]);
        expect(proposals(store)[0]!.cardIds).toEqual(['s2', 's3']);
        const arrived = store.get(MAIN).cards.find((c) => c.id === 's1')!;
        expect(arrived).toMatchObject({ laneId: MAIN_LANE, typeId: null, statusId: store.get(MAIN).statuses[0]!.id });
        expect(store.changes(MAIN).at(-1)!.command.type).toBe('card.arrive');
        expect(validateBoard(ideas)).toEqual([]);
        expect(validateBoard(store.get(MAIN))).toEqual([]);
      });

      test('a failing commitMany leaves both boards as they were', async () => {
        const backend = env.backend();
        const store = await open(backend);
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2']));
        const before = { ideas: store.get(BOARD), main: store.get(MAIN) };
        const logs = { ideas: store.changes(BOARD).length, main: store.changes(MAIN).length };
        backend.commitMany = async () => {
          throw new Error('disk full');
        };
        await expect(run(store, sendTo('s1'))).rejects.toThrow('disk full');
        expect(store.get(BOARD)).toEqual(before.ideas);
        expect(store.get(MAIN)).toEqual(before.main);
        expect({ ideas: store.changes(BOARD).length, main: store.changes(MAIN).length }).toEqual(logs);
        const reopened = await reopen(store);
        expect(reopened.get(BOARD)).toEqual(before.ideas);
        expect(reopened.get(MAIN)).toEqual(before.main);
      });

      test('undoing a send restores both boards and removes the clone; redo sends again', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2', 's3'], 'Three'));
        await run(store, propose(['s4', 's5'], 'Two'));
        const byId = (b: Board) => [...b.cards].sort((x, y) => (x.id < y.id ? -1 : 1));
        const before = { cards: byId(store.get(BOARD)), proposals: proposals(store), main: byId(store.get(MAIN)) };

        const pruned = await run(store, sendTo('s1'));
        const withdrawn = await run(store, sendTo('s4'));
        expect(stepsOf(withdrawn.command).map((s) => s.type)).toEqual(['brainstorm.prune', 'card.moveToBoard']);
        expect(proposals(store).map((p) => [p.title, p.cardIds])).toEqual([['Three', ['s2', 's3']]]);

        const undid4 = await undo(store, withdrawn);
        const undid1 = await undo(store, pruned);
        expect(stepsOf(undid1.command).map((s) => s.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
        expect(byId(store.get(BOARD))).toEqual(before.cards);
        expect(proposals(store)).toEqual(before.proposals);
        expect(store.get(BOARD).clones ?? []).toEqual([]);
        expect(byId(store.get(MAIN))).toEqual(before.main);
        expect(store.changes(MAIN).at(-1)!.command.type).toBe('card.depart');
        expect(validateBoard(store.get(BOARD))).toEqual([]);

        // Redo, in the order they were undone: the proposals are pruned and withdrawn again, the clones come back.
        const redid1 = await undo(store, undid1);
        const redid4 = await undo(store, undid4);
        expect(proposals(store).map((p) => [p.title, p.cardIds])).toEqual([['Three', ['s2', 's3']]]);
        expect(store.get(BOARD).clones?.map((k) => k.id)).toEqual(['s1', 's4']);
        expect(store.get(MAIN).cards.map((c) => c.id)).toEqual(expect.arrayContaining(['s1', 's4']));
        // And undone once more.
        await undo(store, redid4);
        await undo(store, redid1);
        expect(byId(store.get(BOARD))).toEqual(before.cards);
        expect(proposals(store)).toEqual(before.proposals);
        expect(validateBoard(store.get(BOARD))).toEqual([]);
      });

      test('two sends from one proposal undo in reverse order, redo, and undo in forward order (R12)', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2', 's3', 's4'], 'Four'));
        const byId = (b: Board) => [...b.cards].sort((x, y) => (x.id < y.id ? -1 : 1));
        const before = { cards: byId(store.get(BOARD)), proposals: proposals(store), main: byId(store.get(MAIN)) };
        const sent1 = await run(store, sendTo('s1'));
        const sent2 = await run(store, sendTo('s2'));
        expect(proposals(store)[0]!.cardIds).toEqual(['s3', 's4']);

        // Reverse order: each undo restores the proposal as its send found it.
        const undid2 = await undo(store, sent2);
        expect(stepsOf(undid2.command).map((s) => s.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
        expect(proposals(store)[0]!.cardIds).toEqual(['s2', 's3', 's4']);
        const undid1 = await undo(store, sent1);
        expect(stepsOf(undid1.command).map((s) => s.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
        expect(byId(store.get(BOARD))).toEqual(before.cards);
        expect(proposals(store)).toEqual(before.proposals);
        expect(byId(store.get(MAIN))).toEqual(before.main);
        expect(validateBoard(store.get(BOARD))).toEqual([]);

        // Redo both, in the order they were sent.
        const resent1 = await undo(store, undid1);
        const resent2 = await undo(store, undid2);
        expect(proposals(store)[0]!.cardIds).toEqual(['s3', 's4']);
        expect(store.get(BOARD).clones?.map((k) => k.id)).toEqual(['s1', 's2']);

        // Forward order: s1's send left [s2, s3, s4], not what is pending now, so s1 comes back alone.
        const back1 = await undo(store, resent1);
        expect(stepsOf(back1.command).map((s) => s.type)).toEqual(['card.moveBack']);
        expect(proposals(store)[0]!.cardIds).toEqual(['s3', 's4']);
        // s2's send left [s3, s4]: its undo restores [s2, s3, s4].
        const back2 = await undo(store, resent2);
        expect(stepsOf(back2.command).map((s) => s.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
        expect(proposals(store)[0]!.cardIds).toEqual(['s2', 's3', 's4']);
        expect(store.get(BOARD).cards.map((c) => c.id)).toEqual(expect.arrayContaining(['s1', 's2']));
        expect(store.get(BOARD).clones ?? []).toEqual([]);
        expect(validateBoard(store.get(BOARD))).toEqual([]);
      });

      test('a client-sent restore of an earlier send is still matched against the latest removal (R3)', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2', 's3', 's4'], 'Four'));
        const sent1 = await run(store, sendTo('s1'));
        const sent2 = await run(store, sendTo('s2'));
        await undo(store, sent2);
        // s1's logged restore, sent on its own by a client: not the inverse of the latest removal, so refused.
        const restore = stepsOf(sent1.inverse as Command).find((c) => c.type === 'brainstorm.restoreProposal')!;
        expect((await refusal(run(store, restore))).message).toBe(RESTORE_MISMATCH);
        expect((await refusal(undo(store, { ...sent1, inverse: restore }))).message).toBe(RESTORE_MISMATCH);
        expect(proposals(store)[0]!.cardIds).toEqual(['s2', 's3', 's4']);
      });

      test('a proposal decided on after the send stays as it is when the send is undone', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2', 's3'], 'Three'));
        await run(store, propose(['s4', 's5'], 'Two'));
        const pruned = await run(store, sendTo('s1'));
        const withdrawn = await run(store, sendTo('s4'));
        // "Three" (pruned to s2, s3) becomes a theme; s5, freed by the withdrawal, goes into a new proposal.
        await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
        await store.apply(BOARD, sticky('s6', 1300, 100), asAgentSelf);
        await run(store, propose(['s5', 's6'], 'Later'));
        const theme = store.get(BOARD).cards.find(isTheme)!;
        const later = proposals(store);

        // Only the cards come back: the logged undo is the bare moveBack, which a replay accepts.
        for (const send of [withdrawn, pruned]) {
          const undone = await undo(store, send);
          expect(stepsOf(undone.command).map((s) => s.type)).toEqual(['card.moveBack']);
        }
        const ideas = store.get(BOARD);
        expect(ideas.cards.map((c) => c.id)).toEqual(expect.arrayContaining(['s1', 's4']));
        expect(ideas.cards.find(isTheme)).toEqual(theme);
        expect(proposals(store)).toEqual(later);
        expect(validateBoard(ideas)).toEqual([]);
      });

      test('undo is refused after an edit on the target', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        await run(store, propose(['s1', 's2', 's3']));
        const sent = await run(store, sendTo('s1'));
        await store.apply(MAIN, { type: 'card.update', cardId: 's1', patch: { title: 'Changed' } }, asAgentSelf);
        const ideas = store.get(BOARD);
        const main = store.get(MAIN);
        const e = await refusal(undo(store, sent));
        expect(e.code).toBe('conflict');
        expect(e.message.startsWith("Can't undo the move: ")).toBe(true);
        expect(store.get(BOARD)).toEqual(ideas);
        expect(store.get(MAIN)).toEqual(main);
      });

      describe('the link follows a release (§8)', () => {
        test('a release repoints the brainstorm clone in the same commit', async () => {
          const backend = env.backend();
          let store = await open(backend);
          await sentToMap(store);
          expect(store.get(BOARD).clones?.map((k) => [k.id, k.of])).toEqual([['s1', { boardId: MAP, cardId: 's1' }]]);
          const many = spyMany(backend);
          const released = await releaseAll(store);
          const items = (released.command as { items: { id: Id; mainCardId: Id }[] }).items;
          expect(items.map((i) => i.id)).toEqual(['s1']);
          const mainCardId = items[0]!.mainCardId;

          expect(many).toHaveLength(1);
          expect(many[0]!.map((d) => `${d.kind}:${d.id}`).sort()).toEqual(
            [`board:${BOARD}`, `board:${MAIN}`, `board:${MAP}`].sort(),
          );
          const linked = [['s1', { boardId: MAIN, cardId: mainCardId }]];
          expect(store.get(BOARD).clones?.map((k) => [k.id, k.of])).toEqual(linked);
          const arrival = store.changes(MAIN).at(-1)!;
          expect(arrival.command.type).toBe('card.arrive');
          const repoint = store.changes(BOARD).at(-1)!;
          expect(repoint.command).toEqual({
            type: 'clone.repoint',
            from: { boardId: MAIN, seq: arrival.seq },
            clones: [{ cloneId: 's1', of: { boardId: MAIN, cardId: mainCardId } }],
          });
          expect([repoint.at, repoint.actor]).toEqual([released.at, released.actor]);
          for (const id of [BOARD, MAIN, MAP]) expect(validateBoard(store.get(id))).toEqual([]);

          store = await reopen(store);
          expect(store.get(BOARD).clones?.map((k) => [k.id, k.of])).toEqual(linked);
        });

        test('a release with no brainstorm clones writes nothing extra', async () => {
          const backend = env.backend();
          const store = await open(backend);
          await sentToMap(store);
          // A story of the map's own under s1; only it is released.
          const story: Command = { type: 'storyMap.add', card: { id: 'st', title: 'Story' }, zoneId: 'ca', slot: 1 };
          await store.apply(MAP, story, asAgentSelf);
          const ideas = store.get(BOARD);
          const log = store.changes(BOARD).length;
          const many = spyMany(backend);
          await store.apply(MAP, { type: 'storyMap.release', cardIds: ['st'] }, asAgentSelf);
          expect(many).toHaveLength(1);
          expect(many[0]!.map((d) => `${d.kind}:${d.id}`).sort()).toEqual([`board:${MAIN}`, `board:${MAP}`]);
          expect(store.get(BOARD)).toEqual(ideas);
          expect(store.changes(BOARD)).toHaveLength(log);
        });

        test('unrelease is refused once the brainstorm link followed', async () => {
          const store = await open();
          await sentToMap(store);
          const released = await releaseAll(store);
          const before = { ideas: store.get(BOARD), main: store.get(MAIN), map: store.get(MAP) };
          const unrelease: Command = { type: 'storyMap.unrelease', releaseSeq: released.seq };
          const e = await refusal(store.apply(MAP, unrelease, asAgentSelf));
          expect([e.code, e.message]).toEqual([
            'conflict',
            '"s1" was sent on from brainstorm Ideas; its link now points at Main, so the release can\'t be undone',
          ]);
          expect({ ideas: store.get(BOARD), main: store.get(MAIN), map: store.get(MAP) }).toEqual(before);
        });

        test('a failing commit of a release leaves all three boards as they were', async () => {
          const backend = env.backend();
          const store = await open(backend);
          await sentToMap(store);
          const before = { ideas: store.get(BOARD), main: store.get(MAIN), map: store.get(MAP) };
          const many: DocWrite[][] = [];
          backend.commitMany = async (w) => {
            many.push([...w]);
            throw new Error('disk full');
          };
          await expect(releaseAll(store)).rejects.toThrow('disk full');
          // The brainstorm host was in the one commit that failed, so nothing of the release is anywhere.
          expect(many.at(-1)!.map((d) => d.id)).toContain(BOARD);
          expect({ ideas: store.get(BOARD), main: store.get(MAIN), map: store.get(MAP) }).toEqual(before);
          const reopened = await reopen(store);
          expect({ ideas: reopened.get(BOARD), main: reopened.get(MAIN), map: reopened.get(MAP) }).toEqual(before);
        });
      });
    });

    describe('closing the session (§9)', () => {
      const archive: Command = { type: 'brainstorm.archive' };

      test('restore undoes archive exactly', async () => {
        let store = await open();
        await withStickies(store);
        await run(store, propose(['s1', 's2']));
        await run(store, propose(['s3', 's4'], 'Two'));
        const before = store.get(BOARD);
        const archived = await run(store, archive);
        expect(store.get(BOARD).archived).toMatchObject({ by: asAgentSelf });
        expect(proposals(store)).toEqual([]);
        // The undo is checked against the log: a restore carrying another proposal is refused.
        const restore = archived.inverse as Extract<Command, { type: 'brainstorm.restore' }>;
        const forged = { ...restore, proposals: [{ ...restore.proposals![0]!, cardIds: ['s1', 's5'] }] };
        expect((await refusal(undo(store, { ...archived, inverse: forged }))).message).toBe(RESTORE_MISMATCH);
        const restored = await undo(store, archived);
        const back = store.get(BOARD);
        expect(back.archived).toBeUndefined();
        expect(brainstormOf(back)).toEqual(brainstormOf(before));
        expect(back.cards.map((c) => [c.id, c.x, c.y])).toEqual(before.cards.map((c) => [c.id, c.x, c.y]));
        // Once: a second restore of the same archive is refused.
        expect((await refusal(undo(store, archived))).message).toBe(RESTORE_MISMATCH);
        // Redo archives again, and its undo restores again; a reopen replays all of it.
        const again = await undo(store, restored);
        await undo(store, again);
        const board = store.get(BOARD);
        store = await reopen(store);
        expect(store.get(BOARD)).toEqual(board);
        expect(brainstormOf(store.get(BOARD))).toEqual(brainstormOf(before));
      });

      test('a release still repoints a clone on an archived board', async () => {
        const store = await open();
        await sentToMap(store);
        await run(store, archive);
        const seq = store.get(BOARD).version;
        await releaseAll(store);
        const ideas = store.get(BOARD);
        expect(ideas.version).toBe(seq + 1);
        expect(store.changes(BOARD).at(-1)!.command.type).toBe('clone.repoint');
        expect(ideas.clones?.map((k) => k.of.boardId)).toEqual([MAIN]);
        expect(ideas.archived).toBeDefined();
        // A card change on main still lands its reference entry on the archived host.
        const m = await store.apply(MAIN, { type: 'card.update', cardId: 's1', patch: { title: 'Sent' } }, asAgentSelf);
        expect(m.change.seq).toBeGreaterThan(0);
        expect(store.changes(BOARD).at(-1)!.command.type).toBe('clone.noted');
      });

      test("a send's undo is a write on the archived board: refused, and both boards stay", async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        const sent = await run(store, sendTo('s1'));
        await run(store, archive);
        const before = { ideas: store.get(BOARD), main: store.get(MAIN) };
        expect((await refusal(undo(store, sent))).message).toBe(`board "${BOARD}" is archived`);
        expect({ ideas: store.get(BOARD), main: store.get(MAIN) }).toEqual(before);
      });

      test("an archived board's spot is free for other boards", async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        const place = (boardId: Id, x: number, y: number) =>
          store.canvases.apply('default', { type: 'canvas.placeBoard', boardId, x, y }, asAgentSelf);
        await place(BOARD, 0, 0);
        expect(store.framesOnCanvas('default').map((f) => f.id)).toEqual([BOARD, MAIN]);
        await run(store, archive);
        expect(store.framesOnCanvas('default').map((f) => f.id)).toEqual([MAIN]);
        // Main may take the hidden board's spot.
        await place(MAIN, 0, 0);
        expect(store.canvases.get('default').placements[MAIN]).toEqual({ x: 0, y: 0, areaId: null });
      });

      test('Restore places the board again: in a free spot when its old one is taken, logged once', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        const place = (boardId: Id, x: number, y: number) =>
          store.canvases.apply('default', { type: 'canvas.placeBoard', boardId, x, y }, asAgentSelf);
        await place(BOARD, 0, 0);
        await run(store, archive);
        await place(MAIN, 0, 0);
        const canvasSeq = store.canvases.get('default').version;
        await run(store, { type: 'brainstorm.restore' });
        expect(store.get(BOARD).archived).toBeUndefined();
        const doc = store.canvases.get('default');
        // One canvas entry, a resolved placement: replay recomputes nothing.
        expect(doc.version).toBe(canvasSeq + 1);
        const entry = store.canvases.changes('default').at(-1)!;
        expect(entry.command).toMatchObject({ type: 'canvas.placeBoard', boardId: BOARD });
        const frames = new Map(store.framesOnCanvas('default').map((f) => [f.id, f]));
        const main = frames.get(MAIN)!;
        const ideas = frames.get(BOARD)!;
        const at = doc.placements[BOARD]!;
        expect(at.x).toBeGreaterThanOrEqual(main.width);
        expect(at.y).toBe(0);
        expect(ideas.width).toBeGreaterThan(0);
      });

      test('Restore keeps the old spot when it is still free; the placement still tells the canvas', async () => {
        const store = await open();
        await withStickies(store);
        await store.canvases.apply('default', { type: 'canvas.placeBoard', boardId: BOARD, x: 40, y: 80 }, asAgentSelf);
        await run(store, archive);
        const canvasSeq = store.canvases.get('default').version;
        await run(store, { type: 'brainstorm.restore' });
        expect(store.canvases.get('default').version).toBe(canvasSeq + 1);
        expect(store.canvases.get('default').placements[BOARD]).toEqual({ x: 40, y: 80, areaId: null });
      });

      test('an archive or a restore inside a batch is refused, and nothing changes (R14)', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        const place = (boardId: Id, x: number, y: number) =>
          store.canvases.apply('default', { type: 'canvas.placeBoard', boardId, x, y }, asAgentSelf);
        await place(BOARD, 0, 0);
        const archiveRefused = await refusal(run(store, { type: 'batch', commands: [archive] }));
        expect([archiveRefused.code, archiveRefused.message]).toEqual([
          'invalid',
          'brainstorm.archive cannot be part of a batch',
        ]);
        expect(store.get(BOARD).archived).toBeUndefined();
        await run(store, archive);
        await place(MAIN, 0, 0);
        const snapshot = () => ({
          ideas: store.get(BOARD),
          log: store.changes(BOARD).length,
          canvas: store.canvases.get('default'),
        });
        const before = snapshot();
        // A batch of only a restore would lift the archive without the re-placement: both frames at (0, 0).
        const e = await refusal(run(store, { type: 'batch', commands: [{ type: 'brainstorm.restore' }] }));
        expect([e.code, e.message]).toEqual(['invalid', 'brainstorm.restore cannot be part of a batch']);
        expect(snapshot()).toEqual(before);
      });

      test('the undo of an archive re-places the board when its spot was taken meanwhile', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        await store.canvases.apply('default', { type: 'canvas.placeBoard', boardId: BOARD, x: 0, y: 0 }, asAgentSelf);
        const archived = await run(store, archive);
        await store.canvases.apply('default', { type: 'canvas.placeBoard', boardId: MAIN, x: 0, y: 0 }, asAgentSelf);
        await undo(store, archived);
        expect(store.get(BOARD).archived).toBeUndefined();
        expect(store.canvases.get('default').placements[BOARD]!.x).toBeGreaterThan(0);
        // Replay of both logs gives the same canvas.
        const doc = store.canvases.get('default');
        const again = await reopen(store);
        expect(again.canvases.get('default').placements).toEqual(doc.placements);
      });

      test('the Overview count leaves archived boards out', async () => {
        const store = await open();
        await withStickies(store);
        await withMain(store);
        const count = () => store.canvases.list().find((c) => c.id === 'default')!.boards;
        expect(count()).toBe(2);
        expect(store.countOnCanvas('default')).toBe(2);
        await run(store, archive);
        expect(count()).toBe(1);
        expect(store.countOnCanvas('default')).toBe(1);
        // The canvas still holds the board: it can't be deleted from under it.
        expect(store.countOnCanvas('default', { archived: true })).toBe(2);
        expect(store.list().map((b) => [b.id, b.archived])).toEqual([
          [BOARD, true],
          [MAIN, false],
        ]);
      });
    });

    describe("a board viewer's undo restores only a prune of their own stickies (R15)", () => {
      // Bob facilitates (board admin, editing `named`); Carol, a member, is a board viewer with her own sticky `mine`.
      const bob = testUser('u-bob', { name: 'Bob' });
      const carol = testUser('u-carol', { name: 'Carol' });
      const as = (user: User): Actor => ({ kind: 'person', personId: user.id });
      let store: BoardStore;
      let guard: Authorize;
      const write = (user: User, command: Command, undo = false) =>
        store
          .apply(BOARD, command, as(user), { ...loginWrite(guard, user), ...(undo ? { undo: true } : {}) })
          .then((a) => a.change);
      const pos = (id: Id) => {
        const c = store.get(BOARD).cards.find((k) => k.id === id)!;
        return { x: c.x, y: c.y };
      };
      const nudge = (id: Id, dx = 4) => move(id, pos(id).x + dx, pos(id).y);
      const restoreOf = (change: ChangeEntry) =>
        stepsOf(change.inverse as Command).find((c) => c.type === 'brainstorm.restoreProposal')!;

      beforeEach(async () => {
        store = await open();
        guard = createAuthorize(store);
        for (const user of [bob, carol]) await store.accounts.putUser(user);
        await store.create(BOARD, 'Ideas', { type: 'brainstorm', admin: bob.id });
        await store.apply(BOARD, { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
        for (const user of [bob, carol]) await ensureOnRoster(store, BOARD, user);
        await write(bob, sticky('b1', 400, 100));
        await write(bob, sticky('b2', 700, 100));
        await write(carol, sticky('mine', 100, 100));
      });

      test('her own drag out and her own delete undo with the proposal restored', async () => {
        await write(bob, propose(['mine', 'b1', 'b2']));
        const before = proposals(store);
        const dragged = await write(carol, move('mine', 2000, 2000));
        expect(proposals(store)[0]!.cardIds).toEqual(['b1', 'b2']);
        await write(carol, dragged.inverse as Command, true);
        expect(proposals(store)).toEqual(before);
        const deleted = await write(carol, { type: 'card.delete', cardId: 'mine' });
        await write(carol, deleted.inverse as Command, true);
        expect(proposals(store)).toEqual(before);
      });

      test("an agent's withdraw with no moves, reversed by a batch moving her own sticky, is refused", async () => {
        await write(bob, propose(['mine', 'b1', 'b2']));
        // Every member moved a little inside the outline, so the withdraw sends none home: its inverse moves nothing.
        await write(carol, nudge('mine'));
        await write(bob, nudge('b1'));
        await write(bob, nudge('b2'));
        const withdrawn = await run(store, { type: 'brainstorm.withdraw', proposalId: proposals(store)[0]!.id });
        expect(restoreOf(withdrawn)).toMatchObject({ moves: [] });
        const before = { board: store.get(BOARD), log: store.changes(BOARD).length };
        const e = await refusal(write(carol, { type: 'batch', commands: [restoreOf(withdrawn), nudge('mine')] }, true));
        expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
        expect({ board: store.get(BOARD), log: store.changes(BOARD).length }).toEqual(before);
      });

      test("another person's prune is not hers to reverse, even once its card is back inside", async () => {
        await write(bob, propose(['mine', 'b1']));
        const home = pos('b1');
        // Bob drags b1 out (the proposal is withdrawn), then back to where it was gathered.
        const pruned = await write(bob, move('b1', 2000, 2000));
        expect(proposals(store)).toEqual([]);
        await write(bob, move('b1', home.x, home.y));
        const e = await refusal(write(carol, { type: 'batch', commands: [restoreOf(pruned), nudge('mine')] }, true));
        expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
        expect(proposals(store)).toEqual([]);
      });

      test('a prune of her sticky that Bob caused is not hers to reverse', async () => {
        await write(bob, propose(['mine', 'b1', 'b2']));
        const home = pos('mine');
        const pruned = await write(bob, move('mine', 2000, 2000));
        expect(proposals(store)[0]!.cardIds).toEqual(['b1', 'b2']);
        const e = await refusal(
          write(carol, { type: 'batch', commands: [restoreOf(pruned), move('mine', home.x, home.y)] }, true),
        );
        expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
        // Bob's own undo of it is still his.
        await write(bob, pruned.inverse as Command, true);
        expect(proposals(store)[0]!.cardIds).toEqual(['mine', 'b1', 'b2']);
      });
    });
  });
}

describe('brainstorm boards in files', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sab-brainstorm-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('file replay of every brainstorm command gives the same board', async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await withStickies(store);
    // The board as created, before any brainstorm command: board.json goes back to it, so a reopen replays them all.
    const start = await readFile(join(root, 'data', BOARD, 'board.json'), 'utf8');
    const done: ChangeEntry[] = [];
    done.push(await run(store, propose(['s1', 's2', 's3'])));
    done.push(await run(store, move('s3', 1500, 1500))); // the settle pass prunes s3
    done.push(await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id }));
    const themeId = store.get(BOARD).cards.find(isTheme)!.id;
    done.push(await run(store, { type: 'brainstorm.breakOpen', themeId }));
    done.push(await run(store, propose(['s4', 's5'], 'Second')));
    done.push(await run(store, { type: 'brainstorm.reject', proposalId: proposals(store)[0]!.id }));
    for (const change of done.reverse()) await undo(store, change);
    const kinds = new Set(
      store
        .changes(BOARD)
        .flatMap((e) => (e.command.type === 'batch' ? e.command.commands : [e.command]))
        .map((c) => c.type)
        .filter((t) => t.startsWith('brainstorm.')),
    );
    expect([...kinds].sort()).toEqual([
      'brainstorm.accept',
      'brainstorm.breakOpen',
      'brainstorm.propose',
      'brainstorm.prune',
      'brainstorm.regather',
      'brainstorm.reject',
      'brainstorm.restoreProposal',
      'brainstorm.unaccept',
      'brainstorm.withdraw',
    ]);
    const board = store.get(BOARD);
    const log = store.changes(BOARD);
    await store.close();

    await writeFile(join(root, 'data', BOARD, 'board.json'), start);
    const replayed = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    expect(replayed.get(BOARD)).toEqual(board);
    expect(replayed.changes(BOARD)).toEqual(log);
    await replayed.close();
  });

  test("a send's logged batch [prune…, move] replays on reopen, and so does its undo", async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await withStickies(store);
    await withMain(store);
    await run(store, propose(['s1', 's2', 's3']));
    await run(store, propose(['s4', 's5'], 'Two'));
    const start = await readFile(join(root, 'data', BOARD, 'board.json'), 'utf8');
    await run(store, sendTo('s1'));
    const withdrawn = await run(store, sendTo('s4'));
    await undo(store, withdrawn);
    const board = store.get(BOARD);
    const log = store.changes(BOARD);
    await store.close();

    // board.json back to before the sends: a reopen replays them and the undo from the log.
    await writeFile(join(root, 'data', BOARD, 'board.json'), start);
    const replayed = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    expect(replayed.get(BOARD)).toEqual(board);
    expect(replayed.changes(BOARD)).toEqual(log);
    await replayed.close();
  });

  test("a send's undo leaves a withdrawn proposal alone when its other member left the outline (R14)", async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await withStickies(store);
    await withMain(store);
    await run(store, propose(['s1', 's2']));
    const start = await readFile(join(root, 'data', BOARD, 'board.json'), 'utf8');
    const sent = await run(store, sendTo('s1'));
    expect(proposals(store)).toEqual([]);
    // s2, freed by the withdrawal, is dragged far away from the proposal's outline.
    await run(store, move('s2', 2000, 2000));
    const undone = await undo(store, sent);
    // The bare moveBack: restoring the proposal would only have it pruned again, a batch no replay accepts.
    expect(undone.command.type).toBe('card.moveBack');
    expect(proposals(store)).toEqual([]);
    expect(store.get(BOARD).cards.map((c) => c.id)).toEqual(expect.arrayContaining(['s1', 's2']));
    expect(validateBoard(store.get(BOARD))).toEqual([]);
    const board = store.get(BOARD);
    const log = store.changes(BOARD);
    await store.close();

    await writeFile(join(root, 'data', BOARD, 'board.json'), start);
    const replayed = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    expect(replayed.get(BOARD)).toEqual(board);
    expect(replayed.changes(BOARD)).toEqual(log);
    await replayed.close();
  });

  test("a send's undo still restores a withdrawn proposal whose other member stayed inside", async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await withStickies(store);
    await withMain(store);
    await run(store, propose(['s1', 's2']));
    const before = proposals(store);
    const sent = await run(store, sendTo('s1'));
    const undone = await undo(store, sent);
    expect(stepsOf(undone.command).map((s) => s.type)).toEqual(['card.moveBack', 'brainstorm.restoreProposal']);
    expect(proposals(store)).toEqual(before);
    await store.close();
  });

  test('two sends from one proposal undone in reverse order replay on reopen', async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await withStickies(store);
    await withMain(store);
    await run(store, propose(['s1', 's2', 's3', 's4'], 'Four'));
    const start = await readFile(join(root, 'data', BOARD, 'board.json'), 'utf8');
    const sent1 = await run(store, sendTo('s1'));
    const sent2 = await run(store, sendTo('s2'));
    await undo(store, sent2);
    await undo(store, sent1);
    const board = store.get(BOARD);
    const log = store.changes(BOARD);
    await store.close();

    await writeFile(join(root, 'data', BOARD, 'board.json'), start);
    const replayed = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    expect(replayed.get(BOARD)).toEqual(board);
    expect(replayed.changes(BOARD)).toEqual(log);
    expect(brainstormOf(replayed.get(BOARD))!.proposals[0]!.cardIds).toEqual(['s1', 's2', 's3', 's4']);
    await replayed.close();
  });

  test("a release's clone.repoint on the brainstorm board replays on reopen", async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await sentToMap(store);
    const start = await readFile(join(root, 'data', BOARD, 'board.json'), 'utf8');
    await releaseAll(store);
    const board = store.get(BOARD);
    const log = store.changes(BOARD);
    expect(log.at(-1)!.command.type).toBe('clone.repoint');
    await store.close();

    // board.json back to before the release: a reopen replays the repoint from the log.
    await writeFile(join(root, 'data', BOARD, 'board.json'), start);
    const replayed = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    expect(replayed.get(BOARD)).toEqual(board);
    expect(replayed.changes(BOARD)).toEqual(log);
    expect(replayed.get(BOARD).clones?.map((k) => k.of.boardId)).toEqual([MAIN]);
    await replayed.close();
  });

  test('an archive and its restore replay on reopen', async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    await withStickies(store);
    await run(store, propose(['s1', 's2', 's3']));
    const start = await readFile(join(root, 'data', BOARD, 'board.json'), 'utf8');
    const archived = await run(store, { type: 'brainstorm.archive' });
    const restored = await undo(store, archived);
    await undo(store, restored); // archived again
    const board = store.get(BOARD);
    const log = store.changes(BOARD);
    expect(board.archived).toBeDefined();
    await store.close();

    await writeFile(join(root, 'data', BOARD, 'board.json'), start);
    const replayed = await BoardStore.open(new FileBackend(join(root, 'data')), opts());
    expect(replayed.get(BOARD)).toEqual(board);
    expect(replayed.changes(BOARD)).toEqual(log);
    expect(replayed.list().find((b) => b.id === BOARD)?.archived).toBe(true);
    await replayed.close();
  });

  test('migrate-storage copies brainstorm boards', async () => {
    const store = await BoardStore.open(new FileBackend(join(root, 'src')), opts());
    await withStickies(store);
    await run(store, propose(['s1', 's2', 's3']));
    await run(store, { type: 'brainstorm.accept', proposalId: proposals(store)[0]!.id });
    await run(store, propose(['s4', 's5'], 'Pending'));
    await store.close();

    const dump = async (backend: StorageBackend) => {
      const boards = await backend.open();
      await backend.close();
      return boards;
    };
    const before = await dump(new FileBackend(join(root, 'src')));
    expect(
      (await migrateStorage(new FileBackend(join(root, 'src')), new SqliteBackend(join(root, 'to.db')))).copied,
    ).toContain(BOARD);
    const after = await dump(new SqliteBackend(join(root, 'to.db')));
    expect(after).toEqual(before);
    const copied = after.find((b) => b.board.id === BOARD)!.board;
    expect(copied.type).toBe('brainstorm');
    expect(brainstormOf(copied)!.proposals.map((p) => p.title)).toEqual(['Pending']);
    expect(copied.cards.find(isTheme)?.gathered?.map((c) => c.id)).toEqual(['s1', 's2', 's3']);
  });
});

describe('sending with roles and over MCP', () => {
  // Call 14's cast: Ann facilitates (board admin of the brainstorm board, editing `named`), Bob is its named editor.
  // `main` is a named-editing board where Bob edits and Ann, at first, doesn't; the story map `map` feeds it.
  const CANVAS = 'cv';
  const ann = testUser('u-ann', { name: 'Ann' });
  const bob = testUser('u-bob', { name: 'Bob' });
  const M = MIGRATION_ACTOR;
  const personOf = (id: Id): Actor => ({ kind: 'person', personId: id });
  let root: string;
  let store: BoardStore;
  let guard: Authorize;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sab-brainstorm-'));
    store = await BoardStore.open(new FileBackend(root), opts());
    guard = createAuthorize(store);
    for (const user of [ann, bob]) await store.accounts.putUser(user);
    await store.canvases.create(CANVAS, 'Canvas', '', M);
    await store.create(BOARD, 'Ideas', { type: 'brainstorm', canvasId: CANVAS, admin: ann.id });
    await store.apply(BOARD, { type: 'board.setEditing', editing: 'named' }, M);
    await store.apply(BOARD, { type: 'board.addEditor', userId: bob.id }, M);
    await withMain(store, CANVAS);
    await store.apply(MAIN, { type: 'board.setEditing', editing: 'named' }, M);
    await store.apply(MAIN, { type: 'board.addEditor', userId: bob.id }, M);
    for (const user of [ann, bob]) {
      await ensureOnRoster(store, BOARD, user);
      await ensureOnRoster(store, MAIN, user);
    }
    await store.apply(BOARD, sticky('s1', 100, 100), personOf(ann.id), loginWrite(guard, ann));
  });
  afterEach(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });

  test('a send needs board admin here and editor on the target', async () => {
    const as = (user: User) => store.apply(BOARD, sendTo('s1'), personOf(user.id), loginWrite(guard, user));
    const before = { ideas: store.get(BOARD), main: store.get(MAIN) };
    // Ann is the facilitator but not an editor of the named main board: refused, naming the target.
    const annRefused = await refusal(as(ann));
    expect([annRefused.code, annRefused.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(annRefused instanceof RoleDenied && annRefused.need).toEqual({ action: 'write', on: { boardId: MAIN } });
    // Bob edits both boards but is no board admin of the brainstorm board: refused, naming board admin here.
    const bobRefused = await refusal(as(bob));
    expect(bobRefused instanceof RoleDenied && bobRefused.need).toEqual({
      action: 'manageBoard',
      on: { boardId: BOARD },
    });
    expect({ ideas: store.get(BOARD), main: store.get(MAIN) }).toEqual(before);
    // Made an editor of main, Ann sends.
    await store.apply(MAIN, { type: 'board.addEditor', userId: ann.id }, M);
    await as(ann);
    expect(store.get(MAIN).cards.map((c) => c.id)).toContain('s1');
    expect(store.get(BOARD).clones?.map((k) => k.id)).toEqual(['s1']);
  });

  test("clone.repoint is the server's only: 403 for an organisation admin over REST", async () => {
    // The release's repoint, as a client would forge it: s1 sent to the story map, then pointed at main by hand.
    await store.apply(MAIN, { type: 'board.addEditor', userId: ann.id }, M);
    // Made after Ann edits main, the story map copies its access, so she edits the map as well.
    await withMap(store, CANVAS);
    await store.apply(BOARD, toSlot(store, 's1', 0), personOf(ann.id), loginWrite(guard, ann));
    expect(store.get(BOARD).clones?.map((k) => k.of.boardId)).toEqual([MAP]);
    const PUBLIC_URL = 'https://board.example.com';
    await store.accounts.putUser(testUser('u-root', { name: 'Root', orgAdmin: true }));
    const token = (await createToken(store.accounts, 'u-root', 'test')).secret;
    const app = createApp(store, {
      port: 4020,
      publicUrl: PUBLIC_URL,
      authorize: guard,
      auth: testAuth(store, { publicUrl: PUBLIC_URL }),
    });
    const before = { ideas: store.get(BOARD), log: store.changes(BOARD).length };
    const res = await app.request(`${PUBLIC_URL}/api/boards/${BOARD}/commands`, {
      method: 'POST',
      headers: { host: 'board.example.com', 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        actor: asAgentSelf,
        command: {
          type: 'clone.repoint',
          from: { boardId: MAIN, seq: 1 },
          clones: [{ cloneId: 's1', of: { boardId: MAIN, cardId: 'm1' } }],
        },
      }),
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe(ROLE_DENIED);
    expect({ ideas: store.get(BOARD), log: store.changes(BOARD).length }).toEqual(before);
  });

  test('move_card_to_board from a brainstorm board sends into a story-map slot', async () => {
    await store.create('map', 'Map', { type: 'story-map', canvasId: CANVAS, mainBoardId: MAIN });
    // The story map is named-editing like its main board; Ann edits it.
    await store.apply('map', { type: 'board.addEditor', userId: ann.id }, M);
    await store.apply(
      'map',
      { type: 'storyMap.addColumn', column: { id: 'ca', name: 'Column' }, laneId: MAIN_LANE },
      M,
    );
    await store.apply('map', { type: 'storyMap.add', card: { id: 'st', title: 'Story' }, zoneId: 'ca', slot: 0 }, M);
    const principal: Principal = { user: ann, via: 'token', tokenId: 't-ann' };
    const handler = createMcpHandler(store, {
      baseUrl: 'http://127.0.0.1:4020',
      authorize: guard,
      auth: { authenticateToken: async () => principal },
    });
    const call = async (args: Record<string, unknown>) => {
      const res = await handler(
        new Request('http://127.0.0.1:4020/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'move_card_to_board',
              arguments: { agent_id: 'claude-1', initiative: 'request', ...args },
            },
          }),
        }),
        principal,
      );
      const reply = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return { error: reply.result.isError === true, text: reply.result.content[0]!.text };
    };

    // A story map needs a column; a slot only means something there.
    expect(await call({ board: BOARD, card: 's1', to_board: 'map' })).toMatchObject({ error: true });
    expect(await call({ board: BOARD, card: 's1', to_board: MAIN, lane: MAIN_LANE, slot: 0 })).toMatchObject({
      error: true,
    });
    const out = await call({ board: BOARD, card: 's1', to_board: 'map', column: 'Column', slot: 0 });
    expect(out).toMatchObject({ error: false });
    expect(JSON.parse(out.text)).toMatchObject({ board: 'map', card: { id: 's1', zoneId: 'ca', y: slotY(0) } });
    // Insert and push: the story that held slot 0 is on slot 1 now.
    const map = store.get('map');
    expect(map.cards.find((c) => c.id === 'st')!.y).toBe(slotY(1));
    expect(store.get(BOARD).clones?.map((k) => [k.id, k.of])).toEqual([['s1', { boardId: 'map', cardId: 's1' }]]);
    expect(validateBoard(map)).toEqual([]);
  });
});

describe('closing the session over REST and MCP', () => {
  // The signed-in user is an organisation admin with the emergency override on; Ann is the board's admin.
  const BASE = 'http://127.0.0.1:4020';
  const ann = testUser('u-ann', { name: 'Ann' });
  let signed: SignedInApp;
  let annToken: string;
  beforeEach(async () => {
    signed = await signedInApp({ mcp: true });
    await signed.signIn(ann);
    annToken = await signed.tokenFor(ann.id);
    await signed.store.create(BOARD, 'Ideas', { type: 'brainstorm', admin: ann.id });
    await withMain(signed.store);
    for (let i = 1; i <= 3; i++) await signed.store.apply(BOARD, sticky(`s${i}`, 100 + i * 300, 100), asAgentSelf);
  });
  afterEach(async () => {
    await signed.close();
  });
  const headers = (token: string) => ({
    host: '127.0.0.1:4020',
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  });
  const send = (command: Command, token = signed.token) =>
    signed.app.request(`${BASE}/api/boards/${BOARD}/commands`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify({ actor: asAgentSelf, command }),
    });
  const listed = async (query: string) => {
    const res = await signed.app.request(`${BASE}/api/boards${query}`, { headers: headers(signed.token) });
    expect(res.status).toBe(200);
    return ((await res.json()) as { id: Id; archived: boolean }[]).map((b) => [b.id, b.archived]);
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await signed.app.request(`${BASE}/mcp`, {
      method: 'POST',
      headers: headers(signed.token),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const reply = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    return { error: reply.result.isError === true, text: reply.result.content[0]!.text };
  };
  const agent = { agent_id: 'claude-1', initiative: 'request' };

  test('an archived board refuses every write but restore', async () => {
    expect((await send({ type: 'brainstorm.archive' }, annToken)).status).toBe(200);
    const writes: Command[] = [
      sticky('s9', 900, 900),
      { type: 'card.update', cardId: 's1', patch: { title: 'Changed' } },
      move('s2', 50, 50),
      propose(['s1', 's2']),
      { type: 'board.setEditing', editing: 'named' },
    ];
    const before = { board: signed.store.get(BOARD), log: signed.store.changes(BOARD).length };
    // The board admin, and an organisation admin under the emergency override: read-only for both.
    for (const token of [annToken, signed.token]) {
      for (const command of writes) {
        const res = await send(command, token);
        expect([command.type, res.status]).toEqual([command.type, 400]);
        expect(((await res.json()) as { error: string }).error).toBe(`board "${BOARD}" is archived`);
      }
    }
    expect({ board: signed.store.get(BOARD), log: signed.store.changes(BOARD).length }).toEqual(before);
    expect((await send({ type: 'brainstorm.restore' }, annToken)).status).toBe(200);
    expect(signed.store.get(BOARD).archived).toBeUndefined();
    expect((await send(writes[1]!, annToken)).status).toBe(200);
  });

  test('archived boards are left out of GET /api/boards and list_boards unless asked', async () => {
    await signed.store.apply(BOARD, { type: 'brainstorm.archive' }, asAgentSelf);
    expect(await listed('')).toEqual([[MAIN, false]]);
    expect(await listed('?canvas=default')).toEqual([[MAIN, false]]);
    expect(await listed('?archived=1')).toEqual([
      [BOARD, true],
      [MAIN, false],
    ]);
    expect(await listed('?canvas=default&archived=1')).toEqual([
      [BOARD, true],
      [MAIN, false],
    ]);
    const ids = async (args: Record<string, unknown>) =>
      (JSON.parse((await tool('list_boards', args)).text) as { id: Id; archived: boolean }[]).map((b) => [
        b.id,
        b.archived,
      ]);
    expect(await ids({})).toEqual([[MAIN, false]]);
    expect(await ids({ canvas: 'default' })).toEqual([[MAIN, false]]);
    expect(await ids({ archived: true })).toEqual([
      [BOARD, true],
      [MAIN, false],
    ]);
    expect(await ids({ canvas: 'default', archived: true })).toEqual([
      [BOARD, true],
      [MAIN, false],
    ]);
  });

  test('close_session archives and reports the unsent count', async () => {
    await signed.store.apply(BOARD, propose(['s1', 's2']), asAgentSelf);
    await signed.store.apply(BOARD, sendTo('s3'), asAgentSelf);
    const out = await tool('close_session', { ...agent, board: BOARD });
    expect(out.error).toBe(false);
    expect(JSON.parse(out.text)).toEqual({
      board: BOARD,
      archived: true,
      unsent: { stickies: 2, themes: 0, proposals: 1, total: 2 },
      url: `${BASE}/?board=${BOARD}`,
    });
    const board = signed.store.get(BOARD);
    expect(board.archived).toBeDefined();
    expect(brainstormOf(board)!.proposals).toEqual([]);
    // The sent card's clone stays: the archive is the record of what went where.
    expect(board.clones?.map((k) => k.id)).toEqual(['s3']);
    // Once; and only on a brainstorm board.
    expect(await tool('close_session', { ...agent, board: BOARD })).toMatchObject({
      error: true,
      text: `board "${BOARD}" is already archived`,
    });
    expect(await tool('close_session', { ...agent, board: MAIN })).toMatchObject({
      error: true,
      text: `board "${MAIN}" is a "main" board, which does not allow "brainstorm.archive"`,
    });
  });
});
