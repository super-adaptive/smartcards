import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { User } from '../shared/accounts';
import { stripBoardType } from '../shared/boardTypes/fixture';
import { mainBoardType } from '../shared/boardTypes/main';
import { boardTypeRegistry } from '../shared/boardTypes/registry';
import type { CanvasChangeEntry, CanvasCommand, CanvasDoc } from '../shared/canvas';
import type { CanvasLink, IncomingLinks } from '../shared/links';
import { ROLE_DENIED } from '../shared/permissions';
import { asAgentSelf } from '../shared/testing';
import type { Id } from '../shared/types';
import { createApp } from './app';
import { createAuthorize } from './auth/authorize';
import { createSessions } from './auth/sessions';
import { giveRole, signIn } from './auth/testing';
import { createToken } from './auth/tokens';
import type { CanvasApplied } from './canvasStore';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testAuth, testUser } from './testing/auth';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const T1 = '2026-11-08T09:00:00.000Z';
const COMMANDS = '/api/canvases/main/commands';

/** A board type that links to nothing and takes links from nothing, so the board-type consent can be seen to refuse. */
const LONER = 'test-loner';
const registry = boardTypeRegistry(mainBoardType, {
  ...stripBoardType,
  id: LONER,
  name: 'Loner',
  crossBoard: { ...stripBoardType.crossBoard, linkTo: [], linkFrom: [] },
});

const PEOPLE = ['erin', 'ann', 'bea', 'bob', 'aaron', 'vic', 'superadmin', 'carol', 'frank'] as const;
type Person = (typeof PEOPLE)[number];

const userNamed = (name: string): User => ({
  id: `u-${name}`,
  issuer: 'https://login.example.com/tenant',
  subject: `sub-${name}`,
  email: null,
  name,
  role: 'viewer',
  disabled: false,
  createdAt: T1,
  lastLoginAt: T1,
  orgAdmin: name === 'superadmin',
});

type Ref = { boardId: Id; cardId: Id };
const ref = (boardId: Id, cardId: Id): Ref => ({ boardId, cardId });
const linkAdd = (id: Id, from: Ref, to: Ref, via: 'from' | 'to' = 'from', typeId = 'relates-to'): CanvasCommand => ({
  type: 'link.add',
  link: { id, typeId, from, to },
  via,
});
const decide = (linkId: Id, state: 'active' | 'rejected' | 'pending'): CanvasCommand => ({
  type: 'link.decide',
  linkId,
  state,
});
const linkRemove = (linkId: Id, boardId: Id): CanvasCommand => ({ type: 'link.remove', linkId, boardId });

/** A fresh file storage with canvas `main` (groups team-a and team-b) and canvas `ops`, each test its own. */
async function openWorld(withPeople: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'sab-links-'));
  const backend = new FileBackend(dir);
  let clock = T1;
  let ids = 0;
  const store = await BoardStore.open(backend, {
    now: () => clock,
    newId: () => `id-${++ids}`,
    boardTypes: registry,
  });
  const authorize = createAuthorize(store);
  const auth = testAuth(store, { publicUrl: PUBLIC_URL, now: () => clock });
  const app: Hono = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, authorize, auth });

  await store.canvases.create('main', 'Main', '', MIGRATION_ACTOR);
  await store.canvases.create('ops', 'Ops', '', MIGRATION_ACTOR);
  const board = async (id: Id, canvasId = 'main', type?: string) => {
    await store.create(id, `Board ${id}`, { canvasId, ...(type ? { type } : {}) });
    await store.apply(id, { type: 'lane.create', lane: { id: 'lane', title: 'Lane' } }, MIGRATION_ACTOR);
    for (const n of [1, 2, 3, 4, 5]) {
      await store.apply(
        id,
        { type: 'card.create', card: { id: `${id}${n}`, laneId: 'lane', title: `${id}${n}` } },
        MIGRATION_ACTOR,
      );
    }
  };
  await board('a');
  await board('b');
  await board('c');
  await board('bo', 'ops');

  const as = {} as Record<Person, string>;
  // Who `who: undefined` is, now that sign-in is always on: an organisation admin's token, so the agent the body names may do
  // anything, acting for the token's owner.
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  for (const canvasId of ['main', 'ops']) await giveRole(store, 'u-root', 'superadmin', canvasId);
  const anyone = {
    authorization: `Bearer ${(await createToken(store.accounts, 'u-root', 'test', () => clock)).secret}`,
  };
  const credentials = (who: Person | undefined): Record<string, string> => (who ? { cookie: as[who] } : anyone);
  if (withPeople) {
    const sessions = createSessions(backend.accounts, () => clock);
    for (const name of PEOPLE) as[name] = await signIn(store, sessions, userNamed(name));
    // The boards of main are restricted to their named editors: a and c are Aaron's, with Erin and Ann; b is Bob's,
    // with Erin and Bea. Vic is a viewer; the organisation admin is canvas admin and admin of every board of main.
    const access = async (boardId: Id, admin: Person, editors: Person[]) => {
      await store.apply(boardId, { type: 'board.addAdmin', userId: `u-${admin}` }, MIGRATION_ACTOR);
      for (const e of editors) {
        await store.apply(boardId, { type: 'board.addEditor', userId: `u-${e}` }, MIGRATION_ACTOR);
      }
      await store.apply(boardId, { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    };
    await access('a', 'aaron', ['erin', 'ann']);
    await access('b', 'bob', ['erin', 'bea']);
    await access('c', 'aaron', ['erin', 'ann']);
    await store.accounts.setKind('u-vic', 'viewer', {
      at: clock,
      actor: MIGRATION_ACTOR,
    });
    await giveRole(store, 'u-superadmin', 'superadmin', 'main');
  }

  const call = (method: string, path: string, who: Person | undefined, body?: unknown) =>
    app.request(`${PUBLIC_URL}${path}`, {
      method,
      headers: {
        host: HOST,
        ...credentials(who),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** A canvas command over REST, by `who` (undefined: an organisation admin's token, acting as the agent the body names). */
  const send = (who: Person | undefined, command: CanvasCommand, extra: Record<string, unknown> = {}) =>
    call('POST', COMMANDS, who, {
      command,
      ...(who ? {} : { actor: asAgentSelf }),
      ...extra,
    });
  const setIncoming = (who: Person | undefined, boardId: Id, incomingLinks: IncomingLinks) =>
    call('POST', `/api/boards/${boardId}/commands`, who, {
      command: { type: 'config.update', patch: { incomingLinks } },
      ...(who ? {} : { actor: asAgentSelf }),
    });
  const link = (id: Id): CanvasLink | undefined => store.canvases.get('main').links.find((l) => l.id === id);

  return {
    dir,
    backend,
    store,
    app,
    authorize,
    send,
    setIncoming,
    link,
    call,
    setClock: (at: string) => {
      clock = at;
    },
    close: async () => {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
type World = Awaited<ReturnType<typeof openWorld>>;

const outcome = async (res: Response) => [res.status, ((await res.clone().json()) as { error?: string }).error];
const applied = async (res: Response) => {
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
  return (await res.json()) as CanvasApplied;
};
const stateOf = (l: CanvasLink | undefined) => (l ? [l.state, l.approval] : undefined);

/**
 * Holds the next commit of canvas `main` until released, and resolves `sent` once a canvas command of `type` reaches
 * the store's queue, so a test can act between the request's up-front guard and its queue turn. It monkeypatches
 * `commitCanvas` and `canvases.apply` on this world's own instances, never a prototype, and never restores them: that is
 * safe only because each test opens its own world (beforeEach) and closes it afterwards.
 */
function gate(world: World, type: CanvasCommand['type']) {
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const commit = world.backend.commitCanvas.bind(world.backend);
  let first = true;
  world.backend.commitCanvas = async (canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc) => {
    if (first && canvasId === 'main') {
      first = false;
      await held;
    }
    return commit(canvasId, change, doc);
  };
  let reached!: () => void;
  const sent = new Promise<void>((r) => {
    reached = r;
  });
  const apply = world.store.canvases.apply.bind(world.store.canvases);
  world.store.canvases.apply = (canvasId, command, actor, opts) => {
    const result = apply(canvasId, command, actor, opts);
    if (command.type === type) reached();
    return result;
  };
  return { release, sent };
}

describe('links over REST under login', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
  });
  afterEach(async () => {
    await w.close();
  });

  test('the rule per role and setting', async () => {
    await applied(await w.send('erin', linkAdd('both', ref('a', 'a1'), ref('b', 'b1'))));
    expect(stateOf(w.link('both'))).toEqual(['active', null]);

    // b was stored before the setting existed: it acts as "editor".
    expect(w.store.get('b').incomingLinks).toBeUndefined();
    await applied(await w.send('ann', linkAdd('unset', ref('a', 'a2'), ref('b', 'b1'))));
    expect(stateOf(w.link('unset'))).toEqual(['pending', 'editor']);

    const cases: [IncomingLinks, unknown][] = [
      ['open', ['active', null]],
      ['editor', ['pending', 'editor']],
      ['admin', ['pending', 'admin']],
    ];
    for (const [i, [setting, expected]] of cases.entries()) {
      await applied(await w.setIncoming('bob', 'b', setting));
      // Asked through either end: the setting is the other board's.
      const id = `as-${setting}`;
      await applied(await w.send('ann', linkAdd(id, ref('b', `b${i + 2}`), ref('a', 'a3'), 'to')));
      expect(stateOf(w.link(id)), setting).toEqual(expected);
    }

    expect(await outcome(await w.send('vic', linkAdd('viewer', ref('a', 'a4'), ref('b', 'b5'))))).toEqual([
      403,
      ROLE_DENIED,
    ]);
    expect(w.link('viewer')).toBeUndefined();
  });

  test("a member's link from an open board into a named one waits for its named editors (R18)", async () => {
    // a is open now; b stays restricted, with Carol among its named editors. Frank is only a member.
    await w.store.apply('a', { type: 'board.setEditing', editing: 'everyone' }, MIGRATION_ACTOR);
    await w.store.apply('b', { type: 'board.addEditor', userId: 'u-carol' }, MIGRATION_ACTOR);
    await applied(await w.send('frank', linkAdd('in', ref('a', 'a1'), ref('b', 'b1'))));
    expect(stateOf(w.link('in'))).toEqual(['pending', 'editor']);
    expect(await outcome(await w.send('frank', decide('in', 'active')))).toEqual([403, ROLE_DENIED]);
    expect(stateOf(w.link('in'))).toEqual(['pending', 'editor']);
    await applied(await w.send('carol', decide('in', 'active')));
    expect(w.link('in')?.state).toBe('active');
    // A link from the named board into the open one is active at once for its named editor.
    await applied(await w.send('carol', linkAdd('out', ref('b', 'b2'), ref('a', 'a2'))));
    expect(stateOf(w.link('out'))).toEqual(['active', null]);
  });

  test('a demotion before the turn is honoured', async () => {
    const { release, sent } = gate(w, 'link.add');
    // A canvas write whose commit is held, so the link waits for its turn.
    const first = w.store.canvases.apply('main', { type: 'canvas.update', patch: { name: 'Main 2' } }, MIGRATION_ACTOR);
    const erin = (await w.store.accounts.getUser('u-erin'))!;
    const response = w.send('erin', linkAdd('late', ref('a', 'a1'), ref('b', 'b1')));
    await sent;
    // The request passed its up-front guard while Erin still wrote on b; she leaves b's named editors before its turn.
    expect(w.authorize.roleOn(erin, { canvasId: 'main', boardId: 'b' }).board).toBe('editor');
    await w.store.apply('b', { type: 'board.removeEditor', userId: 'u-erin' }, MIGRATION_ACTOR);
    release();
    await first;
    await applied(await response);
    expect(w.authorize.roleOn(erin, { canvasId: 'main', boardId: 'b' }).board).toBe('viewer');
    expect(stateOf(w.link('late'))).toEqual(['pending', 'editor']);
  });

  test("deciding needs the link's level on the consenting board", async () => {
    await applied(await w.send('ann', linkAdd('ed', ref('a', 'a1'), ref('b', 'b1'))));
    await applied(await w.setIncoming('bob', 'b', 'admin'));
    await applied(await w.send('ann', linkAdd('ad', ref('a', 'a2'), ref('b', 'b2'))));
    expect([stateOf(w.link('ed')), stateOf(w.link('ad'))]).toEqual([
      ['pending', 'editor'],
      ['pending', 'admin'],
    ]);

    // An ADMIN of the asking board decides nothing: the consent is the other board's.
    expect(await outcome(await w.send('aaron', decide('ed', 'active')))).toEqual([403, ROLE_DENIED]);
    expect(await outcome(await w.send('aaron', decide('ad', 'active')))).toEqual([403, ROLE_DENIED]);

    const approved = await applied(await w.send('bea', decide('ed', 'active')));
    expect(approved.change.actor).toEqual({ kind: 'person', personId: 'u-bea' });
    expect(approved.change.principal).toBe('u-bea');
    expect(w.link('ed')?.decidedBy).toEqual({ by: { kind: 'person', personId: 'u-bea' }, at: T1 });

    expect(await outcome(await w.send('bea', decide('ad', 'active')))).toEqual([403, ROLE_DENIED]);
    const rejected = await applied(await w.send('bob', decide('ad', 'rejected')));
    expect(rejected.change.principal).toBe('u-bob');
    expect(stateOf(w.link('ad'))).toEqual(['rejected', 'admin']);

    const log = (await (await w.call('GET', '/api/canvases/main/changes', 'vic')).json()) as CanvasChangeEntry[];
    const decisions = log.filter((e) => e.command.type === 'link.decide').map((e) => e.command);
    // The log names the ends and who decided (a replay puts the same stamp back).
    expect(decisions).toMatchObject([
      { type: 'link.decide', linkId: 'ed', state: 'active', ends: { from: ref('a', 'a1'), to: ref('b', 'b1') } },
      { type: 'link.decide', linkId: 'ad', state: 'rejected', ends: { from: ref('a', 'a2'), to: ref('b', 'b2') } },
    ]);
  });

  test('a decision is judged by the link as it is in the queue turn, not as it was when asked', async () => {
    await applied(await w.send('ann', linkAdd('same', ref('a', 'a1'), ref('b', 'b1'))));
    expect(stateOf(w.link('same'))).toEqual(['pending', 'editor']);
    await applied(await w.setIncoming('bob', 'b', 'admin'));

    const { release, sent } = gate(w, 'link.decide');
    const first = w.store.canvases.apply('main', { type: 'canvas.update', patch: { name: 'Main 2' } }, MIGRATION_ACTOR);
    // Queued before the decision: the link goes, and comes back under its id at the admin level.
    const removed = w.store.canvases.apply('main', linkRemove('same', 'a'), MIGRATION_ACTOR);
    const again = w.store.canvases.apply('main', linkAdd('same', ref('a', 'a1'), ref('b', 'b1')), MIGRATION_ACTOR, {
      mayWrite: () => false,
    });
    const response = w.send('bea', decide('same', 'active'));
    await sent;
    // Bea passed the up-front guard against the editor-level link.
    expect(w.store.canvases.link('main', 'same')?.approval).toBe('editor');
    release();
    await Promise.all([first, removed, again]);
    expect(await outcome(await response)).toEqual([403, ROLE_DENIED]);
    expect(stateOf(w.link('same'))).toEqual(['pending', 'admin']);
  });

  test('a link id that is an Object.prototype key is looked up as an id', async () => {
    for (const id of ['__proto__', 'constructor', 'toString']) {
      // Nothing stored under it: a reader is told it isn't there.
      expect(await outcome(await w.send('vic', decide(id, 'active')))).toEqual([404, `link "${id}" not found`]);
    }
    await applied(await w.send('ann', linkAdd('constructor', ref('a', 'a1'), ref('b', 'b1'))));
    expect(await outcome(await w.send('vic', decide('constructor', 'active')))).toEqual([403, ROLE_DENIED]);
    await applied(await w.send('bea', decide('constructor', 'active')));
    expect(stateOf(w.link('constructor'))).toEqual(['active', 'editor']);
  });

  test('removing needs write on the board it names', async () => {
    await applied(await w.send('ann', linkAdd('mine', ref('a', 'a1'), ref('b', 'b1'))));
    await applied(await w.send('ann', linkAdd('theirs', ref('a', 'a2'), ref('b', 'b2'))));
    // The asker withdraws through her end; the other team removes through theirs.
    expect(await outcome(await w.send('bea', linkRemove('mine', 'a')))).toEqual([403, ROLE_DENIED]);
    await applied(await w.send('ann', linkRemove('mine', 'a')));
    expect(await outcome(await w.send('ann', linkRemove('theirs', 'b')))).toEqual([403, ROLE_DENIED]);
    await applied(await w.send('bea', linkRemove('theirs', 'b')));
    expect(w.store.canvases.get('main').links).toEqual([]);

    await applied(await w.send('ann', linkAdd('other', ref('a', 'a3'), ref('b', 'b3'))));
    expect(await outcome(await w.send('ann', linkRemove('other', 'c')))).toEqual([
      409,
      `link "other" doesn't touch board "c"`,
    ]);
  });

  test('undoing a decision restores a stamp the log holds, and never one a client makes up', async () => {
    await applied(await w.send('ann', linkAdd('ud', ref('a', 'a1'), ref('b', 'b1'))));
    await applied(await w.send('bea', decide('ud', 'active')));
    const rejected = await applied(await w.send('bob', decide('ud', 'rejected')));
    const bea = { by: { kind: 'person', personId: 'u-bea' }, at: T1 };
    expect(w.link('ud')?.decidedBy?.by).toEqual({ kind: 'person', personId: 'u-bob' });

    // Erin-like forgery: bob's undo names the admin's stamp with another time. The log has no such stamp.
    const forged = {
      ...(rejected.change.inverse as CanvasCommand),
      decidedBy: { ...bea, at: '2020-01-01T00:00:00.000Z' },
    };
    await applied(await w.send('bob', forged as CanvasCommand, { undo: true }));
    expect(w.link('ud')?.decidedBy?.by).toEqual({ kind: 'person', personId: 'u-bob' });

    // The genuine inverse puts bea's stamp back.
    await applied(await w.send('bob', decide('ud', 'rejected')));
    await applied(await w.send('bob', rejected.change.inverse as CanvasCommand, { undo: true }));
    expect(w.link('ud')).toMatchObject({ state: 'active', decidedBy: bea });
  });

  test('the restore only as undo over REST', async () => {
    await applied(await w.send('ann', linkAdd('back', ref('a', 'a1'), ref('b', 'b1'))));
    w.setClock('2026-11-08T09:10:00.000Z');
    await applied(await w.send('bea', decide('back', 'active')));
    const before = w.link('back')!;
    w.setClock('2026-11-08T09:20:00.000Z');
    const removed = await applied(await w.send('ann', linkRemove('back', 'a')));
    const inverse = removed.change.inverse as CanvasCommand;
    expect(inverse).toEqual({ type: 'link.add', link: before, via: 'from' });

    const restoreMessage = 'a whole link may be sent only by the undo of a removal of link "back"';
    expect(await outcome(await w.send('ann', inverse))).toEqual([400, restoreMessage]);
    const forged = {
      ...inverse,
      link: { ...before, decidedBy: { by: { kind: 'person', personId: 'u-ann' }, at: T1 } },
    };
    expect(await outcome(await w.send('ann', forged as CanvasCommand, { undo: true }))).toEqual([400, restoreMessage]);
    expect(w.link('back')).toBeUndefined();

    await applied(await w.send('ann', inverse, { undo: true }));
    expect(w.link('back')).toEqual(before);

    // A link removed through b comes back only through b: the other end's EDITOR can't undo it as her own.
    await applied(await w.send('ann', linkAdd('theirs', ref('a', 'a2'), ref('b', 'b2'))));
    await applied(await w.send('bea', decide('theirs', 'active')));
    const theirs = w.link('theirs')!;
    const byBea = await applied(await w.send('bea', linkRemove('theirs', 'b')));
    const undo = byBea.change.inverse as CanvasCommand;
    expect(undo).toEqual({ type: 'link.add', link: theirs, via: 'to' });
    const version = w.store.canvases.get('main').version;
    const throughA = { type: 'link.add', link: theirs, via: 'from' } as CanvasCommand;
    expect(await outcome(await w.send('ann', throughA, { undo: true }))).toEqual([
      400,
      'a whole link may be sent only by the undo of a removal of link "theirs"',
    ]);
    expect(w.link('theirs')).toBeUndefined();
    expect(w.store.canvases.get('main').version).toBe(version);
    await applied(await w.send('bea', undo, { undo: true }));
    expect(w.link('theirs')).toEqual(theirs);
  });

  test('reversing: write on the via board, consent asked again, logged once, undone exactly or refused', async () => {
    const reverse = (linkId: Id, via: 'from' | 'to'): CanvasCommand => ({ type: 'link.reverse', linkId, via });
    await applied(await w.send('ann', linkAdd('r', ref('a', 'a1'), ref('b', 'b1'))));
    w.setClock('2026-11-08T09:10:00.000Z');
    await applied(await w.send('bea', decide('r', 'active')));
    const original = w.link('r')!;
    await applied(await w.setIncoming('aaron', 'a', 'admin'));

    // A viewer of the via board may not reverse; nor an EDITOR of the other end only.
    const version = w.store.canvases.get('main').version;
    expect(await outcome(await w.send('vic', reverse('r', 'from')))).toEqual([403, ROLE_DENIED]);
    // "from" of the reversed link is b: Ann writes a only.
    expect(await outcome(await w.send('ann', reverse('r', 'from')))).toEqual([403, ROLE_DENIED]);
    expect(w.store.canvases.get('main').version).toBe(version);

    // Bea asks from b, which becomes the source: a asks for an ADMIN.
    w.setClock('2026-11-08T09:20:00.000Z');
    const reversed = await applied(await w.send('bea', reverse('r', 'from')));
    const bea = { kind: 'person', personId: 'u-bea' };
    expect(w.link('r')).toEqual({
      ...original,
      from: ref('b', 'b1'),
      to: ref('a', 'a1'),
      state: 'pending',
      approval: 'admin',
      askedFrom: 'from',
      createdBy: { by: bea, at: '2026-11-08T09:20:00.000Z' },
      decidedBy: null,
    });
    const log = (await (await w.call('GET', '/api/canvases/main/changes', 'vic')).json()) as CanvasChangeEntry[];
    expect(log.filter((e) => e.command.type === 'link.reverse')).toHaveLength(1);
    expect(reversed.change.principal).toBe('u-bea');

    // The undo puts the original back exactly, as an undo only.
    const inverse = reversed.change.inverse as CanvasCommand;
    expect((await outcome(await w.send('bea', inverse)))[0]).toBe(400);
    const undone = await applied(await w.send('bea', inverse, { undo: true }));
    expect(w.link('r')).toEqual(original);

    // Redo, then the other board decides: the undo is refused and the link stays.
    await applied(await w.send('bea', undone.change.inverse as CanvasCommand, { undo: true }));
    await applied(await w.send('aaron', decide('r', 'active')));
    const decided = w.link('r');
    expect(await outcome(await w.send('bea', inverse, { undo: true }))).toEqual([
      409,
      'link "r" changed since it was reversed',
    ]);
    expect(w.link('r')).toEqual(decided);
  });

  test("another person's logged restore or redo asks the other board again; one's own is exact (#37)", async () => {
    const reverse = (linkId: Id, via: 'from' | 'to'): CanvasCommand => ({ type: 'link.reverse', linkId, via });
    const ann = { kind: 'person', personId: 'u-ann' };
    // Erin, an editor of a and b, reverses a1→b1 through a and undoes it.
    await applied(await w.send('erin', linkAdd('r', ref('a', 'a1'), ref('b', 'b1'))));
    const reversed = await applied(await w.send('erin', reverse('r', 'to')));
    const undone = await applied(await w.send('erin', reversed.change.inverse as CanvasCommand, { undo: true }));
    // Ann, an editor of a only, sends Erin's logged redo: b asks its editors first.
    w.setClock('2026-11-08T09:30:00.000Z');
    const redo = undone.change.inverse as CanvasCommand;
    const byAnn = await applied(await w.send('ann', redo, { undo: true }));
    expect(w.link('r')).toMatchObject({
      from: ref('b', 'b1'),
      to: ref('a', 'a1'),
      state: 'pending',
      approval: 'editor',
      askedFrom: 'to',
      createdBy: { by: ann, at: '2026-11-08T09:30:00.000Z' },
      decidedBy: null,
    });
    // Her own undo of that redo puts Erin's active link back.
    await applied(await w.send('ann', byAnn.change.inverse as CanvasCommand, { undo: true }));
    expect(w.link('r')).toEqual(undone.doc.links.find((l) => l.id === 'r'));

    // Erin removes it through a; Ann's restore of Erin's removal waits for b too.
    const removed = await applied(await w.send('erin', linkRemove('r', 'a')));
    const restore = removed.change.inverse as CanvasCommand;
    await applied(await w.send('ann', restore, { undo: true }));
    expect(stateOf(w.link('r'))).toEqual(['pending', 'editor']);
    // Erin's own restore is exact.
    await applied(await w.send('ann', linkRemove('r', 'a')));
    await applied(await w.send('erin', restore, { undo: true }));
    expect(w.link('r')).toEqual((restore as Extract<CanvasCommand, { type: 'link.add' }>).link);
  });

  test('retyping: an editor of both ends retypes at once; the logged inverse as undo puts it back; a forged put-back is 400', async () => {
    const retype = (linkId: Id, typeId: Id, via: 'from' | 'to'): CanvasCommand => ({
      type: 'link.retype',
      linkId,
      typeId,
      via,
    });
    await applied(await w.send('erin', linkAdd('t', ref('a', 'a1'), ref('b', 'b1'))));
    const original = w.link('t')!;
    expect(original.state).toBe('active');

    // A viewer may not retype.
    expect(await outcome(await w.send('vic', retype('t', 'blocks', 'from')))).toEqual([403, ROLE_DENIED]);

    w.setClock('2026-11-08T09:30:00.000Z');
    const retyped = await applied(await w.send('erin', retype('t', 'blocks', 'from')));
    expect(w.link('t')).toMatchObject({ typeId: 'blocks', from: original.from, to: original.to, state: 'active' });
    const log = (await (await w.call('GET', '/api/canvases/main/changes', 'vic')).json()) as CanvasChangeEntry[];
    expect(log.filter((e) => e.command.type === 'link.retype')).toHaveLength(1);

    // The inverse is an undo only: sent as a new write it is refused and nothing changes.
    const inverse = retyped.change.inverse as Extract<CanvasCommand, { type: 'link.retype' }>;
    const message = 'a retyped link may be put back only by the undo of its retyping (link "t")';
    expect(await outcome(await w.send('erin', inverse))).toEqual([400, message]);
    // A put-back the log does not hold (another type made up by the client) is refused too.
    const forged = { ...inverse, link: { ...inverse.link!, typeId: 'needs' }, typeId: 'needs' } as CanvasCommand;
    expect(await outcome(await w.send('erin', forged, { undo: true }))).toEqual([400, message]);
    expect(w.link('t')?.typeId).toBe('blocks');

    await applied(await w.send('erin', inverse, { undo: true }));
    expect(w.link('t')).toEqual(original);
  });

  test('the incoming-links setting needs ADMIN', async () => {
    expect(await outcome(await w.setIncoming('bea', 'b', 'open'))).toEqual([403, ROLE_DENIED]);
    expect(w.store.get('b').incomingLinks).toBeUndefined();
    await applied(await w.setIncoming('bob', 'b', 'open'));
    expect(w.store.get('b').incomingLinks).toBe('open');
  });

  test('the board types must consent to the link', async () => {
    // A loner board open to every member, so Erin may write on both ends: only the board types refuse.
    await w.store.create('l', 'Loner', { canvasId: 'main', type: LONER });
    await w.store.apply('l', { type: 'lane.create', lane: { id: 'lane', title: 'Lane' } }, MIGRATION_ACTOR);
    await w.store.apply('l', { type: 'card.create', card: { id: 'l1', laneId: 'lane', title: 'l1' } }, MIGRATION_ACTOR);
    expect(await outcome(await w.send('erin', linkAdd('lone', ref('a', 'a1'), ref('l', 'l1'))))).toEqual([
      400,
      `a "main" board can't link to a "${LONER}" board`,
    ]);
    expect(await outcome(await w.send('erin', linkAdd('lone', ref('l', 'l1'), ref('a', 'a1'))))).toEqual([
      400,
      `a "${LONER}" board can't link to a "main" board`,
    ]);
    expect(w.store.canvases.get('main').links).toEqual([]);
  });

  test('a via board that is missing or on another canvas is the canvas manager’s', async () => {
    for (const boardId of ['zz', 'bo']) {
      const cmd = linkAdd(`via-${boardId}`, ref(boardId, `${boardId}1`), ref('b', 'b1'));
      expect(await outcome(await w.send('erin', cmd)), boardId).toEqual([403, ROLE_DENIED]);
      expect(await outcome(await w.send('superadmin', cmd)), boardId).toEqual([
        404,
        `board "${boardId}" is not on canvas "main"`,
      ]);
    }
  });
});

describe('links over REST with an organisation admin token', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
  });
  afterEach(async () => {
    await w.close();
  });

  test('an organisation admin token: every link is active at once', async () => {
    for (const [i, setting] of (['open', 'editor', 'admin'] as const).entries()) {
      await applied(await w.setIncoming(undefined, 'b', setting));
      await applied(await w.send(undefined, linkAdd(`off-${setting}`, ref('a', `a${i + 1}`), ref('b', 'b1'))));
      expect(stateOf(w.link(`off-${setting}`)), setting).toEqual(['active', null]);
    }
  });
});
