// Layout tools of the MCP server (#49): fit_board fits every lane and the content width, tidy_lane re-grids one lane.
// Each sends its steps as one batch (one log entry, one undo step); dry_run answers the plan and writes nothing.

import { boardTypeOf } from '../../shared/boardTypes/registry';
import { DEFAULT_CONTENT_WIDTH } from '../../shared/layout';
import { fitLane, planFit, TIDY_SORTS, type TidySort, tidyLanePlan } from '../../shared/placement';
import type { Board, Command } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { type Args, laneId, optString, reqString, ToolError } from './args';
import { boardWriter } from './boardTools';
import { boardArg } from './canvasTools';

/** What a plan does, read against the board it was made for. */
function summary(b: Board, steps: Command[]) {
  const moves: { card: string; x: number; y: number }[] = [];
  const lanes: { lane: string; from: number; to: number }[] = [];
  let contentWidth: { from: number; to: number } | null = null;
  for (const s of steps) {
    if (s.type === 'card.move') moves.push({ card: s.cardId, x: s.x, y: s.y });
    if (s.type === 'clone.move') moves.push({ card: s.cloneId, x: s.x, y: s.y });
    if (s.type === 'lane.update' && s.patch.height !== undefined) {
      lanes.push({ lane: s.laneId, from: b.lanes.find((l) => l.id === s.laneId)!.height, to: s.patch.height });
    }
    if (s.type === 'config.update' && s.patch.layout) {
      contentWidth = { from: b.layout?.contentWidth ?? DEFAULT_CONTENT_WIDTH, to: s.patch.layout.contentWidth };
    }
  }
  return { moves, lanes, contentWidth };
}

/** Plans and, unless it is a dry run with nothing to do, applies one batch. */
async function run(ctx: ToolContext, a: Args, principal: Principal, plan: (b: Board) => Command[]) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  if (boardTypeOf(ctx.store.get(boardId)) === 'story-map') {
    throw new ToolError('a story map keeps its cards in slots: fit_board and tidy_lane do not apply');
  }
  const dryRun = a.dry_run === true;
  // A dry run asks the same right as the write, but never joins the roster or writes.
  if (dryRun) ctx.authorize.authorize(principal, { canvasId, boardId }, 'write');
  const writer = dryRun ? null : await boardWriter(ctx, a, principal, { boardId, canvasId });
  const board = writer ? writer.board() : ctx.store.get(boardId);
  const steps = plan(board);
  const out = { ...summary(board, steps), url: ctx.urlFor(boardId) };
  if (!writer || steps.length === 0) return { ...out, applied: false };
  const applied = await writer.apply({ type: 'batch', commands: steps });
  return { ...out, applied: true, version: applied.board.version };
}

/** `fit_board`: every lane at the height its cards need, the content at the width they and the columns need. */
export function fitBoard(ctx: ToolContext, a: Args, principal: Principal) {
  return run(ctx, a, principal, planFit);
}

/** `tidy_lane`: the lane's cards re-gridded in their columns by `sort`, and with `fit` (default) its height fitted. */
export function tidyLaneTool(ctx: ToolContext, a: Args, principal: Principal) {
  const sort = (optString(a, 'sort') ?? 'default') as TidySort;
  if (!TIDY_SORTS.includes(sort)) throw new ToolError(`sort must be ${TIDY_SORTS.join(', ')}`);
  if (a.fit !== undefined && typeof a.fit !== 'boolean') throw new ToolError('fit must be true or false');
  return run(ctx, a, principal, (b) => {
    const lane = laneId(b, reqString(a, 'lane'));
    const moves = tidyLanePlan(b, lane, sort);
    if (a.fit === false) return moves;
    // The fit is worked out on the board as the moves leave it.
    const moved = structuredClone(b);
    for (const m of moves) {
      const item =
        m.type === 'card.move'
          ? moved.cards.find((c) => c.id === m.cardId)
          : m.type === 'clone.move'
            ? moved.clones?.find((k) => k.id === m.cloneId)
            : undefined;
      if (item && (m.type === 'card.move' || m.type === 'clone.move')) Object.assign(item, { x: m.x, y: m.y });
    }
    return [...moves, ...fitLane(moved, lane)];
  });
}
