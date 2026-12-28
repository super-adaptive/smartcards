// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { asPerson, makeBoard } from '../../shared/testing';
import type { Board, Lane } from '../../shared/types';
import { collapsedLaneIds, unfoldedLaneIds, useLaneFolds } from './laneFold';

afterEach(() => localStorage.clear());

const achieved = (at: string) => ({ by: asPerson, at });

/** lane-a closed (both goals achieved, the last at `at`), lane-b open. */
function board(at = '2026-10-28T21:00:00.000Z'): Board {
  const b = makeBoard();
  b.lanes[0] = {
    ...(b.lanes[0] as Lane),
    valueCards: [
      { id: 'v1', title: 'One', target: null, achieved: achieved('2026-10-28T20:00:00.000Z') },
      { id: 'v2', title: 'Two', target: null, achieved: achieved(at) },
    ],
  };
  b.lanes[1] = { ...(b.lanes[1] as Lane), valueCards: [{ id: 'v3', title: 'Three', target: null, achieved: null }] };
  return b;
}

test('collapsed lanes are the closed ones, minus those still celebrating and those unfolded', () => {
  const b = board();
  expect([...collapsedLaneIds(b, new Set(), new Set())]).toEqual(['lane-a']);
  expect([...collapsedLaneIds(b, new Set(['lane-a']), new Set())]).toEqual([]);
  expect([...collapsedLaneIds(b, new Set(), new Set(['lane-a']))]).toEqual([]);
  // An open lane is never collapsed, whatever is stored for it.
  expect([...collapsedLaneIds(b, new Set(), new Set(['lane-b']))]).toEqual(['lane-a']);
});

test('an unfold counts only for the closing it was made in: reopened, re-closed or deleted lanes are folded', () => {
  const b = board();
  expect([...unfoldedLaneIds(b, { 'lane-a': '2026-10-28T21:00:00.000Z' })]).toEqual(['lane-a']);
  // Re-achieved later: a new closing, so the old unfold no longer counts.
  expect([...unfoldedLaneIds(board('2026-10-28T21:50:06.424Z'), { 'lane-a': '2026-10-28T21:00:00.000Z' })]).toEqual([]);
  // An open lane and a lane that no longer exists are ignored.
  expect([...unfoldedLaneIds(b, { 'lane-b': 'x', 'lane-gone': 'y' })]).toEqual([]);
});

test('toggle unfolds and folds a closed lane and keeps it per board across reloads', () => {
  const b = board();
  const { result, unmount } = renderHook(() => useLaneFolds(b));
  expect(result.current.unfolded.size).toBe(0);
  act(() => result.current.toggle('lane-a'));
  expect([...result.current.unfolded]).toEqual(['lane-a']);
  unmount();
  // A fresh mount (a reload) reads it back.
  const again = renderHook(() => useLaneFolds(b));
  expect([...again.result.current.unfolded]).toEqual(['lane-a']);
  act(() => again.result.current.toggle('lane-a'));
  expect(again.result.current.unfolded.size).toBe(0);
  expect(JSON.parse(localStorage.getItem('sab.unfolded.b1') ?? 'null')).toEqual({});
  // Another board does not share it.
  const other = { ...b, id: 'b2' };
  act(() => again.result.current.toggle('lane-a'));
  expect(renderHook(() => useLaneFolds(other)).result.current.unfolded.size).toBe(0);
});

test('a stored unfold for a lane that reopened is dropped from storage', () => {
  localStorage.setItem('sab.unfolded.b1', JSON.stringify({ 'lane-a': '2026-10-28T21:00:00.000Z', gone: 'x' }));
  const b = board();
  const reopened = structuredClone(b);
  (reopened.lanes[0] as Lane).valueCards[1]!.achieved = null;
  const { result, rerender } = renderHook(({ board }) => useLaneFolds(board), { initialProps: { board: b } });
  expect([...result.current.unfolded]).toEqual(['lane-a']);
  rerender({ board: reopened });
  expect(result.current.unfolded.size).toBe(0);
  expect(JSON.parse(localStorage.getItem('sab.unfolded.b1') ?? 'null')).toEqual({});
  // Closing it again later starts folded.
  rerender({ board: board('2026-10-28T22:39:27.981Z') });
  expect(result.current.unfolded.size).toBe(0);
});

test('malformed or blocked storage means nothing is unfolded', () => {
  localStorage.setItem('sab.unfolded.b1', '{not json');
  expect(renderHook(() => useLaneFolds(board())).result.current.unfolded.size).toBe(0);
  localStorage.setItem('sab.unfolded.b1', '["lane-a"]');
  expect(renderHook(() => useLaneFolds(board())).result.current.unfolded.size).toBe(0);
});

/** Both lanes closed. */
function twoClosed(): Board {
  const b = board();
  b.lanes[1] = {
    ...(b.lanes[1] as Lane),
    valueCards: [{ id: 'v3', title: 'Three', target: null, achieved: achieved('2026-10-28T21:25:25.646Z') }],
  };
  return b;
}

test('toggles in quick succession build on each other, even through an older toggle', () => {
  const b = twoClosed();
  const { result } = renderHook(() => useLaneFolds(b));
  // A click on lane A, then Enter on lane B before anything re-rendered: both calls use the same toggle.
  const toggle = result.current.toggle;
  act(() => {
    toggle('lane-a');
    toggle('lane-b');
  });
  expect([...result.current.unfolded].sort()).toEqual(['lane-a', 'lane-b']);
  act(() => toggle('lane-a'));
  expect([...result.current.unfolded]).toEqual(['lane-b']);
});

test('a toggle re-reads storage first, so another tab’s unfold is kept, and a storage event is followed', () => {
  const b = twoClosed();
  const { result } = renderHook(() => useLaneFolds(b));
  // Another tab unfolds lane B (writes storage behind this tab's back).
  localStorage.setItem('sab.unfolded.b1', JSON.stringify({ 'lane-b': '2026-10-28T21:25:25.646Z' }));
  act(() => result.current.toggle('lane-a'));
  expect([...result.current.unfolded].sort()).toEqual(['lane-a', 'lane-b']);
  expect(Object.keys(JSON.parse(localStorage.getItem('sab.unfolded.b1') ?? '{}')).sort()).toEqual(['lane-a', 'lane-b']);
  // The other tab folds everything; its storage event reaches this tab.
  localStorage.setItem('sab.unfolded.b1', '{}');
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'sab.unfolded.b1' })));
  expect(result.current.unfolded.size).toBe(0);
  // Another tab clears all of storage (key null): followed too.
  act(() => result.current.toggle('lane-a'));
  localStorage.clear();
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })));
  expect(result.current.unfolded.size).toBe(0);
});
