// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test } from 'vitest';
import type { ChainMarks } from '../../shared/chain';
import { EMPTY_FILTER } from '../../shared/defaults';
import { cardFixture, makeBoard } from '../../shared/testing';
import type { Id } from '../../shared/types';
import { ChainContext } from './boardContexts';
import { useCardNodes } from './useCardNodes';

afterEach(cleanup);

const board = { ...makeBoard(), cards: ['c1', 'c2', 'c3'].map((id) => cardFixture({ id })) };

const marks = (cards: Map<Id, Set<Id>>, roots = new Map<Id, Set<Id>>(), impacted = new Map<Id, Set<Id>>()) =>
  ({ mode: 'full', cards, roots, impacted, cardCount: 2, rootRefs: [] }) satisfies ChainMarks;

function nodes(chain: ChainMarks | null) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ReactFlowProvider>
      <ChainContext.Provider value={chain}>{children}</ChainContext.Provider>
    </ReactFlowProvider>
  );
  return renderHook(
    () =>
      useCardNodes({
        board,
        focused: true,
        closed: new Set(),
        headerWidth: 200,
        canWrite: true,
        offset: { x: 0, y: 0 },
        lod: 'close',
        savedFilter: EMPTY_FILTER,
        baseline: { kind: 'lastCheckIn' },
        changes: [],
        syncTick: 0,
        walking: false,
        focusCardId: null,
        editingId: undefined,
        popIds: new Set(),
        farColors: new Map(),
      }),
    { wrapper },
  ).result.current;
}

test('a board the chain reaches dims the cards outside it and carries its roots and impacted cards', () => {
  const roots = new Set(['c1']);
  const impacted = new Set(['c2']);
  const reached = nodes(
    marks(new Map([[board.id, new Set(['c1', 'c2'])]]), new Map([[board.id, roots]]), new Map([[board.id, impacted]])),
  );
  expect([...(reached.decor.dimmed ?? [])]).toEqual(['c3']);
  expect(reached.decor.roots).toBe(roots);
  expect(reached.decor.impacted).toBe(impacted);
});

test('a lone selected card, a chain of one, dims the rest of its board', () => {
  const lone = nodes({ ...marks(new Map([[board.id, new Set(['c2'])]])), cardCount: 1 });
  expect([...(lone.decor.dimmed ?? [])].sort()).toEqual(['c1', 'c3']);
  expect(lone.decor.roots).toBeUndefined();
});

test('a board the chain does not reach, or no chain at all, dims and marks nothing', () => {
  const elsewhere = nodes(
    marks(new Map([['elsewhere', new Set(['x', 'y'])]]), new Map([['elsewhere', new Set(['x'])]])),
  ).decor;
  expect(elsewhere.dimmed).toBeUndefined();
  expect(elsewhere.roots).toBeUndefined();
  expect(nodes(null).decor.dimmed).toBeUndefined();
});

test('on a brainstorm board a theme drags only for its board admin; stickies still drag for an editor (R14)', () => {
  const sticky = cardFixture({ id: 's1' });
  const theme = cardFixture({ id: 't1', gathered: [cardFixture({ id: 'g1' })] });
  const brainstorm = { ...makeBoard(), type: 'brainstorm', cards: [sticky, theme] };
  const draggable = (canManageBoard: boolean) => {
    const { result } = renderHook(
      () =>
        useCardNodes({
          board: brainstorm,
          focused: true,
          closed: new Set(),
          headerWidth: 0,
          canWrite: true,
          canManageBoard,
          offset: { x: 0, y: 0 },
          lod: 'close',
          savedFilter: EMPTY_FILTER,
          baseline: { kind: 'lastCheckIn' },
          changes: [],
          syncTick: 0,
          walking: false,
          focusCardId: null,
          editingId: undefined,
          popIds: new Set(),
          farColors: new Map(),
        }),
      { wrapper: ({ children }: { children: ReactNode }) => <ReactFlowProvider>{children}</ReactFlowProvider> },
    );
    return Object.fromEntries(result.current.nodes.map((n) => [n.data.card.id, n.draggable]));
  };
  expect(draggable(false)).toEqual({ s1: true, t1: false });
  expect(draggable(true)).toEqual({ s1: true, t1: true });
});
