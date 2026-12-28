import { beforeAll, describe, expect, test, vi } from 'vitest';
import { FUZZ_CONFIGS, fuzz } from './recoveryTesting';

// Fixed seeds, ordinary words, a few seconds. Who wins a tie in Yjs still depends on random client ids, so what is checked
// is what must hold in every run. Duplicates are counted but allowed: spec 6.4 prefers one to a lost word.
const RUNS = 40;

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('around a restart, whatever the timing', () => {
  for (const config of FUZZ_CONFIGS) {
    test(config.name, async () => {
      for (let seed = 0; seed < RUNS; seed++) {
        const result = await fuzz(seed, config);
        const context = `seed ${seed}: ${JSON.stringify(result.final)}\n${result.log.join('\n')}`;
        expect(result.lost, context).toEqual([]);
        expect(result.diverged, context).toBe(false);
      }
    }, 30_000);
  }
});
