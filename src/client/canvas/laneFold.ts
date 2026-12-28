import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { closedLaneIds, isLaneClosed } from '../../shared/derive';
import type { Board, Id, Lane } from '../../shared/types';

/**
 * Closed lanes this viewer unfolded, by lane id, each with the closing it was unfolded in: the time its last value
 * card was achieved. Re-achieving after an un-achieve is a new closing, so that lane starts folded again.
 */
export type Unfolds = Record<Id, string>;

const storageKey = (boardId: Id) => `sab.unfolded.${boardId}`;

/** When a closed lane closed (its latest achieved stamp); null for an open lane. */
function closedAt(lane: Lane): string | null {
  if (!isLaneClosed(lane)) return null;
  return lane.valueCards.reduce((latest, v) => (v.achieved && v.achieved.at > latest ? v.achieved.at : latest), '');
}

/** The closed lanes an unfold is stored for, made in their current closing; anything else is stale and ignored. */
export function unfoldedLaneIds(board: Board, unfolds: Unfolds): Set<Id> {
  return new Set(
    board.lanes.filter((l) => unfolds[l.id] !== undefined && unfolds[l.id] === closedAt(l)).map((l) => l.id),
  );
}

/**
 * The lanes drawn collapsed: closed, minus the ones still celebrating their closing (they show open until it is
 * over) and the ones this viewer unfolded. Card positions, drop targets, far zoom and fitting all use this one set.
 */
export function collapsedLaneIds(board: Board, closing: ReadonlySet<Id>, unfolded: ReadonlySet<Id>): Set<Id> {
  const ids = closedLaneIds(board);
  for (const id of closing) ids.delete(id);
  for (const id of unfolded) ids.delete(id);
  return ids;
}

/** The stored unfolds of a board; null when storage cannot be read (blocked), {} when nothing or junk is stored. */
function read(boardId: Id): Unfolds | null {
  let text: string | null;
  try {
    text = localStorage.getItem(storageKey(boardId));
  } catch {
    return null;
  }
  try {
    const raw = JSON.parse(text ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Unfolds;
  } catch {
    return {};
  }
}

function save(boardId: Id, unfolds: Unfolds) {
  try {
    localStorage.setItem(storageKey(boardId), JSON.stringify(unfolds));
  } catch {
    // storage blocked or full: the unfold still holds for this session
  }
}

/** Only the entries that still count (see `unfoldedLaneIds`), as a new object. */
function liveUnfolds(board: Board, unfolds: Unfolds): Unfolds {
  return Object.fromEntries([...unfoldedLaneIds(board, unfolds)].map((id) => [id, unfolds[id] as string]));
}

/**
 * Which closed lanes this viewer unfolded on this board: per-viewer view state like zoom and filters (no command, no
 * change log), kept in localStorage. The lane stays closed; check-in still skips it.
 */
export function useLaneFolds(board: Board) {
  const boardId = board.id;
  const [stored, setStored] = useState(() => ({ boardId, unfolds: read(boardId) ?? {} }));
  const unfolds = stored.boardId === boardId ? stored.unfolds : (read(boardId) ?? {});
  const unfolded = useMemo(() => unfoldedLaneIds(board, unfolds), [board, unfolds]);
  // The newest unfolds and board, so toggles in quick succession build on each other, never on an older render.
  const latest = useRef(unfolds);
  latest.current = unfolds;
  const boardRef = useRef(board);
  boardRef.current = board;

  const write = useCallback(
    (next: Unfolds) => {
      latest.current = next;
      save(boardId, next);
      setStored({ boardId, unfolds: next });
    },
    [boardId],
  );

  // Entries for lanes that reopened, closed again or were deleted are dropped, so storage holds only live unfolds.
  useEffect(() => {
    if (Object.keys(unfolds).length !== unfolded.size) write(liveUnfolds(board, unfolds));
  }, [board, unfolds, unfolded, write]);

  // Another tab of this board folded or unfolded a lane: follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      // key null: another tab cleared storage.
      if (e.key !== null && e.key !== storageKey(boardId)) return;
      const next = read(boardId) ?? {};
      latest.current = next;
      setStored({ boardId, unfolds: next });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [boardId]);

  const toggle = useCallback(
    (laneId: Id) => {
      const b = boardRef.current;
      const lane = b.lanes.find((l) => l.id === laneId);
      const at = lane ? closedAt(lane) : null;
      if (at === null) return;
      // Storage first (another tab may have changed it), else what this tab holds.
      const next = liveUnfolds(b, read(boardId) ?? latest.current);
      if (next[laneId] === at) delete next[laneId];
      else next[laneId] = at;
      write(next);
    },
    [boardId, write],
  );

  return { unfolded, toggle };
}
