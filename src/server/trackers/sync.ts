// The sync runner (T2 of the issue-trackers design): polls every synced connection on its interval, pushes board changes
// soon after they happen (debounced) for a sync out, backs off on failure, and stops when the connection goes or the
// server closes. Runs of one board never overlap: they take the service's per-board lock, like import and export.

import { type SyncHealth, syncLockOf, type TrackerConnection } from '../../shared/trackers';
import type { Id } from '../../shared/types';
import type { BoardStore } from '../store';
import type { TrackerService } from './service';

/** Time as the runner sees it: real timers in the server, a hand-driven clock in tests. */
export interface SyncClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: SyncClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface SyncOptions {
  clock?: SyncClock;
  /** How long a "minute" of the interval lasts; 60,000 ms. Only the e2e server shortens it. */
  minuteMs?: number;
  /** How long a sync out waits after a board change for more of them before it runs. */
  debounceMs?: number;
}

/** The longest wait after failures in a row: an hour (in minutes of the interval). */
const MAX_BACKOFF_MINUTES = 60;

interface Entry {
  connection: TrackerConnection;
  timer: unknown;
  nextRunAt: number | null;
  running: Promise<void> | null;
  again: boolean;
  failures: number;
  lastRun: SyncHealth['lastRun'];
}

export class TrackerSync {
  private readonly entries = new Map<Id, Entry>();
  private readonly clock: SyncClock;
  private readonly minuteMs: number;
  private readonly debounceMs: number;
  private unsubscribe: (() => void) | null = null;
  private closed = false;

  constructor(
    private readonly store: BoardStore,
    private readonly service: TrackerService,
    opts: SyncOptions = {},
  ) {
    this.clock = opts.clock ?? realClock;
    this.minuteMs = opts.minuteMs ?? 60_000;
    this.debounceMs = opts.debounceMs ?? 3_000;
  }

  /** Reads every stored connection and schedules the synced ones; each runs once soon. */
  async start(): Promise<void> {
    this.unsubscribe = this.store.subscribeAll((boardId, applied) => {
      const entry = this.entries.get(boardId);
      const direction = entry?.connection.sync?.direction;
      if (!entry || (direction !== 'out' && direction !== 'both')) return;
      const { actor } = applied.change;
      // The runner's own writes never trigger it again (no echo).
      if (actor.kind === 'agent' && actor.agentId === `tracker-${entry.connection.provider}`) return;
      this.schedule(entry, this.debounceMs, true);
    });
    for (const c of await this.store.accounts.listTrackerConnections()) this.set(c);
  }

  /** The board's connection changed (saved or removed): reschedule it, or stop it. */
  async refresh(boardId: Id): Promise<void> {
    if (this.closed) return;
    this.set(await this.store.accounts.getTrackerConnection(boardId), boardId);
  }

  /** Runs the board's sync now (Sync now), and answers when it is done. */
  async runNow(boardId: Id): Promise<SyncHealth | null> {
    const entry = this.entries.get(boardId);
    if (!entry) return null;
    this.clock.clearTimeout(entry.timer);
    await this.run(boardId);
    return this.health(boardId);
  }

  health(boardId: Id): SyncHealth | null {
    const e = this.entries.get(boardId);
    if (!e) return null;
    return {
      lastRun: e.lastRun ? structuredClone(e.lastRun) : null,
      nextRunAt: e.nextRunAt === null ? null : new Date(e.nextRunAt).toISOString(),
      running: e.running !== null,
      failures: e.failures,
    };
  }

  /** Resolves once no run is in flight: what tests wait on after moving the clock. */
  async idle(): Promise<void> {
    for (;;) {
      const busy = [...this.entries.values()].flatMap((e) => (e.running ? [e.running] : []));
      if (!busy.length) return;
      await Promise.all(busy);
    }
  }

  /** Stops every timer and waits for runs in flight; nothing runs after. */
  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribe?.();
    for (const e of this.entries.values()) this.clock.clearTimeout(e.timer);
    await this.idle();
    for (const boardId of this.entries.keys()) this.store.setSyncLock(boardId, null);
    this.entries.clear();
  }

  private set(connection: TrackerConnection | null, boardId = connection?.boardId) {
    if (boardId === undefined) return;
    const old = this.entries.get(boardId);
    if (old) this.clock.clearTimeout(old.timer);
    if (!connection?.sync || !this.store.boardMeta(boardId)) {
      this.entries.delete(boardId);
      if (this.store.boardMeta(boardId)) this.store.setSyncLock(boardId, null);
      return;
    }
    this.store.setSyncLock(boardId, syncLockOf(connection));
    const entry: Entry = old
      ? { ...old, connection, timer: null, nextRunAt: null, failures: 0 }
      : { connection, timer: null, nextRunAt: null, running: null, again: false, failures: 0, lastRun: null };
    this.entries.set(boardId, entry);
    this.schedule(entry, 0);
  }

  /** The next run in `ms`; a debounced trigger only ever brings a run closer. */
  private schedule(entry: Entry, ms: number, sooner = false) {
    if (this.closed) return;
    const at = this.clock.now() + ms;
    if (sooner && entry.nextRunAt !== null && entry.nextRunAt <= at) return;
    if (entry.running) {
      if (sooner) entry.again = true;
      return;
    }
    this.clock.clearTimeout(entry.timer);
    entry.nextRunAt = at;
    const boardId = entry.connection.boardId;
    entry.timer = this.clock.setTimeout(() => void this.run(boardId), ms);
  }

  private run(boardId: Id): Promise<void> {
    const entry = this.entries.get(boardId);
    if (!entry || this.closed) return Promise.resolve();
    if (entry.running) {
      entry.again = true;
      return entry.running;
    }
    entry.nextRunAt = null;
    entry.again = false;
    entry.running = (async () => {
      const at = new Date(this.clock.now()).toISOString();
      try {
        const r = await this.service.syncRun(boardId);
        entry.lastRun = {
          at,
          ok: r.error === undefined,
          ...(r.error !== undefined ? { error: r.error } : {}),
          created: r.created,
          updated: r.updated,
          skipped: r.skipped.slice(0, 20),
        };
      } catch (e) {
        // Our own short messages only: a tracker error never carries a secret or a response body.
        entry.lastRun = { at, ok: false, error: (e as Error).message, created: 0, updated: 0, skipped: [] };
      }
      entry.failures = entry.lastRun.ok ? 0 : entry.failures + 1;
    })();
    return entry.running.finally(() => {
      entry.running = null;
      if (this.entries.get(boardId) !== entry) return;
      const every = entry.connection.sync?.everyMinutes ?? 5;
      // Backoff: the wait doubles with each failure in a row, at most an hour; a success goes back to the interval.
      const minutes = entry.failures
        ? Math.min(every * 2 ** (entry.failures - 1), Math.max(every, MAX_BACKOFF_MINUTES))
        : every;
      this.schedule(entry, entry.again ? this.debounceMs : minutes * this.minuteMs);
    });
  }
}
