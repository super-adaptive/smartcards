import { describe, expect, test } from 'vitest';
import type { PointerAnchor } from '../../shared/live';
import { applyPointers, type LivePointer } from './useLive';

const a: PointerAnchor = { laneId: 'l', x: 1, dy: 2 };
const batch = (moved: { id: string; key: string; name: string }[], gone: string[] = []) => ({
  t: 'pointers' as const,
  b: 'b1',
  at: 1000,
  moved: moved.map((m) => ({ ...m, a })),
  gone,
});

describe('applyPointers', () => {
  test('never draws my own key (my other tab)', () => {
    const map = new Map<string, LivePointer>();
    expect(applyPointers(map, batch([{ id: 'c1', key: 'person:me', name: 'Me' }]), 'person:me')).toBe(false);
    expect(map.size).toBe(0);
  });

  test('a person with several tabs shows only the one that moved last', () => {
    const map = new Map<string, LivePointer>();
    applyPointers(map, batch([{ id: 'c1', key: 'person:ana', name: 'Ana' }]), 'person:me');
    applyPointers(map, batch([{ id: 'c2', key: 'person:ana', name: 'Ana' }]), 'person:me');
    expect([...map.keys()]).toEqual(['c2']);
    applyPointers(map, batch([{ id: 'c1', key: 'person:ana', name: 'Ana' }]), 'person:me');
    expect([...map.keys()]).toEqual(['c1']);
  });

  test('a rename refreshes the name, and gone removes the connection', () => {
    const map = new Map<string, LivePointer>();
    applyPointers(map, batch([{ id: 'c1', key: 'person:ana', name: 'Ana' }]), null);
    expect(applyPointers(map, batch([{ id: 'c1', key: 'person:ana', name: 'Ana B' }]), null)).toBe(true);
    expect(map.get('c1')?.name).toBe('Ana B');
    expect(applyPointers(map, batch([], ['c1']), null)).toBe(true);
    expect(map.size).toBe(0);
  });
});
