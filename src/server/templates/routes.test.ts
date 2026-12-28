// Board templates over REST: who may save, what a template keeps, names, sizes, versions, built-ins, the log.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { MIGRATION_ACTOR } from '../migrateRoles';
import { type SignedInApp, signedInApp, testUser } from '../testing/auth';

const HOST = '127.0.0.1:4020';
let env: SignedInApp;
let member: string;

beforeEach(async () => {
  env = await signedInApp();
  member = await env.signIn(testUser('u-erin'));
  const { store } = env;
  await store.create('b1', 'Board one');
  await store.apply('b1', { type: 'lane.create', lane: { id: 'lane-a', title: 'Lane A' } }, MIGRATION_ACTOR);
  await store.apply(
    'b1',
    { type: 'valueCard.add', laneId: 'lane-a', valueCard: { id: 'v1', title: 'Goal' } },
    MIGRATION_ACTOR,
  );
  await store.apply(
    'b1',
    { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'A card', x: 20, y: 20 } },
    MIGRATION_ACTOR,
  );
});
afterEach(async () => {
  await env.close();
});

async function call(method: string, path: string, body?: unknown, cookie = env.cookie) {
  const res = await env.app.request(`http://${HOST}${path}`, {
    method,
    headers: { host: HOST, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const save = (name = 'Mine', over: Record<string, unknown> = {}, cookie = env.cookie) =>
  call('POST', '/api/templates', { fromBoard: 'b1', name, description: 'd', ...over }, cookie);

describe('templates REST', () => {
  test('the list shows the built-in first', async () => {
    await save();
    const { status, json } = await call('GET', '/api/templates');
    expect(status).toBe(200);
    expect(json.map((t: { id: string }) => t.id)[0]).toBe('builtin-act-and-respond');
    expect(json[0]).toMatchObject({ builtIn: true, version: 1, boardType: 'main' });
    expect(json[0].outline.lanes[0]).toBe('Inbox');
    expect(json).toHaveLength(2);
  });

  test('a member may not save', async () => {
    const { status } = await save('Mine', {}, member);
    expect(status).toBe(403);
  });

  test('an admin saves a setup without value cards or cards', async () => {
    const { status, json } = await save();
    expect(status).toBe(201);
    expect(json.id).toMatch(/^tpl-/);
    expect(json.version).toBe(1);
    expect(JSON.stringify(json.setup)).not.toContain('Goal');
    expect(JSON.stringify(json.setup)).not.toContain('A card');
    expect(json.setup.lanes).toEqual([{ id: 'lane-a', title: 'Lane A', height: expect.any(Number) }]);
    const got = await call('GET', `/api/templates/${json.id}`);
    expect(got.json.setup.lanes).toHaveLength(1);
  });

  test('a name that clashes with another template is a 409, ignoring case and spaces', async () => {
    const { status, json } = await save('ACT & RESPOND ');
    expect(status).toBe(409);
    expect(json.error).toBe('a template named "ACT & RESPOND" already exists');
    await save('Mine');
    expect((await save('mine')).status).toBe(409);
  });

  test('a setup over 256 KB is refused', async () => {
    await env.store.apply(
      'b1',
      { type: 'config.update', patch: { description: 'x'.repeat(300 * 1024) } },
      MIGRATION_ACTOR,
    );
    const { status, json } = await save();
    expect(status).toBe(400);
    expect(json.error).toContain('256 KB');
    expect(json.error).toMatch(/this board's setup is \d+ KB/);
  });

  test('overlapping replace and update on one template never write the version backwards', async () => {
    const { json: t } = await save();
    await env.store.apply('b1', { type: 'config.update', patch: { description: 'second setup' } }, MIGRATION_ACTOR);
    const [r, u] = await Promise.all([
      call('PUT', `/api/templates/${t.id}`, { fromBoard: 'b1' }),
      call('PATCH', `/api/templates/${t.id}`, { description: 'new words' }),
    ]);
    expect([r.status, u.status]).toEqual([200, 200]);
    const got = (await call('GET', `/api/templates/${t.id}`)).json;
    expect(got.version).toBe(2);
    expect(got.setup.description).toBe('second setup');
    expect(got.description).toBe('new words');
  });

  test('two concurrent saves with one name: one wins, the other is 409', async () => {
    const rs = await Promise.all([save('Same'), save('Same')]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  test('replace bumps the version, update keeps it', async () => {
    const { json: t } = await save();
    const r = await call('PUT', `/api/templates/${t.id}`, { fromBoard: 'b1' });
    expect(r.status).toBe(200);
    expect(r.json.version).toBe(2);
    const u = await call('PATCH', `/api/templates/${t.id}`, { name: 'Renamed' });
    expect(u.json).toMatchObject({ name: 'Renamed', version: 2 });
    expect((await call('GET', `/api/templates/${t.id}`)).json.name).toBe('Renamed');
  });

  test('a built-in template cannot be changed', async () => {
    const id = 'builtin-act-and-respond';
    for (const r of [
      await call('PUT', `/api/templates/${id}`, { fromBoard: 'b1' }),
      await call('PATCH', `/api/templates/${id}`, { name: 'x' }),
      await call('DELETE', `/api/templates/${id}`),
    ]) {
      expect(r.status).toBe(409);
      expect(r.json.error).toBe("built-in templates can't be changed");
    }
  });

  test('delete answers 204, then 404; the organisation log holds the writes', async () => {
    const { json: t } = await save();
    await call('PUT', `/api/templates/${t.id}`, { fromBoard: 'b1' });
    expect((await call('DELETE', `/api/templates/${t.id}`)).status).toBe(204);
    expect((await call('GET', `/api/templates/${t.id}`)).status).toBe(404);
    const types = (await env.store.accounts.listOrgLog())
      .map((e) => e.event.type)
      .filter((x) => x.startsWith('template.'));
    expect(types).toEqual(['template.set', 'template.set', 'template.remove']);
  });

  test('a member cannot replace, update or delete', async () => {
    const { json: t } = await save();
    expect((await call('PUT', `/api/templates/${t.id}`, { fromBoard: 'b1' }, member)).status).toBe(403);
    expect((await call('PATCH', `/api/templates/${t.id}`, { name: 'x' }, member)).status).toBe(403);
    expect((await call('DELETE', `/api/templates/${t.id}`, undefined, member)).status).toBe(403);
  });

  test('a personal token records its agent actor, as board writes do', async () => {
    const token = await env.tokenFor(env.user.id);
    const res = await env.app.request(`http://${HOST}/api/templates`, {
      method: 'POST',
      headers: { host: HOST, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        fromBoard: 'b1',
        name: 'By agent',
        actor: { kind: 'agent', agentId: 'bot', initiative: 'self', onBehalfOf: 'someone-else' },
      }),
    });
    expect(res.status).toBe(201);
    const line = (await env.store.accounts.listOrgLog()).find((e) => e.event.type === 'template.set');
    expect(line?.actor).toEqual({ kind: 'agent', agentId: 'bot', initiative: 'self' });
  });
});
