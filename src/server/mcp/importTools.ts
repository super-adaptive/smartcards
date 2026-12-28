// import_document (#54): the same import as REST's, for an agent: into a board, or as a new board on a canvas.

import type { Principal } from '../auth/oidc';
import { importIntoBoard, importNewBoard } from '../import/service';
import type { ToolContext } from '../mcp';
import { type Args, actorOf, type Json } from './args';
import { boardArg, canvasArg } from './canvasTools';

export async function importDocument(ctx: ToolContext, a: Args, principal: Principal): Promise<Json> {
  if (a.board !== undefined && a.board !== null) {
    const { boardId } = boardArg(ctx, a, principal);
    const r = await importIntoBoard(ctx.store, ctx.authorize, principal, boardId, a, actorOf(a, principal));
    return { ...r.plan, url: ctx.urlFor(boardId) } as unknown as Json;
  }
  const canvasId = canvasArg(ctx, a, principal);
  const r = await importNewBoard(ctx.store, ctx.authorize, principal, canvasId, a, actorOf(a, principal));
  return { ...r.plan, ...(r.plan.boardId ? { url: ctx.urlFor(r.plan.boardId) } : {}) } as unknown as Json;
}
