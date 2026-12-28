import { createBoard } from './defaults';
import type { Actor, Board, Card } from './types';

export const asPerson: Actor = { kind: 'person', personId: 'p-dylan' };
export const asAgentSelf: Actor = { kind: 'agent', agentId: 'a-bot', initiative: 'self' };
export const asAgentFor: Actor = { kind: 'agent', agentId: 'a-bot', initiative: 'request', onBehalfOf: 'p-dylan' };

export function makeBoard(): Board {
  const board = createBoard('b1', 'Test board');
  board.lanes = [
    { id: 'lane-a', title: 'Lane A', height: 240, valueCards: [] },
    { id: 'lane-b', title: 'Lane B', height: 240, valueCards: [] },
  ];
  board.zones = [
    { id: 'must', name: 'Must', x: 0, width: 900 },
    { id: 'nice', name: 'Nice', x: 900, width: 500 },
  ];
  board.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
  board.agents = [{ id: 'a-bot', name: 'feeds-bot' }];
  return board;
}

export function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    laneId: 'lane-a',
    zoneId: 'must',
    x: 0,
    y: 0,
    title: 'Card',
    typeId: null,
    statusId: 'not-started',
    previousStatusId: null,
    priority: null,
    owner: null,
    description: '',
    fields: {},
    notes: [],
    link: null,
    createdBy: { by: asPerson, at: '2026-10-28T20:00:00.000Z' },
    updatedAt: '2026-10-28T20:00:00.000Z',
    ...overrides,
  };
}

/** Deterministic context: fresh id counter per call (`id-1`, `id-2`, …) and a fixed clock. */
export function ctx(n = 0) {
  let counter = 0;
  return { now: `2026-10-28T20:00:0${n}.000Z`, newId: () => `id-${++counter}` };
}
