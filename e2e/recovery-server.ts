// Runs the board on its own port and storage for e2e/shared-text-recovery.spec.ts, so stopping it disturbs no other suite.
// A restart comes in two requests, as a test types while the server is away: POST /stop with `{ signal }` ('SIGTERM' for
// a clean shutdown, 'SIGKILL' for kill -9) answers once it has exited; POST /start answers once the board is back.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [apiPort, controlPort, webPort] = process.argv.slice(2).map(Number) as [number, number, number];
const dir = mkdtempSync(join(tmpdir(), 'sab-recovery-'));
// Seeded with the organisation (R18) before the first start; sign-in is always on.
const seeded = spawnSync('bun', ['scripts/seed-demo.ts', '--org', '--data', dir], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
if (seeded.status !== 0) throw new Error('seeding the organisation failed');
let server: ChildProcess | null = null;

async function start() {
  if (server) return;
  const args = ['--port', String(apiPort), '--storage', `file:${dir}`, '--public-url', `http://localhost:${webPort}`];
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

async function stop(signal: NodeJS.Signals) {
  const running = server;
  if (!running) return;
  server = null;
  const exited = new Promise((resolve) => running.once('exit', resolve));
  running.kill(signal);
  await exited;
}

async function quit() {
  await stop('SIGTERM');
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
process.once('SIGTERM', () => void quit());
process.once('SIGINT', () => void quit());

await start();

createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/stop') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    await stop((JSON.parse(raw) as { signal: NodeJS.Signals }).signal);
    res.writeHead(204).end();
  } else if (req.method === 'POST' && req.url === '/start') {
    await start();
    res.writeHead(204).end();
  } else {
    res.writeHead(200).end('ok');
  }
}).listen(controlPort, '127.0.0.1');
