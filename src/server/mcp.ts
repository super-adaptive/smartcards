// MCP (Streamable HTTP, plain JSON responses) on top of the board store: the same operations as the REST API,
// exposed as tools so an agent can read the board and write cards with honest provenance.

import type { CardTypeRegistry } from '../shared/cardTypes/api';
import { CommandError } from '../shared/commands';
import { deniedMessage } from '../shared/permissions';
import type { Id } from '../shared/types';
import { type Authorize, RoleDenied } from './auth/authorize';
import type { Auth, Principal } from './auth/oidc';
import type { LiveHub } from './live/hub';
import { listAccounts, setBoardAccess, setCanvasAdmin } from './mcp/accessTools';
import { type Args, type Json, optString, RpcError, ToolError } from './mcp/args';
import { batchTool } from './mcp/batchTools';
import { getBoard } from './mcp/boardReadTools';
import { boardTool } from './mcp/boardTools';
import { closeSession, createBrainstorm, proposeTheme, withdrawProposal } from './mcp/brainstormTools';
import { canvasArg, getCanvas, moveArea, placeBoard, removeArea, setArea } from './mcp/canvasTools';
import { cloneCard, moveCardToBoard, removeClone } from './mcp/cloneTools';
import { applyBoardCommandTool, applyCanvasCommandTool, boardLifecycleTool } from './mcp/commandTools';
import { searchIcons } from './mcp/iconTools';
import { importDocument } from './mcp/importTools';
import { createLane, deleteLane, setLane } from './mcp/laneTools';
import { fitBoard, tidyLaneTool } from './mcp/layoutTools';
import { addLink, decideLink, listLinks, removeLink, retypeLink, reverseLink } from './mcp/linkTools';
import { isMcpImage, renderBoardTool } from './mcp/renderTools';
import { INSTRUCTIONS, TOOLS } from './mcp/schema';
import { addStoryColumn, createStoryMap, placeStory, releaseSlice, setSlice } from './mcp/storyMapTools';
import { TEMPLATE_TOOL_NAMES, templateTool } from './mcp/templateTools';
import { TRACKER_TOOL_NAMES, trackerTool } from './mcp/trackerTools';
import { upsertCard } from './mcp/upsertTools';
import { listViews, removeView, saveView } from './mcp/viewTools';
import { notingWarnings, withWarnings } from './mcp/warnings';
import { getBurndown, getBurnup, removeWidget, setWidget } from './mcp/widgetTools';
import type { BoardStore } from './store';
import type { TemplateService } from './templates/service';
import type { TrackerService } from './trackers/service';

const VERSIONS = ['2025-06-18', '2025-03-26'];
/** JSON-RPC's range for server errors. */
const ACCESS_ENDED = -32001;

export interface McpOptions {
  baseUrl: string;
  /** The server's one guard, shared with REST and the live socket. */
  authorize: Authorize;
  auth: Pick<Auth, 'authenticateToken'>;
  live?: Pick<LiveHub, 'setAgentPresence'>;
  /** The loaded card types, to resolve and version type data. */
  cardTypes?: CardTypeRegistry;
  /** Issue tracker connections, import and export; without it the tracker tools answer that none is set up. */
  trackers?: TrackerService;
  /** Organisation board templates; without it the template tools answer that none is set up. */
  templates?: TemplateService;
}

/** What the tools share: the store, the guard, the options and the link to a board or card. */
export interface ToolContext {
  store: BoardStore;
  authorize: Authorize;
  opts: McpOptions;
  urlFor(boardId: Id, cardId?: Id): string;
}

export function createMcpHandler(
  store: BoardStore,
  opts: McpOptions,
): (req: Request, principal: Principal) => Promise<Response> {
  const urlFor = (boardId: Id, cardId?: Id) =>
    `${opts.baseUrl}/?board=${encodeURIComponent(boardId)}${cardId ? `&card=${encodeURIComponent(cardId)}` : ''}`;
  const ctx: ToolContext = { store: notingWarnings(store), authorize: opts.authorize, opts, urlFor };

  async function callTool(name: string, a: Args, principal: Principal): Promise<Json> {
    if (!TOOLS.some((t) => t.name === name)) throw new RpcError(-32602, `unknown tool ${name}`);
    // Every tool asks the guard (design, MCP): lists show only what the token's owner can read (call 26), and the
    // tools below ask for read, then for their command's needs, inside them.
    const readable = ctx.authorize.readableCanvases(principal);
    if (name === 'list_canvases') return ctx.store.canvases.list().filter((c) => readable(c.id));
    if (name === 'search_icons') return searchIcons(a);
    if (name === 'list_boards') {
      const canvas = optString(a, 'canvas');
      if (a.archived !== undefined && typeof a.archived !== 'boolean')
        throw new ToolError('archived must be a boolean');
      // Archived boards (brainstorm §9) only when asked for.
      const boards = a.archived === true ? ctx.store.list() : ctx.store.list().filter((b) => !b.archived);
      if (canvas === undefined) return boards.filter((b) => readable(b.canvasId));
      // Asked first, so a canvas the caller can't read answers exactly as a missing one.
      ctx.authorize.authorize(principal, { canvasId: canvas }, 'read');
      if (!ctx.store.canvases.has(canvas)) throw new ToolError(`canvas "${canvas}" not found`);
      return boards.filter((b) => b.canvasId === canvas);
    }
    if (name === 'get_canvas') return getCanvas(ctx, canvasArg(ctx, a, principal));
    if (name === 'set_area') return setArea(ctx, a, principal);
    if (name === 'move_area') return moveArea(ctx, a, principal);
    if (name === 'remove_area') return removeArea(ctx, a, principal);
    if (name === 'place_board') return placeBoard(ctx, a, principal);
    if (name === 'list_views') return listViews(ctx, a, principal);
    if (name === 'save_view') return saveView(ctx, a, principal);
    if (name === 'remove_view') return removeView(ctx, a, principal);
    if (name === 'list_links') return listLinks(ctx, a, principal);
    if (name === 'add_link') return addLink(ctx, a, principal);
    if (name === 'decide_link') return decideLink(ctx, a, principal);
    if (name === 'remove_link') return removeLink(ctx, a, principal);
    if (name === 'reverse_link') return reverseLink(ctx, a, principal);
    if (name === 'retype_link') return retypeLink(ctx, a, principal);
    if (name === 'get_board') return getBoard(ctx, a, principal);
    if (name === 'upsert_card') return upsertCard(ctx, a, principal);
    if (name === 'import_document') return importDocument(ctx, a, principal);
    if (name === 'batch') return batchTool(ctx, a, principal);
    if (name === 'render_board') return renderBoardTool(ctx, a, principal);
    if (name === 'fit_board') return fitBoard(ctx, a, principal);
    if (name === 'tidy_lane') return tidyLaneTool(ctx, a, principal);
    if (name === 'create_lane') return createLane(ctx, a, principal);
    if (name === 'set_lane') return setLane(ctx, a, principal);
    if (name === 'delete_lane') return deleteLane(ctx, a, principal);
    if (name === 'apply_command') return applyBoardCommandTool(ctx, a, principal);
    if (name === 'apply_canvas_command') return applyCanvasCommandTool(ctx, a, principal);
    if (name === 'delete_board') return boardLifecycleTool(ctx, a, principal, 'board.delete');
    if (name === 'restore_board') return boardLifecycleTool(ctx, a, principal, 'board.restore');
    if (name === 'clone_card') return cloneCard(ctx, a, principal);
    if (name === 'move_card_to_board') return moveCardToBoard(ctx, a, principal);
    if (name === 'remove_clone') return removeClone(ctx, a, principal);
    if (name === 'create_story_map') return createStoryMap(ctx, a, principal);
    if (name === 'add_story_column') return addStoryColumn(ctx, a, principal);
    if (name === 'place_story') return placeStory(ctx, a, principal);
    if (name === 'set_slice') return setSlice(ctx, a, principal);
    if (name === 'release_slice') return releaseSlice(ctx, a, principal);
    if (name === 'create_brainstorm') return createBrainstorm(ctx, a, principal);
    if (name === 'propose_theme') return proposeTheme(ctx, a, principal);
    if (name === 'withdraw_proposal') return withdrawProposal(ctx, a, principal);
    if (name === 'close_session') return closeSession(ctx, a, principal);
    if (name === 'set_board_access') return setBoardAccess(ctx, a, principal);
    if (name === 'set_canvas_admin') return setCanvasAdmin(ctx, a, principal);
    if (name === 'set_widget') return setWidget(ctx, a, principal);
    if (name === 'remove_widget') return removeWidget(ctx, a, principal);
    if (name === 'get_burnup') return getBurnup(ctx, a, principal);
    if (name === 'get_burndown') return getBurndown(ctx, a, principal);
    if (TEMPLATE_TOOL_NAMES.has(name)) return templateTool(ctx, name, a, principal);
    if (TRACKER_TOOL_NAMES.has(name)) return trackerTool(ctx, name, a, principal);
    // Without a board: every account, which anyone signed in reads (R19).
    if (name === 'list_people' && (a.board === undefined || a.board === null)) return listAccounts(ctx);
    return boardTool(ctx, name, a, principal);
  }

  async function handleMessage(msg: unknown, principal: Principal): Promise<Json | null> {
    const m = msg as { id?: unknown; method?: unknown; params?: Record<string, unknown> } | null;
    if (typeof m !== 'object' || m === null || typeof m.method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } };
    }
    if (m.id === undefined || m.id === null) return null; // notification
    const reply = (result: Json) => ({ jsonrpc: '2.0', id: m.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } });
    switch (m.method) {
      case 'initialize': {
        const asked = m.params?.protocolVersion;
        return reply({
          protocolVersion: VERSIONS.find((v) => v === asked) ?? VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'smartcards', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS });
      case 'tools/call': {
        const args = m.params?.arguments ?? {};
        try {
          if (typeof m.params?.name !== 'string') throw new RpcError(-32602, 'tool name is required');
          if (typeof args !== 'object' || args === null || Array.isArray(args)) {
            throw new ToolError('arguments must be an object');
          }
          const name = m.params.name;
          const out = await withWarnings(() => callTool(name, args as Args, principal));
          // An image (render_board) goes as an image content block; everything else as one JSON text block.
          if (isMcpImage(out)) return reply({ content: [{ type: 'image', ...out.mcpImage }] });
          return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
        } catch (err) {
          if (err instanceof RpcError) return fail(err.code, err.message);
          if (!(err instanceof ToolError || err instanceof CommandError)) console.error(err);
          // Too low a role names the role to ask for, whether refused up front or in the queue turn.
          const message =
            err instanceof RoleDenied
              ? deniedMessage(err.need, err.canvasId !== undefined ? { canvasId: err.canvasId } : {}, err.account)
              : err instanceof ToolError || err instanceof CommandError
                ? err.message
                : 'internal error';
          return reply({ content: [{ type: 'text', text: message }], isError: true });
        }
      }
      default:
        return fail(-32601, `method not found: ${m.method}`);
    }
  }

  // Nothing outlives a request, so no MCP session can keep a token working: the principal is the caller's for this one.
  return async (req, principal) => {
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
    let msg: unknown;
    try {
      msg = await req.json();
    } catch {
      return Response.json(
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } },
        { status: 400 },
      );
    }
    if (Array.isArray(msg)) {
      const replies: Json[] = [];
      let current: Principal | null | undefined = principal;
      for (const [i, m] of msg.entries()) {
        // Writes take time, and access can end meanwhile: later messages answer to what the caller has by then.
        if (i > 0 && current) current = await opts.auth.authenticateToken(req);
        if (current === null) {
          // What already ran did happen, so its replies still go back; once access has ended it stays ended.
          const id = (m as { id?: unknown } | null)?.id;
          if (id !== undefined && id !== null) {
            replies.push({ jsonrpc: '2.0', id, error: { code: ACCESS_ENDED, message: 'sign in required' } });
          }
          continue;
        }
        const r = await handleMessage(m, current);
        if (r !== null) replies.push(r);
      }
      return replies.length ? Response.json(replies) : new Response(null, { status: 202 });
    }
    const reply = await handleMessage(msg, principal);
    return reply ? Response.json(reply) : new Response(null, { status: 202 });
  };
}
