import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { registryOf } from '../shared/cardTypes/fixture';
import { checkTypeFields } from '../shared/cardTypes/runtime';
import { seedDemo } from './seed';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-seed-types-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const manifest = {
  id: 'risk',
  name: 'Risk',
  icon: '⚠️',
  version: '1',
  fields: [
    { id: 'likelihood', name: 'Likelihood', kind: 'integer' as const, min: 1, max: 5 },
    { id: 'impact', name: 'Impact', kind: 'integer' as const, min: 1, max: 5 },
  ],
};

test('a generated board with the risk type has scored risk cards in every band', async () => {
  const store = await BoardStore.open(new FileBackend(dir), { cardTypes: registryOf({ manifest, behavior: {} }) });
  const board = await seedDemo(store, { boardId: 'perf', cards: 200, riskCodeType: '1' });
  expect(board.types.find((t) => t.id === 'risk')?.codeType).toBe('risk');
  const risks = board.cards.filter((c) => c.typeId === 'risk');
  expect(risks.length).toBeGreaterThan(20);
  const scores = new Set<number>();
  for (const c of risks) {
    const data = c.typeData?.risk?.data ?? {};
    expect(checkTypeFields(manifest, data)).toEqual([]);
    scores.add((data.likelihood as number) * (data.impact as number));
  }
  expect([...scores].some((s) => s <= 4)).toBe(true);
  expect([...scores].some((s) => s >= 5 && s <= 12)).toBe(true);
  expect([...scores].some((s) => s >= 15)).toBe(true);
  await store.close();
});

test('without the type a generated board stays plain', async () => {
  const store = await BoardStore.open(new FileBackend(dir));
  const board = await seedDemo(store, { boardId: 'plain', cards: 50 });
  expect(board.cards.every((c) => c.typeData === undefined)).toBe(true);
  expect(board.types.every((t) => t.codeType === undefined)).toBe(true);
  await store.close();
});
