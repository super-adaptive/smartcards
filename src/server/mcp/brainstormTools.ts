// Brainstorm tools of the MCP server: making a brainstorm board, proposing a theme and withdrawing the proposal, and
// how a brainstorm board reads in get_board. Accepting, rejecting and breaking open are the facilitator's, in the room.

import { BRAINSTORM_TYPE, brainstormOf, isTheme, unsentOf } from '../../shared/brainstorm';
import { BOARD_ID_MAX, slugOf } from '../../shared/ids';
import type { Actor, Board, Card, Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { type Args, actorOf, reqString, ToolError } from './args';
import { boardWriter } from './boardTools';
import { boardArg, canvasArg } from './canvasTools';

/** Who wrote a sticky: the person, or the agent (with whom it acted for). */
const authorOf = (by: Actor): string =>
  by.kind === 'person'
    ? by.personId
    : by.initiative === 'request'
      ? `${by.agentId} (for ${by.onBehalfOf})`
      : by.agentId;

const stickyOut = (c: Card) => ({
  id: c.id,
  title: c.title,
  description: c.description,
  author: authorOf(c.createdBy.by),
});

/** What get_board adds on a brainstorm board: stickies, pending proposals and themes. Nothing on any other board. */
export function brainstormSection(b: Board): { brainstorm?: unknown } {
  const state = brainstormOf(b);
  if (!state) return {};
  return {
    brainstorm: {
      stickies: b.cards.filter((c) => !isTheme(c)).map(stickyOut),
      proposals: state.proposals.map((p) => ({
        id: p.id,
        title: p.title,
        description: p.description,
        card_ids: p.cardIds,
        at: p.at,
        author: authorOf(p.createdBy.by),
      })),
      themes: b.cards.filter(isTheme).map((c) => ({ ...stickyOut(c), gathered: (c.gathered ?? []).map(stickyOut) })),
    },
  };
}

function point(a: Args): { x: number; y: number } | undefined {
  const at = a.at;
  if (at === undefined || at === null) return undefined;
  const p = at as { x?: unknown; y?: unknown };
  if (typeof at !== 'object' || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x + p.y)) {
    throw new ToolError('at must be { x, y } numbers');
  }
  return { x: p.x, y: p.y };
}

export async function createBrainstorm(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const actor = actorOf(a, principal);
  const title = reqString(a, 'title');
  const at = point(a);
  const check = () => ctx.authorize.authorize(principal, { canvasId }, 'createBoard');
  ctx.store.canvases.creationTarget(canvasId, { type: BRAINSTORM_TYPE });
  check();
  const slug = slugOf(title, 'board');
  let id = slug;
  for (let n = 2; ctx.store.boardMeta(id); n++) id = `${slug.slice(0, BOARD_ID_MAX - `-${n}`.length)}-${n}`;
  const made = await ctx.store.canvases.createBoard(canvasId, id, title, actor, {
    principal: principal.user.id,
    check,
    type: BRAINSTORM_TYPE,
    ...(at && { at }),
  });
  return { board: made.id, title: made.title, canvas: canvasId, url: ctx.urlFor(made.id) };
}

export async function proposeTheme(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const ids = a.card_ids;
  if (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string')) {
    throw new ToolError('card_ids must be an array of sticky ids');
  }
  const at = point(a);
  const applied = await apply({
    type: 'brainstorm.propose',
    title: reqString(a, 'title'),
    description: reqString(a, 'description'),
    cardIds: ids as Id[],
    ...(at && { at }),
  });
  const cmd = applied.change.command;
  const id = cmd.type === 'brainstorm.propose' ? cmd.proposalId : undefined;
  const proposal = brainstormOf(applied.board)?.proposals.find((p) => p.id === id);
  return { proposal: proposal ?? null, url: ctx.urlFor(boardId) };
}

export async function withdrawProposal(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const proposalId = reqString(a, 'proposal');
  await apply({ type: 'brainstorm.withdraw', proposalId });
  return { withdrawn: proposalId, url: ctx.urlFor(boardId) };
}

/**
 * Closes a brainstorm session (§9): archives the board, withdrawing its pending proposals, and answers what was left on
 * it unsent (stickies and themes; `total` is their sum) and how many proposals the archive withdrew. Board admin.
 */
export async function closeSession(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const applied = await apply({ type: 'brainstorm.archive' });
  const cmd = applied.change.command;
  // Counted on the board as archived, from the same turn: an archive moves stickies home, never sends or removes them.
  const left = unsentOf(applied.board);
  const proposals = cmd.type === 'brainstorm.archive' ? (cmd.withdrawn?.length ?? 0) : 0;
  return { board: boardId, archived: true, unsent: { ...left, proposals }, url: ctx.urlFor(boardId) };
}
