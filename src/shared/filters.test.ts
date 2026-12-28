import { describe, expect, test } from 'vitest';
import { EMPTY_FILTER } from './defaults';
import {
  cardVisibility,
  filterStateErrors,
  MAX_FILTER_IDS,
  NO_OWNER,
  NO_ZONE,
  normalizeFilter,
  provenanceKind,
  relationVisible,
} from './filters';
import { asAgentFor, asAgentSelf, asPerson, cardFixture, makeBoard } from './testing';
import type { Card, FilterState, Id } from './types';

const f = (o: Partial<FilterState>): FilterState => ({ ...EMPTY_FILTER, ...o });

function board() {
  const b = makeBoard();
  b.cards = [
    cardFixture({
      id: 'a',
      statusId: 'blocked',
      typeId: 'risk',
      priority: 1,
      owner: { kind: 'person', id: 'p-dylan' },
    }),
    cardFixture({ id: 'b', statusId: 'done', laneId: 'lane-b', zoneId: 'nice' }),
    cardFixture({ id: 'c', createdBy: { by: asAgentSelf, at: 'x' } }),
    cardFixture({ id: 'd', createdBy: { by: asAgentFor, at: 'x' } }),
  ];
  return b;
}

describe('filters', () => {
  test('hide mode hides filtered statuses; dim mode dims them', () => {
    const b = board();
    const a = b.cards[0]!;
    expect(cardVisibility(b, a, f({ hiddenStatusIds: ['blocked'] }), new Set())).toBe('hidden');
    expect(cardVisibility(b, a, f({ hiddenStatusIds: ['blocked'], mode: 'dim' }), new Set())).toBe('dimmed');
    expect(cardVisibility(b, a, f({ hiddenTypeIds: ['risk'] }), new Set())).toBe('hidden');
    expect(cardVisibility(b, a, f({ priorities: [2, null] }), new Set())).toBe('hidden');
    expect(cardVisibility(b, a, f({ priorities: [1] }), new Set())).toBe('visible');
    expect(cardVisibility(b, a, f({ ownerIds: ['p-dylan'] }), new Set())).toBe('visible');
    expect(cardVisibility(b, b.cards[2]!, f({ ownerIds: ['p-dylan'] }), new Set())).toBe('hidden');
    expect(cardVisibility(b, b.cards[1]!, f({ laneIds: ['lane-a'] }), new Set())).toBe('hidden');
    expect(cardVisibility(b, b.cards[1]!, f({ zoneIds: ['nice'] }), new Set())).toBe('visible');
    expect(cardVisibility(b, a, f({ laneIds: ['unknown'] }), new Set())).toBe('hidden');
  });

  test('owner filter matches the owner within its own roster kind when person and agent ids collide', () => {
    const b = makeBoard();
    b.people.push({ id: 'shared', name: 'Shared', initials: 'SH' });
    b.agents.push({ id: 'shared', name: 'shared-bot' });
    const asPersonOwner = cardFixture({ id: 'p', owner: { kind: 'person', id: 'shared' } });
    const asAgentOwner = cardFixture({ id: 'a', owner: { kind: 'agent', id: 'shared' } });
    const ghost = cardFixture({ id: 'g', owner: { kind: 'agent', id: 'p-dylan' } }); // p-dylan is a person only
    const onlyDylan = f({ ownerIds: ['p-dylan'] });
    expect(cardVisibility(b, ghost, onlyDylan, new Set())).toBe('hidden');
    expect(cardVisibility(b, cardFixture({ owner: { kind: 'person', id: 'p-dylan' } }), onlyDylan, new Set())).toBe(
      'visible',
    );
    const shared = f({ ownerIds: ['shared'] });
    expect(cardVisibility(b, asPersonOwner, shared, new Set())).toBe('visible');
    expect(cardVisibility(b, asAgentOwner, shared, new Set())).toBe('visible');
  });

  test('changedOnly hides unchanged cards; provenance filter matches self-initiated agent cards', () => {
    const b = board();
    expect(cardVisibility(b, b.cards[0]!, f({ changedOnly: true }), new Set(['a']))).toBe('visible');
    expect(cardVisibility(b, b.cards[2]!, f({ changedOnly: true }), new Set(['a']))).toBe('hidden');
    const self = f({ provenance: ['self'] });
    expect(cardVisibility(b, b.cards[2]!, self, new Set())).toBe('visible');
    expect(cardVisibility(b, b.cards[3]!, self, new Set())).toBe('hidden');
    expect(cardVisibility(b, b.cards[0]!, self, new Set())).toBe('hidden');
    expect(provenanceKind(asPerson)).toBe('person');
    expect(provenanceKind(asAgentFor)).toBe('request');
    expect(provenanceKind(asAgentSelf)).toBe('self');
  });

  test('blockedOnly keeps the cards in the blocked set; without the set nothing passes', () => {
    const b = board();
    const blocked = new Set(['a']);
    expect(cardVisibility(b, b.cards[0]!, f({ blockedOnly: true }), new Set(), blocked)).toBe('visible');
    expect(cardVisibility(b, b.cards[1]!, f({ blockedOnly: true }), new Set(), blocked)).toBe('hidden');
    expect(cardVisibility(b, b.cards[1]!, f({ blockedOnly: true, mode: 'dim' }), new Set(), blocked)).toBe('dimmed');
    expect(cardVisibility(b, b.cards[0]!, f({ blockedOnly: true }), new Set())).toBe('hidden');
    expect(cardVisibility(b, b.cards[1]!, f({}), new Set(), blocked)).toBe('visible');
  });

  test('relation hidden when its type is hidden or either end is hidden, shown when an end is only dimmed', () => {
    const rel = { id: 'r', typeId: 'blocks', from: 'a', to: 'b' };
    const vis = (a: string, b: string) =>
      new Map<Id, 'visible' | 'dimmed' | 'hidden'>([
        ['a', a as 'visible'],
        ['b', b as 'visible'],
      ]);
    expect(relationVisible(rel, f({}), vis('visible', 'visible'))).toBe(true);
    expect(relationVisible(rel, f({ hiddenRelationTypeIds: ['blocks'] }), vis('visible', 'visible'))).toBe(false);
    expect(relationVisible(rel, f({}), vis('visible', 'hidden'))).toBe(false);
    expect(relationVisible(rel, f({}), vis('dimmed', 'visible'))).toBe(true);
  });

  test('priority, owner and zone filters can keep the cards that have no value', () => {
    const b = board();
    const [a, , c] = b.cards as [Card, Card, Card];
    const p4 = { ...c, id: 'p4', priority: 4 as const };
    const none = new Set<Id>();
    // hiding only P4 keeps unprioritised cards
    const noP4 = f({ priorities: [1, 2, 3, null] });
    expect(cardVisibility(b, p4, noP4, none)).toBe('hidden');
    expect(cardVisibility(b, c, noP4, none)).toBe('visible');
    expect(cardVisibility(b, a, f({ priorities: [1, 2, 3] }), none)).toBe('visible');
    expect(cardVisibility(b, c, f({ priorities: [1, 2, 3] }), none)).toBe('hidden');
    // owner: Nobody
    expect(cardVisibility(b, c, f({ ownerIds: [NO_OWNER] }), none)).toBe('visible');
    expect(cardVisibility(b, a, f({ ownerIds: [NO_OWNER] }), none)).toBe('hidden');
    expect(cardVisibility(b, a, f({ ownerIds: ['p-dylan'] }), none)).toBe('visible');
    expect(cardVisibility(b, c, f({ ownerIds: ['p-dylan'] }), none)).toBe('hidden');
    // zone: No zone
    const noZone = { ...c, zoneId: null };
    expect(cardVisibility(b, noZone, f({ zoneIds: [NO_ZONE] }), none)).toBe('visible');
    expect(cardVisibility(b, noZone, f({ zoneIds: ['must'] }), none)).toBe('hidden');
  });
});

describe('normalizeFilter', () => {
  test('normalizeFilter fills in defaults and drops malformed values', () => {
    expect(normalizeFilter(undefined)).toEqual(EMPTY_FILTER);
    expect(normalizeFilter({ mode: 'dim' })).toEqual({ ...EMPTY_FILTER, mode: 'dim' });
    const bad = normalizeFilter({
      hiddenStatusIds: 'done',
      priorities: 5,
      mode: 'x',
      changedOnly: 'yes',
      laneIds: ['l'],
    });
    expect(bad).toEqual({ ...EMPTY_FILTER, laneIds: ['l'] });
  });

  test('blockedOnly is written only when on, so filters without it stay as they were', () => {
    expect(normalizeFilter({ blockedOnly: true })).toEqual({ ...EMPTY_FILTER, blockedOnly: true });
    expect('blockedOnly' in normalizeFilter({ blockedOnly: false })).toBe(false);
    expect('blockedOnly' in normalizeFilter({ blockedOnly: 'yes' })).toBe(false);
  });
});

describe('filterStateErrors', () => {
  test("filterStateErrors accepts normalizeFilter's output and refuses wrong types and over-long lists", () => {
    // Well-typed input only: normalizeFilter keeps any list as it is (preflight F5).
    const full: FilterState = {
      hiddenStatusIds: ['done'],
      hiddenTypeIds: ['risk'],
      priorities: [1, null],
      ownerIds: ['p-dylan', NO_OWNER],
      laneIds: ['lane-a'],
      zoneIds: [NO_ZONE],
      provenance: ['person', 'self'],
      changedOnly: true,
      hiddenRelationTypeIds: ['blocks'],
      mode: 'dim',
    };
    expect(filterStateErrors(normalizeFilter(undefined))).toEqual([]);
    expect(filterStateErrors(normalizeFilter(full))).toEqual([]);
    expect(filterStateErrors(normalizeFilter({ laneIds: ['l'], mode: 'dim' }))).toEqual([]);
    expect(filterStateErrors({ ...EMPTY_FILTER, blockedOnly: true })).toEqual([]);
    expect(filterStateErrors({ ...EMPTY_FILTER, blockedOnly: false })).toEqual([]);
    expect(filterStateErrors({ ...EMPTY_FILTER, blockedOnly: 'yes' })).toEqual([
      'filter blockedOnly must be true or false',
    ]);

    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
    expect(filterStateErrors(f({ hiddenStatusIds: ids(MAX_FILTER_IDS) }))).toEqual([]);
    const refused: unknown[] = [
      null,
      'hide',
      [],
      { ...EMPTY_FILTER, hiddenStatusIds: 'done' },
      { ...EMPTY_FILTER, hiddenStatusIds: [1] },
      { ...EMPTY_FILTER, hiddenTypeIds: null },
      { ...EMPTY_FILTER, priorities: [5] },
      { ...EMPTY_FILTER, priorities: 'all' },
      { ...EMPTY_FILTER, ownerIds: [null] },
      { ...EMPTY_FILTER, laneIds: {} },
      { ...EMPTY_FILTER, zoneIds: [3] },
      { ...EMPTY_FILTER, provenance: ['robot'] },
      { ...EMPTY_FILTER, changedOnly: 'yes' },
      { ...EMPTY_FILTER, hiddenRelationTypeIds: [false] },
      { ...EMPTY_FILTER, mode: 'blur' },
      { ...EMPTY_FILTER, mode: undefined },
      { ...EMPTY_FILTER, hiddenStatusIds: ids(MAX_FILTER_IDS + 1) },
      { ...EMPTY_FILTER, ownerIds: ids(MAX_FILTER_IDS + 1) },
    ];
    for (const value of refused) expect(filterStateErrors(value), JSON.stringify(value)).not.toEqual([]);
    expect(MAX_FILTER_IDS).toBe(500);
  });
});
