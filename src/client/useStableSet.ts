import { useRef } from 'react';

/**
 * A set that keeps its identity while its members stay the same. Sets rebuilt on every change to the board would
 * otherwise reach every card through context and render the whole board again.
 */
export function useStableSet<T, S extends ReadonlySet<T>>(next: S): S {
  const last = useRef(next);
  if (last.current !== next && !(last.current.size === next.size && [...next].every((x) => last.current.has(x)))) {
    last.current = next;
  }
  return last.current;
}
