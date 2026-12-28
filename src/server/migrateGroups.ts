import { accountKindOf, isOrgAdmin, type User } from '../shared/accounts';
import { type BoardAccess, boardAccessOf } from '../shared/boardAccess';
import type { CanvasCommand, CanvasDoc } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import type { Actor, Board, Command, Id } from '../shared/types';
import type { View, ViewScope } from '../shared/views';
import {
  clusterScopeOf,
  groupChain,
  groupDescendants,
  LEGACY_DEFAULT_GROUP_ID,
  legacyAccessOf,
  legacyClusterOf,
  legacyGroupsOf,
  type UserGroup,
} from './legacyGroups';
import { MIGRATION_ACTOR } from './migrateRoles';
import type { BoardStore } from './store';

/*
 * The group migration (phase 3b, R20 and R21): the rights PR 5's groups gave are written as board admins, named editors
 * and canvas admins, then the groups, the access list and each board's owning group are retired. They are read from
 * the legacy fields (`legacyGroups`, `legacyAccess`, `legacyClusterId`: `legacyGroups.ts`). Once at open, after
 * `migrateRoles` and `migrateViews`. Every step is an ordinary logged command by `MIGRATION_ACTOR`, skipped when already
 * held, so a rerun writes nothing and a crash part way repeats only what is missing; the legacy data stays until the
 * canvas is complete.
 */

/** A user the lists may name: an account that isn't viewer-kind (R12). Disabled accounts keep their entries (R13). */
const eligible = (users: ReadonlyMap<Id, User>, id: Id) => {
  const user = users.get(id);
  return user !== undefined && accountKindOf(user) !== 'viewer';
};

/** SUPERADMIN at migration time: an organisation admin who can still administer. */
const superadmins = (users: ReadonlyMap<Id, User>) =>
  [...users.values()].filter((u) => isOrgAdmin(u) && !u.disabled).map((u) => u.id);

const byId = (a: Id, b: Id) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A board's access under R21. Its owning group is `legacyClusterId ?? 'default'`, the chain that group and its parents.
 * Admins: every ADMIN along the chain, or every SUPERADMIN when there is none and the board has no admin of its own
 * (`held`, the admins it holds that the migration didn't give it: Ruling F-b). Named editors: every EDITOR along the
 * chain who isn't an admin. Editing is `named` when a group other than the default owns the board and its chain holds
 * an EDITOR. Only accounts the lists may name are listed.
 *
 * R21's creator is left out (ruling T5-c): a board stores no record of who made it (creating one writes no log entry and
 * no stamp), and whoever wrote its first log entry, a roster join or someone else's early write, is not its creator.
 */
export function planBoardAccess(
  groups: readonly UserGroup[],
  board: Pick<Board, 'legacyClusterId'>,
  users: ReadonlyMap<Id, User>,
  held: readonly Id[] = [],
): BoardAccess {
  const owner = legacyClusterOf(board);
  const chain = groupChain(groups, owner);
  const admins = new Set<Id>();
  const editors = new Set<Id>();
  for (const group of chain) {
    for (const m of group.members) {
      if (eligible(users, m.userId)) (m.role === 'admin' ? admins : editors).add(m.userId);
    }
  }
  if (admins.size === 0 && held.length === 0) for (const id of superadmins(users)) admins.add(id);
  const restricted = owner !== LEGACY_DEFAULT_GROUP_ID && chain.some((g) => g.members.some((m) => m.role === 'editor'));
  return {
    admins: [...admins].sort(byId),
    editors: [...editors].filter((id) => !admins.has(id)).sort(byId),
    editing: restricted ? 'named' : 'everyone',
  };
}

/**
 * A canvas's admins under R5: its creator, if the lists may name them, and every SUPERADMIN. The creator is the person
 * of the canvas's creation record (`createdBy`) only, never whoever wrote its first log entry (ruling T5-c).
 */
export function planCanvasAdmins(creator: Id | null, users: ReadonlyMap<Id, User>): Id[] {
  const admins = new Set(superadmins(users));
  if (creator !== null && eligible(users, creator)) admins.add(creator);
  return [...admins].sort(byId);
}

/**
 * The accounts that held canvas VIEWER at most (R21, Ruling F-a): in no group, not an organisation admin, and named on
 * none of the new lists (`listed`), whether or not an access list named them; an account on no list had no right at
 * all. They become viewer-kind; everyone else stays a member. Only ever asked on a store with legacy data.
 */
export function viewerOnly(
  canvases: readonly { groups: readonly UserGroup[] }[],
  users: ReadonlyMap<Id, User>,
  listed: ReadonlySet<Id>,
): Id[] {
  const inGroup = new Set(canvases.flatMap((c) => c.groups.flatMap((g) => g.members.map((m) => m.userId))));
  return [...users.values()]
    .filter(
      (user) => accountKindOf(user) !== 'viewer' && !isOrgAdmin(user) && !inGroup.has(user.id) && !listed.has(user.id),
    )
    .map((user) => user.id)
    .sort(byId);
}

/** Thrown by a queue-turn check when the board or canvas already holds what the write would give: nothing to write. */
class AlreadyHeld extends Error {}

async function skipWhenHeld(write: Promise<unknown>): Promise<void> {
  try {
    await write;
  } catch (e) {
    if (!(e instanceof AlreadyHeld)) throw e;
  }
}

const isMigration = (actor: Actor) =>
  actor.kind === 'agent' && MIGRATION_ACTOR.kind === 'agent' && actor.agentId === MIGRATION_ACTOR.agentId;
const personOf = (actor: Actor | undefined): Id | null => (actor?.kind === 'person' ? actor.personId : null);

/**
 * What the migration still has to carry across on a canvas: groups, an access list, owned boards, cluster views. (A
 * view filter's cluster part needs nothing: it is dropped when the doc is read.)
 */
function holdsLegacy(doc: CanvasDoc, store: BoardStore, boardIds: readonly Id[]): boolean {
  return (
    legacyGroupsOf(doc).some((g) => g.id !== LEGACY_DEFAULT_GROUP_ID || g.members.length > 0) ||
    legacyAccessOf(doc).length > 0 ||
    doc.views.some((v) => clusterScopeOf(v.scope) !== null) ||
    boardIds.some((id) => store.legacyClusterId(id) !== undefined)
  );
}

/**
 * Whether the canvas holds data from before phase 3b: a stored `groups` or `access` (read as `legacyGroups` and
 * `legacyAccess`, even when empty), a board with an owning group, or a cluster view; or the migration began on it and
 * hasn't retired it yet. A canvas made since phase 3b holds none of these.
 */
function preRewrite(store: BoardStore, canvasId: Id, boardIds: readonly Id[]): boolean {
  if (retired(store, canvasId)) return false;
  const doc = store.canvases.get(canvasId);
  if (doc.legacyGroups !== undefined || doc.legacyAccess !== undefined || holdsLegacy(doc, store, boardIds))
    return true;
  return store.canvases.changes(canvasId).some((e) => isMigration(e.actor) && e.command.type === 'canvas.addAdmin');
}

/**
 * Whether a canvas still needs the migration, on a store that holds pre-3b data (Ruling F-b). Not once it is retired.
 * Otherwise when it holds legacy data, has no canvas admin (every canvas from before the roles rewrite), or the
 * migration already began on it; a canvas made since, with its creator as admin and nothing legacy, is left alone, so a
 * later organisation admin is never added to it.
 */
function needsMigration(store: BoardStore, canvasId: Id, boardIds: readonly Id[]): boolean {
  if (retired(store, canvasId)) return false;
  const doc = store.canvases.get(canvasId);
  if (holdsLegacy(doc, store, boardIds) || doc.admins.length === 0) return true;
  return preRewrite(store, canvasId, boardIds);
}

/**
 * Migrates every canvas that needs it, in id order, when the store holds pre-3b data; a store without any (a fresh
 * install, or one migrated to the end) is never touched, so a later organisation admin is added nowhere (Ruling F-b).
 * A second run writes nothing.
 */
export async function migrateGroups(store: BoardStore, log: (line: string) => void = console.warn): Promise<void> {
  const boardsOf = new Map<Id, Id[]>();
  for (const b of store.list()) boardsOf.set(b.canvasId, [...(boardsOf.get(b.canvasId) ?? []), b.id]);
  const canvasIds = store.canvases.list().map((c) => c.id);
  if (!canvasIds.some((id) => preRewrite(store, id, boardsOf.get(id) ?? []))) return;
  const pending = canvasIds.filter((id) => needsMigration(store, id, boardsOf.get(id) ?? []));
  if (pending.length === 0) return;
  const users = new Map((await store.accounts.listUsers()).map((u) => [u.id, u]));
  // Account kinds are set once, before any canvas retires its legacy data: a canvas already retired means they were.
  const kindsDone = canvasIds.some((id) => !pending.includes(id) && retired(store, id));

  for (const canvasId of pending) {
    const boardIds = boardsOf.get(canvasId) ?? [];
    await carryBoards(store, canvasId, boardIds, users);
    await carryCanvasAdmins(store, canvasId, users);
    await carryViews(store, canvasId, boardIds, log);
  }
  if (!kindsDone) await setViewerKinds(store, pending, users, log);
  for (const canvasId of pending) await retire(store, canvasId, boardsOf.get(canvasId) ?? []);
}

const retired = (store: BoardStore, canvasId: Id) =>
  store.canvases.changes(canvasId).some((e) => e.command.type === 'canvas.retireLegacy');

/** Each board's R21 access, entry by entry, skipped when held. A board already retired was done before it retired. */
async function carryBoards(store: BoardStore, canvasId: Id, boardIds: readonly Id[], users: ReadonlyMap<Id, User>) {
  const groups = legacyGroupsOf(store.canvases.get(canvasId));
  for (const boardId of boardIds) {
    if (store.hasLogged(boardId, 'board.retireLegacy')) continue;
    // The board's own admins: those it holds that the migration didn't give it, so a rerun after a crash still
    // gives every SUPERADMIN the fallback.
    const given = new Set(
      store
        .changes(boardId)
        .flatMap((e) => (isMigration(e.actor) && e.command.type === 'board.addAdmin' ? [e.command.userId] : [])),
    );
    const held = boardAccessOf(store.get(boardId)).admins.filter((id) => !given.has(id));
    const plan = planBoardAccess(groups, { legacyClusterId: store.legacyClusterId(boardId) }, users, held);
    const write = (command: Command, held: (a: BoardAccess) => boolean) =>
      skipWhenHeld(
        store.apply(boardId, command, MIGRATION_ACTOR, {
          migration: true,
          check: (board) => {
            if (held(boardAccessOf(board))) throw new AlreadyHeld();
          },
        }),
      );
    for (const userId of plan.admins) {
      await write({ type: 'board.addAdmin', userId }, (a) => a.admins.includes(userId));
    }
    for (const userId of plan.editors) {
      await write({ type: 'board.addEditor', userId }, (a) => a.editors.includes(userId));
    }
    // Never back to everyone: a board restricted since stays restricted.
    if (plan.editing === 'named') {
      await write({ type: 'board.setEditing', editing: 'named' }, (a) => a.editing === 'named');
    }
  }
}

/** The canvas's R5 admins: the person its creation record names, if any, and every SUPERADMIN. */
async function carryCanvasAdmins(store: BoardStore, canvasId: Id, users: ReadonlyMap<Id, User>) {
  const doc = store.canvases.get(canvasId);
  // The default canvas has no creation record (`createdBy` null): it gets the SUPERADMINs.
  const creator = personOf(doc.createdBy?.by);
  for (const userId of planCanvasAdmins(creator, users)) {
    await skipWhenHeld(
      store.canvases.apply(canvasId, { type: 'canvas.addAdmin', userId }, MIGRATION_ACTOR, {
        migration: true,
        check: (d) => {
          if (d.admins.includes(userId)) throw new AlreadyHeld();
        },
      }),
    );
  }
}

/**
 * A cluster view becomes a board view of the first board, in id order, its group owns (directly or through a group
 * below it), keeping its id; one for a group without boards is dropped. (The cluster part of a filter went when the
 * doc was read.) A view is removed before it is added back, so a crash between the two is mended from the log: a cluster view the migration
 * removed and that isn't there is added back.
 */
async function carryViews(store: BoardStore, canvasId: Id, boardIds: readonly Id[], log: (line: string) => void) {
  const doc = store.canvases.get(canvasId);
  const groups = legacyGroupsOf(doc);
  const ownerOf = (boardId: Id) => legacyClusterOf({ legacyClusterId: store.legacyClusterId(boardId) });
  const firstBoard = (groupId: Id): Id | undefined => {
    const owners = groupDescendants(groups, groupId);
    return [...boardIds].sort(byId).find((id) => owners.has(ownerOf(id)));
  };
  const onCanvas = (command: CanvasCommand) =>
    store.canvases.apply(canvasId, command, MIGRATION_ACTOR, { migration: true });
  const addBack = async (view: View, boardId: Id) => {
    const { id, name, target, filter, level } = view;
    try {
      await onCanvas({
        type: 'view.add',
        view: { id, name, target, filter, ...(level ? { level } : {}), scope: { kind: 'board', boardId } },
      });
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      log(`view "${id}": dropped: ${e.message}`);
    }
  };

  const there = new Set(doc.views.map((v) => v.id));
  for (const e of store.canvases.changes(canvasId)) {
    if (!isMigration(e.actor) || e.command.type !== 'view.remove' || e.inverse?.type !== 'view.add') continue;
    const view = e.inverse.view as View;
    const scope = clusterScopeOf(view.scope);
    if (!scope || there.has(view.id)) continue;
    const boardId = firstBoard(scope.groupId);
    if (boardId) {
      await addBack(view, boardId);
      there.add(view.id);
    }
  }

  for (const view of doc.views) {
    const scope = clusterScopeOf(view.scope);
    if (!scope) continue;
    const boardId = firstBoard(scope.groupId);
    await onCanvas({ type: 'view.remove', viewId: view.id, scope: scope as unknown as ViewScope });
    if (boardId) await addBack(view, boardId);
    else log(`view "${view.id}": dropped: group "${scope.groupId}" owns no board`);
  }
}

/** Every account that held canvas VIEWER at most becomes viewer-kind, logged in the organisation log. */
async function setViewerKinds(
  store: BoardStore,
  canvasIds: readonly Id[],
  users: ReadonlyMap<Id, User>,
  log: (line: string) => void,
) {
  const listed = new Set<Id>();
  for (const { id } of store.list()) {
    const access = boardAccessOf({ access: store.boardMeta(id)!.access });
    for (const userId of [...access.admins, ...access.editors]) listed.add(userId);
  }
  for (const { id } of store.canvases.list()) for (const userId of store.canvases.get(id).admins) listed.add(userId);
  const docs = canvasIds.map((id) => ({ groups: legacyGroupsOf(store.canvases.get(id)) }));
  for (const userId of viewerOnly(docs, users, listed)) {
    const result = await store.accounts.setKind(userId, 'viewer', { at: store.now(), actor: MIGRATION_ACTOR });
    if (result.outcome !== 'applied') log(`user "${userId}": not made a viewer: ${result.outcome}`);
  }
}

/** Retires each board's owning group, then the canvas's groups and access list: the canvas is done. */
async function retire(store: BoardStore, canvasId: Id, boardIds: readonly Id[]) {
  for (const boardId of boardIds) {
    if (store.legacyClusterId(boardId) === undefined) continue;
    await skipWhenHeld(
      store.apply(boardId, { type: 'board.retireLegacy' }, MIGRATION_ACTOR, {
        migration: true,
        check: (board) => {
          if (board.legacyClusterId === undefined) throw new AlreadyHeld();
        },
      }),
    );
  }
  const doc = store.canvases.get(canvasId);
  // A canvas with nothing to retire and no admin given stays as it was (the default canvas stays virtual).
  if (!holdsLegacy(doc, store, boardIds) && doc.admins.length === 0) return;
  // Only canvases not yet retired get here (`needsMigration`).
  await store.canvases.apply(canvasId, { type: 'canvas.retireLegacy' }, MIGRATION_ACTOR, { migration: true });
}
