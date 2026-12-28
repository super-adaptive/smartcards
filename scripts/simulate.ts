/**
 * Connects simulated users to a running server so one person can judge what a crowd looks like:
 *   bun run simulate --url http://localhost:4020 --board demo --users 19 [--draggers 5] [--typing <cardId> [--typists 3]]
 * `--users` is the number of pointers sweeping across the lanes; `--draggers` adds users who move a card and drop it;
 * `--email`/`--password` are the admin the crowd signs in as (default the seeded one); it makes `sim-<n>@example.test`
 * accounts when they are missing. `--typing` makes `--typists` of the users (default 3) type into that card's description, each with a letter of its own.
 */
import { startCrowd } from './simulate-lib';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function count(name: string, fallback: number): number {
  const v = arg(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) {
    console.error(`--${name} must be a whole number`);
    process.exit(1);
  }
  return n;
}

const baseUrl = arg('url') ?? 'http://localhost:4020';
const board = arg('board') ?? 'demo';
try {
  const roamers = count('users', 19);
  const typing = arg('typing');
  const crowd = await startCrowd({
    baseUrl,
    board,
    email: arg('email'),
    password: arg('password'),
    roamers,
    draggers: count('draggers', 0),
    typists: typing
      ? { cardId: typing, field: 'description', count: Math.min(roamers, count('typists', 3)) }
      : undefined,
  });
  console.log(
    `Simulating ${crowd.stats().connected} users on "${board}" (canvas "${crowd.canvas}") at ${baseUrl}. Ctrl-C to stop.`,
  );
  const report = setInterval(() => {
    const s = crowd.stats();
    console.log(
      `connected ${s.connected}, pointer moves ${s.moves}, card drops ${s.writes}, errors ${s.errors.length}`,
    );
  }, 5000);
  // SIGTERM as well: the crowd's token is revoked on the way out, and never expires by itself.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, async () => {
      clearInterval(report);
      await crowd.stop();
      process.exit(0);
    });
  }
} catch (e) {
  console.error(`Simulation failed: ${(e as Error).message}`);
  process.exit(1);
}
