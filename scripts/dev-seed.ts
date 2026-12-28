/**
 * Runs before `bun run dev`: a store with no accounts gets the Meridian Freight organisation (`seed --org`), so the
 * dev server starts signed in to a believable room. Only an empty `file:` or `sqlite:` store is seeded; one that has
 * accounts is left alone, and a shared database (postgres, supabase) needs an explicit `bun run seed --org`.
 *   bun scripts/dev-seed.ts [--data ./data | --storage <url>]
 */

import { seedEndNow } from '../src/server/seed/clock';
import { schemeOf, shouldAutoSeed } from '../src/server/seed/devSeed';
import { SEED_PASSWORD, seedOrg } from '../src/server/seed/org';
import { backendFromUrl, storageUrl } from '../src/server/storage/open';
import { BoardStore } from '../src/server/store';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const storage = storageUrl({ storage: arg('storage'), data: arg('data'), env: process.env });
try {
  const probe = await BoardStore.open(backendFromUrl(storage));
  const hasAccounts = (await probe.accounts.listUsers()).length > 0;
  await probe.close();
  if (!hasAccounts && !shouldAutoSeed(storage, hasAccounts)) {
    // The seed's passwords are public: never put them on a shared database by accident.
    console.log(`not seeding ${schemeOf(storage)} storage automatically; run bun run seed --org explicitly`);
  } else if (shouldAutoSeed(storage, hasAccounts)) {
    await seedOrg((now, newId) => BoardStore.open(backendFromUrl(storage), { now, newId }), seedEndNow());
    console.log(`Seeded the Meridian Freight organisation: sign in as ann@example.test with ${SEED_PASSWORD}`);
  }
} catch (e) {
  console.error(`Dev seeding failed: ${(e as Error).message}`);
  process.exit(1);
}
