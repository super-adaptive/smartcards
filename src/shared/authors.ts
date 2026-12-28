import type { Actor, Board } from './types';

/** Who wrote or did something: a person by name, an agent as "Claude (agent)", with " for Dylan" when it was asked and the roster knows who. */
export function authorLabel(board: Pick<Board, 'people' | 'agents'>, actor: Actor): string {
  if (actor.kind === 'person') return board.people.find((p) => p.id === actor.personId)?.name ?? actor.personId;
  const name = board.agents.find((a) => a.id === actor.agentId)?.name ?? actor.agentId;
  const asker = actor.initiative === 'request' ? board.people.find((p) => p.id === actor.onBehalfOf)?.name : undefined;
  return `${name} (agent)${asker ? ` for ${asker}` : ''}`;
}
