import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Role, User } from '../../shared/accounts';
import { CommandError } from '../../shared/commands';
import { asPerson } from '../../shared/testing';
import type { ChangeEntry, Command } from '../../shared/types';
import { createApp } from '../app';
import { createGuards } from '../guards';
import { LiveHub } from '../live/hub';
import { createMcpHandler } from '../mcp';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { createAuthorize } from './authorize';
import { type Auth, createAuth } from './oidc';
import { createSessions } from './sessions';
import { giveRole } from './testing';
import { createToken, revokeToken } from './tokens';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const START = '2026-10-31T06:17:48.551Z';

let dir: string;
let backend: FileBackend;
let store: BoardStore;
let auth: Auth;
let app: Hono;
let now: string;
let hub: LiveHub;

const later = (ms: number) => new Date(Date.parse(START) + ms).toISOString();

beforeEach(async () => {
  now = START;
  dir = await mkdtemp(join(tmpdir(), 'sab-tokens-'));
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend);
  auth = createAuth({
    config: {
      host: '127.0.0.1',
      port: 4020,
      publicUrl: PUBLIC_URL,
      oidc: { issuer: 'https://login.example.com/tenant', clientId: 'id', clientSecret: 'secret' },
      storage: `file:${dir}`,
    },
    store,
    now: () => now,
  });
  const authorize = createAuthorize(store);
  hub = new LiveHub(store, { auth, guards: createGuards({ port: 4020, publicUrl: PUBLIC_URL }), authorize });
  app = createApp(store, {
    authorize,
    port: 4020,
    publicUrl: PUBLIC_URL,
    auth,
    live: hub,
    mcp: createMcpHandler(store, { baseUrl: PUBLIC_URL, auth, live: hub, authorize }),
  });
  await store.create('b1', 'Board');
  const setup: Command[] = [
    { type: 'config.update', patch: { people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }] } },
    { type: 'lane.create', lane: { id: 'lane-a', title: 'Feeds' } },
    { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'One' } },
    { type: 'card.create', card: { id: 'c2', laneId: 'lane-a', title: 'Two' } },
    { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' } },
  ];
  for (const command of setup) await store.apply('b1', command, asPerson);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const userOf = (role: Role): User => ({
  id: `u-${role}`,
  issuer: 'https://login.example.com/tenant',
  subject: `sub-${role}`,
  email: null,
  name: `${role} Person`,
  role,
  disabled: false,
  createdAt: START,
  lastLoginAt: START,
});

/** A stored user with a real token. */
async function ownerOf(role: Role) {
  await backend.accounts.putUser(userOf(role));
  await giveRole(store, `u-${role}`, role === 'admin' ? 'superadmin' : role);
  const user = (await backend.accounts.getUser(`u-${role}`)) as User;
  const { record, secret } = await createToken(backend.accounts, user.id, 'my agent');
  return { user, record, secret };
}
/** Down to a viewer: the account's kind. */
async function demoteToViewer(userId: string) {
  await giveRole(store, userId, 'viewer');
}
const stored = async (secret: string) =>
  backend.accounts.getTokenByHash(createHash('sha256').update(secret).digest('hex'));
const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.request(`${PUBLIC_URL}${path}`, { method, headers: { host: HOST, ...headers } });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`${PUBLIC_URL}${path}`, {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const command = (secret: string, cmd: Command, extra: object = {}) =>
  post('/api/boards/b1/commands', { command: cmd, ...extra }, bearer(secret));

let nextId = 1;
const rpc = (secret: string, method: string, params?: unknown) =>
  post('/mcp', { jsonrpc: '2.0', id: nextId++, method, params }, bearer(secret));
type ToolReply = { result: { content: { text: string }[]; isError?: boolean } };
const call = async (secret: string, name: string, args: Record<string, unknown>) => {
  const res = await rpc(secret, 'tools/call', { name, arguments: args });
  expect(res.status).toBe(200);
  return (await res.json()) as ToolReply;
};
const textOf = (r: ToolReply) => r.result.content[0]?.text ?? '';
const lastChange = () => store.changes('b1').at(-1) as ChangeEntry;
const peopleIds = () => store.get('b1').people.map((p) => p.id);
const version = () => store.get('b1').version;

const request = { agent_id: 'claude-1', initiative: 'request' };
const WRITES: [string, Record<string, unknown>][] = [
  ['create_card', { board: 'b1', lane: 'lane-a', title: 'New' }],
  ['update_card', { board: 'b1', card: 'c1', changes: { title: 'Renamed' } }],
  ['set_status', { board: 'b1', card: 'c1', status: 'done' }],
  ['move_card', { board: 'b1', card: 'c1', lane: 'lane-a' }],
  ['add_relation', { board: 'b1', type: 'blocks', from: 'c2', to: 'c1' }],
  ['remove_relation', { board: 'b1', relation: 'r1' }],
  ['add_note', { board: 'b1', card: 'c1', text: 'A note' }],
  ['create_lane', { board: 'b1', title: 'Another' }],
  ['add_value_card', { board: 'b1', lane: 'lane-a', title: 'A goal' }],
];

/** Ways to pass for someone: the login id prefix and the seeded person's id and name, whatever the case or spacing. */
const PERSON_LIKE = ['u-ada', 'U-Ada', ' u-ada', 'p-dylan', 'P-DYLAN', 'Dylan', 'dylan', ' Dylan '];

/** Reads until the stream ends, failing rather than hanging when it never does. */
async function untilEnd(res: Response): Promise<void> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), deadline - Date.now()));
    const next = await Promise.race([reader.read(), timeout]);
    if (next === 'timeout') break;
    if (next.done) return;
  }
  throw new Error('the stream did not end');
}

describe('createToken', () => {
  test('gives a sat_ secret of 256 bits once and stores only its SHA-256', async () => {
    const { user, record, secret } = await ownerOf('editor');
    expect(secret).toMatch(/^sat_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(secret.slice(4), 'base64url')).toHaveLength(32);
    expect(record).toMatchObject({ userId: user.id, name: 'my agent', lastUsedAt: null, revokedAt: null });
    expect(record.hash).toBe(createHash('sha256').update(secret).digest('hex'));
    expect(JSON.stringify(record)).not.toContain(secret.slice(4));
    expect(await stored(secret)).toEqual(record);
    expect((await ownerOf('admin')).secret).not.toBe(secret);
  });

  test('refuses a blank name', async () => {
    await expect(createToken(backend.accounts, 'u-x', '  ')).rejects.toBeInstanceOf(CommandError);
  });

  test('keeps the name trimmed and refuses one over 100 characters', async () => {
    const user = userOf('viewer');
    await backend.accounts.putUser(user);
    const { record } = await createToken(backend.accounts, user.id, `  ${'x'.repeat(100)}  `);
    expect(record.name).toBe('x'.repeat(100));
    await expect(createToken(backend.accounts, user.id, 'x'.repeat(101))).rejects.toMatchObject({ code: 'invalid' });
  });

  test('refuses a missing or disabled user and stores nothing', async () => {
    await expect(createToken(backend.accounts, 'u-nobody', 'agent')).rejects.toMatchObject({ code: 'not_found' });
    const user = { ...userOf('editor'), disabled: true };
    await backend.accounts.putUser(user);
    await expect(createToken(backend.accounts, user.id, 'agent')).rejects.toMatchObject({ code: 'forbidden' });
    expect(await backend.accounts.listTokens(user.id)).toEqual([]);
    expect(await backend.accounts.listTokens('u-nobody')).toEqual([]);
  });
});

describe('Authorization: Bearer', () => {
  test('authenticates REST and /mcp as the owner, marked as a token', async () => {
    const { user, record, secret } = await ownerOf('viewer');
    const principal = await auth.authenticate(new Request(`${PUBLIC_URL}/`, { headers: bearer(secret) }));
    expect(principal).toEqual({ user, via: 'token', tokenId: record.id });
    expect((await get('/api/boards', bearer(secret))).status).toBe(200);
    expect((await rpc(secret, 'ping')).status).toBe(200);
  });

  test('missing, unknown, malformed or revoked gives 401 on REST and /mcp', async () => {
    const { user, record, secret } = await ownerOf('admin');
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    const headers: Record<string, string>[] = [
      {},
      bearer(`sat_${'A'.repeat(43)}`),
      bearer('not-a-token'),
      bearer(`${secret} extra`),
      { authorization: 'Bearer' },
      { authorization: `Basic ${secret}` },
      { authorization: secret },
      bearer(secret),
    ];
    for (const h of headers) {
      expect((await get('/api/boards', h)).status).toBe(401);
      expect((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, h)).status).toBe(401);
    }
  });

  test('a session cookie does not open /mcp, and does not rescue a bad token on REST', async () => {
    const { user, secret } = await ownerOf('admin');
    const session = await createSessions(backend.accounts, () => now).start(user.id);
    const cookie = { cookie: `sab_session=${session}` };
    expect((await get('/api/boards', cookie)).status).toBe(200);
    expect((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, cookie)).status).toBe(401);
    expect((await get('/api/boards', { ...cookie, ...bearer('nope') })).status).toBe(401);
    expect(
      (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { ...cookie, ...bearer(secret) })).status,
    ).toBe(200);
  });

  test('/mcp has no stream: GET and HEAD answer 405 with a token and 401 without', async () => {
    const { secret } = await ownerOf('editor');
    for (const method of ['GET', 'HEAD', 'DELETE']) {
      expect((await get('/mcp', bearer(secret), method)).status).toBe(405);
      expect((await get('/mcp', {}, method)).status).toBe(401);
    }
  });

  test('a disabled owner’s token stops working, on REST and /mcp', async () => {
    const { user, secret } = await ownerOf('admin');
    await backend.accounts.putUser({ ...user, disabled: true });
    expect((await get('/api/boards', bearer(secret))).status).toBe(401);
    expect((await rpc(secret, 'tools/list')).status).toBe(401);
  });

  test('only Bearer decides alone: another scheme goes by the cookie', async () => {
    const { user } = await ownerOf('admin');
    const session = await createSessions(backend.accounts, () => now).start(user.id);
    const cookie = { cookie: `sab_session=${session}` };
    const basic = { authorization: 'Basic dXNlcjpwYXNz' };
    expect((await get('/api/boards', { ...cookie, ...basic })).status).toBe(200);
    expect((await get('/api/boards', basic)).status).toBe(401);
    for (const bad of ['Bearer', 'bearer nope', 'BEARER nope extra']) {
      expect((await get('/api/boards', { ...cookie, authorization: bad })).status).toBe(401);
    }
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await post('/mcp', ping, { ...cookie, ...basic })).status).toBe(401);
  });

  test('a failing mark of use does not fail the request', async () => {
    const { user, secret } = await ownerOf('editor');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(backend.accounts, 'touchToken').mockRejectedValueOnce(new Error('disk full'));
    expect((await get('/api/boards', bearer(secret))).status).toBe(200);
    expect(logged).toHaveBeenCalledOnce();
    expect(JSON.stringify(logged.mock.calls)).not.toContain(secret);

    const session = await createSessions(backend.accounts, () => now).start(user.id);
    now = later(60 * 60 * 1000);
    vi.spyOn(backend.accounts, 'touchSession').mockRejectedValueOnce(new Error('disk full'));
    expect((await get('/api/boards', { cookie: `sab_session=${session}` })).status).toBe(200);
    expect(logged).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(session);
  });

  test('a secret reaches no log on a refused request', async () => {
    const spies = (['log', 'warn', 'error', 'info'] as const).map((m) => vi.spyOn(console, m));
    const secret = `sat_${'B'.repeat(43)}`;
    expect((await rpc(secret, 'ping')).status).toBe(401);
    expect((await get('/api/boards', bearer(`${secret} extra`))).status).toBe(401);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(secret);
  });

  test('lastUsedAt updates at most once a minute, and not for a refused token', async () => {
    const { user, record, secret } = await ownerOf('editor');
    const touch = vi.spyOn(backend.accounts, 'touchToken');
    await get('/api/boards', bearer(secret));
    expect((await stored(secret))?.lastUsedAt).toBe(START);
    now = later(59_999);
    await get('/api/boards', bearer(secret));
    expect((await stored(secret))?.lastUsedAt).toBe(START);
    expect(touch).toHaveBeenCalledTimes(1);
    now = later(60_000);
    await get('/api/boards', bearer(secret));
    expect((await stored(secret))?.lastUsedAt).toBe(later(60_000));
    expect(touch).toHaveBeenCalledTimes(2);

    now = later(120_000);
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    await get('/api/boards', bearer(secret));
    expect(touch).toHaveBeenCalledTimes(2);
  });

  test('marking a token as used cannot bring back one revoked meanwhile', async () => {
    const { user, record, secret } = await ownerOf('editor');
    const getByHash = backend.accounts.getTokenByHash.bind(backend.accounts);
    vi.spyOn(backend.accounts, 'getTokenByHash').mockImplementationOnce(async (hash) => {
      const found = await getByHash(hash);
      await revokeToken(backend.accounts, record.id, user, auth.connections);
      return found;
    });
    await get('/api/boards', bearer(secret));
    expect((await stored(secret))?.revokedAt).not.toBeNull();
    expect((await get('/api/boards', bearer(secret))).status).toBe(401);
  });
});

describe('REST with a token', () => {
  const LANE: Command = { type: 'lane.create', lane: { id: 'lane-b', title: 'B' } };

  test('no actor, or a person actor, is the owner as a person', async () => {
    const { user, secret } = await ownerOf('editor');
    expect((await command(secret, LANE)).status).toBe(200);
    expect(lastChange().actor).toEqual({ kind: 'person', personId: user.id });
    expect(lastChange().principal).toBe(user.id);
    const other = { kind: 'person', personId: 'p-dylan' };
    expect((await command(secret, { ...LANE, lane: { title: 'C' } }, { actor: other })).status).toBe(200);
    expect(lastChange().actor).toEqual({ kind: 'person', personId: user.id });
  });

  test('an agent actor keeps agentId and initiative, and onBehalfOf is always the owner', async () => {
    const { user, secret } = await ownerOf('editor');
    const asked = { kind: 'agent', agentId: 'claude-1', initiative: 'request', onBehalfOf: 'p-dylan' };
    expect((await command(secret, LANE, { actor: asked })).status).toBe(200);
    expect(lastChange().actor).toEqual({ ...asked, onBehalfOf: user.id });
    const self = { kind: 'agent', agentId: 'claude-1', initiative: 'self' };
    expect((await command(secret, { ...LANE, lane: { title: 'C' } }, { actor: self })).status).toBe(200);
    expect(lastChange().actor).toEqual(self);
    expect(lastChange().principal).toBe(user.id);
    expect(peopleIds()).toContain(user.id);
  });

  test('a request needs no onBehalfOf; a malformed agent actor gives 400', async () => {
    const { user, secret } = await ownerOf('editor');
    const asked = { kind: 'agent', agentId: 'claude-1', initiative: 'request' };
    expect((await command(secret, LANE, { actor: asked })).status).toBe(200);
    expect(lastChange().actor).toEqual({ ...asked, onBehalfOf: user.id });
    const before = version();
    const bad = { kind: 'agent', agentId: ' ', initiative: 'self' };
    expect((await command(secret, LANE, { actor: bad })).status).toBe(400);
    expect(version()).toBe(before);
  });

  test('opening a board with a token does not join the roster; with a session it does', async () => {
    const { user, secret } = await ownerOf('editor');
    expect((await get('/api/boards/b1', bearer(secret))).status).toBe(200);
    expect(peopleIds()).not.toContain(user.id);
    const session = await createSessions(backend.accounts, () => now).start(user.id);
    expect((await get('/api/boards/b1', { cookie: `sab_session=${session}` })).status).toBe(200);
    expect(peopleIds()).toContain(user.id);
  });

  test.each(PERSON_LIKE)('an agent actor called %s gets 403', async (agentId) => {
    const { secret } = await ownerOf('editor');
    const before = store.get('b1').agents;
    const actor = { kind: 'agent', agentId, initiative: 'self' };
    expect((await command(secret, LANE, { actor })).status).toBe(403);
    expect(store.get('b1').agents).toEqual(before);
  });

  test.each(PERSON_LIKE)('an agent entry with the id or name %s gets 403, also inside a batch', async (value) => {
    const { user, secret } = await ownerOf('editor');
    // Board settings are a board ADMIN's: the agent rules are about what such a user may write.
    await giveRole(store, user.id, 'admin');
    const before = store.get('b1').agents;
    const patches: Command[] = [
      { type: 'config.update', patch: { agents: [{ id: value, name: 'Fine' }] } },
      { type: 'config.update', patch: { agents: [{ id: 'fine', name: value }] } },
    ];
    for (const patch of patches) {
      expect((await command(secret, patch)).status).toBe(403);
      expect((await command(secret, { type: 'batch', commands: [LANE, patch] })).status).toBe(403);
    }
    expect(store.get('b1').agents).toEqual(before);
  });

  test('renaming an agent to a person is refused, and a session is held to it too', async () => {
    const { user, secret } = await ownerOf('editor');
    // Board settings are a board ADMIN's: the agent rules are about what such a user may write.
    await giveRole(store, user.id, 'admin');
    const self = { kind: 'agent', agentId: 'claude-1', initiative: 'self' };
    expect((await command(secret, LANE, { actor: self })).status).toBe(200);
    const rename: Command = { type: 'config.update', patch: { agents: [{ id: 'claude-1', name: 'Dylan' }] } };
    expect((await command(secret, rename)).status).toBe(403);
    const session = await createSessions(backend.accounts, () => now).start(user.id);
    const res = await post('/api/boards/b1/commands', { command: rename }, { cookie: `sab_session=${session}` });
    expect(res.status).toBe(403);
    const fine: Command = { type: 'config.update', patch: { agents: [{ id: 'claude-1', name: 'Claude' }] } };
    expect((await command(secret, fine)).status).toBe(200);
  });

  test('a card’s new agent owner may not read as a person; a known agent may be owner', async () => {
    const { secret } = await ownerOf('editor');
    const create = (id: string): Command => ({
      type: 'card.create',
      card: { laneId: 'lane-a', title: 'Owned', owner: { kind: 'agent', id } },
    });
    const update: Command = { type: 'card.update', cardId: 'c1', patch: { owner: { kind: 'agent', id: 'u-ada' } } };
    expect((await command(secret, create('u-ada'))).status).toBe(403);
    expect((await command(secret, update)).status).toBe(403);
    expect((await command(secret, { type: 'batch', commands: [update] })).status).toBe(403);
    expect((await command(secret, create('claude-1'))).status).toBe(200);
    expect(store.get('b1').agents.map((a) => a.id)).toEqual(['claude-1']);
  });

  test('an agent entry already on the board may stay as it is', async () => {
    const { user, secret } = await ownerOf('editor');
    // Board settings are a board ADMIN's: the agent rules are about what such a user may write.
    await giveRole(store, user.id, 'admin');
    await store.apply('b1', { type: 'config.update', patch: { agents: [{ id: 'old', name: 'Dylan' }] } }, asPerson);
    const same: Command = { type: 'config.update', patch: { title: 'Same', agents: [{ id: 'old', name: 'Dylan' }] } };
    expect((await command(secret, same)).status).toBe(200);
    const self = { kind: 'agent', agentId: 'old', initiative: 'self' };
    expect((await command(secret, LANE, { actor: self })).status).toBe(403);
  });

  test('a viewer’s token gets 403 on a write and an admin’s may create a board', async () => {
    const viewer = await ownerOf('viewer');
    expect((await command(viewer.secret, LANE)).status).toBe(403);
    expect((await post('/api/boards', { id: 'b2', title: 'Two' }, bearer(viewer.secret))).status).toBe(403);
    const admin = await ownerOf('admin');
    expect((await post('/api/boards', { id: 'b2', title: 'Two' }, bearer(admin.secret))).status).toBe(201);
  });
});

describe('MCP with a token', () => {
  test('a viewer’s token reads, and every write is a tool error naming the role, with nothing written', async () => {
    const { secret } = await ownerOf('viewer');
    expect((await call(secret, 'list_boards', {})).result.isError).toBeUndefined();
    expect((await call(secret, 'list_canvases', {})).result.isError).toBeUndefined();
    expect((await call(secret, 'get_board', { board: 'b1' })).result.isError).toBeUndefined();
    expect((await call(secret, 'get_changes', { board: 'b1' })).result.isError).toBeUndefined();
    expect((await call(secret, 'list_people', { board: 'b1' })).result.isError).toBeUndefined();
    const before = version();
    for (const [name, args] of WRITES) {
      const reply = await call(secret, name, { ...request, ...args });
      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toMatch(/you can read board "b1" but not change it: viewer accounts change nothing/);
    }
    // Refused for the role whatever the rest of the call says.
    expect(textOf(await call(secret, 'create_card', { board: 'b1' }))).toMatch(/but not change it/);
    expect(version()).toBe(before);
    expect(peopleIds()).toEqual(['p-dylan']);
  });

  test('reads write nothing for an editor either', async () => {
    const { secret } = await ownerOf('editor');
    const before = version();
    await call(secret, 'list_boards', {});
    await call(secret, 'get_board', { board: 'b1' });
    await call(secret, 'get_changes', { board: 'b1' });
    await call(secret, 'list_people', { board: 'b1' });
    expect(version()).toBe(before);
  });

  test('a demoted owner’s token loses write immediately', async () => {
    const { user, secret } = await ownerOf('editor');
    const args = { ...request, board: 'b1', lane: 'lane-a', title: 'Mine' };
    expect((await call(secret, 'create_card', args)).result.isError).toBeUndefined();
    await demoteToViewer(user.id);
    const before = version();
    const reply = await call(secret, 'create_card', args);
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toMatch(/but not change it/);
    expect(version()).toBe(before);
  });

  test.each(WRITES)('%s logs the owner, joins the roster and goes through the roster check', async (name, args) => {
    const { user, secret } = await ownerOf('editor');
    const apply = vi.spyOn(store, 'apply');
    const reply = await call(secret, name, { ...request, ...args });
    expect(reply.result.isError).toBeUndefined();
    expect(peopleIds()).toContain(user.id);
    expect(lastChange().principal).toBe(user.id);
    expect(lastChange().actor).toEqual({
      kind: 'agent',
      agentId: 'claude-1',
      initiative: 'request',
      onBehalfOf: user.id,
    });
    const opts = apply.mock.calls.at(-1)?.[3];
    expect(opts?.principal).toBe(user.id);
    expect(opts?.check).toBeTypeOf('function');
  });

  test('on_behalf_of naming someone else is ignored', async () => {
    const { user, secret } = await ownerOf('editor');
    const args = { ...request, on_behalf_of: 'p-dylan', board: 'b1', lane: 'lane-a', title: 'Mine' };
    expect((await call(secret, 'create_card', args)).result.isError).toBeUndefined();
    expect(lastChange().actor).toEqual({
      kind: 'agent',
      agentId: 'claude-1',
      initiative: 'request',
      onBehalfOf: user.id,
    });
  });

  test('initiative self logs the owner as principal', async () => {
    const { user, secret } = await ownerOf('editor');
    const args = { agent_id: 'claude-1', initiative: 'self', board: 'b1', lane: 'lane-a', title: 'Mine' };
    expect((await call(secret, 'create_card', args)).result.isError).toBeUndefined();
    expect(lastChange().actor).toEqual({ kind: 'agent', agentId: 'claude-1', initiative: 'self' });
    expect(lastChange().principal).toBe(user.id);
  });

  test('a missing agent_id or initiative is still a tool error, and the owner does not join for it', async () => {
    const { user, secret } = await ownerOf('editor');
    const card = { board: 'b1', lane: 'lane-a', title: 'Mine' };
    expect((await call(secret, 'create_card', card)).result.isError).toBe(true);
    expect((await call(secret, 'create_card', { ...card, agent_id: 'a' })).result.isError).toBe(true);
    expect(peopleIds()).not.toContain(user.id);
  });

  test('an unseen agent_id registers as it does without login', async () => {
    const { secret } = await ownerOf('editor');
    const args = { agent_id: 'copilot-7', initiative: 'self', board: 'b1', lane: 'lane-a', title: 'Mine' };
    await call(secret, 'create_card', args);
    expect(store.get('b1').agents).toContainEqual({ id: 'copilot-7', name: 'copilot-7' });
  });

  test.each(PERSON_LIKE)('agent_id %s is a tool error with no card and no agent', async (agentId) => {
    const { secret } = await ownerOf('editor');
    const before = store.get('b1').cards.length;
    const args = { agent_id: agentId, initiative: 'self', board: 'b1', lane: 'lane-a', title: 'Mine' };
    const reply = await call(secret, 'create_card', args);
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toMatch(/reads as a person/);
    expect(store.get('b1').cards).toHaveLength(before);
    expect(store.get('b1').agents).toEqual([]);
  });

  test('agent_id may not be the owner’s own id or name, on their first write', async () => {
    const { user, secret } = await ownerOf('editor');
    for (const agent_id of [user.id, user.name, user.name.toUpperCase()]) {
      const args = { agent_id, initiative: 'self', board: 'b1', lane: 'lane-a', title: 'Mine' };
      expect((await call(secret, 'create_card', args)).result.isError).toBe(true);
    }
    expect(store.get('b1').agents).toEqual([]);
  });

  test('instructions no longer promise that a failure wrote nothing', async () => {
    const { secret } = await ownerOf('viewer');
    const init = (await (await rpc(secret, 'initialize', {})).json()) as { result: { instructions: string } };
    expect(init.result.instructions).not.toMatch(/nothing is\s+written/);
    expect(init.result.instructions).toMatch(/added your\s+token's owner/);
  });

  test('the owner can give a card to themselves on their first write', async () => {
    const { user, secret } = await ownerOf('editor');
    const args = { ...request, board: 'b1', lane: 'lane-a', title: 'Mine', owner: user.name };
    const reply = await call(secret, 'create_card', args);
    expect(reply.result.isError).toBeUndefined();
    expect(store.get('b1').cards.find((c) => c.title === 'Mine')?.owner).toEqual({ kind: 'person', id: user.id });
  });

  test('a principal is read per request, so a revoked token fails on its next one', async () => {
    const { user, record, secret } = await ownerOf('editor');
    expect((await rpc(secret, 'initialize', { protocolVersion: '2025-06-18' })).status).toBe(200);
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    expect((await rpc(secret, 'tools/list')).status).toBe(401);
  });

  test('a JSON-RPC batch answers to current access at every message', async () => {
    const { user, secret } = await ownerOf('editor');
    const apply = store.apply.bind(store);
    vi.spyOn(store, 'apply').mockImplementation(async (...args) => {
      const applied = await apply(...args);
      if (args[1].type === 'card.create') await demoteToViewer(user.id);
      return applied;
    });
    const message = (id: number, title: string) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'create_card', arguments: { ...request, board: 'b1', lane: 'lane-a', title } },
    });
    const res = await post('/mcp', [message(1, 'First'), message(2, 'Second')], bearer(secret));
    const replies = (await res.json()) as ToolReply[];
    expect(replies[0]?.result.isError).toBeUndefined();
    expect(replies[1]?.result.isError).toBe(true);
    expect(store.get('b1').cards.map((c) => c.title)).not.toContain('Second');
  });

  test('a token revoked during a batch keeps the replies so far and gets errors for the rest', async () => {
    const { user, record, secret } = await ownerOf('editor');
    const apply = store.apply.bind(store);
    vi.spyOn(store, 'apply').mockImplementation(async (...args) => {
      const applied = await apply(...args);
      if (args[1].type === 'card.create') await revokeToken(backend.accounts, record.id, user, auth.connections);
      return applied;
    });
    const message = (id: number, title: string) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'create_card', arguments: { ...request, board: 'b1', lane: 'lane-a', title } },
    });
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    const res = await post(
      '/mcp',
      [message(1, 'First'), message(2, 'Second'), note, message(3, 'Third')],
      bearer(secret),
    );
    expect(res.status).toBe(200);
    const replies = (await res.json()) as (ToolReply & { id: number; error?: { message: string } })[];
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(replies[0]?.result.isError).toBeUndefined();
    expect(replies[1]?.error?.message).toMatch(/sign in/);
    expect(replies[2]?.error?.message).toMatch(/sign in/);
    const titles = store.get('b1').cards.map((c) => c.title);
    expect(titles).toContain('First');
    expect(titles).not.toContain('Second');
    expect(titles).not.toContain('Third');
  });

  test('instructions say the token owner is who asked, and no schema takes on_behalf_of', async () => {
    const { secret } = await ownerOf('viewer');
    const init = (await (await rpc(secret, 'initialize', {})).json()) as { result: { instructions: string } };
    expect(init.result.instructions).toMatch(/records the owner of your token/i);
    const list = (await (await rpc(secret, 'tools/list')).json()) as {
      result: { tools: { name: string; inputSchema: { required: string[]; properties: object } }[] };
    };
    const create = list.result.tools.find((t) => t.name === 'create_card');
    expect(create?.inputSchema.required).not.toContain('on_behalf_of');
    expect(create?.inputSchema.properties).not.toHaveProperty('on_behalf_of');
  });
});

describe('revokeToken', () => {
  test('only a orgAdmin revokes another user’s token', async () => {
    const { record, secret } = await ownerOf('editor');
    // Another editor, and a stage-2 admin role without the organisation admin flag, are refused.
    for (const other of [
      { ...userOf('editor'), id: 'u-other' },
      { ...userOf('admin'), orgAdmin: false },
    ]) {
      await expect(revokeToken(backend.accounts, record.id, other, auth.connections)).rejects.toMatchObject({
        code: 'forbidden',
        message: "only a token's owner or an organisation admin may revoke it",
      });
    }
    expect((await stored(secret))?.revokedAt).toBeNull();
    await revokeToken(backend.accounts, record.id, { ...userOf('viewer'), orgAdmin: true }, auth.connections);
    expect((await stored(secret))?.revokedAt).not.toBeNull();
  });

  test('the owner may revoke their own', async () => {
    const { user, record, secret } = await ownerOf('editor');
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    expect((await stored(secret))?.revokedAt).not.toBeNull();
  });

  test('revoking twice is harmless and keeps the first time', async () => {
    const { user, record, secret } = await ownerOf('editor');
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    const first = await stored(secret);
    await new Promise((r) => setTimeout(r, 2));
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    expect(await stored(secret)).toEqual(first);
  });

  test('an unknown token is not found', async () => {
    await expect(revokeToken(backend.accounts, 't-none', userOf('admin'), auth.connections)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  test('revoking a token closes its open streams, and only those', async () => {
    const { user, record, secret } = await ownerOf('editor');
    const other = await createToken(backend.accounts, user.id, 'other');
    const closed = await get('/api/boards/b1/events', bearer(secret));
    const open = await get('/api/boards/b1/events', bearer(other.secret));
    expect(closed.status).toBe(200);
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    await untilEnd(closed);
    const reader = (open.body as ReadableStream<Uint8Array>).getReader();
    const still = await Promise.race([
      reader.read().then(() => 'ended'),
      new Promise((r) => setTimeout(() => r('open'), 50)),
    ]);
    expect(still).toBe('open');
    await reader.cancel();
  });

  test('disabling the owner closes their token streams through closeUser', async () => {
    const { user, secret } = await ownerOf('editor');
    const stream = await get('/api/boards/b1/events', bearer(secret));
    expect(stream.status).toBe(200);
    auth.connections.closeUser(user.id);
    await untilEnd(stream);
  });

  test('a token revoked before its stream starts gets no stream', async () => {
    const { user, record, secret } = await ownerOf('editor');
    await revokeToken(backend.accounts, record.id, user, auth.connections);
    expect((await get('/api/boards/b1/events', bearer(secret))).status).toBe(401);
  });
});

describe('presence with a token', () => {
  const agentActor = { kind: 'agent', agentId: 'claude-1', initiative: 'self' };
  const presence = (secret: string, body: unknown) => post('/api/boards/b1/presence', body, bearer(secret));

  test('a viewer token is refused', async () => {
    const { secret } = await ownerOf('viewer');
    expect((await presence(secret, { actor: agentActor, cardId: 'c1' })).status).toBe(403);
    expect(hub.presenceOf('b1')).toEqual([]);
    const tool = await call(secret, 'set_presence', { board: 'b1', card: 'c1', ...request });
    expect(tool.result.isError).toBe(true);
    expect(hub.presenceOf('b1')).toEqual([]);
  });

  test('an editor token with a person actor, or none, is refused', async () => {
    const { secret } = await ownerOf('editor');
    expect((await presence(secret, { actor: { kind: 'person', personId: 'p-dylan' }, cardId: 'c1' })).status).toBe(400);
    expect((await presence(secret, { cardId: 'c1' })).status).toBe(400);
    expect(hub.presenceOf('b1')).toEqual([]);
  });

  test('an editor token shows its agent, on behalf of the token owner', async () => {
    const { secret } = await ownerOf('editor');
    expect((await presence(secret, { actor: agentActor, cardId: 'c1', doing: 'Reading' })).status).toBe(200);
    expect(hub.presenceOf('b1')).toEqual([
      expect.objectContaining({ key: 'agent:claude-1', cardIds: ['c1'], doing: 'Reading' }),
    ]);
    const tool = await call(secret, 'set_presence', { board: 'b1', card: 'c2', ...request });
    expect(tool.result.isError).toBeFalsy();
    expect(hub.presenceOf('b1')[0]?.cardIds).toEqual(['c2']);
  });

  test('an agent that reads as a person is refused on REST and MCP, and shows nothing', async () => {
    const { secret } = await ownerOf('editor');
    for (const agentId of ['Dylan', 'u-ada', ' p-dylan ']) {
      expect((await presence(secret, { actor: { ...agentActor, agentId }, cardId: 'c1' })).status).toBe(403);
      const tool = await call(secret, 'set_presence', { board: 'b1', card: 'c1', ...request, agent_id: agentId });
      expect(tool.result.isError).toBe(true);
    }
    expect(hub.presenceOf('b1')).toEqual([]);
  });

  test('set_presence does not put the token owner on the roster', async () => {
    const { secret } = await ownerOf('editor');
    const before = peopleIds();
    await call(secret, 'set_presence', { board: 'b1', card: 'c1', ...request });
    expect(hub.presenceOf('b1')).toHaveLength(1);
    expect(peopleIds()).toEqual(before);
    expect(peopleIds()).not.toContain('u-editor');
  });
});
