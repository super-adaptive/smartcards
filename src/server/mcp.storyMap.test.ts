import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { clonesOf } from '../shared/clones';
import { deniedMessage } from '../shared/permissions';
import type { Command, Id } from '../shared/types';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { READ_TOOLS, TOOLS } from './mcp/schema';
import { MIGRATION_ACTOR } from './migrateRoles';
import { createOrgState } from './org';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
const self = { agent_id: 'claude-1', initiative: 'self' };
const STORY_TOOLS = ['create_story_map', 'add_story_column', 'place_story', 'set_slice', 'release_slice'];

type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the tool answered
const jsonOf = (r: Reply): any => JSON.parse(textOf(r));

const PEOPLE = ['erin', 'mapper', 'madmin', 'xadmin', 'vic'] as const;
type Person = (typeof PEOPLE)[number];
const tokens = {} as Record<Person, Principal>;

let dir: string;
let store: BoardStore;
let handler: ReturnType<typeof createMcpHandler>;
let root: Principal;
let id = 1;

const addColumn = (colId: Id, laneId: Id): Command => ({
  type: 'storyMap.addColumn',
  column: { id: colId, name: `Column ${colId}` },
  laneId,
});
const addStory = (storyId: Id, zoneId: Id, slot: number): Command => ({
  type: 'storyMap.add',
  card: { id: storyId, title: `Story ${storyId}` },
  zoneId,
  slot,
});

/**
 * Board `main` (lanes l1 "Discovery" and l2 "Delivery"). With login, a story map `map` exists already, shared apart
 * from main, with columns ca (l1) and cb (l2), stories s1, s2, s4 in ca and s3 in cb, and the slice at 2. Erin edits
 * both boards, Mapper only the map, Madmin administers main only, Xadmin the map only, Vic only views.
 */
async function open(login: boolean) {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-storymap-'));
  store = await BoardStore.open(new FileBackend(dir));
  await store.create('main', 'Main board');
  for (const [laneId, title] of [
    ['l1', 'Discovery'],
    ['l2', 'Delivery'],
  ] as const) {
    await store.apply('main', { type: 'lane.create', lane: { id: laneId, title } }, MIGRATION_ACTOR);
  }
  if (login) {
    for (const name of PEOPLE) {
      await store.accounts.putUser({
        id: `u-${name}`,
        issuer: 'https://login.example.com/t',
        subject: `sub-${name}`,
        email: null,
        name,
        role: 'viewer',
        disabled: false,
        createdAt: '2026-11-09T09:00:00.000Z',
        lastLoginAt: '2026-11-09T09:00:00.000Z',
      });
    }
    // main is restricted: Madmin its board admin, Erin its named editor. The map is Xadmin's, with Erin and Mapper.
    const migrate = (boardId: Id, command: Command) => store.apply(boardId, command, MIGRATION_ACTOR);
    await migrate('main', { type: 'board.addAdmin', userId: 'u-madmin' });
    await migrate('main', { type: 'board.addEditor', userId: 'u-erin' });
    await migrate('main', { type: 'board.setEditing', editing: 'named' });
    await giveRole(store, 'u-vic', 'viewer');
    for (const name of PEOPLE) {
      tokens[name] = { user: (await store.accounts.getUser(`u-${name}`))!, via: 'token', tokenId: `t-${name}` };
    }
    await store.canvases.createBoard('default', 'map', 'Map', MIGRATION_ACTOR, {
      type: 'story-map',
      mainBoardId: 'main',
    });
    // Created as main is shared; then the map's own people.
    await migrate('map', { type: 'board.addAdmin', userId: 'u-xadmin' });
    await migrate('map', { type: 'board.removeAdmin', userId: 'u-madmin' });
    await migrate('map', { type: 'board.addEditor', userId: 'u-mapper' });
    await seedMap();
  }
  // Who `who: undefined` is, now that sign-in is always on: an organisation admin's token.
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  await giveRole(store, 'u-root', 'superadmin');
  root = { user: (await store.accounts.getUser('u-root'))!, via: 'token', tokenId: 't-root' };
  handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => root },
  });
}

/** Columns ca (l1) and cb (l2); s1, s2, s4 in ca (slots 0, 1, 2), s3 in cb (slot 0); the slice at 2. */
async function seedMap(map: Id = 'map') {
  for (const cmd of [
    addColumn('ca', 'l1'),
    addColumn('cb', 'l2'),
    addStory('s1', 'ca', 0),
    addStory('s2', 'ca', 1),
    addStory('s3', 'cb', 0),
    addStory('s4', 'ca', 2),
    { type: 'storyMap.setSlice', slice: 2 } as Command,
  ]) {
    await store.apply(map, cmd, MIGRATION_ACTOR);
  }
}

const callAs = async (who: Person | undefined, name: string, args: Record<string, unknown>): Promise<Reply> => {
  const res = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
    }),
    who ? tokens[who] : root,
  );
  return (await res.json()) as Reply;
};
const call = (name: string, args: Record<string, unknown>) => callAs(undefined, name, args);
const slotsOf = (boardId: Id, zoneId: Id) =>
  [...store.get(boardId).cards, ...clonesOf(store.get(boardId))]
    .filter((c) => c.zoneId === zoneId)
    .sort((a, b) => a.y - b.y)
    .map((c) => c.id);

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('MCP story map tools under an organisation admin token', () => {
  beforeEach(() => open(false));

  test('the tools exist, write, and take the actor', () => {
    for (const tool of STORY_TOOLS) {
      expect(TOOLS.map((t) => t.name)).toContain(tool);
      expect(READ_TOOLS.has(tool)).toBe(false);
      const props = Object.keys((TOOLS.find((t) => t.name === tool)!.inputSchema as { properties: object }).properties);
      expect(props).toContain('agent_id');
      expect(props).not.toContain('on_behalf_of');
    }
  });

  test("create_story_map makes and places the main board's story map (and refuses a second)", async () => {
    const out = jsonOf(await call('create_story_map', { ...self, main_board: 'main', title: 'Backlog' }));
    expect(out).toMatchObject({ board: 'main-map', main_board: 'main' });
    expect(out.url).toContain('board=main-map');
    expect(store.get('main-map')).toMatchObject({ title: 'Backlog', type: 'story-map' });
    expect(store.get('main-map').storyMap).toMatchObject({ mainBoardId: 'main', slice: 0 });
    // placed beside its main board, not left in the unplaced row
    expect(store.canvases.get('default').placements['main-map']).toBeDefined();
    const again = await call('create_story_map', { ...self, main_board: 'main' });
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toBe('board "main" already has a story map: "main-map"');
  });

  test('create_story_map without a title names it after the main board, and a taken id gets a number', async () => {
    const out = jsonOf(await call('create_story_map', { ...self, main_board: 'main' }));
    expect(store.get(out.board).title).toBe('Main board story map');
    await store.create('other', 'Other');
    // "other-map" is taken by a plain board, so the map gets the next free id
    await store.create('other-map', 'Squatter');
    const second = jsonOf(await call('create_story_map', { ...self, main_board: 'other' }));
    expect(second.board).toBe('other-map-2');
  });

  test('delete_lane refuses a main board lane that a story-map column feeds (#48)', async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await call('add_story_column', { ...self, board: 'main-map', name: 'Ideas', lane: 'l1' });
    const refused = await call('delete_lane', { ...self, board: 'main', lane: 'Discovery' });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toBe(
      'lane "Discovery" feeds column "Ideas" of story map "Main board story map": remove that column first',
    );
    expect(store.get('main').lanes.map((l) => l.id)).toEqual(['l1', 'l2']);
  });

  test('add_story_column takes a lane by id or title', async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    const byId = jsonOf(await call('add_story_column', { ...self, board: 'main-map', name: 'Ideas', lane: 'l1' }));
    const byTitle = jsonOf(
      await call('add_story_column', {
        ...self,
        board: 'main-map',
        name: 'Build',
        lane: 'delivery',
        color: 'teal',
        icon: 'Users',
      }),
    );
    const map = store.get('main-map');
    expect(map.storyMap?.columns).toEqual({ [byId.column.id]: 'l1', [byTitle.column.id]: 'l2' });
    expect(byTitle.column).toMatchObject({ name: 'Build', lane: 'l2', lane_title: 'Delivery' });
    expect(map.zones.find((z) => z.id === byTitle.column.id)).toMatchObject({ color: 'teal', icon: 'Users' });
    const none = await call('add_story_column', { ...self, board: 'main-map', name: 'X', lane: 'nope' });
    expect(none.result?.isError).toBe(true);
    expect(textOf(none)).toMatch(/unknown lane "nope"/);
    const main = await call('add_story_column', { ...self, board: 'main', name: 'X', lane: 'l1' });
    expect(textOf(main)).toBe('board "main" is not a story map');
  });

  test('place_story creates with a title and moves with a card, inserting and pushing', async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await call('add_story_column', { ...self, board: 'main-map', name: 'Ideas', lane: 'l1' });
    const column = Object.keys(store.get('main-map').storyMap!.columns)[0]!;
    const a = jsonOf(await call('place_story', { ...self, board: 'main-map', column, slot: 0, title: 'A' }));
    expect(a.item).toMatchObject({ column, slot: 0, released: false });
    expect(a.card.title).toBe('A');
    const b = jsonOf(await call('place_story', { ...self, board: 'main-map', column: 'ideas', slot: 1, title: 'B' }));
    // a drop on the taken slot 0 inserts and pushes A and B down
    const c = jsonOf(await call('place_story', { ...self, board: 'main-map', column, slot: 0, title: 'C' }));
    expect(c.item.slot).toBe(0);
    expect(c.pushed).toEqual([
      { card: b.card.id, slot: 2 },
      { card: a.card.id, slot: 1 },
    ]);
    expect(slotsOf('main-map', column)).toEqual([c.card.id, a.card.id, b.card.id]);
    // moving B (slot 2) onto slot 0 pushes C and A down by one
    const moved = jsonOf(await call('place_story', { ...self, board: 'main-map', column, slot: 0, card: b.card.id }));
    expect(moved.item).toMatchObject({ id: b.card.id, slot: 0 });
    expect(slotsOf('main-map', column)).toEqual([b.card.id, c.card.id, a.card.id]);
  });

  test("place_story's slot defaults to the first empty slot below the lowest item", async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await call('add_story_column', { ...self, board: 'main-map', name: 'Ideas', lane: 'l1' });
    await call('add_story_column', { ...self, board: 'main-map', name: 'Build', lane: 'l2' });
    const [ideas, build] = Object.keys(store.get('main-map').storyMap!.columns) as [Id, Id];
    const first = jsonOf(await call('place_story', { ...self, board: 'main-map', column: ideas, title: 'A' }));
    expect(first.item.slot).toBe(0);
    await call('place_story', { ...self, board: 'main-map', column: ideas, slot: 3, title: 'B' });
    const next = jsonOf(await call('place_story', { ...self, board: 'main-map', column: ideas, title: 'C' }));
    expect(next.item.slot).toBe(4);
    // an existing card moved without a slot goes below the lowest item of the other column too
    const other = jsonOf(await call('place_story', { ...self, board: 'main-map', column: build, title: 'D' }));
    expect(other.item.slot).toBe(0);
    const moved = jsonOf(await call('place_story', { ...self, board: 'main-map', column: build, card: first.card.id }));
    expect(moved.item).toMatchObject({ id: first.card.id, slot: 1 });
    const both = await call('place_story', { ...self, board: 'main-map', column: build, title: 'E', card: 'x' });
    expect(textOf(both)).toBe('give either card (to move it) or title (to create one), not both');
    const neither = await call('place_story', { ...self, board: 'main-map', column: build });
    expect(textOf(neither)).toBe('give card (to move it) or title (to create one)');
  });

  test("place_story without a slot leaves the column's lowest card where it is", async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    await call('place_story', { ...self, board: 'main-map', column: 'ca', card: 's4', slot: 5 });
    const r = jsonOf(await call('place_story', { ...self, board: 'main-map', column: 'ca', card: 's4' }));
    expect(r.item.slot).toBe(5);
    expect(r.pushed).toEqual([]);
    expect(store.changes('main-map').at(-1)?.inverse).toBeNull();
    // a card that isn't the lowest goes below the others
    const up = jsonOf(await call('place_story', { ...self, board: 'main-map', column: 'ca', card: 's1' }));
    expect(up.item.slot).toBe(6);
  });

  test('set_slice and release_slice release the cards above the line and answer their main ids and lanes', async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    const set = jsonOf(await call('set_slice', { ...self, board: 'main-map', slice: 1 }));
    expect(set.slice).toBe(1);
    expect(store.get('main-map').storyMap?.slice).toBe(1);
    const bad = await call('set_slice', { ...self, board: 'main-map', slice: 'x' });
    expect(textOf(bad)).toBe('slice must be a whole number');
    await call('set_slice', { ...self, board: 'main-map', slice: 2 });

    const out = jsonOf(await call('release_slice', { ...self, board: 'main-map' }));
    expect(out.main_board).toBe('main');
    expect(out.released).toHaveLength(3);
    const byStory = Object.fromEntries(
      out.released.map((r: { card: Id; main_card: Id; lane: Id; lane_title: string }) => [r.card, r]),
    );
    expect(byStory.s1).toMatchObject({ lane: 'l1', lane_title: 'Discovery' });
    expect(byStory.s3).toMatchObject({ lane: 'l2', lane_title: 'Delivery' });
    for (const r of out.released) {
      const onMain = store.get('main').cards.find((c) => c.id === r.main_card);
      expect(onMain?.title).toBe(`Story ${r.card}`);
      expect(onMain?.laneId).toBe(r.lane);
    }
    // the slot keeps a linked clone; the card below the line stays a card
    expect(clonesOf(store.get('main-map')).map((k) => k.id)).toEqual(['s1', 's2', 's3']);
    expect(store.get('main-map').cards.map((c) => c.id)).toEqual(['s4']);
    const nothing = await call('release_slice', { ...self, board: 'main-map' });
    expect(nothing.result?.isError).toBe(true);
    expect(textOf(nothing)).toMatch(/nothing above the slice line/);
  });

  test('release_slice can name the cards to release', async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    const out = jsonOf(await call('release_slice', { ...self, board: 'main-map', cards: ['s2'] }));
    expect(out.released.map((r: { card: Id }) => r.card)).toEqual(['s2']);
    expect(clonesOf(store.get('main-map')).map((k) => k.id)).toEqual(['s2']);
    const bad = await call('release_slice', { ...self, board: 'main-map', cards: 'nope' });
    expect(textOf(bad)).toBe('cards must be an array of card ids');
  });

  test("get_board shows a story map's columns, slice, slots and released items", async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    await call('release_slice', { ...self, board: 'main-map' });
    const compact = jsonOf(await call('get_board', { board: 'main-map', compact: true }));
    expect(compact.story_map).toEqual({
      main_board: 'main',
      slice: 2,
      columns: [
        { id: 'ca', name: 'Column ca', lane: 'l1', lane_title: 'Discovery' },
        { id: 'cb', name: 'Column cb', lane: 'l2', lane_title: 'Delivery' },
      ],
    });
    expect(compact.cards).toEqual([expect.objectContaining({ id: 's4', zone: 'ca', slot: 2, released: false })]);
    expect(compact.clones).toEqual([
      expect.objectContaining({ id: 's1', column: 'ca', slot: 0, released: true }),
      expect.objectContaining({ id: 's2', column: 'ca', slot: 1, released: true }),
      expect.objectContaining({ id: 's3', column: 'cb', slot: 0, released: true }),
    ]);
    const full = jsonOf(await call('get_board', { board: 'main-map' }));
    expect(full.story_map.slice).toBe(2);
    expect(full.cards.map((c: { id: Id; slot: number; released: boolean }) => [c.id, c.slot, c.released])).toEqual([
      ['s4', 2, false],
    ]);
    expect(full.clones.map((k: { id: Id; slot: number; released: boolean }) => [k.id, k.slot, k.released])).toEqual([
      ['s1', 0, true],
      ['s2', 1, true],
      ['s3', 0, true],
    ]);
    // a main board has no story map section and its cards no slot
    const main = jsonOf(await call('get_board', { board: 'main', compact: true }));
    expect(main.story_map).toBeUndefined();
    expect(main.cards[0].slot).toBeUndefined();
  });

  test('create_card and move_card on a story map point to place_story', async () => {
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    const lane = store.get('main-map').lanes[0]!.id;
    const create = await call('create_card', { ...self, board: 'main-map', lane, title: 'Loose' });
    expect(create.result?.isError).toBe(true);
    expect(textOf(create)).toBe('a story map keeps its cards in slots: use place_story to create or move one');
    const move = await call('move_card', { ...self, board: 'main-map', card: 's4', lane });
    expect(textOf(move)).toBe('a story map keeps its cards in slots: use place_story to create or move one');
    expect(store.get('main-map').cards.map((c) => c.id)).toEqual(['s1', 's2', 's3', 's4']);
  });

  test('the other card tools edit the main card when given a released slot', async () => {
    // characterisation: PR 9's follow-the-clone rule already covers a released slot, which is a clone (no new code needed)
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    const released = jsonOf(await call('release_slice', { ...self, board: 'main-map' }));
    const mainCard = released.released.find((r: { card: Id }) => r.card === 's1').main_card;
    const out = jsonOf(
      await call('update_card', { ...self, board: 'main-map', card: 's1', changes: { title: 'Renamed' } }),
    );
    expect(out.via).toEqual({ board: 'main-map', clone: 's1' });
    expect(store.get('main').cards.find((c) => c.id === mainCard)?.title).toBe('Renamed');
    // a card below the line is the story map's own and is edited there
    await call('update_card', { ...self, board: 'main-map', card: 's4', changes: { title: 'Own' } });
    expect(store.get('main-map').cards.find((c) => c.id === 's4')?.title).toBe('Own');
  });

  test('the server-only commands are not reachable through any tool', async () => {
    expect(TOOLS.map((t) => t.name as string).filter((n) => /unrelease|arrive|depart/.test(n))).toEqual([]);
    // Only the generic tools take a raw command (#57), and they refuse the server's own commands (below).
    const generic = ['apply_command', 'apply_canvas_command', 'batch'];
    for (const tool of TOOLS) {
      const props = Object.keys((tool.inputSchema as { properties: object }).properties);
      if (!generic.includes(tool.name as string)) {
        expect(props, tool.name as string).not.toEqual(expect.arrayContaining(['command']));
      }
      const forged = generic.includes(tool.name as string) ? [] : props;
      expect(forged.filter((p) => ['items', 'main_seq', 'mainSeq', 'release_seq', 'releaseSeq'].includes(p))).toEqual(
        [],
      );
    }
    await call('create_story_map', { ...self, main_board: 'main' });
    await seedMap('main-map');
    // forged server-side fields are not read: the release is planned from the boards
    const forged = {
      ...self,
      board: 'main-map',
      items: [{ id: 's4', mainCardId: 'forged' }],
      mainSeq: 1,
      mainBoardId: 'other',
      type: 'card.arrive',
    };
    const out = jsonOf(await call('release_slice', forged));
    expect(out.released.map((r: { card: Id }) => r.card)).toEqual(['s1', 's2', 's3']);
    expect(store.get('main').cards.some((c) => c.id === 'forged')).toBe(false);
    const entry = store.changes('main').at(-1)!;
    expect(entry.command.type).toBe('card.arrive');
    expect(entry.actor).toMatchObject({ kind: 'agent', agentId: 'claude-1' });
    // A forged card.arrive through the generic tool is refused, alone and in a batch.
    const before = store.changes('main').length;
    const arrive = { type: 'card.arrive', cards: [], heights: [] };
    for (const command of [arrive, { type: 'batch', commands: [arrive] }]) {
      const refused = await call('apply_command', { ...self, board: 'main', command });
      expect(refused.result?.isError).toBe(true);
    }
    expect(store.changes('main')).toHaveLength(before);
    // Inside a batch too (#51); the token's owner may join the roster first, as any write tool's call does.
    const cards = store.get('main').cards.length;
    const batched = await call('batch', {
      ...self,
      board: 'main',
      items: [{ tool: 'apply_command', args: { command: arrive } }],
    });
    expect(batched.result?.isError).toBe(true);
    expect(store.get('main').cards).toHaveLength(cards);
    expect(store.changes('main').some((e) => e.seq > before && e.command.type === 'batch')).toBe(false);
  });
});

describe('MCP story map tools under role tokens', () => {
  beforeEach(() => open(true));

  const rosterOf = (boardId: Id) => store.get(boardId).people.map((p) => p.id);

  test('release_slice needs write on the main board, and is refused before the roster is joined', async () => {
    const mainBefore = store.get('main').version;
    const mapBefore = store.get('map').version;
    const mainRoster = rosterOf('main');
    const mapRoster = rosterOf('map');
    const denied = await callAs('mapper', 'release_slice', { ...self, board: 'map' });
    expect(denied.result?.isError).toBe(true);
    expect(textOf(denied)).toBe(deniedMessage({ action: 'write', on: { boardId: 'main' } }, {}));
    expect(textOf(denied)).toBe('you can read board "main" but not change it: it is restricted to named editors');
    expect(store.get('main').version).toBe(mainBefore);
    expect(store.get('map').version).toBe(mapBefore);
    expect(rosterOf('main')).toEqual(mainRoster);
    expect(rosterOf('map')).toEqual(mapRoster);
    expect(store.get('map').storyMap?.slice).toBe(2);
    expect(clonesOf(store.get('map'))).toEqual([]);
    // an editor of both releases, and joins the map's roster as for any write
    const ok = jsonOf(await callAs('erin', 'release_slice', { ...self, board: 'map' }));
    expect(ok.released).toHaveLength(3);
    expect(rosterOf('map')).toContain('u-erin');
  });

  test("a viewer's release_slice is refused naming the main board", async () => {
    const vic = await callAs('vic', 'release_slice', { ...self, board: 'map' });
    expect(textOf(vic)).toBe(deniedMessage({ action: 'write', on: { boardId: 'main' } }, {}, 'viewer'));
    expect(clonesOf(store.get('map'))).toEqual([]);
  });

  test('add_story_column and create_story_map with a map-only token are denied for the main board', async () => {
    const mainRoster = rosterOf('main');
    const mapRoster = rosterOf('map');
    const columns = Object.keys(store.get('map').storyMap!.columns);
    const add = await callAs('mapper', 'add_story_column', { ...self, board: 'map', name: 'New', lane: 'l1' });
    expect(add.result?.isError).toBe(true);
    expect(textOf(add)).toBe('you can read board "main" but not change it: it is restricted to named editors');
    expect(Object.keys(store.get('map').storyMap!.columns)).toEqual(columns);
    expect(rosterOf('map')).toEqual(mapRoster);
    expect(rosterOf('main')).toEqual(mainRoster);

    // a member who may create boards, but has no write on a restricted main
    await store.create('main2', 'Second main');
    await store.apply('main2', { type: 'board.addAdmin', userId: 'u-madmin' }, MIGRATION_ACTOR);
    await store.apply('main2', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    const denied = await callAs('xadmin', 'create_story_map', { ...self, main_board: 'main2' });
    expect(denied.result?.isError).toBe(true);
    expect(textOf(denied)).toBe(deniedMessage({ action: 'write', on: { boardId: 'main2' } }, {}));
    expect(store.list().map((b) => b.id)).not.toContain('main2-map');
  });

  test("create_story_map copies main's access and makes its creator a board admin; the policy decides who creates", async () => {
    await store.create('main3', 'Third main');
    await store.apply('main3', { type: 'board.addAdmin', userId: 'u-madmin' }, MIGRATION_ACTOR);
    const out = jsonOf(await callAs('erin', 'create_story_map', { ...self, main_board: 'main3' }));
    expect(store.get(out.board as string)).toMatchObject({
      type: 'story-map',
      access: { admins: ['u-erin', 'u-madmin'], editors: [], editing: 'everyone' },
    });
    // Under the canvasAdmins policy a member may not.
    const org = await createOrgState(store.accounts, () => '2026-11-09T09:00:00.000Z');
    store.attachOrg(org);
    await org.setPolicy({ id: 'u-root' }, 'createBoard', 'canvasAdmins');
    await store.create('main4', 'Fourth main');
    const editor = await callAs('erin', 'create_story_map', { ...self, main_board: 'main4' });
    expect(textOf(editor)).toBe('that needs a canvas admin of "default"');
    org.close();
  });

  test('set_slice and place_story need only write on the story map', async () => {
    const slice = jsonOf(await callAs('mapper', 'set_slice', { ...self, board: 'map', slice: 1 }));
    expect(slice.slice).toBe(1);
    const placed = jsonOf(await callAs('mapper', 'place_story', { ...self, board: 'map', column: 'cb', title: 'N' }));
    expect(placed.item).toMatchObject({ column: 'cb', slot: 1 });
    const vic = await callAs('vic', 'set_slice', { ...self, board: 'map', slice: 0 });
    expect(textOf(vic)).toBe('you can read board "map" but not change it: viewer accounts change nothing');
  });

  test('a release writes the main board as the token owner through the agent', async () => {
    const out = jsonOf(await callAs('erin', 'release_slice', { ...self, board: 'map', initiative: 'request' }));
    expect(out.released).toHaveLength(3);
    const arrive = store.changes('main').at(-1)!;
    expect(arrive.command.type).toBe('card.arrive');
    expect(arrive.actor).toMatchObject({ kind: 'agent', agentId: 'claude-1', onBehalfOf: 'u-erin' });
  });

  test('release_slice checks roles before it validates its arguments', async () => {
    const denied = await callAs('mapper', 'release_slice', { ...self, board: 'map', cards: 'nope' });
    expect(textOf(denied)).toBe('you can read board "main" but not change it: it is restricted to named editors');
    const ok = await callAs('erin', 'release_slice', { ...self, board: 'map', cards: 'nope' });
    expect(textOf(ok)).toBe('cards must be an array of card ids');
  });

  test('a map-only editor cannot edit a released card through its slot', async () => {
    await callAs('erin', 'release_slice', { ...self, board: 'map' });
    const title = store.get('main').cards.find((c) => c.title === 'Story s1')!.title;
    for (const [tool, args] of [
      ['update_card', { changes: { title: 'Hijacked' } }],
      ['set_status', { status: 'done' }],
    ] as const) {
      const r = await callAs('mapper', tool, { ...self, board: 'map', card: 's1', ...args });
      expect(r.result?.isError, tool).toBe(true);
      expect(textOf(r), tool).toBe('you can read board "main" but not change it: it is restricted to named editors');
    }
    expect(store.get('main').cards.some((c) => c.title === title)).toBe(true);
  });

  test('create_story_map asks the role before reading agent_id', async () => {
    const r = await callAs('mapper', 'create_story_map', { main_board: 'main' });
    expect(textOf(r)).toBe('you can read board "main" but not change it: it is restricted to named editors');
  });

  test('create_story_map hands createBoard the in-turn check under a token', async () => {
    const spy = vi.spyOn(store.canvases, 'createBoard');
    await store.create('main5', 'Fifth main');
    await callAs('madmin', 'create_story_map', { ...self, main_board: 'main5' });
    const opts = spy.mock.calls[0]![4] as { check?: (t: unknown) => void; principal?: string };
    expect(typeof opts.check).toBe('function');
    expect(opts.principal).toBe('u-madmin');
    // the turn's check refuses a target the token's owner cannot write on
    expect(() => opts.check!({ mainBoardId: 'map' })).toThrow();
  });

  test('an agent cannot pass for a person on main through a release', async () => {
    await callAs('erin', 'set_slice', { ...self, board: 'map', slice: 2 }); // Erin joins the map's roster
    await store.apply(
      'main',
      { type: 'config.update', patch: { people: [{ id: 'u-madmin', name: 'madmin', initials: 'MA' }] } },
      MIGRATION_ACTOR,
    );
    const before = [store.get('main').version, store.get('map').version];
    for (const agent_id of ['madmin', 'u-madmin']) {
      const r = await callAs('erin', 'release_slice', { ...self, agent_id, board: 'map' });
      expect(r.result?.isError, agent_id).toBe(true);
      expect(textOf(r), agent_id).toMatch(/reads as a person$/);
    }
    expect([store.get('main').version, store.get('map').version]).toEqual(before);
    expect(clonesOf(store.get('map'))).toEqual([]);
  });
});
