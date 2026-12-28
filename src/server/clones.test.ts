import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { User } from '../shared/accounts';
import type { CanvasChangeEntry, CanvasDoc } from '../shared/canvas';
import { cloneEnd } from '../shared/clones';
import { ROLE_DENIED } from '../shared/permissions';
import { asAgentSelf } from '../shared/testing';
import type { Actor, ChangeEntry, Command, Id } from '../shared/types';
import { createApp } from './app';
import { createAuthorize } from './auth/authorize';
import { createSessions } from './auth/sessions';
import { giveRole, signIn } from './auth/testing';
import { createToken } from './auth/tokens';
import { MIGRATION_ACTOR } from './migrateRoles';
import { createOrgState } from './org';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testAuth, testUser } from './testing/auth';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const T1 = '2026-11-09T09:00:00.000Z';
const NOT_BY_CLIENT = '"clone.noted" is written by the server only';

const PEOPLE = ['erin', 'olga', 'hal', 'vic', 'superadmin'] as const;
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

const ref = (boardId: Id, cardId: Id) => ({ boardId, cardId });
const cloneAdd = (id: Id, of: { boardId: Id; cardId: Id }): Command => ({
  type: 'clone.add',
  clone: { id, of, laneId: 'lane' },
});
const setStatus = (cardId: Id, statusId: Id): Command => ({ type: 'card.setStatus', cardId, statusId });
const retitle = (cardId: Id, title: string): Command => ({ type: 'card.update', cardId, patch: { title } });

/**
 * A fresh file storage with canvas `main` (boards a, b and c) and canvas `ops` (board bo), each test its own. Every monkeypatch below is on this world's own instances and is safe only because of that.
 */
async function openWorld(withPeople: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'sab-clones-'));
  const backend = new FileBackend(dir);
  let ticks = 0;
  let ids = 0;
  const now = () => new Date(Date.parse(T1) + ++ticks * 1000).toISOString();
  const store = await BoardStore.open(backend, { now, newId: () => `id-${++ids}` });
  const authorize = createAuthorize(store);
  const auth = testAuth(store, { publicUrl: PUBLIC_URL, now: now });
  const app: Hono = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, authorize, auth });

  const onMain = (cmd: Parameters<typeof store.canvases.apply>[1]) =>
    store.canvases.apply('main', cmd, MIGRATION_ACTOR);
  await store.canvases.create('main', 'Main', '', MIGRATION_ACTOR);
  await store.canvases.create('ops', 'Ops', '', MIGRATION_ACTOR);
  const board = async (id: Id, canvasId = 'main') => {
    await store.create(id, `Board ${id}`, { canvasId });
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
  const anyone = { authorization: `Bearer ${(await createToken(store.accounts, 'u-root', 'test', now)).secret}` };
  const credentials = (who: Person | undefined): Record<string, string> => (who ? { cookie: as[who] } : anyone);
  if (withPeople) {
    const sessions = createSessions(backend.accounts, now);
    for (const name of PEOPLE) as[name] = await signIn(store, sessions, userNamed(name));
    // The boards of main are restricted: Erin and Olga edit a and c, Erin and Hal edit b. Vic is a viewer.
    const editors = async (boardId: Id, names: Person[]) => {
      for (const name of names) {
        await store.apply(boardId, { type: 'board.addEditor', userId: `u-${name}` }, MIGRATION_ACTOR);
      }
      await store.apply(boardId, { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    };
    await editors('a', ['erin', 'olga']);
    await editors('b', ['erin', 'hal']);
    await editors('c', ['erin', 'olga']);
    await store.accounts.setKind('u-vic', 'viewer', { at: now(), actor: MIGRATION_ACTOR });
  }

  /** A board command over REST, by `who` (undefined: an organisation admin's token, acting as the agent the body names). */
  const send = (who: Person | undefined, boardId: Id, command: unknown, extra: Record<string, unknown> = {}) =>
    app.request(`${PUBLIC_URL}/api/boards/${boardId}/commands`, {
      method: 'POST',
      headers: { host: HOST, ...credentials(who), 'content-type': 'application/json' },
      body: JSON.stringify({ command, ...(who ? {} : { actor: asAgentSelf }), ...extra }),
    });
  const addClone = (hostId: Id, cloneId: Id, of: { boardId: Id; cardId: Id }) =>
    store.apply(hostId, cloneAdd(cloneId, of), MIGRATION_ACTOR);
  const log = (boardId: Id) => store.changes(boardId);
  const last = (boardId: Id): ChangeEntry => log(boardId).at(-1)!;

  return {
    dir,
    backend,
    store,
    app,
    authorize,
    as,
    send,
    addClone,
    log,
    last,
    onMain,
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
  return (await res.json()) as { change: ChangeEntry };
};
const lengths = (w: World) => ({ a: w.log('a').length, b: w.log('b').length, c: w.log('c').length });
const person = (name: string): Actor => ({ kind: 'person', personId: `u-${name}` });

describe('a write on a cloned card, across boards', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.addClone('b', 'k1', ref('a', 'a1'));
    await w.addClone('c', 'k2', ref('a', 'a1'));
    // Erin's first write on a joins its roster; that is a log line of its own, kept out of the counts below.
    await w.store.apply(
      'a',
      { type: 'config.update', patch: { people: [{ id: 'u-erin', name: 'erin', initials: 'ER' }] } },
      MIGRATION_ACTOR,
    );
  });
  afterEach(async () => {
    await w.close();
  });

  test('an edit of a cloned card commits the owner change and one reference entry per host as one', async () => {
    await w.store.apply('b', { type: 'checkIn.start', id: 'ci1', baseline: { kind: 'lastCheckIn' } }, MIGRATION_ACTOR);
    const before = lengths(w);

    const { change } = await applied(await w.send('erin', 'a', setStatus('a1', 'in-progress')));

    expect(w.last('a')).toEqual(change);
    expect(change).toMatchObject({
      actor: person('erin'),
      principal: 'u-erin',
      command: setStatus('a1', 'in-progress'),
    });
    expect(lengths(w)).toEqual({ a: before.a + 1, b: before.b + 1, c: before.c + 1 });
    for (const [host, cloneId, checkInId] of [
      ['b', 'k1', 'ci1'],
      ['c', 'k2', null],
    ] as const) {
      expect(w.last(host), host).toEqual({
        seq: w.store.get(host).version,
        at: change.at,
        actor: person('erin'),
        principal: 'u-erin',
        checkInId,
        command: {
          type: 'clone.noted',
          owner: { boardId: 'a', seq: change.seq, command: 'card.setStatus' },
          cloneIds: [cloneId],
        },
        inverse: null,
        cardIds: [cloneId],
      });
    }
    // The index follows the clones, and an uncloned card has none.
    expect(w.store.clonesOfCard('a', 'a1')).toEqual([
      { boardId: 'b', cloneId: 'k1' },
      { boardId: 'c', cloneId: 'k2' },
    ]);
    expect(w.store.clonesOfCard('a', 'a2')).toEqual([]);
  });

  test("an uncloned card's edit is a plain commit", async () => {
    let many = 0;
    const commitMany = w.backend.commitMany.bind(w.backend);
    w.backend.commitMany = (writes) => {
      many++;
      return commitMany(writes);
    };
    const before = lengths(w);
    await applied(await w.send('erin', 'a', setStatus('a2', 'in-progress')));
    expect(many).toBe(0);
    expect(lengths(w)).toEqual({ ...before, a: before.a + 1 });
  });

  test('a failing commitMany leaves every board as it was', async () => {
    const commitMany = w.backend.commitMany.bind(w.backend);
    w.backend.commitMany = async () => {
      throw new Error('disk full');
    };
    const before = { ...lengths(w), versions: ['a', 'b', 'c'].map((id) => w.store.get(id).version) };
    await expect(w.store.apply('a', setStatus('a1', 'in-progress'), MIGRATION_ACTOR)).rejects.toThrow('disk full');
    expect({ ...lengths(w), versions: ['a', 'b', 'c'].map((id) => w.store.get(id).version) }).toEqual(before);
    expect(w.store.get('a').cards.find((c) => c.id === 'a1')?.statusId).not.toBe('in-progress');

    w.backend.commitMany = commitMany;
    await w.store.apply('a', setStatus('a1', 'in-progress'), MIGRATION_ACTOR);
    expect(lengths(w)).toEqual({ a: before.a + 1, b: before.b + 1, c: before.c + 1 });
  });

  test("writes on two boards cloning each other's cards don't deadlock", async () => {
    await w.addClone('a', 'kb', ref('b', 'b1'));
    const before = lengths(w);
    const sent: Promise<unknown>[] = [];
    for (let n = 0; n < 10; n++) {
      sent.push(w.store.apply('a', retitle('a1', `a-${n}`), MIGRATION_ACTOR));
      sent.push(w.store.apply('b', retitle('b1', `b-${n}`), MIGRATION_ACTOR));
    }
    await Promise.race([
      Promise.all(sent),
      new Promise((_, reject) => setTimeout(() => reject(new Error('deadlock')), 5000)),
    ]);
    const noted = (id: Id) => w.log(id).filter((e) => e.command.type === 'clone.noted');
    expect(noted('b')).toHaveLength(10);
    expect(noted('c')).toHaveLength(10);
    expect(noted('a')).toHaveLength(10);
    // Each board's own writes are 10, its notes 10 (a), 10 + 10 (b: its own edits, a's notes), so counts add up.
    expect(w.log('a').length - before.a).toBe(20);
    expect(w.log('b').length - before.b).toBe(20);
    expect(w.log('c').length - before.c).toBe(10);
  });

  test('a write on a cloned card keeps its order after an earlier write on it', async () => {
    const first = w.store.apply('a', retitle('a1', 'first'), MIGRATION_ACTOR);
    const second = w.store.apply('a', setStatus('a1', 'blocked'), MIGRATION_ACTOR);
    const third = w.store.apply('a', retitle('a1', 'third'), MIGRATION_ACTOR);
    await Promise.all([first, second, third]);
    expect(
      w
        .log('a')
        .slice(-3)
        .map((e) => e.command.type),
    ).toEqual(['card.update', 'card.setStatus', 'card.update']);
    expect(w.store.get('a').cards.find((c) => c.id === 'a1')).toMatchObject({ title: 'third', statusId: 'blocked' });
  });

  test('a host write racing the across commit takes its own seq', async () => {
    let reached!: () => void;
    const atCommit = new Promise<void>((r) => {
      reached = r;
    });
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const commitMany = w.backend.commitMany.bind(w.backend);
    w.backend.commitMany = async (writes) => {
      reached();
      await held;
      return commitMany(writes);
    };
    const across = w.store.apply('a', retitle('a1', 'x'), MIGRATION_ACTOR);
    await atCommit;
    const plain = w.store.apply('b', retitle('b2', 'late'), MIGRATION_ACTOR);
    release();
    await Promise.all([across, plain]);
    const seqs = w.log('b').map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(w.store.get('b').version).toBe(seqs.length);
    expect(w.last('b').command).toMatchObject({ type: 'card.update' }); // the plain write came second
    // What is on disk replays: a duplicate seq would refuse to open. (The open then migrates the board's group away.)
    const written = w.log('b');
    await w.store.close();
    const again = await BoardStore.open(new FileBackend(w.dir));
    expect(again.changes('b').slice(0, seqs.length)).toEqual(written);
    expect(again.clonesOfCard('a', 'a1')).toHaveLength(2);
    await again.close();
  });
});

describe('who may change a clone and its card', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.addClone('b', 'k1', ref('a', 'a1'));
  });
  afterEach(async () => {
    await w.close();
  });

  test('the editor of the owner changes the card, the editor of the host moves the clone', async () => {
    const before = lengths(w);
    expect(await outcome(await w.send('hal', 'a', setStatus('a1', 'in-progress')))).toEqual([403, ROLE_DENIED]);
    expect(lengths(w)).toEqual(before);
    const move = { type: 'clone.move', cloneId: 'k1', laneId: 'lane', zoneId: null, x: 400, y: 20 };
    await applied(await w.send('hal', 'b', move));
    expect(w.store.get('b').clones?.[0]).toMatchObject({ x: 400, y: 20 });

    const peopleOfB = w.store.get('b').people;
    const agentsOfB = w.store.get('b').agents;
    const done = await applied(await w.send('olga', 'a', setStatus('a1', 'in-progress')));
    expect(w.last('b').command).toMatchObject({ type: 'clone.noted', owner: { boardId: 'a', seq: done.change.seq } });
    expect(w.last('b').actor).toEqual(person('olga'));
    expect(w.store.get('b').people).toEqual(peopleOfB);
    expect(w.store.get('b').agents).toEqual(agentsOfB);

    expect(await outcome(await w.send('olga', 'b', { ...move, x: 10 }))).toEqual([403, ROLE_DENIED]);
    for (const [boardId, command] of [
      ['a', setStatus('a1', 'done')],
      ['b', { ...move, x: 11 }],
    ] as const) {
      expect(await outcome(await w.send('vic', boardId, command)), boardId).toEqual([403, ROLE_DENIED]);
    }
  });

  test('a card command that names a clone is told where the card is', async () => {
    const res = await w.send('hal', 'b', setStatus('k1', 'done'));
    expect(await outcome(res)).toEqual([
      400,
      'card "k1" is a linked clone of card "a1" on board "a": change it on that board',
    ]);
  });

  test('a demotion before the turn is honoured on a retried write', async () => {
    // A canvas write whose commit is held, and the edit behind it.
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const commitCanvas = w.backend.commitCanvas.bind(w.backend);
    let first = true;
    w.backend.commitCanvas = async (canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc) => {
      if (first && canvasId === 'main') {
        first = false;
        await held;
      }
      return commitCanvas(canvasId, change, doc);
    };
    let rerouted!: () => void;
    const reached = new Promise<void>((r) => {
      rerouted = r;
    });
    const withCanvas = w.store.canvases.withCanvas.bind(w.store.canvases);
    w.store.canvases.withCanvas = ((canvasId, fn) => {
      const result = withCanvas(canvasId, fn);
      rerouted();
      return result;
    }) as typeof w.store.canvases.withCanvas;

    // Board access is changed in the board's own order, so the demotion that can land between the two turns is the end
    // of an organisation admin's override: a is restricted, and only the override lets them write on it.
    let clock = T1;
    const org = await createOrgState(w.store.accounts, () => clock);
    w.store.attachOrg(org);
    await org.startOverride({ id: 'u-superadmin' }, 'rescue');
    const slow = w.onMain({ type: 'canvas.update', patch: { name: 'Main 2' } });
    const admin = (await w.store.accounts.getUser('u-superadmin'))!;
    const scope = { canvasId: 'main', boardId: 'a' };
    const response = w.send('superadmin', 'a', setStatus('a1', 'in-progress'));
    await reached;
    // The edit passed its first turn while the override was on; only the retried turn can refuse it.
    expect(w.authorize.roleOn(admin, scope).board).toBe('admin');
    const before = lengths(w);
    clock = '2026-11-09T10:00:01.000Z';
    release();
    await slow;
    expect(w.authorize.roleOn(admin, scope).board).toBe('viewer');
    expect(await outcome(await response)).toEqual([403, ROLE_DENIED]);
    expect(lengths(w)).toEqual(before);
    org.close();
  });
});

describe('the restore of a clone, and the server-only note', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.addClone('b', 'k1', ref('a', 'a1'));
  });
  afterEach(async () => {
    await w.close();
  });

  test('the restore only as the inverse of a logged removal', async () => {
    const removal = await applied(await w.send('hal', 'b', { type: 'clone.remove', cloneId: 'k1' }));
    expect(w.store.get('b').clones).toBeUndefined();
    const restore = removal.change.inverse!;
    expect(restore.type).toBe('clone.restore');

    await applied(await w.send('hal', 'b', restore, { undo: true }));
    expect(w.store.get('b').clones?.map((k) => k.id)).toEqual(['k1']);
    // Used up: the clone is back, and a second restore matches no deletion that is still open.
    expect(await outcome(await w.send('hal', 'b', restore, { undo: true }))).toEqual([
      409,
      'restore must match a recorded deletion',
    ]);

    // Forgeries against a fresh removal: nothing but the exact inverse lands.
    await applied(await w.send('hal', 'b', { type: 'clone.remove', cloneId: 'k1' }));
    const clone = (restore as Extract<Command, { type: 'clone.restore' }>).clone;
    const forged: Record<string, unknown>[] = [
      { type: 'clone.restore', clone: { ...clone, x: clone.x + 1 } },
      { type: 'clone.restore', clone: { ...clone, of: ref('a', 'a2') } },
      { type: 'clone.restore', clone: { ...clone, createdBy: { by: person('hal'), at: T1 } } },
      { type: 'clone.restore', clone: { ...clone, extra: true } },
      { ...restore, skipReactions: true },
    ];
    for (const command of forged) {
      for (const extra of [{}, { undo: true }]) {
        expect(await outcome(await w.send('hal', 'b', command, extra)), JSON.stringify(command)).toEqual([
          409,
          'restore must match a recorded deletion',
        ]);
      }
    }
    expect(w.store.get('b').clones).toBeUndefined();
    await applied(await w.send('hal', 'b', restore, { undo: true }));
    expect(w.store.get('b').clones).toEqual([clone]);
  });

  test('clone.noted is refused on every route, undo included', async () => {
    const noted = {
      type: 'clone.noted',
      owner: { boardId: 'a', seq: 1, command: 'card.setStatus' },
      cloneIds: ['k1'],
    };
    const before = lengths(w);
    const tries = [
      noted,
      { type: 'batch', commands: [noted] },
      {
        type: 'batch',
        commands: [{ type: 'clone.move', cloneId: 'k1', laneId: 'lane', zoneId: null, x: 5, y: 5 }, noted],
      },
    ];
    // The guard answers first, for the organisation admin too: no role holds the server-only action.
    for (const who of ['superadmin', 'erin', 'hal', 'vic'] as const) {
      for (const command of tries) {
        for (const extra of [{}, { undo: true }]) {
          expect(await outcome(await w.send(who, 'b', command, extra)), `${who} ${JSON.stringify(command)}`).toEqual([
            403,
            ROLE_DENIED,
          ]);
        }
      }
    }
    await expect(w.store.apply('b', noted as Command, MIGRATION_ACTOR)).rejects.toThrow(NOT_BY_CLIENT);
    await expect(w.store.apply('b', noted as Command, MIGRATION_ACTOR, { undo: true })).rejects.toThrow(NOT_BY_CLIENT);
    expect(lengths(w)).toEqual(before);
    expect(w.store.get('b').clones?.[0]).toMatchObject({ x: expect.any(Number) });
  });
});

describe('deletion and clone sources', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
  });
  afterEach(async () => {
    await w.close();
  });

  test('deletion and undo leave and heal a placeholder', async () => {
    await w.addClone('b', 'k1', ref('a', 'a1'));
    const cloneBefore = structuredClone(w.store.get('b').clones);
    const end = () => cloneEnd(w.store.get('b').clones![0]!, (id) => w.store.get(id)).kind;
    expect(end()).toBe('card');

    const deletion = await applied(await w.send('erin', 'a', { type: 'card.delete', cardId: 'a1' }));
    expect(w.last('b').command).toEqual({
      type: 'clone.noted',
      owner: { boardId: 'a', seq: deletion.change.seq, command: 'card.delete' },
      cloneIds: ['k1'],
    });
    expect(w.store.get('b').clones).toEqual(cloneBefore);
    expect(end()).toBe('card-gone');

    const undone = await applied(await w.send('erin', 'a', deletion.change.inverse, { undo: true }));
    expect(w.last('b').command).toEqual({
      type: 'clone.noted',
      owner: { boardId: 'a', seq: undone.change.seq, command: 'card.restore' },
      cloneIds: ['k1'],
    });
    expect(end()).toBe('card');
    expect(w.store.get('b').clones).toEqual(cloneBefore);
  });

  test('clone.add reads its source in the turn', async () => {
    await applied(await w.send('erin', 'a', { type: 'card.delete', cardId: 'a2' }));
    expect(await outcome(await w.send('erin', 'b', cloneAdd('k9', ref('a', 'a2'))))).toEqual([
      404,
      'card "a2" is not on board "a"',
    ]);
    const other = await outcome(await w.send('erin', 'b', cloneAdd('k9', ref('bo', 'bo1'))));
    const missing = await outcome(await w.send('erin', 'b', cloneAdd('k9', ref('nowhere', 'x1'))));
    // No oracle for boards: one on another canvas and one that doesn't exist answer alike.
    expect(other).toEqual([404, 'board "bo" is not on canvas "main"']);
    expect(missing).toEqual([404, 'board "nowhere" is not on canvas "main"']);
    expect(w.store.get('b').clones).toBeUndefined();
  });

  test('a clone of a clone is refused, the first clone stays addable', async () => {
    await w.addClone('b', 'k1', ref('a', 'a1'));
    expect((await outcome(await w.send('erin', 'c', cloneAdd('k5', ref('b', 'k1')))))[0]).toBe(400);
    await applied(await w.send('erin', 'c', cloneAdd('k5', ref('a', 'a1'))));
    expect(w.store.clonesOfCard('a', 'a1')).toEqual([
      { boardId: 'b', cloneId: 'k1' },
      { boardId: 'c', cloneId: 'k5' },
    ]);
  });

  test('the index follows removal and survives a reopen', async () => {
    await w.addClone('b', 'k1', ref('a', 'a1'));
    await w.addClone('c', 'k2', ref('a', 'a1'));
    await w.store.apply('b', { type: 'clone.remove', cloneId: 'k1' }, MIGRATION_ACTOR);
    expect(w.store.clonesOfCard('a', 'a1')).toEqual([{ boardId: 'c', cloneId: 'k2' }]);
    const before = lengths(w);
    await w.store.apply('a', retitle('a1', 'now'), MIGRATION_ACTOR);
    expect(lengths(w)).toEqual({ a: before.a + 1, b: before.b, c: before.c + 1 });

    await w.store.close();
    const again = await BoardStore.open(new FileBackend(w.dir));
    expect(again.clonesOfCard('a', 'a1')).toEqual([{ boardId: 'c', cloneId: 'k2' }]);
    await again.close();
  });

  test("a clone that reuses a deleted card's id writes no note where that card is still cloned", async () => {
    await w.addClone('b', 'k1', ref('a', 'a1'));
    await w.store.apply('a', { type: 'card.delete', cardId: 'a1' }, MIGRATION_ACTOR);
    const before = lengths(w);
    await w.addClone('a', 'a1', ref('c', 'c1'));
    await w.store.apply(
      'a',
      { type: 'clone.move', cloneId: 'a1', laneId: 'lane', zoneId: null, x: 700, y: 20 },
      MIGRATION_ACTOR,
    );
    await w.store.apply('a', { type: 'clone.remove', cloneId: 'a1' }, MIGRATION_ACTOR);
    expect(lengths(w)).toEqual({ a: before.a + 3, b: before.b, c: before.c });
  });
});

describe('an organisation admin token', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
  });
  afterEach(async () => {
    await w.close();
  });

  test('clones work for everyone', async () => {
    await applied(await w.send(undefined, 'b', cloneAdd('k1', ref('a', 'a1'))));
    const edit = await applied(await w.send(undefined, 'a', setStatus('a1', 'in-progress')));
    expect(w.last('b')).toMatchObject({
      actor: asAgentSelf,
      command: { type: 'clone.noted', owner: { boardId: 'a', seq: edit.change.seq } },
    });
    const removal = await applied(await w.send(undefined, 'b', { type: 'clone.remove', cloneId: 'k1' }));
    await applied(await w.send(undefined, 'b', removal.change.inverse, { undo: true }));
    expect(w.store.get('b').clones?.map((k) => k.id)).toEqual(['k1']);
    // The server's note is refused here too: no role may send it, an organisation admin's token included.
    const noted = { type: 'clone.noted', owner: { boardId: 'a', seq: 1, command: 'x' }, cloneIds: ['k1'] };
    for (const command of [noted, { type: 'batch', commands: [noted] }]) {
      expect(await outcome(await w.send(undefined, 'b', command))).toEqual([403, ROLE_DENIED]);
      expect(await outcome(await w.send(undefined, 'b', command, { undo: true }))).toEqual([403, ROLE_DENIED]);
    }
  });
});

describe('order, listeners and guards of a write across boards', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.addClone('b', 'k1', ref('a', 'a1'));
    await w.addClone('c', 'k2', ref('a', 'a1'));
  });
  afterEach(async () => {
    await w.close();
  });

  /** Holds the next commit of canvas `main`, and says when a write was handed to the canvas queue. */
  const gateCanvas = () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const commitCanvas = w.backend.commitCanvas.bind(w.backend);
    let first = true;
    w.backend.commitCanvas = async (canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc) => {
      if (first) {
        first = false;
        await held;
      }
      return commitCanvas(canvasId, change, doc);
    };
    let handed!: () => void;
    const reached = new Promise<void>((r) => {
      handed = r;
    });
    const withCanvas = w.store.canvases.withCanvas.bind(w.store.canvases);
    w.store.canvases.withCanvas = ((canvasId, fn) => {
      const result = withCanvas(canvasId, fn);
      handed();
      return result;
    }) as typeof w.store.canvases.withCanvas;
    return { release, reached };
  };
  const titleOf = (id: Id) => w.store.get('a').cards.find((c) => c.id === id)?.title;
  const titles = () =>
    w
      .log('a')
      .filter((e) => e.command.type === 'card.update')
      .map((e) => (e.command as { patch: { title: string } }).patch.title);

  test('a later write on the board follows a waiting cloned-card write into the canvas queue and lands after it', async () => {
    // (Before phase 3b this was shown with board.setCluster; no other board command runs in the canvas queue now.)
    const { release, reached } = gateCanvas();
    const slow = w.onMain({ type: 'canvas.update', patch: { name: 'Main 2' } });
    const cloned = w.store.apply('a', retitle('a1', 'cloned'), MIGRATION_ACTOR);
    await reached;
    // a2 is shown nowhere else: alone it would take the board turn at once.
    const plain = w.store.apply('a', retitle('a2', 'plain'), MIGRATION_ACTOR);
    await new Promise((r) => setTimeout(r, 20));
    expect(titleOf('a2')).toBe('a2');
    release();
    await Promise.all([slow, cloned, plain]);
    expect(titles().slice(-2)).toEqual(['cloned', 'plain']);
    expect(titleOf('a2')).toBe('plain');
  });

  test('a write overtakes no earlier write on its card once the clones are gone', async () => {
    const { release, reached } = gateCanvas();
    const slow = w.onMain({ type: 'canvas.update', patch: { name: 'Main 2' } });
    const first = w.store.apply('a', retitle('a1', 'first'), MIGRATION_ACTOR);
    await reached;
    await w.store.apply('b', { type: 'clone.remove', cloneId: 'k1' }, MIGRATION_ACTOR);
    await w.store.apply('c', { type: 'clone.remove', cloneId: 'k2' }, MIGRATION_ACTOR);
    const second = w.store.apply('a', retitle('a1', 'second'), MIGRATION_ACTOR);
    await new Promise((r) => setTimeout(r, 20));
    release();
    await Promise.all([slow, first, second]);
    expect(titles()).toEqual(['first', 'second']);
    expect(titleOf('a1')).toBe('second');
    // Nothing is left in flight: the next write on the card is plain again.
    let many = 0;
    const commitMany = w.backend.commitMany.bind(w.backend);
    w.backend.commitMany = (writes) => {
      many++;
      return commitMany(writes);
    };
    await w.store.apply('a', retitle('a1', 'third'), MIGRATION_ACTOR);
    expect(many).toBe(0);
  });

  test('a refused rerouted write leaves nothing in flight', async () => {
    const { release, reached } = gateCanvas();
    const slow = w.onMain({ type: 'canvas.update', patch: { name: 'Main 2' } });
    const refused = w.store.apply('a', retitle('a1', 'no'), MIGRATION_ACTOR, {
      check: (_board, command) => {
        // Passes the first turn, refuses the retried one.
        if (command.type === 'card.update' && refusing) throw new Error('refused later');
      },
    });
    let refusing = false;
    await reached;
    refusing = true;
    release();
    await slow;
    await expect(refused).rejects.toThrow('refused later');
    await w.store.apply('b', { type: 'clone.remove', cloneId: 'k1' }, MIGRATION_ACTOR);
    await w.store.apply('c', { type: 'clone.remove', cloneId: 'k2' }, MIGRATION_ACTOR);
    let many = 0;
    const commitMany = w.backend.commitMany.bind(w.backend);
    w.backend.commitMany = (writes) => {
      many++;
      return commitMany(writes);
    };
    await w.store.apply('a', retitle('a1', 'plain'), MIGRATION_ACTOR);
    expect(many).toBe(0);
  });

  test('every board is updated in memory before any listener runs', async () => {
    const seen: Record<string, number> = {};
    for (const id of ['a', 'b', 'c']) {
      w.store.subscribe(id, () => {
        for (const other of ['a', 'b', 'c']) seen[`${id}->${other}`] = w.store.get(other).version;
      });
    }
    const before = lengths(w);
    await w.store.apply('a', retitle('a1', 'y'), MIGRATION_ACTOR);
    expect(seen).toEqual({
      ...Object.fromEntries(
        ['a', 'b', 'c'].flatMap((id) => ['a', 'b', 'c'].map((o) => [`${id}->${o}`, before[o as 'a'] + 1])),
      ),
    });
  });

  test('a host that drops its clone while the write waits gets no note, and the edit lands', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const commit = w.backend.commit.bind(w.backend);
    let gated = true;
    let reached!: () => void;
    const atCommit = new Promise<void>((r) => {
      reached = r;
    });
    w.backend.commit = async (boardId, change, board, snapshot) => {
      if (gated && boardId === 'b') {
        gated = false;
        reached();
        await held;
      }
      return commit(boardId, change, board, snapshot);
    };
    const slowOnB = w.store.apply('b', retitle('b2', 'slow'), MIGRATION_ACTOR);
    await atCommit;
    const across = w.store.apply('a', retitle('a1', 'x'), MIGRATION_ACTOR);
    // The write holds a and waits for b's queue; c comes after b in id order.
    await new Promise((r) => setTimeout(r, 20));
    await w.store.apply('c', { type: 'clone.remove', cloneId: 'k2' }, MIGRATION_ACTOR);
    release();
    await Promise.all([slowOnB, across]);
    expect(titleOf('a1')).toBe('x');
    expect(w.log('c').filter((e) => e.command.type === 'clone.noted')).toHaveLength(0);
    expect(w.last('b').command.type).toBe('clone.noted');
  });

  test('a listener of a change made in a canvas turn may write on a cloned card, from a timer or at once', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const writes: Promise<unknown>[] = [];
      // A canvas listener (the canvas change commits in its turn) arms a timer, as the shared-text save does.
      w.store.canvases.subscribe('main', () => {
        setTimeout(() => writes.push(w.store.apply('a', retitle('a1', 'from-timer'), MIGRATION_ACTOR)), 5);
      });
      // A board listener of a change made in a canvas turn (a write on a cloned card) writes at once, unawaited by it.
      let once = false;
      w.store.subscribe('a', () => {
        if (once) return;
        once = true;
        writes.push(w.store.apply('a', retitle('a2', 'at-once'), MIGRATION_ACTOR));
        writes.push(w.store.apply('a', retitle('a1', 'at-once-cloned'), MIGRATION_ACTOR));
      });
      await w.onMain({ type: 'canvas.update', patch: { name: 'Main 3' } });
      await w.store.apply('a', retitle('a1', 'across'), MIGRATION_ACTOR);
      await new Promise((r) => setTimeout(r, 50));
      await Promise.all(writes);
      // Every write lands. The listener's two were sent while the cloned-card write was committing in its canvas turn,
      // so both follow it in the log; the timer's lands in its own turn, whenever that came.
      const seqOf = (title: string) =>
        w.log('a').find((e) => e.command.type === 'card.update' && e.command.patch.title === title)?.seq ?? -1;
      for (const title of ['across', 'at-once', 'at-once-cloned', 'from-timer'])
        expect(seqOf(title), title).toBeGreaterThan(0);
      expect(seqOf('at-once')).toBeGreaterThan(seqOf('across'));
      expect(seqOf('at-once-cloned')).toBeGreaterThan(seqOf('across'));
      expect(titleOf('a2')).toBe('at-once');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('apply called from inside a canvas turn fails instead of hanging', async () => {
    const attempt = w.store.canvases.withCanvas('main', () =>
      w.store.apply('a', retitle('a1', 'inside'), MIGRATION_ACTOR),
    );
    await expect(attempt).rejects.toThrow(/cannot be rerouted/);
    expect(titleOf('a1')).toBe('a1');
  });
});

describe('a later write that depends on an earlier rerouted write', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
    await w.addClone('b', 'k1', ref('a', 'a1'));
  });
  afterEach(async () => {
    await w.close();
  });

  /** Both writes start in the same tick, as a pipelining agent sends them. */
  const both = (first: () => Promise<unknown>, second: () => Promise<unknown>) =>
    Promise.allSettled([first(), second()]).then((r) =>
      r.map((x) => (x.status === 'fulfilled' ? 'ok' : `${x.reason}`)),
    );

  test('a note added and then removed on a cloned card', async () => {
    const outcome = await both(
      () => w.store.apply('a', { type: 'note.add', cardId: 'a1', text: 'hi', noteId: 'n1' }, MIGRATION_ACTOR),
      () => w.store.apply('a', { type: 'note.remove', cardId: 'a1', noteId: 'n1' }, MIGRATION_ACTOR),
    );
    expect(outcome).toEqual(['ok', 'ok']);
    expect(w.store.get('a').cards.find((c) => c.id === 'a1')?.notes ?? []).toEqual([]);
    expect(w.log('b').filter((e) => e.command.type === 'clone.noted')).toHaveLength(2);
  });

  test('the undo of a deletion of a cloned card, and then an edit of it', async () => {
    const deletion = await w.store.apply('a', { type: 'card.delete', cardId: 'a1' }, MIGRATION_ACTOR);
    const outcome = await both(
      () => w.store.apply('a', deletion.change.inverse as Command, MIGRATION_ACTOR, { undo: true }),
      () => w.store.apply('a', retitle('a1', 'back'), MIGRATION_ACTOR),
    );
    expect(outcome).toEqual(['ok', 'ok']);
    expect(w.store.get('a').cards.find((c) => c.id === 'a1')?.title).toBe('back');
  });

  test('a cloned card moved out of a lane, and then the deletion of that lane', async () => {
    await w.store.apply('a', { type: 'lane.create', lane: { id: 'gone', title: 'Gone' } }, MIGRATION_ACTOR);
    await w.store.apply('a', { type: 'card.create', card: { id: 'x', laneId: 'gone', title: 'x' } }, MIGRATION_ACTOR);
    await w.addClone('c', 'kx', ref('a', 'x'));
    const outcome = await both(
      () =>
        w.store.apply(
          'a',
          { type: 'card.move', cardId: 'x', laneId: 'lane', zoneId: null, x: 0, y: 0 },
          MIGRATION_ACTOR,
        ),
      () => w.store.apply('a', { type: 'lane.delete', laneId: 'gone' }, MIGRATION_ACTOR),
    );
    expect(outcome).toEqual(['ok', 'ok']);
    expect(w.store.get('a').lanes.map((l) => l.id)).toEqual(['lane']);
  });
});
