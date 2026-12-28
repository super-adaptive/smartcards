// One board or canvas command, checked and written the same way whether it comes over REST
// (`POST /api/boards/:id/commands`, `POST /api/canvases/:id/commands`) or MCP (`apply_command`,
// `apply_canvas_command`), so the two can never drift (#57).

import { boardTypeOf } from '../shared/boardTypes/registry';
import type { CanvasCommand } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import { boardCommandNeeds, canvasCommandNeeds } from '../shared/permissions';
import type { Actor, Command, Id } from '../shared/types';
import type { Authorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { ensureOnRoster, loginWrite } from './auth/roster';
import { loginCanvasWrite } from './canvasStore';
import type { Applied, BoardStore } from './store';

/** A command is an object with a string type; the shared apply refuses anything else about its shape as `invalid`. */
function commandOf(command: unknown): { type: string } {
  if (typeof command !== 'object' || command === null || typeof (command as { type?: unknown }).type !== 'string') {
    throw new CommandError('invalid', 'command must be an object with a string type');
  }
  return command as { type: string };
}

/**
 * Applies one board command for a principal: `read` on the board (404 when it is missing or unreadable), every need of
 * the command (the brainstorm own-sticky rule, a cross-board move's other board), the roster join, and the write, whose
 * queue turn asks the guard again (`loginWrite`), so a demotion in between still refuses it.
 */
export async function writeBoardCommand(
  store: BoardStore,
  authorize: Authorize,
  principal: Principal,
  boardId: Id,
  raw: unknown,
  actor: Actor,
  undo = false,
): Promise<Applied> {
  const meta = store.boardMeta(boardId);
  if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
  const scope = { canvasId: meta.canvasId, boardId };
  authorize.authorize(principal, scope, 'read');
  const command = commandOf(raw) as Command;
  // A board viewer's own sticky asks only `read` here when the rule holds now; the turn asks it again.
  const held = store.peek(boardId)?.board;
  const type = held && authorize.viewerWriteType(principal.user, held, command, actor);
  const boardType = held && store.boardTypes.get(boardTypeOf(held));
  authorize.authorizeNeeds(
    principal,
    scope,
    boardCommandNeeds(command, store.otherBoardOf(boardId, command), type, boardType, held),
  );
  await ensureOnRoster(store, boardId, principal.user);
  return store.apply(boardId, command, actor, {
    ...loginWrite(authorize, principal.user),
    ...(undo ? { undo: true } : {}),
  });
}

/** Applies one canvas command for a principal: `read` on the canvas, the command's needs, and the guarded write. */
export async function writeCanvasCommand(
  store: BoardStore,
  authorize: Authorize,
  principal: Principal,
  canvasId: Id,
  raw: unknown,
  actor: Actor,
  undo = false,
) {
  authorize.authorize(principal, { canvasId }, 'read');
  const command = commandOf(raw) as CanvasCommand;
  const onCanvas = (boardId: Id) => store.boardMeta(boardId)?.canvasId === canvasId;
  // The early answer reads a decision's need from the stored link; the guard reads it again in the queue turn.
  const linkOf = (linkId: Id) => store.canvases.link(canvasId, linkId);
  authorize.authorizeNeeds(principal, { canvasId }, canvasCommandNeeds(command, onCanvas, linkOf));
  // Undo and redo say so, as on boards: only they may bring a removed view back with who made it.
  return store.canvases.apply(canvasId, command, actor, {
    ...loginCanvasWrite(authorize, principal.user),
    ...(undo ? { undo: true } : {}),
  });
}
