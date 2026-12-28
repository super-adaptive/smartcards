/// <reference types="node" />
import { randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync, unlinkSync } from 'node:fs';
import { link, readFile, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * One process writes a data directory at a time. `<dataDir>/.lock` holds the pid of the process that has it open and, on
 * its second line, where that pid means something: the host name and, on Linux, the pid namespace. A second process (a
 * server, or the seed script) is refused while that process lives. A lock left by a process that is gone (a crash) is
 * taken over. Within one process the lock is shared and counted, so reopening a directory (as the tests do to simulate
 * a restart) works; it is released when the last store closes, or when the process exits.
 *
 * Containers sharing a volume can't see each other's processes, and each one's server is often pid 1. So the holder also
 * touches the file every `beatMs`, and a lock from another origin is watched for up to `staleMs`: a beat refuses the
 * open, silence takes the lock over. Only a change is looked at, never the time itself, so clocks need not agree. A
 * holder that finds its lock taken (it was frozen for longer than that) exits rather than write beside the new one.
 */
const TIMING = { beatMs: 2_000, staleMs: 15_000 };

const held = new Map<string, { count: number; release: () => void }>();

const ORIGIN = `${hostname()} ${pidNamespace()}`.trim();
const MINE = `${process.pid}\n${ORIGIN}\n`;

/** The pid namespace (`pid:[4026531836]`), different per running container; empty where there are none. */
function pidNamespace(): string {
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    return '';
  }
}

export async function acquireDataDirLock(dataDir: string, timing = TIMING): Promise<() => void> {
  const path = join(resolve(dataDir), '.lock');
  const mine = held.get(path);
  if (mine) {
    mine.count++;
    return once(() => releaseOne(path));
  }
  for (let attempt = 0; ; attempt++) {
    if (await tryCreate(path)) break;
    const text = await readFile(path, 'utf8').catch(() => '');
    const holder = parseLock(text);
    if (holder && (await isHeld(path, holder, timing))) {
      const where = holder.origin === ORIGIN ? '' : ` on ${holder.origin}`;
      throw new Error(
        `data directory ${resolve(dataDir)} is in use by process ${holder.pid}${where} (lock file ${path}); ` +
          'stop that server first, or remove the lock file if that process is not Smartcards',
      );
    }
    if (attempt >= 2) throw new Error(`could not take the data directory lock ${path}`);
    // Stale (its process is gone) or unreadable (a crash between create and write): take it over, unless someone else
    // did while this one watched.
    if ((await readFile(path, 'utf8').catch(() => '')) !== text) continue;
    await unlink(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
  const beat = setInterval(() => void keepAlive(path), timing.beatMs);
  beat.unref();
  if (held.size === 0) process.on('exit', removeAllHeld);
  held.set(path, {
    count: 1,
    release: () => {
      clearInterval(beat);
      removeIfMine(path);
    },
  });
  return once(() => releaseOne(path));
}

/** Creates the lock with this process in it, atomically: written to a temp file, then hard-linked (fails if it exists). */
async function tryCreate(path: string): Promise<boolean> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, MINE);
  try {
    await link(tmp, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

/** A lock written before origins existed has only the pid, and is read as one of this machine. */
function parseLock(text: string): { pid: number; origin: string } | null {
  const [first = '', origin = ''] = text.split('\n');
  const pid = Number(first.trim());
  return Number.isInteger(pid) && pid > 0 ? { pid, origin: origin.trim() || ORIGIN } : null;
}

async function isHeld(path: string, holder: { pid: number; origin: string }, timing: typeof TIMING): Promise<boolean> {
  if (holder.origin === ORIGIN) return holder.pid !== process.pid && isAlive(holder.pid);
  const before = await mtime(path);
  for (const end = Date.now() + timing.staleMs; Date.now() < end; ) {
    await new Promise((ok) => setTimeout(ok, Math.min(timing.beatMs / 2, 500)));
    const now = await mtime(path);
    if (now === null) return false; // released meanwhile
    if (now !== before) return true;
  }
  return false;
}

const mtime = (path: string) =>
  stat(path).then(
    (s) => s.mtimeMs,
    () => null,
  );

async function keepAlive(path: string) {
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null || !held.has(path)) return; // removed by hand, a passing read error, or released meanwhile
  if (text !== MINE) {
    console.error(`the data directory lock ${path} was taken over by another process; stopping`);
    process.exit(1);
  }
  const now = new Date();
  await utimes(path, now, now).catch(() => {});
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0: only checks that the process exists
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // exists, owned by someone else
  }
}

function releaseOne(path: string) {
  const mine = held.get(path);
  if (!mine || --mine.count > 0) return;
  held.delete(path);
  if (held.size === 0) process.off('exit', removeAllHeld);
  mine.release();
}

/** The one process 'exit' listener, present while any lock is held: removes every lock this process still holds. */
function removeAllHeld() {
  for (const path of held.keys()) removeIfMine(path);
}

/** Synchronous, so it also works from the process 'exit' handler. Never removes a lock another process took over. */
function removeIfMine(path: string) {
  try {
    if (readFileSync(path, 'utf8') === MINE) unlinkSync(path);
  } catch {
    // already gone
  }
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
}
