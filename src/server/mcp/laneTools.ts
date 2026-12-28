// Lane tools of the MCP server (#48): creating, editing, reordering and deleting lanes without raw commands. Several
// changes of one call are one batch, so one undo step.

import { findStep } from '../../shared/boardTypes/registry';
import { clonesOf } from '../../shared/clones';
import { placeCard } from '../../shared/placement';
import type { Board, Command, Id } from '../../shared/types';
import { widgetsOf } from '../../shared/widgets';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import { type Args, laneId, optString, reqString, ToolError } from './args';
import { boardWriter } from './boardTools';
import { boardArg } from './canvasTools';

/** Where `index` or `after` puts a lane among `others` (the lanes without it); undefined when neither is given. */
function position(b: Board, a: Args, others: readonly Id[]): number | undefined {
  const index = a.index;
  const after = optString(a, 'after');
  if (index !== undefined && after !== undefined) throw new ToolError('give index or after, not both');
  if (after !== undefined) {
    const at = others.indexOf(laneId(b, after));
    if (at < 0) throw new ToolError('after must name another lane');
    return at + 1;
  }
  if (index === undefined) return undefined;
  if (!Number.isInteger(index) || (index as number) < 0 || (index as number) > others.length) {
    throw new ToolError(`index must be a whole number from 0 to ${others.length}`);
  }
  return index as number;
}

function heightArg(a: Args): number | undefined {
  const h = a.height;
  if (h === undefined) return undefined;
  if (typeof h !== 'number' || !Number.isFinite(h)) throw new ToolError('height must be a number');
  return h;
}

/** One step alone, several as a batch: one log entry and one undo step either way. */
const oneChange = (steps: Command[]): Command => (steps.length === 1 ? steps[0]! : { type: 'batch', commands: steps });

/** `create_lane`: a lane at the bottom, or at `index` / `after`. */
export async function createLane(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply, board } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const b = board();
  const index = position(
    b,
    a,
    b.lanes.map((l) => l.id),
  );
  const height = heightArg(a);
  const applied = await apply({
    type: 'lane.create',
    lane: {
      title: reqString(a, 'title'),
      ...(index !== undefined && { index }),
      ...(height !== undefined && { height }),
    },
  });
  const id = findStep(applied.change.command, 'lane.create')?.lane.id;
  return { lane: applied.board.lanes.find((l) => l.id === id), url: ctx.urlFor(boardId) };
}

/** `set_lane`: without `lane` it creates one; with it, renames, resizes and moves it, as one change. */
export async function setLane(ctx: ToolContext, a: Args, principal: Principal) {
  const ref = optString(a, 'lane');
  if (ref === undefined) return createLane(ctx, a, principal);
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply, board } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const b = board();
  const id = laneId(b, ref);
  const title = optString(a, 'title');
  const height = heightArg(a);
  const steps: Command[] = [];
  if (title !== undefined || height !== undefined) {
    steps.push({
      type: 'lane.update',
      laneId: id,
      patch: { ...(title !== undefined && { title }), ...(height !== undefined && { height }) },
    });
  }
  const others = b.lanes.map((l) => l.id).filter((l) => l !== id);
  const at = position(b, a, others);
  if (at !== undefined) {
    const order = [...others.slice(0, at), id, ...others.slice(at)];
    if (order.join() !== b.lanes.map((l) => l.id).join()) steps.push({ type: 'lane.reorder', laneIds: order });
  }
  if (steps.length === 0) throw new ToolError('nothing to change: give title, height, index or after');
  const applied = await apply(oneChange(steps));
  return { lane: applied.board.lanes.find((l) => l.id === id), url: ctx.urlFor(boardId) };
}

/** What a lane holds that `delete_lane` never moves: refused before anything is written. */
function unmovable(b: Board, id: Id): string[] {
  const lane = b.lanes.find((l) => l.id === id)!;
  const held: string[] = [];
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  held.push(...count(lane.valueCards.length, 'value card', 'value cards'));
  held.push(...count(widgetsOf(b).filter((w) => w.laneId === id).length, 'widget', 'widgets'));
  held.push(...count(clonesOf(b).filter((k) => k.laneId === id).length, 'linked clone', 'linked clones'));
  return held;
}

/** `delete_lane`: an empty lane goes; with `move_cards_to` its cards move there first, all as one change. */
export async function deleteLane(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const { apply, board } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const b = board();
  const id = laneId(b, reqString(a, 'lane'));
  const title = JSON.stringify(b.lanes.find((l) => l.id === id)!.title);
  const held = unmovable(b, id);
  if (held.length) throw new ToolError(`lane ${title} still holds ${held.join(', ')}: remove or move them first`);
  const cards = b.cards.filter((c) => c.laneId === id);
  const target = optString(a, 'move_cards_to');
  if (cards.length && target === undefined) {
    const n = cards.length;
    throw new ToolError(
      `lane ${title} still holds ${n} card${n === 1 ? '' : 's'}: give move_cards_to, or move them first`,
    );
  }
  const to = target === undefined ? undefined : laneId(b, target);
  if (to === id) throw new ToolError('move_cards_to must name another lane');
  // Each card takes the next free slot of the target, in its own column; later cards see the earlier ones placed.
  const placed = structuredClone(b);
  const moves: Command[] = cards.map((card) => {
    const { x, y } = placeCard(placed, to!, card.zoneId, []);
    const moved = placed.cards.find((c) => c.id === card.id)!;
    Object.assign(moved, { laneId: to, x, y });
    return { type: 'card.move', cardId: card.id, laneId: to!, zoneId: card.zoneId, x, y };
  });
  await apply(oneChange([...moves, { type: 'lane.delete', laneId: id }]));
  return { deleted: id, moved: cards.map((c) => c.id), ...(to && { moved_to: to }), url: ctx.urlFor(boardId) };
}
