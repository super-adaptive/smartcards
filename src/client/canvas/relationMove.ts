import type { Command, Id, Relation } from '../../shared/types';

/**
 * Move one end of a relation to another card: same id and type, one atomic write and one undo step. Null when the drop
 * changes nothing (the card it is already on, or its own other end).
 */
export function reattachCommand(relation: Relation, end: 'from' | 'to', cardId: Id): Command | null {
  if (relation.from === cardId || relation.to === cardId) return null;
  return {
    type: 'batch',
    commands: [
      { type: 'relation.remove', relationId: relation.id },
      { type: 'relation.add', relation: { ...relation, [end]: cardId } },
    ],
  };
}
