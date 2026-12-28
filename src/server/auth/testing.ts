// Test fixtures only: signs a stored user in, and gives a role through the access lists, so tests that write under login can.

import type { AccessStamp, User } from '../../shared/accounts';
import { boardAccessOf } from '../../shared/boardAccess';
import { DEFAULT_CANVAS_ID } from '../../shared/canvas';
import type { Id } from '../../shared/types';
import { MIGRATION_ACTOR } from '../migrateRoles';
import type { BoardStore } from '../store';
import { SESSION_COOKIE } from './sessions';

/**
 * Stores the user and starts a real session for them, as a member who reads everything and edits every open board
 * until given more (`giveRole`, or the access commands); the value is the request's Cookie header.
 */
export async function signIn(
  store: BoardStore,
  sessions: { start(userId: Id): Promise<string> },
  user: User,
): Promise<string> {
  await store.accounts.putUser(user);
  return `${SESSION_COOKIE}=${await sessions.start(user.id)}`;
}

/** Makes the user a board admin of the board, as the migration agent, unless they are one. */
export async function makeBoardAdmin(store: BoardStore, boardId: Id, userId: Id): Promise<void> {
  if (boardAccessOf(store.get(boardId)).admins.includes(userId)) return;
  await store.apply(boardId, { type: 'board.addAdmin', userId }, MIGRATION_ACTOR);
}

/** Makes the user a canvas admin of the canvas, as the migration agent, unless they are one. */
export async function makeCanvasAdmin(store: BoardStore, canvasId: Id, userId: Id): Promise<void> {
  if (store.canvases.get(canvasId).admins.includes(userId)) return;
  await store.canvases.apply(canvasId, { type: 'canvas.addAdmin', userId }, MIGRATION_ACTOR);
}

/**
 * A role on a canvas through the new access lists, all as the migration agent: `superadmin` is the organisation admin
 * flag, canvas admin and board admin of every board on the canvas now; `admin` board admin of every board on it now;
 * `editor` a member, who edits every open board; `viewer` the viewer kind. A role already held is left as it is, so a
 * fixture may give it twice. Boards made later get admins from their own creation.
 */
export async function giveRole(
  store: BoardStore,
  userId: Id,
  role: 'superadmin' | 'admin' | 'editor' | 'viewer',
  canvasId: Id = DEFAULT_CANVAS_ID,
): Promise<void> {
  const stamp: AccessStamp = { at: store.now(), actor: MIGRATION_ACTOR };
  if (role === 'viewer') {
    const change = await store.accounts.setKind(userId, 'viewer', stamp);
    if (change.outcome !== 'applied') throw new Error(`user "${userId}" could not be made a viewer`);
    return;
  }
  if (role === 'editor') return;
  if (role === 'superadmin') {
    await makeOrgAdmin(store, userId);
    await makeCanvasAdmin(store, canvasId, userId);
  }
  for (const b of store.list()) if (b.canvasId === canvasId) await makeBoardAdmin(store, b.id, userId);
}

/** The organisation admin flag alone (`markMigrated`, or `changeAccess` once the flag is written), as the migration agent. */
export async function makeOrgAdmin(store: BoardStore, userId: Id): Promise<void> {
  const stamp: AccessStamp = { at: store.now(), actor: MIGRATION_ACTOR };
  const user = await store.accounts.markMigrated(userId, true, stamp);
  if (!user) throw new Error(`user "${userId}" not found`);
  if (user.orgAdmin !== true) {
    const change = await store.accounts.changeAccess(userId, { orgAdmin: true }, stamp);
    if (change.outcome !== 'applied') throw new Error(`user "${userId}" could not be made an organisation admin`);
  }
}
