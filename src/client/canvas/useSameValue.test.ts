// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { useSameValue } from './useSameValue';

test('compares once per new reference, however often it renders with the same one', () => {
  const equal = vi.fn((a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]));
  const first = [1, 2];
  const { result, rerender } = renderHook(({ v }) => useSameValue(v, equal), { initialProps: { v: first } });
  for (let i = 0; i < 5; i++) rerender({ v: first });
  expect(equal).not.toHaveBeenCalled();
  const clone = [1, 2];
  rerender({ v: clone });
  for (let i = 0; i < 5; i++) rerender({ v: clone });
  expect(equal).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(first);
  rerender({ v: [1, 3] });
  expect(result.current).toEqual([1, 3]);
});
