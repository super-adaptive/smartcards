import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { fixtureType, registryOf } from '../shared/cardTypes/fixture';
import { asPerson } from '../shared/testing';
import type { Board } from '../shared/types';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
let dir: string;
let store: BoardStore;
let handler: ReturnType<typeof createMcpHandler>;
/** An organisation admin whose id is the board's person, so writes need no roster join. */
let me: Principal;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-types-'));
  const registry = registryOf(fixtureType);
  store = await BoardStore.open(new FileBackend(dir), { cardTypes: registry });
  await store.create('b1', 'Board');
  await store.apply(
    'b1',
    { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
    asPerson,
  );
  await store.apply(
    'b1',
    {
      type: 'config.update',
      patch: {
        types: [
          { id: 'decision', name: 'Decision', icon: 'D' },
          { id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' },
        ],
      },
    },
    asPerson,
  );
  await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Feeds' } }, asPerson);
  await store.accounts.putUser(testUser('p-dylan', { name: 'Dylan' }));
  await giveRole(store, 'p-dylan', 'superadmin');
  me = { user: (await store.accounts.getUser('p-dylan'))!, via: 'token', tokenId: 't-me' };
  handler = createMcpHandler(store, {
    baseUrl: BASE,
    cardTypes: registry,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => me },
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

let nextId = 1;
const call = async (name: string, args: Record<string, unknown>) => {
  const res = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }),
    me,
  );
  const json = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  return { isError: json.result.isError === true, text: json.result.content[0]?.text ?? '' };
};
const agent = { agent_id: 'claude-1', initiative: 'request' };

describe('MCP card types', () => {
  test('get_board lists the fields of each code type', async () => {
    const full = await call('get_board', { board: 'b1' });
    const board = JSON.parse(full.text) as Board & {
      codeTypes: { type: string; available: boolean; fields: { id: string }[] }[];
    };
    expect(board.codeTypes[0]).toMatchObject({ type: 'fx', available: true });
    expect(board.codeTypes[0]?.fields.map((f) => f.id)).toContain('count');
    const compact = JSON.parse((await call('get_board', { board: 'b1', compact: true })).text);
    expect(compact.codeTypes).toHaveLength(1);
  });

  test('update_card sets type data and the server validates it', async () => {
    const created = await call('create_card', { board: 'b1', lane: 'lane-a', title: 'T', type: 'fx', ...agent });
    const id = JSON.parse(created.text).card.id as string;

    const ok = await call('update_card', { board: 'b1', card: id, changes: { type_data: { count: 4 } }, ...agent });
    expect(ok.isError).toBe(false);
    expect(JSON.parse(ok.text).card.typeData.fixture).toEqual({ v: '1', data: { count: 4 } });

    for (const bad of [12, 2.5]) {
      const refused = await call('update_card', {
        board: 'b1',
        card: id,
        changes: { type_data: { count: bad } },
        ...agent,
      });
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/count must be a whole number from 0 to 9/);
    }
    expect(store.get('b1').cards[0]?.typeData?.fixture?.data.count).toBe(4);

    const unknown = await call('update_card', { board: 'b1', card: id, changes: { type_data: { nope: 1 } }, ...agent });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/unknown Fixture field "nope"/);
  });

  test('create_card takes type_data and refuses it for a plain type', async () => {
    const ok = await call('create_card', {
      board: 'b1',
      lane: 'lane-a',
      title: 'T',
      type: 'fx',
      type_data: { count: 3 },
      ...agent,
    });
    expect(JSON.parse(ok.text).card.typeData.fixture.data.count).toBe(3);
    const bad = await call('create_card', {
      board: 'b1',
      lane: 'lane-a',
      title: 'T',
      type: 'decision',
      type_data: { count: 3 },
      ...agent,
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/code type/);
    const range = await call('create_card', {
      board: 'b1',
      lane: 'lane-a',
      title: 'T',
      type: 'fx',
      type_data: { count: 99 },
      ...agent,
    });
    expect(range.isError).toBe(true);
    expect(range.text).toMatch(/count/);
  });
});
