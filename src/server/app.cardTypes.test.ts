import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { fixtureType, registryOf } from '../shared/cardTypes/fixture';
import { asAgentSelf } from '../shared/testing';
import type { Board, Command } from '../shared/types';
import type { LoadedTypes } from './cardTypes/load';
import { FileBackend } from './storage/file';
import type { Applied } from './store';
import { BoardStore } from './store';
import { signedInApp } from './testing/auth';

const PORT = 4021;
let dir: string;
let app: Hono;
/** An organisation admin's token: the body's agent is kept, acting for its owner. */
let bearer: Record<string, string>;

const registry = registryOf(fixtureType);
const loaded: LoadedTypes = {
  ...registry,
  list: () => [{ manifest: fixtureType.manifest, hasFace: true }],
  unavailable: [{ id: 'broken', reason: 'boom' }],
  module: (id, part) => (id === 'fixture' && part === 'face' ? 'export default {};' : undefined),
  etag: () => '"abc"',
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-app-types-'));
  const store = await BoardStore.open(new FileBackend(dir), { cardTypes: registry });
  const signed = await signedInApp({ store, port: PORT, app: { cardTypes: loaded } });
  app = signed.app;
  bearer = { authorization: `Bearer ${signed.token}` };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const host = { host: `127.0.0.1:${PORT}` };
const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(`http://127.0.0.1:${PORT}${path}`, { headers: { ...host, ...bearer, ...headers } });
const send = (path: string, body: unknown) =>
  app.request(`http://127.0.0.1:${PORT}${path}`, {
    method: 'POST',
    headers: { ...host, ...bearer, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const run = (command: Command, extra: object = {}) =>
  send('/api/boards/b1/commands', { command, actor: asAgentSelf, ...extra });

describe('card type routes', () => {
  test('serves the type list and modules', async () => {
    const list = (await (await get('/api/card-types')).json()) as {
      types: { manifest: { id: string }; hasFace: boolean }[];
      unavailable: { id: string }[];
    };
    expect(list.types.map((t) => t.manifest.id)).toEqual(['fixture']);
    expect(list.unavailable).toEqual([{ id: 'broken', reason: 'boom' }]);

    const face = await get('/api/card-types/fixture/face.js');
    expect(face.status).toBe(200);
    expect(face.headers.get('content-type')).toContain('text/javascript');
    expect(await face.text()).toBe('export default {};');
    const again = await get('/api/card-types/fixture/face.js', { 'if-none-match': '"abc"' });
    expect(again.status).toBe(304);
  });

  test('404 for an unknown type module', async () => {
    expect((await get('/api/card-types/ghost/behavior.js')).status).toBe(404);
    expect((await get('/api/card-types/fixture/behavior.js')).status).toBe(404);
    expect((await get('/api/card-types/fixture/secret.js')).status).toBe(404);
  });

  test('module routes follow the same Host rule as the REST API', async () => {
    const res = await get('/api/card-types/fixture/face.js', { host: 'evil.example.com' });
    expect(res.status).toBe(403);
  });

  test('an undo-flagged command skips reactions', async () => {
    await send('/api/boards', { id: 'b1', title: 'B' });
    await run({
      type: 'config.update',
      patch: { types: [{ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' }] },
    });
    await run({ type: 'lane.create', lane: { id: 'lane-a', title: 'A' } });
    await run({ type: 'lane.create', lane: { id: 'lane-b', title: 'B' } });
    await run({
      type: 'card.create',
      card: {
        id: 'c1',
        laneId: 'lane-a',
        title: 'T',
        typeId: 'fx',
        typeData: { fixture: { v: '1', data: { count: 1 } } },
      },
    });
    const move = (laneId: string): Command => ({ type: 'card.move', cardId: 'c1', laneId, zoneId: null, x: 5, y: 5 });

    const normal = (await (await run(move('lane-b'))).json()) as Applied;
    expect(normal.change.command.type).toBe('batch');
    expect(normal.board.cards[0]?.typeData?.fixture?.data.moves).toBe(1);

    const undone = (await (await run(move('lane-a'), { undo: true })).json()) as Applied;
    expect(undone.change.command.type).toBe('card.move');
    expect(undone.board.cards[0]?.typeData?.fixture?.data.moves).toBe(1);
  });

  test('the undo flag never skips type validation', async () => {
    await send('/api/boards', { id: 'b1', title: 'B' });
    await run({
      type: 'config.update',
      patch: { types: [{ id: 'fx', name: 'Fixture', icon: 'F', codeType: 'fixture' }] },
    });
    await run({ type: 'lane.create', lane: { id: 'lane-a', title: 'A' } });
    await run({ type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'T', typeId: 'fx' } });
    const bad: Command = {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { fixture: { v: '1', data: { count: 99 } } } },
    };
    for (const extra of [{}, { undo: true }]) {
      const res = await run(bad, extra);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/count/);
    }
    const board = (await (await get('/api/boards/b1')).json()) as Board;
    expect(board.cards[0]?.typeData).toBeUndefined();
  });

  test('type data for a type that is not installed is refused', async () => {
    await send('/api/boards', { id: 'b1', title: 'B' });
    await run({ type: 'lane.create', lane: { id: 'lane-a', title: 'A' } });
    const res = await run({
      type: 'card.create',
      card: { laneId: 'lane-a', title: 'T', typeData: { ghost: { v: '1', data: {} } } },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/card type ghost is unavailable/);
    const board = (await (await get('/api/boards/b1')).json()) as Board;
    expect(board.cards).toEqual([]);
  });
});
