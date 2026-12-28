import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Id } from '../shared/types';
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

const PEOPLE = ['erin', 'olga', 'hal', 'vic'] as const;
type Person = (typeof PEOPLE)[number];
const tokens = {} as Record<Person, Principal>;

let dir: string;
let store: BoardStore;
let handler: ReturnType<typeof createMcpHandler>;
let root: Principal;
let id = 1;

/**
 * Boards a and c (team-a) and b (team-b). Erin edits both teams, Olga only team-a (the owner), Hal only team-b (the
 * host), Vic only views. Board a has an owner-only status "Parked"; a's card a1 is cloned on b as clone k1.
 */
async function open(login: boolean) {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-clones-'));
  store = await BoardStore.open(new FileBackend(dir));
  const board = async (boardId: Id) => {
    await store.create(boardId, `Board ${boardId}`);
    await store.apply(boardId, { type: 'lane.create', lane: { id: 'lane', title: 'Lane' } }, MIGRATION_ACTOR);
    for (const n of [1, 2]) {
      const card = { id: `${boardId}${n}`, laneId: 'lane', title: `${boardId}${n} title` };
      await store.apply(boardId, { type: 'card.create', card }, MIGRATION_ACTOR);
    }
  };
  await board('a');
  await board('b');
  await board('c');
  const parked = { id: 'parked', name: 'Parked', color: '#888888', badge: 'P', key: 'p', role: 'open' as const };
  await store.apply(
    'a',
    { type: 'config.update', patch: { statuses: [...store.get('a').statuses, parked] } },
    MIGRATION_ACTOR,
  );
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
    // Every board is restricted: Erin and Olga edit a and c, Erin and Hal edit b. Vic is a viewer.
    const editors = async (boardId: Id, names: Person[]) => {
      for (const name of names) {
        await store.apply(boardId, { type: 'board.addEditor', userId: `u-${name}` }, MIGRATION_ACTOR);
      }
      await store.apply(boardId, { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    };
    await editors('a', ['erin', 'olga']);
    await editors('b', ['erin', 'hal']);
    await editors('c', ['erin', 'olga']);
    await giveRole(store, 'u-vic', 'viewer');
    for (const name of PEOPLE) {
      tokens[name] = { user: (await store.accounts.getUser(`u-${name}`))!, via: 'token', tokenId: `t-${name}` };
    }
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
  await store.apply(
    'b',
    { type: 'clone.add', clone: { id: 'k1', of: { boardId: 'a', cardId: 'a1' }, laneId: 'lane' } },
    MIGRATION_ACTOR,
  );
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
const cardOn = (boardId: Id, cardId: Id) => store.get(boardId).cards.find((c) => c.id === cardId);

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('MCP clone tools under an organisation admin token', () => {
  beforeEach(() => open(false));

  test('the tools exist, write, and take the actor', () => {
    for (const tool of ['clone_card', 'remove_clone']) {
      expect(TOOLS.map((t) => t.name)).toContain(tool);
      expect(READ_TOOLS.has(tool)).toBe(false);
      const props = Object.keys((TOOLS.find((t) => t.name === tool)!.inputSchema as { properties: object }).properties);
      expect(props).toContain('agent_id');
      expect(props).not.toContain('on_behalf_of');
    }
  });

  test('clone_card places a clone and answers its card', async () => {
    const out = jsonOf(await call('clone_card', { ...self, board: 'b', lane: 'lane', of: { board: 'a', card: 'a2' } }));
    expect(out.clone).toMatchObject({ of: { board: 'a', card: 'a2' }, lane: 'lane', title: 'a2 title', gone: null });
    expect(store.get('b').clones?.map((k) => k.of.cardId)).toEqual(['a1', 'a2']);
    expect(store.get('b').clones?.find((k) => k.id === out.clone.id)).toBeDefined();
    expect(out.url).toContain('board=b');
  });

  test('clone_card is refused with the design phrases', async () => {
    const own = await call('clone_card', { ...self, board: 'b', lane: 'lane', of: { board: 'b', card: 'b1' } });
    expect(own.result?.isError).toBe(true);
    expect(textOf(own)).toBe('card "b1" is already on this board');
    const missing = await call('clone_card', { ...self, board: 'b', lane: 'lane', of: { board: 'a', card: 'nope' } });
    expect(textOf(missing)).toBe('card "nope" is not on board "a"');
    const second = await call('clone_card', { ...self, board: 'b', lane: 'lane', of: { board: 'a', card: 'a1' } });
    expect(second.result?.isError).toBe(true);
    expect(textOf(second)).toBe('card "a1" of board "a" is already on this board: "k1"');
    const ofClone = await call('clone_card', { ...self, board: 'c', lane: 'lane', of: { board: 'b', card: 'k1' } });
    expect(textOf(ofClone)).toMatch(/is a linked clone of card "a1" on board "a": clone that card/);
    const noLane = await call('clone_card', { ...self, board: 'b', lane: 'nope', of: { board: 'a', card: 'a2' } });
    expect(noLane.result?.isError).toBe(true);
  });

  test('remove_clone removes it', async () => {
    const out = jsonOf(await call('remove_clone', { ...self, board: 'b', clone: 'k1' }));
    expect(out.removed).toBe('k1');
    expect(store.get('b').clones ?? []).toEqual([]);
    const again = await call('remove_clone', { ...self, board: 'b', clone: 'k1' });
    expect(again.result?.isError).toBe(true);
  });

  test('the card tools follow a clone: status, update, note land on the owner and the answer names both', async () => {
    const out = jsonOf(await call('set_status', { ...self, board: 'b', card: 'k1', status: 'in-progress' }));
    expect(cardOn('a', 'a1')?.statusId).toBe('in-progress');
    expect(out.edited).toBe('edited card "a1" on board "a" (linked clone "k1" on board "b")');
    expect(out.via).toEqual({ board: 'b', clone: 'k1' });
    expect(out.card.id).toBe('a1');
    expect(out.url).toContain('board=a');

    await call('update_card', { ...self, board: 'b', card: 'k1', changes: { title: 'renamed' } });
    expect(cardOn('a', 'a1')?.title).toBe('renamed');
    await call('add_note', { ...self, board: 'b', card: 'k1', text: 'hello' });
    expect(cardOn('a', 'a1')?.notes.at(-1)?.text).toBe('hello');
    // the host holds a reference entry per change, and nothing else of the card
    expect(store.get('b').cards.map((c) => c.id)).toEqual(['b1', 'b2']);
  });

  test('a plain card on the host is unchanged by the resolution', async () => {
    const out = jsonOf(await call('set_status', { ...self, board: 'b', card: 'b1', status: 'in-progress' }));
    expect(out.edited).toBeUndefined();
    expect(cardOn('b', 'b1')?.statusId).toBe('in-progress');
  });

  test('move_card with the clone id moves the clone on its host, clear of other clones', async () => {
    const out = jsonOf(await call('move_card', { ...self, board: 'b', card: 'k1', lane: 'lane' }));
    expect(store.get('b').clones?.[0]).toMatchObject({ id: 'k1', laneId: 'lane' });
    expect(out.clone?.id ?? out.card?.id).toBe('k1');
    expect(cardOn('a', 'a1')?.laneId).toBe('lane');
    await call('clone_card', { ...self, board: 'b', lane: 'lane', of: { board: 'a', card: 'a2' } });
    await call('move_card', { ...self, board: 'b', card: 'k1', lane: 'lane' });
    const [k1, k2] = store.get('b').clones!;
    expect(k1!.x !== k2!.x || k1!.y !== k2!.y).toBe(true);
  });

  test('relations with a clone end are refused', async () => {
    const r = await call('add_relation', { ...self, board: 'b', from: 'k1', to: 'b1', type: 'blocks' });
    expect(r.result?.isError).toBe(true);
  });

  test('get_board lists clones with their card, and cards list where they are cloned', async () => {
    const host = jsonOf(await call('get_board', { board: 'b', compact: true }));
    expect(host.clones).toEqual([
      expect.objectContaining({
        id: 'k1',
        of: { board: 'a', card: 'a1' },
        lane: 'lane',
        title: 'a1 title',
        status: 'not-started',
        gone: null,
      }),
    ]);
    const owner = jsonOf(await call('get_board', { board: 'a', compact: true }));
    expect(owner.cards.find((c: { id: string }) => c.id === 'a1').cloned_on).toEqual([{ board: 'b', clone: 'k1' }]);
    expect(owner.cards.find((c: { id: string }) => c.id === 'a2').cloned_on).toBeUndefined();
    const full = jsonOf(await call('get_board', { board: 'b' }));
    expect(full.clones[0]).toMatchObject({ title: 'a1 title', gone: null });
  });

  test('get_board reports a gone clone instead of failing', async () => {
    await store.apply('a', { type: 'card.delete', cardId: 'a1' }, MIGRATION_ACTOR);
    const host = jsonOf(await call('get_board', { board: 'b', compact: true }));
    expect(host.clones[0]).toMatchObject({ id: 'k1', title: null, status: null, gone: 'card' });
    const edit = await call('set_status', { ...self, board: 'b', card: 'k1', status: 'done' });
    expect(edit.result?.isError).toBe(true);
  });

  test('the tools cannot send clone.noted or the undo flag', async () => {
    for (const name of ['clone_noted', 'apply', 'undo', 'clone_restore']) {
      const r = await call(name, { ...self, board: 'b' });
      expect(r.result).toBeUndefined();
    }
    const before = store.changes('b', {}).length;
    const r = await call('update_card', { ...self, board: 'b', card: 'k1', changes: { undo: true, owner: 'x' } });
    expect(r.result?.isError).toBe(true);
    expect(store.changes('b', {}).length).toBe(before);
  });
});

describe('MCP clone tools under role tokens', () => {
  beforeEach(() => open(true));

  test('the card tools follow a clone with the owner roles: a host-only EDITOR is refused, naming the owner board', async () => {
    const r = await callAs('hal', 'set_status', { ...self, board: 'b', card: 'k1', status: 'done' });
    expect(r.result?.isError).toBe(true);
    expect(textOf(r)).toBe('you can read board "a" but not change it: it is restricted to named editors');
    expect(cardOn('a', 'a1')?.statusId).toBe('not-started');
  });

  test('a host-only EDITOR is refused without joining the owner roster', async () => {
    const before = store.get('a').people.map((p) => p.id);
    const r = await callAs('hal', 'update_card', { ...self, board: 'b', card: 'k1', changes: { title: 'x' } });
    expect(r.result?.isError).toBe(true);
    expect(store.get('a').people.map((p) => p.id)).toEqual(before);
    expect(store.get('a').people.some((p) => p.id === 'u-hal')).toBe(false);
  });

  test('set_status on a clone with an owner-only status name lands for an owner EDITOR who only views the host', async () => {
    const out = await callAs('olga', 'set_status', { ...self, board: 'b', card: 'k1', status: 'Parked' });
    expect(out.result?.isError).toBeUndefined();
    expect(cardOn('a', 'a1')?.statusId).toBe('parked');
    expect(jsonOf(out).edited).toBe('edited card "a1" on board "a" (linked clone "k1" on board "b")');
    // Olga joined the owner's roster, not the host's
    expect(store.get('a').people.some((p) => p.id === 'u-olga')).toBe(true);
    expect(store.get('b').people.some((p) => p.id === 'u-olga')).toBe(false);
  });

  test('an agent editing through a clone leaves the host people and agents exactly as they were', async () => {
    const before = structuredClone({ people: store.get('b').people, agents: store.get('b').agents });
    await callAs('olga', 'update_card', {
      agent_id: 'robo',
      initiative: 'request',
      board: 'b',
      card: 'k1',
      changes: { title: 'by robo' },
    });
    expect(cardOn('a', 'a1')?.title).toBe('by robo');
    expect({ people: store.get('b').people, agents: store.get('b').agents }).toEqual(before);
  });

  test('a clone whose owner board is gone can still be moved on its host, but not edited through', async () => {
    const real = store.boardMeta.bind(store);
    vi.spyOn(store, 'boardMeta').mockImplementation((id) => (id === 'a' ? null : real(id)));
    const moved = await callAs('hal', 'move_card', { ...self, board: 'b', card: 'k1', lane: 'lane' });
    expect(moved.result?.isError).toBeUndefined();
    const edit = await callAs('erin', 'set_status', { ...self, board: 'b', card: 'k1', status: 'done' });
    expect(edit.result?.isError).toBe(true);
    expect(textOf(edit)).toBe('the board "a" that linked clone "k1" shows is gone');
  });

  test('move_card with the clone id needs the host, not the owner', async () => {
    const hal = await callAs('hal', 'move_card', { ...self, board: 'b', card: 'k1', lane: 'lane' });
    expect(hal.result?.isError).toBeUndefined();
    const olga = await callAs('olga', 'move_card', { ...self, board: 'b', card: 'k1', lane: 'lane' });
    expect(olga.result?.isError).toBe(true);
    expect(textOf(olga)).toBe('you can read board "b" but not change it: it is restricted to named editors');
  });

  test('clone_card and remove_clone need EDITOR on the host', async () => {
    const vic = await callAs('vic', 'clone_card', {
      ...self,
      board: 'b',
      lane: 'lane',
      of: { board: 'a', card: 'a2' },
    });
    expect(textOf(vic)).toBe('you can read board "b" but not change it: viewer accounts change nothing');
    const hal = await callAs('hal', 'clone_card', {
      ...self,
      board: 'b',
      lane: 'lane',
      of: { board: 'a', card: 'a2' },
    });
    expect(hal.result?.isError).toBeUndefined();
    const gone = await callAs('vic', 'remove_clone', { ...self, board: 'b', clone: 'k1' });
    expect(gone.result?.isError).toBe(true);
    const ok = await callAs('hal', 'remove_clone', { ...self, board: 'b', clone: 'k1' });
    expect(ok.result?.isError).toBeUndefined();
  });
});
