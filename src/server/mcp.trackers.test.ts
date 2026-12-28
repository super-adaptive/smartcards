import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { makeBoardAdmin } from './auth/testing';
import { createMcpHandler } from './mcp';
import { TOOLS } from './mcp/schema';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testUser } from './testing/auth';
import type { TrackerAdapter } from './trackers/api';
import { FakeTracker } from './trackers/fake';
import { FakeLinear } from './trackers/fakeLinear';
import { LinearAdapter } from './trackers/linear';
import { TrackerService } from './trackers/service';
import { type SyncClock, TrackerSync } from './trackers/sync';

const BASE = 'http://127.0.0.1:4020';
const SECRET = 'fake_mcp_secret';
type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';

let dir: string;
let store: BoardStore;
let fake: FakeTracker;
let linear: FakeLinear;
let callAs: (who: Principal, name: string, args: Record<string, unknown>) => Promise<Reply>;
let admin: Principal;
let editor: Principal;
let id = 1;
let sync: TrackerSync;
/** Timers never fire on their own here: sync_tracker_now is what runs. */
const stillClock: SyncClock = {
  now: () => Date.parse('2026-11-14T10:00:00Z'),
  setTimeout: () => 0,
  clearTimeout: () => {},
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-trackers-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.create('b1', 'Board');
  await store.apply('b1', { type: 'lane.create', lane: { id: 'l1', title: 'Lane' } }, MIGRATION_ACTOR);
  for (const u of ['u-ada', 'u-eve']) await store.accounts.putUser(testUser(u));
  await makeBoardAdmin(store, 'b1', 'u-ada');
  admin = { user: (await store.accounts.getUser('u-ada'))!, via: 'token', tokenId: 't-ada' };
  editor = { user: (await store.accounts.getUser('u-eve'))!, via: 'token', tokenId: 't-eve' };
  fake = new FakeTracker({ provider: 'github', secret: SECRET });
  const authorize = createAuthorize(store);
  linear = new FakeLinear({ apiKey: SECRET });
  linear.addTeam('MEM');
  const trackers = new TrackerService(
    store,
    authorize,
    new Map<string, TrackerAdapter>([
      ['github', fake],
      ['linear', new LinearAdapter({ fetch: linear.fetch })],
    ]),
  );
  sync = new TrackerSync(store, trackers, { clock: stillClock });
  trackers.attachSync(sync);
  await sync.start();
  const handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize,
    auth: { authenticateToken: async () => admin },
    trackers,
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
  await sync.close();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

test('the tracker tools are listed', () => {
  const names = TOOLS.map((t) => t.name);
  for (const t of [
    'get_tracker_connection',
    'set_tracker_connection',
    'remove_tracker_connection',
    'import_issues',
    'export_cards',
    'sync_tracker_now',
  ]) {
    expect(names).toContain(t);
  }
});

test('a board admin connects; an editor imports twice and exports; the secret never shows', async () => {
  const refused = await callAs(editor, 'set_tracker_connection', {
    board: 'b1',
    provider: 'github',
    target: 'acme/web',
    secret: SECRET,
  });
  expect(refused.result?.isError).toBe(true);
  const set = await callAs(admin, 'set_tracker_connection', {
    board: 'b1',
    provider: 'github',
    target: 'acme/web',
    secret: SECRET,
  });
  expect(set.result?.isError).toBeFalsy();
  expect(textOf(set)).not.toContain(SECRET);
  expect(textOf(await callAs(editor, 'get_tracker_connection', { board: 'b1' }))).not.toContain(SECRET);

  fake.seed('acme/web', { title: 'First' });
  const first = JSON.parse(textOf(await callAs(editor, 'import_issues', { board: 'b1', state: 'all' })));
  expect(first).toMatchObject({ created: 1 });
  const again = JSON.parse(textOf(await callAs(editor, 'import_issues', { board: 'b1', state: 'all' })));
  expect(again).toMatchObject({ created: 0, unchanged: 1, seq: null });
  expect(store.get('b1').cards).toHaveLength(1);
  expect(store.changes('b1').at(-1)?.actor).toEqual({
    kind: 'agent',
    agentId: 'tracker-github',
    initiative: 'request',
    onBehalfOf: 'u-eve',
  });

  await store.apply('b1', { type: 'card.create', card: { id: 'n1', laneId: 'l1', title: 'New' } }, MIGRATION_ACTOR);
  const out = JSON.parse(textOf(await callAs(editor, 'export_cards', { board: 'b1', cards: ['n1'] })));
  expect(out).toMatchObject({ created: 1 });
  expect(fake.all('acme/web').map((i) => i.title)).toEqual(['First', 'New']);

  const removed = JSON.parse(textOf(await callAs(admin, 'remove_tracker_connection', { board: 'b1' })));
  expect(removed).toEqual({ removed: true });
});

test('a tracker failure is a tool error naming the tracker', async () => {
  await callAs(admin, 'set_tracker_connection', { board: 'b1', provider: 'github', target: 'acme/web', secret: 'bad' });
  const r = await callAs(editor, 'import_issues', { board: 'b1' });
  expect(r.result?.isError).toBe(true);
  expect(textOf(r)).toMatch(/the tracker failed: the tracker refused the credential/);
  expect(textOf(r)).not.toContain('bad');
});

test('a sync is set over MCP; its health is read and it runs on request', async () => {
  fake.seed('acme/web', { title: 'Synced in' });
  const set = await callAs(admin, 'set_tracker_connection', {
    board: 'b1',
    provider: 'github',
    target: 'acme/web',
    secret: SECRET,
    sync: { direction: 'in', everyMinutes: 10 },
  });
  expect(JSON.parse(textOf(set)).sync).toEqual({ direction: 'in', everyMinutes: 10 });
  const ran = JSON.parse(textOf(await callAs(editor, 'sync_tracker_now', { board: 'b1' })));
  expect(ran).toMatchObject({ lastRun: { ok: true, created: 1 }, failures: 0 });
  expect(store.get('b1').cards.map((c) => c.title)).toEqual(['Synced in']);
  const read = JSON.parse(textOf(await callAs(editor, 'get_tracker_connection', { board: 'b1' })));
  expect(read.health).toMatchObject({ lastRun: { ok: true } });
  expect(textOf(await callAs(editor, 'get_tracker_connection', { board: 'b1' }))).not.toContain(SECRET);
  const bad = await callAs(admin, 'set_tracker_connection', {
    board: 'b1',
    provider: 'github',
    target: 'acme/web',
    sync: { direction: 'in', everyMinutes: 1 },
  });
  expect(bad.result?.isError).toBe(true);
});

test("a Linear team is connected with its workflow states; a wrong state names the team's states", async () => {
  const connect = (state: string) =>
    callAs(admin, 'set_tracker_connection', {
      board: 'b1',
      provider: 'linear',
      target: 'MEM',
      secret: SECRET,
      mapping: { statuses: [{ statusId: 'done', state }] },
    });
  const wrong = await connect('Shipped');
  expect(wrong.result?.isError).toBe(true);
  expect(textOf(wrong)).toContain('"Shipped" is not a state of MEM: "Backlog", "Todo"');
  expect(JSON.parse(textOf(await connect('Done'))).mapping.statuses).toEqual([
    { statusId: 'done', state: 'Done', label: null },
  ]);
  linear.seed('MEM', { title: 'Shipped on Linear', state: 'Done' });
  const run = JSON.parse(textOf(await callAs(editor, 'import_issues', { board: 'b1', state: 'closed' })));
  expect(run).toMatchObject({ created: 1 });
  expect(store.get('b1').cards[0]).toMatchObject({ statusId: 'done', external: { provider: 'linear', key: 'MEM-1' } });
  expect(textOf(await callAs(editor, 'get_tracker_connection', { board: 'b1' }))).not.toContain(SECRET);
});
