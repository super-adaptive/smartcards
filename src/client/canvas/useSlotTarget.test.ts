// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { useSlotTarget } from './useSlotTarget';

test('the target is set while dragging, kept as the same object while it does not change, and cleared at the stop', () => {
  const { result } = renderHook(() => useSlotTarget());
  expect(result.current.target).toBeNull();
  act(() => result.current.set({ boardId: 'map', zoneId: 'a', slot: 1 }));
  const first = result.current.target;
  expect(first).toEqual({ boardId: 'map', zoneId: 'a', slot: 1 });
  // Same slot again (every pointer move): no new state.
  act(() => result.current.set({ boardId: 'map', zoneId: 'a', slot: 1 }));
  expect(result.current.target).toBe(first);
  act(() => result.current.set({ boardId: 'map', zoneId: 'a', slot: 2 }));
  expect(result.current.target?.slot).toBe(2);
  // Leaving the columns.
  act(() => result.current.set(null));
  expect(result.current.target).toBeNull();
  act(() => result.current.set({ boardId: 'map', zoneId: 'b', slot: 0 }));
  act(() => result.current.clear());
  expect(result.current.target).toBeNull();
});
