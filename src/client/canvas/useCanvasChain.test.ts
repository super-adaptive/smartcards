// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { type CanvasLink, LINK_TYPES } from '../../shared/links';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Id } from '../../shared/types';
import { useCanvasChain } from './useCanvasChain';

const board = (id: Id, ids: Id[], relations: Board['relations'] = []): Board => ({
  ...makeBoard(),
  id,
  cards: ids.map((c) => cardFixture({ id: c })),
  relations,
});
const link = (id: Id, from: [Id, Id], to: [Id, Id], state: CanvasLink['state'] = 'active'): CanvasLink => ({
  id,
  typeId: LINK_TYPES[0]?.id ?? '',
  from: { boardId: from[0], cardId: from[1] },
  to: { boardId: to[0], cardId: to[1] },
  state,
  askedFrom: 'from',
  approval: null,
  createdBy: { by: asPerson, at: '2026-11-08T10:00:00.000Z' },
  decidedBy: null,
});
const rel = (id: Id, from: Id, to: Id) => ({ id, from, to, typeId: 'blocks' }) as Board['relations'][number];
const sorted = (s: ReadonlySet<Id> | undefined) => [...(s ?? [])].sort();

const root = { boardId: 'a', cardId: 'a1' };

test('null for no root; a lone card is a chain of one', () => {
  const boards = [board('a', ['a1', 'a2']), board('b', ['b1'])];
  expect(renderHook(() => useCanvasChain(boards, [], null)).result.current).toBeNull();
  // Neither no link, a link that misses the root nor a pending one takes a lone card anywhere.
  for (const links of [[], [link('l', ['a', 'a2'], ['b', 'b1'])], [link('l', ['a', 'a1'], ['b', 'b1'], 'pending')]]) {
    const marks = renderHook(() => useCanvasChain(boards, links, root)).result.current;
    expect(marks?.cardCount).toBe(1);
    expect([...(marks?.cards ?? [])].map(([id, ids]) => [id, [...ids]])).toEqual([['a', ['a1']]]);
    expect(marks?.roots.size).toBe(0);
    expect(marks?.impacted.size).toBe(0);
  }
});

test('computes for a board without links', () => {
  const boards = [board('a', ['a1', 'a2', 'a3'], [rel('r1', 'a1', 'a2')]), board('b', ['b1'])];
  const marks = renderHook(() => useCanvasChain(boards, [], root)).result.current;
  expect(sorted(marks?.cards.get('a'))).toEqual(['a1', 'a2']);
  expect(marks?.cards.has('b')).toBe(false);
  expect(sorted(marks?.roots.get('a'))).toEqual(['a1']);
  expect(sorted(marks?.impacted.get('a'))).toEqual(['a2']);
});

test('the chain crosses an active link, downstream and upstream only', () => {
  const boards = [
    board('a', ['a1', 'a2']),
    // x is a sibling over relates-to; a sibling that blocks b2 would join the chain as one of its blockers.
    board('b', ['b1', 'b2', 'x'], [rel('r1', 'b1', 'b2'), { ...rel('r2', 'x', 'b2'), typeId: 'relates-to' }]),
  ];
  const { result } = renderHook(() => useCanvasChain(boards, [link('l', ['a', 'a1'], ['b', 'b1'])], root));
  expect(sorted(result.current?.cards.get('b'))).toEqual(['b1', 'b2']);
  expect(sorted(result.current?.cards.get('a'))).toEqual(['a1']);
});

// R blocks W and B blocks W; selecting R brings B in, a second root off R's own line.
const blockers = (bStatus?: Id) => {
  const b = board('a', ['R', 'W', 'B'], [rel('r1', 'R', 'W'), rel('r2', 'B', 'W')]);
  return [{ ...b, cards: b.cards.map((c) => (c.id === 'B' && bStatus ? { ...c, statusId: bStatus } : c)) }];
};
const selectR = { boardId: 'a', cardId: 'R' };

test('the mode is part of the key: switching it recomputes, keeping it keeps the result', () => {
  const boards = blockers();
  const { result, rerender } = renderHook(
    (p: { mode: 'full' | 'up' | 'down' }) => useCanvasChain(boards, [], { boardId: 'a', cardId: 'W' }, p.mode),
    { initialProps: { mode: 'full' } },
  );
  expect(result.current?.mode).toBe('full');
  rerender({ mode: 'down' });
  expect(result.current?.mode).toBe('down');
  expect(sorted(result.current?.cards.get('a'))).toEqual(['W']);
  const down = result.current;
  rerender({ mode: 'down' });
  expect(result.current).toBe(down);
  rerender({ mode: 'up' });
  expect(sorted(result.current?.cards.get('a'))).toEqual(['B', 'R', 'W']);
});

test('a blocker off the selected card’s line joins the chain', () => {
  const marks = renderHook(() => useCanvasChain(blockers(), [], selectR)).result.current;
  expect(sorted(marks?.cards.get('a'))).toEqual(['B', 'R', 'W']);
  expect(sorted(marks?.roots.get('a'))).toEqual(['B', 'R']);
  expect(marks?.rootRefs).toEqual([
    { boardId: 'a', cardId: 'R' },
    { boardId: 'a', cardId: 'B' },
  ]);
});

test('recomputes when a card status changes', () => {
  const { result, rerender } = renderHook((p: { boards: Board[] }) => useCanvasChain(p.boards, [], selectR), {
    initialProps: { boards: blockers() },
  });
  expect(sorted(result.current?.roots.get('a'))).toEqual(['B', 'R']);
  // B turns Done: it no longer holds W up, so it leaves the roots (and the chain it had joined as a blocker).
  rerender({ boards: blockers('done') });
  expect(sorted(result.current?.roots.get('a'))).toEqual(['R']);
  expect(sorted(result.current?.cards.get('a'))).toEqual(['R', 'W']);
});

test('keeps set identity while the marks are equal', () => {
  const links = [link('l', ['a', 'a1'], ['b', 'b1'])];
  const make = (extra: Board['relations'] = []) => [board('a', ['a1']), board('b', ['b1', 'b2'], extra)];
  const { result, rerender } = renderHook(
    (p: { boards: Board[]; links: CanvasLink[] }) => useCanvasChain(p.boards, p.links, root),
    { initialProps: { boards: make(), links } },
  );
  const first = result.current;
  expect(first).not.toBeNull();
  // Everything new but equal, as every remote change makes it: the same marks object.
  rerender({ boards: structuredClone(make()), links: structuredClone(links) });
  expect(result.current).toBe(first);
  // A relation off the chain: the same marks. One on it: new marks, and board a's sets are the same objects.
  rerender({ boards: make([rel('r0', 'b2', 'b2')]), links });
  expect(result.current).toBe(first);
  rerender({ boards: make([rel('r1', 'b1', 'b2')]), links });
  const next = result.current;
  expect(next).not.toBe(first);
  expect(next?.cards.get('a')).toBe(first?.cards.get('a'));
  expect(next?.roots.get('a')).toBe(first?.roots.get('a'));
  expect(next?.cards.get('b')).not.toBe(first?.cards.get('b'));
});
