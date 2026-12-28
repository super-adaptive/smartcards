// Starts the board with OIDC on, against the in-process fake provider, beside the seeded Meridian Freight accounts, for e2e/access.spec.ts. Lives under e2e/
// so the fake provider stays out of anything the server itself imports. A small control endpoint lets a test choose
// who the next sign-in is: POST /next with `{ claims, forged? }` (the fake provider signs in whoever is set).
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeProvider } from '../src/server/auth/fake-provider';
import { FileBackend } from '../src/server/storage/file';
import { createCanvasDoc } from '../src/shared/canvas';
import { applyCommand } from '../src/shared/commands';
import { createBoard, EMPTY_FILTER } from '../src/shared/defaults';
import type { Board, Command } from '../src/shared/types';

const STAMP_AT = '2026-10-28T09:00:00.000Z';

const [apiPort, controlPort, webPort] = process.argv.slice(2).map(Number) as [number, number, number];
const ADMIN_EMAIL = 'admin@example.test';

const provider = await startFakeProvider();
const dir = mkdtempSync(join(tmpdir(), 'sab-access-'));
// The organisation first (R18): the seed refuses a store that has accounts, and the stage-1 board needs none.
const seeded = spawnSync('bun', ['scripts/seed-demo.ts', '--org', '--data', dir], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
if (seeded.status !== 0) throw new Error('seeding the organisation failed');
await writeStage1Board(dir);
const server: ChildProcess = spawn(
  'bun',
  [
    'src/server/main.ts',
    '--port',
    String(apiPort),
    '--storage',
    `file:${dir}`,
    '--public-url',
    `http://localhost:${webPort}`,
    '--admin',
    ADMIN_EMAIL,
  ],
  {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      SMARTCARDS_OIDC_ISSUER: provider.oidc.issuer,
      SMARTCARDS_OIDC_CLIENT_ID: provider.oidc.clientId,
      SMARTCARDS_OIDC_CLIENT_SECRET: provider.oidc.clientSecret,
    },
  },
);

async function stop() {
  server.kill('SIGTERM');
  await provider.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());
server.once('exit', (code) => {
  if (code) process.exit(code);
});

// Ready once the board answers (an unauthenticated /api/boards is a 401, which is an answer).
for (let i = 0; ; i++) {
  try {
    await fetch(`http://127.0.0.1:${apiPort}/api/boards`);
    break;
  } catch {
    if (i > 100) throw new Error('the board did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * A board as stage 1 left it, on its own canvas `legacy-views` (views design call 24): three lanes, cards of which two
 * are Done, and two saved views on the board, "No done" (Done hidden, at Mid) and "Overview" (Fit board). It is written
 * through the file backend itself, since `BoardStore` migrates on open and refuses `views`: the server's own open
 * migrates them, so e2e/views.spec.ts sees the migration run through the real start path.
 */
async function writeStage1Board(dataDir: string) {
  const ctx = { actor: { kind: 'agent', agentId: 'stage-1', initiative: 'self' } as const, now: STAMP_AT };
  let n = 0;
  const step = (board: Board, command: Command) =>
    applyCommand(board, command, { ...ctx, newId: () => `id-${++n}` }).board;
  let board: Board = { ...createBoard('legacy-views-board', 'Legacy board'), canvasId: 'legacy-views' };
  for (const id of ['now', 'next', 'later']) board = step(board, { type: 'lane.create', lane: { id, title: id } });
  const cards = [
    ['open-1', 'now', 'in-progress'],
    ['done-1', 'now', 'done'],
    ['open-2', 'next', 'not-started'],
    ['done-2', 'later', 'done'],
  ] as const;
  for (const [i, [id, laneId, statusId]] of cards.entries()) {
    board = step(board, { type: 'card.create', card: { id, laneId, title: id, statusId, x: 40 + i * 300, y: 60 } });
  }
  board.views = [
    { id: 'no-done', name: 'No done', filter: { ...EMPTY_FILTER, hiddenStatusIds: ['done'] }, viewport: 'mid' },
    { id: 'overview', name: 'Overview', filter: { ...EMPTY_FILTER }, viewport: 'fitBoard' },
  ];
  // As if imported: the board holds its state at version 0, with an empty log.
  board.version = 0;
  const backend = new FileBackend(dataDir);
  await backend.open();
  await backend.createCanvas(createCanvasDoc('legacy-views', 'Legacy views', '', null));
  await backend.createBoard(board);
  await backend.close();
}

createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/next') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    provider.next = JSON.parse(raw);
    res.writeHead(204).end();
  } else {
    res.writeHead(200).end('ok');
  }
}).listen(controlPort, '127.0.0.1');
