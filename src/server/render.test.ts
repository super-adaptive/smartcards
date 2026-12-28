// #56: the board render route and MCP render_board.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Command } from '../shared/types';
import { MIGRATION_ACTOR } from './migrateRoles';
import { type SignedInApp, signedInApp, testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
let s: SignedInApp;

const headers = (token = s.token) => ({ host: '127.0.0.1:4020', authorization: `Bearer ${token}` });
const get = (path: string, token?: string | null) =>
  s.app.request(`${BASE}${path}`, { headers: token === null ? { host: '127.0.0.1:4020' } : headers(token) });

beforeEach(async () => {
  s = await signedInApp({ mcp: true });
  await s.store.create('b1', 'Board');
  const steps: Command[] = [
    { type: 'lane.create', lane: { id: 'la', title: 'Now' } },
    { type: 'lane.create', lane: { id: 'lb', title: 'Next' } },
    { type: 'card.create', card: { id: 'c1', laneId: 'la', title: 'Alpha', x: 20, y: 20 } },
    { type: 'card.create', card: { id: 'c2', laneId: 'lb', title: 'Beta', x: 20, y: 20 } },
  ];
  await s.store.apply('b1', { type: 'batch', commands: steps }, MIGRATION_ACTOR);
});
afterEach(async () => {
  await s.close();
});

describe('GET /api/boards/:id/render (#56)', () => {
  test('png is a PNG; svg is an SVG with the security headers; lane draws one lane', async () => {
    const png = await get('/api/boards/b1/render?format=png&scale=0.5');
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect([...new Uint8Array(await png.arrayBuffer()).slice(0, 8)]).toEqual(PNG);
    expect(png.headers.get('x-render-scale')).toBe('0.5');
    const svg = await get('/api/boards/b1/render?format=svg');
    expect(svg.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(svg.headers.get('x-content-type-options')).toBe('nosniff');
    expect(svg.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(svg.headers.get('cache-control')).toBe('no-store');
    const text = await svg.text();
    expect(text).toContain('>Alpha<');
    const lane = await (await get('/api/boards/b1/render?format=svg&lane=Next')).text();
    expect(lane).toContain('>Beta<');
    expect(lane).not.toContain('>Alpha<');
  });

  test('checks its arguments; a viewer may render; a missing board is 404 and no login 401', async () => {
    expect((await get('/api/boards/b1/render?format=gif')).status).toBe(400);
    expect((await get('/api/boards/b1/render?scale=9')).status).toBe(400);
    expect((await get('/api/boards/b1/render?lane=Nope')).status).toBe(404);
    await s.signIn(testUser('u-vic', { kind: 'viewer' }));
    expect((await get('/api/boards/b1/render?format=svg', await s.tokenFor('u-vic'))).status).toBe(200);
    expect((await get('/api/boards/zzz/render')).status).toBe(404);
    expect((await get('/api/boards/b1/render', null)).status).toBe(401);
  });

  test('a 1,000-card board renders as PNG in under 2 s, the longer side capped at 4,000 px', async () => {
    await s.store.create('big', 'Big');
    const steps: Command[] = [];
    for (let l = 0; l < 10; l++) steps.push({ type: 'lane.create', lane: { id: `l${l}`, title: `Lane ${l}` } });
    for (let n = 0; n < 1000; n++) {
      const i = Math.floor(n / 10);
      steps.push({
        type: 'card.create',
        card: { laneId: `l${n % 10}`, title: `Card ${n}`, x: 20 + (i % 6) * 220, y: 20 + Math.floor(i / 6) * 150 },
      });
    }
    await s.store.apply('big', { type: 'batch', commands: steps }, MIGRATION_ACTOR);
    const started = performance.now();
    const res = await get('/api/boards/big/render?format=png&scale=2');
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(Number(res.headers.get('x-render-scale'))).toBeLessThan(2);
  });
});

describe('MCP render_board (#56)', () => {
  test('answers one image/png content block', async () => {
    const res = await s.app.request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'render_board', arguments: { board: 'b1', problems: true } },
      }),
    });
    const json = (await res.json()) as { result: { content: { type: string; mimeType: string; data: string }[] } };
    const [block] = json.result.content;
    expect(block).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect([...Buffer.from(block!.data, 'base64').subarray(0, 8)]).toEqual(PNG);
  });
});
