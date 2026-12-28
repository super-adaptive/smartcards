// render_board (#56): a board, or one lane of it, as a PNG image for the agent to look at.

import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { MAX_SCALE, MIN_SCALE, renderBoard } from '../render';
import { type Args, laneId, optNumber, optString, ToolError } from './args';
import { boardArg } from './canvasTools';

/** A tool result the MCP wrapper sends as one image content block instead of JSON text. */
export interface McpImage {
  mcpImage: { data: string; mimeType: string };
}
export const isMcpImage = (v: unknown): v is McpImage =>
  typeof v === 'object' && v !== null && 'mcpImage' in v && typeof (v as McpImage).mcpImage?.data === 'string';

export async function renderBoardTool(ctx: ToolContext, a: Args, principal: Principal): Promise<McpImage> {
  const { boardId } = boardArg(ctx, a, principal);
  const board = ctx.store.get(boardId);
  const scale = optNumber(a, 'scale') ?? 0.5;
  if (scale < MIN_SCALE || scale > MAX_SCALE) throw new ToolError(`scale must be from ${MIN_SCALE} to ${MAX_SCALE}`);
  if (a.problems !== undefined && typeof a.problems !== 'boolean')
    throw new ToolError('problems must be true or false');
  const lane = optString(a, 'lane');
  const out = await renderBoard(board, 'png', scale, {
    ...(lane !== undefined && { laneId: laneId(board, lane) }),
    problems: a.problems === true,
  });
  return { mcpImage: { data: Buffer.from(out.body as Uint8Array).toString('base64'), mimeType: 'image/png' } };
}
