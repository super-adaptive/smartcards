// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, test } from 'vitest';
import { makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { useFeedBoard } from './useFeedBoard';

afterEach(cleanup);

/** A feed as the controller sees it: a board, and watchers told when it changes. */
function fakeFeed(first: Board) {
  let board = first;
  const watchers = new Set<() => void>();
  return {
    board: () => board,
    watch: (fn: () => void) => {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    /** What BoardFeed's animation-frame flush does. */
    flush(next: Board) {
      board = next;
      for (const fn of watchers) fn();
    },
  };
}

function Probe({ feed, seen }: { feed: ReturnType<typeof fakeFeed>; seen: string[] }) {
  seen.push(useFeedBoard(feed)?.title ?? 'none');
  return null;
}

test('a board change is rendered in a task of its own, never inside the flush that announced it', async () => {
  const before = { ...makeBoard(), title: 'before' };
  const feed = fakeFeed(before);
  const seen: string[] = [];
  render(<Probe feed={feed} seen={seen} />);
  expect(seen.at(-1)).toBe('before');
  // React's own test mode would flush everything at once; the app's scheduling is what is under test here.
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    feed.flush({ ...before, title: 'after' });
    // A synchronous update (useSyncExternalStore's) has rendered by the end of the frame's microtasks.
    await Promise.resolve();
    await Promise.resolve();
    expect(seen.at(-1)).toBe('before');
    await new Promise((r) => setTimeout(r, 20));
    expect(seen.at(-1)).toBe('after');
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = true;
  }
});

/** Rendered after the probe, in the same pass: the board changes once the probe has read it, before its effect runs. */
function FlushDuringRender({ run }: { run: () => void }) {
  const done = useRef(false);
  if (!done.current) {
    done.current = true;
    run();
  }
  return null;
}

test('the newest board is shown, also one that arrived after the first render but before the subscription', async () => {
  const feed = fakeFeed({ ...makeBoard(), title: 'one' });
  const seen: string[] = [];
  await act(async () => {
    render(
      <>
        <Probe feed={feed} seen={seen} />
        <FlushDuringRender run={() => feed.flush({ ...feed.board(), title: 'two' })} />
      </>,
    );
  });
  expect(seen[0]).toBe('one');
  expect(seen.at(-1)).toBe('two');
  await act(async () => feed.flush({ ...feed.board(), title: 'three' }));
  expect(seen.at(-1)).toBe('three');
});
