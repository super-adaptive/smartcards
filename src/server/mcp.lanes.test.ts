import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CARD_H } from '../shared/layout';
import type { Actor, Board } from '../shared/types';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { READ_TOOLS, TOOLS } from './mcp/schema';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
const self = { agent_id: 'claude-1', initiative: 'self' };
type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the tool answered
const jsonOf = (r: Reply): any => JSON.parse(textOf(r));

let dir: string;
let store: BoardStore;
let call: (name: string, args: Record<string, unknown>) => Promise<Reply>;
let callAs: (who: Principal, name: string, args: Record<string, unknown>) => Promise<Reply>;
let viewer: Principal;
let id = 1;
const M = MIGRATION_ACTOR;
const lanes = (b: Board) => b.lanes.map((l) => [l.title, l.height]);
const titles = () => store.get('a').lanes.map((l) => l.title);
/** Undoes the board's latest change, as the browser's ⌘Z does. */
const undo = async () => {
  const last = store.changes('a').at(-1)!;
  await store.apply('a', last.inverse!, last.actor as Actor, { undo: true });
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-lanes-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.canvases.create('cv', 'Canvas', '', M);
  await store.create('a', 'Board a', { canvasId: 'cv' });
  for (const [lid, title] of [
    ['l-1', 'Wave 1'],
    ['l-2', 'Wave 2'],
    ['l-3', 'Lane 1'],
  ]) {
    await store.apply('a', { type: 'lane.create', lane: { id: lid!, title: title! } }, M);
  }
  for (const [cid, x] of [
    ['c1', 20],
    ['c2', 260],
  ] as const) {
    await store.apply('a', { type: 'card.create', card: { id: cid, laneId: 'l-2', title: cid, x, y: 20 } }, M);
  }
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  await giveRole(store, 'u-root', 'superadmin', 'cv');
  await store.accounts.putUser(testUser('u-view', { name: 'View', kind: 'viewer' }));
  const root: Principal = { user: (await store.accounts.getUser('u-root'))!, via: 'token', tokenId: 't-root' };
  viewer = { user: (await store.accounts.getUser('u-view'))!, via: 'token', tokenId: 't-view' };
  const handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => root },
  });
  callAs = async (who, name, args) =>
    (await (
      await handler(
        new Request(`${BASE}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
        }),
        who,
      )
    ).json()) as Reply;
  call = (name, args) => callAs(root, name, args);
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('lane tools (#48)', () => {
  test('are write tools', () => {
    for (const name of ['create_lane', 'set_lane', 'delete_lane']) {
      expect(TOOLS.map((t) => t.name)).toContain(name);
      expect(READ_TOOLS.has(name)).toBe(false);
    }
  });

  test('create_lane appends, or inserts at index or after a lane', async () => {
    await call('create_lane', { ...self, board: 'a', title: 'Last' });
    await call('create_lane', { ...self, board: 'a', title: 'First', index: 0 });
    const out = jsonOf(await call('create_lane', { ...self, board: 'a', title: 'Wave 1b', after: 'Wave 1' }));
    expect(out.lane).toMatchObject({ title: 'Wave 1b' });
    expect(titles()).toEqual(['First', 'Wave 1', 'Wave 1b', 'Wave 2', 'Lane 1', 'Last']);
    expect(textOf(await call('create_lane', { ...self, board: 'a', title: 'X', index: 1, after: 'Wave 1' }))).toBe(
      'give index or after, not both',
    );
  });

  test('set_lane creates below a lane, and renames, resizes and moves one in one undo step', async () => {
    await call('set_lane', { ...self, board: 'a', title: 'Wave 1.5', after: 'Wave 1' });
    expect(titles()).toEqual(['Wave 1', 'Wave 1.5', 'Wave 2', 'Lane 1']);
    const before = store.changes('a').length;
    const out = jsonOf(
      await call('set_lane', { ...self, board: 'a', lane: 'Lane 1', title: 'Wave 0', height: 400, index: 0 }),
    );
    expect(out.lane).toMatchObject({ id: 'l-3', title: 'Wave 0', height: 400 });
    expect(titles()).toEqual(['Wave 0', 'Wave 1', 'Wave 1.5', 'Wave 2']);
    expect(store.changes('a')).toHaveLength(before + 1);
    await undo();
    expect(lanes(store.get('a'))).toEqual([
      ['Wave 1', 240],
      ['Wave 1.5', 240],
      ['Wave 2', 240],
      ['Lane 1', 240],
    ]);
    expect(textOf(await call('set_lane', { ...self, board: 'a', lane: 'Wave 2' }))).toBe(
      'nothing to change: give title, height, index or after',
    );
  });

  test('delete_lane deletes an empty lane, and refuses one with cards without move_cards_to', async () => {
    expect(jsonOf(await call('delete_lane', { ...self, board: 'a', lane: 'Lane 1' }))).toMatchObject({
      deleted: 'l-3',
      moved: [],
    });
    expect(textOf(await call('delete_lane', { ...self, board: 'a', lane: 'Wave 2' }))).toBe(
      'lane "Wave 2" still holds 2 cards: give move_cards_to, or move them first',
    );
    expect(titles()).toEqual(['Wave 1', 'Wave 2']);
  });

  test('delete_lane with move_cards_to moves every card, none cut off, and one undo puts it all back', async () => {
    // Fill Wave 1's first row, so the moved cards need a second row and the lane grows (#46).
    for (let i = 0; i < 6; i++) {
      await store.apply(
        'a',
        { type: 'card.create', card: { laneId: 'l-1', title: `w${i}`, x: 20 + 220 * i, y: 20 } },
        M,
      );
    }
    const out = jsonOf(await call('delete_lane', { ...self, board: 'a', lane: 'Wave 2', move_cards_to: 'Wave 1' }));
    expect(out).toMatchObject({ deleted: 'l-2', moved: ['c1', 'c2'], moved_to: 'l-1' });
    const board = store.get('a');
    expect(board.lanes.map((l) => l.id)).toEqual(['l-1', 'l-3']);
    const wave1 = board.lanes[0]!;
    for (const c of board.cards) expect(c.y + CARD_H).toBeLessThanOrEqual(wave1.height);
    await undo();
    const back = store.get('a');
    expect(back.lanes.map((l) => [l.id, l.height])).toEqual([
      ['l-1', 240],
      ['l-2', 240],
      ['l-3', 240],
    ]);
    expect(back.cards.filter((c) => c.laneId === 'l-2').map((c) => [c.id, c.x, c.y])).toEqual([
      ['c1', 20, 20],
      ['c2', 260, 20],
    ]);
  });

  test('delete_lane refuses a lane with value cards or widgets, naming them, even with move_cards_to', async () => {
    await store.apply('a', { type: 'valueCard.add', laneId: 'l-2', valueCard: { title: 'Goal' } }, M);
    await store.apply('a', { type: 'widget.add', widget: { laneId: 'l-2', kind: 'statusCounts' } }, M);
    const before = store.get('a');
    expect(textOf(await call('delete_lane', { ...self, board: 'a', lane: 'Wave 2', move_cards_to: 'Wave 1' }))).toBe(
      'lane "Wave 2" still holds 1 value card, 1 widget: remove or move them first',
    );
    // Nothing moved (the token's owner may have joined the roster, as any write tool's first call does).
    expect(store.get('a').lanes).toEqual(before.lanes);
    expect(store.get('a').cards).toEqual(before.cards);
  });

  test('a viewer gets refused as with every write tool', async () => {
    const refused = await callAs(viewer, 'set_lane', { ...self, board: 'a', lane: 'Wave 2', height: 500 });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toContain('viewer accounts change nothing');
  });
});

describe('card groups over MCP (#50)', () => {
  const inLane = () => store.get('a').cards.filter((c) => c.laneId === 'l-3');

  test('cards made with groups interleaved keep every row to one group', async () => {
    for (let i = 0; i < 14; i++) {
      for (const group of ['Calendar', i % 2 ? 'Search' : 'Action items']) {
        const r = await call('create_card', { ...self, board: 'a', lane: 'Lane 1', title: `${group} ${i}`, group });
        expect(jsonOf(r).card.group).toBe(group);
      }
    }
    const rows = new Map<number, Set<string>>();
    for (const c of inLane()) rows.set(c.y, (rows.get(c.y) ?? new Set()).add(c.group ?? ''));
    for (const groups of rows.values()) expect(groups.size).toBe(1);
    const calendar = inLane().filter((c) => c.group === 'Calendar');
    expect(calendar).toHaveLength(14);
  });

  test('move_card with a group lands after it and joins it; update_card clears it; too long is refused', async () => {
    await call('create_card', { ...self, board: 'a', lane: 'Lane 1', title: 'Cal 1', group: 'Calendar' });
    const first = inLane()[0]!;
    const moved = jsonOf(
      await call('move_card', { ...self, board: 'a', card: 'c1', lane: 'Lane 1', group: 'Calendar' }),
    );
    expect(moved.card).toMatchObject({ group: 'Calendar', laneId: 'l-3', y: first.y });
    expect(moved.card.x).toBeGreaterThan(first.x);
    const cleared = jsonOf(await call('update_card', { ...self, board: 'a', card: 'c1', changes: { group: '' } }));
    expect(cleared.card.group).toBeUndefined();
    const long = await call('update_card', { ...self, board: 'a', card: 'c1', changes: { group: 'x'.repeat(61) } });
    expect(long.result?.isError).toBe(true);
    expect(textOf(long)).toContain('group must be text of 1 to 60 characters');
  });
});
