/**
 * Writes the audit log (board, canvas and organisation logs merged in time order) as JSON lines:
 *   bun run audit-export [--since d] [--until d] [--canvas id] [--board id] [--out file] [--data dir | --storage url]
 * Writes to --out, or to stdout. The store must not be in use by a server; use GET /api/audit for a running one.
 */

import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { auditLines, backendAuditSource, parseAuditFilter } from '../src/server/audit';
import { backendFromUrl, isMissingLocalStorage } from '../src/server/storage/open';
import { storageUrl } from '../src/server/storage/url';
import { CommandError } from '../src/shared/commands';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const storage = storageUrl({ storage: arg('storage'), data: arg('data'), env: process.env });
// Only file: and sqlite: URLs are safe to print; others may hold a password, so show just the scheme.
const shown = /^(file|sqlite):/.test(storage) ? storage : `${storage.split(':')[0]}:`;

let filter: ReturnType<typeof parseAuditFilter>;
try {
  filter = parseAuditFilter({ since: arg('since'), until: arg('until'), canvas: arg('canvas'), board: arg('board') });
} catch (e) {
  fail(e instanceof CommandError ? e.message : String(e));
}
if (isMissingLocalStorage(storage)) {
  fail(`${shown} does not exist; check the path (opening it would create an empty storage)`);
}

const backend = backendFromUrl(storage);
// Never exit while the backend is open: remember the failure, close, then report.
let failure: string | undefined;
let opened = false;
try {
  let loaded: Awaited<ReturnType<typeof backend.open>>;
  try {
    loaded = await backend.open();
    opened = true;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(
      /in use by/.test(message) ? 'the store is in use by a running server; stop it or use GET /api/audit' : message,
    );
  }
  const canvases = await backend.openCanvases();
  const lines = await auditLines(backendAuditSource(loaded, canvases, backend.accounts), filter);
  const outPath = arg('out');
  const sink = outPath ? createWriteStream(outPath) : process.stdout;
  for await (const l of lines) {
    if (!sink.write(l)) await once(sink, 'drain');
  }
  if (outPath) {
    sink.end();
    await once(sink, 'finish');
  }
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
} finally {
  if (opened) await backend.close().catch(() => {});
}
if (failure !== undefined) fail(failure);
