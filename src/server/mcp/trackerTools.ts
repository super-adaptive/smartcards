// Issue tracker tools of the MCP server: a board's connection (never its secret) and its import and export runs. The
// service asks the guard, so these answer exactly as REST does; a run's changes are the tracker agent's, for the token's owner.

import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { TrackerError } from '../trackers/api';
import { type Args, ToolError } from './args';
import { boardArg } from './canvasTools';

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

export const TRACKER_INSTRUCTIONS = `A board may be connected to an issue tracker (GitHub or Linear). get_tracker_connection reads it (never its secret);
set_tracker_connection and remove_tracker_connection are a board admin's. import_issues turns the tracker's issues into
cards and export_cards turns cards into issues; both need the right to edit the board, run again they update what they
made before and never duplicate, and their changes are made by the agent "tracker-<provider>" on your behalf. A connection
may also sync by itself (sync: { direction: "in" | "out", everyMinutes }): "in" makes the tracker the source and its fields
read-only on the board, "out" pushes board changes and overwrites tracker-side edits, "both" keeps both editable (a field
changed on both sides keeps the later change, the other is in the card's history and the card is marked). get_tracker_connection carries the
sync's health; sync_tracker_now runs it at once.`;

/** The tracker tools as [name, description, schema]. */
export function trackerTools(h: { read: Schema; board: unknown }) {
  const { read, board } = h;
  const mapping = {
    type: 'object',
    description:
      '{ laneId, statuses: [{ statusId, state, label? }], types: [{ typeId, label }], people: [{ personId, login }] }. state: "open" or "closed" on GitHub (label tells statuses apart), a workflow state name of the team on Linear ("In Progress"; a wrong one is refused naming the team\'s states). login: a GitHub login, or a Linear user\'s e-mail address.',
  };
  return [
    [
      'get_tracker_connection',
      "Read a board's tracker connection, without its secret (null when none), with its sync health (last run, error, next run).",
      read({ board }, ['board']),
    ],
    [
      'set_tracker_connection',
      'Save a board\'s tracker connection, by a board admin: provider ("github" or "linear"), target ("owner/repo" on GitHub; a team key, optionally with a project, on Linear: "MEM" or "MEM/Roadmap"), mapping, and secret (a GitHub token or a Linear personal API key; required for a new connection, kept when left out). The secret is never shown again.',
      read(
        {
          board,
          provider: { type: 'string' },
          target: { type: 'string' },
          mapping,
          secret: { type: 'string' },
          sync: {
            type: ['object', 'null'],
            description:
              '{ direction: "in" (tracker → board) | "out" (board → tracker) | "both" (needs every status on its own state and label), everyMinutes (2 to 1440, default 5) }; null or absent: off',
          },
        },
        ['board', 'provider', 'target'],
      ),
    ],
    [
      'sync_tracker_now',
      "Run a board's tracker sync now, by whoever may edit the board; answers its health.",
      read({ board }, ['board']),
    ],
    [
      'remove_tracker_connection',
      "Remove a board's tracker connection, by a board admin. Cards keep their links.",
      read({ board }, ['board']),
    ],
    [
      'import_issues',
      'Import issues as cards: state ("open", "closed" or "all", by the state\'s role; default open), labels (all must be on the issue), limit (at most 200), lane (default the mapped lane). Answers created, updated and unchanged.',
      read(
        {
          board,
          state: { type: 'string', enum: ['open', 'closed', 'all'] },
          labels: { type: 'array', items: { type: 'string' } },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          lane: { type: 'string', description: 'Lane id' },
        },
        ['board'],
      ),
    ],
    [
      'export_cards',
      'Export cards as issues: cards (ids, at most 100) or lane (a lane id). A card is created once on the tracker and updated after.',
      read(
        {
          board,
          cards: { type: 'array', items: { type: 'string' } },
          lane: { type: 'string', description: 'Lane id' },
        },
        ['board'],
      ),
    ],
  ];
}

export const TRACKER_TOOL_NAMES = new Set([
  'get_tracker_connection',
  'set_tracker_connection',
  'remove_tracker_connection',
  'sync_tracker_now',
  'import_issues',
  'export_cards',
]);

export async function trackerTool(ctx: ToolContext, name: string, a: Args, principal: Principal) {
  // Read first, so a board the caller can't read answers exactly as a missing one, whatever the server has set up.
  const { boardId } = boardArg(ctx, a, principal);
  const trackers = ctx.opts.trackers;
  if (!trackers) throw new ToolError('issue trackers are not set up on this server');
  try {
    switch (name) {
      case 'get_tracker_connection': {
        const connection = await trackers.connection(principal, boardId);
        return connection && { ...connection, health: trackers.health(principal, boardId) };
      }
      case 'sync_tracker_now':
        return await trackers.syncNow(principal, boardId);
      case 'set_tracker_connection':
        return await trackers.setConnection(principal, boardId, {
          provider: a.provider,
          target: a.target,
          mapping: a.mapping,
          secret: a.secret,
          sync: a.sync,
        });
      case 'remove_tracker_connection':
        return { removed: await trackers.removeConnection(principal, boardId) };
      case 'import_issues': {
        const query = Object.fromEntries(
          (['state', 'labels', 'limit'] as const).filter((k) => a[k] !== undefined).map((k) => [k, a[k]]),
        );
        const result = await trackers.import(principal, boardId, {
          query,
          ...(a.lane !== undefined ? { laneId: a.lane } : {}),
        });
        return result;
      }
      case 'export_cards':
        return await trackers.export(principal, boardId, {
          ...(a.cards !== undefined ? { cardIds: a.cards } : {}),
          ...(a.lane !== undefined ? { laneId: a.lane } : {}),
        });
      default:
        throw new ToolError(`unknown tool ${name}`);
    }
  } catch (e) {
    if (e instanceof TrackerError) throw new ToolError(`the tracker failed: ${e.message}`);
    throw e;
  }
}
