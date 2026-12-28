import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type CheckInSummary,
  firstStop,
  lastStop,
  nextStop,
  prevStop,
  resolveStop,
  summarizeCheckIn,
  type WalkPos,
} from '../../shared/checkin';
import type { Baseline, Board, ChangeEntry, CheckInSession, Command, Id } from '../../shared/types';
import { fetchChanges } from '../api';
import { useStableSet } from '../useStableSet';

/** Sends one of my commands; `summary` comes back for `checkIn.end`. */
export type CheckInSend = (command: Command) => Promise<{ change: ChangeEntry; summary?: CheckInSummary }>;
/** The change-log entries of a board from `sinceIso` on. */
export type LoadChanges = (boardId: Id, sinceIso: string) => Promise<ChangeEntry[]>;

const loadFromServer: LoadChanges = (boardId, since) => fetchChanges(boardId, { since });

/** idle → (starting) → walking → (ending) → idle. The pending phases keep start/join offers away mid-request. */
type Phase = 'idle' | 'starting' | 'walking' | 'ending';

const same = (a: WalkPos | null, b: WalkPos | null) => a?.laneId === b?.laneId && a?.cardId === b?.cardId;

/**
 * The facilitator's walk through a check-in. The session itself lives on the board (`activeCheckIn`); the walk
 * position is local to this client. Live changes never yank the focus: on every board change the position is
 * resolved again, so it only moves when its card leaves the walk (done, deleted, moved out of reach).
 */
export function useCheckIn(board: Board, send: CheckInSend, loadChanges: LoadChanges = loadFromServer) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [pos, setPos] = useState<WalkPos | null>(null);
  const [summary, setSummary] = useState<CheckInSummary | null>(null);
  // A walk whose check-in someone else ended: its summary is rebuilt from the change log.
  const [endedElsewhere, setEndedElsewhere] = useState<CheckInSession | null>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const walking = phase === 'walking';

  // Adjusted while rendering (not in an effect), so no frame ever shows a stop that is no longer one.
  const [seen, setSeen] = useState(board);
  if (seen !== board) {
    setSeen(board);
    if (walking && !board.activeCheckIn) {
      setPhase('idle');
      setPos(null);
      setEndedElsewhere(seen.activeCheckIn);
    } else if (walking) {
      // With no stop yet (every lane was closed) a lane that opens puts the walk on its first stop.
      const resolved = pos ? (resolveStop(board, pos) ?? lastStop(board)) : firstStop(board);
      if (!same(resolved, pos)) setPos(resolved);
    }
  }

  useEffect(() => {
    if (!endedElsewhere) return;
    let current = true;
    // One millisecond early: entries stamped in the very millisecond the check-in started belong to it too.
    const since = new Date(Date.parse(endedElsewhere.startedAt) - 1).toISOString();
    loadChanges(boardRef.current.id, since)
      .then((log) => current && setSummary(summarizeCheckIn(boardRef.current, log, endedElsewhere.id)))
      .catch(() => {}) // the summary is a courtesy here; the ending client has the authoritative one
      .finally(() => current && setEndedElsewhere(null));
    return () => {
      current = false;
    };
  }, [endedElsewhere, loadChanges]);

  // The bar stays up while the end request is in flight.
  const active = (walking || phase === 'ending') && !!board.activeCheckIn;
  const startedAt = active ? board.activeCheckIn?.startedAt : undefined;
  // Only for the walk, like the rest of the check-in look: a viewer who did not join sees the board as usual.
  const fresh = useMemo<ReadonlySet<Id>>(
    () =>
      new Set(
        startedAt
          ? [...board.cards, ...(board.clones ?? [])].filter((c) => c.createdBy.at > startedAt).map((c) => c.id)
          : [],
      ),
    [board.cards, board.clones, startedAt],
  );
  // Each change to the board makes a new set; the same cards keep the same one, so the cards are not rendered again.
  const newIds = useStableSet(fresh);

  const start = useCallback(
    async (baseline: Baseline) => {
      setPhase('starting');
      try {
        await send({ type: 'checkIn.start', baseline });
      } catch (e) {
        setPhase('idle');
        throw e;
      }
      setPhase('walking');
      setPos(firstStop(boardRef.current));
    },
    [send],
  );

  const join = useCallback(() => {
    setPhase('walking');
    setPos(firstStop(boardRef.current));
  }, []);

  const next = useCallback(() => setPos((p) => (p ? (nextStop(boardRef.current, p) ?? p) : p)), []);
  const prev = useCallback(() => setPos((p) => (p ? (prevStop(boardRef.current, p) ?? p) : p)), []);

  /** Stops following a check-in that someone else runs; nothing is written. */
  const leave = useCallback(() => {
    setPhase('idle');
    setPos(null);
  }, []);

  const end = useCallback(async (): Promise<CheckInSummary> => {
    setPhase('ending');
    const running = boardRef.current.activeCheckIn;
    let result: Awaited<ReturnType<CheckInSend>>;
    try {
      result = await send({ type: 'checkIn.end' });
    } catch (e) {
      // Another client ended it first: there is nothing left to walk, and 'walking' would hide the bar and the start button.
      if (boardRef.current.activeCheckIn) setPhase('walking');
      else {
        setPhase('idle');
        setPos(null);
        setEndedElsewhere(running); // its summary is rebuilt from the log, as for any check-in someone else ended
      }
      throw e;
    }
    setPhase('idle');
    setPos(null);
    if (!result.summary) throw new Error('the server sent no check-in summary');
    setSummary(result.summary);
    return result.summary;
  }, [send]);

  return {
    active,
    /** No walk, no request in flight and no summary showing: the toolbar may offer to start or join. */
    idle: phase === 'idle' && !summary && !endedElsewhere,
    /** A check-in is running that this client is not walking (started elsewhere, or before a reload). */
    joinable: phase === 'idle' && !!board.activeCheckIn,
    ending: phase === 'ending',
    pos: active ? pos : null,
    newIds,
    /** What the walk changed, once it has ended (here or elsewhere); null when dismissed. */
    summary,
    closeSummary: useCallback(() => setSummary(null), []),
    start,
    join,
    next,
    prev,
    leave,
    end,
  };
}
