// Runs the board on its own port and storage for e2e/card-types-removed.spec.ts, so restarting it disturbs no other suite.
// POST /stop answers once the server has exited; POST /start with `{ cardTypes: boolean }` starts it with or without
// `--card-types ./card-types`, on the same storage, and answers once the board is back.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [apiPort, controlPort, webPort] = process.argv.slice(2).map(Number) as [number, number, number];
const dir = mkdtempSync(join(tmpdir(), 'sab-card-types-'));
// Seeded with the organisation (R18) before the first start; sign-in is always on.
const seeded = spawnSync('bun', ['scripts/seed-demo.ts', '--org', '--data', dir], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
if (seeded.status !== 0) throw new Error('seeding the organisation failed');
let server: ChildProcess | null = null;

async function start(cardTypes: boolean) {
  if (server) return;
  const args = ['--port', String(apiPort), '--storage', `file:${dir}`, '--public-url', `http://localhost:${webPort}`];
  if (cardTypes) args.push('--card-types', './card-types');
  server = spawn('bun', ['src/server/main.ts', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; ; i++) {
    try {
      await fetch(`http://127.0.0.1:${apiPort}/api/boards`);
      return;
    } catch {
      if (i > 100) throw new Error('the board did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function stop() {
  const running = server;
  if (!running) return;
  server = null;
  const exited = new Promise((resolve) => running.once('exit', resolve));
  running.kill('SIGTERM');
  await exited;
}

async function quit() {
  await stop();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
process.once('SIGTERM', () => void quit());
process.once('SIGINT', () => void quit());

await start(true);

createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/stop') {
    await stop();
    res.writeHead(204).end();
  } else if (req.method === 'POST' && req.url === '/start') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    await start((JSON.parse(raw) as { cardTypes: boolean }).cardTypes);
    res.writeHead(204).end();
  } else {
    res.writeHead(200).end('ok');
  }
}).listen(controlPort, '127.0.0.1');
