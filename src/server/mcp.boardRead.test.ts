import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { layoutProblems } from '../shared/layout';
import type { Command } from '../shared/types';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the tool answered
const jsonOf = (r: Reply): any => JSON.parse(textOf(r));
const M = MIGRATION_ACTOR;

let dir: string;
let store: BoardStore;
let call: (args: Record<string, unknown>) => Promise<Reply>;
let id = 1;

/** The roadmap board of 2026-11-15: 7 lanes, 4 columns and 159 cards, each card in the column it stands in. */
async function roadmap() {
  await store.create('rm', 'Roadmap', { canvasId: 'cv' });
  const steps: Command[] = [];
  for (let l = 0; l < 7; l++) steps.push({ type: 'lane.create', lane: { id: `w${l}`, title: `Wave ${l}` } });
  await store.apply('rm', { type: 'batch', commands: steps }, M);
  for (const [i, name] of ['Now', 'Next', 'Later', 'Maybe'].entries()) {
    await store.apply('rm', { type: 'zone.add', zone: { id: `z${i}`, name } }, M);
  }
  await store.apply(
    'rm',
    { type: 'valueCard.add', laneId: 'w0', valueCard: { id: 'goal', title: 'Faster checkout' } },
    M,
  );
  const zones = store.get('rm').zones;
  const cards: Command[] = [];
  for (let n = 0; n < 159; n++) {
    const lane = n % 7;
    const zone = zones[n % 4]!;
    const row = Math.floor(n / 28);
    cards.push({
      type: 'card.create',
      card: {
        id: `c${n}`,
        laneId: `w${lane}`,
        zoneId: zone.id,
        title: `Item ${n} with a realistic title of some length`,
        description: 'A description that the layout view leaves out. '.repeat(4),
        x: zone.x + 20,
        y: 20 + row * 150,
        statusId: n % 3 === 0 ? 'done' : 'not-started',
        ...(lane === 0 && n % 2 === 0 && { valueCardIds: ['goal'] }),
      },
    });
  }
  await store.apply('rm', { type: 'batch', commands: cards }, M);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-read-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.canvases.create('cv', 'Canvas', '', M);
  await roadmap();
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  await giveRole(store, 'u-root', 'superadmin', 'cv');
  const root: Principal = { user: (await store.accounts.getUser('u-root'))!, via: 'token', tokenId: 't-root' };
  const handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => root },
  });
  call = async (args) =>
    (await (
      await handler(
        new Request(`${BASE}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: id++,
            method: 'tools/call',
            params: { name: 'get_board', arguments: { board: 'rm', ...args } },
          }),
        }),
        root,
      )
    ).json()) as Reply;
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('get_board views, filters and paging (#55)', () => {
  test('the layout view of 159 cards fits in 40 KB and has every lane height, column band and card place', async () => {
    const reply = await call({ view: 'layout' });
    expect(textOf(reply).length).toBeLessThan(40_000);
    const out = jsonOf(reply);
    const board = store.get('rm');
    expect(out.lanes).toEqual(
      board.lanes.map((l) => ({ id: l.id, title: l.title, height: l.height, cards: expect.any(Number) })),
    );
    expect(out.columns.map((c: { id: string }) => c.id)).toEqual(['z0', 'z1', 'z2', 'z3']);
    expect(out.cards).toHaveLength(159);
    expect(out.cards[0]).toEqual({ id: 'c0', lane: 'w0', column: 'z0', x: 20, y: 20, title: board.cards[0]!.title });
    expect(out.layout).toMatchObject({ contentWidth: expect.any(Number), minContentWidth: expect.any(Number) });
    expect(out.total).toBe(159);
    expect(out.problems).toEqual([]);
  });

  test('problems are the board layout problems, a cut-off card among them', async () => {
    await store.apply('rm', { type: 'lane.update', laneId: 'w1', patch: { height: 160 } }, M);
    const out = jsonOf(await call({ view: 'layout', lane: 'Wave 2' }));
    expect(out.problems).toEqual(JSON.parse(JSON.stringify(layoutProblems(store.get('rm')))));
    expect(out.problems.some((p: { kind: string; laneId: string }) => p.kind === 'cutOff' && p.laneId === 'w1')).toBe(
      true,
    );
  });

  test('each filter narrows the cards, alone and combined; an unknown name is refused', async () => {
    const ids = async (args: Record<string, unknown>) =>
      jsonOf(await call({ view: 'layout', limit: 1000, ...args })).cards.map((c: { id: string }) => c.id);
    const board = store.get('rm');
    const expected = (keep: (c: (typeof board.cards)[number]) => boolean) =>
      board.cards
        .filter(keep)
        .map((c) => c.id)
        .sort();
    expect((await ids({ lane: 'Wave 3' })).sort()).toEqual(expected((c) => c.laneId === 'w3'));
    expect((await ids({ column: 'Later' })).sort()).toEqual(expected((c) => c.zoneId === 'z2'));
    expect((await ids({ status: 'done' })).sort()).toEqual(expected((c) => c.statusId === 'done'));
    expect((await ids({ value_card: 'Faster checkout' })).sort()).toEqual(
      expected((c) => (c.valueCardIds ?? []).includes('goal')),
    );
    expect((await ids({ lane: 'w0', column: 'Now', status: 'done' })).sort()).toEqual(
      expected((c) => c.laneId === 'w0' && c.zoneId === 'z0' && c.statusId === 'done'),
    );
    for (const [key, value] of [
      ['lane', 'Wave 99'],
      ['column', 'Never'],
      ['status', 'Gone'],
      ['type', 'Spike'],
      ['value_card', 'No goal'],
    ]) {
      const refused = await call({ [key!]: value });
      expect(refused.result?.isError, key).toBe(true);
      expect(textOf(refused)).toContain(value!);
    }
  });

  test('fields keeps exactly those keys; an unknown one is refused naming the allowed', async () => {
    const out = jsonOf(await call({ fields: ['id', 'status'], limit: 3 }));
    expect(out.cards).toEqual([
      { id: 'c0', status: 'done' },
      { id: 'c21', status: 'done' },
      { id: 'c14', status: 'not-started' },
    ]);
    const refused = await call({ fields: ['id', 'colour'] });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toMatch(/^unknown field "colour": use id, title, status, lane/);
  });

  test('paging gives every card exactly once', async () => {
    const first = jsonOf(await call({ view: 'layout', limit: 50 }));
    expect(first.cards).toHaveLength(50);
    expect(first).toMatchObject({ total: 159, next_offset: 50 });
    const seen: string[] = first.cards.map((c: { id: string }) => c.id);
    let next = first.next_offset;
    while (next !== undefined) {
      const page = jsonOf(await call({ view: 'layout', limit: 50, offset: next }));
      seen.push(...page.cards.map((c: { id: string }) => c.id));
      next = page.next_offset;
    }
    expect(seen).toHaveLength(159);
    expect(new Set(seen).size).toBe(159);
  });

  test('without the new options the answer is as before: the whole board, no total', async () => {
    const full = jsonOf(await call({}));
    expect(full.cards).toHaveLength(159);
    expect(full.total).toBeUndefined();
    expect(full.cards[0].description).toContain('A description');
    const compact = jsonOf(await call({ compact: true }));
    expect(compact.cards).toHaveLength(159);
    expect(compact.total).toBeUndefined();
  });
});
