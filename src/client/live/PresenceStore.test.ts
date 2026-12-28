import { describe, expect, test } from 'vitest';
import type { PresenceEntry } from '../../shared/live';
import { PresenceStore } from './PresenceStore';

const entry = (key: string, cardIds: string[] = [], extra: Partial<PresenceEntry> = {}): PresenceEntry => ({
  key,
  name: key,
  kind: key.startsWith('agent:') ? 'agent' : 'person',
  cardIds,
  ...extra,
});

describe('PresenceStore', () => {
  test('forCard returns the same reference when another card changes, so only that card re-renders', () => {
    const store = new PresenceStore(null);
    store.apply([entry('person:a', ['c1']), entry('person:b', ['c2'])]);
    const c1 = store.forCard('c1');
    const c2 = store.forCard('c2');
    store.apply([entry('person:a', ['c1']), entry('person:b', ['c2', 'c3'])]);
    expect(store.forCard('c1')).toBe(c1);
    expect(store.forCard('c2')).toBe(c2);
    expect(store.forCard('c3').map((e) => e.key)).toEqual(['person:b']);
    store.apply([entry('person:a', ['c1']), entry('person:b', ['c2', 'c3']), entry('person:d', ['c2'])]);
    expect(store.forCard('c1')).toBe(c1);
    expect(store.forCard('c2')).not.toBe(c2);
    expect(store.forCard('c2').map((e) => e.key)).toEqual(['person:b', 'person:d']);
    expect(store.forCard('none')).toBe(store.forCard('other'));
  });

  test('subscribers hear only of a change, and cardsWithPresence keeps its reference otherwise', () => {
    const store = new PresenceStore(null);
    let calls = 0;
    store.subscribe(() => calls++);
    store.apply([entry('person:a', ['c1'])]);
    const set = store.cardsWithPresence();
    expect([...set]).toEqual(['c1']);
    store.apply([entry('person:a', ['c1'])]);
    expect(calls).toBe(1);
    expect(store.cardsWithPresence()).toBe(set);
    store.apply([]);
    expect(calls).toBe(2);
  });

  test('I am left out of cards and of the list', () => {
    const store = new PresenceStore('person:me');
    store.apply([entry('person:me', ['c1']), entry('person:a', ['c1'])]);
    expect(store.forCard('c1').map((e) => e.key)).toEqual(['person:a']);
    expect(store.all().map((e) => e.key)).toEqual(['person:a']);
    expect([...store.cardsWithPresence()]).toEqual(['c1']);
  });

  test('clear drops everyone', () => {
    const store = new PresenceStore(null);
    store.apply([entry('person:a', ['c1'])]);
    store.clear();
    expect(store.all()).toEqual([]);
    expect(store.forCard('c1')).toEqual([]);
  });
});
