import { useEffect, useState } from 'react';
import type { Board } from '../../shared/types';
import type { BoardFeed } from '../live/boardFeed';

/**
 * The feed's board, rendered again when it changes. Not `useSyncExternalStore`: its updates are synchronous, so a
 * change flushed in the feed's animation frame would render the board (and the canvas after it) inside that frame,
 * and with a crowd on the board nearly every frame would wait for one. A state update is rendered in a task of its own.
 * A new feed under the same key shows the old board for one render; feeds are never swapped in place.
 */
export function useFeedBoard(feed: Pick<BoardFeed, 'watch' | 'board'>): Board | null {
  const [board, setBoard] = useState(() => feed.board());
  useEffect(() => {
    setBoard(feed.board()); // anything that changed between the render and this effect
    return feed.watch(() => setBoard(feed.board()));
  }, [feed]);
  return board;
}
