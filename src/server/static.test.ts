import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { serveClient } from './static';

let root: string;
let dist: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sab-static-'));
  dist = join(root, 'dist');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await mkdir(join(root, 'dist-secret'));
  await writeFile(join(dist, 'index.html'), '<html>shell</html>');
  await writeFile(join(dist, 'assets', 'app.js'), 'console.log(1)');
  await writeFile(join(root, 'dist-secret', 'key.txt'), 'secret');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('serveClient', () => {
  test('serves a real asset', async () => {
    const res = await serveClient(dist, '/assets/app.js');
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe('console.log(1)');
  });

  test('falls back to index.html for / and unknown non-file paths', async () => {
    for (const p of ['/', '/boards/b1', '/assets/missing.js']) {
      expect(await (await serveClient(dist, p))?.text()).toBe('<html>shell</html>');
    }
  });

  test('blocks sibling folders sharing the dist prefix and encoded traversal', async () => {
    for (const p of ['/..%2Fdist-secret%2Fkey.txt', '/../dist-secret/key.txt', '/%2e%2e/dist-secret/key.txt']) {
      const res = await serveClient(dist, p);
      expect(await res?.text()).not.toContain('secret');
    }
  });

  test('a malformed escape is a 400', async () => {
    expect((await serveClient(dist, '/%E0%A4%A'))?.status).toBe(400);
  });

  test('returns null when there is no built client', async () => {
    expect(await serveClient(join(root, 'nope'), '/')).toBeNull();
  });
});
