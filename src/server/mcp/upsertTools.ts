// upsert_card (#52): create a card for a new key, or change only what differs on the card holding it, so re-running an
// unchanged source writes nothing.

import { cardWithKey } from '../../shared/cardKeys';
import { placeCard } from '../../shared/placement';
import type { Card, CardPatch, Command } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { ToolContext } from '../mcp';
import {
  type Args,
  columnArg,
  groupArg,
  type Json,
  laneId,
  optString,
  ownerOf,
  priorityOf,
  reqString,
  statusId,
  typeId,
  valueCardIdsOf,
  zoneId,
} from './args';
import { boardTool, boardWriter } from './boardTools';
import { boardArg } from './canvasTools';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The steps that bring `card` to what the arguments say, leaving out every field that already agrees. */
function plan(b: Parameters<typeof laneId>[0], card: Card, a: Args): Command[] {
  const patch: CardPatch = {};
  const title = optString(a, 'title');
  if (title !== undefined && title !== card.title) patch.title = title;
  if (a.description !== undefined && (optString(a, 'description') ?? '') !== card.description) {
    patch.description = optString(a, 'description') ?? '';
  }
  const type = optString(a, 'type');
  if (type !== undefined && typeId(b, type) !== card.typeId) patch.typeId = typeId(b, type);
  if (a.priority !== undefined && priorityOf(a.priority) !== card.priority) patch.priority = priorityOf(a.priority);
  const owner = optString(a, 'owner');
  if (owner !== undefined && !same(ownerOf(b, owner), card.owner)) patch.owner = ownerOf(b, owner);
  if (a.link !== undefined && (optString(a, 'link') ?? null) !== card.link) patch.link = optString(a, 'link') ?? null;
  const lane = optString(a, 'lane') !== undefined ? laneId(b, reqString(a, 'lane')) : card.laneId;
  if (a.value_cards !== undefined) {
    const ids = valueCardIdsOf(b, lane, a.value_cards);
    if (!same(ids, card.valueCardIds ?? [])) patch.valueCardIds = ids;
  }
  if (a.group !== undefined && (groupArg(a.group) ?? '') !== (card.group ?? '')) patch.group = groupArg(a.group) ?? '';
  const steps: Command[] = [];
  if (Object.keys(patch).length) steps.push({ type: 'card.update', cardId: card.id, patch });
  const status = optString(a, 'status');
  if (status !== undefined && statusId(b, status) !== card.statusId) {
    steps.push({ type: 'card.setStatus', cardId: card.id, statusId: statusId(b, status) });
  }
  const column = columnArg(a);
  const zone = column !== undefined ? zoneId(b, column) : lane === card.laneId ? card.zoneId : null;
  if (lane !== card.laneId || zone !== card.zoneId) {
    const group = patch.group !== undefined ? patch.group || undefined : card.group;
    const without = { ...b, cards: b.cards.filter((c) => c.id !== card.id) };
    const { x, y } = placeCard(without, lane, zone, [], group);
    steps.push({ type: 'card.move', cardId: card.id, laneId: lane, zoneId: zone, x, y });
  }
  return steps;
}

export async function upsertCard(ctx: ToolContext, a: Args, principal: Principal): Promise<Json> {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const key = reqString(a, 'key').trim();
  // Asked before anything is read further, as every write tool does; the roster is joined only by a real write.
  ctx.authorize.authorize(principal, { canvasId, boardId }, 'write');
  const held = cardWithKey(ctx.store.get(boardId), key);
  if (!held) {
    const made = (await boardTool(ctx, 'create_card', { ...a, key }, principal)) as Record<string, unknown>;
    return { ...made, outcome: 'created' };
  }
  const steps = plan(ctx.store.get(boardId), held, a);
  const url = ctx.urlFor(boardId, held.id);
  if (steps.length === 0) return { card: held, url, outcome: 'unchanged' };
  const { apply } = await boardWriter(ctx, a, principal, { boardId, canvasId });
  const applied = await apply(steps.length === 1 ? steps[0]! : { type: 'batch', commands: steps });
  return { card: applied.board.cards.find((c) => c.id === held.id), url, outcome: 'updated' };
}
