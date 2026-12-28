import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BoardAccess, boardAccessOf } from '../../shared/boardAccess';
import { boardTypeOf } from '../../shared/boardTypes/registry';
import { burndownBars } from '../../shared/burndown';
import { burnup } from '../../shared/burnup';
import { DEFAULT_STATUSES } from '../../shared/defaults';
import { boardRole, canvasRole } from '../../shared/roles';
import { verifyPassword } from '../auth/passwords';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { SEED_NOW } from './clock';
import { ORG_HAS_ACCOUNTS, SEED_PASSWORD, seedOrg } from './org';

const LOWER = Date.parse(SEED_NOW) - 42 * 24 * 60 * 60 * 1000;
const UPPER = Date.parse(SEED_NOW);

let dirs: string[] = [];
const open = (dir: string) => (now: () => string, newId: () => string) =>
  BoardStore.open(new FileBackend(dir), { now, newId });
const fresh = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sab-org-'));
  dirs.push(dir);
  return dir;
};
const reopen = (dir: string) => BoardStore.open(new FileBackend(dir));

beforeEach(() => {
  dirs = [];
});
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('seedOrg', () => {
  test('writes the Meridian Freight organisation', async () => {
    const dir = await fresh();
    const { adminToken } = await seedOrg(open(dir));
    expect(adminToken).toMatch(/^sat_/);

    const store = await reopen(dir);
    try {
      const users = await store.accounts.listUsers();
      expect(users.map((u) => u.id).sort()).toEqual(
        ['u-admin', 'u-ann', 'u-bob', 'u-carol', 'u-dana', 'u-erik', 'u-frank', 'u-grace', 'u-viewer'].sort(),
      );
      const viewer = users.find((u) => u.id === 'u-viewer')!;
      expect(viewer.kind).toBe('viewer');
      expect(viewer.email).toBe('viewer@example.test');
      expect(users.find((u) => u.id === 'u-admin')!.orgAdmin).toBe(true);
      expect(users.find((u) => u.id === 'u-ann')!.mustChangePassword).toBeUndefined();
      const ann = (await store.accounts.findUserByEmail('ann@example.test'))!;
      expect(await verifyPassword(SEED_PASSWORD, ann.passwordHash)).toBe(true);

      const summaries = store.canvases.list().filter((c) => c.id !== 'default');
      expect(summaries.map((c) => c.id).sort()).toEqual(['obeya', 'sandbox']);
      const obeya = store.canvases.get('obeya');
      expect(obeya.name).toBe('Obeya 2027');
      expect(obeya.areas.map((a) => a.id).sort()).toEqual(['commercial', 'finance-risk', 'operations', 'technology']);

      const boards = store.list();
      expect(boards.map((b) => b.id).sort()).toEqual([
        'customer-experience',
        'customer-experience-map',
        'data-platform',
        'finance-risk',
        'network-fleet',
        'partner-ecosystem',
        'sandbox-board',
      ]);
      const all = boards.map((b) => store.get(b.id));
      const cards = all.flatMap((b) => b.cards);
      expect(cards.length).toBeGreaterThanOrEqual(60);
      // Each board's burn-up needs a goal or lane with several cards done over the weeks (lane widgets design, 11).
      expect(cards.length).toBeLessThanOrEqual(90);
      for (const status of DEFAULT_STATUSES) {
        expect(cards.some((c) => c.statusId === status.id)).toBe(true);
      }
      for (const id of ['customer-experience', 'partner-ecosystem', 'network-fleet', 'data-platform', 'finance-risk']) {
        const n = store.get(id).cards.length;
        expect(n).toBeGreaterThanOrEqual(10);
        expect(n).toBeLessThanOrEqual(16);
      }
      expect(boardTypeOf(store.get('customer-experience-map'))).toBe('story-map');
      expect(store.get('customer-experience').relations.map((r) => r.typeId)).toContain('needs');
      const typesUsed = new Set(all.flatMap((b) => b.relations.map((r) => r.typeId)));
      expect(typesUsed).toEqual(new Set(['blocks', 'needs', 'relates-to']));
      expect(
        store
          .get('data-platform')
          .lanes.flatMap((l) => l.valueCards)
          .some((v) => v.achieved),
      ).toBe(true);
    } finally {
      await store.close();
    }
  });

  test('connects the boards: links, a blocked chain, clones, a released story map', async () => {
    const dir = await fresh();
    await seedOrg(open(dir));
    const store = await reopen(dir);
    try {
      const { links } = store.canvases.get('obeya');
      const byId = (id: string) => links.find((l) => l.id === id)!;
      expect(links.filter((l) => l.state === 'active').length).toBeGreaterThanOrEqual(8);
      // Asked by someone who can't edit network-fleet (it is restricted to Bob and Carol): one waits, one was refused.
      expect(links.filter((l) => l.state === 'pending').map((l) => l.id)).toEqual(['l-fuelcost-routing']);
      expect(byId('l-fuelcost-routing').to.boardId).toBe('network-fleet');
      const rejected = links.filter((l) => l.state === 'rejected');
      expect(rejected.map((l) => [l.id, l.to.boardId])).toEqual([['l-allocation-fuelcard', 'network-fleet']]);
      expect(byId('l-telematics-events').state).toBe('active');
      expect(byId('l-events-portal').state).toBe('active');
      expect(store.get('network-fleet').cards.find((c) => c.title === 'Decide telematics vendor')!.statusId).toBe(
        'blocked',
      );

      const clones = (id: string) => store.get(id).clones ?? [];
      expect(clones('customer-experience').map((c) => c.of.cardId)).toEqual(['dp-7']);
      expect(
        clones('partner-ecosystem')
          .map((c) => c.of.cardId)
          .sort(),
      ).toEqual(['dp-6', 'dp-7']);
      expect(store.hasCard('data-platform', 'dp-6')).toBe(false);

      const map = store.get('customer-experience-map');
      expect(map.storyMap!.slice).toBe(1);
      expect(map.cards.length).toBeGreaterThan(0);
      expect(clones('customer-experience-map').length).toBeGreaterThan(0);
      const main = store.get('customer-experience');
      expect(main.cards.some((c) => c.title === 'Self-service account set-up')).toBe(true);
    } finally {
      await store.close();
    }
  });

  test('every board has a burn-up with work done in its window and an estimate, also when seeded to end later', async () => {
    const later = '2026-11-20T15:00:00.000Z';
    for (const end of [SEED_NOW, later]) {
      const dir = await fresh();
      await seedOrg(open(dir), end);
      const store = await reopen(dir);
      try {
        for (const id of [
          'customer-experience',
          'partner-ecosystem',
          'network-fleet',
          'data-platform',
          'finance-risk',
        ]) {
          const board = store.get(id);
          const burnups = (board.widgets ?? []).filter((w) => w.kind === 'burnup');
          expect(burnups.length).toBeGreaterThan(0);
          for (const w of burnups) {
            const scope = w.valueCardId ? { valueCardId: w.valueCardId } : { laneId: w.laneId };
            const r = burnup(board, store.changes(id), scope, { now: end, weeks: w.weeks });
            expect(r.title).not.toBeNull();
            expect(r.scope).toBeGreaterThanOrEqual(4);
            expect(r.done).toBeGreaterThanOrEqual(2);
            expect(r.remaining).toBeGreaterThan(0);
            expect(r.weekly.filter((n) => n > 0).length).toBeGreaterThanOrEqual(2);
            expect(r.estimate).not.toBeNull();
          }
        }
        const last = store
          .list()
          .flatMap((b) => store.changes(b.id).map((c) => c.at))
          .sort()
          .at(-1)!;
        expect(Date.parse(last)).toBeLessThanOrEqual(Date.parse(end));
        expect(Date.parse(end) - Date.parse(last)).toBeLessThan(3 * 24 * 60 * 60 * 1000);
      } finally {
        await store.close();
      }
    }
  });

  test('the seeded burn-downs project an end, with added work below zero', async () => {
    for (const end of [SEED_NOW, '2026-11-20T15:00:00.000Z']) {
      const dir = await fresh();
      await seedOrg(open(dir), end);
      const store = await reopen(dir);
      try {
        const found = store.list().flatMap((b) =>
          (store.get(b.id).widgets ?? [])
            .filter((w) => w.kind === 'burndown')
            .map((w) => {
              const board = store.get(b.id);
              const scope = w.valueCardId ? { valueCardId: w.valueCardId } : { laneId: w.laneId };
              return burndownBars(burnup(board, store.changes(b.id), scope, { now: end, weeks: w.weeks }));
            }),
        );
        expect(found).toHaveLength(2);
        for (const bars of found) {
          expect(bars.status).toBe('estimate');
          // A believable projection: within three months of the seed's end.
          expect(Date.parse(bars.estimate!) - Date.parse(end)).toBeLessThan(90 * 24 * 60 * 60 * 1000);
          expect(bars.days.length).toBeGreaterThanOrEqual(14);
          expect(Math.min(...bars.days.map((d) => d.bottom))).toBeLessThan(0);
        }
      } finally {
        await store.close();
      }
    }
  });

  test('histories have several actors, an agent, and stay inside the six weeks', async () => {
    const dir = await fresh();
    await seedOrg(open(dir));
    const store = await reopen(dir);
    try {
      const actors = new Set<string>();
      const times: string[] = [];
      for (const b of store.list()) {
        for (const c of store.changes(b.id)) {
          actors.add(c.actor.kind === 'person' ? c.actor.personId : c.actor.agentId);
          times.push(c.at);
          if (c.actor.kind === 'agent') {
            expect(c.actor).toEqual({
              kind: 'agent',
              agentId: 'planning-agent',
              initiative: 'request',
              onBehalfOf: 'u-dana',
            });
          }
        }
      }
      for (const canvas of ['obeya', 'sandbox']) {
        for (const c of store.canvases.changes(canvas)) times.push(c.at);
      }
      expect(actors.size).toBeGreaterThanOrEqual(5);
      expect(actors.has('planning-agent')).toBe(true);
      expect(times.length).toBeGreaterThan(200);
      for (const t of times) {
        expect(Date.parse(t)).toBeGreaterThanOrEqual(LOWER);
        expect(Date.parse(t)).toBeLessThanOrEqual(UPPER);
      }
      // History reads in time order within a board.
      for (const b of store.list()) {
        const own = store.changes(b.id).map((c) => c.at);
        expect(own).toEqual([...own].sort());
      }
      const tokens = await store.accounts.listTokens('u-dana');
      expect(tokens.map((t) => t.name)).toEqual(['Planning agent']);
    } finally {
      await store.close();
    }
  });

  test('the access the seed gives: canvas admins, board admins, one restricted board, no groups', async () => {
    const dir = await fresh();
    await seedOrg(open(dir));
    const store = await reopen(dir);
    try {
      const user = async (id: string) => (await store.accounts.getUser(id))!;
      const obeya = store.canvases.get('obeya');
      expect(obeya.admins).toEqual(['u-admin', 'u-dana']);
      expect(canvasRole(await user('u-dana'), obeya, false)).toBe('admin');
      expect(canvasRole(await user('u-ann'), obeya, false)).toBe('member');
      expect(canvasRole(await user('u-viewer'), obeya, false)).toBe('viewer');
      expect(Object.keys(obeya).filter((k) => k.startsWith('legacy'))).toEqual([]);

      const openTo = (admin: string): BoardAccess => ({ admins: [admin], editors: [], editing: 'everyone' });
      expect(boardAccessOf(store.get('customer-experience'))).toEqual(openTo('u-ann'));
      expect(boardAccessOf(store.get('partner-ecosystem'))).toEqual(openTo('u-ann'));
      expect(boardAccessOf(store.get('network-fleet'))).toEqual({
        admins: ['u-bob'],
        editors: ['u-carol'],
        editing: 'named',
      });
      expect(boardAccessOf(store.get('data-platform'))).toEqual(openTo('u-dana'));
      expect(boardAccessOf(store.get('finance-risk'))).toEqual(openTo('u-erik'));
      expect(boardAccessOf(store.get('customer-experience-map'))).toEqual(openTo('u-ann'));
      for (const { id } of store.list()) expect('legacyClusterId' in store.get(id)).toBe(false);

      const fleet = store.get('network-fleet');
      expect(boardRole(await user('u-bob'), fleet, false)).toBe('admin');
      expect(boardRole(await user('u-carol'), fleet, false)).toBe('editor');
      expect(boardRole(await user('u-frank'), fleet, false)).toBe('viewer');
      expect(boardRole(await user('u-viewer'), fleet, false)).toBe('viewer');
      expect(boardRole(await user('u-frank'), store.get('finance-risk'), false)).toBe('editor');
      // An organisation admin is not a board admin without the override.
      expect(boardRole(await user('u-admin'), fleet, false)).toBe('viewer');
      expect(boardRole(await user('u-admin'), fleet, true)).toBe('admin');

      // The group migration at open found nothing to carry across.
      const migration = (a: { kind: string; agentId?: string }) => a.kind === 'agent' && a.agentId === 'migration';
      for (const canvas of ['obeya', 'sandbox']) {
        expect(store.canvases.changes(canvas).filter((e) => migration(e.actor))).toEqual([]);
      }
      for (const { id } of store.list()) expect(store.changes(id).filter((e) => migration(e.actor))).toEqual([]);
    } finally {
      await store.close();
    }
  });

  test('refuses a store that already has accounts', async () => {
    const dir = await fresh();
    await seedOrg(open(dir));
    await expect(seedOrg(open(dir))).rejects.toThrow(ORG_HAS_ACCOUNTS);
  });

  test('two runs on two empty stores write the same boards', async () => {
    const [a, b] = [await fresh(), await fresh()];
    await seedOrg(open(a));
    await seedOrg(open(b));
    const [sa, sb] = [await reopen(a), await reopen(b)];
    try {
      expect(sa.list().map((x) => x.id)).toEqual(sb.list().map((x) => x.id));
      for (const { id } of sa.list()) {
        expect(sb.get(id)).toEqual(sa.get(id));
        expect(sb.changes(id)).toEqual(sa.changes(id));
      }
      expect(sb.canvases.get('obeya')).toEqual(sa.canvases.get('obeya'));
      expect(sb.canvases.changes('obeya')).toEqual(sa.canvases.changes('obeya'));
    } finally {
      await sa.close();
      await sb.close();
    }
  });
});
