import type { Hono } from 'hono';
import { beforeAll, describe, expect, test } from 'vitest';
import { signedInApp } from './testing/auth';

const PORT = 4021;
let app: Hono;
let bearer: Record<string, string>;

beforeAll(async () => {
  const signed = await signedInApp({ port: PORT });
  app = signed.app;
  bearer = { authorization: `Bearer ${signed.token}` };
});

const get = (path: string, headers: Record<string, string> = bearer) =>
  app.request(`http://127.0.0.1:${PORT}${path}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } });

describe('icon routes', () => {
  test('search finds pack icons, in one pack or all of them', async () => {
    const res = await get('/api/icons/search?q=building%20store&pack=tabler&limit=3');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ids: string[]; more: number };
    expect(body.ids[0]).toBe('tabler:building-store');
    const all = (await (await get('/api/icons/search?q=github')).json()) as { ids: string[] };
    expect(all.ids).toContain('simple-icons:github');
  });

  test('search refuses an unknown pack and a bad limit', async () => {
    expect((await get('/api/icons/search?q=a&pack=fa')).status).toBe(400);
    expect((await get('/api/icons/search?q=a&limit=0')).status).toBe(400);
    expect((await get('/api/icons/search?q=a&limit=501')).status).toBe(400);
  });

  test('an icon is served as SVG that can run nothing, and cached', async () => {
    const res = await get('/api/icons/tabler/building-store.svg');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(await res.text()).toMatch(/^<svg /);
  });

  test('an unknown icon or pack is 404', async () => {
    expect((await get('/api/icons/tabler/no-such-icon-at-all.svg')).status).toBe(404);
    expect((await get('/api/icons/fa/store.svg')).status).toBe(404);
    expect((await get('/api/icons/tabler/store')).status).toBe(404);
  });

  test('icons need a session or a token like the rest of the API', async () => {
    expect((await get('/api/icons/tabler/building-store.svg', {})).status).toBe(401);
  });
});
