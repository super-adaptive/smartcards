import type { CanvasCommand } from '../../shared/canvas';
import type { Command, Id } from '../../shared/types';
import { ApiError, errorText } from '../api';

/** Where an undo step goes: one board of the canvas, or the canvas itself (a board's placement). */
/** True for a step that moves boards (placing, areas): it waits during a check-in walk. Link changes undo as ever. */
export const movesBoards = (target: UndoTarget, command: AnyCommand): boolean =>
  target.kind === 'canvas' && !command.type.startsWith('link.');

export type UndoTarget = { kind: 'board'; boardId: Id } | { kind: 'canvas' };
type AnyCommand = Command | CanvasCommand;

/** Sends `command` to `target`; the answer is the logged change, with its own inverse. */
/** Why an undo or redo did not happen. `reason` is the server's refusal, as it said it; absent for the text guard. */
export interface UndoFailure {
  verb: 'undo' | 'redo';
  target: UndoTarget;
  command: AnyCommand;
  reason?: string;
  /** The server's code for it, as the HTTP status; absent when it was not the server's answer. */
  status?: number;
}

export type Send = (
  target: UndoTarget,
  command: AnyCommand,
  opts: { undo?: boolean },
) => Promise<{ seq: number; command: AnyCommand; inverse: AnyCommand | null }>;

/** `command` is what to send to step this item; `seq` identifies the change it came from, within its target. */
interface Item {
  target: UndoTarget;
  seq: number;
  command: AnyCommand;
  /** False when sending `command` would undo more than this change did: someone's later edit would go with it. */
  safe?: () => boolean;
}

const sameTarget = (a: UndoTarget, b: UndoTarget) =>
  a.kind === 'canvas' ? b.kind === 'canvas' : b.kind === 'board' && a.boardId === b.boardId;

/**
 * My own changes, in memory, per canvas view and session, each naming the board (or the canvas) it was made on. Undo
 * sends the stored inverse there; the server's answer carries the inverse of that, which becomes the redo command (and
 * the other way round). Sending an inverse only touches what the original change touched, so a later edit by someone
 * else survives.
 */
export class UndoStack {
  private undos: Item[] = [];
  private redos: Item[] = [];
  private generation = 0; // bumped by push(): a new change invalidates redo
  private pending = new Set<Promise<unknown>>();

  /**
   * `guardFor` builds the guard for the step that undoing or redoing a guarded item leaves behind: that step is safe only
   * while the text is as the undo or redo itself wrote it.
   */
  constructor(
    private onError: (message: string, failure: UndoFailure) => void = () => {},
    private guardFor: (target: UndoTarget, command: AnyCommand) => (() => boolean) | undefined = () => undefined,
  ) {}

  get canUndo() {
    return this.undos.length > 0;
  }
  get canRedo() {
    return this.redos.length > 0;
  }

  /** Where the next undo (or redo) would go, without taking it. */
  peek(verb: 'undo' | 'redo'): UndoTarget | undefined {
    return (verb === 'undo' ? this.undos : this.redos).at(-1)?.target;
  }

  push(entry: { seq: number; inverse: AnyCommand | null }, target: UndoTarget, safe?: () => boolean): void {
    if (!entry.inverse) return;
    this.undos.push({ target, seq: entry.seq, command: entry.inverse, safe });
    this.redos = [];
    this.generation++;
  }

  /**
   * Marks one of my changes as in flight until `p` settles: `p` must cover the push of its entry. The server commits a
   * change before its answer reaches me, so an undo taken in that gap would pop the step before it; undo and redo wait
   * for every tracked change first. Nothing else waits: the gesture itself never blocks.
   */
  track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    const done = () => this.pending.delete(p);
    p.then(done, done);
    return p;
  }

  drop(target: UndoTarget, seq: number): void {
    const keep = (i: Item) => i.seq !== seq || !sameTarget(i.target, target);
    this.undos = this.undos.filter(keep);
    this.redos = this.redos.filter(keep);
  }

  /** `refuse`: checked on the step about to be taken, once nothing is in flight; true leaves it on the stack. */
  undo(send: Send, refuse?: (target: UndoTarget, command: AnyCommand) => boolean): Promise<void> {
    return this.step(send, 'undo', refuse);
  }

  redo(send: Send, refuse?: (target: UndoTarget, command: AnyCommand) => boolean): Promise<void> {
    return this.step(send, 'redo', refuse);
  }

  // The stacks are re-read after each await: push() and drop() replace them while a send is in flight.
  private async step(
    send: Send,
    verb: 'undo' | 'redo',
    refuse?: (target: UndoTarget, command: AnyCommand) => boolean,
  ): Promise<void> {
    // My changes still in flight come first, or this would pop the step before them. A step is tracked too, so a
    // second ⌘Z (or a redo) waits for the first one's answer.
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
    const source = verb === 'undo' ? this.undos : this.redos;
    const top = source.at(-1);
    if (!top || refuse?.(top.target, top.command)) return;
    source.pop();
    await this.track(this.take(top, send, verb));
  }

  private async take(item: Item, send: Send, verb: 'undo' | 'redo'): Promise<void> {
    if (item.safe && !item.safe()) {
      this.onError('This text has changed since; undo it in the card', {
        verb,
        target: item.target,
        command: item.command,
      });
      return;
    }
    const generation = this.generation;
    try {
      // Flagged, so the server applies the stored inverse as is: card types never react to an undo.
      const entry = await send(item.target, item.command, { undo: true });
      if (!entry.inverse) return;
      const next: Item = {
        target: item.target,
        seq: entry.seq,
        command: entry.inverse,
        safe: item.safe && this.guardFor(item.target, entry.command),
      };
      if (verb === 'undo') {
        // A new change made while this undo was in flight supersedes redo.
        if (generation === this.generation) this.redos.push(next);
      } else this.undos.push(next);
    } catch (e) {
      const reason = errorText(e as Error);
      const status = e instanceof ApiError ? e.status : undefined;
      // Words that already say what can't be done (`Can't undo the move: …`) are not prefixed a second time.
      const said = reason.startsWith(`Can't ${verb}`) ? reason : `Can't ${verb}: ${reason}`;
      this.onError(said, { verb, target: item.target, command: item.command, reason, status });
    }
  }
}
