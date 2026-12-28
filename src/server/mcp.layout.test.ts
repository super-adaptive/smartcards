import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CARD_H } from '../shared/layout';
import { fittedLaneHeight } from '../shared/placement';
import type { Actor } from '../shared/types';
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
const M = MIGRATION_ACTOR;

let dir: string;
let store: BoardStore;
let call: (name: string, args: Record<string, unknown>) => Promise<Reply>;
let callAs: (who: Principal, name: string, args: Record<string, unknown>) => Promise<Reply>;
let viewer: Principal;
let id = 1;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-layout-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.canvases.create('cv', 'Canvas', '', M);
  await store.create('a', 'Roadmap', { canvasId: 'cv' });
  for (const [lid, title] of [
    ['w1', 'Wave 1'],
    ['w2', 'Wave 2'],
    ['w3', 'Wave 3'],
  ]) {
    await store.apply('a', { type: 'lane.create', lane: { id: lid!, title: title! } }, M);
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

/** The roadmap's trouble: Wave 1 1,220 high for two cards, Wave 2 with a card cut off, the content far too wide. */
async function untidy() {
  await store.apply('a', { type: 'card.create', card: { id: 'a1', laneId: 'w1', title: 'A1', x: 20, y: 20 } }, M);
  await store.apply('a', { type: 'card.create', card: { id: 'a2', laneId: 'w1', title: 'A2', x: 20, y: 170 } }, M);
  await store.apply('a', { type: 'lane.update', laneId: 'w1', patch: { height: 1220 } }, M);
  // The card's write grows Wave 2 (#46); shrinking the lane afterwards cuts it off.
  await store.apply('a', { type: 'card.create', card: { id: 'b1', laneId: 'w2', title: 'B1', x: 240, y: 400 } }, M);
  await store.apply('a', { type: 'lane.update', laneId: 'w2', patch: { height: 160 } }, M);
  await store.apply('a', { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 3000 } } }, M);
}
const undo = async () => {
  const last = store.changes('a').at(-1)!;
  await store.apply('a', last.inverse!, last.actor as Actor, { undo: true });
};

describe('fit_board and tidy_lane (#49)', () => {
  test('are write tools', () => {
    for (const name of ['fit_board', 'tidy_lane']) {
      expect(TOOLS.map((t) => t.name)).toContain(name);
      expect(READ_TOOLS.has(name)).toBe(false);
    }
  });

  test('fit_board gives every lane exactly the height it needs, in one change; one undo restores it all', async () => {
    await untidy();
    const before = store.get('a');
    const out = jsonOf(await call('fit_board', { ...self, board: 'a' }));
    expect(out.applied).toBe(true);
    const board = store.get('a');
    for (const lane of board.lanes) expect(lane.height).toBe(fittedLaneHeight(board, lane.id));
    for (const c of board.cards) {
      expect(c.y + CARD_H).toBeLessThanOrEqual(board.lanes.find((l) => l.id === c.laneId)!.height);
    }
    expect(board.layout!.contentWidth).toBeLessThan(3000);
    expect(out.lanes.map((l: { lane: string }) => l.lane)).toEqual(['w1', 'w2', 'w3']);
    expect(store.changes('a').at(-1)!.command.type).toBe('batch');
    await undo();
    expect(store.get('a').lanes).toEqual(before.lanes);
    expect(store.get('a').layout).toEqual(before.layout);
    // A fitted board: nothing to do and nothing written.
    await call('fit_board', { ...self, board: 'a' });
    const version = store.get('a').version;
    expect(jsonOf(await call('fit_board', { ...self, board: 'a' }))).toMatchObject({ applied: false, lanes: [] });
    expect(store.get('a').version).toBe(version);
  });

  test('dry_run answers the plan and writes nothing', async () => {
    await untidy();
    const version = store.get('a').version;
    const out = jsonOf(await call('fit_board', { ...self, board: 'a', dry_run: true }));
    expect(out).toMatchObject({ applied: false, contentWidth: { from: 3000 } });
    expect(out.lanes).toContainEqual({ lane: 'w1', from: 1220, to: 170 + CARD_H + 20 });
    expect(store.get('a').version).toBe(version);
  });

  test('tidy_lane by dependency puts A, B, C top-down in a one-card-wide column', async () => {
    await store.apply('a', { type: 'zone.add', zone: { id: 'narrow', name: 'Narrow' } }, M);
    await store.apply('a', { type: 'zone.update', zoneId: 'narrow', patch: { width: 240 } }, M);
    // A column after it, or the last column would reach the content's right edge.
    await store.apply('a', { type: 'zone.add', zone: { id: 'rest', name: 'Rest' } }, M);
    for (const [cid, title, y] of [
      ['c', 'A first by title', 20],
      ['b', 'B', 170],
      ['a', 'C', 320],
    ] as const) {
      await store.apply(
        'a',
        { type: 'card.create', card: { id: cid, laneId: 'w3', zoneId: 'narrow', title, x: 20, y } },
        M,
      );
    }
    await store.apply('a', { type: 'relation.add', relation: { typeId: 'blocks', from: 'a', to: 'b' } }, M);
    await store.apply('a', { type: 'relation.add', relation: { typeId: 'blocks', from: 'b', to: 'c' } }, M);
    const out = jsonOf(await call('tidy_lane', { ...self, board: 'a', lane: 'Wave 3', sort: 'dependency' }));
    expect(out.applied).toBe(true);
    const byY = store
      .get('a')
      .cards.filter((c) => c.laneId === 'w3')
      .sort((p, q) => p.y - q.y)
      .map((c) => c.id);
    expect(byY).toEqual(['a', 'b', 'c']);
    expect(store.changes('a').at(-1)!.command.type).toBe('batch');
  });

  test('a story map and a viewer are refused', async () => {
    await store.create('m', 'Map', { canvasId: 'cv', type: 'story-map', mainBoardId: 'a' });
    const map = await call('fit_board', { ...self, board: 'm' });
    expect(textOf(map)).toBe('a story map keeps its cards in slots: fit_board and tidy_lane do not apply');
    const refused = await callAs(viewer, 'tidy_lane', { ...self, board: 'a', lane: 'Wave 1', dry_run: true });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toContain('viewer accounts change nothing');
  });
});
