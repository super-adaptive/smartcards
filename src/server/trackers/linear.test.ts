// Linear as a tracker provider (#53): the adapter against a fake GraphQL endpoint (FakeLinear), then the whole service
// through REST: import, export, one-way and two-way sync, and its errors. Never the real Linear API.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Command } from '../../shared/types';
import { ensureOnRoster } from '../auth/roster';
import { makeBoardAdmin } from '../auth/testing';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { type SignedInApp, signedInApp, testUser } from '../testing/auth';
import { type AdapterTarget, TrackerError } from './api';
import { FakeLinear } from './fakeLinear';
import { LinearAdapter } from './linear';
import type { SyncClock } from './sync';

const KEY = 'lin_api_fake_0123456789';
const HOST = '127.0.0.1:4020';
const MIN = 60_000;

let linear: FakeLinear;
beforeEach(() => {
  linear = new FakeLinear({ apiKey: KEY });
  linear.addTeam('MEM', ['Roadmap']);
  linear.addUser('tess@example.test');
});

describe('LinearAdapter', () => {
  const adapter = () => new LinearAdapter({ apiUrl: 'https://linear.test/graphql', fetch: linear.fetch });
  const at = (target = 'MEM', secret = KEY): AdapterTarget => ({ target, secret });

  test("a target is a team key, optionally with a project; keys are the team's identifiers", () => {
    const a = adapter();
    expect(a.checkTarget('MEM')).toBeNull();
    expect(a.checkTarget('MEM/Roadmap 2027')).toBeNull();
    for (const bad of ['', 'acme/web/x', 'M EM', 'MEM/', 'MEM/ Roadmap', 'TOOLONGTEAMKEY']) {
      expect(a.checkTarget(bad)).toMatch(/team key/);
    }
    expect(a.owns('MEM', 'MEM-12')).toBe(true);
    expect(a.owns('MEM/Roadmap', 'MEM-12')).toBe(true);
    expect(a.owns('MEM', 'ENG-12')).toBe(false);
    expect(a.owns('MEM', 'MEM-x')).toBe(false);
  });

  test("lists the team's workflow states with their roles, in Linear's order: by type, then position", async () => {
    // The fake sends them unordered, with "In Review" at position 1002 past the closed states, as a real team did.
    expect(await adapter().states(at())).toEqual([
      { name: 'Backlog', role: 'open' },
      { name: 'Todo', role: 'open' },
      { name: 'In Progress', role: 'open' },
      { name: 'In Review', role: 'open' },
      { name: 'Done', role: 'closed' },
      { name: 'Canceled', role: 'closed' },
      { name: 'Duplicate', role: 'closed' },
    ]);
  });

  test('a Duplicate issue is closed: listed by the closed filter, never by the open one', async () => {
    linear.seed('MEM', { title: 'Open one', state: 'Todo' });
    linear.seed('MEM', { title: 'Same as another', state: 'Duplicate' });
    const a = adapter();
    expect((await a.list(at(), { state: 'open' })).map((i) => i.title)).toEqual(['Open one']);
    expect(await a.list(at(), { state: 'closed' })).toEqual([
      expect.objectContaining({ title: 'Same as another', state: 'Duplicate', stateRole: 'closed' }),
    ]);
  });

  test('an API key sent as a Bearer token is refused by Linear, so the adapter sends it bare', async () => {
    const res = await linear.fetch('https://linear.test/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ query: 'query SaTeam($key: String!) { x }', variables: { key: 'MEM' } }),
    });
    expect(res.status).toBe(400);
    expect(await adapter().states(at())).toHaveLength(7);
  });

  test('lists issues page by page with their fields, by role and labels, and only the project when one is set', async () => {
    for (let i = 1; i <= 60; i++) linear.seed('MEM', { title: `Issue ${i}` });
    linear.seed(
      'MEM',
      { title: 'Shipped', state: 'Done', labels: ['Bug'], assignees: ['tess@example.test'] },
      'Roadmap',
    );
    const a = adapter();
    const open = await a.list(at(), { state: 'open' });
    expect(open).toHaveLength(60);
    // Newest first, as Linear answers.
    expect(open[0]).toEqual({
      key: 'MEM-60',
      url: 'https://linear.example/issue/MEM-60',
      version: expect.stringMatching(/^2026-11-14T/),
      title: 'Issue 60',
      body: '',
      state: 'Backlog',
      stateRole: 'open',
      labels: [],
      assignees: [],
    });
    expect((await a.list(at(), { state: 'all', limit: 55 })).length).toBe(55);
    expect(await a.list(at(), { state: 'closed', labels: ['bug'] })).toEqual([
      expect.objectContaining({ key: 'MEM-61', state: 'Done', stateRole: 'closed', assignees: ['tess@example.test'] }),
    ]);
    expect((await a.list(at('MEM/roadmap'), { state: 'all' })).map((i) => i.key)).toEqual(['MEM-61']);
    expect(linear.operations.filter((o) => o === 'SaIssues').length).toBeGreaterThan(2);
  });

  test('creates in the team and project with the state, labels (made when missing) and assignee by e-mail', async () => {
    const a = adapter();
    const made = await a.create(at('MEM/Roadmap'), {
      title: 'Ship it',
      body: 'Body',
      state: 'in progress',
      labels: ['Feature'],
      managedLabels: ['Feature'],
      assignees: ['TESS@example.test'],
    });
    expect(made).toMatchObject({
      key: 'MEM-1',
      state: 'In Progress',
      labels: ['Feature'],
      assignees: ['tess@example.test'],
    });
    expect(linear.projectOf('MEM-1')).toBe('Roadmap');
    expect(linear.operations).toContain('SaLabelCreate');
  });

  test('updates keep unmanaged labels; a role word keeps a state of that role or takes the first of it', async () => {
    linear.seed('MEM', { title: 'Old', state: 'In Review', labels: ['customer', 'Bug'] });
    const a = adapter();
    const draft = { title: 'New', body: '', labels: ['Feature'], managedLabels: ['Bug', 'Feature'] };
    expect(await a.update(at(), 'MEM-1', { ...draft, state: 'open' })).toMatchObject({
      title: 'New',
      state: 'In Review',
      labels: ['customer', 'Feature'],
    });
    expect((await a.update(at(), 'MEM-1', { ...draft, state: 'closed' })).state).toBe('Done');
    expect((await a.update(at(), 'MEM-1', { ...draft, state: 'open', assignees: [] })).state).toBe('Todo');
    await expect(a.update(at(), 'MEM-1', { ...draft, state: 'Merged' })).rejects.toMatchObject({ kind: 'invalid' });
    await expect(a.update(at(), 'ENG-1', { ...draft, state: 'open' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(a.update(at(), 'MEM-99', { ...draft, state: 'open' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  test('errors are TrackerError kinds, never with the key or a response body', async () => {
    const a = adapter();
    const failing = async (go: () => Promise<unknown>) => {
      try {
        await go();
      } catch (e) {
        expect(e).toBeInstanceOf(TrackerError);
        expect((e as Error).message).not.toContain(KEY);
        expect((e as Error).message).not.toContain('wrong-key');
        expect((e as Error).message).not.toMatch(/Authentication required|Rate limit exceeded|upstream|Entity/);
        return (e as TrackerError).kind;
      }
      throw new Error('expected a failure');
    };
    expect(await failing(() => a.list(at('MEM', 'wrong-key'), {}))).toBe('auth');
    expect(await failing(() => a.list(at('NOPE'), {}))).toBe('not_found');
    expect(await failing(() => a.list(at('MEM/Elsewhere'), {}))).toBe('not_found');
    linear.failNext('rate_limited');
    expect(await failing(() => a.list(at(), {}))).toBe('rate_limited');
    linear.failNext('unavailable');
    expect(await failing(() => a.list(at(), {}))).toBe('unavailable');
    const down = new LinearAdapter({
      fetch: (async () => {
        throw new Error(`connect failed ${KEY}`);
      }) as unknown as typeof fetch,
    });
    expect(await failing(() => down.states(at()))).toBe('unavailable');
  });

  test('sends the API key as Linear expects, to the configured URL only, and reads the team once per run', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const a = new LinearAdapter({
      apiUrl: 'https://linear.test/graphql',
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, auth: new Headers(init.headers).get('authorization') });
        return linear.fetch(url, init);
      }) as unknown as typeof fetch,
    });
    const run = at();
    await a.list(run, {});
    await a.list(run, {});
    expect(new Set(seen.map((s) => s.url))).toEqual(new Set(['https://linear.test/graphql']));
    expect(seen[0]!.auth).toBe(KEY);
    expect(linear.operations.filter((o) => o === 'SaTeam')).toHaveLength(1);
  });
});

/** Timers fire only when a test moves the clock, each followed by the runs it started. */
class ManualClock implements SyncClock {
  private t = Date.parse('2026-11-16T10:00:00Z');
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  idle: () => Promise<void> = async () => {};
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers.delete(h as number);
  };
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = Math.max(this.t, due[1].at);
      due[1].fn();
      await this.idle();
    }
    this.t = end;
  }
}

describe('a board connected to a Linear team', () => {
  let env: SignedInApp;
  let clock: ManualClock;
  let editor: string;

  beforeEach(async () => {
    clock = new ManualClock();
    env = await signedInApp({
      role: 'none',
      trackers: new Map([['linear', new LinearAdapter({ fetch: linear.fetch })]]),
      trackerSync: { clock },
    });
    clock.idle = () => (env.trackerSync as NonNullable<SignedInApp['trackerSync']>).idle();
    for (const id of ['lane-a', 'lane-b']) {
      if (!env.store.boardMeta('b1')) await env.store.create('b1', 'Board one');
      await env.store.apply('b1', { type: 'lane.create', lane: { id, title: id } }, MIGRATION_ACTOR);
    }
    await makeBoardAdmin(env.store, 'b1', env.user.id);
    await ensureOnRoster(env.store, 'b1', env.user);
    editor = await env.signIn(testUser('u-erin'));
  });
  afterEach(async () => {
    await env.close();
  });

  async function call(method: string, path: string, cookie: string, body?: unknown) {
    const res = await env.app.request(`http://${HOST}${path}`, {
      method,
      headers: { host: HOST, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  }
  /** Every status on a workflow state of its own: a mapping that runs both ways. */
  const STATUSES = [
    { statusId: 'not-started', state: 'Todo' },
    { statusId: 'in-progress', state: 'In Progress' },
    { statusId: 'blocked', state: 'Backlog' },
    { statusId: 'needs-decision', state: 'In Review' },
    { statusId: 'done', state: 'Done' },
  ];
  const connect = (over: Record<string, unknown> = {}) =>
    call('PUT', '/api/boards/b1/tracker', env.cookie, {
      provider: 'linear',
      target: 'MEM',
      secret: KEY,
      mapping: {
        laneId: 'lane-b',
        statuses: STATUSES,
        people: [{ personId: env.user.id, login: 'tess@example.test' }],
      },
      ...over,
    });
  const cards = () => env.store.get('b1').cards;
  const byKey = (key: string) => cards().find((c) => c.external?.key === key);
  const send = (command: Command, cookie = editor) => call('POST', '/api/boards/b1/commands', cookie, { command });

  test("the board admin reads the team's workflow states, with the saved key or a new one; others may not", async () => {
    const states = await call('POST', '/api/boards/b1/tracker/states', env.cookie, {
      provider: 'linear',
      target: 'MEM',
      secret: KEY,
    });
    expect(states.status).toBe(200);
    expect(states.json.map((s: { name: string }) => s.name)).toEqual([
      'Backlog',
      'Todo',
      'In Progress',
      'In Review',
      'Done',
      'Canceled',
      'Duplicate',
    ]);
    expect(states.text).not.toContain(KEY);
    // Without a key and before any connection: refused.
    expect(
      (await call('POST', '/api/boards/b1/tracker/states', env.cookie, { provider: 'linear', target: 'MEM' })).status,
    ).toBe(400);
    expect((await connect()).status).toBe(200);
    // The saved key, for the same team only.
    expect(
      (await call('POST', '/api/boards/b1/tracker/states', env.cookie, { provider: 'linear', target: 'MEM' })).status,
    ).toBe(200);
    expect(
      (await call('POST', '/api/boards/b1/tracker/states', env.cookie, { provider: 'linear', target: 'ENG' })).status,
    ).toBe(400);
    expect(
      (await call('POST', '/api/boards/b1/tracker/states', editor, { provider: 'linear', target: 'MEM' })).status,
    ).toBe(403);
  });

  test("a status row must name one of the team's states; the answer names them", async () => {
    const r = await connect({ mapping: { statuses: [{ statusId: 'done', state: 'Shipped' }] } });
    expect(r.status).toBe(400);
    expect(r.json.error).toContain('"Shipped" is not a state of MEM: "Backlog", "Todo", "In Progress"');
    // Spelled without regard to case, stored as Linear spells it.
    const ok = await connect({ mapping: { statuses: [{ statusId: 'done', state: 'done' }] } });
    expect(ok.status).toBe(200);
    expect(ok.json.mapping.statuses).toEqual([{ statusId: 'done', state: 'Done', label: null }]);
  });

  test('import makes cards with the issue link, key MEM-n and status by workflow state; a re-run never duplicates', async () => {
    linear.seed('MEM', { title: 'Login breaks', body: 'Steps', state: 'In Progress' });
    linear.seed('MEM', { title: 'Shipped', state: 'Done', assignees: ['tess@example.test'] });
    linear.seed('MEM', { title: 'Dropped', state: 'Canceled' });
    expect((await connect()).status).toBe(200);
    const first = await call('POST', '/api/boards/b1/tracker/import', editor, { query: { state: 'all' } });
    expect(first.json).toMatchObject({ created: 3, updated: 0, unchanged: 0 });
    expect(byKey('MEM-1')).toMatchObject({
      title: 'Login breaks',
      description: 'Steps',
      statusId: 'in-progress',
      laneId: 'lane-b',
      external: { provider: 'linear', key: 'MEM-1', url: 'https://linear.example/issue/MEM-1' },
    });
    expect(byKey('MEM-2')).toMatchObject({ statusId: 'done', owner: { kind: 'person', id: env.user.id } });
    // Canceled has no row: its role (closed) reads as done.
    expect(byKey('MEM-3')?.statusId).toBe('done');
    const again = await call('POST', '/api/boards/b1/tracker/import', editor, { query: { state: 'all' } });
    expect(again.json).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
    linear.tracker.edit('MEM-1', { state: 'In Review' });
    const moved = await call('POST', '/api/boards/b1/tracker/import', editor, { query: { state: 'open' } });
    expect(moved.json).toMatchObject({ created: 0, updated: 1, unchanged: 0 });
    expect(byKey('MEM-1')?.statusId).toBe('needs-decision');
    expect(cards()).toHaveLength(3);
    expect(env.store.changes('b1').at(-1)!.actor).toMatchObject({ kind: 'agent', agentId: 'tracker-linear' });
  });

  test('export creates issues in the team and project, and adopts an issue whose link was lost by its marker', async () => {
    expect((await connect({ target: 'MEM/Roadmap' })).status).toBe(200);
    await send({
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-a', title: 'Ship it', statusId: 'in-progress' },
    });
    const out = await call('POST', '/api/boards/b1/tracker/export', editor, { cardIds: ['c1'] });
    expect(out.json).toMatchObject({ created: 1, updated: 0 });
    const issue = linear.tracker.get('MEM-1');
    expect(issue).toMatchObject({ title: 'Ship it', state: 'In Progress', assignees: [] });
    expect(issue?.body).toContain('<!-- smartcards:card b1/c1 -->');
    expect(linear.projectOf('MEM-1')).toBe('Roadmap');
    expect(cards()[0]!.external).toMatchObject({ provider: 'linear', key: 'MEM-1' });

    // The link is lost (as if the board write after the create failed): the next export adopts the issue.
    await send({ type: 'card.setExternal', cardId: 'c1', external: null }, env.cookie);
    await send({ type: 'card.update', cardId: 'c1', patch: { title: 'Ship it now' } });
    const again = await call('POST', '/api/boards/b1/tracker/export', editor, { cardIds: ['c1'] });
    expect(again.json).toMatchObject({ created: 0, updated: 1 });
    expect(linear.tracker.all('MEM')).toHaveLength(1);
    expect(linear.tracker.get('MEM-1')?.title).toBe('Ship it now');
    expect(cards()[0]!.external?.key).toBe('MEM-1');
  });

  test("one-way sync in: the team's issues arrive by themselves and their fields are read-only on the board", async () => {
    linear.seed('MEM', { title: 'From Linear', state: 'Todo' });
    expect((await connect({ sync: { direction: 'in', everyMinutes: 5 } })).status).toBe(200);
    await clock.advance(0);
    const card = byKey('MEM-1')!;
    expect(card).toMatchObject({ title: 'From Linear', statusId: 'not-started' });
    expect((await send({ type: 'card.update', cardId: card.id, patch: { title: 'Mine' } })).status).toBe(403);
    linear.tracker.edit('MEM-1', { title: 'Renamed on Linear', state: 'Done' });
    await clock.advance(5 * MIN);
    expect(byKey('MEM-1')).toMatchObject({ title: 'Renamed on Linear', statusId: 'done' });
  });

  test('one-way sync out: board changes are pushed to the issue', async () => {
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'From the board' } },
      MIGRATION_ACTOR,
    );
    expect((await connect({ sync: { direction: 'out', everyMinutes: 5 } })).status).toBe(200);
    await clock.advance(0);
    expect(linear.tracker.get('MEM-1')).toMatchObject({ title: 'From the board', state: 'Todo' });
    expect((await send({ type: 'card.setStatus', cardId: 'c1', statusId: 'done' })).status).toBe(200);
    await clock.advance(3_000);
    expect(linear.tracker.get('MEM-1')?.state).toBe('Done');
    // Settled: nothing more is sent.
    const updates = linear.operations.filter((o) => o === 'SaUpdate').length;
    await clock.advance(15 * MIN);
    expect(linear.operations.filter((o) => o === 'SaUpdate').length).toBe(updates);
  });

  test('one-way sync out pushes a card once though Linear rewrites its Markdown description', async () => {
    await env.store.apply(
      'b1',
      {
        type: 'card.create',
        card: { id: 'c1', laneId: 'lane-b', title: 'Styled', description: '- one\n- two\n\n__bold__ text' },
      },
      MIGRATION_ACTOR,
    );
    expect((await connect({ sync: { direction: 'out', everyMinutes: 5 } })).status).toBe(200);
    await clock.advance(0);
    // Linear keeps its own spelling of the Markdown; the card keeps the board's.
    expect(linear.tracker.get('MEM-1')?.body).toMatch(/^\* one\n\* two\n\n\*\*bold\*\* text/);
    expect(cards()[0]!.description).toBe('- one\n- two\n\n__bold__ text');
    const writes = () => linear.operations.filter((o) => o === 'SaUpdate' || o === 'SaCreate').length;
    const ops = writes();
    const entries = env.store.changes('b1').length;
    await clock.advance(15 * MIN);
    expect(writes()).toBe(ops);
    expect(env.store.changes('b1').length).toBe(entries);
    // A real board change is still pushed, once.
    expect((await send({ type: 'card.update', cardId: 'c1', patch: { description: '__bolder__' } })).status).toBe(200);
    await clock.advance(3_000);
    expect(linear.tracker.get('MEM-1')?.body).toMatch(/^\*\*bolder\*\*/);
    const after = writes();
    await clock.advance(15 * MIN);
    expect(writes()).toBe(after);
  });

  test('two-way sync needs a reversible state mapping, then keeps both sides in step', async () => {
    const shared = STATUSES.map((r) => (r.statusId === 'blocked' ? { ...r, state: 'todo' } : r));
    const refused = await connect({ mapping: { statuses: shared }, sync: { direction: 'both', everyMinutes: 5 } });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toMatch(/"Not started" and "Blocked" both read as Todo/);
    const partial = await connect({ mapping: { statuses: STATUSES.slice(1) }, sync: { direction: 'both' } });
    expect(partial.json.error).toMatch(/"Not started" has no state/);

    linear.seed('MEM', { title: 'From Linear', state: 'In Progress' });
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'From the board', statusId: 'blocked' } },
      MIGRATION_ACTOR,
    );
    expect((await connect({ sync: { direction: 'both', everyMinutes: 5 } })).status).toBe(200);
    await clock.advance(0);
    expect(linear.tracker.get('MEM-2')).toMatchObject({ title: 'From the board', state: 'Backlog' });
    expect(byKey('MEM-1')).toMatchObject({ title: 'From Linear', statusId: 'in-progress' });

    expect((await send({ type: 'card.setStatus', cardId: 'c1', statusId: 'needs-decision' })).status).toBe(200);
    await clock.advance(3_000);
    expect(linear.tracker.get('MEM-2')?.state).toBe('In Review');
    linear.tracker.edit('MEM-1', { state: 'Done', title: 'Done on Linear' });
    await clock.advance(5 * MIN);
    expect(byKey('MEM-1')).toMatchObject({ title: 'Done on Linear', statusId: 'done' });
    const ops = linear.operations.filter((o) => o === 'SaUpdate' || o === 'SaCreate').length;
    const entries = env.store.changes('b1').length;
    await clock.advance(15 * MIN);
    expect(linear.operations.filter((o) => o === 'SaUpdate' || o === 'SaCreate').length).toBe(ops);
    expect(env.store.changes('b1').length).toBe(entries);
  });

  test('a bad key, an unknown team and a rate limit fail the run with our message, never the key', async () => {
    linear.seed('MEM', { title: 'One' });
    expect((await connect()).status).toBe(200);
    linear.failNext('rate_limited');
    const limited = await call('POST', '/api/boards/b1/tracker/import', editor, {});
    expect(limited.status).toBe(502);
    expect(limited.json.error).toBe('Linear rate limit reached; try again later');
    const bad = await connect({ secret: 'lin_api_wrong' });
    expect(bad.status).toBe(502);
    expect(bad.json.error).toBe('Linear refused the API key');
    const unknown = await connect({ target: 'NOPE' });
    expect(unknown.status).toBe(502);
    expect(unknown.json.error).toBe('team NOPE not found on Linear');
    for (const r of [limited, bad, unknown]) {
      expect(r.text).not.toContain(KEY);
      expect(r.text).not.toContain('lin_api_wrong');
    }
  });
});
