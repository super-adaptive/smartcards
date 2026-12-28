import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { cardIdOn } from './mcp/args';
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
const M = MIGRATION_ACTOR;

let dir: string;
let store: BoardStore;
let call: (name: string, args: Record<string, unknown>) => Promise<Reply>;
let id = 1;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-keys-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.canvases.create('cv', 'Canvas', '', M);
  for (const b of ['a', 'b']) {
    await store.create(b, `Board ${b}`, { canvasId: 'cv' });
    await store.apply(b, { type: 'lane.create', lane: { id: `l-${b}`, title: 'Now' } }, M);
    await store.apply(b, { type: 'lane.create', lane: { id: `m-${b}`, title: 'Next' } }, M);
  }
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  await giveRole(store, 'u-root', 'superadmin', 'cv');
  const root: Principal = { user: (await store.accounts.getUser('u-root'))!, via: 'token', tokenId: 't-root' };
  const handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => root },
  });
  call = async (name, args) =>
    (await (
      await handler(
        new Request(`${BASE}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
        }),
        root,
      )
    ).json()) as Reply;
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const create = (board: string, key: string, title = key) =>
  call('create_card', { ...self, board, lane: 'Now', title, key });

describe('card keys over MCP (#52)', () => {
  test('a key on another board is read only after that board answers as readable', async () => {
    await create('b', 'MEM-9');
    const refuse = () => {
      throw new Error('board "b" not found');
    };
    // Unreadable: the board's own answer, whether the key exists or not.
    expect(() => cardIdOn(store, 'b', 'ext:MEM-9', refuse)).toThrow('board "b" not found');
    expect(() => cardIdOn(store, 'b', 'ext:NOPE', refuse)).toThrow('board "b" not found');
    expect(cardIdOn(store, 'b', 'ext:MEM-9', () => {})).toBe(store.get('b').cards[0]!.id);
    // A plain id is never looked up here.
    expect(cardIdOn(store, 'b', 'c-raw', refuse)).toBe('c-raw');
  });

  test('create_card stores a key; a second card with it is refused naming the holder; another board may reuse it', async () => {
    expect(jsonOf(await create('a', 'MEM-482')).card.key).toBe('MEM-482');
    const again = await create('a', 'MEM-482', 'Other');
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toMatch(/^key "MEM-482" is already card ".+"'s \(MEM-482\)$/);
    expect(jsonOf(await create('b', 'MEM-482')).card.key).toBe('MEM-482');
  });

  test('upsert_card: created, then unchanged with no new log entry, then updated with only the title changed', async () => {
    const args = { ...self, board: 'a', key: 'MEM-482', lane: 'Now', title: 'Search v2', description: 'Fast' };
    expect(jsonOf(await call('upsert_card', args)).outcome).toBe('created');
    const entries = store.changes('a').length;
    expect(jsonOf(await call('upsert_card', args)).outcome).toBe('unchanged');
    expect(store.changes('a')).toHaveLength(entries);
    const updated = jsonOf(await call('upsert_card', { ...args, title: 'Search v3' }));
    expect(updated.outcome).toBe('updated');
    expect(updated.card).toMatchObject({ title: 'Search v3', description: 'Fast', key: 'MEM-482' });
    const last = store.changes('a').at(-1)!;
    expect(last.command).toMatchObject({ type: 'card.update', patch: { title: 'Search v3' } });
    // A different lane moves it.
    expect(jsonOf(await call('upsert_card', { ...args, title: 'Search v3', lane: 'Next' })).card.laneId).toBe('m-a');
  });

  test('ext: names a card in update_card, add_relation, move_card and get_card_history; an unknown key is refused', async () => {
    await create('a', 'MEM-482');
    await create('a', 'MEM-508');
    const updated = jsonOf(
      await call('update_card', { ...self, board: 'a', card: 'ext:MEM-482', changes: { title: 'Renamed' } }),
    );
    expect(updated.card.title).toBe('Renamed');
    const rel = await call('add_relation', {
      ...self,
      board: 'a',
      type: 'blocks',
      from: 'ext:MEM-508',
      to: 'ext:MEM-482',
    });
    expect(rel.result?.isError).toBeUndefined();
    const [a, b] = ['MEM-482', 'MEM-508'].map((k) => store.get('a').cards.find((c) => c.key === k)!.id);
    expect(store.get('a').relations).toEqual([expect.objectContaining({ from: b, to: a })]);
    const moved = jsonOf(await call('move_card', { ...self, board: 'a', card: 'ext:MEM-482', lane: 'Next' }));
    expect(moved.card.laneId).toBe('m-a');
    const history = jsonOf(await call('get_card_history', { board: 'a', card: 'ext:MEM-482' }));
    expect(history.length).toBeGreaterThan(0);
    const unknown = await call('update_card', { ...self, board: 'a', card: 'ext:NOPE', changes: { title: 'X' } });
    expect(textOf(unknown)).toBe('no card with key "NOPE" on board "a"');
  });

  test('a keyed card moves to another board with its key, unless that board has the key already', async () => {
    await create('a', 'MEM-1');
    await create('a', 'MEM-2');
    await create('b', 'MEM-2');
    const ok = await call('move_card_to_board', { ...self, board: 'a', card: 'ext:MEM-1', to_board: 'b', lane: 'Now' });
    expect(ok.result?.isError).toBeUndefined();
    expect(store.get('b').cards.some((c) => c.key === 'MEM-1')).toBe(true);
    const clash = await call('move_card_to_board', {
      ...self,
      board: 'a',
      card: 'ext:MEM-2',
      to_board: 'b',
      lane: 'Now',
    });
    expect(clash.result?.isError).toBe(true);
    expect(textOf(clash)).toContain('both have key "MEM-2"');
  });
});
