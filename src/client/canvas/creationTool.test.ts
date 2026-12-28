// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { useCreationTool } from './creationTool';

afterEach(cleanup);

test('plain arm is one-shot', () => {
  const { result } = renderHook(() => useCreationTool({ disabled: false }));
  expect(result.current.tool).toBe('select');
  act(() => result.current.arm('card', false));
  expect(result.current.tool).toBe('card');
  expect(result.current.sticky).toBe(false);
  act(() => result.current.placed());
  expect(result.current.tool).toBe('select');
});

test('sticky arm survives placed()', () => {
  const { result } = renderHook(() => useCreationTool({ disabled: false }));
  act(() => result.current.arm('card', true));
  act(() => result.current.placed());
  act(() => result.current.placed());
  expect(result.current.tool).toBe('card');
  expect(result.current.sticky).toBe(true);
});

test('escape disarms and returns true; second escape returns false', () => {
  const { result } = renderHook(() => useCreationTool({ disabled: false }));
  act(() => result.current.arm('card', true));
  let first = false;
  act(() => {
    first = result.current.escape();
  });
  expect(first).toBe(true);
  expect(result.current.tool).toBe('select');
  expect(result.current.sticky).toBe(false);
  let second = true;
  act(() => {
    second = result.current.escape();
  });
  expect(second).toBe(false);
});

test('disabled forces select', () => {
  const { result, rerender } = renderHook(({ disabled }) => useCreationTool({ disabled }), {
    initialProps: { disabled: false },
  });
  act(() => result.current.arm('card', true));
  rerender({ disabled: true });
  expect(result.current.tool).toBe('select');
  expect(result.current.sticky).toBe(false);
  act(() => result.current.arm('card', false));
  expect(result.current.tool).toBe('select');
  rerender({ disabled: false });
  expect(result.current.tool).toBe('select');
});
