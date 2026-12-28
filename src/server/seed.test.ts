import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { User } from '../shared/accounts';
import { CommandError } from '../shared/commands';
import { closedLaneIds } from '../shared/derive';
import { CARD_H, CARD_W } from '../shared/layout';
import { seedCanvas, seedDemo } from './seed';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-seed-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('seedDemo: the crisis-shaped demo board', () => {
  test('8 lanes with goals (some with a target), Must do / Nice-to-have zones, mostly done cards', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    const board = await seedDemo(store, { boardId: 'demo' });

    expect(board.lanes).toHaveLength(8);
    for (const lane of board.lanes) expect(lane.valueCards.length).toBeGreaterThan(0);
    expect(board.lanes.some((l) => l.valueCards.some((v) => v.target !== null))).toBe(true);
    expect(board.zones.map((z) => z.name)).toEqual(['Must do', 'Nice-to-have']);

    const count = (statusId: string) => board.cards.filter((c) => c.statusId === statusId).length;
    expect(count('done')).toBeGreaterThan(board.cards.length / 2);
    for (const s of ['blocked', 'in-progress', 'needs-decision']) expect(count(s)).toBeGreaterThan(0);
    expect(new Set(board.relations.map((r) => r.typeId))).toEqual(new Set(['blocks', 'needs', 'relates-to']));
  });

  test('cards come from people, agents on request and agents on their own initiative', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    const board = await seedDemo(store, { boardId: 'demo' });
    const kinds = new Set(
      board.cards.map(({ createdBy: { by } }) => (by.kind === 'person' ? 'person' : by.initiative)),
    );
    expect(kinds).toEqual(new Set(['person', 'request', 'self']));
    const onBehalf = board.cards.flatMap(({ createdBy: { by } }) =>
      by.kind === 'agent' && by.initiative === 'request' ? [by.onBehalfOf] : [],
    );
    for (const id of onBehalf) expect(board.people.map((p) => p.id)).toContain(id);
  });

  test('one finished check-in, with its snapshot, and changes after it', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    const board = await seedDemo(store, { boardId: 'demo' });
    expect(board.activeCheckIn).toBeNull();
    expect(closedLaneIds(board).size).toBe(1); // the check-in finished one lane
    expect(board.lastCheckIn).not.toBeNull();
    const log = store.changes('demo');
    expect(log.filter((e) => e.command.type === 'checkIn.start')).toHaveLength(1);
    expect(log.filter((e) => e.command.type === 'checkIn.end')).toHaveLength(1);
    expect(log.some((e) => e.checkInId === board.lastCheckIn!.id && e.command.type !== 'checkIn.start')).toBe(true);
    expect(store.changes('demo', { sinceIso: board.lastCheckIn!.endedAt }).length).toBeGreaterThan(1);
    expect(await readdir(join(dir, 'demo', 'snapshots'))).toEqual([`${board.lastCheckIn!.id}.json`]);
  });

  test('every card fits inside its lane and the content width', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    const board = await seedDemo(store, { boardId: 'demo' });
    const width = board.layout!.contentWidth;
    for (const card of board.cards) {
      const lane = board.lanes.find((l) => l.id === card.laneId)!;
      expect(card.y + CARD_H).toBeLessThanOrEqual(lane.height);
      expect(card.x + CARD_W).toBeLessThanOrEqual(width);
    }
  });

  test('is written through the change log: reopening the store gives the same board', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    const board = await seedDemo(store, { boardId: 'demo' });
    expect(store.changes('demo').at(-1)!.seq).toBe(board.version);
    const reopened = await BoardStore.open(new FileBackend(dir));
    expect(reopened.get('demo')).toEqual(board);
  });

  test('refuses a board id that already exists', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    await seedDemo(store, { boardId: 'demo' });
    await expect(seedDemo(store, { boardId: 'demo' })).rejects.toBeInstanceOf(CommandError);
  });
});

describe('seedDemo on a canvas', () => {
  test('seedDemo on a canvas places the board there', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    await store.canvases.create('ops', 'Ops', '', { kind: 'person', personId: 'p-dylan' });
    const board = await seedDemo(store, { boardId: 'demo', canvasId: 'ops' });
    expect(board.canvasId).toBe('ops');
    expect(store.canvases.get('ops').placements.demo).toEqual({ x: 0, y: 0, areaId: null });
    expect(store.canvases.changes('ops').map((e) => e.command.type)).toEqual(['canvas.placeBoard']);
  });
});

describe('seedDemo with a card count', () => {
  test('spreads 1,000 cards over 10 lanes, all fitting their lane', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    const board = await seedDemo(store, { boardId: 'perf', cards: 1000 });
    expect(board.cards).toHaveLength(1000);
    expect(board.lanes).toHaveLength(10);
    for (const lane of board.lanes) {
      const cards = board.cards.filter((c) => c.laneId === lane.id);
      expect(cards).toHaveLength(100);
      for (const card of cards) expect(card.y + CARD_H).toBeLessThanOrEqual(lane.height);
    }
    expect(new Set(board.relations.map((r) => r.typeId))).toEqual(new Set(['blocks', 'needs', 'relates-to']));
    expect(board.lastCheckIn).not.toBeNull();
    // Lane widgets, so the performance budget is measured with them: cards per status on every lane, a burn-up per goal lane.
    const kinds = board.lanes.map((l) => (board.widgets ?? []).filter((w) => w.laneId === l.id).map((w) => w.kind));
    for (const [i, lane] of board.lanes.entries()) {
      expect(kinds[i]).toEqual(lane.valueCards.length ? ['statusCounts', 'burnup'] : ['statusCounts']);
    }
    expect(kinds.flat()).toContain('burnup');
  });
});

describe('seedCanvas: a canvas the demo seed makes (Ruling F-e)', () => {
  const T = '2026-11-12T09:00:00.000Z';
  const account = (id: string, over: Partial<User> = {}): User => ({
    id,
    issuer: 'local',
    subject: `${id}@example.test`,
    email: `${id}@example.test`,
    name: id,
    role: 'viewer',
    disabled: false,
    createdAt: T,
    lastLoginAt: T,
    orgAdmin: false,
    kind: 'member',
    ...over,
  });

  test('every enabled organisation admin is its canvas admin from its creating write', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    for (const u of [
      account('u-zed', { orgAdmin: true }),
      account('u-admin', { orgAdmin: true }),
      account('u-gone', { orgAdmin: true, disabled: true }),
      account('u-ann'),
    ]) {
      await store.accounts.putUser(u);
    }
    await seedCanvas(store, 'perfa');
    expect(store.canvases.get('perfa').admins).toEqual(['u-admin', 'u-zed']);
    // In the creation itself: no further log entry.
    expect(store.canvases.changes('perfa')).toEqual([]);
    expect(store.canvases.get('perfa').createdBy?.by).toEqual({ kind: 'person', personId: 'p-dylan' });
    await store.close();
    const again = await BoardStore.open(new FileBackend(dir));
    expect(again.canvases.get('perfa').admins).toEqual(['u-admin', 'u-zed']);
    await again.close();
  });

  test('without accounts it has no admin, and an existing canvas is left as it is', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    await seedCanvas(store, 'perfa');
    expect(store.canvases.get('perfa').admins).toEqual([]);
    await store.accounts.putUser(account('u-admin', { orgAdmin: true }));
    await seedCanvas(store, 'perfa');
    expect(store.canvases.get('perfa').admins).toEqual([]);
    await store.close();
  });
});
