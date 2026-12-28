// Access tools of the MCP server: who is on the organisation, and who may manage or edit a board or a canvas.

import { accountKindOf } from '../../shared/accounts';
import { boardAccessOf, EDITING_VALUES, type Editing } from '../../shared/boardAccess';
import type { Command, Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import { loginWrite } from '../auth/roster';
import type { ToolContext } from '../mcp';
import { type Args, actorOf, reqString, ToolError } from './args';
import { boardArg, canvasApply, canvasArg, demandCanvas } from './canvasTools';

/**
 * A user by account id, else by e-mail (case-insensitive); anything else is passed on as an id, so the command says
 * `no user "<id>"` (R12) or that the id is not on the list.
 */
async function accessUser(ctx: ToolContext, ref: string): Promise<Id> {
  const users = await ctx.store.accounts.listUsers();
  if (users.some((u) => u.id === ref)) return ref;
  const hits = users.filter((u) => u.email !== null && u.email.toLowerCase() === ref.toLowerCase());
  if (hits.length > 1)
    throw new ToolError(`user "${ref}" is ambiguous (several accounts share this e-mail); use its id`);
  return hits[0]?.id ?? ref;
}

/** Every account, for picking a board admin, a named editor or a canvas admin (R19). */
export async function listAccounts(ctx: ToolContext) {
  const users = await ctx.store.accounts.listUsers();
  return {
    people: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      kind: accountKindOf(u),
      disabled: u.disabled,
    })),
  };
}

const BOARD_CHANGES = {
  add_admin: 'board.addAdmin',
  remove_admin: 'board.removeAdmin',
  add_editor: 'board.addEditor',
  remove_editor: 'board.removeEditor',
} as const;

const CHANGE_TEXT = `change must be one of { ${Object.keys(BOARD_CHANGES).join(' | ')}: user } or { editing: ${EDITING_VALUES.map((e) => `"${e}"`).join(' | ')} }`;

/** One change of a board's access per call, by its board admin; the refusals are the board command's own. */
export async function setBoardAccess(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  // Before the user is looked up, so a refused caller learns nothing of the accounts; asked again in the queue turn.
  ctx.authorize.authorize(principal, { canvasId, boardId }, 'manageBoard');
  const change = a.change;
  if (typeof change !== 'object' || change === null || Array.isArray(change)) throw new ToolError(CHANGE_TEXT);
  const entries = Object.entries(change as Record<string, unknown>);
  if (entries.length !== 1) throw new ToolError(CHANGE_TEXT);
  const [key, value] = entries[0]!;
  let command: Command;
  if (key === 'editing') {
    if (!(EDITING_VALUES as readonly unknown[]).includes(value)) throw new ToolError(CHANGE_TEXT);
    command = { type: 'board.setEditing', editing: value as Editing };
  } else if (Object.hasOwn(BOARD_CHANGES, key)) {
    if (typeof value !== 'string' || value.trim() === '') throw new ToolError(CHANGE_TEXT);
    const userId = await accessUser(ctx, value);
    command = { type: BOARD_CHANGES[key as keyof typeof BOARD_CHANGES], userId };
  } else {
    throw new ToolError(CHANGE_TEXT);
  }
  const applied = await ctx.store.apply(
    boardId,
    command,
    actorOf(a, principal),
    loginWrite(ctx.authorize, principal.user),
  );
  return { board: boardId, access: boardAccessOf(applied.board) };
}

/** Adds or removes one canvas admin, by a canvas admin; the refusals are the canvas command's own. */
export async function setCanvasAdmin(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const admin = a.admin;
  if (typeof admin !== 'boolean') throw new ToolError('admin must be true or false');
  const type = admin ? 'canvas.addAdmin' : 'canvas.removeAdmin';
  // Before the user is looked up, so a refused caller learns nothing of the accounts.
  demandCanvas(ctx, principal, canvasId, { type });
  const userId = await accessUser(ctx, reqString(a, 'user'));
  const applied = await canvasApply(ctx, canvasId, { type, userId }, a, principal);
  return { canvas: canvasId, admins: applied.doc.admins };
}
