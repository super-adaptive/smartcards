// The fields a sync from the tracker owns on this board (T2), read from the board's connection once per board and kept
// until the Tracker tab saves or removes it. The server refuses those writes anyway; this shows them read-only.

import { useEffect, useState } from 'react';
import { type SyncLock, syncLockOf } from '../../shared/trackers';
import type { Id } from '../../shared/types';
import { fetchTracker } from '../api';

const cache = new Map<Id, Promise<SyncLock | null>>();

/** Forget a board's lock: its connection was saved or removed. */
export function forgetSyncLock(boardId: Id) {
  cache.delete(boardId);
}

function load(boardId: Id): Promise<SyncLock | null> {
  let p = cache.get(boardId);
  if (!p) {
    p = fetchTracker(boardId).then(
      ({ connection }) => (connection ? syncLockOf(connection) : null),
      () => {
        cache.delete(boardId);
        return null;
      },
    );
    cache.set(boardId, p);
  }
  return p;
}

/** The board's sync lock; asked only for a card linked to an issue, so most cards never fetch anything. */
export function useSyncLock(boardId: Id, linked: boolean): SyncLock | null {
  const [lock, setLock] = useState<SyncLock | null>(null);
  useEffect(() => {
    if (!linked) return;
    let live = true;
    void load(boardId).then((l) => {
      if (live) setLock(l);
    });
    return () => {
      live = false;
    };
  }, [boardId, linked]);
  return linked ? lock : null;
}
