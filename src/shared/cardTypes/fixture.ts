import type { CardTypeBehavior, CardTypeManifest, CardTypeRegistry, ReactionResult, RegisteredCardType } from './api';

/**
 * A test-only card type that exercises every capability: field validation, a reaction that patches its own card, a
 * refusal, a board read and a gesture. It is never loaded by the server.
 */
export const fixtureManifest: CardTypeManifest = {
  id: 'fixture',
  name: 'Fixture',
  icon: 'F',
  version: '1',
  fields: [
    { id: 'count', name: 'count', kind: 'integer', min: 0, max: 9 },
    { id: 'moves', name: 'moves', kind: 'integer' },
    { id: 'mates', name: 'mates', kind: 'integer' },
    { id: 'zone', name: 'zone', kind: 'text' },
  ],
};

export const fixtureBehavior: CardTypeBehavior = {
  derive: ({ data }) => ({ double: typeof data.count === 'number' ? data.count * 2 : null }),
  react(event, { card, data, board }): ReactionResult {
    if (event.kind === 'status' && event.to === board.doneStatusId && data.count === 0) {
      return { refuse: 'count first' };
    }
    if (event.kind === 'lane') {
      const mates = board.cards.filter((c) => c.laneId === event.to && c.id !== card.id).length;
      return { patch: { data: { moves: (typeof data.moves === 'number' ? data.moves : 0) + 1, mates } } };
    }
    if (event.kind === 'zone') return { patch: { data: { zone: `${event.from ?? '-'}>${event.to ?? '-'}` } } };
  },
  gestures: [{ key: '+', label: 'Count up', apply: ({ data }) => ({ count: (Number(data.count) || 0) + 1 }) }],
};

export const fixtureType: RegisteredCardType = { manifest: fixtureManifest, behavior: fixtureBehavior };

export function registryOf(...types: RegisteredCardType[]): CardTypeRegistry {
  const byId = new Map(types.map((t) => [t.manifest.id, t]));
  return { get: (id) => byId.get(id) };
}
