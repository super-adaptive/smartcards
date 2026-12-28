// The generic command tools of the MCP server (#57): any board or canvas command an agent may send, behind exactly the
// checks of `POST /api/boards/:id/commands` and `POST /api/canvases/:id/commands` (`../commandWrites`).

import type { Principal } from '../auth/oidc';
import { writeBoardCommand, writeCanvasCommand } from '../commandWrites';
import type { ToolContext } from '../mcp';
import { type Args, actorOf, type Json, reqString, ToolError } from './args';

/** The command argument, and no `undo`: an undo over MCP is not offered (it skips custom-type reactions). */
function commandArg(a: Args): unknown {
  if (a.undo !== undefined) throw new ToolError('undo is not available over MCP: send the inverse command instead');
  if (typeof a.command !== 'object' || a.command === null || Array.isArray(a.command)) {
    throw new ToolError('command is required and must be an object with a string type');
  }
  return a.command;
}

/** `apply_command`: one board command (a batch counts as one), as the MCP session's principal and agent actor. */
export async function applyBoardCommandTool(ctx: ToolContext, a: Args, principal: Principal): Promise<Json> {
  const boardId = reqString(a, 'board');
  const command = commandArg(a);
  const applied = await writeBoardCommand(ctx.store, ctx.authorize, principal, boardId, command, actorOf(a, principal));
  return {
    change: applied.change,
    version: applied.board.version,
    ...(applied.summary && { summary: applied.summary }),
    url: ctx.urlFor(boardId),
  };
}

/**
 * `delete_board` and `restore_board`: the board's `board.delete` or `board.restore`, as its board admin or a canvas
 * admin. A deleted board is in no list and not on the canvas; restoring puts it back (its old spot while free).
 */
export async function boardLifecycleTool(
  ctx: ToolContext,
  a: Args,
  principal: Principal,
  type: 'board.delete' | 'board.restore',
): Promise<Json> {
  const boardId = reqString(a, 'board');
  const actor = actorOf(a, principal);
  const applied = await writeBoardCommand(ctx.store, ctx.authorize, principal, boardId, { type }, actor);
  return {
    board: boardId,
    deleted: applied.board.deleted !== undefined,
    change: applied.change,
    ...(type === 'board.restore' ? { url: ctx.urlFor(boardId) } : {}),
  };
}

/** `apply_canvas_command`: one canvas command, as the MCP session's principal and agent actor. */
export async function applyCanvasCommandTool(ctx: ToolContext, a: Args, principal: Principal): Promise<Json> {
  const canvasId = reqString(a, 'canvas');
  const command = commandArg(a);
  const actor = actorOf(a, principal);
  const applied = await writeCanvasCommand(ctx.store, ctx.authorize, principal, canvasId, command, actor);
  return { change: applied.change, version: applied.doc.version };
}
