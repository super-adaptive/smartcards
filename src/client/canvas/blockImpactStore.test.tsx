// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';
import * as chain from '../../shared/chain';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Board, Id } from '../../shared/types';
import { BlockImpactContext, BlockImpactStore, useBlockImpact } from './blockImpactStore';

const board = (id: Id, cards: string[], blocks: [Id, Id][] = []): Board => ({
  ...makeBoard(),
  id,
  cards: cards.map((spec) => {
    const [cardId, statusId = 'not-started'] = spec.split(':');
    return cardFixture({ id: cardId, statusId });
  }),
  relations: blocks.map(([from, to]) => ({ id: `${from}-${to}`, typeId: 'blocks', from, to })),
});

test('works out nothing until asked, once per input change, and keeps equal sets', () => {
  const spy = vi.spyOn(chain, 'blockImpact');
  const store = new BlockImpactStore();
  const a = board('a', ['x', 'y', 'z'], [['x', 'y']]);
  store.update([a], []);
  expect(spy).not.toHaveBeenCalled();
  const first = store.boardSet('a');
  expect([...first].sort()).toEqual(['x', 'y']);
  store.boardSet('a');
  expect(spy).toHaveBeenCalledTimes(1);
  // A change off the blocked set: a new board object, the same answer, the same set.
  const a2 = { ...a, cards: a.cards.map((c) => (c.id === 'z' ? { ...c, title: 'renamed' } : c)) };
  store.update([a2], []);
  expect(store.boardSet('a')).toBe(first);
  expect(spy).toHaveBeenCalledTimes(2);
  spy.mockRestore();
});

test('a board with the filter off neither subscribes nor computes; on, it follows the store', () => {
  const store = new BlockImpactStore();
  const spy = vi.spyOn(store, 'boardSet');
  store.update([board('a', ['x:blocked', 'y'])], []);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BlockImpactContext.Provider value={store}>{children}</BlockImpactContext.Provider>
  );
  const off = renderHook(() => useBlockImpact('a', false), { wrapper });
  expect(off.result.current).toBeUndefined();
  expect(spy).not.toHaveBeenCalled();
  const on = renderHook(() => useBlockImpact('a', true), { wrapper });
  expect([...(on.result.current ?? [])]).toEqual(['x']);
  act(() => {
    store.update([board('a', ['x', 'y:blocked'])], []);
    store.flush();
  });
  expect([...(on.result.current ?? [])]).toEqual(['y']);
});
