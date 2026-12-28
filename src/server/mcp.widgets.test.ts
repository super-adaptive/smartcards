import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { READ_TOOLS, TOOLS } from './mcp/schema';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

const BASE = 'http://127.0.0.1:4020';
const self = { agent_id: 'claude-1', initiative: 'self' };
const root = { kind: 'agent', agentId: 'seed', initiative: 'self' } as const;

type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the tool answered
const jsonOf = (r: Reply): any => JSON.parse(textOf(r));

const PEOPLE = ['erin', 'root'] as const;
type Person = (typeof PEOPLE)[number];
const tokens = {} as Record<Person, Principal>;

let dir: string;
let store: BoardStore;
let handler: ReturnType<typeof createMcpHandler>;
let id = 1;

/** Erin is a viewer (she changes nothing); Root is an organisation admin. Board b1 has two lanes and goal v1. */
async function open() {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-widgets-'));
  store = await BoardStore.open(new FileBackend(dir));
  const at = '2026-11-10T09:00:00.000Z';
  for (const name of PEOPLE) {
    await store.accounts.putUser({
      id: `u-${name}`,
      issuer: 'https://login.example.com/t',
      subject: `sub-${name}`,
      email: null,
      name,
      role: 'viewer',
      disabled: false,
      createdAt: at,
      lastLoginAt: at,
    });
  }
  await giveRole(store, 'u-erin', 'viewer');
  await giveRole(store, 'u-root', 'superadmin');
  for (const name of PEOPLE) {
    tokens[name] = { user: (await store.accounts.getUser(`u-${name}`))!, via: 'token', tokenId: `t-${name}` };
  }
  handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => null },
  });
  await store.create('b1', 'Board');
  await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, root);
  await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } }, root);
  await store.apply('b1', { type: 'valueCard.add', laneId: 'lane-a', valueCard: { id: 'v1', title: 'Launch' } }, root);
}

const callAs = async (who: Person, name: string, args: Record<string, unknown>): Promise<Reply> => {
  const res = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
    }),
    tokens[who],
  );
  return (await res.json()) as Reply;
};
const ok = (r: Reply) => {
  expect(r.result?.isError, textOf(r)).toBeUndefined();
  return jsonOf(r);
};
const refused = (r: Reply) => {
  expect(r.result?.isError).toBe(true);
  return textOf(r);
};
const setWidget = (who: Person, args: Record<string, unknown>) =>
  callAs(who, 'set_widget', { ...self, board: 'b1', ...args });

beforeEach(open);
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('MCP lane widgets', () => {
  test('the widget tools are in the catalogue, get_burnup among the read tools', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(['set_widget', 'remove_widget', 'get_burnup']));
    expect(READ_TOOLS.has('get_burnup')).toBe(true);
  });

  test('set_widget adds, edits and moves in one change; remove_widget removes', async () => {
    const added = ok(await setWidget('root', { lane: 'Lane A', kind: 'statusCounts' }));
    expect(added.widget).toMatchObject({ laneId: 'lane-a', kind: 'statusCounts' });
    const burn = ok(await setWidget('root', { lane: 'lane-a', kind: 'burnup', value_card: 'launch', index: 0 }));
    expect(burn.widget).toMatchObject({ kind: 'burnup', valueCardId: 'v1' });
    expect(store.get('b1').widgets!.map((w) => w.id)).toEqual([burn.widget.id, added.widget.id]);
    const before = store.get('b1').version;
    const edited = ok(await setWidget('root', { widget: burn.widget.id, weeks: 6, title: 'Go', lane: 'Lane B' }));
    expect(edited.widget).toMatchObject({ laneId: 'lane-b', weeks: 6, title: 'Go' });
    expect(store.get('b1').version).toBe(before + 1);
    ok(await callAs('root', 'remove_widget', { ...self, board: 'b1', widget: added.widget.id }));
    expect(store.get('b1').widgets!.map((w) => w.id)).toEqual([burn.widget.id]);
  });

  test('an unknown goal, a missing widget and a viewer are refused', async () => {
    expect(refused(await setWidget('root', { lane: 'lane-a', kind: 'burnup', value_card: 'nope' }))).toMatch(
      /value card "nope" not found/,
    );
    expect(refused(await setWidget('root', { widget: 'w9', title: 'x' }))).toMatch(/widget "w9" not found/);
    expect(refused(await setWidget('erin', { lane: 'lane-a', kind: 'statusCounts' }))).toMatch(/but not chang/);
    expect(store.get('b1').widgets).toBeUndefined();
  });

  test('get_burnup reads a goal by title, for a viewer too', async () => {
    for (const c of ['c1', 'c2', 'c3']) {
      await store.apply(
        'b1',
        { type: 'card.create', card: { id: c, laneId: 'lane-a', title: c, valueCardIds: ['v1'] } },
        root,
      );
    }
    await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, root);
    const r = ok(await callAs('erin', 'get_burnup', { board: 'b1', value_card: 'Launch', weeks: 2 }));
    expect(r).toMatchObject({ valueCardId: 'v1', scope: 3, done: 1, remaining: 2, weeks: 2, weekly: [1] });
    expect(r.estimate).not.toBeNull();
    await store.apply('b1', { type: 'card.create', card: { id: 'c4', laneId: 'lane-a', title: 'c4' } }, root);
    const lane = ok(await callAs('erin', 'get_burnup', { board: 'b1', lane: 'Lane A' }));
    expect(lane).toMatchObject({ valueCardId: null, laneId: 'lane-a', scope: 4, done: 1 });
    expect(refused(await callAs('erin', 'get_burnup', { board: 'b1' }))).toMatch(/lane or value_card/);
    expect(refused(await callAs('erin', 'get_burnup', { board: 'b1', lane: 'Lane A', value_card: 'v1' }))).toMatch(
      /lane or value_card/,
    );
  });

  test('get_burndown reads a goal or a lane as daily bars', async () => {
    expect(READ_TOOLS.has('get_burndown')).toBe(true);
    for (const c of ['c1', 'c2', 'c3']) {
      await store.apply(
        'b1',
        { type: 'card.create', card: { id: c, laneId: 'lane-a', title: c, valueCardIds: ['v1'] } },
        root,
      );
    }
    await store.apply('b1', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, root);
    const r = ok(await callAs('erin', 'get_burndown', { board: 'b1', value_card: 'Launch' }));
    expect(r).toMatchObject({ valueCardId: 'v1', laneId: 'lane-a', original: 3, remaining: 2, status: 'too-short' });
    expect(r.days).toHaveLength(1);
    const lane = ok(await callAs('erin', 'get_burndown', { board: 'b1', lane: 'Lane A' }));
    expect(lane).toMatchObject({ valueCardId: null, laneId: 'lane-a', original: 3 });
    expect(refused(await callAs('erin', 'get_burndown', { board: 'b1' }))).toMatch(/lane or value_card/);
  });

  test('a burn-up without value_card follows its lane; value_card null turns a goal burn-up into a lane one', async () => {
    const lane = ok(await setWidget('root', { lane: 'lane-a', kind: 'burnup' }));
    expect(lane.widget).toEqual({ id: lane.widget.id, laneId: 'lane-a', kind: 'burnup' });
    const goal = ok(await setWidget('root', { lane: 'lane-a', kind: 'burnup', value_card: 'v1' }));
    const cleared = ok(await setWidget('root', { widget: goal.widget.id, value_card: null }));
    expect(cleared.widget).toEqual({ id: goal.widget.id, laneId: 'lane-a', kind: 'burnup' });
  });
});
