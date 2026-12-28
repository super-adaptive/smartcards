import type { Stamp } from './types';

/** A plain JSON object: not null, not a list. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep equality of JSON values, ignoring key order; a key holding `undefined` counts as absent (JSON drops it). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined);
  const ka = keys(a);
  return ka.length === keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

/** A `{ by, at }` stamp: an actor with a kind and a time. */
export function isStamp(v: unknown): v is Stamp {
  if (!isObject(v)) return false;
  const { by, at } = v;
  return typeof at === 'string' && isObject(by) && typeof by.kind === 'string';
}
