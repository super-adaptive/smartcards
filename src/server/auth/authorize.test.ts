import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../../shared/accounts';
import type { CanvasCommand } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import { canvasCommandNeeds, ROLE_DENIED } from '../../shared/permissions';
import type { Actor, Command } from '../../shared/types';
import { loginCanvasWrite } from '../canvasStore';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { createOrgState, type OrgState, type OrgTimers } from '../org';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { type Authorize, createAuthorize, RoleDenied } from './authorize';
import type { Principal } from './oidc';
import { ensureOnRoster, loginWrite } from './roster';
import { giveRole } from './testing';

const LANE: Command = { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } };
const createCard = (id: string): Command => ({ type: 'card.create', card: { id, title: id, laneId: 'lane-a' } });
const SETTINGS: Command = { type: 'config.update', patch: { title: 'Renamed' } };

let dir: string;
let backend: FileBackend;
let store: BoardStore;
let guard: Authorize;
let org: OrgState;
/** The clock of the store and the organisation, moved by the tests. */
let now: string;
let timers: { fn: () => void; at: number }[];

const userOf = (id: string, extra: Partial<User> = {}): User => ({
  id,
  issuer: 'https://login.example.com/tenant',
  subject: `sub-${id}`,
  email: null,
  name: id,
  role: 'viewer',
  disabled: false,
  createdAt: '2026-11-11T09:00:00.000Z',
  lastLoginAt: '2026-11-11T09:00:00.000Z',
  orgAdmin: false,
  kind: 'member',
  ...extra,
});

const users = {
  root: userOf('u-root', { orgAdmin: true }),
  bob: userOf('u-bob'),
  carol: userOf('u-carol'),
  frank: userOf('u-frank'),
  dana: userOf('u-dana'),
  viewer: userOf('u-viewer', { kind: 'viewer' }),
  disabled: userOf('u-disabled', { disabled: true }),
};

const asPrincipal = (user: User): Principal => ({ user, via: 'session' });
const personOf = (user: User): Actor => ({ kind: 'person', personId: user.id });

async function refusal(run: () => unknown): Promise<CommandError> {
  try {
    await run();
  } catch (e) {
    if (e instanceof CommandError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
}

/** Makes the next commit of `method` wait until the returned function is called. */
function holdNext(method: 'commit' | 'commitCanvas'): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = backend[method].bind(backend) as (...args: unknown[]) => Promise<void>;
  vi.spyOn(backend, method).mockImplementationOnce(async (...args: unknown[]) => {
    await gate;
    return original(...args);
  });
  return release;
}

const fakeTimers: OrgTimers = {
  set(fn, ms) {
    const t = { fn, at: Date.parse(now) + ms };
    timers.push(t);
    return t;
  },
  clear(handle) {
    timers = timers.filter((t) => t !== handle);
  },
};

const migrate = (boardId: string, command: Command) => store.apply(boardId, command, MIGRATION_ACTOR);

beforeEach(async () => {
  now = '2026-11-11T10:00:00.000Z';
  timers = [];
  dir = await mkdtemp(join(tmpdir(), 'sab-authorize-'));
  backend = new FileBackend(dir);
  store = await BoardStore.open(backend, { now: () => now });
  org = await createOrgState(store.accounts, () => now, fakeTimers);
  store.attachOrg(org);
  guard = createAuthorize(store);
  for (const user of Object.values(users)) await store.accounts.putUser(user);
  // `open` lets every member edit; `network-fleet` is restricted to its named editors. Bob is admin of both.
  for (const id of ['open', 'network-fleet']) {
    await store.create(id, id);
    await migrate(id, LANE);
    await migrate(id, { type: 'board.addAdmin', userId: users.bob.id });
  }
  await migrate('network-fleet', { type: 'board.setEditing', editing: 'named' });
  await migrate('network-fleet', { type: 'board.addEditor', userId: users.carol.id });
  await store.canvases.apply('default', { type: 'canvas.addAdmin', userId: users.dana.id }, MIGRATION_ACTOR);
});
afterEach(async () => {
  vi.restoreAllMocks();
  org.close();
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

const onBoard = (boardId: string) => ({ canvasId: 'default', boardId });

describe('the guard on board access (R14, R15)', () => {
  test('a member edits an open board and is refused on a named one, which they still read', async () => {
    const frank = asPrincipal(users.frank);
    expect(guard.roleOn(users.frank, onBoard('open'))).toEqual({ canvas: 'member', board: 'editor', orgAdmin: false });
    expect(() => guard.authorize(frank, onBoard('open'), 'write')).not.toThrow();
    expect(() => guard.boardCommand(users.frank, store.get('open'), createCard('c1'))).not.toThrow();
    expect(guard.roleOn(users.frank, onBoard('network-fleet')).board).toBe('viewer');
    expect(() => guard.authorize(frank, onBoard('network-fleet'), 'read')).not.toThrow();
    const e = await refusal(() => guard.boardCommand(users.frank, store.get('network-fleet'), createCard('c1')));
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(e instanceof RoleDenied && e.need).toEqual({ action: 'write', on: { boardId: 'network-fleet' } });
  });

  test('a named editor edits the restricted board, and only its board admin changes its settings', async () => {
    expect(() => guard.boardCommand(users.carol, store.get('network-fleet'), createCard('c1'))).not.toThrow();
    expect((await refusal(() => guard.boardCommand(users.carol, store.get('network-fleet'), SETTINGS))).code).toBe(
      'forbidden',
    );
    expect(() => guard.boardCommand(users.bob, store.get('network-fleet'), SETTINGS)).not.toThrow();
  });

  test('a canvas admin is not a board admin', async () => {
    const e = await refusal(() => guard.boardCommand(users.dana, store.get('open'), SETTINGS));
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    // They arrange any board and manage the canvas.
    const doc = store.canvases.get('default');
    expect(() =>
      guard.canvasCommand(users.dana, doc, { type: 'canvas.placeBoard', boardId: 'open', x: 0, y: 0 }),
    ).not.toThrow();
    expect(() => guard.canvasCommand(users.dana, doc, { type: 'canvas.update', patch: { name: 'X' } })).not.toThrow();
    // A board admin arranges their own board, and nothing else of the canvas.
    expect(() =>
      guard.canvasCommand(users.bob, doc, { type: 'canvas.placeBoard', boardId: 'open', x: 0, y: 0 }),
    ).not.toThrow();
    const area = await refusal(() =>
      guard.canvasCommand(users.bob, doc, { type: 'canvas.update', patch: { name: 'X' } }),
    );
    expect(area instanceof RoleDenied && area.need).toEqual({ action: 'manageCanvas', on: 'canvas' });
    expect(area instanceof RoleDenied && area.canvasId).toBe('default');
  });

  test('a viewer-kind account on an access list never writes (Review focus 3)', async () => {
    await store.accounts.putUser({ ...users.carol, kind: 'viewer' });
    const listed = { ...users.carol, kind: 'viewer' as const };
    expect(guard.roleOn(listed, onBoard('network-fleet')).board).toBe('viewer');
    expect((await refusal(() => guard.boardCommand(listed, store.get('network-fleet'), createCard('c1')))).code).toBe(
      'forbidden',
    );
    const viewer = await refusal(() => guard.boardCommand(users.viewer, store.get('open'), createCard('c1')));
    expect([viewer.code, viewer.message]).toEqual(['forbidden', ROLE_DENIED]);
    // The refusal knows it was a viewer account, so MCP can say why (Ruling T4-b); a member's doesn't.
    expect(viewer instanceof RoleDenied && viewer.account).toBe('viewer');
    const member = await refusal(() => guard.boardCommand(users.frank, store.get('network-fleet'), createCard('c1')));
    expect(member instanceof RoleDenied && member.account).toBe('member');
    const create = await refusal(() =>
      guard.authorize(asPrincipal(users.viewer), { canvasId: 'default' }, 'createBoard'),
    );
    expect(create instanceof RoleDenied && create.account).toBe('viewer');
  });

  test('everyone signed in reads every canvas (R16); a disabled account has no role', async () => {
    for (const user of [users.frank, users.viewer, users.root]) {
      expect(guard.readableCanvases(asPrincipal(user))('default'), user.id).toBe(true);
    }
    expect(guard.roleOn(users.disabled, onBoard('open'))).toEqual({ canvas: null, board: null, orgAdmin: false });
    const e = await refusal(() => guard.authorize(asPrincipal(users.disabled), onBoard('open'), 'read'));
    expect([e.code, e.message]).toEqual(['not_found', 'board "open" not found']);
    expect(guard.readableCanvases(asPrincipal(users.disabled))('default')).toBe(false);
  });

  test('a deleted canvas is gone except for its canvas admins, who may restore it', async () => {
    await store.canvases.create('ops', 'Ops', '', MIGRATION_ACTOR, { admin: users.dana.id });
    await store.canvases.apply('ops', { type: 'canvas.delete' }, MIGRATION_ACTOR);
    expect(() => guard.authorize(asPrincipal(users.dana), { canvasId: 'ops' }, 'manageCanvas')).not.toThrow();
    for (const user of [users.frank, users.root]) {
      const e = await refusal(() => guard.authorize(asPrincipal(user), { canvasId: 'ops' }, 'read'));
      expect(e.code, user.id).toBe('not_found');
    }
  });

  test('every need of a command, each on the scope it names', async () => {
    const own = onBoard('open');
    expect(() =>
      guard.authorizeNeeds(asPrincipal(users.bob), own, [{ action: 'manageBoard', on: 'board' }]),
    ).not.toThrow();
    const e = await refusal(() =>
      guard.authorizeNeeds(asPrincipal(users.frank), own, [{ action: 'write', on: { boardId: 'network-fleet' } }]),
    );
    expect(e instanceof RoleDenied && e.need).toEqual({ action: 'write', on: { boardId: 'network-fleet' } });
  });

  test("a view's scope decides its need; a board scope whose board isn't on the canvas is the canvas admin's", async () => {
    await store.canvases.create('other', 'Other', '', MIGRATION_ACTOR);
    await store.canvases.createBoard('other', 'x1', 'X1', MIGRATION_ACTOR);
    const doc = store.canvases.get('default');
    const remove = (scope: unknown) => ({ type: 'view.remove', viewId: 'v1', scope }) as CanvasCommand;
    const onOpen = remove({ kind: 'board', boardId: 'open' });
    expect(() => guard.canvasCommand(users.bob, doc, onOpen)).not.toThrow();
    const editor = await refusal(() => guard.canvasCommand(users.frank, doc, onOpen));
    expect(editor instanceof RoleDenied && editor.need).toEqual({ action: 'manageBoard', on: { boardId: 'open' } });
    const area = await refusal(() => guard.canvasCommand(users.bob, doc, remove({ kind: 'area', areaId: 'ar' })));
    expect(area instanceof RoleDenied && area.need).toEqual({ action: 'manageCanvas', on: 'canvas' });
    for (const boardId of ['x1', 'gone']) {
      const elsewhere = remove({ kind: 'board', boardId });
      expect(() => guard.canvasCommand(users.dana, doc, elsewhere), boardId).not.toThrow();
      const onCanvas = (id: string) => store.boardMeta(id)?.canvasId === 'default';
      const needs = canvasCommandNeeds(elsewhere, onCanvas);
      expect(() => guard.authorizeNeeds(asPrincipal(users.dana), { canvasId: 'default' }, needs)).not.toThrow();
      const bob = await refusal(() => guard.canvasCommand(users.bob, doc, elsewhere));
      expect(bob instanceof RoleDenied && bob.need, boardId).toEqual({ action: 'manageCanvas', on: 'canvas' });
    }
  });

  test('a write queued behind a removal from the named editors is refused in its turn', async () => {
    await ensureOnRoster(store, 'network-fleet', users.carol);
    const release = holdNext('commit');
    const slow = migrate('network-fleet', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } });
    // Carol passes up front; her removal is queued before her write reaches its turn.
    expect(() => guard.boardCommand(users.carol, store.get('network-fleet'), createCard('c1'))).not.toThrow();
    const remove = migrate('network-fleet', { type: 'board.removeEditor', userId: users.carol.id });
    const create = store.apply(
      'network-fleet',
      createCard('c1'),
      personOf(users.carol),
      loginWrite(guard, users.carol),
    );
    release();
    await Promise.all([slow, remove]);
    const e = await refusal(() => create);
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(store.get('network-fleet').cards).toEqual([]);
  });

  test('creating a canvas follows the createCanvas policy', async () => {
    expect(() => guard.authorizeNewCanvas(asPrincipal(users.root))).not.toThrow();
    const denied = await refusal(() => guard.authorizeNewCanvas(asPrincipal(users.frank)));
    expect([denied.code, denied.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(denied instanceof RoleDenied && denied.need).toEqual({ action: 'createCanvas', on: 'canvas' });
    await org.setPolicy(users.root, 'createCanvas', 'members');
    expect(() => guard.authorizeNewCanvas(asPrincipal(users.frank))).not.toThrow();
    expect((await refusal(() => guard.authorizeNewCanvas(asPrincipal(users.viewer)))).code).toBe('forbidden');
  });

  test('giveRole gives each role through the access lists, as the migration', async () => {
    const fresh = userOf('u-fresh', { orgAdmin: undefined });
    await store.accounts.putUser(fresh);
    await giveRole(store, fresh.id, 'admin');
    expect(guard.roleOn(fresh, onBoard('network-fleet')).board).toBe('admin');
    await giveRole(store, fresh.id, 'superadmin');
    expect((await store.accounts.getUser(fresh.id))?.orgAdmin).toBe(true);
    expect(store.canvases.get('default').admins).toContain(fresh.id);
    expect(store.canvases.changes('default').every((c) => c.actor.kind === 'agent')).toBe(true);
    await giveRole(store, users.frank.id, 'viewer');
    const frank = (await store.accounts.getUser(users.frank.id)) as User;
    expect(guard.roleOn(frank, onBoard('open')).board).toBe('viewer');
  });
});

describe('the emergency override (R3)', () => {
  test('an organisation admin is refused board settings without it and allowed with it, and the entry says so', async () => {
    await ensureOnRoster(store, 'open', users.root);
    const e = await refusal(() => store.apply('open', SETTINGS, personOf(users.root), loginWrite(guard, users.root)));
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    // Without the override the organisation admin edits an open board like any member, unmarked.
    const card = await store.apply('open', createCard('c0'), personOf(users.root), loginWrite(guard, users.root));
    expect(card.change.override).toBeUndefined();
    const override = await org.startOverride(users.root, 'Bob is away and the board needs a new admin');
    expect(guard.roleOn(users.root, onBoard('network-fleet'))).toEqual({
      canvas: 'admin',
      board: 'admin',
      orgAdmin: true,
    });
    const applied = await store.apply('open', SETTINGS, personOf(users.root), loginWrite(guard, users.root));
    expect(applied.change.override).toBe(override.id);
    // Canvas entries are marked too.
    const canvas = await store.canvases.apply(
      'default',
      { type: 'canvas.update', patch: { name: 'Renamed' } },
      personOf(users.root),
      loginCanvasWrite(guard, users.root),
    );
    expect(canvas.change.override).toBe(override.id);
    // Only that user's writes are marked.
    await ensureOnRoster(store, 'open', users.frank);
    const other = await store.apply('open', createCard('c2'), personOf(users.frank), loginWrite(guard, users.frank));
    expect(other.change.override).toBeUndefined();
    // As stored.
    const reopened = store.changes('open').find((c) => c.seq === applied.change.seq);
    expect(reopened?.override).toBe(override.id);
  });

  test('a write queued before the end and applied after it is refused in its turn', async () => {
    await ensureOnRoster(store, 'open', users.root);
    await org.startOverride(users.root, 'rescue');
    // 10:59:59: the write passes up front, then waits behind a slow commit.
    now = '2026-11-11T10:59:59.000Z';
    expect(() => guard.boardCommand(users.root, store.get('open'), SETTINGS)).not.toThrow();
    const release = holdNext('commit');
    const slow = migrate('open', { type: 'lane.create', lane: { id: 'lane-b', title: 'Lane B' } });
    const write = store.apply('open', SETTINGS, personOf(users.root), loginWrite(guard, users.root));
    // 11:00:01: the override has run out before the write's turn.
    now = '2026-11-11T11:00:01.000Z';
    release();
    await slow;
    const e = await refusal(() => write);
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(store.get('open').title).toBe('open');
    expect(org.overrideOf(users.root.id)).toBeNull();
  });
});

describe('the own-sticky rule on a brainstorm board (call 7)', () => {
  // Bob facilitates; editing is `named` with Frank its one named editor, so Carol (a member) is a board viewer.
  const sticky = (id: string): Command => ({ type: 'card.create', card: { id, laneId: 'ideas', title: id } });
  const move = (cardId: string): Command => ({ type: 'card.move', cardId, laneId: 'ideas', zoneId: null, x: 9, y: 9 });
  const asCarol = (command: Command, actor: Actor = personOf(users.carol)) =>
    store.apply('ideas', command, actor, loginWrite(guard, users.carol));

  beforeEach(async () => {
    await store.create('ideas', 'Ideas', { type: 'brainstorm', admin: users.bob.id });
    await migrate('ideas', { type: 'board.setEditing', editing: 'named' });
    await migrate('ideas', { type: 'board.addEditor', userId: users.frank.id });
    for (const user of [users.bob, users.carol]) await ensureOnRoster(store, 'ideas', user);
    await store.apply('ideas', sticky('bobs'), personOf(users.bob), loginWrite(guard, users.bob));
  });

  test('in the queue turn: own stickies pass, anything else is refused as needing write', async () => {
    expect(guard.roleOn(users.carol, onBoard('ideas')).board).toBe('viewer');
    await asCarol(sticky('mine'));
    await asCarol(move('mine'));
    const e = await refusal(() => asCarol(move('bobs')));
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(e instanceof RoleDenied && e.need).toEqual({ action: 'write', on: { boardId: 'ideas' } });
    const batch = await refusal(() => asCarol({ type: 'batch', commands: [move('mine'), move('bobs')] }));
    expect(batch instanceof RoleDenied && batch.need).toEqual({ action: 'write', on: { boardId: 'ideas' } });
    const lane = await refusal(() => asCarol({ type: 'lane.update', laneId: 'ideas', patch: { title: 'X' } }));
    expect(lane.code).toBe('forbidden');
  });

  test('the rule never reaches an agent, nor a check that names no actor', async () => {
    const agent: Actor = { kind: 'agent', agentId: 'bot', initiative: 'request', onBehalfOf: users.carol.id };
    expect(guard.viewerWriteType(users.carol, store.get('ideas'), sticky('x'), agent)).toBeUndefined();
    expect((await refusal(() => asCarol(sticky('x'), agent))).code).toBe('forbidden');
    expect((await refusal(() => guard.boardCommand(users.carol, store.get('ideas'), sticky('x')))).code).toBe(
      'forbidden',
    );
    // Someone else named as the actor doesn't count either.
    const other = guard.viewerWriteType(users.carol, store.get('ideas'), sticky('x'), personOf(users.frank));
    expect(other).toBeUndefined();
    expect(store.get('ideas').cards.map((c) => c.id)).toEqual(['bobs']);
  });

  test('a viewer-kind account, a disabled one and an editor never get the relaxation', async () => {
    const board = store.get('ideas');
    expect(guard.viewerWriteType(users.viewer, board, sticky('x'), personOf(users.viewer))).toBeUndefined();
    const viewer = await refusal(() =>
      guard.boardCommand(users.viewer, board, sticky('x'), undefined, personOf(users.viewer)),
    );
    expect(viewer instanceof RoleDenied && viewer.account).toBe('viewer');
    expect(guard.viewerWriteType(users.disabled, board, sticky('x'), personOf(users.disabled))).toBeUndefined();
    // An editor writes as before; the rule is for board viewers only.
    expect(guard.viewerWriteType(users.frank, board, sticky('x'), personOf(users.frank))).toBeUndefined();
    expect(() => guard.boardCommand(users.frank, board, move('bobs'), undefined, personOf(users.frank))).not.toThrow();
    expect(guard.viewerWriteType(users.carol, board, sticky('x'), personOf(users.carol))?.id).toBe('brainstorm');
  });

  test('a send is the board admin’s: an editor of both boards is refused, the facilitator sends (call 6)', async () => {
    const send: Command = {
      type: 'card.moveToBoard',
      to: 'open',
      places: [{ cardId: 'bobs', laneId: 'lane-a', zoneId: null, x: 16, y: 16 }],
    };
    // Frank is a named editor of the brainstorm board and an editor of `open`, but not a board admin of either.
    expect(guard.roleOn(users.frank, onBoard('ideas')).board).toBe('editor');
    expect(guard.roleOn(users.frank, onBoard('open')).board).toBe('editor');
    const asFrank = loginWrite(guard, users.frank);
    const e = await refusal(() => store.apply('ideas', send, personOf(users.frank), asFrank));
    expect([e.code, e.message]).toEqual(['forbidden', ROLE_DENIED]);
    expect(e instanceof RoleDenied && e.need).toEqual({ action: 'manageBoard', on: { boardId: 'ideas' } });
    expect(store.get('ideas').cards.map((c) => c.id)).toEqual(['bobs']);
    // Its undo asks the same, with the target the server names.
    const back: Command = { type: 'card.moveBack', moveSeq: 1 };
    const undo = await refusal(() =>
      guard.boardCommand(users.frank, store.get('ideas'), back, 'open', personOf(users.frank)),
    );
    expect(undo instanceof RoleDenied && undo.need).toEqual({ action: 'manageBoard', on: { boardId: 'ideas' } });
    // Bob, board admin here and editor (admin) there, sends: the card moves and leaves its clone.
    await ensureOnRoster(store, 'open', users.bob);
    await store.apply('ideas', send, personOf(users.bob), loginWrite(guard, users.bob));
    expect(store.get('open').cards.map((c) => c.id)).toContain('bobs');
    expect(store.get('ideas').cards).toEqual([]);
    expect(store.get('ideas').clones?.map((k) => [k.id, k.of])).toEqual([
      ['bobs', { boardId: 'open', cardId: 'bobs' }],
    ]);
  });

  test('a main board never relaxes: the same sticky command needs write', async () => {
    const board = store.get('network-fleet');
    expect(guard.viewerWriteType(users.frank, board, createCard('x'), personOf(users.frank))).toBeUndefined();
    const e = await refusal(() =>
      guard.boardCommand(users.frank, board, createCard('x'), undefined, personOf(users.frank)),
    );
    expect(e instanceof RoleDenied && e.need).toEqual({ action: 'write', on: { boardId: 'network-fleet' } });
  });

  describe('a pending proposal and themes (R14)', () => {
    const at = (id: string, x: number, y: number): Command => ({
      type: 'card.create',
      card: { id, laneId: 'ideas', title: id, x, y },
    });
    const away = (cardId: string): Command => ({
      type: 'card.move',
      cardId,
      laneId: 'ideas',
      zoneId: null,
      x: 2000,
      y: 2000,
    });
    const asBob = (command: Command) =>
      store.apply('ideas', command, personOf(users.bob), loginWrite(guard, users.bob));
    const undoAs = (user: User, command: Command) =>
      store.apply('ideas', command, personOf(user), { ...loginWrite(guard, user), undo: true });
    const pending = () => store.get('ideas').brainstorm!.proposals;
    const propose = (cardIds: string[]) => asBob({ type: 'brainstorm.propose', title: 'T', description: '', cardIds });

    beforeEach(async () => {
      await ensureOnRoster(store, 'ideas', users.frank);
      await asBob(at('b1', 400, 100));
      await asBob(at('b2', 700, 100));
      await asCarol(at('mine', 100, 100));
    });

    test('Carol drags her own sticky out of a pending proposal, then ⌘Z restores the proposal', async () => {
      await propose(['mine', 'b1', 'b2']);
      const before = { proposals: pending(), mine: store.get('ideas').cards.find((c) => c.id === 'mine') };
      const { change } = await asCarol(away('mine'));
      expect(pending()[0]!.cardIds).toEqual(['b1', 'b2']);
      await undoAs(users.carol, change.inverse as Command);
      expect(pending()).toEqual(before.proposals);
      expect(store.get('ideas').cards.find((c) => c.id === 'mine')).toMatchObject({
        x: before.mine!.x,
        y: before.mine!.y,
      });
    });

    test('the same when the drag withdrew the proposal', async () => {
      await propose(['mine', 'b1']);
      const before = pending();
      const { change } = await asCarol(away('mine'));
      expect(pending()).toEqual([]);
      await undoAs(users.carol, change.inverse as Command);
      expect(pending()).toEqual(before);
    });

    test('Carol deletes her own sticky in a pending proposal, then ⌘Z brings both back', async () => {
      await propose(['mine', 'b1', 'b2']);
      const before = pending();
      const { change } = await asCarol({ type: 'card.delete', cardId: 'mine' });
      expect(pending()[0]!.cardIds).toEqual(['b1', 'b2']);
      await undoAs(users.carol, change.inverse as Command);
      expect(pending()).toEqual(before);
      expect(store.get('ideas').cards.map((c) => c.id)).toContain('mine');
    });

    test("a forged restore is still refused: not the logged one, or someone else's sticky", async () => {
      await propose(['mine', 'b1', 'b2']);
      // Bob drags his sticky out: his undo is not Carol's to send.
      const bobs = (await asBob(away('b1'))).change;
      const notHers = await refusal(() => undoAs(users.carol, bobs.inverse as Command));
      expect([notHers.code, notHers.message]).toEqual(['forbidden', ROLE_DENIED]);
      // Bob's logged restore, carried by a move of her own sticky: the restore brings back b1, not hers.
      const restore = (bobs.inverse as Extract<Command, { type: 'batch' }>).commands[0]!;
      expect(restore.type).toBe('brainstorm.restoreProposal');
      const carried = await refusal(() =>
        undoAs(users.carol, {
          type: 'batch',
          commands: [restore, { type: 'card.move', cardId: 'mine', laneId: 'ideas', zoneId: null, x: 120, y: 90 }],
        }),
      );
      expect([carried.code, carried.message]).toEqual(['forbidden', ROLE_DENIED]);
      // Her own undo with the restore changed: it does not match the log.
      const { change } = await asCarol(away('mine'));
      const [own, back] = (change.inverse as Extract<Command, { type: 'batch' }>).commands;
      const forged = { ...own, proposal: { ...(own as { proposal: object }).proposal, title: 'Forged' } } as Command;
      const mismatch = await refusal(() => undoAs(users.carol, { type: 'batch', commands: [forged, back!] }));
      expect(mismatch.code).toBe('conflict');
      // b1 and then mine left: the proposal was withdrawn, and stays so.
      expect(pending()).toEqual([]);
    });

    test('a theme is the board admin’s to edit, move and delete; an editor is refused (§5)', async () => {
      await propose(['b1', 'b2']);
      await asBob({ type: 'brainstorm.accept', proposalId: pending()[0]!.id });
      const theme = store.get('ideas').cards.find((c) => c.gathered !== undefined)!;
      const asFrank = (command: Command) =>
        store.apply('ideas', command, personOf(users.frank), loginWrite(guard, users.frank));
      expect(guard.roleOn(users.frank, onBoard('ideas')).board).toBe('editor');
      const writes: Command[] = [
        { type: 'card.update', cardId: theme.id, patch: { title: 'Mine now' } },
        { type: 'card.move', cardId: theme.id, laneId: 'ideas', zoneId: null, x: 1500, y: 900 },
        { type: 'card.delete', cardId: theme.id },
        { type: 'batch', commands: [{ type: 'card.update', cardId: 'mine', patch: { title: 'x' } }, away(theme.id)] },
      ];
      const board = store.get('ideas');
      for (const command of writes) {
        const e = await refusal(() => asFrank(command));
        expect([command.type, e.code, e.message]).toEqual([command.type, 'forbidden', ROLE_DENIED]);
        expect(e instanceof RoleDenied && e.need).toEqual({ action: 'manageBoard', on: { boardId: 'ideas' } });
      }
      expect(store.get('ideas')).toEqual(board);
      // Frank still edits stickies.
      await asFrank({ type: 'card.update', cardId: 'mine', patch: { title: 'Edited' } });
      // Bob, its board admin, edits, moves and deletes it; ⌘Z undoes his edit.
      const edited = (await asBob(writes[0]!)).change;
      expect(store.get('ideas').cards.find((c) => c.id === theme.id)!.title).toBe('Mine now');
      await undoAs(users.bob, edited.inverse as Command);
      expect(store.get('ideas').cards.find((c) => c.id === theme.id)!.title).toBe(theme.title);
      await asBob(writes[1]!);
      const deleted = (await asBob(writes[2]!)).change;
      // Its undo brings a theme back: the admin's too.
      const restoreTheme = await refusal(() => undoAs(users.frank, deleted.inverse as Command));
      expect(restoreTheme instanceof RoleDenied && restoreTheme.need).toEqual({
        action: 'manageBoard',
        on: { boardId: 'ideas' },
      });
      await undoAs(users.bob, deleted.inverse as Command);
      expect(store.get('ideas').cards.some((c) => c.id === theme.id)).toBe(true);
    });
  });
});
