import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ROLE_DENIED } from '../shared/permissions';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { createMcpHandler } from './mcp';
import { READ_TOOLS, TOOLS } from './mcp/schema';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { TemplateService } from './templates/service';
import { testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
const WHO = { agent_id: 'claude-1', initiative: 'request' };

let dir: string;
let store: BoardStore;
let callAs: (who: Principal, name: string, args: Record<string, unknown>) => Promise<Reply>;
let admin: Principal;
let member: Principal;
let viewer: Principal;
let id = 1;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-templates-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.create('b1', 'Board');
  await store.apply('b1', { type: 'lane.create', lane: { id: 'l1', title: 'Lane' } }, MIGRATION_ACTOR);
  await store.accounts.putUser(testUser('u-ada', { orgAdmin: true }));
  await store.accounts.putUser(testUser('u-eve'));
  await store.accounts.putUser(testUser('u-val', { kind: 'viewer' }));
  const principal = async (u: string): Promise<Principal> => ({
    user: (await store.accounts.getUser(u))!,
    via: 'token',
    tokenId: `t-${u}`,
  });
  admin = await principal('u-ada');
  member = await principal('u-eve');
  viewer = await principal('u-val');
  const authorize = createAuthorize(store);
  const templates = new TemplateService(store.accounts, store, authorize, () => store.now());
  const handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize,
    auth: { authenticateToken: async () => admin },
    templates,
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
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

test('the template tools are listed, and the readers are read tools', () => {
  const names = TOOLS.map((t) => t.name);
  for (const t of ['list_templates', 'get_template', 'save_template', 'remove_template', 'create_board']) {
    expect(names).toContain(t);
  }
  expect(READ_TOOLS.has('list_templates')).toBe(true);
  expect(READ_TOOLS.has('get_template')).toBe(true);
  expect(READ_TOOLS.has('create_board')).toBe(false);
});

test('list_templates lists the built-in with its outline', async () => {
  const list = JSON.parse(textOf(await callAs(member, 'list_templates', {})));
  const act = list.find((t: { id: string }) => t.id === 'builtin-act-and-respond');
  expect(act).toMatchObject({ built_in: true, version: expect.any(Number) });
  expect(act.lanes).toHaveLength(5);
  expect(act.types).toEqual(expect.any(Array));
  const got = JSON.parse(textOf(await callAs(member, 'get_template', { template: 'builtin-act-and-respond' })));
  expect(got.id).toBe('builtin-act-and-respond');
  expect(textOf(await callAs(member, 'get_template', { template: 'nope' }))).toMatch(/not found/);
});

test('create_board makes a templated board with a url, and a clash gets -2', async () => {
  const args = { ...WHO, title: 'MT Finance', template: 'builtin-act-and-respond' };
  const first = JSON.parse(textOf(await callAs(member, 'create_board', args)));
  expect(first).toMatchObject({ board: 'mt-finance', title: 'MT Finance', url: `${BASE}/?board=mt-finance` });
  expect(store.get('mt-finance').lanes).toHaveLength(5);
  const second = JSON.parse(textOf(await callAs(member, 'create_board', args)));
  expect(second.board).toBe('mt-finance-2');
  const blank = JSON.parse(textOf(await callAs(member, 'create_board', { ...WHO, title: 'Plain', id: 'plain-1' })));
  expect(blank.board).toBe('plain-1');
  expect(store.get('plain-1').lanes).toHaveLength(0);
  expect(store.get('plain-1').type).toBeUndefined();
});

test('create_board refuses an unknown template and a caller who may not create boards, and makes nothing', async () => {
  const missing = await callAs(member, 'create_board', { ...WHO, title: 'X', template: 'nope' });
  expect(missing.result?.isError).toBe(true);
  expect(textOf(missing)).toMatch(/not found/);
  const refused = await callAs(viewer, 'create_board', { ...WHO, title: 'Y' });
  expect(refused.result?.isError).toBe(true);
  expect(
    store
      .list()
      .map((b) => b.id)
      .sort(),
  ).toEqual(['b1']);
});

test('a member cannot save a template; an admin saves, lists and removes one', async () => {
  const denied = await callAs(member, 'save_template', { ...WHO, board: 'b1', name: 'Mine' });
  expect(denied.result?.isError).toBe(true);
  expect(textOf(denied)).toContain(ROLE_DENIED);

  const saved = JSON.parse(textOf(await callAs(admin, 'save_template', { ...WHO, board: 'b1', name: 'Mine' })));
  expect(saved).toMatchObject({ version: 1, template: expect.stringMatching(/^tpl-/) });
  const list = JSON.parse(textOf(await callAs(member, 'list_templates', {})));
  expect(list.find((t: { id: string }) => t.id === saved.template)).toMatchObject({ name: 'Mine', built_in: false });

  const removed = await callAs(admin, 'remove_template', { ...WHO, template: saved.template });
  expect(removed.result?.isError).toBeFalsy();
  const after = JSON.parse(textOf(await callAs(member, 'list_templates', {})));
  expect(after.some((t: { id: string }) => t.id === saved.template)).toBe(false);
  const builtin = await callAs(admin, 'remove_template', { ...WHO, template: 'builtin-act-and-respond' });
  expect(builtin.result?.isError).toBe(true);
});
