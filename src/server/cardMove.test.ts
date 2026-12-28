import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { User } from '../shared/accounts';
import { BUILT_IN_BOARD_TYPES } from '../shared/boardTypes/registry';
import type { CanvasChangeEntry, CanvasCommand, CanvasDoc } from '../shared/canvas';
import { clonesOf } from '../shared/clones';
import { applyCommand } from '../shared/commands';
import { ROLE_DENIED } from '../shared/permissions';
import { asAgentSelf } from '../shared/testing';
import type { Actor, Board, ChangeEntry, Command, Id, MovePlace } from '../shared/types';
import { createApp } from './app';
import { createAuthorize, RoleDenied } from './auth/authorize';
import { createSessions } from './auth/sessions';
import { signIn } from './auth/testing';
import { createToken } from './auth/tokens';
import { MIGRATION_ACTOR } from './migrateRoles';
import { createOrgState } from './org';
import type { DocWrite } from './storage/backend';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { testAuth, testUser } from './testing/auth';

const PUBLIC_URL = 'https://board.example.com';
const HOST = 'board.example.com';
const T1 = '2026-11-12T09:00:00.000Z';

const PEOPLE = ['erin', 'olga', 'dana', 'vic'] as const;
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
  orgAdmin: false,
});

const ref = (boardId: Id, cardId: Id) => ({ boardId, cardId });
const person = (name: string): Actor => ({ kind: 'person', personId: `u-${name}` });
const at = (cardId: Id, laneId = 'lb', x = 20, y = 20): MovePlace => ({ cardId, laneId, zoneId: null, x, y });
const move = (to: Id, ...places: MovePlace[]): Command => ({ type: 'card.moveToBoard', to, places });
const retitle = (cardId: Id, title: string): Command => ({ type: 'card.update', cardId, patch: { title } });

/**
 * Canvas `c1` with boards `a` (lane la: cards c1, c2, c3; value card v1 that c1 and c2 link to, c1 done), `b` (lane lb,
 * card b1) and `h` (lane lh, card h1, and clone k1 of a/c2). a and b are named-editing boards: Dana is their board admin,
 * Erin and the root token's owner edit both, Olga edits a only. h is Dana's alone. Vic is a viewer. Link lk1 joins h/h1 to a/c2.
 */
async function openWorld() {
  const dir = await mkdtemp(join(tmpdir(), 'sab-cardmove-'));
  const backend = new FileBackend(dir);
  let ticks = 0;
  let ids = 0;
  const now = () => new Date(Date.parse(T1) + ++ticks * 1000).toISOString();
  const store = await BoardStore.open(backend, { now, newId: () => `id-${++ids}` });
  const authorize = createAuthorize(store);
  const auth = testAuth(store, { publicUrl: PUBLIC_URL, now });
  const app: Hono = createApp(store, { port: 4020, publicUrl: PUBLIC_URL, authorize, auth });
  const M = MIGRATION_ACTOR;

  await store.canvases.create('c1', 'Canvas one', '', M);
  const board = async (id: Id, laneId: Id, cards: Id[]) => {
    await store.create(id, `Board ${id}`, { canvasId: 'c1' });
    await store.apply(id, { type: 'lane.create', lane: { id: laneId, title: `Lane ${laneId}` } }, M);
    for (const [i, cardId] of cards.entries()) {
      await store.apply(id, { type: 'card.create', card: { id: cardId, laneId, title: cardId, x: 20 + i * 200 } }, M);
    }
  };
  await board('a', 'la', ['c1', 'c2', 'c3']);
  await board('b', 'lb', ['b1']);
  await board('h', 'lh', ['h1']);
  await store.apply('a', { type: 'valueCard.add', laneId: 'la', valueCard: { id: 'v1', title: 'Goal' } }, M);
  for (const id of ['c1', 'c2']) {
    await store.apply('a', { type: 'card.update', cardId: id, patch: { valueCardIds: ['v1'] } }, M);
  }
  await store.apply('a', { type: 'card.setStatus', cardId: 'c1', statusId: 'done' }, M);
  await store.apply('h', { type: 'clone.add', clone: { id: 'k1', of: ref('a', 'c2'), laneId: 'lh' } }, M);
  await store.canvases.apply(
    'c1',
    {
      type: 'link.add',
      link: { id: 'lk1', typeId: 'relates-to', from: ref('h', 'h1'), to: ref('a', 'c2') },
      via: 'from',
    },
    M,
  );

  await store.accounts.putUser(testUser('u-root', { name: 'Root', orgAdmin: true }));
  const root = { authorization: `Bearer ${(await createToken(store.accounts, 'u-root', 'test', now)).secret}` };
  const as = {} as Record<Person, string>;
  const sessions = createSessions(backend.accounts, now);
  for (const name of PEOPLE) as[name] = await signIn(store, sessions, userNamed(name));
  for (const id of ['a', 'b', 'h']) {
    await store.apply(id, { type: 'board.addAdmin', userId: 'u-dana' }, M);
    await store.apply(id, { type: 'board.setEditing', editing: 'named' }, M);
  }
  // The token's owner (requests with no person) edits a and b as well.
  for (const id of ['a', 'b']) {
    for (const userId of ['u-erin', 'u-root']) await store.apply(id, { type: 'board.addEditor', userId }, M);
  }
  await store.apply('a', { type: 'board.addEditor', userId: 'u-olga' }, M);
  await store.accounts.setKind('u-vic', 'viewer', { at: now(), actor: M });

  const headers = (who: Person | undefined) => ({
    host: HOST,
    'content-type': 'application/json',
    ...(who ? { cookie: as[who] } : root),
  });
  const send = (who: Person | undefined, boardId: Id, command: unknown, extra: Record<string, unknown> = {}) =>
    app.request(`${PUBLIC_URL}/api/boards/${boardId}/commands`, {
      method: 'POST',
      headers: headers(who),
      body: JSON.stringify({ command, ...(who ? {} : { actor: asAgentSelf }), ...extra }),
    });
  const sendCanvas = (who: Person | undefined, command: unknown) =>
    app.request(`${PUBLIC_URL}/api/canvases/c1/commands`, {
      method: 'POST',
      headers: headers(who),
      body: JSON.stringify({ command, ...(who ? {} : { actor: asAgentSelf }) }),
    });
  const log = (boardId: Id) => store.changes(boardId);
  const last = (boardId: Id): ChangeEntry => log(boardId).at(-1)!;
  const lengths = () => ({
    a: log('a').length,
    b: log('b').length,
    h: log('h').length,
    canvas: store.canvases.changes('c1').length,
  });
  const userOf = async (name: Person) => (await store.accounts.getUser(`u-${name}`))!;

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

  /** Records the needs that REST and the guard refuse. */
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
    store,
    backend,
    app,
    authorize,
    send,
    sendCanvas,
    log,
    last,
    lengths,
    userOf,
    spyMany,
    gateCanvas,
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
const cardIds = (b: Board) => b.cards.map((c) => c.id).sort();
const stepsOf = (c: Command): Command[] => (c.type === 'batch' ? c.commands : [c]);

describe('a move is one commit across boards, hosts and the canvas', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld();
    await w.send('erin', 'a', retitle('c3', 'c3')); // Erin joins a's roster
    await w.send('erin', 'b', retitle('b1', 'b1')); // and b's
  });
  afterEach(async () => {
    await w.close();
  });

  test('one commitMany writes the source, the target, the host and the canvas, all as the mover', async () => {
    const many = w.spyMany();
    const { change, board } = await applied(await w.send('erin', 'a', move('b', at('c2'))));

    expect(many).toHaveLength(1);
    const byId = Object.fromEntries(many[0]!.map((d) => [`${d.kind}:${d.id}`, d]));
    expect(Object.keys(byId).sort()).toEqual(['board:a', 'board:b', 'board:h', 'canvas:c1']);
    const entries = Object.values(byId).map((d) => d.change);
    for (const e of entries) {
      expect({ actor: e.actor, principal: e.principal, at: e.at, override: e.override }).toEqual({
        actor: person('erin'),
        principal: 'u-erin',
        at: change.at,
        override: change.override,
      });
    }
    expect(byId['board:a']!.change).toEqual(change);
    expect(stepsOf(change.command).map((s) => s.type)).toContain('card.moveToBoard');
    expect(byId['board:b']!.change.command.type).toBe('card.arrive');
    expect(byId['board:h']!.change.command.type).toBe('clone.repoint');
    expect(byId['canvas:c1']!.change.command.type).toBe('link.rehome');

    // The source's Applied comes back; every board as it is now.
    expect(board.id).toBe('a');
    expect(cardIds(w.store.get('a'))).toEqual(['c1', 'c3']);
    expect(cardIds(w.store.get('b'))).toEqual(['b1', 'c2']);
    expect(clonesOf(w.store.get('h')).map((k) => k.of)).toEqual([ref('b', 'c2')]);
    expect(w.store.canvases.get('c1').links.find((l) => l.id === 'lk1')).toMatchObject({
      from: ref('h', 'h1'),
      to: ref('b', 'c2'),
    });
    expect(w.store.clonesOfCard('b', 'c2')).toEqual([{ boardId: 'h', cloneId: 'k1' }]);
    expect(w.store.clonesOfCard('a', 'c2')).toEqual([]);
  });

  test('under an emergency override every entry of the move carries it', async () => {
    const org = await createOrgState(w.store.accounts, () => T1);
    w.store.attachOrg(org);
    try {
      await org.startOverride({ id: 'u-root' }, 'rescue');
      const many = w.spyMany();
      await w.store.apply('a', move('b', at('c2')), asAgentSelf, { principal: 'u-root' });
      expect(many).toHaveLength(1);
      expect(many[0]!).toHaveLength(4);
      const overrides = many[0]!.map((d) => d.change.override);
      expect(overrides[0]).toEqual(expect.any(String));
      expect(new Set(overrides)).toEqual(new Set([overrides[0]]));
    } finally {
      org.close();
    }
  });

  test('an editor of the source alone is refused, naming the target; a viewer too; nothing changes', async () => {
    await w.send('olga', 'a', retitle('c3', 'c3')); // Olga joins a's roster
    const needs = w.denials();
    const before = w.lengths();
    const [status, error] = await outcome(await w.send('olga', 'a', move('b', at('c2'))));
    expect([status, error]).toEqual([403, ROLE_DENIED]);
    expect(needs).toContainEqual({ action: 'write', on: { boardId: 'b' } });
    expect((await w.send('vic', 'a', move('b', at('c2')))).status).toBe(403);
    expect(w.lengths()).toEqual(before);
  });

  test('a demotion on the target between the request and the turn refuses the move', async () => {
    const erin = await w.userOf('erin');
    const { open, reached } = w.gateCanvas();
    const slow = w.store.canvases.apply('c1', { type: 'canvas.update', patch: { name: 'Canvas 1' } }, MIGRATION_ACTOR);
    const response = w.send('erin', 'a', move('b', at('c2')));
    await reached(1);
    expect(w.authorize.roleOn(erin, { canvasId: 'c1', boardId: 'b' }).board).toBe('editor');
    await w.store.apply('b', { type: 'board.removeEditor', userId: 'u-erin' }, MIGRATION_ACTOR);
    const before = w.lengths();
    open();
    await slow;
    expect(await outcome(await response)).toEqual([403, ROLE_DENIED]);
    // The slow canvas write is the only one that lands.
    expect(w.lengths()).toEqual({ ...before, canvas: before.canvas + 1 });
    expect(cardIds(w.store.get('a'))).toEqual(['c1', 'c2', 'c3']);
  });

  test('a planner refusal is 400 and writes nothing', async () => {
    const before = w.lengths();
    expect(await outcome(await w.send('erin', 'a', move('b', at('c2', 'nope'))))).toEqual([
      400,
      'lane "nope" not found',
    ]);
    expect(await outcome(await w.send('erin', 'a', move('a', at('c2', 'la'))))).toEqual([
      400,
      'card.moveToBoard needs another board as its target',
    ]);
    expect(w.lengths()).toEqual(before);
  });

  test('a card a story map released stays on its main board (M8)', async () => {
    const M = MIGRATION_ACTOR;
    await w.store.canvases.createBoard('c1', 'map', 'Map', M, { type: 'story-map', mainBoardId: 'a' });
    for (const cmd of [
      { type: 'storyMap.addColumn', column: { id: 'ca', name: 'Column' }, laneId: 'la' },
      { type: 'storyMap.add', card: { id: 's1', title: 'Story one' }, zoneId: 'ca', slot: 0 },
      { type: 'storyMap.setSlice', slice: 1 },
      { type: 'storyMap.release' },
    ] as Command[]) {
      await w.store.apply('map', cmd, M);
    }
    expect(cardIds(w.store.get('a'))).toContain('s1');
    const before = { ...w.lengths(), map: w.log('map').length };
    expect(await outcome(await w.send('erin', 'a', move('b', at('s1'))))).toEqual([
      400,
      '"Story one" was released from Map: it stays on Board a',
    ]);
    expect({ ...w.lengths(), map: w.log('map').length }).toEqual(before);
  });
});

describe('the undo of a move', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld();
    await w.send('erin', 'a', retitle('c3', 'c3'));
    await w.send('erin', 'b', retitle('b1', 'b1'));
  });
  afterEach(async () => {
    await w.close();
  });

  const state = () => ({
    a: { ...w.store.get('a'), version: 0 },
    b: { ...w.store.get('b'), version: 0 },
    h: { ...w.store.get('h'), version: 0 },
    links: w.store.canvases.get('c1').links,
  });

  test('a moved card with a value link: the link goes, the goal is achieved, and the undo restores both (RF1)', async () => {
    const before = state();
    const { change } = await applied(await w.send('erin', 'a', move('b', at('c2'))));
    // c1 is done and is now the only card linked to v1: the settle pass achieves v1 in the same change.
    expect(change.command.type).toBe('batch');
    expect(stepsOf(change.command).map((s) => s.type)).toEqual(['card.moveToBoard', 'valueCard.setAchieved']);
    expect(w.store.get('a').lanes[0]!.valueCards[0]!.achieved).not.toBeNull();
    expect(w.store.get('b').cards.find((c) => c.id === 'c2')?.valueCardIds).toBeUndefined();

    // The batch form is an undo's alone (Ruling J).
    const lengthsBefore = w.lengths();
    expect(await outcome(await w.send('erin', 'a', change.inverse))).toEqual([
      400,
      'card.moveBack cannot be part of a batch',
    ]);
    expect(w.lengths()).toEqual(lengthsBefore);
    const undone = await applied(await w.send('erin', 'a', change.inverse, { undo: true }));
    const now = state();
    expect(now.a.cards.find((c) => c.id === 'c2')?.valueCardIds).toEqual(['v1']);
    expect(now.a.lanes[0]!.valueCards[0]!.achieved).toBeNull();
    expect(cardIds(now.a)).toEqual(cardIds(before.a));
    expect(cardIds(now.b)).toEqual(cardIds(before.b));
    expect(now.links).toEqual(before.links);
    expect(clonesOf(now.h)).toEqual(clonesOf(before.h));
    expect(w.last('b').command.type).toBe('card.depart');
    expect(stepsOf(undone.change.command).map((s) => s.type)).toContain('card.moveBack');

    // Redo moves it again.
    await applied(await w.send('erin', 'a', undone.change.inverse, { undo: true }));
    expect(cardIds(w.store.get('b'))).toEqual(['b1', 'c2']);
    expect(cardIds(w.store.get('a'))).toEqual(['c1', 'c3']);
  });

  test('a card with a link and a clone on a third board: both follow, and come back, one clone.repoint per step (RF2)', async () => {
    const { change } = await applied(await w.send('erin', 'a', move('b', at('c2'))));
    const repoints = () => w.log('h').filter((e) => e.command.type === 'clone.repoint');
    expect(repoints()).toHaveLength(1);
    expect(clonesOf(w.store.get('h'))[0]!.of).toEqual(ref('b', 'c2'));
    expect(w.store.canvases.get('c1').links.find((l) => l.id === 'lk1')!.to).toEqual(ref('b', 'c2'));

    await applied(await w.send('erin', 'a', change.inverse, { undo: true }));
    expect(repoints()).toHaveLength(2);
    expect(clonesOf(w.store.get('h'))[0]!.of).toEqual(ref('a', 'c2'));
    expect(w.store.canvases.get('c1').links.find((l) => l.id === 'lk1')!.to).toEqual(ref('a', 'c2'));
    expect(w.store.clonesOfCard('a', 'c2')).toEqual([{ boardId: 'h', cloneId: 'k1' }]);
  });

  test('an edit on the target after the move refuses the undo with the M9 words and keeps the edit (RF4)', async () => {
    const { change } = await applied(await w.send('erin', 'a', move('b', at('c2'))));
    await applied(await w.send('erin', 'b', retitle('c2', 'Edited')));
    const before = w.lengths();
    expect(await outcome(await w.send('erin', 'a', change.inverse, { undo: true }))).toEqual([
      409,
      'Can\'t undo the move: "c2" changed on Board b since',
    ]);
    expect(w.lengths()).toEqual(before);
    expect(w.store.get('b').cards.find((c) => c.id === 'c2')?.title).toBe('Edited');
  });

  test('the undo needs write on the target too', async () => {
    const { change } = await applied(await w.send('erin', 'a', move('b', at('c2'))));
    await w.send('olga', 'a', retitle('c3', 'c3'));
    const needs = w.denials();
    const before = w.lengths();
    expect(await outcome(await w.send('olga', 'a', change.inverse, { undo: true }))).toEqual([403, ROLE_DENIED]);
    expect(needs).toContainEqual({ action: 'write', on: { boardId: 'b' } });
    expect(w.lengths()).toEqual(before);
  });

  test('a bare move (no settle steps) undoes and redoes as bare commands', async () => {
    const { change } = await applied(await w.send('erin', 'a', move('b', at('c3'))));
    expect(change.command.type).toBe('card.moveToBoard');
    expect(change.inverse).toEqual({ type: 'card.moveBack', moveSeq: change.seq });
    const undone = await applied(await w.send('erin', 'a', change.inverse, { undo: true }));
    expect(undone.change.command.type).toBe('card.moveBack');
    expect(undone.change.inverse).toEqual({ type: 'card.moveToBoard', to: 'b', places: [at('c3')] });
    expect(cardIds(w.store.get('a'))).toEqual(['c1', 'c2', 'c3']);
  });
});

describe('only the server plans a move (Ruling F)', () => {
  let w: World;
  beforeEach(async () => {
    w = await openWorld();
    await w.send('erin', 'a', retitle('c3', 'c3'));
    await w.send('erin', 'b', retitle('b1', 'b1'));
    await w.send(undefined, 'a', retitle('c3', 'c3')); // the token's owner joins a's roster
  });
  afterEach(async () => {
    await w.close();
  });

  const forgedCard = {
    id: 'evil',
    laneId: 'la',
    zoneId: null,
    title: 'Injected',
    x: 0,
    y: 0,
  };

  test('a client-sent moved on card.moveToBoard or card.moveBack is 400 and changes nothing', async () => {
    const { change } = await applied(await w.send('erin', 'a', move('b', at('c3'))));
    const before = w.lengths();
    const forgedMove = {
      ...move('b', at('c1')),
      moved: { toSeq: 99, cards: [], relations: [], valueRefs: [], heights: [] },
    };
    const forgedBack = {
      type: 'card.moveBack',
      moveSeq: change.seq,
      moved: {
        toSeq: 1,
        cards: [forgedCard],
        relations: [{ id: 'r-evil', typeId: 'blocks', from: 'c1', to: 'evil' }],
        valueRefs: [],
        heights: [],
        places: [at('c3')],
      },
    };
    for (const forged of [forgedMove, forgedBack, { type: 'batch', commands: [forgedBack] }]) {
      for (const who of ['erin', undefined] as const) {
        const words = `${forged === forgedMove ? 'card.moveToBoard' : 'card.moveBack'} is planned by the server`;
        expect(await outcome(await w.send(who, 'a', forged, { undo: true }))).toEqual([400, words]);
      }
      await expect(w.store.apply('a', forged as Command, MIGRATION_ACTOR)).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(w.lengths()).toEqual(before);
    expect(w.store.get('a').cards.some((c) => c.id === 'evil')).toBe(false);
    expect(w.store.get('a').relations.some((r) => r.id === 'r-evil')).toBe(false);
  });

  test('a fresh batch that holds a move is refused, its other steps too (Ruling J)', async () => {
    const before = w.lengths();
    const batch: Command = { type: 'batch', commands: [move('b', at('c3')), retitle('c1', 'Dropped?')] };
    expect(await outcome(await w.send('erin', 'a', batch))).toEqual([
      400,
      'card.moveToBoard cannot be part of a batch',
    ]);
    await expect(w.store.apply('a', batch, MIGRATION_ACTOR)).rejects.toMatchObject({ code: 'invalid' });
    expect(w.lengths()).toEqual(before);
    expect(cardIds(w.store.get('a'))).toEqual(['c1', 'c2', 'c3']);
    expect(w.store.get('a').cards.find((c) => c.id === 'c1')?.title).toBe('c1');
  });

  test('a client-sent clone.repoint or link.rehome is 403', async () => {
    const before = w.lengths();
    const repoint = {
      type: 'clone.repoint',
      from: { boardId: 'a', seq: 1 },
      clones: [{ cloneId: 'k1', of: ref('b', 'b1') }],
    };
    expect(await outcome(await w.send(undefined, 'h', repoint))).toEqual([403, ROLE_DENIED]);
    expect(await outcome(await w.send('dana', 'h', repoint))).toEqual([403, ROLE_DENIED]);
    const rehome: CanvasCommand = {
      type: 'link.rehome',
      from: { boardId: 'a', seq: 1 },
      add: [],
      remove: [],
      repoint: [{ linkId: 'lk1', from: ref('h', 'h1'), to: ref('b', 'b1') }],
      retyped: [],
    };
    expect(await outcome(await w.sendCanvas(undefined, rehome))).toEqual([403, ROLE_DENIED]);
    expect(w.lengths()).toEqual(before);
  });

  test("the shared apply refuses a new card.moveToBoard or card.moveBack without the server's mark", () => {
    const board = w.store.get('a');
    const ctx = { actor: MIGRATION_ACTOR, now: T1, newId: () => 'x', boardTypes: BUILT_IN_BOARD_TYPES, seq: 99 };
    const moved = { toSeq: 1, cards: [], relations: [], valueRefs: [], heights: [] };
    expect(() => applyCommand(board, { ...move('b', at('c1')), moved } as Command, ctx)).toThrow(
      /written by the server only/,
    );
    expect(() =>
      applyCommand(board, { type: 'card.moveBack', moveSeq: 1, moved: { ...moved, places: [at('c1')] } }, ctx),
    ).toThrow(/written by the server only/);
  });
});
