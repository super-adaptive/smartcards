import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { User } from '../shared/accounts';
import type { BoardTypeRegistry } from '../shared/boardTypes/api';
import { BUILT_IN_BOARD_TYPES } from '../shared/boardTypes/registry';
import { storyMapBoardType } from '../shared/boardTypes/storyMap';
import type { CanvasChangeEntry, CanvasCommand, CanvasDoc } from '../shared/canvas';
import { clonesOf } from '../shared/clones';
import { ROLE_DENIED } from '../shared/permissions';
import { itemsOf } from '../shared/storyMap';
import { asAgentSelf } from '../shared/testing';
import type { Actor, Board, ChangeEntry, Command, Id } from '../shared/types';
import { createApp } from './app';
import { createAuthorize, RoleDenied } from './auth/authorize';
import { ensureOnRoster, loginWrite } from './auth/roster';
import { createSessions } from './auth/sessions';
import { giveRole, signIn } from './auth/testing';
import { createToken } from './auth/tokens';
import { MIGRATION_ACTOR } from './migrateRoles';
import { createOrgState } from './org';
import type { DocWrite } from './storage/backend';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testAuth, testUser } from './testing/auth';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const T1 = '2026-11-09T09:00:00.000Z';

const PEOPLE = ['erin', 'olga', 'dana', 'mel', 'dee', 'vic', 'superadmin'] as const;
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
const person = (name: string): Actor => ({ kind: 'person', personId: `u-${name}` });
const RELEASE: Command = { type: 'storyMap.release' };
const release = (...cardIds: Id[]): Command => ({ type: 'storyMap.release', cardIds });
const unrelease = (releaseSeq: number): Command => ({ type: 'storyMap.unrelease', releaseSeq });
const addColumn = (id: Id, laneId: Id): Command => ({
  type: 'storyMap.addColumn',
  column: { id, name: `Column ${id}` },
  laneId,
});
const addStory = (id: Id, zoneId: Id, slot: number): Command => ({
  type: 'storyMap.add',
  card: { id, title: `Story ${id}` },
  zoneId,
  slot,
});
const place = (itemId: Id, zoneId: Id, slot: number): Command => ({ type: 'storyMap.place', itemId, zoneId, slot });
const setSlice = (slice: number): Command => ({ type: 'storyMap.setSlice', slice });
const retitle = (cardId: Id, title: string): Command => ({ type: 'card.update', cardId, patch: { title } });
const setStatus = (cardId: Id, statusId: Id): Command => ({ type: 'card.setStatus', cardId, statusId });
const withoutVersion = (b: Board): Board => ({ ...b, version: 0 });

type StoreOpts = { boardTypes?: BoardTypeRegistry };

/**
 * A fresh file storage with canvas `c1` (boards `main` and `h`) and canvas `c2` (one board, `foreign`), each test its
 * own. `main` has lanes l1, l2 and l3. Every monkeypatch below is on this world's own
 * instances and is safe only because of that.
 */
async function openWorld(withPeople: boolean, storeOpts: StoreOpts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sab-storymap-'));
  const backend = new FileBackend(dir);
  let ticks = 0;
  let ids = 0;
  const now = () => new Date(Date.parse(T1) + ++ticks * 1000).toISOString();
  const store = await BoardStore.open(backend, { now, newId: () => `id-${++ids}`, ...storeOpts });
  const authorize = createAuthorize(store);
  const auth = testAuth(store, { publicUrl: PUBLIC_URL, now: now });
  const app: Hono = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, authorize, auth });

  const onC1 = (cmd: CanvasCommand) => store.canvases.apply('c1', cmd, MIGRATION_ACTOR);
  await store.canvases.create('c1', 'Canvas one', '', MIGRATION_ACTOR);
  await store.canvases.create('c2', 'Canvas two', '', MIGRATION_ACTOR);
  const board = async (id: Id, lanes: Id[], canvasId = 'c1') => {
    await store.create(id, `Board ${id}`, { canvasId });
    for (const laneId of lanes) {
      await store.apply(id, { type: 'lane.create', lane: { id: laneId, title: `Lane ${laneId}` } }, MIGRATION_ACTOR);
    }
  };
  await board('main', ['l1', 'l2', 'l3']);
  await board('h', ['lane']);
  await store.apply('h', { type: 'card.create', card: { id: 'h1', laneId: 'lane', title: 'h1' } }, MIGRATION_ACTOR);
  await board('foreign', ['lane'], 'c2');

  const as = {} as Record<Person, string>;
  // Who `who: undefined` is, now that sign-in is always on: an organisation admin's token, so the agent the body names may do
  // anything, acting for the token's owner.
  await store.accounts.putUser(testUser('u-root', { name: 'Root' }));
  for (const canvasId of ['c1', 'c2']) await giveRole(store, 'u-root', 'superadmin', canvasId);
  const anyone = { authorization: `Bearer ${(await createToken(store.accounts, 'u-root', 'test', now)).secret}` };
  const credentials = (who: Person | undefined): Record<string, string> => (who ? { cookie: as[who] } : anyone);
  /** Puts the token's owner on a board's roster, as its first write would. */
  const joinRoster = async (boardId: Id) => ensureOnRoster(store, boardId, (await store.accounts.getUser('u-root'))!);
  if (withPeople) {
    const sessions = createSessions(backend.accounts, now);
    for (const name of PEOPLE) as[name] = await signIn(store, sessions, userNamed(name));
    // main and h are restricted: Dana is their board admin, Erin and Dee their named editors. Olga and Mel edit only
    // the story maps they are given (`mapAccess`). Vic is a viewer.
    for (const id of ['main', 'h']) {
      await store.apply(id, { type: 'board.addAdmin', userId: 'u-dana' }, MIGRATION_ACTOR);
      for (const name of ['erin', 'dee']) {
        await store.apply(id, { type: 'board.addEditor', userId: `u-${name}` }, MIGRATION_ACTOR);
      }
      await store.apply(id, { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    }
    await store.accounts.setKind('u-vic', 'viewer', { at: now(), actor: MIGRATION_ACTOR });
  }
  /** A story map's own access: Mel its admin, Erin and Olga its named editors. */
  const mapAccess = async (mapId: Id) => {
    await store.apply(mapId, { type: 'board.addAdmin', userId: 'u-mel' }, MIGRATION_ACTOR);
    for (const name of ['erin', 'olga']) {
      await store.apply(mapId, { type: 'board.addEditor', userId: `u-${name}` }, MIGRATION_ACTOR);
    }
  };

  /** A board command over REST, by `who` (undefined: an organisation admin's token, acting as the agent the body names). */
  const send = (who: Person | undefined, boardId: Id, command: unknown, extra: Record<string, unknown> = {}) =>
    app.request(`${PUBLIC_URL}/api/boards/${boardId}/commands`, {
      method: 'POST',
      headers: { host: HOST, ...credentials(who), 'content-type': 'application/json' },
      body: JSON.stringify({ command, ...(who ? {} : { actor: asAgentSelf }), ...extra }),
    });
  const createOver = (who: Person | undefined, body: Record<string, unknown>) =>
    app.request(`${PUBLIC_URL}/api/boards`, {
      method: 'POST',
      headers: { host: HOST, ...credentials(who), 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ...(who ? {} : { actor: asAgentSelf }) }),
    });
  const log = (boardId: Id) => store.changes(boardId);
  const last = (boardId: Id): ChangeEntry => log(boardId).at(-1)!;
  const userOf = async (name: Person) => (await store.accounts.getUser(`u-${name}`))!;

  /**
   * The story map `map` for `main`, shared as main is; with `own`, with its own people added to its access instead
   * (`mapAccess`).
   */
  const makeMap = async (own = false) => {
    const made = await store.canvases.createBoard('c1', 'map', 'Map', MIGRATION_ACTOR, {
      type: 'story-map',
      mainBoardId: 'main',
    });
    if (own && withPeople) {
      for (const name of ['erin', 'dee']) {
        await store.apply('map', { type: 'board.removeEditor', userId: `u-${name}` }, MIGRATION_ACTOR);
      }
      await mapAccess('map');
    }
    return made;
  };
  /**
   * Columns `ca` (lane l1) and `cb` (lane l2); stories s1, s2 and s4 in `ca` (slots 0, 1, 2) and s3 in `cb` (slot 0);
   * the slice line at 2, so a release takes s1, s2 and s3.
   */
  const seedMap = async () => {
    for (const cmd of [
      addColumn('ca', 'l1'),
      addColumn('cb', 'l2'),
      addStory('s1', 'ca', 0),
      addStory('s2', 'ca', 1),
      addStory('s3', 'cb', 0),
      addStory('s4', 'ca', 2),
      setSlice(2),
    ]) {
      await store.apply('map', cmd, MIGRATION_ACTOR);
    }
  };

  /** Holds the next canvas commit, counting every write handed to the canvas queue. */
  const gateCanvas = () => {
    let open!: () => void;
    const held = new Promise<void>((r) => {
      open = r;
    });
    const commitCanvas = backend.commitCanvas.bind(backend);
    let first = true;
    backend.commitCanvas = async (canvasId: Id, change: CanvasChangeEntry, doc: CanvasDoc) => {
      if (first) {
        first = false;
        await held;
      }
      return commitCanvas(canvasId, change, doc);
    };
    let handed = 0;
    const withCanvas = store.canvases.withCanvas.bind(store.canvases);
    store.canvases.withCanvas = ((canvasId, fn) => {
      handed++;
      return withCanvas(canvasId, fn);
    }) as typeof store.canvases.withCanvas;
    const reached = async (n: number) => {
      for (let i = 0; i < 200 && handed < n; i++) await new Promise((r) => setTimeout(r, 5));
      expect(handed).toBeGreaterThanOrEqual(n);
    };
    return { open, reached };
  };

  /** Records every commitMany the backend is given from now on. */
  const spyMany = () => {
    const writes: DocWrite[][] = [];
    const commitMany = backend.commitMany.bind(backend);
    backend.commitMany = (w) => {
      writes.push([...w]);
      return commitMany(w);
    };
    return writes;
  };

  /** Records the needs that REST and the guard refuse, with the board they name. */
  const denials = () => {
    const needs: unknown[] = [];
    for (const name of ['authorize', 'authorizeNeeds', 'boardCommand'] as const) {
      const real = authorize[name].bind(authorize) as (...a: unknown[]) => void;
      (authorize as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
        try {
          real(...a);
        } catch (e) {
          if (e instanceof RoleDenied) needs.push(e.need);
          throw e;
        }
      };
    }
    return needs;
  };

  return {
    dir,
    backend,
    store,
    joinRoster,
    app,
    authorize,
    as,
    send,
    createOver,
    log,
    last,
    onC1,
    userOf,
    makeMap,
    seedMap,
    gateCanvas,
    spyMany,
    denials,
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
  return (await res.json()) as { change: ChangeEntry; board: Board };
};
const lengths = (w: World) => ({ map: w.log('map').length, main: w.log('main').length });
const slotsOf = (board: Board) => Object.fromEntries(itemsOf(board).map((i) => [i.id, [i.zoneId, i.slot, i.released]]));

describe('creating a story map beside its main board', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
  });
  afterEach(async () => {
    await w.close();
  });

  const create = (over: Record<string, unknown> = {}) =>
    w.createOver(undefined, {
      id: 'map',
      title: 'Map',
      canvasId: 'c1',
      type: 'story-map',
      mainBoardId: 'main',
      ...over,
    });

  test('a story map is created for a main board of its canvas, once', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    const made = (await res.json()) as Board;
    expect(made.storyMap).toMatchObject({ mainBoardId: 'main', slice: 0 });
    expect(w.store.list().find((b) => b.id === 'map')).toMatchObject({ type: 'story-map' });
    expect(w.store.mainBoardOf('map')).toBe('main');
    expect(w.store.mainBoardOf('main')).toBeNull();
    expect(w.store.storyMapsOf('main')).toEqual(['map']);

    // The same text for a board on another canvas and one that doesn't exist.
    const elsewhere = await outcome(await create({ id: 'm2', mainBoardId: 'foreign' }));
    const missing = await outcome(await create({ id: 'm3', mainBoardId: 'nope' }));
    expect(elsewhere).toEqual([404, 'board "foreign" is not on canvas "c1"']);
    expect(missing).toEqual([404, 'board "nope" is not on canvas "c1"']);
    expect(await outcome(await create({ id: 'm4', mainBoardId: 'map' }))).toEqual([
      400,
      'a story map feeds a main board, not a "story-map" board',
    ]);
    expect(await outcome(await create({ id: 'm5' }))).toEqual([409, 'board "main" already has a story map: "map"']);
    expect(await outcome(await create({ id: 'm6', type: undefined }))).toEqual([
      400,
      'only a story map names a main board',
    ]);
    expect(w.store.list().map((b) => b.id)).not.toContain('m2');
  });

  test('a story map is placed to the left of its main board with one placeBoard', async () => {
    const before = w.store.canvases.changes('c1').length;
    await create();
    const doc = w.store.canvases.get('c1');
    const map = doc.placements.map!;
    expect(map).toBeDefined();
    // `main` is unplaced (as seeded boards are), so the story map is placed beside its slot in the row.
    const log = w.store.canvases.changes('c1').slice(before);
    expect(log.filter((c) => c.command.type === 'canvas.placeBoard' && c.command.boardId === 'map')).toHaveLength(1);
    expect(map.areaId).toBeNull();
  });

  test('a story map beside a placed main board has its top edge aligned and sits to its left', async () => {
    await w.onC1({ type: 'canvas.placeBoard', boardId: 'main', x: 3000, y: 120 });
    await create();
    const { placements } = w.store.canvases.get('c1');
    expect(placements.map!.y).toBe(120);
    expect(placements.map!.x).toBeLessThan(3000);
    const width = w.store.framesOnCanvas('c1').find((f) => f.id === 'map')!.width;
    expect(placements.map!.x + width).toBeLessThanOrEqual(3000);
  });
});

describe('who may create a story map and link its columns', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
  });
  afterEach(async () => {
    await w.close();
  });

  const body = (over: Record<string, unknown> = {}) => ({
    id: 'map',
    title: 'Map',
    canvasId: 'c1',
    type: 'story-map',
    mainBoardId: 'main',
    ...over,
  });

  test("creating a story map needs createBoard on the canvas and write on its main board, and copies main's access", async () => {
    const needs = w.denials();
    // Mel may create boards, but not edit main.
    expect((await w.createOver('mel', body())).status).toBe(403);
    expect(needs).toContainEqual({ action: 'write', on: { boardId: 'main' } });
    expect(w.store.list().map((b) => b.id)).not.toContain('map');

    // A named editor of main makes it, and becomes one of its admins (R17).
    const res = await w.createOver('dee', body());
    expect(res.status).toBe(201);
    expect(w.store.get('map').access).toEqual({
      admins: ['u-dana', 'u-dee', 'u-root'],
      editors: ['u-dee', 'u-erin'],
      editing: 'named',
    });
  });

  test('only an EDITOR of the main board can link a column to its lanes', async () => {
    await w.makeMap(true);
    const olga = await w.userOf('olga');
    const needs = w.denials();
    const before = lengths(w);
    // Olga writes the story map but not main: refused up front, naming the main board.
    expect((await w.send('olga', 'map', addColumn('ca', 'l1'))).status).toBe(403);
    expect(needs).toContainEqual({ action: 'write', on: { boardId: 'main' } });
    expect(lengths(w)).toEqual(before);

    // A column of Erin's lands; Olga may remove it again: removing needs the story map only.
    expect((await w.send('erin', 'map', addColumn('ca', 'l1'))).status).toBe(200);
    expect((await w.send('olga', 'map', { type: 'storyMap.removeColumn', zoneId: 'ca' })).status).toBe(200);
    // The same, straight at the store: the need that failed is the main board's.
    await expect(
      w.store.apply('map', addColumn('cb', 'l2'), person('olga'), loginWrite(w.authorize, olga)),
    ).rejects.toMatchObject({ need: { action: 'write', on: { boardId: 'main' } } });
  });

  test('a demotion on the main board while an addColumn waits refuses it in the turn', async () => {
    await w.makeMap(true);
    await w.send('erin', 'map', { type: 'config.update', patch: { title: 'Map' } }); // Erin joins the roster
    const erin = await w.userOf('erin');
    const { open, reached } = w.gateCanvas();
    const slow = w.onC1({ type: 'canvas.update', patch: { name: 'Canvas 1' } });
    const response = w.send('erin', 'map', addColumn('ca', 'l1'));
    await reached(1);
    // The addColumn passed its first check while Erin still wrote on main; she leaves main's named editors before
    // the turn, which alone can refuse her.
    expect(w.authorize.roleOn(erin, { canvasId: 'c1', boardId: 'main' }).board).toBe('editor');
    await w.store.apply('main', { type: 'board.removeEditor', userId: 'u-erin' }, MIGRATION_ACTOR);
    const before = lengths(w);
    open();
    await slow;
    expect(w.authorize.roleOn(erin, { canvasId: 'c1', boardId: 'main' }).board).toBe('viewer');
    expect(await outcome(await response)).toEqual([403, ROLE_DENIED]);
    expect(lengths(w)).toEqual(before);
  });
});

describe('a release is one commit of two boards', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.makeMap();
    await w.seedMap();
    await w.send('erin', 'map', setSlice(2)); // Erin joins the roster; that is a log line of its own
  });
  afterEach(async () => {
    await w.close();
  });

  test("a release is one commitMany of the story map's entry and the main board's", async () => {
    const many = w.spyMany();
    const before = lengths(w);
    const { change } = await applied(await w.send('erin', 'map', RELEASE));

    expect(many).toHaveLength(1);
    const [mapWrite, mainWrite] = [...many[0]!].sort((a, b) => (a.id < b.id ? -1 : 1)).reverse();
    const mapEntry = mapWrite!.change as ChangeEntry;
    const mainEntry = mainWrite!.change as ChangeEntry;
    expect([mapWrite!.id, mainWrite!.id]).toEqual(['map', 'main']);
    expect(mapEntry).toEqual(change);
    expect(mapEntry.command).toMatchObject({ type: 'storyMap.release', mainBoardId: 'main', mainSeq: mainEntry.seq });
    expect(mainEntry.command.type).toBe('card.arrive');
    expect(mainEntry.inverse).toBeNull();
    expect({ actor: mainEntry.actor, principal: mainEntry.principal, at: mainEntry.at }).toEqual({
      actor: mapEntry.actor,
      principal: mapEntry.principal,
      at: mapEntry.at,
    });
    expect(mapEntry).toMatchObject({ actor: person('erin'), principal: 'u-erin' });

    const main = w.store.get('main');
    expect(main.cards.map((c) => [c.id, c.laneId]).sort()).toEqual([
      ['s1', 'l1'],
      ['s2', 'l1'],
      ['s3', 'l2'],
    ]);
    const map = w.store.get('map');
    expect(slotsOf(map)).toEqual({
      s1: ['ca', 0, true],
      s2: ['ca', 1, true],
      s3: ['cb', 0, true],
      s4: ['ca', 2, false],
    });
    expect(clonesOf(map).map((k) => k.of)).toEqual([ref('main', 's1'), ref('main', 's2'), ref('main', 's3')]);
    // The release is the story map's entry for those clones: nothing notes them.
    const noted = [...w.log('map'), ...w.log('main')].filter((e) => e.command.type === 'clone.noted');
    expect(noted).toHaveLength(0);
    expect(lengths(w)).toEqual({ map: before.map + 1, main: before.main + 1 });
  });

  test("listeners see the owner's side first", async () => {
    const order: string[] = [];
    const seen: Record<string, number[]> = {};
    w.store.subscribeAll((boardId, a) => {
      order.push(boardId);
      if (a.change.command.type === 'storyMap.release' || a.change.command.type === 'card.arrive') {
        seen[`${a.change.command.type}`] = [w.store.get('main').version, w.store.get('map').version];
      }
    });
    const mainV = w.store.get('main').version;
    const mapV = w.store.get('map').version;
    const { change } = await applied(await w.send('erin', 'map', RELEASE));
    expect(order.filter((b) => b === 'map' || b === 'main').slice(-2)).toEqual(['main', 'map']);
    // Both boards are adopted before the first listener runs.
    expect(seen['card.arrive']).toEqual([mainV + 1, mapV + 1]);

    order.length = 0;
    const answer = await applied(await w.send('erin', 'map', change.inverse));
    expect(answer.change.command.type).toBe('storyMap.unrelease');
    expect(order.slice(-2)).toEqual(['map', 'main']);
  });

  test("the release's inverse names its own seq", async () => {
    const { change } = await applied(await w.send('erin', 'map', RELEASE));
    expect(change.inverse).toEqual({ type: 'storyMap.unrelease', releaseSeq: change.seq });
    const arrival = w.last('main').command;
    expect(arrival).toMatchObject({ type: 'card.arrive', from: { boardId: 'map', seq: change.seq } });
  });

  test('a failing commitMany leaves both boards as they were', async () => {
    const commitMany = w.backend.commitMany.bind(w.backend);
    w.backend.commitMany = async () => {
      throw new Error('disk full');
    };
    const state = () => ({
      map: w.store.get('map'),
      main: w.store.get('main'),
      logs: [w.store.changes('map'), w.store.changes('main')],
    });
    const before = state();
    await expect(w.store.apply('map', RELEASE, person('erin'))).rejects.toThrow('disk full');
    expect(state()).toEqual(before);

    w.backend.commitMany = commitMany;
    await w.store.apply('map', RELEASE, person('erin'));
    expect(w.store.get('main').cards).toHaveLength(3);
  });

  test('a setSlice sent before a release is in it', async () => {
    await w.store.apply('map', setSlice(0), MIGRATION_ACTOR);
    // The story map has a release in flight, so the setSlice follows it into the canvas queue: a later release has to
    // queue behind the setSlice there, not overtake it.
    const { open, reached } = w.gateCanvas();
    const slow = w.onC1({ type: 'canvas.update', patch: { name: 'Canvas 1' } });
    const first = w.store.apply('map', release('s1'), MIGRATION_ACTOR);
    const slice = w.store.apply('map', setSlice(3), MIGRATION_ACTOR);
    const second = w.store.apply('map', RELEASE, MIGRATION_ACTOR);
    await reached(3);
    open();
    const answers = await Promise.all([slow, first, slice, second]);
    expect((answers[3].change.command as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([
      's2',
      's4',
      's3',
    ]);
  });

  test('a release and an edit of a released card at once both land', async () => {
    await w.store.apply('map', RELEASE, MIGRATION_ACTOR);
    for (const [i, id] of ['n1', 'n2', 'n3', 'n4', 'n5'].entries()) {
      await w.store.apply('map', addStory(id, 'cb', i + 1), MIGRATION_ACTOR);
    }
    const sends: Promise<unknown>[] = [];
    for (let i = 0; i < 10; i++) {
      sends.push(w.store.apply('main', setStatus('s1', i % 2 ? 'in-progress' : 'blocked'), MIGRATION_ACTOR));
      if (i % 2 === 0) sends.push(w.store.apply('map', release(`n${i / 2 + 1}`), MIGRATION_ACTOR));
    }
    await Promise.race([Promise.all(sends), new Promise((_, no) => setTimeout(() => no(new Error('deadlock')), 5000))]);
    expect(clonesOf(w.store.get('map'))).toHaveLength(8);
    expect(w.log('main').filter((e) => e.command.type === 'card.setStatus')).toHaveLength(10);
  });

  test('a release sent while the story map has a write in flight still goes to applyLinked', async () => {
    const { open, reached } = w.gateCanvas();
    const slow = w.onC1({ type: 'canvas.update', patch: { name: 'Canvas 1' } });
    const first = w.store.apply('map', RELEASE, MIGRATION_ACTOR);
    // Behind the first release the story map has a write in flight: this place follows it into the canvas queue.
    const moved = w.store.apply('map', place('s1', 'cb', 3), MIGRATION_ACTOR);
    const second = w.store.apply('map', release('s4'), MIGRATION_ACTOR);
    await reached(3);
    open();
    await Promise.all([slow, first, moved, second]);
    const types = w
      .log('map')
      .slice(-3)
      .map((e) => e.command.type);
    expect(types).toEqual(['storyMap.release', 'storyMap.place', 'storyMap.release']);
    expect(clonesOf(w.store.get('map')).map((k) => k.id)).toEqual(['s1', 's2', 's3', 's4']);
  });

  test('a storyMap.place sent right after a release lands after it', async () => {
    const [released, moved] = await Promise.all([
      w.store.apply('map', RELEASE, MIGRATION_ACTOR),
      w.store.apply('map', place('s1', 'cb', 5), MIGRATION_ACTOR),
    ]);
    expect(released.change.seq).toBeLessThan(moved.change.seq);
    expect(
      w
        .log('map')
        .map((e) => e.command.type)
        .slice(-2),
    ).toEqual(['storyMap.release', 'storyMap.place']);
  });

  test("the server-note marker can't come through apply", async () => {
    const card = w.store.get('map').cards.find((c) => c.id === 's1')!;
    const forged = {
      type: 'storyMap.release',
      mainBoardId: 'main',
      mainSeq: w.store.get('main').version + 1,
      items: [{ id: 's1', card, mainCardId: 's1', laneId: 'story', zoneId: 'ca', x: 0, y: 0, index: 0 }],
      createdBy: { by: person('erin'), at: T1 },
    } as Command;
    const before = lengths(w);
    await expect(w.store.apply('map', forged, MIGRATION_ACTOR, { serverNote: true } as never)).rejects.toMatchObject({
      message: 'a release is resolved by the server',
    });
    expect(lengths(w)).toEqual(before);
    expect(clonesOf(w.store.get('map'))).toHaveLength(0);
    // Over REST, whoever sends it.
    expect(await outcome(await w.send('erin', 'map', forged))).toEqual([400, 'a release is resolved by the server']);
  });
});

describe('the undo of a release', () => {
  // Login is off, so a person would have to be on the roster first; an agent registers itself.
  const ERIN = MIGRATION_ACTOR;
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
    await w.makeMap();
    await w.seedMap();
  });
  afterEach(async () => {
    await w.close();
  });

  const state = () => ({ map: withoutVersion(w.store.get('map')), main: withoutVersion(w.store.get('main')) });

  test('the undo of a release restores both boards exactly', async () => {
    const before = state();
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    expect(change.inverse).toEqual({ type: 'storyMap.unrelease', releaseSeq: change.seq });
    expect(state()).not.toEqual(before);

    const undone = await w.store.apply('map', change.inverse!, ERIN, { undo: true });
    expect(state()).toEqual(before);
    expect(undone.change.inverse).toEqual({ type: 'storyMap.release', cardIds: ['s1', 's2', 's3'] });
    expect(w.last('main').command.type).toBe('card.depart');
    expect(w.last('main').command).toMatchObject({ to: { boardId: 'map', seq: undone.change.seq } });
  });

  test('the undo is refused after an edit on the main board', async () => {
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    await w.store.apply('main', retitle('s1', 'Renamed'), ERIN);
    // The token's owner is on the roster already, so the refused undo is the only write asked for.
    await w.joinRoster('map');
    const before = lengths(w);
    const res = await w.send(undefined, 'map', change.inverse, { undo: true });
    const [status, error] = await outcome(res);
    expect(status).toBe(409);
    expect(error).toMatch(/^"Story s1" changed on Board main since the release, so the release can't be undone$/);
    expect(lengths(w)).toEqual(before);
  });

  test("a storyMap.place of a released clone doesn't refuse the undo, and the card is restored where the clone is", async () => {
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    await w.store.apply('map', place('s1', 'cb', 6), ERIN);
    await w.store.apply('map', change.inverse!, ERIN, { undo: true });
    const map = w.store.get('map');
    expect(map.cards.find((c) => c.id === 's1')).toMatchObject({ zoneId: 'cb' });
    expect(slotsOf(map).s1).toEqual(['cb', 6, false]);
    expect(map.clones).toBeUndefined();
  });

  test('the undo is refused once a released card is cloned or linked elsewhere', async () => {
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    await w.joinRoster('map');
    const refused = async (message: string) => {
      const before = { ...lengths(w), h: w.log('h').length, canvas: w.store.canvases.changes('c1').length };
      const [status, error] = await outcome(await w.send(undefined, 'map', change.inverse, { undo: true }));
      expect([status, error]).toEqual([409, message]);
      expect({ ...lengths(w), h: w.log('h').length, canvas: w.store.canvases.changes('c1').length }).toEqual(before);
    };
    await w.store.apply(
      'h',
      { type: 'clone.add', clone: { id: 'k9', of: ref('main', 's1'), laneId: 'lane' } },
      MIGRATION_ACTOR,
    );
    await refused('"Story s1" is also shown on Board h, so the release can\'t be undone');

    await w.store.apply('h', { type: 'clone.remove', cloneId: 'k9' }, MIGRATION_ACTOR);
    await w.store.canvases.apply(
      'c1',
      {
        type: 'link.add',
        link: { id: 'lk1', typeId: 'relates-to', from: ref('h', 'h1'), to: ref('main', 's1') },
        via: 'from',
      },
      MIGRATION_ACTOR,
    );
    await refused('"Story s1" is linked from Board h, so the release can\'t be undone');
  });

  test('an unrelease takes nothing from the client but the seq', async () => {
    const original = w.store.get('map').cards.find((c) => c.id === 's1')!;
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    const forgedCard = { ...original, title: 'Forged', createdBy: { by: person('mallory'), at: T1 } };
    const forged = {
      ...(change.inverse as object),
      items: [{ id: 's1', card: forgedCard, zoneId: 'ca', x: 0, y: 0, index: 0 }],
      cards: [forgedCard],
    } as unknown as Command;
    await w.store.apply('map', forged, ERIN, { undo: true });
    expect(w.store.get('map').cards.find((c) => c.id === 's1')).toEqual(original);

    // A seq that is not a release.
    await expect(w.store.apply('map', unrelease(1), ERIN, { undo: true })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(w.store.apply('map', unrelease(9999), ERIN, { undo: true })).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  test('undo, redo and the same undo again in one tick: the second undo is refused', async () => {
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    const ids = w.store
      .get('main')
      .cards.map((c) => c.id)
      .sort();
    // The plans read the logs inside the canvas turn, so the third sees the first two; read at hand-over it would not.
    const results = await Promise.allSettled([
      w.store.apply('map', change.inverse!, ERIN, { undo: true }),
      w.store.apply('map', release(...ids), ERIN, { undo: true }),
      w.store.apply('map', change.inverse!, ERIN, { undo: true }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(
      w.store
        .get('main')
        .cards.map((c) => c.id)
        .sort(),
    ).toEqual(ids);
    expect(w.log('map').filter((e) => e.command.type === 'storyMap.unrelease')).toHaveLength(1);
  });

  test('redo re-releases the same cards with the same ids', async () => {
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    const undone = await w.store.apply('map', change.inverse!, ERIN, { undo: true });
    await w.store.apply('map', undone.change.inverse!, ERIN, { undo: true });
    expect(
      w.store
        .get('main')
        .cards.map((c) => c.id)
        .sort(),
    ).toEqual(['s1', 's2', 's3']);
    expect(clonesOf(w.store.get('map')).map((k) => [k.id, k.of.cardId])).toEqual([
      ['s1', 's1'],
      ['s2', 's2'],
      ['s3', 's3'],
    ]);
  });

  test('redo gives a new id to a card id main deleted meanwhile', async () => {
    const { change } = await w.store.apply('map', RELEASE, ERIN);
    const undone = await w.store.apply('map', change.inverse!, ERIN, { undo: true });
    await w.store.apply('main', { type: 'card.create', card: { id: 's1', laneId: 'l1', title: 'Old' } }, ERIN);
    await w.store.apply('main', { type: 'card.delete', cardId: 's1' }, ERIN);
    await w.store.apply('map', undone.change.inverse!, ERIN, { undo: true });
    const clones = clonesOf(w.store.get('map'));
    expect(clones.find((k) => k.id === 's1')!.of.cardId).not.toBe('s1');
    expect(clones.find((k) => k.id === 's2')!.of.cardId).toBe('s2');
    expect(w.store.get('main').cards.map((c) => c.id)).not.toContain('s1');
  });
});

describe('releasing needs both boards', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.makeMap(true);
    for (const cmd of [addColumn('ca', 'l1'), addStory('s1', 'ca', 0), setSlice(1)]) {
      await w.store.apply('map', cmd, MIGRATION_ACTOR);
    }
  });
  afterEach(async () => {
    await w.close();
  });

  test('who may release', async () => {
    const olga = await w.userOf('olga');
    const before = lengths(w);
    // A named editor of the story map only.
    await expect(w.store.apply('map', RELEASE, person('olga'), loginWrite(w.authorize, olga))).rejects.toMatchObject({
      need: { action: 'write', on: { boardId: 'main' } },
    });
    expect((await w.send('olga', 'map', RELEASE)).status).toBe(403);
    expect((await w.send('vic', 'map', RELEASE)).status).toBe(403);
    expect(lengths(w)).toEqual(before);
    expect((await w.send('erin', 'map', RELEASE)).status).toBe(200);
  });

  test('an organisation admin token may release', async () => {
    const free = await openWorld(false);
    try {
      await free.makeMap();
      for (const cmd of [addColumn('ca', 'l1'), addStory('s1', 'ca', 0), setSlice(1)]) {
        await free.store.apply('map', cmd, MIGRATION_ACTOR);
      }
      expect((await free.send(undefined, 'map', RELEASE)).status).toBe(200);
    } finally {
      await free.close();
    }
  });

  test('a demotion on the main board before the turn refuses the release', async () => {
    await w.send('erin', 'map', { type: 'config.update', patch: { title: 'Map' } }); // Erin joins the roster
    const erin = await w.userOf('erin');
    const { open, reached } = w.gateCanvas();
    const slow = w.onC1({ type: 'canvas.update', patch: { name: 'Canvas 1' } });
    const response = w.send('erin', 'map', RELEASE);
    await reached(1);
    expect(w.authorize.roleOn(erin, { canvasId: 'c1', boardId: 'main' }).board).toBe('editor');
    await w.store.apply('main', { type: 'board.removeEditor', userId: 'u-erin' }, MIGRATION_ACTOR);
    const before = lengths(w);
    open();
    await slow;
    expect(await outcome(await response)).toEqual([403, ROLE_DENIED]);
    expect(lengths(w)).toEqual(before);
  });

  test('an agent that reads as a person on the main board is refused, and an agent actor may not go by a person', async () => {
    await w.store.apply(
      'main',
      { type: 'config.update', patch: { people: [{ id: 'u-erin', name: 'erin', initials: 'ER' }] } },
      MIGRATION_ACTOR,
    );
    const impostor: Actor = { kind: 'agent', agentId: 'erin', initiative: 'self' };
    await w.store.apply('map', addStory('s2', 'ca', 1), impostor);
    await w.store.apply('map', setSlice(2), MIGRATION_ACTOR);
    await w.send('erin', 'map', setSlice(2)); // Erin joins the roster
    const before = lengths(w);
    const [status, error] = await outcome(await w.send('erin', 'map', RELEASE));
    expect(status).toBe(400);
    expect(error).toMatch(/^an agent may not arrive on "Board main" as "erin": it reads as a person$/);
    expect(lengths(w)).toEqual(before);

    // And as the release's own actor under login.
    const erin = await w.userOf('erin');
    await expect(w.store.apply('map', release('s1'), impostor, loginWrite(w.authorize, erin))).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  test('a signed-in author comes to main from their login record', async () => {
    // Erin wrote s7 over REST (her login, `u-erin`); the release brings her to main's roster.
    await w.send('erin', 'map', addStory('s7', 'ca', 3));
    await w.store.apply('map', setSlice(5), MIGRATION_ACTOR);
    await w.send('erin', 'map', release('s7'));
    expect(w.store.get('main').people.find((p) => p.id === 'u-erin')).toMatchObject({ name: 'erin', initials: 'ER' });
  });

  test("an author whose account is gone comes from the story map's own roster entry, and never blocks the release", async () => {
    const ghost: Actor = { kind: 'person', personId: 'u-ghost' };
    await w.store.apply(
      'map',
      { type: 'config.update', patch: { people: [{ id: 'u-ghost', name: 'ghost', initials: 'GH' }] } },
      MIGRATION_ACTOR,
    );
    await w.store.apply('map', addStory('s8', 'ca', 4), ghost);
    expect(await w.store.accounts.getUser('u-ghost')).toBeNull();
    await w.store.apply('map', release('s8'), MIGRATION_ACTOR);
    expect(w.store.get('main').people.find((p) => p.id === 'u-ghost')).toEqual({
      id: 'u-ghost',
      name: 'ghost',
      initials: 'GH',
    });
    expect(w.store.get('main').cards.map((c) => c.id)).toContain('s8');
  });
});

describe('a lane a column feeds', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
    await w.makeMap();
    await w.store.apply('map', addColumn('ca', 'l1'), MIGRATION_ACTOR);
  });
  afterEach(async () => {
    await w.close();
  });

  test("a linked lane can't be deleted, and the check doesn't race storyMap.addColumn", async () => {
    const message = /^lane "Lane l1" feeds column "Column ca" of story map "Map": remove that column first$/;
    await expect(w.store.apply('main', { type: 'lane.delete', laneId: 'l1' }, MIGRATION_ACTOR)).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringMatching(message),
    });
    await expect(
      w.store.apply('main', { type: 'batch', commands: [{ type: 'lane.delete', laneId: 'l1' }] }, MIGRATION_ACTOR),
    ).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(message) });
    // The undo of a lane's creation is its deletion.
    const created = await w.store.apply(
      'main',
      { type: 'lane.create', lane: { id: 'l9', title: 'Nine' } },
      MIGRATION_ACTOR,
    );
    await w.store.apply('map', addColumn('cz', 'l9'), MIGRATION_ACTOR);
    await expect(w.store.apply('main', created.change.inverse!, MIGRATION_ACTOR, { undo: true })).rejects.toMatchObject(
      {
        code: 'conflict',
      },
    );
    // An unlinked lane goes.
    await w.store.apply('main', { type: 'lane.delete', laneId: 'l3' }, MIGRATION_ACTOR);
    expect(w.store.get('main').lanes.map((l) => l.id)).not.toContain('l3');
  });

  test('a lane deletion in flight and a column linking it: exactly one lands, in either order', async () => {
    // The deletion's commit is held; the column waits for the main board's queue and then finds the lane gone.
    const commit = w.backend.commit.bind(w.backend);
    let open!: () => void;
    const held = new Promise<void>((r) => {
      open = r;
    });
    let hit!: () => void;
    const reached = new Promise<void>((r) => {
      hit = r;
    });
    let gated = true;
    w.backend.commit = async (...args: Parameters<typeof commit>) => {
      if (gated && args[0] === 'main') {
        gated = false;
        hit();
        await held;
      }
      return commit(...args);
    };
    const deletion = w.store.apply('main', { type: 'lane.delete', laneId: 'l3' }, MIGRATION_ACTOR);
    await reached;
    const column = w.store.apply('map', addColumn('cc', 'l3'), MIGRATION_ACTOR);
    await new Promise((r) => setTimeout(r, 30));
    open();
    const results = await Promise.allSettled([deletion, column]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(w.store.get('map').zones.map((z) => z.id)).toEqual(['ca']);

    // The other way round: the column's commit is held, the deletion waits behind it and is vetoed.
    w.backend.commit = commit;
    const commit2 = w.backend.commit.bind(w.backend);
    let open2!: () => void;
    const held2 = new Promise<void>((r) => {
      open2 = r;
    });
    let hit2!: () => void;
    const reached2 = new Promise<void>((r) => {
      hit2 = r;
    });
    let gated2 = true;
    w.backend.commit = async (...args: Parameters<typeof commit2>) => {
      if (gated2 && args[0] === 'map') {
        gated2 = false;
        hit2();
        await held2;
      }
      return commit2(...args);
    };
    const column2 = w.store.apply('map', addColumn('cd', 'l2'), MIGRATION_ACTOR);
    await reached2;
    const deletion2 = w.store.apply('main', { type: 'lane.delete', laneId: 'l2' }, MIGRATION_ACTOR);
    await new Promise((r) => setTimeout(r, 30));
    open2();
    const results2 = await Promise.allSettled([column2, deletion2]);
    expect(results2.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(w.store.get('main').lanes.map((l) => l.id)).toContain('l2');
  });
});

describe('the veto is only asked when it can matter', () => {
  const veto = vi.fn((): string[] => {
    throw new Error('asked');
  });
  const registry: BoardTypeRegistry = {
    get: (id) => (id === 'story-map' ? { ...storyMapBoardType, vetoLinked: veto } : BUILT_IN_BOARD_TYPES.get(id)),
    list: () => BUILT_IN_BOARD_TYPES.list().map((t) => (t.id === 'story-map' ? { ...t, vetoLinked: veto } : t)),
  };
  let w: World;
  beforeEach(async () => {
    veto.mockClear();
    w = await openWorld(false, { boardTypes: registry });
    await w.makeMap();
  });
  afterEach(async () => {
    await w.close();
  });

  test('the veto is asked only for lane deletions on a board with a story map', async () => {
    await w.store.apply('main', retitle('nothing-here', 'x'), MIGRATION_ACTOR).catch(() => {});
    await w.store.apply(
      'main',
      { type: 'card.create', card: { id: 'm1', laneId: 'l1', title: 'm1' } },
      MIGRATION_ACTOR,
    );
    await w.store.apply('main', retitle('m1', 'm1 again'), MIGRATION_ACTOR);
    // A lane deletion on a board without a story map.
    await w.store.apply('h', { type: 'card.delete', cardId: 'h1' }, MIGRATION_ACTOR);
    await w.store.apply('h', { type: 'lane.delete', laneId: 'lane' }, MIGRATION_ACTOR);
    expect(veto).not.toHaveBeenCalled();

    await expect(w.store.apply('main', { type: 'lane.delete', laneId: 'l3' }, MIGRATION_ACTOR)).rejects.toThrow(
      'asked',
    );
    expect(veto).toHaveBeenCalledTimes(1);
    expect(veto.mock.calls[0]).toHaveLength(3);
  });
});

describe('what a story map refuses over REST', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(true);
    await w.makeMap();
    await w.seedMap();
  });
  afterEach(async () => {
    await w.close();
  });

  test('storyMap commands on a main board are refused, and card.arrive is refused on every route', async () => {
    const [status, error] = await outcome(await w.send('erin', 'main', setSlice(1)));
    expect(status).toBe(400);
    expect(error).toMatch(/storyMap\.setSlice/);

    const arrive = { type: 'card.arrive', from: { boardId: 'map', seq: 1 }, cards: [], heights: [] };
    const depart = { type: 'card.depart', to: { boardId: 'map', seq: 1 }, cardIds: [], heights: [] };
    const before = lengths(w);
    for (const who of PEOPLE) {
      for (const [boardId, forged] of [
        ['main', arrive],
        ['main', depart],
        ['map', arrive],
      ] as const) {
        expect(await outcome(await w.send(who, boardId, forged)), `${who} ${forged.type}`).toEqual([403, ROLE_DENIED]);
      }
    }
    expect(lengths(w)).toEqual(before);

    // An organisation admin's token is refused the same.
    expect(await outcome(await w.send(undefined, 'main', arrive))).toEqual([403, ROLE_DENIED]);
  });
});

describe('a release holds the main board while it plans', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld(false);
    await w.makeMap();
    await w.seedMap();
  });
  afterEach(async () => {
    await w.close();
  });

  test('a release and an undo wait for a main-board write that is committing', async () => {
    const commit = w.backend.commit.bind(w.backend);
    let open!: () => void;
    const held = new Promise<void>((r) => {
      open = r;
    });
    let hit!: () => void;
    const reached = new Promise<void>((r) => {
      hit = r;
    });
    let gated = true;
    w.backend.commit = async (...args: Parameters<typeof commit>) => {
      if (gated && args[0] === 'main') {
        gated = false;
        hit();
        await held;
      }
      return commit(...args);
    };
    const create = w.store.apply(
      'main',
      { type: 'card.create', card: { id: 'x1', laneId: 'l1', title: 'X' } },
      MIGRATION_ACTOR,
    );
    await reached;
    const released = w.store.apply('map', RELEASE, MIGRATION_ACTOR);
    await new Promise((r) => setTimeout(r, 30));
    open();
    const [, answer] = await Promise.all([create, released]);
    const seqs = w.log('main').map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(w.store.get('main').version).toBe(seqs.length);
    expect(w.store.get('main').cards.map((c) => c.id)).toContain('x1');

    // The same for the undo: a card created on main meanwhile does not break the log either.
    gated = true;
    const reached2 = new Promise<void>((r) => {
      hit = r;
    });
    const held2 = new Promise<void>((r) => {
      open = r;
    });
    w.backend.commit = async (...args: Parameters<typeof commit>) => {
      if (gated && args[0] === 'main') {
        gated = false;
        hit();
        await held2;
      }
      return commit(...args);
    };
    const create2 = w.store.apply(
      'main',
      { type: 'card.create', card: { id: 'x2', laneId: 'l3', title: 'X2' } },
      MIGRATION_ACTOR,
    );
    await reached2;
    const undone = w.store.apply('map', answer.change.inverse!, MIGRATION_ACTOR, { undo: true });
    await new Promise((r) => setTimeout(r, 30));
    open();
    await Promise.all([create2, undone]);
    const seqs2 = w.log('main').map((e) => e.seq);
    expect(new Set(seqs2).size).toBe(seqs2.length);
    expect(w.store.get('main').version).toBe(seqs2.length);
  });
});

describe('creating a story map is checked again in the canvas turn', () => {
  test('a demotion between the request and the turn refuses the creation', async () => {
    const w = await openWorld(true);
    try {
      // Under the canvasAdmins policy Dana creates boards only as a canvas admin, which she stops being before the turn.
      const org = await createOrgState(w.store.accounts, () => T1);
      w.store.attachOrg(org);
      await org.setPolicy({ id: 'u-root' }, 'createBoard', 'canvasAdmins');
      await w.onC1({ type: 'canvas.addAdmin', userId: 'u-dana' });
      const { open, reached } = w.gateCanvas();
      const slow = w.onC1({ type: 'canvas.update', patch: { name: 'Canvas 1' } });
      const demotion = w.onC1({ type: 'canvas.removeAdmin', userId: 'u-dana' });
      const response = w.createOver('dana', {
        id: 'map',
        title: 'Map',
        canvasId: 'c1',
        type: 'story-map',
        mainBoardId: 'main',
      });
      await reached(1);
      open();
      await Promise.all([slow, demotion]);
      expect(await outcome(await response)).toEqual([403, ROLE_DENIED]);
      expect(w.store.list().map((b) => b.id)).not.toContain('map');
    } finally {
      await w.close();
    }
  });
});
