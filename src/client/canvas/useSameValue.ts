import { useRef } from 'react';
import { sameValue } from '../../shared/json';

/**
 * The same value as last time while the new one equals it by value (the canvas doc is cloned on every change). The
 * comparison runs once per new input reference, not on every render that passes the same one.
 */
export function useSameValue<T>(value: T, equal: (a: T, b: T) => boolean = sameValue): T {
  const last = useRef({ raw: value, kept: value });
  if (last.current.raw !== value) {
    last.current = { raw: value, kept: equal(last.current.kept, value) ? last.current.kept : value };
  }
  return last.current.kept;
}
