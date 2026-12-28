import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { areaAround } from '../shared/areas';
import { stripRegistry } from '../shared/boardTypes/fixture';
import { normalizeFilter } from '../shared/filters';
import { minContentWidth, minLaneHeight } from '../shared/layout';
import { asPerson } from '../shared/testing';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createGuards } from './guards';
import { LiveHub } from './live/hub';
import { createMcpHandler } from './mcp';
import { TOOLS } from './mcp/schema';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { signedInApp, testAuth, testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
let dir: string;
let backend: FileBackend;
let store: BoardStore;
let hub: LiveHub;
let handler: ReturnType<typeof createMcpHandler>;
/**
 * Whose token the plain calls carry: an organisation admin whose id is the board's person, so a write needs no roster join and
 * the token's owner is who asked.
 */
let me: Principal;
/** Batches read the token again between messages; here it stays good. */
const tokenAuth = { authenticateToken: async () => me };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-'));
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend);
  await store.create('b1', 'Board');
  await store.apply(
    'b1',
    { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
    asPerson,
  );
  await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Feeds' } }, asPerson);
  await store.accounts.putUser(testUser('p-dylan', { name: 'Dylan' }));
  await giveRole(store, 'p-dylan', 'superadmin');
  me = { user: (await store.accounts.getUser('p-dylan'))!, via: 'token', tokenId: 't-me' };
  const authorize = createAuthorize(store);
  hub = new LiveHub(store, { guards: createGuards({ port: 4020 }), authorize, auth: testAuth(store) });
  handler = createMcpHandler(store, { baseUrl: BASE, live: hub, authorize, auth: tokenAuth });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

let nextId = 1;
const rpc = (method: string, params?: unknown, id: number | null = nextId++) =>
  handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params }),
    }),
    me,
  );
const call = async (name: string, args: Record<string, unknown>) => {
  const res = await rpc('tools/call', { name, arguments: args });
  const json = (await res.json()) as {
    result?: { content: { text: string }[]; isError?: boolean };
    error?: { code: number };
  };
  return json;
};
const agent = { agent_id: 'claude-1', initiative: 'request' };
const viewport = { kind: 'viewport', x: 0, y: 0, zoom: 1 };
const textOf = (r: Awaited<ReturnType<typeof call>>) => r.result?.content[0]?.text ?? '';

describe('MCP endpoint', () => {
  test('initialize negotiates protocol version and returns instructions', async () => {
    const res = await rpc('initialize', { protocolVersion: '2025-03-26' });
    const { result } = (await res.json()) as { result: Record<string, unknown> };
    expect(result.protocolVersion).toBe('2025-03-26');
    expect(result.capabilities).toEqual({ tools: {} });
    expect(String(result.instructions)).toMatch(/on request|initiative/i);
    expect(String(result.instructions)).toContain('not-started');
    const other = (await (await rpc('initialize', { protocolVersion: '1998-12-31' })).json()) as {
      result: { protocolVersion: string };
    };
    expect(other.result.protocolVersion).toBe('2025-06-18');
  });

  test('notifications get 202, GET and DELETE get 405, ping works, unknown method is a protocol error', async () => {
    const note = await rpc('notifications/initialized', undefined, null);
    expect(note.status).toBe(202);
    expect(await note.text()).toBe('');
    for (const method of ['GET', 'DELETE']) {
      const res = await handler(new Request(`${BASE}/mcp`, { method }), me);
      expect(res.status).toBe(405);
    }
    expect(((await (await rpc('ping')).json()) as { result: unknown }).result).toEqual({});
    const bad = (await (await rpc('nope')).json()) as { error: { code: number } };
    expect(bad.error.code).toBe(-32601);
    const unknownTool = await call('nope', {});
    expect(unknownTool.error?.code).toBe(-32602);
  });

  test('tools/list lists all tools with input schemas', async () => {
    const { result } = (await (await rpc('tools/list')).json()) as {
      result: { tools: { name: string; inputSchema: { type: string } }[] };
    };
    expect(result.tools.map((t) => t.name).sort()).toEqual(
      [
        'add_link',
        'add_note',
        'add_relation',
        'add_story_column',
        'add_value_card',
        'apply_canvas_command',
        'apply_command',
        'clone_card',
        'close_session',
        'create_board',
        'create_card',
        'create_brainstorm',
        'create_lane',
        'create_story_map',
        'decide_link',
        'delete_board',
        'delete_lane',
        'restore_board',
        'set_lane',
        'fit_board',
        'upsert_card',
        'batch',
        'render_board',
        'tidy_lane',
        'export_cards',
        'get_board',
        'get_canvas',
        'get_card_history',
        'get_changes',
        'get_template',
        'get_tracker_connection',
        'import_issues',
        'import_document',
        'list_boards',
        'list_canvases',
        'list_links',
        'list_people',
        'list_templates',
        'list_views',
        'move_area',
        'move_card',
        'move_card_to_board',
        'place_board',
        'place_story',
        'propose_theme',
        'release_slice',
        'remove_area',
        'remove_clone',
        'remove_link',
        'reverse_link',
        'remove_relation',
        'remove_template',
        'remove_tracker_connection',
        'reverse_relation',
        'retype_link',
        'retype_relation',
        'remove_view',
        'save_template',
        'save_view',
        'set_area',
        'set_board_access',
        'set_canvas_admin',
        'search_icons',
        'set_column',
        'set_widget',
        'remove_widget',
        'get_burnup',
        'get_burndown',
        'set_presence',
        'set_slice',
        'set_status',
        'set_tracker_connection',
        'sync_tracker_now',
        'update_card',
        'withdraw_proposal',
      ].sort(),
    );
    for (const t of result.tools) expect(t.inputSchema.type).toBe('object');
    const gone = [
      'list_groups',
      'set_group',
      'remove_group',
      'set_group_member',
      'remove_group_member',
      'set_board_owner',
    ];
    for (const name of gone) expect(result.tools.map((t) => t.name)).not.toContain(name);
  });

  test('list_canvases lists the canvases and list_boards filters by canvas', async () => {
    await store.canvases.create('ops', 'Ops', '', asPerson);
    await store.canvases.createBoard('ops', 'b2', 'Ops board', asPerson);
    const canvases = JSON.parse(textOf(await call('list_canvases', {}))) as { id: string; boards: number }[];
    expect(canvases.map((c) => [c.id, c.boards])).toEqual([
      ['default', 1],
      ['ops', 1],
    ]);
    const onOps = JSON.parse(textOf(await call('list_boards', { canvas: 'ops' }))) as {
      id: string;
      canvasId: string;
    }[];
    expect(onOps.map((b) => [b.id, b.canvasId])).toEqual([['b2', 'ops']]);
    const all = JSON.parse(textOf(await call('list_boards', {}))) as { id: string }[];
    expect(all.map((b) => b.id).sort()).toEqual(['b1', 'b2']);
    const unknown = await call('list_boards', { canvas: 'nope' });
    expect(unknown.result?.isError).toBe(true);
    expect(textOf(unknown)).toBe('canvas "nope" not found');
  });

  test('create_card on request records provenance, with the token owner as who asked', async () => {
    const r = await call('create_card', { ...agent, board: 'b1', lane: 'lane-a', title: 'Feed X', status: 'blocked' });
    expect(r.result?.isError).toBeUndefined();
    const out = JSON.parse(textOf(r)) as { card: { id: string }; url: string };
    expect(out.url).toBe(`${BASE}/?board=b1&card=${out.card.id}`);
    const card = store.get('b1').cards.find((c) => c.id === out.card.id);
    expect(card?.statusId).toBe('blocked');
    expect(card?.createdBy.by).toEqual({
      kind: 'agent',
      agentId: 'claude-1',
      initiative: 'request',
      onBehalfOf: 'p-dylan',
    });
  });

  test('an on_behalf_of sent anyway is not read: the token owner is who asked', async () => {
    const r = await call('create_card', { ...agent, on_behalf_of: 'p-ghost', board: 'b1', lane: 'lane-a', title: 'X' });
    expect(r.result?.isError).toBeUndefined();
    expect(store.get('b1').cards[0]?.createdBy.by).toMatchObject({ onBehalfOf: 'p-dylan' });
  });

  test('no tool takes on_behalf_of, and the instructions say whose the token is', async () => {
    for (const tool of TOOLS) {
      const { properties } = tool.inputSchema as { properties: Record<string, unknown> };
      expect(properties, tool.name as string).not.toHaveProperty('on_behalf_of');
    }
    const { result } = (await (await rpc('initialize', {})).json()) as { result: { instructions: string } };
    expect(result.instructions).not.toContain('on_behalf_of');
    expect(result.instructions).toContain('owner of your token');
  });

  test('over HTTP, tools/list without a token is 401 and with one lists the tools', async () => {
    const signed = await signedInApp({ store, mcp: true });
    const list = (headers: Record<string, string>) =>
      signed.app.request(`${BASE}/mcp`, {
        method: 'POST',
        headers: { host: '127.0.0.1:4020', 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    const refused = await list({});
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toBe('Bearer');
    // A browser session doesn't open it either.
    expect((await list({ cookie: signed.cookie })).status).toBe(401);
    const ok = await list({ authorization: `Bearer ${signed.token}` });
    expect(ok.status).toBe(200);
    const { result } = (await ok.json()) as { result: { tools: unknown[] } };
    expect(result.tools).toHaveLength(TOOLS.length);
  });

  test('set_status with unknown status returns isError with the reducer message', async () => {
    const created = JSON.parse(
      textOf(await call('create_card', { ...agent, board: 'b1', lane: 'Feeds', title: 'A' })),
    ) as { card: { id: string } };
    const r = await call('set_status', { ...agent, board: 'b1', card: created.card.id, status: 'bogus' });
    expect(r.result?.isError).toBe(true);
    expect(textOf(r)).toMatch(/status/i);
    expect(store.get('b1').cards[0]?.statusId).toBe('not-started');
  });

  test('names resolve case-insensitively and ambiguous names list candidates', async () => {
    await store.apply(
      'b1',
      {
        type: 'config.update',
        patch: {
          zones: [
            { id: 'z1', name: 'Now', x: 0, width: 600 },
            { id: 'z2', name: 'now', x: 600, width: 600 },
          ],
        },
      },
      asPerson,
    );
    const ambiguous = await call('create_card', {
      ...agent,
      board: 'b1',
      lane: 'lane-a',
      title: 'A',
      zone: 'NOW',
    });
    expect(ambiguous.result?.isError).toBe(true);
    expect(textOf(ambiguous)).toContain('z1');
    expect(textOf(ambiguous)).toContain('z2');
    const ok = await call('create_card', {
      ...agent,
      board: 'b1',
      lane: 'lane-a',
      title: 'B',
      type: 'RISK',
      owner: 'dylan',
      zone: 'z2',
      priority: 2,
    });
    expect(ok.result?.isError).toBeUndefined();
    const card = store.get('b1').cards[0];
    expect(card).toMatchObject({ typeId: 'risk', zoneId: 'z2', priority: 2, owner: { kind: 'person', id: 'p-dylan' } });
  });

  test('move, update, note, relation, lane, value card and read tools work', async () => {
    const mk = async (title: string) =>
      (
        JSON.parse(textOf(await call('create_card', { ...agent, board: 'b1', lane: 'lane-a', title }))) as {
          card: { id: string };
        }
      ).card.id;
    const a = await mk('A');
    const b = await mk('B');
    const lane = JSON.parse(textOf(await call('create_lane', { ...agent, board: 'b1', title: 'Second' }))) as {
      lane: { id: string };
    };
    const moved = await call('move_card', { ...agent, board: 'b1', card: a, lane: lane.lane.id });
    expect(moved.result?.isError).toBeUndefined();
    expect(store.get('b1').cards.find((c) => c.id === a)?.laneId).toBe(lane.lane.id);
    expect(
      (await call('update_card', { ...agent, board: 'b1', card: a, changes: { title: 'A2', priority: 1 } })).result
        ?.isError,
    ).toBeUndefined();
    expect(store.get('b1').cards.find((c) => c.id === a)).toMatchObject({ title: 'A2', priority: 1 });
    expect((await call('add_note', { ...agent, board: 'b1', card: a, text: 'hello' })).result?.isError).toBeUndefined();
    expect(store.get('b1').cards.find((c) => c.id === a)?.notes[0]?.text).toBe('hello');
    const rel = JSON.parse(
      textOf(await call('add_relation', { ...agent, board: 'b1', type: 'Blocks', from: a, to: b })),
    ) as { relation: { id: string } };
    expect(store.get('b1').relations).toHaveLength(1);
    const reversed = JSON.parse(
      textOf(await call('reverse_relation', { ...agent, board: 'b1', relation: rel.relation.id })),
    ) as { relation: { id: string; from: string; to: string } };
    expect(reversed.relation).toMatchObject({ id: rel.relation.id, from: b, to: a });
    expect(store.get('b1').relations[0]).toMatchObject({ from: b, to: a });
    const retyped = JSON.parse(
      textOf(await call('retype_relation', { ...agent, board: 'b1', relation: rel.relation.id, type: 'Needs' })),
    ) as { relation: { id: string; typeId: string } };
    expect(retyped.relation).toMatchObject({ id: rel.relation.id, typeId: 'needs' });
    expect(
      (await call('retype_relation', { ...agent, board: 'b1', relation: rel.relation.id, type: 'nope' })).result
        ?.isError,
    ).toBe(true);
    await call('remove_relation', { ...agent, board: 'b1', relation: rel.relation.id });
    expect(store.get('b1').relations).toHaveLength(0);
    const vc = await call('add_value_card', { ...agent, board: 'b1', lane: 'lane-a', title: 'Goal' });
    expect(vc.result?.isError).toBeUndefined();
    expect(store.get('b1').lanes[0]?.valueCards).toHaveLength(1);

    const compact = JSON.parse(textOf(await call('get_board', { board: 'b1', compact: true }))) as {
      lanes: { id: string; valueCards: unknown[] }[];
      cards: Record<string, unknown>[];
    };
    expect(Object.keys(compact.cards[0] as object).sort()).toEqual(
      ['id', 'lane', 'owner', 'priority', 'status', 'title', 'zone'].sort(),
    );
    const boards = JSON.parse(textOf(await call('list_boards', {}))) as { id: string }[];
    expect(boards[0]?.id).toBe('b1');
    const people = JSON.parse(textOf(await call('list_people', { board: 'b1' }))) as { people: { id: string }[] };
    expect(people.people[0]?.id).toBe('p-dylan');
    const changes = JSON.parse(textOf(await call('get_changes', { board: 'b1', after_seq: 3 }))) as { seq: number }[];
    expect(changes.every((c) => c.seq > 3)).toBe(true);
    const history = JSON.parse(textOf(await call('get_card_history', { board: 'b1', card: a }))) as {
      log: string;
      seq: number;
    }[];
    expect(history.length).toBeGreaterThan(1);
    expect(history.every((h) => h.log === 'board')).toBe(true);
    expect(history.map((h) => h.seq)).toEqual(history.map((h) => h.seq).sort((x, y) => y - x));
    expect(textOf(await call('get_card_history', { board: 'b1', card: 'nope' }))).toBe('no card "nope" on board "b1"');
    expect(changes.length).toBeGreaterThan(0);
  });
});

describe('set_presence', () => {
  test('tools/list includes it, with the agent arguments required', async () => {
    const res = (await (await rpc('tools/list')).json()) as {
      result: { tools: { name: string; inputSchema: { required: string[] } }[] };
    };
    const tool = res.result.tools.find((t) => t.name === 'set_presence');
    expect(tool?.inputSchema.required).toEqual(expect.arrayContaining(['board', 'agent_id', 'initiative']));
  });

  test('shows the agent in the room, and a null card clears it', async () => {
    await call('create_card', { board: 'b1', lane: 'lane-a', title: 'One', ...agent });
    hub.room('b1').clearAgent('agent:claude-1');
    const cardId = store.get('b1').cards[0]?.id as string;
    const set = await call('set_presence', { board: 'b1', card: cardId, doing: 'Reading', ...agent });
    expect(set.result?.isError).toBeFalsy();
    expect(hub.presenceOf('b1')).toEqual([
      expect.objectContaining({ key: 'agent:claude-1', kind: 'agent', cardIds: [cardId], doing: 'Reading' }),
    ]);
    await call('set_presence', { board: 'b1', card: null, ...agent });
    expect(hub.presenceOf('b1')).toEqual([]);
  });

  test('a long description or an unknown card is a tool error, and nothing is logged', async () => {
    const before = store.changes('b1').length;
    const long = await call('set_presence', { board: 'b1', card: null, doing: 'x'.repeat(81), ...agent });
    expect(long.result?.isError).toBe(true);
    const unknown = await call('set_presence', { board: 'b1', card: 'nope', ...agent });
    expect(unknown.result?.isError).toBe(true);
    expect(store.changes('b1')).toHaveLength(before);
  });
});

describe('MCP columns', () => {
  test('cards and columns made over MCP never leave a card cut off, and the next lane.update succeeds (#46)', async () => {
    for (let i = 0; i < 20; i++) {
      const r = await call('create_card', { ...agent, board: 'b1', lane: 'lane-a', title: `Item ${i}` });
      expect(r.result?.isError).toBeUndefined();
    }
    expect((await call('set_column', { ...agent, board: 'b1', name: 'Team A' })).result?.isError).toBeUndefined();
    expect((await call('set_column', { ...agent, board: 'b1', name: 'Team B' })).result?.isError).toBeUndefined();
    const board = store.get('b1');
    expect(board.lanes[0]!.height).toBe(minLaneHeight(board, 'lane-a'));
    expect(board.lanes[0]!.height).toBeGreaterThan(240);
    expect(board.layout!.contentWidth).toBeGreaterThanOrEqual(minContentWidth(board));
    await store.apply('b1', { type: 'lane.update', laneId: 'lane-a', patch: { title: 'Renamed' } }, asPerson);
    expect(store.get('b1').lanes[0]!.title).toBe('Renamed');
  });

  test('set_column appends a column, then edits only the fields given', async () => {
    const created = await call('set_column', { ...agent, board: 'b1', name: 'Team A', icon: 'Users' });
    expect(created.result?.isError).toBeUndefined();
    const second = await call('set_column', { ...agent, board: 'b1', name: 'Team B', color: 'teal' });
    const { column } = JSON.parse(textOf(second)) as { column: { id: string } };
    expect(store.get('b1').zones).toEqual([
      expect.objectContaining({ name: 'Team A', icon: 'Users', x: 0, width: 1400 }),
      expect.objectContaining({ id: column.id, name: 'Team B', color: 'teal', x: 1400, width: 400 }),
    ]);
    await call('set_column', { ...agent, board: 'b1', column: 'Team A', width: 500, description: 'Payments' });
    const [a, b] = store.get('b1').zones;
    expect(a).toMatchObject({ name: 'Team A', icon: 'Users', width: 500, description: 'Payments' });
    expect(b).toMatchObject({ x: 500 });
    await call('set_column', { ...agent, board: 'b1', column: 'Team A', icon: null });
    expect(store.get('b1').zones[0]?.icon).toBeUndefined();
  });

  test('set_column takes a pack icon that exists and refuses one that does not', async () => {
    const made = await call('set_column', { ...agent, board: 'b1', name: 'Shops', icon: 'tabler:building-store' });
    expect(made.result?.isError).toBeUndefined();
    expect(store.get('b1').zones[0]?.icon).toBe('tabler:building-store');
    const guessed = await call('set_column', { ...agent, board: 'b1', column: 'Shops', icon: 'tabler:shop-front' });
    expect(guessed.result?.isError).toBe(true);
    expect(textOf(guessed)).toBe('unknown icon "tabler:shop-front"; find one with search_icons');
    expect(store.get('b1').zones[0]?.icon).toBe('tabler:building-store');
  });

  test('search_icons lists Lucide names first, then pack ids, or one pack', async () => {
    const all = JSON.parse(textOf(await call('search_icons', { query: 'store', limit: 200 }))) as {
      icons: string[];
      more: number;
    };
    expect(all.icons[0]).toBe('Store');
    expect(all.icons).toContain('mdi:store');
    expect(all.icons.findIndex((i) => i.includes(':'))).toBeGreaterThan(all.icons.lastIndexOf('Store'));
    const brands = JSON.parse(textOf(await call('search_icons', { query: 'github', pack: 'simple-icons' }))) as {
      icons: string[];
    };
    expect(brands.icons).toEqual(['simple-icons:github', ...brands.icons.slice(1)]);
    expect(brands.icons.every((i) => i.startsWith('simple-icons:'))).toBe(true);
    const bad = await call('search_icons', { query: 'x', pack: 'fa' });
    expect(bad.result?.isError).toBe(true);
  });

  test('cards take a column by name', async () => {
    await call('set_column', { ...agent, board: 'b1', name: 'Team A' });
    await call('set_column', { ...agent, board: 'b1', name: 'Team B' });
    const r = await call('create_card', { ...agent, board: 'b1', lane: 'lane-a', title: 'X', column: 'Team B' });
    const { card } = JSON.parse(textOf(r)) as { card: { zoneId: string } };
    expect(card.zoneId).toBe(store.get('b1').zones[1]?.id);
  });

  test('an unknown icon or a new column without a name is a tool error', async () => {
    const icon = await call('set_column', { ...agent, board: 'b1', name: 'X', icon: 'Nope' });
    expect(icon.result?.isError).toBe(true);
    const nameless = await call('set_column', { ...agent, board: 'b1', color: 'blue' });
    expect(nameless.result?.isError).toBe(true);
    expect(store.get('b1').zones).toEqual([]);
  });
});

describe('MCP value card links', () => {
  test('links by title, shows progress, refuses a link across lanes', async () => {
    await call('add_value_card', { ...agent, board: 'b1', lane: 'lane-a', title: 'Goal' });
    await call('create_lane', { ...agent, board: 'b1', title: 'Second' });
    const lanes = store.get('b1').lanes;
    const other = lanes[1]!;
    await call('add_value_card', { ...agent, board: 'b1', lane: other.id, title: 'Elsewhere' });
    const created = JSON.parse(
      textOf(await call('create_card', { ...agent, board: 'b1', lane: 'lane-a', title: 'A', value_cards: ['Goal'] })),
    ) as { card: { id: string } };
    const card = store.get('b1').cards.find((c) => c.id === created.card.id)!;
    expect(card.valueCardIds).toEqual([lanes[0]!.valueCards[0]!.id]);

    const elsewhereId = store.get('b1').lanes[1]!.valueCards[0]!.id;
    const bad = await call('update_card', {
      ...agent,
      board: 'b1',
      card: card.id,
      changes: { value_cards: [elsewhereId] },
    });
    expect(bad.result?.isError).toBe(true);
    expect(textOf(bad)).toContain('belongs to lane "Second"');

    await call('set_status', { ...agent, board: 'b1', card: card.id, status: 'done' });
    expect(store.get('b1').lanes[0]!.valueCards[0]!.achieved).not.toBeNull();
    const compact = JSON.parse(textOf(await call('get_board', { board: 'b1', compact: true }))) as {
      lanes: { valueCards: { linked: unknown }[] }[];
    };
    expect(compact.lanes[0]!.valueCards[0]!.linked).toEqual({ done: 1, total: 1 });
  });
});

describe('areas', () => {
  type AreaOut = {
    id: string;
    title: string;
    icon: string | null;
    has_image: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    boards?: string[];
  };
  const json = <T>(r: Awaited<ReturnType<typeof call>>) => JSON.parse(textOf(r)) as T;
  const doc = () => store.canvases.get('default');
  /** A board's frame as the canvas holds it now. */
  const frameOf = (id: string) => {
    const p = doc().placements[id]!;
    const size = store.framesOnCanvas('default').find((f) => f.id === id)!;
    return { x: p.x, y: p.y, w: size.width, h: size.height };
  };
  const area = (id: string) => doc().areas.find((a) => a.id === id)!;
  /** An area fitted around some placed boards, made straight on the canvas. */
  const makeArea = (id: string, title: string, boardIds: string[], look: object = {}) =>
    store.canvases.apply(
      'default',
      { type: 'area.add', area: { id, title, ...look, ...rectOf(boardIds) }, boardIds },
      asPerson,
    );
  const rectOf = (ids: string[]) => {
    const r = areaAround(ids.map(frameOf));
    return { x: r.x, y: r.y, width: r.w, height: r.h };
  };
  const board = (id: string) => store.canvases.createBoard('default', id, id.toUpperCase(), asPerson);

  test('get_canvas lists areas with their boards and no image data', async () => {
    await board('a');
    await board('b');
    await makeArea('pay', 'Payments', ['a'], { image: 'data:image/png;base64,AAAA', description: 'Money' });
    const text = textOf(await call('get_canvas', {}));
    expect(text).not.toContain('base64');
    const out = JSON.parse(text) as {
      id: string;
      name: string;
      areas: AreaOut[];
      boards: { id: string; title: string; x: number; y: number; area: string | null }[];
    };
    expect(out.id).toBe('default');
    expect(out.areas).toHaveLength(1);
    expect(out.areas[0]).toMatchObject({
      id: 'pay',
      title: 'Payments',
      description: 'Money',
      icon: null,
      has_image: true,
      boards: ['a'],
      ...rectOf(['a']),
    });
    expect(out.areas[0]).not.toHaveProperty('image');
    expect(out.boards.find((b) => b.id === 'a')).toMatchObject({ title: 'A', area: 'pay', x: doc().placements.a!.x });
    expect(out.boards.find((b) => b.id === 'b')!.area).toBeNull();
    expect(out.boards.map((b) => b.id).sort()).toEqual(['a', 'b', 'b1']);
    const unknown = await call('get_canvas', { canvas: 'nope' });
    expect(unknown.result?.isError).toBe(true);
    expect(textOf(unknown)).toContain('canvas "nope" not found');
  });

  test('set_area creates around boards, then edits by title', async () => {
    await board('a');
    await board('b');
    const created = json<{ area: AreaOut }>(
      await call('set_area', { ...agent, title: 'Payments', boards: ['a', 'b'] }),
    );
    expect(created.area.has_image).toBe(false);
    expect(created.area).not.toHaveProperty('image');
    expect(doc().areas.map((a) => a.title)).toEqual(['Payments']);
    expect(doc().placements.a!.areaId).toBe(created.area.id);
    expect(doc().placements.b!.areaId).toBe(created.area.id);
    const last = store.canvases.changes('default').at(-1)!;
    expect(last.command.type).toBe('area.add');
    expect(last.actor).toEqual({ kind: 'agent', agentId: 'claude-1', initiative: 'request', onBehalfOf: 'p-dylan' });

    const edited = json<{ area: AreaOut }>(await call('set_area', { ...agent, area: 'Payments', icon: 'Rocket' }));
    expect(edited.area).toMatchObject({ id: created.area.id, icon: 'Rocket' });
    expect(area(created.area.id).icon).toBe('Rocket');

    const tooSmall = await call('set_area', { ...agent, area: created.area.id, width: 100 });
    expect(tooSmall.result?.isError).toBe(true);
    expect(textOf(tooSmall)).toContain('must hold its boards');
    expect(area(created.area.id).width).toBe(created.area.width);
  });

  test('set_area creates an empty area clear of the boards, and needs a title', async () => {
    await board('a');
    const out = json<{ area: AreaOut }>(await call('set_area', { ...agent, title: 'Empty' }));
    expect(out.area).toMatchObject({ width: 1900, height: 1100 });
    const a = frameOf('a');
    const clear =
      out.area.x >= a.x + a.w ||
      out.area.x + out.area.width <= a.x ||
      out.area.y >= a.y + a.h ||
      out.area.y + 1100 <= a.y;
    expect(clear).toBe(true);
    const bad = await call('set_area', { ...agent, boards: ['a'] });
    expect(bad.result?.isError).toBe(true);
    expect(textOf(bad)).toContain('title is required');
  });

  test('set_area creates at x and y with a look, and leaves null look fields out', async () => {
    const out = json<{ area: AreaOut }>(
      await call('set_area', {
        ...agent,
        title: 'Ops',
        description: 'Runbooks',
        x: -4000,
        y: 3000,
        icon: 'Rocket',
        color: 'teal',
      }),
    );
    expect(out.area).toMatchObject({ x: -4000, y: 3000, width: 1900, height: 1100, icon: 'Rocket', color: 'teal' });
    expect(area(out.area.id)).toEqual({
      id: out.area.id,
      title: 'Ops',
      description: 'Runbooks',
      icon: 'Rocket',
      color: 'teal',
      x: -4000,
      y: 3000,
      width: 1900,
      height: 1100,
    });

    const plain = json<{ area: AreaOut }>(
      await call('set_area', {
        ...agent,
        title: 'Plain',
        x: 4000,
        y: 3000,
        width: 1000,
        height: 600,
        description: null,
        icon: null,
        image: null,
        color: null,
      }),
    );
    expect(area(plain.area.id)).toEqual({
      id: plain.area.id,
      title: 'Plain',
      x: 4000,
      y: 3000,
      width: 1000,
      height: 600,
    });
    const last = store.canvases.changes('default').at(-1)!.command;
    expect(last.type === 'area.add' && Object.keys(last.area).sort()).toEqual([
      'height',
      'id',
      'title',
      'width',
      'x',
      'y',
    ]);
  });

  test('move_area moves the boards with it', async () => {
    await board('a');
    await board('b');
    await makeArea('pay', 'Payments', ['a', 'b']);
    const before = { area: area('pay'), a: doc().placements.a!, b: doc().placements.b! };
    const out = json<{ area: AreaOut }>(
      await call('move_area', { ...agent, area: 'Payments', x: before.area.x + 40, y: before.area.y - 3000 }),
    );
    expect(out.area).toMatchObject({ x: before.area.x + 40, y: before.area.y - 3000 });
    expect(doc().placements.a).toMatchObject({ x: before.a.x + 40, y: before.a.y - 3000, areaId: 'pay' });
    expect(doc().placements.b).toMatchObject({ x: before.b.x + 40, y: before.b.y - 3000, areaId: 'pay' });
  });

  test('place_board puts a board right of the members, top-aligned with the rightmost, and grows the area', async () => {
    await board('a');
    await board('b');
    await board('c');
    await makeArea('pay', 'Payments', ['a', 'b']);
    // The rightmost member sits lower than the other one; the new board lines up with it.
    const b = doc().placements.b!;
    await store.canvases.apply(
      'default',
      { type: 'canvas.placeBoard', boardId: 'b', x: b.x, y: b.y + 200, areaId: 'pay' },
      asPerson,
    );
    const rightmost = frameOf('b');
    const out = json<{ placement: { x: number; y: number; area: string | null } }>(
      await call('place_board', { ...agent, board: 'c', area: 'Payments' }),
    );
    expect(out.placement).toEqual({ x: rightmost.x + rightmost.w + 96, y: rightmost.y, area: 'pay' });
    expect(doc().placements.c).toEqual({ x: out.placement.x, y: out.placement.y, areaId: 'pay' });
    const c = frameOf('c');
    expect(area('pay').x + area('pay').width).toBeGreaterThanOrEqual(c.x + c.w + 48);
    expect(store.canvases.changes('default').at(-1)!.command.type).toBe('canvas.placeBoard');

    // Leaving `area` out keeps it, here with and without a position.
    const kept = json<{ placement: { area: string | null } }>(
      await call('place_board', { ...agent, board: 'c', x: out.placement.x, y: out.placement.y + 10 }),
    );
    expect(kept.placement.area).toBe('pay');
    expect(doc().placements.c!.y).toBe(out.placement.y + 10);
    const same = json<{ placement: { x: number; y: number; area: string | null } }>(
      await call('place_board', { ...agent, board: 'c' }),
    );
    expect(same.placement).toEqual({ x: out.placement.x, y: out.placement.y + 10, area: 'pay' });

    // `area: null` takes it out, onto open canvas.
    const pay = area('pay');
    const loose = json<{ placement: { area: string | null } }>(
      await call('place_board', { ...agent, board: 'c', area: null, x: pay.x + pay.width + 200, y: pay.y }),
    );
    expect(loose.placement.area).toBeNull();
    expect(doc().placements.c!.areaId).toBeNull();
  });

  test('set_area refuses to mix position or size with text, and changes nothing', async () => {
    await board('a');
    await makeArea('pay', 'Payments', ['a']);
    const version = doc().version;
    const before = area('pay');
    const res = await call('set_area', { ...agent, area: 'pay', title: 'Renamed', width: before.width + 100 });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain('in separate calls');
    expect(doc().version).toBe(version);
    expect(area('pay')).toEqual(before);
  });

  test('place_board refuses explicit coordinates outside the area instead of stretching it', async () => {
    await board('a');
    await board('b');
    await makeArea('pay', 'Payments', ['a']);
    const version = doc().version;
    const pay = area('pay');
    for (const args of [
      { board: 'b', area: 'Payments', x: pay.x, y: pay.y + 90000 },
      { board: 'a', x: pay.x + 90000, y: pay.y },
    ]) {
      const res = await call('place_board', { ...agent, ...args });
      expect(res.result?.isError).toBe(true);
      expect(textOf(res)).toContain('is not inside area');
    }
    expect(doc().version).toBe(version);
    expect(area('pay')).toEqual(pay);
  });

  test('the growth place_board asks for only applies while the area is where it read it', async () => {
    await board('a');
    await board('b');
    await makeArea('pay', 'Payments', ['a']);
    const before = area('pay');
    const apply = vi.spyOn(store.canvases, 'apply');
    await call('place_board', { ...agent, board: 'b', area: 'Payments' });
    const sent = apply.mock.calls[0]![1];
    if (sent.type !== 'canvas.placeBoard') throw new Error('expected a placement');
    expect(sent.areaRects).toHaveLength(1);
    expect(sent.areaRects![0]!.expected).toEqual({
      x: before.x,
      y: before.y,
      width: before.width,
      height: before.height,
    });
    // The canvas applies it as asked only while the area still has that rect: a moved area keeps its own.
    const moved = { type: 'area.move', areaId: 'pay', x: before.x, y: before.y - 4000 } as const;
    await store.canvases.apply('default', moved, asPerson);
    const rect = area('pay');
    await store.canvases.apply(
      'default',
      { ...sent, boardId: 'a', x: doc().placements.a!.x, y: doc().placements.a!.y },
      asPerson,
    );
    expect(area('pay')).toMatchObject({ x: rect.x, y: rect.y });
  });

  test('place_board with area null needs a position when the board would stay over the area', async () => {
    await board('a');
    await makeArea('pay', 'Payments', ['a']);
    const version = doc().version;
    const res = await call('place_board', { ...agent, board: 'a', area: null });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain('would overlap area "pay"');
    expect(doc().version).toBe(version);
    expect(doc().placements.a!.areaId).toBe('pay');
  });

  test('place_board into an empty area starts at its padding below the title band', async () => {
    await board('a');
    await store.canvases.apply(
      'default',
      { type: 'area.add', area: { id: 'far', title: 'Far', x: 8000, y: 8000, width: 1900, height: 1100 } },
      asPerson,
    );
    const out = json<{ placement: { x: number; y: number; area: string | null } }>(
      await call('place_board', { ...agent, board: 'a', area: 'far' }),
    );
    expect(out.placement).toEqual({ x: 8048, y: 8000 + 64 + 48, area: 'far' });
  });

  test("place_board refuses a canvas that is not the board's and half a position", async () => {
    await board('a');
    await store.canvases.create('ops', 'Ops', '', asPerson);
    const wrong = await call('place_board', { ...agent, board: 'a', canvas: 'ops' });
    expect(wrong.result?.isError).toBe(true);
    expect(textOf(wrong)).toContain('not on canvas "ops"');
    const half = await call('place_board', { ...agent, board: 'a', x: 10 });
    expect(half.result?.isError).toBe(true);
    expect(textOf(half)).toContain('x and y');
  });

  test('remove_area leaves the boards loose', async () => {
    await board('a');
    await makeArea('pay', 'Payments', ['a']);
    const before = doc().placements.a!;
    const out = json<{ removed: string }>(await call('remove_area', { ...agent, area: 'Payments' }));
    expect(out.removed).toBe('pay');
    expect(doc().areas).toEqual([]);
    expect(doc().placements.a).toEqual({ ...before, areaId: null });
  });

  test('unknown or ambiguous areas give a clear error', async () => {
    await store.canvases.apply(
      'default',
      { type: 'area.add', area: { id: 't1', title: 'Twin', x: 0, y: 0, width: 480, height: 320 } },
      asPerson,
    );
    await store.canvases.apply(
      'default',
      { type: 'area.add', area: { id: 't2', title: 'Twin', x: 0, y: 2000, width: 480, height: 320 } },
      asPerson,
    );
    const missing = await call('move_area', { ...agent, area: 'Nope', x: 0, y: 0 });
    expect(missing.result?.isError).toBe(true);
    expect(textOf(missing)).toBe('area "Nope" not found on canvas "default"');
    const twin = await call('remove_area', { ...agent, area: 'Twin' });
    expect(twin.result?.isError).toBe(true);
    expect(textOf(twin)).toBe('area "Twin" is ambiguous; use its id');
    expect(doc().areas).toHaveLength(2);
    const byId = await call('remove_area', { ...agent, area: 't2' });
    expect(byId.result?.isError).toBeUndefined();
    expect(doc().areas.map((a) => a.id)).toEqual(['t1']);
  });
});

describe('roles under a token', () => {
  type Role = 'superadmin' | 'admin' | 'editor' | 'viewer';
  const self = { agent_id: 'claude-1', initiative: 'self' };
  /** A stored user with a role on the default canvas (or none), as their token would authenticate them. */
  const tokenOf = async (id: string, role?: Role): Promise<Principal> => {
    await store.accounts.putUser({
      id,
      issuer: 'https://login.example.com/t',
      subject: `sub-${id}`,
      email: `${id}@example.com`,
      name: id,
      role: 'viewer',
      disabled: false,
      createdAt: '2026-11-07T09:00:00.000Z',
      lastLoginAt: '2026-11-07T09:00:00.000Z',
    });
    if (role) await giveRole(store, id, role);
    const user = await store.accounts.getUser(id);
    return { user: user!, via: 'token', tokenId: `t-${id}` };
  };
  const callAs = async (principal: Principal, name: string, args: Record<string, unknown>) => {
    const res = await handler(
      new Request(`${BASE}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
      }),
      principal,
    );
    return (await res.json()) as Awaited<ReturnType<typeof call>>;
  };
  const versions = () => [store.canvases.get('default').version, store.get('b1').version];

  /** Every board write tool, with arguments enough to reach the guard. */
  const BOARD_WRITES: [string, Record<string, unknown>][] = [
    ['create_card', { board: 'b1', lane: 'lane-a', title: 'New' }],
    ['update_card', { board: 'b1', card: 'c1', changes: { title: 'X' } }],
    ['set_status', { board: 'b1', card: 'c1', status: 'done' }],
    ['move_card', { board: 'b1', card: 'c1', lane: 'lane-a' }],
    ['add_relation', { board: 'b1', type: 'blocks', from: 'c1', to: 'c2' }],
    ['remove_relation', { board: 'b1', relation: 'r1' }],
    ['reverse_relation', { board: 'b1', relation: 'r1' }],
    ['retype_relation', { board: 'b1', relation: 'r1', type: 'needs' }],
    ['set_presence', { board: 'b1', card: null }],
    ['add_note', { board: 'b1', card: 'c1', text: 'Hi' }],
    ['set_column', { board: 'b1', name: 'Col' }],
    ['create_lane', { board: 'b1', title: 'Lane' }],
    ['set_lane', { board: 'b1', lane: 'lane-a', height: 500 }],
    ['delete_lane', { board: 'b1', lane: 'Lane' }],
    ['tidy_lane', { board: 'b1', lane: 'lane-a' }],
    ['fit_board', { board: 'b1' }],
    ['upsert_card', { board: 'b1', key: 'K-1', lane: 'lane-a', title: 'Keyed' }],
    ['batch', { board: 'b1', items: [{ tool: 'create_lane', args: { title: 'Batched' } }] }],
    ['add_value_card', { board: 'b1', lane: 'lane-a', title: 'Value' }],
  ];
  const CANVAS_WRITES: [string, Record<string, unknown>][] = [
    ['set_area', { title: 'New' }],
    ['move_area', { area: 'Payments', x: 0, y: 0 }],
    ['remove_area', { area: 'Payments' }],
  ];

  beforeEach(async () => {
    for (const [id, title] of [
      ['c1', 'One'],
      ['c2', 'Two'],
    ] as const) {
      await store.apply('b1', { type: 'card.create', card: { id, laneId: 'lane-a', title } }, asPerson);
    }
    await store.canvases.apply(
      'default',
      { type: 'area.add', area: { id: 'pay', title: 'Payments', x: 0, y: 4000, width: 480, height: 320 } },
      asPerson,
    );
  });

  test('every tool answers an account with no role (disabled) as missing', async () => {
    // Everyone signed in reads everything (R16); only a disabled account has no role, and the guard is asked even when
    // sign-in would have refused it first.
    const signedIn = await tokenOf('u-stranger');
    const stranger: Principal = { ...signedIn, user: { ...signedIn.user, disabled: true } };
    const before = versions();
    const board = 'board "b1" not found';
    const canvas = 'canvas "default" not found';
    const cases: [string, Record<string, unknown>, string][] = [
      ['get_board', { board: 'b1' }, board],
      ['get_changes', { board: 'b1' }, board],
      ['get_card_history', { board: 'b1', card: 'c1' }, board],
      ['list_people', { board: 'b1' }, board],
      ...BOARD_WRITES.map(([name, args]): [string, Record<string, unknown>, string] => [name, args, board]),
      ['place_board', { board: 'b1' }, board],
      ['set_board_access', { board: 'b1', change: { editing: 'named' } }, board],
      ['set_canvas_admin', { user: 'p-dylan', admin: true }, canvas],
      ['list_boards', { canvas: 'default' }, canvas],
      ['get_canvas', {}, canvas],
      ...CANVAS_WRITES.map(([name, args]): [string, Record<string, unknown>, string] => [name, args, canvas]),
      ['list_views', {}, canvas],
      ['save_view', { name: 'V', scope: 'personal', target: viewport }, canvas],
      ['save_view', { name: 'V', scope: { kind: 'board', boardId: 'b1' }, target: viewport }, canvas],
      ['remove_view', { view: 'v', scope: 'personal' }, canvas],
      ['remove_view', { view: 'v', scope: { kind: 'canvas' } }, canvas],
      ['list_links', {}, canvas],
      ['add_link', { from: { board: 'b1', card: 'c1' }, to: { board: 'b2', card: 'c2' }, type: 'blocks' }, board],
      ['decide_link', { link: 'k', decision: 'approve' }, canvas],
      ['remove_link', { link: 'k' }, canvas],
      ['reverse_link', { link: 'k' }, canvas],
      ['retype_link', { link: 'k', type: 'blocks' }, canvas],
      ['clone_card', { board: 'b1', lane: 'l', of: { board: 'b2', card: 'c2' } }, board],
      ['move_card_to_board', { board: 'b1', card: 'c1', to_board: 'b2', lane: 'l' }, board],
      ['remove_clone', { board: 'b1', clone: 'k' }, board],
      ['create_story_map', { main_board: 'b1' }, board],
      ['add_story_column', { board: 'b1', name: 'Col', lane: 'lane-a' }, board],
      ['place_story', { board: 'b1', column: 'col', title: 'S' }, board],
      ['set_slice', { board: 'b1', slice: 1 }, board],
      ['release_slice', { board: 'b1' }, board],
      ['create_brainstorm', { canvas: 'default', title: 'Ideas' }, canvas],
      ['propose_theme', { board: 'b1', title: 'T', description: '', card_ids: [] }, board],
      ['withdraw_proposal', { board: 'b1', proposal: 'p' }, board],
      ['close_session', { board: 'b1' }, board],
      ['set_widget', { board: 'b1', lane: 'lane-a', kind: 'statusCounts' }, board],
      ['remove_widget', { board: 'b1', widget: 'w' }, board],
      ['get_burnup', { board: 'b1', value_card: 'v' }, board],
      ['get_burndown', { board: 'b1', value_card: 'v' }, board],
      ['get_tracker_connection', { board: 'b1' }, board],
      ['render_board', { board: 'b1' }, board],
      ['set_tracker_connection', { board: 'b1', provider: 'github', target: 'a/b', secret: 's' }, board],
      ['remove_tracker_connection', { board: 'b1' }, board],
      ['sync_tracker_now', { board: 'b1' }, board],
      ['import_issues', { board: 'b1' }, board],
      ['export_cards', { board: 'b1', cards: ['c1'] }, board],
      ['import_document', { board: 'b1', markdown: '' }, board],
      ['import_document', { canvas: 'default', title: 'Plan', markdown: '' }, canvas],
      [
        'apply_command',
        { board: 'b1', command: { type: 'lane.update', laneId: 'lane-a', patch: { height: 600 } } },
        board,
      ],
      ['apply_canvas_command', { canvas: 'default', command: { type: 'canvas.update', patch: { name: 'X' } } }, canvas],
      ['delete_board', { board: 'b1' }, board],
      ['restore_board', { board: 'b1' }, board],
    ];
    // Templates and create_board are the organisation's, not a board's: they answer by their own rules (mcp.templates.test.ts).
    const named = new Set(cases.map(([name]) => name));
    // search_icons reads no board or canvas: it answers anyone signed in.
    expect(TOOLS.map((t) => t.name).filter((n) => !named.has(n as string))).toEqual([
      'list_canvases',
      'search_icons',
      'list_templates',
      'get_template',
      'save_template',
      'remove_template',
      'create_board',
    ]);
    for (const [name, args, message] of cases) {
      const res = await callAs(stranger, name, { ...self, ...args });
      expect(res.result?.isError, name).toBe(true);
      expect(textOf(res), name).toBe(message);
    }
    // Exactly what a board or canvas that doesn't exist answers.
    expect(textOf(await callAs(stranger, 'get_board', { board: 'nope' }))).toBe('board "nope" not found');
    expect(textOf(await callAs(stranger, 'get_canvas', { canvas: 'nope' }))).toBe('canvas "nope" not found');
    expect(JSON.parse(textOf(await callAs(stranger, 'list_canvases', {})))).toEqual([]);
    expect(JSON.parse(textOf(await callAs(stranger, 'list_boards', {})))).toEqual([]);
    expect(textOf(await callAs(stranger, 'search_icons', { query: 'store', pack: 'mdi', limit: 1 }))).toContain(
      'mdi:store',
    );
    expect(versions()).toEqual(before);
    expect(store.get('b1').people.map((p) => p.id)).toEqual(['p-dylan']);
  });

  test('list_canvases and list_boards show every canvas and board to anyone signed in (R16)', async () => {
    await store.canvases.create('ops', 'Ops', '', asPerson);
    await store.canvases.createBoard('ops', 'b2', 'Ops board', asPerson);
    const viewer = await tokenOf('u-viewer', 'viewer');
    const ids = (r: Awaited<ReturnType<typeof call>>) => (JSON.parse(textOf(r)) as { id: string }[]).map((x) => x.id);
    expect(ids(await callAs(viewer, 'list_canvases', {}))).toEqual(['default', 'ops']);
    expect(ids(await callAs(viewer, 'list_boards', {}))).toEqual(['b1', 'b2']);
    expect(ids(await callAs(viewer, 'list_boards', { canvas: 'default' }))).toEqual(['b1']);
    expect(ids(await callAs(viewer, 'list_boards', { canvas: 'ops' }))).toEqual(['b2']);
    const root = await tokenOf('u-root', 'superadmin');
    expect(ids(await callAs(root, 'list_canvases', {}))).toEqual(['default', 'ops']);
    expect(ids(await callAs(root, 'list_boards', {}))).toEqual(['b1', 'b2']);
    expect(textOf(await callAs(root, 'list_boards', { canvas: 'nope' }))).toBe('canvas "nope" not found');
  });

  test("a viewer's write tools say they can't change the board", async () => {
    const viewer = await tokenOf('u-viewer', 'viewer');
    for (const name of ['get_board', 'get_changes', 'list_people']) {
      expect((await callAs(viewer, name, { board: 'b1' })).result?.isError, name).toBeUndefined();
    }
    for (const name of ['get_canvas', 'list_views']) {
      expect((await callAs(viewer, name, {})).result?.isError, name).toBeUndefined();
    }
    const before = versions();
    for (const [name, args] of BOARD_WRITES) {
      const res = await callAs(viewer, name, { ...self, ...args });
      expect(res.result?.isError, name).toBe(true);
      expect(textOf(res), name).toBe('you can read board "b1" but not change it: viewer accounts change nothing');
    }
    // Refused before the arguments are read further.
    expect(textOf(await callAs(viewer, 'create_card', { board: 'b1' }))).toContain('viewer accounts change nothing');
    // Every other action says the same reason in its own sentence (Ruling T4-b).
    const other: [string, Record<string, unknown>, string][] = [
      ['create_story_map', { main_board: 'b1' }, "you can't create boards: viewer accounts change nothing"],
      [
        'place_board',
        { board: 'b1', area: 'Payments' },
        'you can\'t manage board "b1": viewer accounts change nothing',
      ],
      [
        'set_board_access',
        { board: 'b1', change: { editing: 'named' } },
        'you can\'t manage board "b1": viewer accounts change nothing',
      ],
      ['set_area', { title: 'New' }, 'you can\'t manage canvas "default": viewer accounts change nothing'],
    ];
    for (const [name, args, message] of other) {
      expect(textOf(await callAs(viewer, name, { ...self, ...args })), name).toBe(message);
    }
    expect(versions()).toEqual(before);
    expect(store.get('b1').people.map((p) => p.id)).toEqual(['p-dylan']);
  });

  test('a member refused on a restricted board still hears it is restricted to named editors', async () => {
    await store.apply('b1', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    const member = await tokenOf('u-member', 'editor');
    const res = await callAs(member, 'create_card', { ...self, board: 'b1', lane: 'lane-a', title: 'No' });
    expect(textOf(res)).toBe('you can read board "b1" but not change it: it is restricted to named editors');
  });

  test("the own-sticky rule never reaches an agent: a board viewer's token can't add a sticky (call 7)", async () => {
    await store.create('ideas', 'Ideas', { type: 'brainstorm', admin: 'p-dylan' });
    await store.apply('ideas', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    const member = await tokenOf('u-member', 'editor');
    for (const initiative of ['request', 'self']) {
      const args = { agent_id: 'claude-1', initiative, board: 'ideas', lane: 'ideas', title: 'Idea' };
      const res = await callAs(member, 'create_card', args);
      expect(res.result?.isError).toBe(true);
      expect(textOf(res)).toBe('you can read board "ideas" but not change it: it is restricted to named editors');
    }
    expect(store.get('ideas').cards).toEqual([]);
    expect(store.get('ideas').people.map((p) => p.id)).not.toContain('u-member');
  });

  describe('brainstorm tools', () => {
    const stickies = async (board: string) => {
      const ids: string[] = [];
      for (const title of ['One', 'Two']) {
        const res = await call('create_card', { ...agent, board, lane: 'ideas', title });
        ids.push((JSON.parse(textOf(res)) as { card: { id: string } }).card.id);
      }
      return ids;
    };

    test('propose_theme gathers and get_board lists the proposal', async () => {
      const made = JSON.parse(textOf(await call('create_brainstorm', { ...agent, title: 'Q4 Ideas' }))) as {
        board: string;
      };
      expect(made.board).toBe('q4-ideas');
      const [s1, s2] = await stickies('q4-ideas');
      const res = await call('propose_theme', {
        ...agent,
        board: 'q4-ideas',
        title: 'Speed',
        description: 'Both are about speed',
        card_ids: [s1, s2],
      });
      expect(res.result?.isError).toBeUndefined();
      const out = JSON.parse(textOf(res)) as { proposal: { id: string; cardIds: string[] } };
      expect(out.proposal.cardIds).toEqual([s1, s2]);
      for (const compact of [false, true]) {
        const got = JSON.parse(textOf(await call('get_board', { board: 'q4-ideas', compact }))) as {
          brainstorm: {
            stickies: { id: string; author: string }[];
            proposals: { id: string; title: string }[];
            themes: unknown[];
          };
        };
        expect(got.brainstorm.proposals.map((p) => [p.id, p.title])).toEqual([[out.proposal.id, 'Speed']]);
        expect(got.brainstorm.stickies.map((s) => s.id)).toEqual([s1, s2]);
        expect(got.brainstorm.themes).toEqual([]);
      }
      const gone = await call('withdraw_proposal', { ...agent, board: 'q4-ideas', proposal: out.proposal.id });
      expect(JSON.parse(textOf(gone)).withdrawn).toBe(out.proposal.id);
      expect(store.get('q4-ideas').brainstorm?.proposals).toEqual([]);
      // A board that is not a brainstorm board has no such section.
      expect(textOf(await call('get_board', { board: 'b1' }))).not.toContain('"brainstorm"');
    });

    test('there is no tool to accept, reject or break open', () => {
      const names = TOOLS.map((t) => t.name as string);
      expect(names.filter((n) => /accept|reject|break|regather/.test(n))).toEqual([]);
    });

    test("propose_theme with Carol's token is denied naming editor", async () => {
      await call('create_brainstorm', { ...agent, title: 'Ideas' });
      const [s1, s2] = await stickies('ideas');
      await store.apply('ideas', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
      const carol = await tokenOf('u-carol', 'editor');
      const res = await callAs(carol, 'propose_theme', {
        ...agent,
        board: 'ideas',
        title: 'T',
        description: '',
        card_ids: [s1, s2],
      });
      expect(res.result?.isError).toBe(true);
      expect(textOf(res)).toMatch(/editor/);
      expect(store.get('ideas').brainstorm?.proposals).toEqual([]);
    });

    test("create_brainstorm makes the token's owner its board admin", async () => {
      const editor = await tokenOf('u-editor', 'editor');
      const res = await callAs(editor, 'create_brainstorm', { ...agent, title: 'Retro' });
      expect(res.result?.isError).toBeUndefined();
      const board = store.get('retro');
      expect(board.type).toBe('brainstorm');
      expect(board.access?.admins).toEqual(['u-editor']);
    });
  });

  test('a refusal in the queue turn still names the role', async () => {
    const editor = await tokenOf('u-editor', 'editor');
    const apply = store.apply.bind(store);
    // Demoted while the write waits: right after the roster join, before the card's own turn, the board is restricted
    // to its named editors.
    vi.spyOn(store, 'apply').mockImplementation(async (...args) => {
      const applied = await apply(...args);
      if (args[1].type === 'config.update') {
        await apply('b1', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
      }
      return applied;
    });
    const res = await callAs(editor, 'create_card', { ...self, board: 'b1', lane: 'lane-a', title: 'Late' });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toBe('you can read board "b1" but not change it: it is restricted to named editors');
    expect(store.get('b1').cards.map((c) => c.title)).toEqual(['One', 'Two']);
  });

  test("a member's place_board says a board admin is needed", async () => {
    const editor = await tokenOf('u-editor', 'editor');
    expect(
      (await callAs(editor, 'create_card', { ...self, board: 'b1', lane: 'lane-a', title: 'Mine' })).result?.isError,
    ).toBeUndefined();
    const before = versions();
    const refused = await callAs(editor, 'place_board', { ...self, board: 'b1', area: 'Payments' });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toBe('that needs a board admin of "b1"');
    expect(versions()).toEqual(before);
    // A board admin's agent may place their own board.
    const admin = await tokenOf('u-admin', 'admin');
    const placed = await callAs(admin, 'place_board', { ...self, board: 'b1', area: 'Payments' });
    expect(placed.result?.isError).toBeUndefined();
    expect(store.canvases.get('default').placements.b1?.areaId).toBe('pay');
    expect(store.canvases.changes('default').at(-1)?.principal).toBe('u-admin');
  });

  test("areas need a canvas admin; a board admin isn't one", async () => {
    const admin = await tokenOf('u-admin', 'admin');
    const before = versions();
    for (const [name, args] of CANVAS_WRITES) {
      const res = await callAs(admin, name, { ...self, ...args });
      expect(res.result?.isError, name).toBe(true);
      expect(textOf(res), name).toBe('that needs a canvas admin of "default"');
    }
    expect(versions()).toEqual(before);
  });

  test('set_board_access is the board admin’s, one change per call (R11, R12)', async () => {
    await store.create('network-fleet', 'Network and fleet');
    const bob = await tokenOf('u-bob');
    const carol = await tokenOf('u-carol');
    await tokenOf('u-frank');
    await tokenOf('u-vic', 'viewer');
    await store.apply('network-fleet', { type: 'board.addAdmin', userId: 'u-bob' }, MIGRATION_ACTOR);
    const access = (who: Principal, change: unknown) =>
      callAs(who, 'set_board_access', { ...self, board: 'network-fleet', change });
    const before = store.get('network-fleet').version;
    const refused = await access(carol, { add_editor: 'u-carol' });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toBe('that needs a board admin of "network-fleet"');
    expect(store.get('network-fleet').version).toBe(before);

    const ok = async (change: unknown) => {
      const res = await access(bob, change);
      expect(res.result?.isError, textOf(res)).toBeUndefined();
      return JSON.parse(textOf(res)) as { board: string; access: unknown };
    };
    expect(await ok({ editing: 'named' })).toEqual({
      board: 'network-fleet',
      access: { admins: ['u-bob'], editors: [], editing: 'named' },
    });
    // By id or by e-mail.
    await ok({ add_editor: 'u-carol' });
    expect((await ok({ add_admin: 'u-frank@example.com' })).access).toEqual({
      admins: ['u-bob', 'u-frank'],
      editors: ['u-carol'],
      editing: 'named',
    });
    await ok({ remove_admin: 'u-frank' });
    expect(textOf(await access(bob, { remove_admin: 'u-bob' }))).toBe('a board keeps at least one board admin');
    expect(textOf(await access(bob, { add_editor: 'u-nobody' }))).toBe('no user "u-nobody"');
    expect(textOf(await access(bob, { add_admin: 'u-vic' }))).toBe("a viewer can't be a board admin");
    for (const bad of [{}, { add_admin: 'u-frank', editing: 'named' }, { editing: 'some' }, { promote: 'u-frank' }]) {
      const res = await access(bob, bad);
      expect(res.result?.isError, JSON.stringify(bad)).toBe(true);
      expect(textOf(res)).toMatch(/^change must be one of/);
    }
    expect(store.changes('network-fleet').at(-1)).toMatchObject({
      command: { type: 'board.removeAdmin', userId: 'u-frank' },
      actor: { kind: 'agent', agentId: 'claude-1', initiative: 'self' },
      principal: 'u-bob',
    });
  });

  test('set_canvas_admin is the canvas admin’s, and list_people lists every account', async () => {
    const dana = await tokenOf('u-dana');
    const frank = await tokenOf('u-frank');
    await store.canvases.apply('default', { type: 'canvas.addAdmin', userId: 'u-dana' }, MIGRATION_ACTOR);
    const refused = await callAs(frank, 'set_canvas_admin', { ...self, user: 'u-frank', admin: true });
    expect(textOf(refused)).toBe('that needs a canvas admin of "default"');
    const made = await callAs(dana, 'set_canvas_admin', { ...self, user: 'u-frank', admin: true });
    expect(made.result?.isError, textOf(made)).toBeUndefined();
    expect(store.canvases.get('default').admins).toEqual(['p-dylan', 'u-dana', 'u-frank']);
    const removed = await callAs(frank, 'set_canvas_admin', { ...self, user: 'u-dana', admin: false });
    expect(JSON.parse(textOf(removed))).toEqual({ canvas: 'default', admins: ['p-dylan', 'u-frank'] });
    const people = JSON.parse(textOf(await callAs(frank, 'list_people', {}))) as { people: { id: string }[] };
    expect(people.people.map((p) => p.id).sort()).toEqual(['p-dylan', 'u-dana', 'u-frank']);
    expect(people.people.find((p) => p.id === 'u-frank')).toEqual({
      id: 'u-frank',
      name: 'u-frank',
      email: 'u-frank@example.com',
      kind: 'member',
      disabled: false,
    });
  });

  test('a orgAdmin token may do everything', async () => {
    await store.canvases.create('ops', 'Ops', '', asPerson);
    await store.canvases.createBoard('ops', 'b2', 'Ops board', asPerson);
    const root = await tokenOf('u-root', 'superadmin');
    await tokenOf('u-ann');
    const ok = async (name: string, args: Record<string, unknown>) => {
      const res = await callAs(root, name, { ...self, ...args });
      expect(res.result?.isError, `${name}: ${textOf(res)}`).toBeUndefined();
    };
    for (const [name, args] of BOARD_WRITES.filter(
      ([n]) => n !== 'remove_relation' && n !== 'reverse_relation' && n !== 'retype_relation',
    ))
      await ok(name, args);
    await ok('get_board', { board: 'b2' });
    await ok('get_canvas', { canvas: 'ops' });
    await ok('set_area', { title: 'New' });
    await ok('move_area', { area: 'Payments', x: 0, y: 6000 });
    await ok('place_board', { board: 'b1', area: 'Payments' });
    await ok('remove_area', { area: 'Payments' });
    expect(store.canvases.changes('default').at(-1)).toMatchObject({
      actor: { kind: 'agent', agentId: 'claude-1', initiative: 'self' },
      principal: 'u-root',
    });
  });

  describe('views', () => {
    const SCOPES = {
      board: { kind: 'board', boardId: 'b1' },
      area: { kind: 'area', areaId: 'pay' },
      canvas: { kind: 'canvas' },
    } as const;
    type Listed = { id: string; name: string; scope: unknown; available: boolean; reason?: string };
    const listOf = async (who: Principal) => JSON.parse(textOf(await callAs(who, 'list_views', {}))) as Listed[];
    const save = (who: Principal, scope: unknown, more: Record<string, unknown> = {}) =>
      callAs(who, 'save_view', { ...self, name: 'View', scope, target: viewport, ...more });
    const savedId = (r: Awaited<ReturnType<typeof call>>) => {
      expect(r.result?.isError, textOf(r)).toBeUndefined();
      return (JSON.parse(textOf(r)) as { view: { id: string } }).view.id;
    };

    test('save_view refuses a filter string longer than 255 characters', async () => {
      const viewer = await tokenOf('u-viewer', 'viewer');
      const state = { ...normalizeFilter({}), ownerIds: ['a'.repeat(256)] };
      const r = await save(viewer, 'personal', { filter: { board: { boardId: 'b1', state } } });
      expect(r.result?.isError).toBe(true);
      expect(textOf(r)).toContain('255');
    });

    test('the view tools per role', async () => {
      const viewer = await tokenOf('u-viewer', 'viewer');
      const editor = await tokenOf('u-editor', 'editor');
      const admin = await tokenOf('u-admin', 'admin');
      const root = await tokenOf('u-root', 'superadmin');
      for (const who of [viewer, editor, admin, root]) savedId(await save(who, 'personal'));

      const before = store.canvases.get('default').version;
      const boardAdmin = 'that needs a board admin of "b1"';
      const canvasAdmin = 'that needs a canvas admin of "default"';
      const refused: [Principal, unknown, string][] = [
        [viewer, SCOPES.board, 'you can\'t manage board "b1": viewer accounts change nothing'],
        [viewer, SCOPES.area, 'you can\'t manage canvas "default": viewer accounts change nothing'],
        [viewer, SCOPES.canvas, 'you can\'t manage canvas "default": viewer accounts change nothing'],
        [editor, SCOPES.board, boardAdmin],
        [admin, SCOPES.area, canvasAdmin],
        [admin, SCOPES.canvas, canvasAdmin],
        // A malformed scope fails closed.
        [admin, { kind: 'nope' }, canvasAdmin],
      ];
      for (const [who, scope, message] of refused) {
        const res = await save(who, scope);
        expect(res.result?.isError, message).toBe(true);
        expect(textOf(res)).toBe(message);
      }
      expect(store.canvases.get('default').version).toBe(before);

      const byAdmin = savedId(await save(admin, SCOPES.board, { name: 'Board view' }));
      // The cluster scope went with groups.
      const legacy = await save(root, { kind: 'cluster' });
      expect(legacy.result?.isError).toBe(true);
      expect(textOf(legacy)).toContain('view scope: kind must be canvas, area or board');
      const byRoot: Record<string, string> = {};
      for (const [kind, scope] of Object.entries(SCOPES)) byRoot[kind] = savedId(await save(root, scope));

      // Changing and removing need what the view's scope needs, whoever made it.
      const rename = (who: Principal, view: string, scope: unknown) =>
        callAs(who, 'save_view', { ...self, view, scope, name: 'Renamed' });
      const remove = (who: Principal, view: string, scope: unknown) =>
        callAs(who, 'remove_view', { ...self, view, scope });
      expect(textOf(await rename(viewer, byAdmin, SCOPES.board))).toBe(refused[0]![2]);
      expect(textOf(await remove(editor, byAdmin, SCOPES.board))).toBe(boardAdmin);
      expect(textOf(await rename(admin, byRoot.area!, SCOPES.area))).toBe(canvasAdmin);
      expect(textOf(await remove(admin, byRoot.canvas!, SCOPES.canvas))).toBe(canvasAdmin);
      expect((await rename(admin, byRoot.board!, SCOPES.board)).result?.isError).toBeUndefined();
      expect((await remove(root, byAdmin, SCOPES.board)).result?.isError).toBeUndefined();

      const views = store.canvases.get('default').views;
      expect(views.map((v) => [v.name, v.scope.kind])).toEqual([
        ['Renamed', 'board'],
        ['View', 'area'],
        ['View', 'canvas'],
      ]);
      expect(store.canvases.changes('default').at(-1)).toMatchObject({
        command: { type: 'view.remove', viewId: byAdmin },
        actor: { kind: 'agent', agentId: 'claude-1', initiative: 'self' },
        principal: 'u-root',
      });
      expect(views.find((v) => v.id === byRoot.board)?.createdBy.by).toMatchObject({ kind: 'agent' });
    });

    test("list_views shows shared views and only the token owner's personal ones", async () => {
      const ann = await tokenOf('u-ann', 'viewer');
      const bob = await tokenOf('u-bob', 'viewer');
      const root = await tokenOf('u-root', 'superadmin');
      const annView = savedId(await save(ann, 'personal', { name: "Ann's" }));
      savedId(await save(bob, 'personal', { name: "Bob's" }));
      const shared = savedId(await save(root, SCOPES.canvas, { name: 'Shared' }));

      expect(await listOf(ann)).toEqual([
        expect.objectContaining({ id: shared, name: 'Shared', scope: { kind: 'canvas' }, available: true }),
        expect.objectContaining({ id: annView, name: "Ann's", scope: 'personal', available: true }),
      ]);
      expect((await listOf(ann)).every((v) => !('reason' in v) && !('ownerId' in v))).toBe(true);
      expect((await listOf(bob)).map((v) => v.name)).toEqual(['Shared', "Bob's"]);

      // Another person's view id is a view Bob doesn't have.
      const missing = `view "${annView}" not found`;
      expect(textOf(await callAs(bob, 'save_view', { ...self, view: annView, scope: 'personal', name: 'Mine' }))).toBe(
        missing,
      );
      expect(textOf(await callAs(bob, 'remove_view', { ...self, view: annView, scope: 'personal' }))).toBe(missing);
      expect((await store.accounts.listViews('u-ann', 'default')).map((v) => v.name)).toEqual(["Ann's"]);
      // An owner sent along is never used.
      const sneaky = savedId(await save(bob, 'personal', { name: 'Sneaky', owner: 'u-ann', ownerId: 'u-ann' }));
      expect((await store.accounts.listViews('u-bob', 'default')).map((v) => v.id)).toContain(sneaky);
      expect((await store.accounts.listViews('u-ann', 'default')).map((v) => v.id)).toEqual([annView]);
    });

    test("list_views reports a view whose board isn't on the canvas as unavailable; only a canvas admin removes it", async () => {
      // No flow moves or deletes a board, so the view comes from a stored entry and the store is reopened on it.
      const doc = store.canvases.get('default');
      const view = {
        id: 'gone-view',
        name: 'Gone',
        target: { kind: 'viewport', x: 0, y: 0, zoom: 1 },
        filter: null,
        scope: { kind: 'board', boardId: 'gone' },
        createdBy: { by: MIGRATION_ACTOR, at: '2026-11-07T09:00:00.000Z' },
      } as const;
      await backend.commitCanvas(
        'default',
        {
          seq: store.canvases.changes('default').length + 1,
          at: '2026-11-07T09:00:00.000Z',
          actor: MIGRATION_ACTOR,
          command: { type: 'view.add', view },
          inverse: null,
        },
        { ...doc, version: doc.version + 1, views: [...doc.views, view] },
      );
      await store.close();
      backend = new FileBackend(dir);
      store = await BoardStore.open(backend);
      handler = createMcpHandler(store, { baseUrl: BASE, authorize: createAuthorize(store), auth: tokenAuth });

      const viewer = await tokenOf('u-viewer', 'viewer');
      const admin = await tokenOf('u-admin', 'admin');
      const root = await tokenOf('u-root', 'superadmin');
      savedId(
        await save(viewer, 'personal', {
          name: 'Lane gone',
          target: { kind: 'lane', boardId: 'b1', laneId: 'lane-a' },
        }),
      );
      expect(await listOf(viewer)).toEqual([
        expect.objectContaining({ id: 'gone-view', available: false, reason: 'board' }),
        expect.objectContaining({ name: 'Lane gone', available: true }),
      ]);

      const remove = (who: Principal) => callAs(who, 'remove_view', { ...self, view: 'gone-view', scope: view.scope });
      expect(textOf(await remove(admin))).toBe('that needs a canvas admin of "default"');
      expect(store.canvases.get('default').views.map((v) => v.id)).toEqual(['gone-view']);
      expect((await remove(root)).result?.isError).toBeUndefined();
      expect(store.canvases.get('default').views).toEqual([]);
    });

    test('save_view with view updates it, remove_view removes it, both one view', async () => {
      const root = await tokenOf('u-root', 'superadmin');
      const a = savedId(await save(root, SCOPES.canvas, { name: 'A' }));
      const b = savedId(await save(root, SCOPES.canvas, { name: 'B' }));
      const seq = store.canvases.changes('default').length;
      const renamed = await callAs(root, 'save_view', { ...self, view: a, scope: SCOPES.canvas, name: ' A2 ' });
      expect(JSON.parse(textOf(renamed))).toMatchObject({ view: { id: a, name: 'A2', scope: { kind: 'canvas' } } });
      // The scope a view is in is never changed by naming another.
      expect(textOf(await callAs(root, 'save_view', { ...self, view: a, scope: SCOPES.board, name: 'X' }))).toBe(
        `view "${a}" belongs to another scope`,
      );
      expect(JSON.parse(textOf(await callAs(root, 'remove_view', { ...self, view: b, scope: SCOPES.canvas })))).toEqual(
        { removed: b },
      );
      expect(store.canvases.get('default').views.map((v) => [v.id, v.name])).toEqual([[a, 'A2']]);
      expect(
        store.canvases
          .changes('default')
          .slice(seq)
          .map((e) => e.command.type),
      ).toEqual(['view.update', 'view.remove']);

      const p = savedId(await save(root, 'personal', { name: 'P' }));
      const q = savedId(await save(root, 'personal', { name: 'Q' }));
      const zoomed = { kind: 'viewport', x: 10, y: 20, zoom: 0.5 };
      expect(
        JSON.parse(textOf(await callAs(root, 'save_view', { ...self, view: p, scope: 'personal', target: zoomed }))),
      ).toMatchObject({ view: { id: p, name: 'P', scope: 'personal', target: zoomed } });
      await callAs(root, 'remove_view', { ...self, view: q, scope: 'personal' });
      expect((await store.accounts.listViews('u-root', 'default')).map((v) => [v.id, v.target])).toEqual([[p, zoomed]]);
    });
  });
});

describe('MCP with a board type', () => {
  let stripDir: string;
  let stripStore: BoardStore;
  let stripHandler: ReturnType<typeof createMcpHandler>;
  let stripMe: Principal;

  beforeEach(async () => {
    stripDir = await mkdtemp(join(tmpdir(), 'sab-mcp-strip-'));
    stripStore = await BoardStore.open(new FileBackend(stripDir), { boardTypes: stripRegistry });
    await stripStore.create('b1', 'Board');
    await stripStore.create('strip', 'Strip', { type: 'test-strip' });
    await stripStore.apply(
      'strip',
      { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
      asPerson,
    );
    await stripStore.apply('strip', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane' } }, asPerson);
    for (const id of ['a', 'b'])
      await stripStore.apply('strip', { type: 'card.create', card: { id, laneId: 'lane-a', title: id } }, asPerson);
    await stripStore.accounts.putUser(testUser('p-dylan', { name: 'Dylan' }));
    await giveRole(stripStore, 'p-dylan', 'superadmin');
    stripMe = { user: (await stripStore.accounts.getUser('p-dylan'))!, via: 'token', tokenId: 't-me' };
    const authorize = createAuthorize(stripStore);
    const hub = new LiveHub(stripStore, {
      guards: createGuards({ port: 4020 }),
      authorize,
      auth: testAuth(stripStore),
    });
    stripHandler = createMcpHandler(stripStore, {
      baseUrl: BASE,
      live: hub,
      authorize,
      auth: { authenticateToken: async () => stripMe },
    });
  });
  afterEach(async () => {
    await stripStore.close();
    await rm(stripDir, { recursive: true, force: true });
  });

  const callStrip = async (name: string, args: Record<string, unknown>) => {
    const res = await stripHandler(
      new Request(`${BASE}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: '127.0.0.1:4020' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }),
      stripMe,
    );
    return (await res.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
  };

  test('MCP add_relation on a strip board is refused', async () => {
    const res = await callStrip('add_relation', { ...agent, board: 'strip', type: 'Blocks', from: 'a', to: 'b' });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain('board "strip" is a "test-strip" board, which does not allow "relation.add"');
    expect(stripStore.get('strip').relations).toEqual([]);
  });

  test("list_boards shows each board's type", async () => {
    const boards = JSON.parse(textOf(await callStrip('list_boards', {}))) as { id: string; type: string }[];
    expect(boards.map((b) => [b.id, b.type]).sort()).toEqual([
      ['b1', 'main'],
      ['strip', 'test-strip'],
    ]);
  });
});
