/**
 * Copies every board (change log and snapshots included) and every canvas (with its change log) from one storage to another:
 *   bun scripts/migrate-storage.ts --from file:./data --to sqlite:./boards.db [--skip-existing]
 * Both storages are locked while it runs, so stop any server using them first. A board whose id the target already
 * holds (or a canvas the target holds with different content) stops the copy before anything is written;
 * `--skip-existing` leaves such boards and canvases as they are and copies the rest. Canvases are copied before the
 * boards, so a copy that stops part way still leaves storage that opens.
 */
import { resolve } from 'node:path';
import { MigrationError, migrateStorage } from '../src/server/storage/migrate';
import { backendFromUrl, isMissingLocalStorage } from '../src/server/storage/open';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Only file: and sqlite: URLs are safe to print; others may hold a password, so show just the scheme. */
function shown(url: string): string {
  return /^(file|sqlite):/.test(url) ? url : `${url.split(':')[0]}:`;
}

/** The scheme and the resolved path for file: and sqlite: (so `file:./data` and `file:data` match); else the URL. */
function identity(url: string): string {
  const m = /^(file|sqlite):(.+)$/.exec(url);
  return m ? `${m[1]}:${resolve(m[2]!)}` : url;
}

const from = arg('from');
const to = arg('to');
if (!from || !to) {
  console.error('usage: bun run migrate-storage --from <url> --to <url> [--skip-existing]');
  process.exit(1);
}
if (identity(from) === identity(to)) {
  console.error(`--from and --to name the same storage (${shown(from)}); there is nothing to copy`);
  process.exit(1);
}

if (isMissingLocalStorage(from)) {
  console.error(`--from ${shown(from)} does not exist; check the path (opening it would create an empty storage)`);
  process.exit(1);
}

try {
  const { copied, skipped, accounts, canvases } = await migrateStorage(backendFromUrl(from), backendFromUrl(to), {
    skipExisting: process.argv.includes('--skip-existing'),
  });
  console.log(
    `Copied ${copied.length} board(s) from ${shown(from)} to ${shown(to)}${copied.length ? `: ${copied.join(', ')}` : ''}`,
  );
  if (skipped.length) console.log(`Skipped ${skipped.length} that the target already holds: ${skipped.join(', ')}`);
  console.log(
    `Copied ${canvases.copied.length} canvas(es)${canvases.copied.length ? `: ${canvases.copied.join(', ')}` : ''}`,
  );
  if (canvases.skipped.length) {
    console.log(
      `Skipped ${canvases.skipped.length} canvas(es) that the target already holds: ${canvases.skipped.join(', ')}`,
    );
  }
  if (accounts === 'copied') console.log('Copied the accounts (users, roles, token hashes); everyone signs in again');
  if (accounts === 'identical') console.log('The target already holds these accounts');
} catch (e) {
  console.error(`Migration failed: ${(e as Error).message}`);
  if (e instanceof MigrationError && e.copied.length) console.error(`Already copied: ${e.copied.join(', ')}`);
  process.exit(1);
}
