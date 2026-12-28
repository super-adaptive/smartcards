import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadCardTypes } from './load';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-types-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const manifest = (id: string, extra: object = {}) => ({
  id,
  name: id,
  icon: '*',
  version: '1',
  fields: [{ id: 'n', name: 'N', kind: 'integer', min: 1, max: 5 }],
  ...extra,
});

async function typeFolder(folder: string, files: Record<string, string | object>) {
  await mkdir(join(dir, folder), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, folder, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
}

const GOOD = `export default { derive: ({ data }) => ({ twice: Number(data.n) * 2 }) };`;

describe('loadCardTypes', () => {
  test('loads a type and validates through it', async () => {
    await typeFolder('good', { 'type.json': manifest('good'), 'behavior.ts': GOOD });
    const loaded = await loadCardTypes(dir);
    expect(loaded.unavailable).toEqual([]);
    const type = loaded.get('good');
    expect(type?.manifest.name).toBe('good');
    expect(type?.behavior.derive?.({ data: { n: 4 } } as never)).toEqual({ twice: 8 });
    expect(loaded.list()).toEqual([{ manifest: type?.manifest, hasFace: false }]);
    expect(loaded.module('good', 'behavior')).toContain('twice');
    expect(loaded.module('good', 'face')).toBeUndefined();
  });

  test("compiles an optional face that reads the app's React", async () => {
    await typeFolder('looks', {
      'type.json': manifest('looks'),
      'behavior.ts': 'export default {};',
      'face.tsx': `export default { Front: () => <b>hi</b> };`,
    });
    const loaded = await loadCardTypes(dir);
    expect(loaded.list()[0]?.hasFace).toBe(true);
    const face = loaded.module('looks', 'face') ?? '';
    expect(face).toContain('globalThis.__SAB_REACT__["react/jsx-runtime"]');
    expect(face).not.toMatch(/from\s*["']react/);
  });

  test('skips a broken type and keeps the rest', async () => {
    await typeFolder('good', { 'type.json': manifest('good'), 'behavior.ts': GOOD });
    await typeFolder('syntax', { 'type.json': manifest('syntax'), 'behavior.ts': 'export default {' });
    await typeFolder('nover', {
      'type.json': { id: 'nover', name: 'x', icon: '*', fields: [] },
      'behavior.ts': GOOD,
    });
    const loaded = await loadCardTypes(dir);
    expect(loaded.list().map((t) => t.manifest.id)).toEqual(['good']);
    expect(loaded.unavailable.map((u) => u.id).sort()).toEqual(['nover', 'syntax']);
    expect(loaded.unavailable.every((u) => u.reason.length > 0)).toBe(true);
    expect(loaded.get('syntax')).toBeUndefined();
  });

  test('refuses reserved gesture keys', async () => {
    await typeFolder('keys', {
      'type.json': manifest('keys'),
      'behavior.ts': `export default { gestures: [{ key: 'n', label: 'x', apply: () => ({}) }] };`,
    });
    await typeFolder('zero', {
      'type.json': manifest('zero'),
      'behavior.ts': `export default { gestures: [{ key: '0', label: 'x', apply: () => ({}) }] };`,
    });
    await typeFolder('mods', {
      'type.json': manifest('mods'),
      'behavior.ts': `export default { gestures: [{ key: 'Alt+x', label: 'x', apply: () => ({}) }] };`,
    });
    const loaded = await loadCardTypes(dir);
    expect(loaded.list()).toEqual([]);
    expect(loaded.unavailable.find((u) => u.id === 'keys')?.reason).toMatch(/gesture key n is reserved/);
    expect(loaded.unavailable.find((u) => u.id === 'zero')?.reason).toMatch(/gesture key 0 is reserved/);
    expect(loaded.unavailable.find((u) => u.id === 'mods')?.reason).toMatch(/single key/);
  });

  test("a card type can't take v (PR6-RF5)", async () => {
    await typeFolder('vee', {
      'type.json': manifest('vee'),
      'behavior.ts': `export default { gestures: [{ key: 'V', label: 'x', apply: () => ({}) }] };`,
    });
    const loaded = await loadCardTypes(dir);
    expect(loaded.list()).toEqual([]);
    expect(loaded.unavailable.find((u) => u.id === 'vee')?.reason).toMatch(/gesture key V is reserved/);
  });

  test('refuses a folder whose name differs from its id', async () => {
    await typeFolder('folder', { 'type.json': manifest('other'), 'behavior.ts': GOOD });
    const loaded = await loadCardTypes(dir);
    expect(loaded.list()).toEqual([]);
    expect(loaded.unavailable[0]).toMatchObject({ id: 'folder' });
    expect(loaded.unavailable[0]?.reason).toMatch(/must equal/);
  });

  test('a missing directory loads nothing and says so', async () => {
    const loaded = await loadCardTypes(join(dir, 'nope'));
    expect(loaded.list()).toEqual([]);
    expect(loaded.unavailable[0]?.reason).toMatch(/cannot read/);
  });

  test('loads the shipped risk type', async () => {
    const loaded = await loadCardTypes(join(import.meta.dir, '../../../card-types'));
    expect(loaded.unavailable).toEqual([]);
    const risk = loaded.get('risk');
    expect(risk?.manifest.fields.map((f) => f.id)).toEqual(['likelihood', 'impact']);
    expect(loaded.list().find((t) => t.manifest.id === 'risk')?.hasFace).toBe(true);
    expect(loaded.module('risk', 'face')).toBeDefined();
  });
});
