// The sync runner (T2) against the in-memory fake tracker, on a hand-driven clock: runs without a click, the lock on
// synced fields, pushes after board changes, backoff and health, no overlap, and stopping.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Command } from '../../shared/types';
import { ensureOnRoster } from '../auth/roster';
import { makeBoardAdmin } from '../auth/testing';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { type SignedInApp, signedInApp, testUser } from '../testing/auth';
import { type AdapterTarget, type IssueQuery, TrackerError, type TrackerIssue } from './api';
import { FakeTracker } from './fake';
import type { SyncClock } from './sync';

const SECRET = 'fake_secret_123456';
const TARGET = 'acme/web';
const HOST = '127.0.0.1:4020';
const MIN = 60_000;

/** Timers fire only when a test moves the clock, each followed by the runs it started. */
class ManualClock implements SyncClock {
  private t = Date.parse('2026-11-14T10:00:00Z');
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
  pending = () => this.timers.size;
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

let env: SignedInApp;
let fake: FakeTracker;
let clock: ManualClock;
let editor: string;

beforeEach(async () => {
  fake = new FakeTracker({ secret: SECRET });
  clock = new ManualClock();
  env = await signedInApp({ role: 'none', trackers: new Map([['fake', fake]]), trackerSync: { clock } });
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
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const connect = (sync: unknown, over: Record<string, unknown> = {}) =>
  call('PUT', '/api/boards/b1/tracker', env.cookie, {
    provider: 'fake',
    target: TARGET,
    secret: SECRET,
    mapping: { laneId: 'lane-b', statuses: [{ statusId: 'done', state: 'closed', label: null }] },
    sync,
    ...over,
  });
const send = (command: Command, cookie = editor) => call('POST', '/api/boards/b1/commands', cookie, { command });
const cards = () => env.store.get('b1').cards;
const byKey = (key: string) => cards().find((c) => c.external?.key === key);
const health = async () => (await call('GET', '/api/boards/b1/tracker', editor)).json.health;

describe('sync from the tracker (direction "in")', () => {
  test('issues reach the board without a click, at once and then on every interval', async () => {
    fake.seed(TARGET, { title: 'Login breaks', body: 'Steps' });
    fake.seed(TARGET, { title: 'Old', state: 'closed' });
    expect((await connect({ direction: 'in', everyMinutes: 5 })).status).toBe(200);
    await clock.advance(0);
    expect(
      cards()
        .map((c) => c.title)
        .sort(),
    ).toEqual(['Login breaks', 'Old']);
    expect(byKey(`${TARGET}#2`)?.statusId).toBe('done');
    const entry = env.store.changes('b1').at(-1)!;
    expect(entry.actor).toEqual({ kind: 'agent', agentId: 'tracker-fake', initiative: 'self' });
    expect(entry.principal).toBe(env.user.id);

    fake.edit(`${TARGET}#1`, { title: 'Login breaks on Safari' });
    await clock.advance(4 * MIN);
    expect(byKey(`${TARGET}#1`)?.title).toBe('Login breaks');
    await clock.advance(1 * MIN);
    expect(byKey(`${TARGET}#1`)?.title).toBe('Login breaks on Safari');
    // Nothing changed: a run writes nothing.
    const version = env.store.get('b1').version;
    await clock.advance(5 * MIN);
    expect(env.store.get('b1').version).toBe(version);
    expect(await health()).toMatchObject({ lastRun: { ok: true }, failures: 0, running: false });
  });

  test('synced fields are read-only on the board, board-only fields stay editable, and removing the sync frees them', async () => {
    fake.seed(TARGET, { title: 'Synced' });
    await connect({ direction: 'in', everyMinutes: 5 });
    await clock.advance(0);
    const id = byKey(`${TARGET}#1`)!.id;
    for (const command of [
      { type: 'card.update', cardId: id, patch: { title: 'Mine' } },
      { type: 'card.setStatus', cardId: id, statusId: 'done' },
      { type: 'card.setExternal', cardId: id, external: null },
      {
        type: 'batch',
        commands: [
          { type: 'card.setExternal', cardId: id, external: null },
          { type: 'card.update', cardId: id, patch: { title: 'Mine' } },
        ],
      },
    ] as Command[]) {
      const r = await send(command);
      expect([r.status, r.json.error]).toEqual([403, expect.any(String)]);
      expect(r.json.error).toMatch(/synced from Fake tracker/);
    }
    expect((await send({ type: 'card.update', cardId: id, patch: { priority: 1 } })).status).toBe(200);
    expect((await send({ type: 'note.add', cardId: id, text: 'Ours' })).status).toBe(200);
    // A deleted linked card comes back only as the exact undo of its deletion (the store's restore check), never edited.
    const del = await send({ type: 'card.delete', cardId: id });
    expect(del.status).toBe(200);
    const inverse = env.store.changes('b1').at(-1)!.inverse as Extract<Command, { type: 'card.restore' }>;
    const forged = await send({ ...inverse, card: { ...inverse.card, title: 'Mine' } });
    expect(forged.status).toBe(409);
    expect((await send(inverse)).status).toBe(200);

    await connect(null);
    expect((await send({ type: 'card.update', cardId: id, patch: { title: 'Mine' } })).status).toBe(200);
    expect(await health()).toBeNull();
  });

  test('a failure is visible and retried with backoff; never a partial card', async () => {
    fake.seed(TARGET, { title: 'One' });
    fake.failNext('list', new TrackerError('unavailable', 'the tracker is down'));
    fake.failNext('list', new TrackerError('unavailable', 'the tracker is down'));
    await connect({ direction: 'in', everyMinutes: 5 });
    await clock.advance(0);
    let h = await health();
    expect(h).toMatchObject({ lastRun: { ok: false, error: 'the tracker is down' }, failures: 1 });
    expect(Date.parse(h.nextRunAt) - clock.now()).toBe(5 * MIN);
    expect(cards()).toEqual([]);
    await clock.advance(5 * MIN);
    h = await health();
    expect(h.failures).toBe(2);
    expect(Date.parse(h.nextRunAt) - clock.now()).toBe(10 * MIN);
    await clock.advance(10 * MIN);
    h = await health();
    expect(h).toMatchObject({ lastRun: { ok: true }, failures: 0 });
    expect(cards().map((c) => c.title)).toEqual(['One']);
  });

  test('a run stops when the account that saved the connection may no longer edit', async () => {
    await connect({ direction: 'in', everyMinutes: 5 });
    await clock.advance(0);
    await makeBoardAdmin(env.store, 'b1', 'u-erin');
    await env.store.apply('b1', { type: 'board.removeAdmin', userId: env.user.id }, MIGRATION_ACTOR);
    await env.store.apply('b1', { type: 'board.setEditing', editing: 'named' }, MIGRATION_ACTOR);
    fake.seed(TARGET, { title: 'Not coming' });
    await clock.advance(5 * MIN);
    expect((await health()).lastRun).toMatchObject({ ok: false, error: /may no longer edit/ });
    expect(cards()).toEqual([]);
  });
});

describe('sync to the tracker (direction "out")', () => {
  test('cards in the mapped lane are created, board changes pushed soon after, tracker edits overwritten', async () => {
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'Ship it' } },
      MIGRATION_ACTOR,
    );
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c2', laneId: 'lane-a', title: 'Not exported' } },
      MIGRATION_ACTOR,
    );
    await connect({ direction: 'out', everyMinutes: 5 });
    await clock.advance(0);
    expect(fake.all(TARGET).map((i) => i.title)).toEqual(['Ship it']);
    const key = cards().find((c) => c.id === 'c1')!.external!.key;

    // A tracker-side edit is overwritten on the next board change, pushed after the debounce, not before.
    fake.edit(key, { title: 'Changed on the tracker' });
    expect((await send({ type: 'card.update', cardId: 'c1', patch: { title: 'Ship it now' } })).status).toBe(200);
    await clock.advance(1_000);
    expect(fake.get(key)?.title).toBe('Changed on the tracker');
    await clock.advance(2_000);
    expect(fake.get(key)?.title).toBe('Ship it now');
    expect(fake.get(key)?.body).toContain('<!-- smartcards:card b1/c1 -->');
    // The runner's own link write does not trigger it again; an unchanged card is not sent.
    const updates = fake.calls.filter((c) => c.op === 'update').length;
    await clock.advance(5 * MIN);
    expect(fake.calls.filter((c) => c.op === 'update').length).toBe(updates);
    // On the board nothing is locked in this direction.
    expect((await send({ type: 'card.setStatus', cardId: 'c1', statusId: 'done' })).status).toBe(200);
    await clock.advance(3_000);
    expect(fake.get(key)?.state).toBe('closed');
  });

  test('an issue with an unreadable marker is skipped and reported in health; the run goes on', async () => {
    fake.seed(TARGET, { title: 'Planted', body: 'x <!-- smartcards:card %E0%A4%A/c1 -->' });
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'Still exported' } },
      MIGRATION_ACTOR,
    );
    await connect({ direction: 'out', everyMinutes: 5 });
    await clock.advance(0);
    expect((await health()).lastRun).toMatchObject({
      ok: true,
      created: 1,
      skipped: [{ key: `${TARGET}#1`, reason: 'its card marker can not be read' }],
    });
    expect(fake.all(TARGET).map((i) => i.title)).toEqual(['Planted', 'Still exported']);
  });

  test('runs of a board never overlap', async () => {
    let inFlight = 0;
    let most = 0;
    const list = fake.list.bind(fake);
    fake.list = async (at: AdapterTarget, q: IssueQuery): Promise<TrackerIssue[]> => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return list(at, q);
    };
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'One' } },
      MIGRATION_ACTOR,
    );
    await connect({ direction: 'out', everyMinutes: 5 });
    await Promise.all([
      call('POST', '/api/boards/b1/tracker/sync', editor, {}),
      call('POST', '/api/boards/b1/tracker/sync', editor, {}),
      call('POST', '/api/boards/b1/tracker/export', editor, { cardIds: ['c1'] }),
      clock.advance(0),
    ]);
    expect(most).toBe(1);
    expect(fake.all(TARGET)).toHaveLength(1);
  });

  test('the runner stops when the connection is removed or the server closes', async () => {
    await connect({ direction: 'out', everyMinutes: 5 });
    await clock.advance(0);
    expect(clock.pending()).toBe(1);
    expect((await call('DELETE', '/api/boards/b1/tracker', env.cookie)).status).toBe(204);
    expect(clock.pending()).toBe(0);
    await connect({ direction: 'out', everyMinutes: 5 });
    await clock.advance(0);
    await env.trackerSync?.close();
    expect(clock.pending()).toBe(0);
    const calls = fake.calls.length;
    await clock.advance(60 * MIN);
    expect(fake.calls.length).toBe(calls);
  });
});

describe('export never creates an issue twice (the T1 known gap)', () => {
  test('an issue created whose link was lost is found by its marker and adopted', async () => {
    await connect(null);
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'Lost link' } },
      MIGRATION_ACTOR,
    );
    // The card is deleted while its issue is being created: the board write recording the key fails.
    const create = fake.create.bind(fake);
    fake.create = async (at, draft) => {
      const made = await create(at, draft);
      await env.store.apply('b1', { type: 'card.delete', cardId: 'c1' }, MIGRATION_ACTOR);
      return made;
    };
    const first = await call('POST', '/api/boards/b1/tracker/export', editor, { cardIds: ['c1'] });
    expect(first.status).not.toBe(200);
    fake.create = create;
    // The deletion is undone; the next export updates the same issue.
    const deletion = env.store.changes('b1').findLast((e) => e.command.type === 'card.delete')!;
    await env.store.apply('b1', deletion.inverse!, MIGRATION_ACTOR);
    const second = await call('POST', '/api/boards/b1/tracker/export', editor, { cardIds: ['c1'] });
    expect(second.json).toMatchObject({ created: 0, updated: 1 });
    expect(fake.all(TARGET)).toHaveLength(1);
    expect(cards()[0]!.external?.key).toBe(`${TARGET}#1`);
    // An import never shows the marker on a card.
    await call('POST', '/api/boards/b1/tracker/import', editor, { query: { state: 'all' } });
    expect(cards()[0]!.description).toBe('');
  });
});

describe('two-way sync (direction "both")', () => {
  /** Every status of the board on its own state and label: the reversible mapping two-way needs. */
  const fullMapping = (over: Record<string, unknown> = {}) => {
    const statuses = env.store.get('b1').statuses;
    let firstOpen = true;
    let firstClosed = true;
    return {
      laneId: 'lane-b',
      statuses: statuses.map((s) => {
        const closed = s.role === 'done' || s.role === 'dropped';
        const first = closed ? firstClosed : firstOpen;
        if (closed) firstClosed = false;
        else firstOpen = false;
        return { statusId: s.id, state: closed ? 'closed' : 'open', label: first ? null : `status:${s.id}` };
      }),
      people: [{ personId: env.user.id, login: 'tess' }],
      ...over,
    };
  };
  const both = () => connect({ direction: 'both', everyMinutes: 5 }, { mapping: fullMapping() });
  const entries = () => env.store.changes('b1').length;
  const updates = () => fake.calls.filter((c) => c.op === 'update').length;
  const history = async (cardId: string) =>
    JSON.stringify((await call('GET', `/api/boards/b1/cards/${cardId}/history`, editor)).json);

  test('two-way is refused unless the status mapping is reversible', async () => {
    const r = await connect({ direction: 'both' });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/two-way sync needs every status mapped: ".+" has no state/);
    const twice = fullMapping();
    twice.statuses[1] = { ...twice.statuses[1]!, label: null };
    const dup = await connect({ direction: 'both' }, { mapping: twice });
    expect(dup.status).toBe(400);
    expect(dup.json.error).toMatch(/both read as open/);
    expect((await both()).status).toBe(200);
  });

  test('an edit on either side shows up on the other, once, without loops', async () => {
    fake.seed(TARGET, { title: 'From the tracker', body: 'Steps' });
    await env.store.apply(
      'b1',
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'From the board' } },
      MIGRATION_ACTOR,
    );
    await both();
    await clock.advance(0);
    expect(fake.all(TARGET).map((i) => i.title)).toEqual(['From the tracker', 'From the board']);
    expect(
      cards()
        .map((c) => c.title)
        .sort(),
    ).toEqual(['From the board', 'From the tracker']);
    const theirs = byKey(`${TARGET}#1`)!;
    expect(theirs.description).toBe('Steps');

    // Board → tracker, pushed after the debounce; the run's own writes trigger nothing more.
    expect((await send({ type: 'card.update', cardId: theirs.id, patch: { title: 'Board rename' } })).status).toBe(200);
    await clock.advance(3_000);
    expect(fake.get(`${TARGET}#1`)?.title).toBe('Board rename');
    // Tracker → board on the next interval.
    fake.edit(`${TARGET}#2`, { title: 'Tracker rename', state: 'closed' });
    await clock.advance(5 * MIN);
    expect(cards().find((c) => c.id === 'c1')).toMatchObject({ title: 'Tracker rename', statusId: 'done' });
    // Settled: further runs write nothing on either side.
    const [e, u] = [entries(), updates()];
    await clock.advance(15 * MIN);
    expect([entries(), updates()]).toEqual([e, u]);
    expect(cards().every((c) => !c.syncMarks)).toBe(true);
  });

  test('a field changed on both sides: the later change wins, the other is in the history, the card is marked', async () => {
    fake.setTime('2026-01-01T00:00:00Z');
    fake.seed(TARGET, { title: 'Original' });
    await both();
    await clock.advance(0);
    const card = byKey(`${TARGET}#1`)!;
    // The tracker's edit is older than the board's (its clock is in January): the board wins.
    fake.edit(`${TARGET}#1`, { title: 'Theirs' });
    await env.store.apply('b1', { type: 'card.update', cardId: card.id, patch: { title: 'Ours' } }, MIGRATION_ACTOR);
    await call('POST', '/api/boards/b1/tracker/sync', editor, {});
    expect(fake.get(`${TARGET}#1`)?.title).toBe('Ours');
    expect(cards()[0]).toMatchObject({ title: 'Ours', syncMarks: [{ kind: 'conflict', field: 'title' }] });
    expect(await history(card.id)).toContain(
      "Sync conflict on title: the board's later change was kept; Fake tracker's “Theirs” was overwritten",
    );
    // Opening the history clears the mark (the editor sends it); a later tracker edit wins on its own.
    expect((await send({ type: 'card.syncMarks', cardId: card.id, marks: null })).status).toBe(200);
    fake.setTime('2030-01-01T00:00:00Z');
    fake.edit(`${TARGET}#1`, { title: 'Theirs again' });
    await env.store.apply(
      'b1',
      { type: 'card.update', cardId: card.id, patch: { title: 'Ours again' } },
      MIGRATION_ACTOR,
    );
    await call('POST', '/api/boards/b1/tracker/sync', editor, {});
    expect(cards()[0]!.title).toBe('Theirs again');
    expect(await history(card.id)).toContain(
      "Fake tracker's later change was kept; the board's “Ours again” was overwritten",
    );
  });

  test('an unmappable change is flagged on the card and in health, never dropped silently, and flagged once', async () => {
    const labelled = fullMapping();
    labelled.statuses = labelled.statuses.map((r) => ({ ...r, label: `status:${r.statusId}` }));
    fake.seed(TARGET, { title: 'Odd', labels: ['status:not-started'] });
    expect((await connect({ direction: 'both', everyMinutes: 5 }, { mapping: labelled })).status).toBe(200);
    await clock.advance(0);
    const card = byKey(`${TARGET}#1`)!;
    expect(card.statusId).toBe('not-started');
    // A label no row knows, and someone with no person.
    fake.edit(`${TARGET}#1`, { labels: ['wontfix'], assignees: ['stranger'] });
    await call('POST', '/api/boards/b1/tracker/sync', editor, {});
    const after = cards()[0]!;
    expect(after.statusId).toBe('not-started');
    expect(after.syncMarks?.map((m) => `${m.kind}:${m.field}`).sort()).toEqual(['unmapped:owner', 'unmapped:status']);
    const skipped = JSON.stringify((await health()).lastRun.skipped);
    expect(skipped).toContain('no person is mapped to');
    expect(skipped).toContain('which no status maps to');
    expect(await history(card.id)).toContain('Not synced: status: issue #1 is open with labels wontfix');
    const e = entries();
    await call('POST', '/api/boards/b1/tracker/sync', editor, {});
    expect(entries()).toBe(e);
  });
});
