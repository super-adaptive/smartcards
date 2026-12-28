// Import and export over REST against the in-memory fake tracker: idempotence, mapping, roles, partial failure, and
// the secret never leaving the server.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { User } from '../../shared/accounts';
import type { Command } from '../../shared/types';
import { ensureOnRoster } from '../auth/roster';
import { makeBoardAdmin } from '../auth/testing';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { type SignedInApp, signedInApp, testUser } from '../testing/auth';
import { TrackerError } from './api';
import { FakeTracker } from './fake';
import { trackerAgent } from './service';

const SECRET = 'fake_secret_123456';
const TARGET = 'acme/web';
const HOST = '127.0.0.1:4020';

let env: SignedInApp;
let fake: FakeTracker;
let as: { admin: string; editor: string; viewer: string };

const MAPPING = {
  laneId: 'lane-b',
  statuses: [
    { statusId: 'in-progress', state: 'open', label: 'status:doing' },
    { statusId: 'not-started', state: 'open', label: null },
    { statusId: 'done', state: 'closed', label: null },
  ],
  types: [{ typeId: 'risk', label: 'risk' }],
  people: [{ personId: 'u-tester', login: 'tess' }],
};

beforeEach(async () => {
  fake = new FakeTracker({ secret: SECRET });
  env = await signedInApp({ role: 'none', trackers: new Map([['fake', fake]]) });
  const { store } = env;
  await store.create('b1', 'Board one');
  for (const id of ['lane-a', 'lane-b']) {
    await store.apply('b1', { type: 'lane.create', lane: { id, title: id } }, MIGRATION_ACTOR);
  }
  await makeBoardAdmin(store, 'b1', env.user.id);
  // On the roster, as opening the board would do: the people mapping names board people only.
  await ensureOnRoster(store, 'b1', env.user);
  const viewer: User = testUser('u-vic', { kind: 'viewer' });
  as = {
    admin: env.cookie,
    editor: await env.signIn(testUser('u-erin')),
    viewer: await env.signIn(viewer),
  };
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
const connect = (cookie = as.admin, over: Record<string, unknown> = {}) =>
  call('PUT', '/api/boards/b1/tracker', cookie, {
    provider: 'fake',
    target: TARGET,
    mapping: MAPPING,
    secret: SECRET,
    ...over,
  });
const importIssues = (cookie = as.editor, body: unknown = { query: { state: 'all' } }) =>
  call('POST', '/api/boards/b1/tracker/import', cookie, body);
const exportCards = (body: unknown, cookie = as.editor) => call('POST', '/api/boards/b1/tracker/export', cookie, body);
const cards = () => env.store.get('b1').cards;
const byKey = (key: string) => cards().find((c) => c.external?.key === key);
const command = (cmd: Command) => env.store.apply('b1', cmd, MIGRATION_ACTOR);
const asRun = (cmd: Command) =>
  env.store.apply('b1', cmd, trackerAgent('fake', env.user.id), { trackerRun: true, principal: env.user.id });
const sendCommand = (cmd: Command, cookie = as.editor, undo = false) =>
  call('POST', '/api/boards/b1/commands', cookie, { command: cmd, ...(undo ? { undo: true } : {}) });
const link = (n: number, target = TARGET) => ({
  provider: 'fake',
  key: `${target}#${n}`,
  url: `https://tracker.example/${target}/issues/${n}`,
  importedVersion: null,
  exportedVersion: null,
  syncedAt: '2026-11-14T09:00:00.000Z',
});

describe("security review: links are the server runs' own", () => {
  beforeEach(async () => {
    await connect();
    await command({ type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'Mine' } });
  });

  test('an editor (or an admin) may not point a card at an issue, so export can not be aimed at it', async () => {
    fake.seed(TARGET, { title: "Someone else's issue" });
    for (const cookie of [as.editor, as.admin]) {
      const res = await sendCommand({ type: 'card.setExternal', cardId: 'c1', external: link(1) }, cookie);
      expect(res.status).toBe(403);
      expect(res.json.error).toMatch(/set only by an import or export/);
    }
    const batch = await sendCommand({
      type: 'batch',
      commands: [{ type: 'card.setExternal', cardId: 'c1', external: link(1) }],
    });
    expect(batch.status).toBe(403);
    // An agent can't pass for the tracker's agent either.
    const token = await env.tokenFor('u-erin');
    const agent = await env.app.request(`http://${HOST}/api/boards/b1/commands`, {
      method: 'POST',
      headers: { host: HOST, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        command: { type: 'card.setExternal', cardId: 'c1', external: link(1) },
        actor: { kind: 'agent', agentId: 'tracker-fake', initiative: 'self' },
      }),
    });
    expect(agent.status).toBe(403);
    await exportCards({ cardIds: ['c1'] });
    expect(fake.get(`${TARGET}#1`)?.title).toBe("Someone else's issue");
    expect(fake.calls.filter((c) => c.op === 'update')).toEqual([]);
  });

  test('an editor may clear a link, and undo and redo of a run still work', async () => {
    fake.seed(TARGET, { title: 'One' });
    await importIssues();
    const card = byKey(`${TARGET}#1`)!;
    fake.edit(`${TARGET}#1`, { title: 'One, renamed' });
    await importIssues();
    const rerun = env.store.changes('b1').at(-1)!;
    // Undo the re-import: the link goes back to the version the first import recorded.
    expect((await sendCommand(rerun.inverse!, as.editor, true)).status).toBe(200);
    expect(byKey(`${TARGET}#1`)?.title).toBe('One');
    // Redo it.
    expect((await sendCommand(rerun.command, as.editor, true)).status).toBe(200);
    expect(byKey(`${TARGET}#1`)?.title).toBe('One, renamed');
    const cleared = await sendCommand({ type: 'card.setExternal', cardId: card.id, external: null });
    expect(cleared.status).toBe(200);
    expect(cards().find((c) => c.id === card.id)?.external).toBeUndefined();
  });
});

describe('the connection', () => {
  test('a board admin saves it; it never comes back with its secret', async () => {
    const saved = await connect();
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ boardId: 'b1', provider: 'fake', target: TARGET, hasSecret: true });
    expect(saved.text).not.toContain(SECRET);
    for (const cookie of [as.editor, as.viewer]) {
      const read = await call('GET', '/api/boards/b1/tracker', cookie);
      expect(read.status).toBe(200);
      expect(read.json.connection.mapping.laneId).toBe('lane-b');
      expect(read.text).not.toContain(SECRET);
    }
    const lines = await env.store.accounts.listOrgLog();
    expect(lines.at(-1)?.event).toEqual({
      type: 'tracker.set',
      boardId: 'b1',
      provider: 'fake',
      target: TARGET,
      secret: 'set',
    });
    expect(JSON.stringify(lines)).not.toContain(SECRET);
  });

  test('an editor may not save or remove it', async () => {
    expect((await connect(as.editor)).status).toBe(403);
    await connect();
    expect((await call('DELETE', '/api/boards/b1/tracker', as.editor)).status).toBe(403);
    expect((await call('DELETE', '/api/boards/b1/tracker', as.admin)).status).toBe(204);
    expect((await call('GET', '/api/boards/b1/tracker', as.editor)).json).toEqual({ connection: null, health: null });
  });

  test('a new connection needs a secret; a later save without one keeps it', async () => {
    expect((await connect(as.admin, { secret: undefined })).json.error).toMatch(/needs a secret/);
    await connect();
    const kept = await connect(as.admin, { secret: '', mapping: { ...MAPPING, laneId: 'lane-a' } });
    expect(kept.status).toBe(200);
    expect((await env.store.accounts.getTrackerConnection('b1'))?.secret).toBe(SECRET);
    expect((await env.store.accounts.listOrgLog()).at(-1)?.event).toMatchObject({ secret: 'kept' });
  });

  test('a new target needs a new secret: a stored token is never pointed at another repository (security review)', async () => {
    await connect();
    const moved = await connect(as.admin, { target: 'acme/other', secret: undefined });
    expect(moved.status).toBe(400);
    expect(moved.json.error).toBe('a new repository needs its secret again (a token for the tracker)');
    expect((await env.store.accounts.getTrackerConnection('b1'))?.target).toBe(TARGET);
    const blank = await connect(as.admin, { target: 'acme/other', secret: '  ' });
    expect(blank.status).toBe(400);
    const given = await connect(as.admin, { target: 'acme/other', secret: 'another_token' });
    expect(given.status).toBe(200);
    expect((await env.store.accounts.getTrackerConnection('b1'))?.secret).toBe('another_token');
  });

  test('an unknown provider, a bad target or a bad mapping is refused', async () => {
    expect((await connect(as.admin, { provider: 'jira' })).json.error).toMatch(/no tracker "jira"/);
    expect((await connect(as.admin, { target: 'not a repo' })).json.error).toMatch(/owner\/repo/);
    expect((await connect(as.admin, { mapping: { statuses: [{ statusId: 'x', state: 'merged' }] } })).status).toBe(400);
  });

  test('without a connection a run is a conflict', async () => {
    expect((await importIssues()).status).toBe(409);
  });
});

describe('import', () => {
  beforeEach(async () => {
    await connect();
    fake.seed(TARGET, { title: 'Login breaks', body: 'Steps', labels: ['status:doing', 'risk'], assignees: ['tess'] });
    fake.seed(TARGET, { title: 'Old', state: 'closed' });
  });

  test('issues become cards in one change by the tracker agent, mapped', async () => {
    const res = await importIssues();
    expect(res.json).toMatchObject({ created: 2, updated: 0, unchanged: 0 });
    const [a, b] = [byKey(`${TARGET}#1`)!, byKey(`${TARGET}#2`)!];
    expect(a).toMatchObject({
      title: 'Login breaks',
      description: 'Steps',
      statusId: 'in-progress',
      typeId: 'risk',
      laneId: 'lane-b',
      owner: { kind: 'person', id: 'u-tester' },
    });
    expect(a.external).toMatchObject({ provider: 'fake', importedVersion: expect.any(String), exportedVersion: null });
    expect(b).toMatchObject({ title: 'Old', statusId: 'done' });
    const entry = env.store.changes('b1').at(-1)!;
    expect(entry.seq).toBe(res.json.seq);
    expect(entry.actor).toEqual({
      kind: 'agent',
      agentId: 'tracker-fake',
      initiative: 'request',
      onBehalfOf: 'u-erin',
    });
    expect(entry.principal).toBe('u-erin');
    expect(entry.command.type).toBe('batch');
  });

  test('importing twice gives the same cards, with changes applied, and no duplicates', async () => {
    await importIssues();
    const before = env.store.get('b1').version;
    const again = await importIssues();
    expect(again.json).toMatchObject({ created: 0, updated: 0, unchanged: 2, seq: null });
    expect(env.store.get('b1').version).toBe(before);

    // A card moved on the board keeps its place; the issue's edits come in.
    const card = byKey(`${TARGET}#1`)!;
    await command({ type: 'card.move', cardId: card.id, laneId: 'lane-a', zoneId: null, x: 500, y: 40 });
    fake.edit(`${TARGET}#1`, { title: 'Login breaks on Safari', state: 'closed' });
    const third = await importIssues();
    expect(third.json).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
    expect(cards()).toHaveLength(2);
    expect(byKey(`${TARGET}#1`)).toMatchObject({
      id: card.id,
      title: 'Login breaks on Safari',
      statusId: 'done',
      laneId: 'lane-a',
      x: 500,
    });
  });

  test('a query narrows what is imported, and a lane may be named', async () => {
    const res = await importIssues(as.editor, { query: { labels: ['risk'] }, laneId: 'lane-a' });
    expect(res.json.created).toBe(1);
    expect(byKey(`${TARGET}#1`)?.laneId).toBe('lane-a');
    expect((await importIssues(as.editor, { query: { state: 'merged' } })).status).toBe(400);
  });

  test('a viewer may not import; the import undoes as one step', async () => {
    expect((await importIssues(as.viewer)).status).toBe(403);
    await importIssues();
    const entry = env.store.changes('b1').at(-1)!;
    await env.store.apply('b1', entry.inverse!, MIGRATION_ACTOR, { undo: true });
    expect(cards()).toHaveLength(0);
  });

  test('a refused credential is a 502 that says so, without the secret', async () => {
    await env.store.accounts.putTrackerConnection(
      { ...(await env.store.accounts.getTrackerConnection('b1'))!, secret: 'wrong_secret_999' },
      { at: env.store.now(), actor: MIGRATION_ACTOR, event: { type: 'tracker.remove', boardId: 'zz' } },
    );
    const res = await importIssues();
    expect(res.status).toBe(502);
    expect(res.json.error).toMatch(/refused the credential/);
    expect(res.text).not.toContain('wrong_secret_999');
    expect(cards()).toHaveLength(0);
  });
});

describe('export', () => {
  beforeEach(async () => {
    await connect();
    await command({
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-a', title: 'Ship it', statusId: 'in-progress', typeId: 'risk' },
    });
    await command({ type: 'card.create', card: { id: 'c2', laneId: 'lane-a', title: 'Done thing', statusId: 'done' } });
    await command({ type: 'card.create', card: { id: 'c3', laneId: 'lane-b', title: 'Elsewhere' } });
  });

  test('exporting a card twice updates the one issue it created', async () => {
    const first = await exportCards({ cardIds: ['c1'] });
    expect(first.json).toMatchObject({ created: 1, updated: 0 });
    const ext = cards().find((c) => c.id === 'c1')!.external!;
    expect(ext).toMatchObject({ provider: 'fake', key: `${TARGET}#1`, importedVersion: null });
    expect(fake.get(ext.key)).toMatchObject({ title: 'Ship it', state: 'open', labels: ['status:doing', 'risk'] });
    expect(ext.exportedVersion).toBe(fake.get(ext.key)?.version);

    await command({ type: 'card.update', cardId: 'c1', patch: { title: 'Ship it now' } });
    fake.edit(ext.key, { labels: ['customer', 'status:doing', 'risk'] });
    const second = await exportCards({ cardIds: ['c1'] });
    expect(second.json).toMatchObject({ created: 0, updated: 1 });
    expect(fake.all(TARGET)).toHaveLength(1);
    expect(fake.get(ext.key)).toMatchObject({ title: 'Ship it now', labels: ['customer', 'status:doing', 'risk'] });
    expect(env.store.changes('b1').at(-1)?.actor).toMatchObject({ agentId: 'tracker-fake' });
  });

  test('a lane exports its cards; a done card closes its issue', async () => {
    const res = await exportCards({ laneId: 'lane-a' });
    expect(res.json).toMatchObject({ created: 2 });
    expect(fake.all(TARGET).map((i) => [i.title, i.state])).toEqual([
      ['Ship it', 'open'],
      ['Done thing', 'closed'],
    ]);
  });

  test('a card linked elsewhere is skipped', async () => {
    // As another connection's run left it: only runs set links.
    await asRun({
      type: 'card.setExternal',
      cardId: 'c3',
      external: {
        provider: 'fake',
        key: 'other/repo#9',
        url: 'https://tracker.example/other/repo/issues/9',
        importedVersion: null,
        exportedVersion: null,
        syncedAt: 'now',
      },
    });
    const res = await exportCards({ cardIds: ['c3'] });
    expect(res.json).toMatchObject({ created: 0, skipped: [{ cardId: 'c3', reason: 'linked to fake other/repo#9' }] });
  });

  test('a failure part way records what was created, and the next export creates only the rest', async () => {
    fake.failNext('create', new TrackerError('unavailable', 'the tracker is down'), 1);
    const res = await exportCards({ cardIds: ['c1', 'c2', 'c3'] });
    expect(res.status).toBe(502);
    expect(res.json).toMatchObject({ ok: false, created: 1, error: 'Done thing: the tracker is down' });
    expect(
      cards()
        .filter((c) => c.external)
        .map((c) => c.id),
    ).toEqual(['c1']);
    const again = await exportCards({ cardIds: ['c1', 'c2', 'c3'] });
    expect(again.json).toMatchObject({ created: 2, updated: 1 });
    expect(fake.all(TARGET)).toHaveLength(3);
  });

  test('two exports at once create one issue', async () => {
    const [a, b] = await Promise.all([exportCards({ cardIds: ['c1'] }), exportCards({ cardIds: ['c1'] })]);
    expect([a.json.created, b.json.created].sort()).toEqual([0, 1]);
    expect(fake.all(TARGET)).toHaveLength(1);
  });

  test('a viewer may not export; a bad selection is refused', async () => {
    expect((await exportCards({ cardIds: ['c1'] }, as.viewer)).status).toBe(403);
    expect((await exportCards({})).status).toBe(400);
    expect((await exportCards({ cardIds: ['nope'] })).status).toBe(404);
  });
});

test('the secret is in no board document, change log or response', async () => {
  await connect();
  fake.seed(TARGET, { title: 'One' });
  await importIssues();
  const all = JSON.stringify([env.store.get('b1'), env.store.changes('b1'), await env.store.accounts.listOrgLog()]);
  expect(all).not.toContain(SECRET);
});
