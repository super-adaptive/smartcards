import { boardAccessOf } from '../../shared/boardAccess';
import type { CheckInSummary } from '../../shared/checkin';
import { applyCommand } from '../../shared/commands';
import { noNewId } from '../../shared/ids';
import type { Actor, Board, ChangeEntry, Command, Id } from '../../shared/types';
import { type ChangeListener, type SendOptions, sendCommand } from '../api';

export const LOST = 'Connection lost — retrying';

interface Options {
  fetchBoard: (boardId: Id) => Promise<Board>;
  fetchChanges: (boardId: Id, opts: { afterSeq?: number }) => Promise<ChangeEntry[]>;
  /** What `board()`, `changes()` or `syncTick()` return has changed: render again. */
  onUpdate: () => void;
  /** What to show about this board's connection; null once it is fine again. */
  onError: (message: string | null) => void;
  /**
   * The board's owning group changed, however it arrived (the socket, a catch-up, a refetch, an own write): roles may
   * have changed. Not called for the first load.
   */
  onAccessChange?: () => void;
}

/**
 * One board of a canvas: loaded over REST, kept current by the entries the canvas socket brings (`receive`) and by
 * catching up from its version (`catchUp`), and always applied strictly in order. A gap, or an entry that can't be
 * applied, refetches the board.
 */
export class BoardFeed {
  /** The board as entries arrive, ahead of what is shown until the next frame. */
  private current: Board | null = null;
  private shown: Board | null = null;
  private shownChanges: ChangeEntry[] = [];
  private tick = 0;
  private readonly listeners = new Set<ChangeListener>();
  private readonly watchers = new Set<() => void>();
  private refetching = { running: false, again: false };
  /** A catch-up was asked for before the board had loaded. */
  private catchUpAfterLoad = false;
  // Entries applied to `current` but not shown yet. Entries from the socket (`soon`) are shown at most once per frame: a
  // burst (five people dropping cards together) is one render of a 1,000-card board, not five. Everything else (my own
  // writes, a catch-up) is shown at once. A hidden tab holds its socket entries until it is shown again (no animation
  // frames), which is fine: nobody is looking, and `current` is up to date.
  private queued: ChangeEntry[] = [];
  private frame: number | null = null;
  private disposed = false;

  constructor(
    readonly boardId: Id,
    private readonly opts: Options,
  ) {}

  /** The board as shown. Null until it has loaded. */
  board(): Board | null {
    return this.shown;
  }

  /**
   * The version of the board as entries have been applied: ahead of `board()?.version` by the entries waiting for the
   * next frame. What a catch-up decision compares, never the shown board (F6). Null until the board has loaded.
   */
  version(): number | null {
    return this.current?.version ?? null;
  }

  /** Entries received since the board loaded, by seq; it has gaps after a refetch (see `syncTick`). */
  changes(): ChangeEntry[] {
    return this.shownChanges;
  }

  /** Bumped when a refetch replaced the board: entries may have been skipped, so `changes` can have gaps. */
  syncTick(): number {
    return this.tick;
  }

  async load(): Promise<void> {
    try {
      const loaded = await this.opts.fetchBoard(this.boardId);
      if (this.disposed) return;
      if (!this.current || loaded.version > this.current.version) this.commit(loaded);
      this.opts.onError(null);
    } catch (e) {
      if (!this.disposed) this.opts.onError((e as Error).message);
      return;
    }
    if (this.catchUpAfterLoad) {
      this.catchUpAfterLoad = false;
      await this.catchUp();
    }
  }

  /** Fetches and applies the entries after the board's version: what went by while it wasn't subscribed. */
  async catchUp(): Promise<void> {
    const version = this.current?.version;
    if (version === undefined) {
      this.catchUpAfterLoad = true;
      return;
    }
    try {
      for (const entry of await this.opts.fetchChanges(this.boardId, { afterSeq: version })) {
        if (this.disposed || !this.receive(entry, false)) break;
      }
      if (!this.disposed) this.opts.onError(null);
    } catch {
      if (!this.disposed) this.opts.onError(LOST);
    }
  }

  /**
   * Applies one entry in order; false when it could not be (the board is then refetched). `live` is false for history
   * (a catch-up); `soon` shows it on the next frame instead of now.
   */
  receive(entry: ChangeEntry, live = true, soon = false): boolean {
    const before = this.current;
    if (!before || this.disposed) return false;
    if (entry.seq <= before.version) return true;
    if (entry.seq !== before.version + 1) {
      void this.refetch();
      return false;
    }
    let after: Board;
    try {
      after = applyCommand(before, entry.command, { actor: entry.actor, now: entry.at, newId: noNewId }).board;
      after.version = entry.seq;
    } catch {
      void this.refetch();
      return false;
    }
    this.hold(after);
    this.queued.push(entry);
    if (!soon) this.flush();
    else if (this.frame === null) this.frame = requestAnimationFrame(this.flush);
    // A misbehaving listener must not turn an applied change into a failure.
    for (const fn of this.listeners) {
      try {
        fn(before, after, entry, { live });
      } catch (e) {
        console.error('onChange listener failed', e);
      }
    }
    return true;
  }

  /** Sends a command and applies its change; `summary` is set for `checkIn.end`. */
  async apply(
    command: Command,
    actor: Actor,
    opts?: SendOptions,
  ): Promise<{ change: ChangeEntry; summary?: CheckInSummary }> {
    const { change, board: latest, summary } = await sendCommand(this.boardId, command, actor, opts);
    // The socket's echo of our own change is deduped by seq in receive().
    if (!this.receive(change) && this.current && this.current.version < latest.version) this.commit(latest);
    return { change, summary };
  }

  /** Called whenever what `board()`, `changes()` or `syncTick()` return has changed (for `useSyncExternalStore`). */
  readonly watch = (fn: () => void): (() => void) => {
    this.watchers.add(fn);
    return () => void this.watchers.delete(fn);
  };

  onChange(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  dispose(): void {
    this.disposed = true;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.listeners.clear();
    this.watchers.clear();
  }

  private readonly flush = (): void => {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    if (this.disposed) return;
    const entries = this.queued;
    this.queued = [];
    this.shown = this.current;
    if (entries.length > 0) {
      const all = this.shownChanges;
      this.shownChanges = [...all, ...entries.filter((e) => !all.some((c) => c.seq === e.seq))];
    }
    this.opts.onUpdate();
    for (const fn of this.watchers) fn();
  };

  private commit(next: Board): void {
    this.hold(next);
    this.flush();
  }

  private hold(next: Board): void {
    const before = this.current;
    this.current = next;
    if (before && JSON.stringify(boardAccessOf(before)) !== JSON.stringify(boardAccessOf(next))) {
      this.opts.onAccessChange?.();
    }
  }

  // One refetch at a time; one asked for while one is in flight runs once more afterwards. A result only replaces the
  // board if it is newer than what is already held.
  private async refetch(): Promise<void> {
    const state = this.refetching;
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    try {
      do {
        state.again = false;
        const fresh = await this.opts.fetchBoard(this.boardId);
        if (this.disposed) return;
        if (!this.current || fresh.version > this.current.version) {
          this.tick++;
          this.commit(fresh);
        }
        this.opts.onError(null);
      } while (state.again);
    } catch (e) {
      if (!this.disposed) this.opts.onError(this.current ? LOST : (e as Error).message);
    } finally {
      state.running = false;
    }
  }
}
