// Linked clone tools of the MCP server: placing and removing clones, how a clone reads in get_board, and the one helper
// that lets the card tools follow a clone to its owning card.

import { boardTypeOf } from '../../shared/boardTypes/registry';
import { type Clone, cloneEnd, clonesOf } from '../../shared/clones';
import { CARD_W, zoneAt } from '../../shared/layout';
import { defaultPlace } from '../../shared/placement';
import { itemsOf, STORY_MAP_TYPE, slotX, slotY } from '../../shared/storyMap';
import type { Board, Id, MovePlace } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import type { BoardStore } from '../store';
import { type Args, cardIdOn, columnArg, laneId, optPoint, reqString, ToolError, zoneId } from './args';
import { boardWriter } from './boardTools';
import { boardArg } from './canvasTools';

/** Where a card tool lands: the card's own board, and the clone it was reached through, if any. */
export interface CardTarget {
  boardId: Id;
  cardId: Id;
  via?: { boardId: Id; cloneId: Id };
}

/**
 * Resolves what a card tool was given on `boardId`: a card of that board is itself; a linked clone is the card it shows,
 * on its owning board (which may be gone: the caller checks, as a move doesn't need it). Runs first, so the roles, the roster and the names a tool resolves are the owner's (F8).
 */
export function cardTarget(store: BoardStore, boardId: Id, cardId: Id): CardTarget {
  const host = store.get(boardId);
  if (host.cards.some((c) => c.id === cardId)) return { boardId, cardId };
  const clone = clonesOf(host).find((k) => k.id === cardId);
  if (!clone) return { boardId, cardId };
  return { boardId: clone.of.boardId, cardId: clone.of.cardId, via: { boardId, cloneId: clone.id } };
}

/** What the answer says when a card tool followed a clone. */
export const followedOut = (t: CardTarget) =>
  t.via
    ? {
        edited: `edited card "${t.cardId}" on board "${t.boardId}" (linked clone "${t.via.cloneId}" on board "${t.via.boardId}")`,
        via: { board: t.via.boardId, clone: t.via.cloneId },
      }
    : {};

/** A clone for an agent, with the card it shows as that board holds it now (title and status null when gone). */
export function cloneOut(ctx: ToolContext, host: Board, clone: Clone) {
  const canvasId = ctx.store.boardMeta(host.id)?.canvasId;
  const end = cloneEnd(clone, (id) => (ctx.store.boardMeta(id)?.canvasId === canvasId ? ctx.store.get(id) : undefined));
  return {
    id: clone.id,
    of: { board: clone.of.boardId, card: clone.of.cardId },
    lane: clone.laneId,
    column: clone.zoneId,
    x: clone.x,
    y: clone.y,
    title: end.kind === 'card' ? end.card.title : null,
    status: end.kind === 'card' ? end.card.statusId : null,
    gone: end.kind === 'card' ? null : end.kind === 'card-gone' ? 'card' : 'board',
  };
}

/** The `clones` of a board and each card's `cloned_on`, for get_board. */
export function clonesView(ctx: ToolContext, b: Board) {
  const clones = clonesOf(b).map((k) => cloneOut(ctx, b, k));
  const clonedOn = (cardId: Id) => {
    const at = ctx.store.clonesOfCard(b.id, cardId);
    return at.length ? { cloned_on: at.map((x) => ({ board: x.boardId, clone: x.cloneId })) } : {};
  };
  return { clones, clonedOn };
}

function ofArg(a: Args, ctx: ToolContext, principal: Principal): { boardId: Id; cardId: Id } {
  const of = a.of;
  if (typeof of !== 'object' || of === null || Array.isArray(of))
    throw new ToolError('of is required: { board, card }');
  const boardId = reqString(of as Args, 'board');
  const card = reqString(of as Args, 'card');
  // A key is read only on a board the caller may read: otherwise it answers as the board does.
  return { boardId, cardId: cardIdOn(ctx.store, boardId, card, (id) => boardArg(ctx, { board: id }, principal)) };
}

export async function cloneCard(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply, board } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const b = board();
  const column = columnArg(a);
  const point = optPoint(a);
  const applied = await apply({
    type: 'clone.add',
    clone: {
      of: ofArg(a, ctx, principal),
      laneId: laneId(b, reqString(a, 'lane')),
      ...(column !== undefined && { zoneId: zoneId(b, column) }),
      ...point,
    },
  });
  const cmd = applied.change.command;
  const id = cmd.type === 'clone.add' ? (cmd.clone.id as Id) : '';
  const clone = clonesOf(applied.board).find((k) => k.id === id) as Clone;
  return { clone: cloneOut(ctx, applied.board, clone), url: ctx.urlFor(boardId) };
}

export async function removeClone(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const cloneId = reqString(a, 'clone');
  await apply({ type: 'clone.remove', cloneId });
  return { removed: cloneId, url: ctx.urlFor(boardId) };
}

/** Moves one card to a lane of another board of its canvas. The store plans the move; `moved` is never forwarded. */
export async function moveCardToBoard(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const cardId = cardIdOn(ctx.store, boardId, reqString(a, 'card'));
  const toId = reqString(a, 'to_board');
  const toMeta = ctx.store.boardMeta(toId);
  if (!toMeta) throw new ToolError(`board "${toId}" not found`);
  ctx.authorize.authorize(principal, { canvasId: toMeta.canvasId, boardId: toId }, 'read');
  if (toMeta.canvasId !== canvasId) throw new ToolError(`${toId} is on another canvas`);
  // The same action the source's writer asks, so a read-only target answers 403 before anything is planned.
  ctx.authorize.authorize(principal, { canvasId: toMeta.canvasId, boardId: toId }, 'write');
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const target = ctx.store.get(toId);
  const place = boardTypeOf(target) === STORY_MAP_TYPE ? storySlot(target, cardId, a) : lanePlace(target, cardId, a);
  await apply({ type: 'card.moveToBoard', to: toId, places: [place] });
  const now = ctx.store.get(toId);
  return { card: now.cards.find((c) => c.id === cardId), board: toId, url: ctx.urlFor(toId, cardId) };
}

/**
 * A send onto a story map (brainstorm §8) lands in a column's slot, inserting and pushing; without a slot, the first one
 * below the column's lowest item, as place_story picks.
 */
function storySlot(target: Board, cardId: Id, a: Args): MovePlace {
  const column = columnArg(a);
  if (column === undefined || column === null) throw new ToolError('column is required for a story map');
  const zone = zoneId(target, column);
  const asked = a.slot;
  if (asked !== undefined && (typeof asked !== 'number' || !Number.isInteger(asked) || asked < 0)) {
    throw new ToolError('slot must be a whole number, 0 or more');
  }
  const taken = itemsOf(target).flatMap((i) => (i.zoneId === zone ? [i.slot] : []));
  const slot = asked ?? Math.max(-1, ...taken) + 1;
  // A story map has exactly one lane.
  return { cardId, laneId: target.lanes[0]!.id, zoneId: zone, x: slotX(target, zone), y: slotY(slot) };
}

function lanePlace(target: Board, cardId: Id, a: Args): MovePlace {
  if (a.slot !== undefined) throw new ToolError('slot is only for a story map target');
  const lane = laneId(target, reqString(a, 'lane'));
  const column = columnArg(a);
  const asked = column !== undefined ? zoneId(target, column) : null;
  const point = optPoint(a);
  // Without a column the zone is the one the landing point sits in, as for a drop.
  const placed = defaultPlace(target, lane, asked);
  const { x, y } = point ?? placed;
  const zone = point && asked === null ? zoneAt(target, point.x + CARD_W / 2) : placed.zoneId;
  return { cardId, laneId: lane, zoneId: zone, x, y };
}
