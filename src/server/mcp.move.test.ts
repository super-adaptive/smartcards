import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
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
let id = 1;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-move-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.canvases.create('cv', 'Canvas', '', MIGRATION_ACTOR);
  for (const b of ['a', 'b']) {
    await store.create(b, `Board ${b}`, { canvasId: 'cv' });
    await store.apply(b, { type: 'lane.create', lane: { id: `l-${b}`, title: `Lane ${b}` } }, MIGRATION_ACTOR);
  }
  await store.apply('a', { type: 'card.create', card: { id: 'a1', laneId: 'l-a', title: 'Card a1' } }, MIGRATION_ACTOR);
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  await giveRole(store, 'u-root', 'superadmin');
  const root: Principal = { user: (await store.accounts.getUser('u-root'))!, via: 'token', tokenId: 't-root' };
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

describe('move_card_to_board', () => {
  test('is a write tool that takes the actor', () => {
    expect(TOOLS.map((t) => t.name)).toContain('move_card_to_board');
    expect(READ_TOOLS.has('move_card_to_board')).toBe(false);
  });

  test('lands at the default place, answers the card on the target, and the history shows the move', async () => {
    const out = jsonOf(
      await call('move_card_to_board', { ...self, board: 'a', card: 'a1', to_board: 'b', lane: 'l-b' }),
    );
    expect(out.board).toBe('b');
    expect(out.card).toMatchObject({ id: 'a1', laneId: 'l-b' });
    expect(out.url).toContain('board=b');
    expect(store.get('a').cards).toHaveLength(0);
    expect(store.get('b').cards.map((c) => c.id)).toEqual(['a1']);
    const history = jsonOf(await call('get_card_history', { board: 'b', card: 'a1' })) as { lines: string[] }[];
    const lines = history.flatMap((h) => h.lines);
    expect(lines).toContain('Moved here from Board a');
    expect(lines).toContain('Moved to Board b');
  });

  test('without a column, the card lands in the column its landing point sits in', async () => {
    await store.apply(
      'b',
      { type: 'zone.add', zone: { id: 'z1', name: 'Z1', x: 0, width: 600 } } as never,
      MIGRATION_ACTOR,
    );
    const out = jsonOf(
      await call('move_card_to_board', { ...self, board: 'a', card: 'a1', to_board: 'b', lane: 'l-b' }),
    );
    expect(out.card).toMatchObject({ id: 'a1', zoneId: 'z1' });
  });

  test('a point is used as given and a lane can be named', async () => {
    const out = jsonOf(
      await call('move_card_to_board', {
        ...self,
        board: 'a',
        card: 'a1',
        to_board: 'b',
        lane: 'Lane b',
        x: 333,
        y: 77,
      }),
    );
    expect(out.card).toMatchObject({ x: 333, y: 77 });
  });

  test('a client-sent moved is never forwarded', async () => {
    const out = await call('move_card_to_board', {
      ...self,
      board: 'a',
      card: 'a1',
      to_board: 'b',
      lane: 'l-b',
      moved: { toSeq: 1, cards: [], relations: [], valueRefs: [], heights: [] },
    });
    expect(out.result?.isError).toBeUndefined();
    expect(store.get('b').cards.map((c) => c.id)).toEqual(['a1']);
  });

  test('column sets the moved card zone', async () => {
    await store.apply(
      'b',
      { type: 'zone.add', zone: { id: 'z1', name: 'Team', x: 600, width: 600 } } as never,
      MIGRATION_ACTOR,
    );
    const out = jsonOf(
      await call('move_card_to_board', { ...self, board: 'a', card: 'a1', to_board: 'b', lane: 'l-b', column: 'Team' }),
    );
    expect(out.card).toMatchObject({ zoneId: 'z1' });
  });

  test('a target on another canvas is refused', async () => {
    await store.canvases.create('cv2', 'Other', '', MIGRATION_ACTOR);
    await store.create('x', 'Board x', { canvasId: 'cv2' });
    await store.apply('x', { type: 'lane.create', lane: { id: 'l-x', title: 'Lane x' } }, MIGRATION_ACTOR);
    const r = await call('move_card_to_board', { ...self, board: 'a', card: 'a1', to_board: 'x', lane: 'l-x' });
    expect(r.result?.isError).toBe(true);
    expect(textOf(r)).toBe('x is on another canvas');
    expect(store.get('a').cards.map((c) => c.id)).toEqual(['a1']);
    expect(store.get('x').cards).toHaveLength(0);
  });

  test('an editor of the source who only reads the target changes nothing', async () => {
    await store.accounts.putUser(testUser('u-erin', { name: 'Erin' }));
    await store.apply('a', { type: 'board.addEditor', userId: 'u-erin' }, MIGRATION_ACTOR);
    await store.apply('a', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    await store.apply('b', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    const erin: Principal = { user: (await store.accounts.getUser('u-erin'))!, via: 'token', tokenId: 't-erin' };
    const r = await callAs(erin, 'move_card_to_board', { ...self, board: 'a', card: 'a1', to_board: 'b', lane: 'l-b' });
    expect(r.result?.isError).toBe(true);
    expect(store.get('a').cards.map((c) => c.id)).toEqual(['a1']);
    expect(store.get('b').cards).toHaveLength(0);
  });

  test('a refusal comes back in the store words', async () => {
    const same = await call('move_card_to_board', { ...self, board: 'a', card: 'a1', to_board: 'a', lane: 'l-a' });
    expect(same.result?.isError).toBe(true);
    expect(textOf(same)).toBe('card.moveToBoard needs another board as its target');
    const missing = await call('move_card_to_board', { ...self, board: 'a', card: 'nope', to_board: 'b', lane: 'l-b' });
    expect(missing.result?.isError).toBe(true);
  });
});
