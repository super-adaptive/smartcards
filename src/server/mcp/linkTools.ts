// Link tools of the MCP server: listing, adding, deciding, removing and reversing cross-board links with the token
// owner's roles.

import type { CanvasCommand } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import {
  type CanvasLink,
  consentingEnd,
  LINK_TYPES,
  type LinkEnd,
  type LinkState,
  resolveLink,
} from '../../shared/links';
import type { Board, Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { type Args, cardIdOn, optString, reqString, resolve, ToolError } from './args';
import { boardArg, canvasApply, canvasArg, demandCanvas } from './canvasTools';

const NEED_AN_END = 'a link needs someone who may edit one of its two boards';
const STATES: readonly LinkState[] = ['active', 'pending', 'rejected'];
const DECISIONS = { approve: 'active', reject: 'rejected', reopen: 'pending' } as const;

const boardOf = (ctx: ToolContext, canvasId: Id) => (boardId: Id) =>
  ctx.store.boardMeta(boardId)?.canvasId === canvasId ? (ctx.store.get(boardId) as Board) : undefined;

const endOut = (e: LinkEnd) =>
  e.kind === 'card' ? { board: e.board.id, card: e.card.id } : { board: e.boardId, card: e.cardId };

/** A link for an agent: its ends with titles (null when gone) and which end, if any, is dangling. */
function linkOut(ctx: ToolContext, canvasId: Id, link: CanvasLink) {
  const { from, to } = resolveLink(link, boardOf(ctx, canvasId));
  const side = (e: LinkEnd) => ({ ...endOut(e), title: e.kind === 'card' ? e.card.title : null });
  const gone = (e: LinkEnd) => (e.kind === 'card' ? null : e.kind === 'card-gone' ? 'card' : 'board');
  return {
    id: link.id,
    type: LINK_TYPES.find((t) => t.id === link.typeId)?.name ?? link.typeId,
    from: side(from),
    to: side(to),
    state: link.state,
    asked_from: link.askedFrom,
    approval: link.approval,
    created_by: link.createdBy,
    decided_by: link.decidedBy,
    dangling: { from: gone(from), to: gone(to) },
  };
}

/** The first of these boards the token's owner may change. */
function firstWritable(ctx: ToolContext, principal: Principal, canvasId: Id, boards: Id[]): Id {
  const found = boards.find((boardId) => ctx.authorize.may(principal.user, { canvasId, boardId }, 'write'));
  if (found === undefined) throw new ToolError(NEED_AN_END);
  return found;
}

function endArg(a: Args, key: 'from' | 'to', ctx: ToolContext, principal: Principal): { boardId: Id; cardId: Id } {
  const v = a[key];
  if (typeof v !== 'object' || v === null || Array.isArray(v))
    throw new ToolError(`${key} is required: { board, card }`);
  const o = v as Args;
  const boardId = reqString(o, 'board');
  // A key is read only on a board the caller may read: otherwise it answers as the board does.
  return {
    boardId,
    cardId: cardIdOn(ctx.store, boardId, reqString(o, 'card'), (id) => boardArg(ctx, { board: id }, principal)),
  };
}

/** The canvas of the `canvas` argument, else of the from board; readable, and missing when not. */
function canvasOfLink(ctx: ToolContext, a: Args, principal: Principal, fromBoard: Id): Id {
  const explicit = optString(a, 'canvas');
  if (explicit !== undefined) {
    const canvasId = canvasArg(ctx, a, principal);
    const onCanvas = ctx.store.boardMeta(fromBoard)?.canvasId;
    if (onCanvas !== canvasId) throw new ToolError(`board "${fromBoard}" is not on canvas "${canvasId}"`);
    return canvasId;
  }
  const meta = ctx.store.boardMeta(fromBoard);
  if (!meta) throw new CommandError('not_found', `board "${fromBoard}" not found`);
  // Asked on the board, so a stranger gets the answer of a board that isn't there.
  ctx.authorize.authorize(principal, { canvasId: meta.canvasId, boardId: fromBoard }, 'read');
  return meta.canvasId;
}

function waitingFor(link: CanvasLink): string | undefined {
  if (link.state !== 'pending' || link.approval === null) return undefined;
  const boardId = link[consentingEnd(link)].boardId;
  return link.approval === 'admin' ? `a board admin of "${boardId}"` : `someone who may edit board "${boardId}"`;
}

export function listLinks(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const board = optString(a, 'board');
  const state = optString(a, 'state');
  if (board !== undefined) {
    const meta = ctx.store.boardMeta(board);
    if (!meta || meta.canvasId !== canvasId) throw new CommandError('not_found', `board "${board}" not found`);
  }
  if (state !== undefined && !STATES.includes(state as LinkState)) {
    throw new ToolError('state must be "active", "pending" or "rejected"');
  }
  return ctx.store.canvases
    .get(canvasId)
    .links.filter(
      (l) =>
        (board === undefined || l.from.boardId === board || l.to.boardId === board) &&
        (state === undefined || l.state === state),
    )
    .map((l) => linkOut(ctx, canvasId, l));
}

export async function addLink(ctx: ToolContext, a: Args, principal: Principal) {
  const from = endArg(a, 'from', ctx, principal);
  const to = endArg(a, 'to', ctx, principal);
  const canvasId = canvasOfLink(ctx, a, principal, from.boardId);
  const typeId = resolve([...LINK_TYPES], reqString(a, 'type'), (t) => t.name, 'link type');
  const given = optString(a, 'via');
  if (given !== undefined && given !== 'from' && given !== 'to') throw new ToolError('via must be "from" or "to"');
  const via =
    given ?? (firstWritable(ctx, principal, canvasId, [from.boardId, to.boardId]) === from.boardId ? 'from' : 'to');
  const command = { type: 'link.add', link: { typeId, from, to }, via } as CanvasCommand;
  demandCanvas(ctx, principal, canvasId, command);
  const applied = await canvasApply(ctx, canvasId, command, a, principal);
  const resolved = applied.change.command;
  if (resolved.type !== 'link.add') throw new ToolError('the link was not added');
  // The applied command is resolved: the server filled the link's id, state and approval.
  const link = resolved.link as CanvasLink;
  const waiting = waitingFor(link);
  return { link: linkOut(ctx, canvasId, link), ...(waiting ? { waiting_for: waiting } : {}) };
}

export async function decideLink(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const linkId = reqString(a, 'link');
  const decision = reqString(a, 'decision');
  if (!Object.hasOwn(DECISIONS, decision)) throw new ToolError('decision must be "approve", "reject" or "reopen"');
  const command = {
    type: 'link.decide',
    linkId,
    state: DECISIONS[decision as keyof typeof DECISIONS],
  } as CanvasCommand;
  demandCanvas(ctx, principal, canvasId, command);
  const applied = await canvasApply(ctx, canvasId, command, a, principal);
  const link = applied.doc.links.find((l) => l.id === linkId);
  if (!link) throw new ToolError(`link "${linkId}" not found`);
  return { link: linkOut(ctx, canvasId, link) };
}

export async function removeLink(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const linkId = reqString(a, 'link');
  const stored = ctx.store.canvases.link(canvasId, linkId);
  if (!stored) throw new CommandError('not_found', `link "${linkId}" not found`);
  const boardId =
    optString(a, 'board') ?? firstWritable(ctx, principal, canvasId, [stored.from.boardId, stored.to.boardId]);
  const command = { type: 'link.remove', linkId, boardId } as CanvasCommand;
  demandCanvas(ctx, principal, canvasId, command);
  await canvasApply(ctx, canvasId, command, a, principal);
  return { removed: linkId };
}

export async function retypeLink(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const linkId = reqString(a, 'link');
  const stored = ctx.store.canvases.link(canvasId, linkId);
  if (!stored) throw new CommandError('not_found', `link "${linkId}" not found`);
  const typeId = resolve([...LINK_TYPES], reqString(a, 'type'), (t) => t.name, 'link type');
  const given = optString(a, 'via');
  if (given !== undefined && given !== 'from' && given !== 'to') throw new ToolError('via must be "from" or "to"');
  // The ends stay: ask through the first end your owner may change.
  const via =
    given ??
    (firstWritable(ctx, principal, canvasId, [stored.from.boardId, stored.to.boardId]) === stored.from.boardId
      ? 'from'
      : 'to');
  const command = { type: 'link.retype', linkId, typeId, via } as CanvasCommand;
  demandCanvas(ctx, principal, canvasId, command);
  const applied = await canvasApply(ctx, canvasId, command, a, principal);
  const link = applied.doc.links.find((l) => l.id === linkId);
  if (!link) throw new ToolError(`link "${linkId}" not found`);
  const waiting = waitingFor(link);
  return { link: linkOut(ctx, canvasId, link), ...(waiting ? { waiting_for: waiting } : {}) };
}

export async function reverseLink(ctx: ToolContext, a: Args, principal: Principal) {
  const canvasId = canvasArg(ctx, a, principal);
  const linkId = reqString(a, 'link');
  const stored = ctx.store.canvases.link(canvasId, linkId);
  if (!stored) throw new CommandError('not_found', `link "${linkId}" not found`);
  const given = optString(a, 'via');
  if (given !== undefined && given !== 'from' && given !== 'to') throw new ToolError('via must be "from" or "to"');
  // The reversed link runs from the stored link's target to its source.
  const via =
    given ??
    (firstWritable(ctx, principal, canvasId, [stored.to.boardId, stored.from.boardId]) === stored.to.boardId
      ? 'from'
      : 'to');
  const command = { type: 'link.reverse', linkId, via } as CanvasCommand;
  demandCanvas(ctx, principal, canvasId, command);
  const applied = await canvasApply(ctx, canvasId, command, a, principal);
  const link = applied.doc.links.find((l) => l.id === linkId);
  if (!link) throw new ToolError(`link "${linkId}" not found`);
  const waiting = waitingFor(link);
  return { link: linkOut(ctx, canvasId, link), ...(waiting ? { waiting_for: waiting } : {}) };
}
