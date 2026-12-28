import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Actor } from '../shared/types';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { MAX_BATCH_ITEMS } from './mcp/batchTools';
import { TOOLS } from './mcp/schema';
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
type Item = { tool: string; args: Record<string, unknown>; key?: string };

let dir: string;
let store: BoardStore;
let callAs: (who: Principal, items: Item[]) => Promise<Reply>;
let root: Principal;
let viewer: Principal;
let id = 1;
const batch = (items: Item[]) => callAs(root, items);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-batch-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.canvases.create('cv', 'Canvas', '', MIGRATION_ACTOR);
  await store.create('rm', 'Roadmap', { canvasId: 'cv' });
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  await giveRole(store, 'u-root', 'superadmin', 'cv');
  await store.accounts.putUser(testUser('u-view', { name: 'View', kind: 'viewer' }));
  root = { user: (await store.accounts.getUser('u-root'))!, via: 'token', tokenId: 't-root' };
  viewer = { user: (await store.accounts.getUser('u-view'))!, via: 'token', tokenId: 't-view' };
  const handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => root },
  });
  callAs = async (who, items) =>
    (await (
      await handler(
        new Request(`${BASE}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: id++,
            method: 'tools/call',
            params: { name: 'batch', arguments: { ...self, board: 'rm', items } },
          }),
        }),
        who,
      )
    ).json()) as Reply;
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

/** The 2026-11-15 roadmap: 7 lanes, 32 goals, 159 cards linked to goals, 42 relations, all named by keys. */
function roadmap(): Item[] {
  const items: Item[] = [];
  for (let l = 0; l < 7; l++) items.push({ tool: 'create_lane', args: { title: `Wave ${l + 1}` }, key: `lane-${l}` });
  for (let g = 0; g < 32; g++) {
    items.push({ tool: 'add_value_card', args: { lane: `Wave ${(g % 7) + 1}`, title: `Goal ${g}` }, key: `goal-${g}` });
  }
  for (let n = 0; n < 159; n++) {
    const g = n % 32;
    items.push({
      tool: 'create_card',
      args: { lane: `$lane-${g % 7}`, title: `Item ${n}`, value_cards: [`$goal-${g}`] },
      key: `MEM-${400 + n}`,
    });
  }
  for (let r = 0; r < 42; r++) {
    items.push({ tool: 'add_relation', args: { type: 'blocks', from: `$MEM-${400 + r}`, to: `$MEM-${401 + r}` } });
  }
  return items;
}

describe('the batch tool (#51)', () => {
  test('is listed', () => {
    expect(TOOLS.map((t) => t.name)).toContain('batch');
  });

  test('builds the roadmap board in one change; one undo takes all of it back; every key maps to its id', async () => {
    const before = store.changes('rm').length;
    const out = jsonOf(await batch(roadmap()));
    const board = store.get('rm');
    expect(board.lanes).toHaveLength(7);
    expect(board.lanes.flatMap((l) => l.valueCards)).toHaveLength(32);
    expect(board.cards).toHaveLength(159);
    expect(board.relations).toHaveLength(42);
    const card = board.cards.find((c) => c.id === out.keys['MEM-405'])!;
    expect(card.title).toBe('Item 5');
    expect(card.valueCardIds).toEqual([out.keys['goal-5']]);
    expect(board.relations[0]).toMatchObject({ from: out.keys['MEM-400'], to: out.keys['MEM-401'] });
    expect(Object.keys(out.keys)).toHaveLength(7 + 32 + 159);
    // The token's owner joined the roster first; the batch itself is one log entry.
    const added = store.changes('rm').slice(before);
    expect(added.filter((e) => e.command.type === 'batch')).toHaveLength(1);
    const last = added.at(-1)!;
    await store.apply('rm', last.inverse!, last.actor as Actor, { undo: true });
    const undone = store.get('rm');
    expect([undone.lanes.length, undone.cards.length, undone.relations.length]).toEqual([0, 0, 0]);
  });

  test('a failing item writes nothing and is named with its key', async () => {
    const items = roadmap();
    items[119] = { tool: 'create_card', args: { lane: 'Wave 1', title: 'Bad', status: 'Nonsense' }, key: 'MEM-601' };
    const before = store.get('rm').version;
    const out = await batch(items);
    expect(out.result?.isError).toBe(true);
    expect(textOf(out)).toMatch(/^item 120 \(key MEM-601\): /);
    expect(textOf(out)).toContain('Nonsense');
    expect(store.get('rm').cards).toHaveLength(0);
    expect(store.get('rm').lanes).toHaveLength(0);
    expect(store.get('rm').version).toBeLessThanOrEqual(before + 1);
  });

  test('refuses disallowed tools, too many items, duplicate keys and forward references before writing', async () => {
    const lane = { tool: 'create_lane', args: { title: 'L' }, key: 'l' };
    for (const [items, message] of [
      [[lane, { tool: 'add_link', args: {} }], 'item 2: tool "add_link" is not allowed in a batch'],
      [[{ tool: 'clone_card', args: {} }], 'item 1: tool "clone_card" is not allowed in a batch'],
      [[{ tool: 'get_board', args: {} }], 'item 1: tool "get_board" is not allowed in a batch'],
      [Array.from({ length: MAX_BATCH_ITEMS + 1 }, () => lane), 'a batch holds at most 500 items'],
      [[lane, lane], 'item 2: key "l" is used twice'],
      [
        [
          { tool: 'create_card', args: { lane: '$later', title: 'X' } },
          { ...lane, key: 'later' },
        ],
        'item 1: $later names a later item',
      ],
      [[{ tool: 'create_card', args: { lane: '$nope', title: 'X' } }], 'item 1: $nope names no item of this batch'],
    ] as [Item[], string][]) {
      const out = await batch(items);
      expect(out.result?.isError).toBe(true);
      expect(textOf(out)).toContain(message);
    }
    expect(store.get('rm').lanes).toHaveLength(0);
  });

  test('a viewer is refused as with every write tool', async () => {
    const out = await callAs(viewer, [{ tool: 'create_lane', args: { title: 'L' } }]);
    expect(out.result?.isError).toBe(true);
    expect(textOf(out)).toContain('viewer accounts change nothing');
  });
});
