import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Actor, Board, ChangeEntry, Command } from '../../shared/types';
import { errorText, type SendOptions } from '../api';
import type { UndoStack, UndoTarget } from '../interaction/undo';
import type { BoardFeed } from '../live/boardFeed';
import { FocusedNoticeContext } from './boardContexts';
import { useBoardAccess } from './roles';

/** What a viewer's sends turn into if one ever got past the hidden controls; the gestures never get this far. */
const refuseWrite = () => Promise.reject(new Error('this board is read-only for you'));

/**
 * A guard for a step that restores the whole field: true only while the card still holds the text `command` wrote, so
 * text someone else added since doesn't go with it.
 */
export function textUnchanged(
  boardRef: { current: Board | null },
  command: Extract<Command, { type: 'card.update' }>,
): () => boolean {
  return () => {
    const card = boardRef.current?.cards.find((c) => c.id === command.cardId);
    return (
      !!card &&
      (['title', 'description'] as const).every((f) => command.patch[f] === undefined || card[f] === command.patch[f])
    );
  };
}

export function sameActor(a: Actor, b: Actor): boolean {
  if (a.kind === 'person') return b.kind === 'person' && a.personId === b.personId;
  return b.kind === 'agent' && a.agentId === b.agentId;
}

/**
 * Sends one of my commands; its change joins the undo stack when it was written as the actor the write used. Not `me`:
 * a joiner whose id was taken writes as a fresh person from that first write on, while `me` still has the old id.
 */
export async function execOwn(
  write: (command: Command) => Promise<{ entry: ChangeEntry; actor: Actor }>,
  command: Command,
  push: (entry: ChangeEntry) => void,
): Promise<ChangeEntry> {
  const { entry, actor } = await write(command);
  if (sameActor(entry.actor, actor)) push(entry);
  return entry;
}

export interface BoardWrites {
  /** The newest board I know: a change reaches `onChange` a moment before the board prop shows it. */
  boardRef: { current: Board };
  write(command: Command, opts?: SendOptions): Promise<{ entry: ChangeEntry; actor: Actor }>;
  send(command: Command, opts?: SendOptions): Promise<ChangeEntry>;
  apply(command: Command): ReturnType<BoardFeed['apply']>;
  /** Send one of my own commands; its change joins the undo stack. */
  exec(command: Command): Promise<ChangeEntry>;
  /** `exec` for a gesture: errors go to the toolbar (and to `onError`). */
  run(command: Command, onError?: (e: Error) => void): void;
  /** This board's toolbar message. */
  notice: string | null;
  /** Shows a message in the toolbar that is shown: this board's while it is focused, else the focused board's. */
  say(message: string | null): void;
  /** Sets this board's own toolbar message, focused or not. */
  setNotice(message: string | null): void;
}

/** Every write of a board (commands, undo, check-ins, settings) and the toolbar message that tells of their errors. */
export function useBoardWrites({
  board,
  feed,
  me,
  undo,
  focused,
}: {
  board: Board;
  feed: BoardFeed;
  me: Actor;
  undo: UndoStack;
  focused: boolean;
}): BoardWrites {
  // A board viewer's own stickies on a brainstorm board: the server holds the rule, the client only lets the write go.
  const access = useBoardAccess(board.id, board);
  const canWrite = access.canWrite || access.canWriteOwn;
  const target = useMemo<UndoTarget>(() => ({ kind: 'board', boardId: board.id }), [board.id]);
  // The newest board I know: a change reaches `onChange` a moment before the board prop shows it, and the prop must never
  // replace a newer one.
  const boardRef = useRef<Board>(board);
  if (board.version > boardRef.current.version) boardRef.current = board;

  // Every write of this board (commands, undo, check-ins, settings) goes through these two.
  const write = useCallback(
    async (command: Command, opts?: SendOptions): Promise<{ entry: ChangeEntry; actor: Actor }> => {
      if (!canWrite) return refuseWrite();
      return { entry: (await feed.apply(command, me, opts)).change, actor: me };
    },
    [canWrite, me, feed],
  );
  const send = useCallback(
    async (command: Command, opts?: SendOptions): Promise<ChangeEntry> => (await write(command, opts)).entry,
    [write],
  );
  const apply = useCallback(
    async (command: Command) => {
      if (!canWrite) return refuseWrite();
      return feed.apply(command, me);
    },
    [canWrite, me, feed],
  );

  const [notice, setNotice] = useState<string | null>(null);
  // An error on a board that isn't focused goes to the toolbar that is shown: the focused board's.
  const focusedNotice = useContext(FocusedNoticeContext);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const say = useCallback(
    (message: string | null) => (focusedRef.current ? setNotice(message) : focusedNotice(message)),
    [focusedNotice],
  );

  // A notice fades after a few seconds; any new action clears it sooner.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  /** Send one of my own commands; its change joins the undo stack. */
  const exec = useCallback(
    // Tracked until the step is on the stack: an undo meanwhile waits for it.
    (command: Command) => undo.track(execOwn(write, command, (entry) => undo.push(entry, target))),
    [write, undo, target],
  );

  const run = useCallback(
    (command: Command, onError?: (e: Error) => void) => {
      if (!canWrite) return;
      say(null);
      exec(command).catch((e: Error) => {
        say(errorText(e));
        onError?.(e);
      });
    },
    [exec, canWrite, say],
  );

  return { boardRef, write, send, apply, exec, run, notice, say, setNotice };
}
