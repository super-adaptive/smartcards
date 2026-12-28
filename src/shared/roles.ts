import type { User } from './accounts';
import { boardAccessOf } from './boardAccess';
import type { CanvasDoc } from './canvas';
import type { Policies } from './org';
import type { Board, Id } from './types';

/** What a role needs to know about an account. */
export type RoleAccount = Pick<User, 'id' | 'disabled' | 'orgAdmin' | 'kind'>;

export type BoardRole = 'admin' | 'editor' | 'viewer';
export type CanvasRole = 'admin' | 'member' | 'viewer';

export type Action =
  | 'read'
  | 'write'
  | 'manageBoard'
  | 'approveLink'
  | 'manageCanvas'
  | 'createBoard'
  | 'arrangeBoard'
  | 'createCanvas'
  | 'manageOrg'
  | 'serverOnly';

export type Need = { action: Action; on: 'board' | 'canvas' | { boardId: Id } };

/** The account on its own: a member, a viewer-kind account, or null when disabled. Org actions need a member. */
export type AccountLevel = 'member' | 'viewer' | null;

export function accountLevel(account: RoleAccount): AccountLevel {
  if (account.disabled) return null;
  return account.kind === 'viewer' ? 'viewer' : 'member';
}

const isViewerKind = (account: RoleAccount) => account.kind === 'viewer';

/**
 * The role on a board; null for a disabled account. A viewer-kind account is a viewer everywhere. A listed admin is
 * admin; a listed editor, or anyone when editing is open, is editor; the rest read. An organisation admin has the role
 * like any account, and is admin while the emergency override is on. A canvas admin is not a board admin.
 */
export function boardRole(account: RoleAccount, board: Pick<Board, 'access'>, overriding: boolean): BoardRole | null {
  if (account.disabled) return null;
  if (isViewerKind(account)) return 'viewer';
  if (account.orgAdmin === true && overriding) return 'admin';
  const access = boardAccessOf(board);
  if (access.admins.includes(account.id)) return 'admin';
  if (access.editing === 'everyone' || access.editors.includes(account.id)) return 'editor';
  return 'viewer';
}

/** The role on a canvas; null for a disabled account. */
export function canvasRole(
  account: RoleAccount,
  canvas: Pick<CanvasDoc, 'admins'>,
  overriding: boolean,
): CanvasRole | null {
  if (account.disabled) return null;
  if (isViewerKind(account)) return 'viewer';
  if (account.orgAdmin === true && overriding) return 'admin';
  return (canvas.admins ?? []).includes(account.id) ? 'admin' : 'member';
}

const BOARD_RANK: Record<BoardRole, number> = { viewer: 0, editor: 1, admin: 2 };

/** Whether the roles meet what an action needs. `serverOnly` is never met. */
export function allows(
  roles: { board?: BoardRole | null; canvas?: CanvasRole | null; orgAdmin: boolean; account: AccountLevel },
  action: Action,
  policies: Policies,
): boolean {
  const board = roles.board ?? null;
  const canvas = roles.canvas ?? null;
  const atLeast = (role: BoardRole) => board !== null && BOARD_RANK[board] >= BOARD_RANK[role];
  switch (action) {
    case 'read':
      return board !== null || canvas !== null;
    case 'write':
      return atLeast('editor');
    case 'manageBoard':
    case 'approveLink':
      return atLeast('admin');
    case 'manageCanvas':
      return canvas === 'admin';
    case 'createBoard':
      return policies.createBoard === 'canvasAdmins' ? canvas === 'admin' : canvas === 'admin' || canvas === 'member';
    case 'arrangeBoard':
      return board === 'admin' || canvas === 'admin';
    case 'createCanvas':
      return roles.account === 'member' && (roles.orgAdmin || policies.createCanvas === 'members');
    case 'manageOrg':
      return roles.account === 'member' && roles.orgAdmin;
    case 'serverOnly':
      return false;
  }
}
