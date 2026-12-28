import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { acquireDataDirLock } from './lock';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

let dir: string;
const lockPath = () => join(dir, '.lock');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-lock-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The pid of a process that has already exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '0']);
  return child.pid as number;
}

describe('data directory lock', () => {
  test('open takes the lock: the lock file holds this process id', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    expect(Number.parseInt(await readFile(lockPath(), 'utf8'), 10)).toBe(process.pid);
    await store.close();
  });

  test('refuses a directory another live process holds, naming it', async () => {
    await writeFile(lockPath(), String(process.ppid));
    await expect(BoardStore.open(new FileBackend(dir))).rejects.toThrow(
      new RegExp(`in use by process ${process.ppid}.*${lockPath().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
    expect(await readFile(lockPath(), 'utf8')).toBe(String(process.ppid)); // left alone
  });

  test('takes over a stale lock whose process is gone', async () => {
    await writeFile(lockPath(), String(deadPid()));
    const store = await BoardStore.open(new FileBackend(dir));
    expect(Number.parseInt(await readFile(lockPath(), 'utf8'), 10)).toBe(process.pid);
    await store.close();
  });

  test('takes over an unreadable lock (a crash before its pid was written)', async () => {
    await writeFile(lockPath(), '');
    const store = await BoardStore.open(new FileBackend(dir));
    expect(Number.parseInt(await readFile(lockPath(), 'utf8'), 10)).toBe(process.pid);
    await store.close();
  });

  describe('a lock from another container, whose processes cannot be seen', () => {
    const timing = { beatMs: 20, staleMs: 400 };
    // The same pid as ours, as two servers that are both pid 1 would have.
    const foreign = `${process.pid}\nother-container pid:[1]\n`;

    test('is refused while its holder beats', async () => {
      await writeFile(lockPath(), foreign);
      const beat = setInterval(() => void utimes(lockPath(), new Date(), new Date()), 20);
      try {
        await expect(acquireDataDirLock(dir, timing)).rejects.toThrow(/in use by process \d+ on other-container/);
      } finally {
        clearInterval(beat);
      }
      expect(await readFile(lockPath(), 'utf8')).toBe(foreign);
    });

    test('is taken over once it is silent', async () => {
      await writeFile(lockPath(), foreign);
      const release = await acquireDataDirLock(dir, timing);
      expect(await readFile(lockPath(), 'utf8')).not.toBe(foreign);
      release();
      expect(existsSync(lockPath())).toBe(false);
    });

    test('this process beats too', async () => {
      const release = await acquireDataDirLock(dir, timing);
      await utimes(lockPath(), new Date(0), new Date(0));
      await expect.poll(async () => (await stat(lockPath())).mtimeMs).toBeGreaterThan(0);
      release();
    });
  });

  test('close releases the lock once every store this process opened on the directory is closed', async () => {
    // One process may open a directory more than once (tests reopen it to simulate a restart).
    const a = await BoardStore.open(new FileBackend(dir));
    const b = await BoardStore.open(new FileBackend(dir));
    await a.close();
    expect(existsSync(lockPath())).toBe(true);
    await b.close();
    expect(existsSync(lockPath())).toBe(false);
    await b.close(); // closing twice is harmless
    const c = await BoardStore.open(new FileBackend(dir));
    expect(existsSync(lockPath())).toBe(true);
    await c.close();
  });

  test('any number of held locks share one process exit listener, which is gone when the last lock is released', async () => {
    const before = process.listenerCount('exit');
    const dirs = await Promise.all(Array.from({ length: 15 }, () => mkdtemp(join(tmpdir(), 'sab-lock-many-'))));
    try {
      const stores = await Promise.all(dirs.map((d) => BoardStore.open(new FileBackend(d))));
      expect(process.listenerCount('exit')).toBeLessThanOrEqual(before + 1);
      for (const store of stores) await store.close();
      expect(process.listenerCount('exit')).toBe(before);
    } finally {
      await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
    }
  });

  test('a closed store refuses writes', async () => {
    const store = await BoardStore.open(new FileBackend(dir));
    await store.close();
    await expect(store.create('b1', 'Board')).rejects.toThrow(/closed/);
  });

  test('the seed CLI refuses a directory a running process holds, and the lock goes when that process exits', async () => {
    const root = resolve(import.meta.dirname, '../..');
    // A second process holds the directory (as a running server would) until its stdin closes.
    const holder = spawn(
      'bun',
      [
        '-e',
        `const { BoardStore } = await import(${JSON.stringify(join(root, 'src/server/store.ts'))});
         const { FileBackend } = await import(${JSON.stringify(join(root, 'src/server/storage/file.ts'))});
         await BoardStore.open(new FileBackend(${JSON.stringify(dir)}));
         console.log('ready');
         process.stdin.on('end', () => process.exit(0));
         process.stdin.resume();`,
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    await new Promise<void>((ok) => holder.stdout.once('data', () => ok()));

    const seed = spawnSync('bun', [join(root, 'scripts/seed-demo.ts'), '--data', dir, '--board', 'demo'], {
      encoding: 'utf8',
    });
    expect(seed.status).toBe(1);
    expect(seed.stderr).toMatch(new RegExp(`in use by process ${holder.pid}`));
    expect(existsSync(join(dir, 'demo'))).toBe(false);

    const exited = new Promise((ok) => holder.once('exit', ok));
    holder.stdin.end();
    await exited;
    expect(existsSync(lockPath())).toBe(false); // released on exit
  }, 20_000);
});
