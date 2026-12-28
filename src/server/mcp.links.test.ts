import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { stripBoardType } from '../shared/boardTypes/fixture';
import { mainBoardType } from '../shared/boardTypes/main';
import { boardTypeRegistry } from '../shared/boardTypes/registry';
import type { CanvasLink, IncomingLinks } from '../shared/links';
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
const LONER = 'test-loner';
const registry = boardTypeRegistry(mainBoardType, {
  ...stripBoardType,
  id: LONER,
  name: 'Loner',
  crossBoard: { ...stripBoardType.crossBoard, linkTo: [], linkFrom: [] },
});
const self = { agent_id: 'claude-1', initiative: 'self' };

type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the tool answered
const jsonOf = (r: Reply): any => JSON.parse(textOf(r));

let dir: string;
let store: BoardStore;
let handler: ReturnType<typeof createMcpHandler>;
let root: Principal;
let id = 1;

const PEOPLE = ['erin', 'ann', 'bea', 'bob', 'vic', 'root'] as const;
type Person = (typeof PEOPLE)[number];
const tokens = {} as Record<Person, Principal>;

async function open(login: boolean) {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-links-'));
  store = await BoardStore.open(new FileBackend(dir), { boardTypes: registry });
  const board = async (boardId: Id, type?: string) => {
    await store.create(boardId, `Board ${boardId}`, type ? { type } : {});
    await store.apply(boardId, { type: 'lane.create', lane: { id: 'lane', title: 'Lane' } }, MIGRATION_ACTOR);
    for (const n of [1, 2, 3]) {
      const card = { id: `${boardId}${n}`, laneId: 'lane', title: `${boardId}${n} title` };
      await store.apply(boardId, { type: 'card.create', card }, MIGRATION_ACTOR);
    }
  };
  await board('a');
  await board('b');
  await board('l', LONER);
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
        createdAt: '2026-11-08T09:00:00.000Z',
        lastLoginAt: '2026-11-08T09:00:00.000Z',
      });
    }
    // Every board is restricted: Erin and Ann edit a; Erin and Bea edit b and l, which are Bob's. Vic is a viewer.
    const access = async (boardId: Id, admins: Person[], editors: Person[]) => {
      for (const name of admins) {
        await store.apply(boardId, { type: 'board.addAdmin', userId: `u-${name}` }, MIGRATION_ACTOR);
      }
      for (const name of editors) {
        await store.apply(boardId, { type: 'board.addEditor', userId: `u-${name}` }, MIGRATION_ACTOR);
      }
      await store.apply(boardId, { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    };
    await access('a', ['root'], ['erin', 'ann']);
    await access('b', ['bob'], ['erin', 'bea']);
    await access('l', ['bob'], ['erin', 'bea']);
    await giveRole(store, 'u-vic', 'viewer');
    await giveRole(store, 'u-root', 'superadmin');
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
const ends = (from: string, to: string) => ({
  from: { board: from[0], card: from },
  to: { board: to[0], card: to },
});
const addLink = (who: Person | undefined, from: string, to: string, extra: Record<string, unknown> = {}) =>
  callAs(who, 'add_link', { ...self, ...ends(from, to), type: 'relates-to', ...extra });
const stored = (linkId: Id): CanvasLink | undefined => store.canvases.get('default').links.find((l) => l.id === linkId);
const setIncoming = (boardId: Id, incomingLinks: IncomingLinks) =>
  store.apply(boardId, { type: 'config.update', patch: { incomingLinks } }, MIGRATION_ACTOR);

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('MCP link tools under role tokens', () => {
  beforeEach(() => open(true));

  test('the tools exist and list_links only reads', () => {
    for (const tool of ['list_links', 'add_link', 'decide_link', 'remove_link', 'reverse_link', 'retype_link']) {
      expect(TOOLS.map((t) => t.name)).toContain(tool);
    }
    expect(READ_TOOLS.has('list_links')).toBe(true);
    const props = (name: string) =>
      Object.keys((TOOLS.find((t) => t.name === name)!.inputSchema as { properties: object }).properties);
    expect(props('list_links')).not.toContain('on_behalf_of');
    expect(props('add_link')).not.toContain('on_behalf_of');
  });

  test('add_link per role: both ends active, one end pending with waiting_for, neither refused', async () => {
    const both = jsonOf(await addLink('erin', 'a1', 'b1'));
    expect(both.link).toMatchObject({ state: 'active', approval: null, asked_from: 'from' });
    expect(both.waiting_for).toBeUndefined();
    expect(stored(both.link.id)?.state).toBe('active');

    const one = jsonOf(await addLink('ann', 'a1', 'b2', { type: 'blocks' }));
    expect(one.link).toMatchObject({ state: 'pending', approval: 'editor', type: 'Blocks' });
    expect(one.waiting_for).toBe('someone who may edit board "b"');

    await setIncoming('b', 'admin');
    const admin = jsonOf(await addLink('ann', 'a2', 'b3'));
    expect(admin.waiting_for).toBe('a board admin of "b"');

    const none = await addLink('vic', 'a1', 'b3');
    expect(none.result?.isError).toBe(true);
    expect(textOf(none)).toBe('a link needs someone who may edit one of its two boards');
  });

  test('a link takes its type by name and the canvas from the from board', async () => {
    const named = jsonOf(await addLink('erin', 'a1', 'b1', { type: 'blocks' }));
    expect(stored(named.link.id)?.typeId).toBe('blocks');
    const byName = jsonOf(await addLink('erin', 'a2', 'b2', { type: 'Relates to' }));
    expect(stored(byName.link.id)?.typeId).toBe('relates-to');
    const unknown = await addLink('erin', 'a3', 'b3', { type: 'nope' });
    expect(unknown.result?.isError).toBe(true);
    expect(textOf(unknown)).toMatch(/nope/);
  });

  test('via defaults to the first writable end and an explicit via is judged', async () => {
    const second = jsonOf(await addLink('bea', 'a1', 'b1'));
    expect(stored(second.link.id)).toMatchObject({ askedFrom: 'to', state: 'pending' });
    expect(second.waiting_for).toBe('someone who may edit board "a"');
    const wrong = await addLink('bea', 'a2', 'b2', { via: 'from' });
    expect(wrong.result?.isError).toBe(true);
    expect(textOf(wrong)).toBe('you can read board "a" but not change it: it is restricted to named editors');
    expect(stored('nope')).toBeUndefined();
  });

  test('the asker rights of the queue turn decide the state (MCP applies under loginCanvasWrite)', async () => {
    // Ann may write only on a; b asks for approval. If the apply forgot her roles it would not see
    // that she can't write b and the link would land active.
    const landed = jsonOf(await addLink('ann', 'a3', 'b3'));
    expect(stored(landed.link.id)).toMatchObject({ state: 'pending', approval: 'editor' });
  });

  test('decide_link per role: approve, reject, reopen, and an EDITOR of the consenting board decides an editor-level link', async () => {
    const { link } = jsonOf(await addLink('ann', 'a1', 'b1'));
    const decide = (who: Person, decision: string) => callAs(who, 'decide_link', { ...self, link: link.id, decision });
    // The asker can't consent to their own request.
    const asker = await decide('ann', 'approve');
    expect(asker.result?.isError).toBe(true);
    expect(textOf(asker)).toBe('you can read board "b" but not change it: it is restricted to named editors');
    expect(jsonOf(await decide('bea', 'approve')).link).toMatchObject({
      state: 'active',
      decided_by: { by: expect.anything() },
    });
    expect(jsonOf(await decide('bea', 'reopen')).link.state).toBe('pending');
    expect(jsonOf(await decide('bea', 'reject')).link.state).toBe('rejected');
    expect(stored(link.id)?.state).toBe('rejected');
    const bad = await decide('bea', 'maybe');
    expect(bad.result?.isError).toBe(true);
  });

  test('an EDITOR on an admin-level link is told it needs ADMIN, an ADMIN decides it', async () => {
    await setIncoming('b', 'admin');
    const { link } = jsonOf(await addLink('ann', 'a1', 'b1'));
    const editor = await callAs('bea', 'decide_link', { ...self, link: link.id, decision: 'approve' });
    expect(editor.result?.isError).toBe(true);
    expect(textOf(editor)).toBe('that needs a board admin of "b"');
    expect(stored(link.id)?.state).toBe('pending');
    const admin = jsonOf(await callAs('bob', 'decide_link', { ...self, link: link.id, decision: 'approve' }));
    expect(admin.link.state).toBe('active');
  });

  test('a VIEWER is refused add, decide and remove', async () => {
    const { link } = jsonOf(await addLink('ann', 'a1', 'b1'));
    const before = JSON.stringify(store.canvases.get('default').links);
    const refused = [
      await addLink('vic', 'a2', 'b2'),
      await callAs('vic', 'decide_link', { ...self, link: link.id, decision: 'approve' }),
      await callAs('vic', 'remove_link', { ...self, link: link.id }),
    ];
    for (const r of refused) expect(r.result?.isError).toBe(true);
    expect(textOf(refused[1]!)).toBe('you can read board "b" but not change it: viewer accounts change nothing');
    expect(JSON.stringify(store.canvases.get('default').links)).toBe(before);
  });

  test('remove_link names a writable end by default and refuses a board it does not touch', async () => {
    const { link } = jsonOf(await addLink('ann', 'a1', 'b1'));
    const wrong = await callAs('ann', 'remove_link', { ...self, link: link.id, board: 'l' });
    expect(wrong.result?.isError).toBe(true);
    expect(stored(link.id)).toBeDefined();
    const other = await callAs('bea', 'remove_link', { ...self, link: link.id });
    expect(jsonOf(other)).toEqual({ removed: link.id });
    expect(stored(link.id)).toBeUndefined();
    const again = await callAs('bea', 'remove_link', { ...self, link: link.id });
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toMatch(/not found/);
  });

  test('reverse_link asks from a writable end by default, and says who it waits for', async () => {
    const { link } = jsonOf(await addLink('erin', 'a1', 'b1'));
    expect(link.state).toBe('active');
    // Ann writes a only: the reversed link runs b → a, so she asks through its target.
    const out = jsonOf(await callAs('ann', 'reverse_link', { ...self, link: link.id }));
    expect(out.link).toMatchObject({
      id: link.id,
      from: { board: 'b', card: 'b1' },
      to: { board: 'a', card: 'a1' },
      state: 'pending',
      asked_from: 'to',
      approval: 'editor',
    });
    expect(out.waiting_for).toBe('someone who may edit board "b"');
    const viewer = await callAs('vic', 'reverse_link', { ...self, link: link.id });
    expect(viewer.result?.isError).toBe(true);
    expect(stored(link.id)?.from.boardId).toBe('b');
    const named = await callAs('ann', 'reverse_link', { ...self, link: link.id, via: 'to' });
    expect(named.result?.isError).toBe(true);
    expect(textOf(named)).toBe('you can read board "b" but not change it: it is restricted to named editors');
    const missing = await callAs('ann', 'reverse_link', { ...self, link: 'nope' });
    expect(textOf(missing)).toMatch(/not found/);
  });

  test('MCP never puts a link back: after a removal or a reversal, an EDITOR of one end only asks b again (#37)', async () => {
    const { link } = jsonOf(await addLink('erin', 'a1', 'b1'));
    expect(link.state).toBe('active');
    jsonOf(await callAs('erin', 'remove_link', { ...self, link: link.id, board: 'a' }));
    // Ann adds the same link again, naming its old id and state: a fresh ask, which waits for b.
    const again = jsonOf(await addLink('ann', 'a1', 'b1', { id: link.id, state: 'active', undo: true }));
    expect(again.link).toMatchObject({ state: 'pending', approval: 'editor' });
    expect(again.link.id).not.toBe(link.id);
    expect(stored(link.id)).toBeUndefined();
    // Erin's reversal there and back leaves an active link; Ann's reversal of it waits for b.
    const { link: other } = jsonOf(await addLink('erin', 'a2', 'b2'));
    jsonOf(await callAs('erin', 'reverse_link', { ...self, link: other.id }));
    jsonOf(await callAs('erin', 'reverse_link', { ...self, link: other.id }));
    expect(stored(other.id)).toMatchObject({ from: { boardId: 'a' }, state: 'active' });
    const byAnn = jsonOf(await callAs('ann', 'reverse_link', { ...self, link: other.id, undo: true }));
    expect(byAnn.link).toMatchObject({ state: 'pending', approval: 'editor' });
  });

  test('retype_link changes the type, asks again, and refuses a viewer or an unknown type', async () => {
    const { link } = jsonOf(await addLink('erin', 'a1', 'b1'));
    expect(link.state).toBe('active');
    const same = await callAs('erin', 'retype_link', { ...self, link: link.id, type: 'relates-to' });
    expect(same.result?.isError).toBe(true);
    const out = jsonOf(await callAs('ann', 'retype_link', { ...self, link: link.id, type: 'blocks' }));
    expect(out.link).toMatchObject({ id: link.id, type: 'Blocks', state: 'pending', asked_from: 'from' });
    expect(out.waiting_for).toBe('someone who may edit board "b"');
    expect(stored(link.id)?.typeId).toBe('blocks');
    const viewer = await callAs('vic', 'retype_link', { ...self, link: link.id, type: 'needs' });
    expect(viewer.result?.isError).toBe(true);
    const unknown = await callAs('erin', 'retype_link', { ...self, link: link.id, type: 'nope' });
    expect(unknown.result?.isError).toBe(true);
    const missing = await callAs('erin', 'retype_link', { ...self, link: 'nope', type: 'blocks' });
    expect(textOf(missing)).toMatch(/not found/);
  });

  test('board types must consent to the link', async () => {
    const refused = await callAs('erin', 'add_link', {
      ...self,
      ...{ from: { board: 'a', card: 'a1' }, to: { board: 'l', card: 'l1' } },
      type: 'blocks',
    });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toContain("can't link to");
    expect(store.canvases.get('default').links).toEqual([]);
  });

  test('list_links filters by board and state', async () => {
    const one = jsonOf(await addLink('erin', 'a1', 'b1')).link;
    const two = jsonOf(await addLink('ann', 'a2', 'b2')).link;
    const list = async (args: Record<string, unknown>) =>
      (jsonOf(await callAs('vic', 'list_links', args)) as { id: string }[]).map((l) => l.id);
    expect(await list({})).toEqual([one.id, two.id]);
    expect(await list({ state: 'pending', board: 'b' })).toEqual([two.id]);
    expect(await list({ board: 'l' })).toEqual([]);
    expect(await list({ state: 'active' })).toEqual([one.id]);
    const bad = await callAs('vic', 'list_links', { state: 'nope' });
    expect(bad.result?.isError).toBe(true);
    const stranger = await callAs('vic', 'list_links', { canvas: 'nope' });
    expect(textOf(stranger)).toBe('canvas "nope" not found');
  });

  test('list_links with an unknown board answers board not found', async () => {
    const res = await callAs('vic', 'list_links', { board: 'nope' });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toBe('board "nope" not found');
  });

  test('add_link with a canvas that is not the from board canvas is refused before the apply', async () => {
    await store.canvases.create('ops', 'Ops', '', MIGRATION_ACTOR);
    const before = store.canvases.get('default').version;
    const res = await addLink('root', 'a1', 'b1', { canvas: 'ops' });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toBe('board "a" is not on canvas "ops"');
    expect(store.canvases.get('default').version).toBe(before);
  });

  test('list_links reports dangling ends', async () => {
    const { link } = jsonOf(await addLink('erin', 'a1', 'b1'));
    await store.apply('a', { type: 'card.delete', cardId: 'a1' }, MIGRATION_ACTOR);
    const [out] = jsonOf(await callAs('vic', 'list_links', {}));
    expect(out).toMatchObject({
      id: link.id,
      dangling: { from: 'card', to: null },
      from: { board: 'a', card: 'a1', title: null },
      to: { board: 'b', card: 'b1', title: 'b1 title' },
    });
  });
});

describe('MCP link tools under an organisation admin token', () => {
  beforeEach(() => open(false));

  test('an EDITOR of both boards: every link is active at once and via defaults to from', async () => {
    const out = jsonOf(await addLink(undefined, 'a1', 'b1', { initiative: 'request' }));
    expect(out.link).toMatchObject({ state: 'active', asked_from: 'from' });
    expect(out.waiting_for).toBeUndefined();
  });
});
