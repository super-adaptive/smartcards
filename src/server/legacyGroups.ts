import type { CanvasDoc } from '../shared/canvas';
import { isObject } from '../shared/json';
import type { Board, Id, Stamp } from '../shared/types';

/*
 * PR 5's user groups, the canvas access list and each board's owning group, as a store written before phase 3b holds
 * them (R20). Nothing but the group migration reads them: a stored `groups` and `access` read as `CanvasDoc.legacyGroups`
 * and `legacyAccess`, a stored `clusterId` as `Board.legacyClusterId`, and the retire commands drop them. What is left
 * here is read-only: the shapes, the chain of a group and its parents, and the replay of the old commands a log may
 * still hold.
 */

/** The group every canvas had: it owned each board without a `clusterId`. */
export const LEGACY_DEFAULT_GROUP_ID = 'default';

export type GroupRole = 'admin' | 'editor';

export interface GroupMember {
  userId: Id;
  role: GroupRole;
}

/** A team, a department or the organisation: a name, an optional parent and members who are each admin or editor. */
export interface UserGroup {
  id: Id;
  name: string;
  /** The group this one sits in, or null at the top. */
  parentId: Id | null;
  /** Sorted by `userId`. */
  members: GroupMember[];
}

/** A user on a canvas access list: VIEWER on the whole canvas. */
export interface CanvasAccess {
  userId: Id;
  grantedBy: Stamp | null;
}

/** A shared view's retired scope: the views of a group, kept until the migration turns it into a board view. */
export interface ClusterScope {
  kind: 'cluster';
  groupId: Id;
}

/** The canvas's legacy groups; none when it never had any or they were retired. */
export function legacyGroupsOf(doc: Pick<CanvasDoc, 'legacyGroups'>): UserGroup[] {
  return Array.isArray(doc.legacyGroups) ? (doc.legacyGroups as UserGroup[]) : [];
}

/** The canvas's legacy access list; empty when it never had one or it was retired. */
export function legacyAccessOf(doc: Pick<CanvasDoc, 'legacyAccess'>): CanvasAccess[] {
  return Array.isArray(doc.legacyAccess) ? (doc.legacyAccess as CanvasAccess[]) : [];
}

/** The group that owned a board: its legacy owner, or the default group. */
export function legacyClusterOf(board: Pick<Board, 'legacyClusterId'>): Id {
  return board.legacyClusterId ?? LEGACY_DEFAULT_GROUP_ID;
}

/** The scope of a stored view when it is a retired cluster scope; null otherwise. */
export function clusterScopeOf(scope: unknown): ClusterScope | null {
  return isObject(scope) && scope.kind === 'cluster' && typeof scope.groupId === 'string'
    ? (scope as unknown as ClusterScope)
    : null;
}

/**
 * A board as storage holds it, its pre-3b owning group read as `legacyClusterId` (R20). Every backend reads boards
 * through this, so a store written before phase 3b, or copied from one by `migrate-storage`, opens and migrates.
 */
export function readStoredBoard(raw: unknown): Board {
  if (!isObject(raw) || !Object.hasOwn(raw, 'clusterId')) return raw as unknown as Board;
  const { clusterId, ...rest } = raw;
  return (clusterId === undefined ? rest : { ...rest, legacyClusterId: clusterId }) as unknown as Board;
}

const byId = (groups: readonly UserGroup[]) => new Map(groups.map((x) => [x.id, x]));

/** The group and its ancestors, nearest first. Ends at a missing parent and at a group it has already seen. */
export function groupChain(groups: readonly UserGroup[], groupId: Id): UserGroup[] {
  const index = byId(groups);
  const chain: UserGroup[] = [];
  const seen = new Set<Id>();
  let at = index.get(groupId);
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    chain.push(at);
    at = at.parentId === null ? undefined : index.get(at.parentId);
  }
  return chain;
}

/** The highest role the user holds in the group or any group above it, or null. */
export function memberRole(groups: readonly UserGroup[], groupId: Id, userId: Id): GroupRole | null {
  let role: GroupRole | null = null;
  for (const group of groupChain(groups, groupId)) {
    const held = group.members.find((m) => m.userId === userId)?.role;
    if (held === 'admin') return 'admin';
    if (held === 'editor') role = 'editor';
  }
  return role;
}

/** The group and every group below it. */
export function groupDescendants(groups: readonly UserGroup[], groupId: Id): Set<Id> {
  const result = new Set<Id>();
  if (!groups.some((x) => x.id === groupId)) return result;
  const queue = [groupId];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (result.has(id)) continue;
    result.add(id);
    for (const x of groups) if (x.parentId === id) queue.push(x.id);
  }
  return result;
}

const LEGACY_CANVAS_COMMANDS = [
  'group.add',
  'group.update',
  'group.remove',
  'group.setMember',
  'group.removeMember',
  'access.grant',
  'access.revoke',
];

const byUserId = (a: { userId: Id }, b: { userId: Id }) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);

/**
 * A logged pre-3b canvas command, replayed onto the legacy fields: a log a crash left ahead of its stored doc may hold
 * one. Null for any other command, which replays as usual. Logged commands were checked when written, so this only
 * repeats their effect.
 */
export function replayLegacyCanvas(doc: CanvasDoc, command: { type: string }): CanvasDoc | null {
  if (!LEGACY_CANVAS_COMMANDS.includes(command.type)) return null;
  const cmd = command as Record<string, unknown> & { type: string };
  const next = structuredClone(doc);
  const groups = legacyGroupsOf(next);
  const group = groups.find((g) => g.id === cmd.groupId);
  switch (cmd.type) {
    case 'group.add': {
      const { id, name, parentId } = cmd.group as UserGroup;
      const members = (cmd.members as GroupMember[] | undefined) ?? [];
      next.legacyGroups = [...groups, { id, name, parentId, members: structuredClone(members) }];
      break;
    }
    case 'group.update':
      if (group) Object.assign(group, cmd.patch);
      next.legacyGroups = groups;
      break;
    case 'group.remove':
      next.legacyGroups = groups.filter((g) => g.id !== cmd.groupId);
      break;
    case 'group.setMember':
      if (group) {
        const others = group.members.filter((m) => m.userId !== cmd.userId);
        group.members = [...others, { userId: cmd.userId as Id, role: cmd.role as GroupRole }].sort(byUserId);
      }
      next.legacyGroups = groups;
      break;
    case 'group.removeMember':
      if (group) group.members = group.members.filter((m) => m.userId !== cmd.userId);
      next.legacyGroups = groups;
      break;
    case 'access.grant': {
      const entry = { userId: cmd.userId as Id, grantedBy: (cmd.grantedBy as Stamp | null | undefined) ?? null };
      next.legacyAccess = [...legacyAccessOf(next).filter((a) => a.userId !== entry.userId), entry].sort(byUserId);
      break;
    }
    case 'access.revoke':
      next.legacyAccess = legacyAccessOf(next).filter((a) => a.userId !== cmd.userId);
      break;
  }
  return next;
}

/** A logged pre-3b `board.setCluster`, replayed onto `legacyClusterId`; null for any other command. */
export function replayLegacyBoard(board: Board, command: { type: string }): Board | null {
  if (command.type !== 'board.setCluster') return null;
  const owner = (command as { clusterId?: unknown }).clusterId;
  const next = structuredClone(board);
  if (typeof owner === 'string' && owner !== LEGACY_DEFAULT_GROUP_ID) next.legacyClusterId = owner;
  else delete next.legacyClusterId;
  return next;
}
