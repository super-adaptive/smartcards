import type { Board, Id, RelationDependency, RelationTypeDef, StatusDef } from './types';

/** The values `RelationTypeDef.dependency` may hold. */
export const RELATION_DEPENDENCIES: readonly RelationDependency[] = ['to-depends', 'from-depends', 'none'];

/** The built-in meaning of a relation or link type id (UR7's fixed rule): `blocks` and `needs` block, nothing else. */
const BUILT_IN: Record<string, { dependency: RelationDependency; blocking: boolean }> = {
  blocks: { dependency: 'to-depends', blocking: true },
  needs: { dependency: 'from-depends', blocking: true },
};

/** Which end of a relation of this type depends on the other; an absent field means the built-in default. */
export function relationDependency(t: Pick<RelationTypeDef, 'id' | 'dependency'>): RelationDependency {
  return t.dependency ?? BUILT_IN[t.id]?.dependency ?? 'none';
}

/** Whether this relation type blocks; never without a direction. An absent field means the built-in default. */
export function relationBlocks(t: Pick<RelationTypeDef, 'id' | 'dependency' | 'blocking'>): boolean {
  return (t.blocking ?? BUILT_IN[t.id]?.blocking ?? false) && relationDependency(t) !== 'none';
}

/** Whether an open card in this status holds up on its own; an absent field means only the status id `blocked`. */
export function statusBlocks(s: Pick<StatusDef, 'id' | 'blocking'>): boolean {
  return s.blocking ?? s.id === 'blocked';
}

/** The waiting and the depended-on end of a pair with this direction; null without a direction. */
export function dependsPair<T>(dependency: RelationDependency, from: T, to: T): { waiting: T; blocker: T } | null {
  if (dependency === 'to-depends') return { waiting: to, blocker: from };
  if (dependency === 'from-depends') return { waiting: from, blocker: to };
  return null;
}

/**
 * A cross-board link's waiting and blocking ends: links keep the fixed `LINK_TYPES` and the built-in meaning, never a
 * board's flags (chain-modes design 3.4). Null for a type that doesn't block.
 */
export function linkWaitingOn<T>(typeId: Id, from: T, to: T): { waiting: T; blocker: T } | null {
  const built = BUILT_IN[typeId];
  return built?.blocking ? dependsPair(built.dependency, from, to) : null;
}

/** The direction of a link type (fixed, as `linkWaitingOn`). */
export function linkDependency(typeId: Id): RelationDependency {
  return BUILT_IN[typeId]?.dependency ?? 'none';
}

interface TypeFlags {
  /** Per relation type id of the board: its direction. */
  dependency: Map<Id, RelationDependency>;
  /** The relation type ids that block. */
  blocking: Set<Id>;
}
const typeFlagsCache = new WeakMap<Board['relationTypes'], TypeFlags>();

/** The board's relation types read once (cached on the identity of `relationTypes`). */
export function relationTypeFlags(board: Pick<Board, 'relationTypes'>): TypeFlags {
  let hit = typeFlagsCache.get(board.relationTypes);
  if (!hit) {
    hit = { dependency: new Map(), blocking: new Set() };
    for (const t of board.relationTypes) {
      hit.dependency.set(t.id, relationDependency(t));
      if (relationBlocks(t)) hit.blocking.add(t.id);
    }
    typeFlagsCache.set(board.relationTypes, hit);
  }
  return hit;
}

/** For a relation of a blocking type of this board, its waiting and blocking ends; null otherwise (unknown types too). */
export function relationWaitingOn<T>(
  board: Pick<Board, 'relationTypes'>,
  typeId: Id,
  from: T,
  to: T,
): { waiting: T; blocker: T } | null {
  const flags = relationTypeFlags(board);
  return flags.blocking.has(typeId) ? dependsPair(flags.dependency.get(typeId) ?? 'none', from, to) : null;
}

const statusCache = new WeakMap<Board['statuses'], Set<Id>>();

/** The status ids of the board that hold a card up on their own (cached on the identity of `statuses`). */
export function blockingStatusIds(board: Pick<Board, 'statuses'>): Set<Id> {
  let hit = statusCache.get(board.statuses);
  if (!hit) {
    hit = new Set(board.statuses.filter(statusBlocks).map((s) => s.id));
    statusCache.set(board.statuses, hit);
  }
  return hit;
}
