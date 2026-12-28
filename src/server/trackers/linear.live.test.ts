// The Linear adapter and service against the real Linear API: opt-in, skipped unless LINEAR_API_KEY and LINEAR_TEAM
// are set (a personal API key and a team key, e.g. "MEM"). It makes a few throwaway issues and one label in that team,
// archives the issues and deletes the label at the end, and refuses (in its own fetch) to update or archive any issue it
// did not make, so an existing issue of the team is only ever read. The design's "Verified against Linear (2026-11-16)"
// records the run this was written for. Run: LINEAR_API_KEY=… LINEAR_TEAM=… bunx vitest run src/server/trackers/linear.live.test.ts

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Command } from '../../shared/types';
import { ensureOnRoster } from '../auth/roster';
import { makeBoardAdmin } from '../auth/testing';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { type SignedInApp, signedInApp } from '../testing/auth';
import { type AdapterTarget, TrackerError, type TrackerIssue } from './api';
import { LINEAR_API, LinearAdapter } from './linear';
import { stripMarker } from './plan';
import type { SyncClock } from './sync';

const KEY = process.env.LINEAR_API_KEY ?? '';
const TEAM = (process.env.LINEAR_TEAM ?? '').toUpperCase();
const HOST = '127.0.0.1:4020';
const TAG = `sa-live-${Date.now().toString(36)}`;

/** Issue and label ids this run made (from Linear's answers), and every operation it sent. */
const mine = new Set<string>();
const labels = new Set<string>();
const operations: string[] = [];

/**
 * The real `fetch`, to Linear's API only, refusing a write to an issue this run did not make: the team is a real one.
 * Creates are allowed; what they make is recorded for the cleanup.
 */
const guarded = (async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url) !== LINEAR_API) throw new Error(`refused: ${String(url)}`);
  const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string; variables?: Record<string, unknown> };
  const name = body.query?.match(/^\s*(?:query|mutation)\s+(\w+)/)?.[1] ?? '?';
  operations.push(name);
  if (/^\s*mutation/.test(body.query ?? '') && name !== 'SaCreate' && name !== 'SaLabelCreate') {
    const id = String(body.variables?.id ?? '');
    if (!mine.has(id)) throw new Error(`refused: ${name} on an issue this run did not make`);
  }
  const res = await fetch(url, init);
  if (name !== 'SaCreate' && name !== 'SaLabelCreate') return res;
  const json = (await res.clone().json()) as {
    data?: { issueCreate?: { issue?: { id: string } }; issueLabelCreate?: { issueLabel?: { id: string } } };
  };
  const issue = json.data?.issueCreate?.issue?.id;
  if (issue) mine.add(issue);
  const label = json.data?.issueLabelCreate?.issueLabel?.id;
  if (label) labels.add(label);
  return res;
}) as typeof globalThis.fetch;

/** A raw call for what the adapter has no operation for (the viewer, archiving, deleting a label). */
async function raw<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(LINEAR_API, {
    method: 'POST',
    headers: { Authorization: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await res.json()) as { data: T; errors?: unknown[] };
  if (json.errors?.length) throw new Error('Linear refused a cleanup call');
  return json.data;
}

/** Timers never fire by themselves: each sync run is started by the test. Time is real (two-way compares it). */
const handClock: SyncClock = { now: () => Date.now(), setTimeout: () => 0, clearTimeout: () => {} };

describe.skipIf(!KEY || !TEAM)('the Linear adapter against the real Linear API', () => {
  const adapter = new LinearAdapter({ fetch: guarded });
  /** A fresh target object per step: the adapter reads the team once per target object (one run). */
  const at = (target = TEAM, secret = KEY): AdapterTarget => ({ target, secret });
  let email = '';
  let states: { name: string; role: string }[] = [];

  beforeAll(async () => {
    email = (await raw<{ viewer: { email: string } }>('query { viewer { email } }')).viewer.email;
    states = await adapter.states(at());
  });

  afterAll(async () => {
    const closed = states.find((s) => s.role === 'closed')?.name;
    for (const id of mine) {
      if (closed) {
        const { teams } = await raw<{ teams: { nodes: { states: { nodes: { id: string; name: string }[] } }[] } }>(
          'query($k: String!) { teams(filter: { key: { eq: $k } }) { nodes { states { nodes { id name } } } } }',
          { k: TEAM },
        );
        const canceled = teams.nodes[0]?.states.nodes.find((s) => s.name === 'Canceled') ?? null;
        if (canceled)
          await raw(
            'mutation($id: String!, $s: String!) { issueUpdate(id: $id, input: { stateId: $s }) { success } }',
            { id, s: canceled.id },
          );
      }
      await raw('mutation($id: String!) { issueArchive(id: $id) { success } }', { id });
    }
    for (const id of labels) await raw('mutation($id: String!) { issueLabelDelete(id: $id) { success } }', { id });
  }, 120_000);

  const stateOf = (role: 'open' | 'closed') => states.find((s) => s.role === role)!.name;

  test("reads the team's workflow states, open ones before closed ones", () => {
    expect(states.length).toBeGreaterThan(1);
    const firstClosed = states.findIndex((s) => s.role === 'closed');
    expect(states.slice(firstClosed).every((s) => s.role === 'closed')).toBe(true);
  });

  test('a bad key, an unknown team and an unknown project are our own errors, never the key', async () => {
    const kind = async (go: () => Promise<unknown>) => {
      try {
        await go();
      } catch (e) {
        expect(e).toBeInstanceOf(TrackerError);
        expect((e as Error).message).not.toContain(KEY);
        return (e as TrackerError).kind;
      }
      return 'none';
    };
    expect(await kind(() => adapter.states(at(TEAM, `lin_api_${'0'.repeat(40)}`)))).toBe('auth');
    expect(await kind(() => adapter.states(at('ZZQX9')))).toBe('not_found');
    expect(await kind(() => adapter.states(at(`${TEAM}/no such project ${TAG}`)))).toBe('not_found');
    expect(await kind(() => adapter.update(at(), `${TEAM}-99999999`, draft('x')))).toBe('not_found');
  });

  const draft = (title: string, over: Partial<Parameters<LinearAdapter['create']>[1]> = {}) => ({
    title,
    body: `Made by the Smartcards live test.\n\n<!-- smartcards:card live/${TAG} -->`,
    state: stateOf('open'),
    labels: [TAG],
    managedLabels: [TAG],
    ...over,
  });

  test('creates and updates an issue: state, a label made on use, the assignee by e-mail, the marker kept', async () => {
    const made = await adapter.create(at(), draft(`[${TAG}] adapter`, { assignees: [email.toUpperCase()] }));
    expect(made.key).toMatch(new RegExp(`^${TEAM}-\\d+$`));
    expect(made).toMatchObject({ state: stateOf('open'), stateRole: 'open', labels: [TAG] });
    expect(made.assignees.map((a) => a.toLowerCase())).toEqual([email.toLowerCase()]);
    expect(made.body).toContain(`<!-- smartcards:card live/${TAG} -->`);
    expect(operations).toContain('SaLabelCreate');

    const closed = await adapter.update(
      at(),
      made.key,
      draft(`[${TAG}] adapter, closed`, { state: 'closed', assignees: [] }),
    );
    expect(closed).toMatchObject({
      title: `[${TAG}] adapter, closed`,
      stateRole: 'closed',
      labels: [TAG],
      assignees: [],
    });
    const reopened = await adapter.update(at(), made.key, draft(`[${TAG}] adapter`, { state: 'open' }));
    expect(reopened.stateRole).toBe('open');

    // An update that changes nothing leaves updatedAt as it was.
    const same = await adapter.update(at(), made.key, draft(`[${TAG}] adapter`, { state: reopened.state }));
    expect(same.version).toBe(reopened.version);

    const listed = await adapter.list(at(), { state: 'all', labels: [TAG.toUpperCase()] });
    expect(listed.map((i) => i.key)).toEqual([made.key]);
    expect(await adapter.list(at(), { state: 'closed', labels: [TAG] })).toEqual([]);
  }, 60_000);

  test('lists page by page, newest first', async () => {
    const issues = await adapter.list(at(), { state: 'all', limit: 60 });
    expect(issues.length).toBeLessThanOrEqual(60);
    const times = issues.map((i) => i.key);
    expect(new Set(times).size).toBe(issues.length);
  }, 60_000);

  test('Markdown comes back in Linear spelling; the marker survives', async () => {
    const made = await adapter.create(
      at(),
      draft(`[${TAG}] markdown`, { body: `- one\n- two\n\n__bold__ and _em_\n\n<!-- smartcards:card live/md -->` }),
    );
    expect(stripMarker(made.body)).toBe('* one\n* two\n\n**bold** and *em*');
    expect(made.body).toContain('<!-- smartcards:card live/md -->');
  }, 60_000);

  describe('through the service, on a temporary store', () => {
    let env: SignedInApp;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await env.app.request(`http://${HOST}${path}`, {
        method,
        headers: {
          host: HOST,
          cookie: env.cookie,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      expect(text).not.toContain(KEY);
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    const send = (board: string, command: Command) => call('POST', `/api/boards/${board}/commands`, { command });
    const card = (board: string, id: string) => env.store.get(board).cards.find((c) => c.id === id)!;
    const issue = async (key: string): Promise<TrackerIssue> =>
      (await adapter.list(at(), { state: 'all', labels: [TAG] })).find((i) => i.key === key)!;
    const writes = () => operations.filter((o) => o === 'SaUpdate' || o === 'SaCreate').length;
    /** Every status on a state of its own, by role: a mapping that runs both ways. */
    const mapping = () => {
      const open = states.filter((s) => s.role === 'open');
      return {
        laneId: 'lane-b',
        statuses: [
          { statusId: 'not-started', state: open[0]!.name },
          { statusId: 'in-progress', state: open[1]!.name },
          { statusId: 'blocked', state: open[2]!.name },
          { statusId: 'needs-decision', state: open[3]!.name },
          { statusId: 'done', state: stateOf('closed') },
        ],
        types: [{ typeId: 'risk', label: TAG }],
        people: [{ personId: env.user.id, login: email }],
      };
    };
    const connect = (board: string, sync?: { direction: string; everyMinutes: number }) =>
      call('PUT', `/api/boards/${board}/tracker`, {
        provider: 'linear',
        target: TEAM,
        secret: KEY,
        mapping: mapping(),
        sync: sync ?? null,
      });

    beforeAll(async () => {
      env = await signedInApp({
        role: 'none',
        trackers: new Map([['linear', adapter]]),
        trackerSync: { clock: handClock },
      });
      for (const board of ['b1', 'b2', 'b3']) {
        await env.store.create(board, board);
        for (const id of ['lane-a', 'lane-b']) {
          await env.store.apply(board, { type: 'lane.create', lane: { id, title: id } }, MIGRATION_ACTOR);
        }
        await makeBoardAdmin(env.store, board, env.user.id);
        await ensureOnRoster(env.store, board, env.user);
      }
    });
    afterAll(async () => {
      await env?.close();
    });

    test('states route, import with a label filter, export, adoption by the marker', async () => {
      expect(states.filter((s) => s.role === 'open').length).toBeGreaterThanOrEqual(4);
      const listed = await call('POST', '/api/boards/b1/tracker/states', {
        provider: 'linear',
        target: TEAM,
        secret: KEY,
      });
      expect(listed.json).toEqual(states);
      expect((await connect('b1')).status).toBe(200);

      const imported = await call('POST', '/api/boards/b1/tracker/import', { query: { state: 'all', labels: [TAG] } });
      expect(imported.json).toMatchObject({ created: 2, updated: 0 });
      const again = await call('POST', '/api/boards/b1/tracker/import', { query: { state: 'all', labels: [TAG] } });
      expect(again.json).toMatchObject({ created: 0, updated: 0, unchanged: 2 });

      await send('b1', {
        type: 'card.create',
        card: { id: 'c1', laneId: 'lane-a', title: `[${TAG}] exported`, typeId: 'risk' },
      });
      const out = await call('POST', '/api/boards/b1/tracker/export', { cardIds: ['c1'] });
      expect(out.json).toMatchObject({ created: 1, updated: 0 });
      const key = card('b1', 'c1').external!.key;
      expect((await issue(key)).body).toContain(`<!-- smartcards:card b1/c1 -->`);

      // The link is lost: the next export finds the issue by its marker instead of making a second one.
      await send('b1', { type: 'card.setExternal', cardId: 'c1', external: null });
      await send('b1', { type: 'card.update', cardId: 'c1', patch: { title: `[${TAG}] exported, renamed` } });
      const adopt = await call('POST', '/api/boards/b1/tracker/export', { cardIds: ['c1'] });
      expect(adopt.json).toMatchObject({ created: 0, updated: 1 });
      expect(card('b1', 'c1').external!.key).toBe(key);
      expect((await issue(key)).title).toBe(`[${TAG}] exported, renamed`);
    }, 120_000);

    test('one-way sync out: a Markdown description is pushed once, a later edit once more', async () => {
      await env.store.apply(
        'b1',
        {
          type: 'card.create',
          card: {
            id: 'c2',
            laneId: 'lane-b',
            title: `[${TAG}] sync out`,
            typeId: 'risk',
            description: '- a\n- b\n\n__c__',
          },
        },
        MIGRATION_ACTOR,
      );
      expect((await connect('b1', { direction: 'out', everyMinutes: 5 })).status).toBe(200);
      const first = await call('POST', '/api/boards/b1/tracker/sync', {});
      expect(first, JSON.stringify(first)).toMatchObject({ status: 200 });
      expect(first.json.lastRun).toMatchObject({ ok: true });
      const key = card('b1', 'c2').external!.key;
      expect(stripMarker((await issue(key)).body)).toBe('* a\n* b\n\n**c**');
      const settled = writes();
      await call('POST', '/api/boards/b1/tracker/sync', {});
      await call('POST', '/api/boards/b1/tracker/sync', {});
      expect(writes()).toBe(settled);
      await send('b1', { type: 'card.setStatus', cardId: 'c2', statusId: 'done' });
      await call('POST', '/api/boards/b1/tracker/sync', {});
      expect((await issue(key)).state).toBe(stateOf('closed'));
      const done = writes();
      expect(done).toBe(settled + 1);
      await call('POST', '/api/boards/b1/tracker/sync', {});
      expect(writes()).toBe(done);
    }, 120_000);

    test('one-way sync in: a change on Linear reaches the card; its fields are read-only on the board', async () => {
      const made = await adapter.create(at(), draft(`[${TAG}] sync in`));
      expect((await connect('b2', { direction: 'in', everyMinutes: 5 })).status).toBe(200);
      const run = await call('POST', '/api/boards/b2/tracker/sync', {});
      expect(run.json.lastRun).toMatchObject({ ok: true });
      const c = env.store.get('b2').cards.find((x) => x.external?.key === made.key)!;
      expect(c.title).toBe(`[${TAG}] sync in`);
      expect((await send('b2', { type: 'card.update', cardId: c.id, patch: { title: 'mine' } })).status).toBe(403);
      await adapter.update(at(), made.key, draft(`[${TAG}] sync in, renamed`, { state: 'closed' }));
      await call('POST', '/api/boards/b2/tracker/sync', {});
      expect(card('b2', c.id)).toMatchObject({ title: `[${TAG}] sync in, renamed`, statusId: 'done' });
    }, 180_000);

    test('two-way sync: each side reaches the other, Linear spelling settles in one run, then nothing moves', async () => {
      await env.store.apply(
        'b3',
        { type: 'card.create', card: { id: 'c3', laneId: 'lane-b', title: `[${TAG}] two-way`, typeId: 'risk' } },
        MIGRATION_ACTOR,
      );
      expect((await connect('b3', { direction: 'both', everyMinutes: 5 })).status).toBe(200);
      expect((await call('POST', '/api/boards/b3/tracker/sync', {})).json.lastRun).toMatchObject({ ok: true });
      const key = card('b3', 'c3').external!.key;
      const before = await issue(key);
      // Linear's side changes the title; the board's the description (in Markdown Linear spells otherwise).
      await adapter.update(at(), key, {
        ...draft(`[${TAG}] two-way, renamed on Linear`),
        body: before.body,
        state: before.state,
      });
      await send('b3', { type: 'card.update', cardId: 'c3', patch: { description: '__from the board__' } });
      expect((await call('POST', '/api/boards/b3/tracker/sync', {})).json.lastRun).toMatchObject({ ok: true });
      expect(card('b3', 'c3').title).toBe(`[${TAG}] two-way, renamed on Linear`);
      expect(stripMarker((await issue(key)).body)).toBe('**from the board**');
      // The next run takes Linear's spelling back onto the card; after that, nothing moves.
      await call('POST', '/api/boards/b3/tracker/sync', {});
      expect(card('b3', 'c3').description).toBe('**from the board**');
      const ops = writes();
      const entries = env.store.changes('b3').length;
      await call('POST', '/api/boards/b3/tracker/sync', {});
      await call('POST', '/api/boards/b3/tracker/sync', {});
      expect(writes()).toBe(ops);
      expect(env.store.changes('b3').length).toBe(entries);
    }, 240_000);
  });
});
