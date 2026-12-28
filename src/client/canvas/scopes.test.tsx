// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { type BoardScope, ScopeRegistry, ScopeRegistryContext, useBoardScope } from './scopes';

afterEach(cleanup);

const scopeOf = (board: Board) => ({ board }) as unknown as BoardScope;
const lookupsOf = (s: BoardScope) => s.lookups;

function TitleProbe({ seen }: { seen: string[] }) {
  const scope = useBoardScope('a');
  seen.push(scope?.board.title ?? 'none');
  return null;
}

function LookupsProbe({ renders }: { renders: { count: number } }) {
  useBoardScope('a', lookupsOf);
  renders.count++;
  return null;
}

test("useBoardScope('a') renders again when a is set, not when b is", () => {
  const registry = new ScopeRegistry();
  const a = makeBoard();
  a.id = 'a';
  const b = makeBoard();
  b.id = 'b';
  registry.set('a', scopeOf(a));
  registry.set('b', scopeOf(b));
  const seen: string[] = [];
  render(
    <ScopeRegistryContext.Provider value={registry}>
      <TitleProbe seen={seen} />
    </ScopeRegistryContext.Provider>,
  );
  expect(seen).toEqual([a.title]);
  act(() => registry.set('b', scopeOf({ ...b, title: 'B2' })));
  expect(seen).toEqual([a.title]);
  act(() => registry.set('a', scopeOf({ ...a, title: 'A2' })));
  expect(seen).toEqual([a.title, 'A2']);
});

test('a selector renders again only when what it selects changes', () => {
  const registry = new ScopeRegistry();
  const board = makeBoard();
  const lookups = { statuses: [], types: [], people: [], agents: [] };
  registry.set('a', { board, lookups } as unknown as BoardScope);
  const renders = { count: 0 };
  render(
    <ScopeRegistryContext.Provider value={registry}>
      <LookupsProbe renders={renders} />
    </ScopeRegistryContext.Provider>,
  );
  act(() => registry.set('a', { board: { ...board }, lookups } as unknown as BoardScope));
  expect(renders.count).toBe(1);
  act(() => registry.set('a', { board, lookups: { ...lookups } } as unknown as BoardScope));
  expect(renders.count).toBe(2);
});

test('subscribeAll hears every board, and delete', () => {
  const registry = new ScopeRegistry();
  const heard: number[] = [];
  const off = registry.subscribeAll(() => heard.push(registry.version()));
  registry.set('a', scopeOf(makeBoard()));
  registry.set('b', scopeOf(makeBoard()));
  registry.delete('a');
  expect(heard).toEqual([1, 2, 3]);
  expect(registry.get('a')).toBeUndefined();
  off();
  registry.delete('b');
  expect(heard).toHaveLength(3);
});
