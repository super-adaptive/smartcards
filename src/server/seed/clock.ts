/** The fixed "now" of the organisation seed: its history runs over the six weeks before this moment. */
export const SEED_NOW = '2026-11-02T09:00:00.000Z';
/** The seed's history starts this long before `SEED_NOW`. */
export const SEED_SPAN_DAYS = 42;

/** The start of the current hour, as an end for the seed clock: the history then ends when the seed runs. */
export function seedEndNow(at: number = Date.now()): string {
  return new Date(Math.floor(at / (60 * 60 * 1000)) * 60 * 60 * 1000).toISOString();
}

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

export interface SeedClock {
  /** The current seed time; every call moves it on by a minute, so no two steps share a time. Never later than the end. */
  now(): string;
  /** Moves the clock to `hh`:00 (UTC) `daysAgo` days before the end's day. */
  at(daysAgo: number, hh: number): void;
}

/**
 * A clock for the seed only (`StoreOptions.now`): the seed moves it back in time with `at`, so the same run always
 * writes the same timestamps. It never reads the system clock.
 */
export function seedClock(end: string = SEED_NOW): SeedClock {
  const endMs = Date.parse(end);
  const e = new Date(endMs);
  const dayStart = Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate());
  let t = endMs;
  return {
    now() {
      const shown = Math.min(t, endMs);
      t += MINUTE;
      return new Date(shown).toISOString();
    },
    at(daysAgo, hh) {
      t = Math.min(dayStart - daysAgo * DAY + hh * 60 * MINUTE, endMs);
    },
  };
}
