// Board tools of the MCP server: reading and changing one board's cards, lanes, columns and relations.

import { findStep } from '../../shared/boardTypes/registry';
import { CommandError } from '../../shared/commands';
import { cardHistory } from '../../shared/history';
import { placeCard } from '../../shared/placement';
import type { Board, CardPatch, Command, Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import { ensureOnRoster, loginWrite } from '../auth/roster';
import { storeHistoryLogs } from '../historySource';
import type { ToolContext } from '../mcp';
import {
  type Args,
  actorOf,
  cardIdOn,
  columnArg,
  columnPatch,
  fieldsOf,
  groupArg,
  type Json,
  laneId,
  optString,
  ownerOf,
  priorityOf,
  RpcError,
  relationTypeId,
  reqString,
  statusId,
  ToolError,
  typeDataPatch,
  typeId,
  valueCardIdsOf,
  zoneId,
} from './args';
import { boardArg } from './canvasTools';
import { cardTarget, cloneOut, followedOut } from './cloneTools';

/** The card tools that take a card of the board, or a linked clone standing for one. */
const CARD_TOOLS = new Set(['update_card', 'set_status', 'add_note', 'move_card']);

/**
 * What a write tool needs on a board: the guard's `write` check, the actor, the token owner on the roster (so their
 * first write can already name them) and an `apply` that answers to their roles. Asked before the arguments are read.
 */
export async function boardWriter(
  ctx: ToolContext,
  a: Args,
  principal: Principal,
  { boardId, canvasId }: { boardId: Id; canvasId: Id },
  joinRoster = true,
) {
  // Every board tool's command is a `write` one (BOARD_COMMAND_ACTIONS); asked before the arguments are read and
  // the roster joined, and again for the exact command in the board's queue turn (`loginWrite`).
  ctx.authorize.authorize(principal, { canvasId, boardId }, 'write');
  const actor = actorOf(a, principal);
  // Presence is never stored, so it doesn't put the token's owner on the roster either.
  if (joinRoster) await ensureOnRoster(ctx.store, boardId, principal.user);
  return {
    actor,
    board: () => ctx.store.get(boardId),
    apply: (command: Command) => ctx.store.apply(boardId, command, actor, loginWrite(ctx.authorize, principal.user)),
  };
}

/** The tools that work on one board, named by the `board` argument. */
export async function boardTool(ctx: ToolContext, name: string, a: Args, principal: Principal): Promise<Json> {
  let { boardId, canvasId } = boardArg(ctx, a, principal);
  let b = ctx.store.get(boardId);

  switch (name) {
    case 'get_changes': {
      const afterSeq = a.after_seq;
      if (afterSeq !== undefined && !Number.isInteger(afterSeq)) throw new ToolError('after_seq must be an integer');
      return ctx.store.changes(boardId, { afterSeq: afterSeq as number | undefined, sinceIso: optString(a, 'since') });
    }
    case 'get_card_history': {
      const cardId = cardIdOn(ctx.store, boardId, reqString(a, 'card'));
      const items = cardHistory(storeHistoryLogs(ctx.store), boardId, cardId);
      if (!items) throw new CommandError('not_found', `no card "${cardId}" on board "${boardId}"`);
      return items as unknown as Json;
    }
    case 'list_people':
      return { people: b.people, agents: b.agents };
  }

  if (b.storyMap && (name === 'create_card' || name === 'move_card')) {
    throw new ToolError('a story map keeps its cards in slots: use place_story to create or move one');
  }
  // A card tool given a clone's id works on the card it shows, on its own board, with that board's roles and names (F8);
  // move_card moves the clone itself, on its host.
  const target = CARD_TOOLS.has(name)
    ? cardTarget(ctx.store, boardId, cardIdOn(ctx.store, boardId, reqString(a, 'card')))
    : undefined;
  const follows = target?.via !== undefined && name !== 'move_card' ? target : undefined;
  if (follows) {
    const owner = ctx.store.boardMeta(follows.boardId);
    if (!owner) {
      throw new CommandError(
        'not_found',
        `the board "${follows.boardId}" that linked clone "${follows.via!.cloneId}" shows is gone`,
      );
    }
    boardId = follows.boardId;
    canvasId = owner.canvasId;
  }
  const { actor, apply } = await boardWriter(ctx, a, principal, { boardId, canvasId }, name !== 'set_presence');
  b = ctx.store.get(boardId); // with the token's owner on the roster, so the first write can already name them as owner
  const cardRef = () => follows?.cardId ?? cardIdOn(ctx.store, boardId, reqString(a, 'card'));
  const cardOut = (applied: { board: Board }, id: Id) => ({
    card: applied.board.cards.find((c) => c.id === id),
    url: ctx.urlFor(boardId, id),
    ...(follows && followedOut(follows)),
  });

  switch (name) {
    case 'create_card': {
      const zone = columnArg(a);
      const type = optString(a, 'type');
      const status = optString(a, 'status');
      const owner = optString(a, 'owner');
      const related = a.related_to;
      if (related !== undefined && (!Array.isArray(related) || related.some((r) => typeof r !== 'string'))) {
        throw new ToolError('related_to must be an array of card ids');
      }
      const applied = await apply({
        type: 'card.create',
        card: {
          laneId: laneId(b, reqString(a, 'lane')),
          title: reqString(a, 'title'),
          ...(zone !== undefined && { zoneId: zoneId(b, zone) }),
          ...(type !== undefined && { typeId: typeId(b, type) }),
          ...(status !== undefined && { statusId: statusId(b, status) }),
          ...(a.priority !== undefined && { priority: priorityOf(a.priority) }),
          ...(owner !== undefined && { owner: ownerOf(b, owner) }),
          ...(a.description !== undefined && { description: optString(a, 'description') }),
          ...(a.fields !== undefined && { fields: fieldsOf(b, a.fields) }),
          ...(a.type_data !== undefined && {
            typeData: typeDataPatch(b, ctx.opts.cardTypes, type !== undefined ? typeId(b, type) : null, a.type_data),
          }),
          ...(a.link !== undefined && { link: optString(a, 'link') ?? null }),
          ...(a.value_cards !== undefined && {
            valueCardIds: valueCardIdsOf(b, laneId(b, reqString(a, 'lane')), a.value_cards),
          }),
          ...(a.group !== undefined && groupArg(a.group) !== null && { group: groupArg(a.group)! }),
          ...(typeof a.key === 'string' && a.key.trim() !== '' && { key: a.key.trim() }),
          ...(related !== undefined && {
            relatedTo: (related as string[]).map((r) => cardIdOn(ctx.store, boardId, r)),
          }),
        },
      });
      return cardOut(applied, (findStep(applied.change.command, 'card.create')?.card.id as Id) ?? '');
    }
    case 'update_card': {
      const c = a.changes;
      if (typeof c !== 'object' || c === null || Array.isArray(c)) throw new ToolError('changes must be an object');
      const ch = c as Args;
      const known = [
        'title',
        'type',
        'priority',
        'owner',
        'description',
        'fields',
        'link',
        'type_data',
        'typeData',
        'value_cards',
        'group',
        'key',
      ];
      const stray = Object.keys(ch).filter((k) => !known.includes(k));
      if (stray.length) throw new ToolError(`unknown changes: ${stray.join(', ')}; allowed: ${known.join(', ')}`);
      const patch: CardPatch = {};
      if (ch.title !== undefined) patch.title = reqString(ch, 'title');
      if (ch.type !== undefined) patch.typeId = ch.type === null ? null : typeId(b, reqString(ch, 'type'));
      if (ch.priority !== undefined) patch.priority = priorityOf(ch.priority);
      if (ch.owner !== undefined) patch.owner = ch.owner === null ? null : ownerOf(b, reqString(ch, 'owner'));
      if (ch.description !== undefined) patch.description = optString(ch, 'description') ?? '';
      if (ch.fields !== undefined) patch.fields = fieldsOf(b, ch.fields);
      if (ch.link !== undefined) patch.link = optString(ch, 'link') ?? null;
      if (ch.group !== undefined) patch.group = groupArg(ch.group) ?? '';
      if (ch.key !== undefined) patch.key = typeof ch.key === 'string' ? ch.key.trim() : '';
      const id = cardRef();
      const typeDataInput = ch.type_data ?? ch.typeData;
      if (typeDataInput !== undefined) {
        const card = b.cards.find((c) => c.id === id);
        if (!card) throw new CommandError('not_found', `card "${id}" not found`);
        patch.typeData = typeDataPatch(
          b,
          ctx.opts.cardTypes,
          patch.typeId !== undefined ? patch.typeId : card.typeId,
          typeDataInput,
        );
      }
      if (ch.value_cards !== undefined) {
        const card = b.cards.find((x) => x.id === id);
        if (card) patch.valueCardIds = valueCardIdsOf(b, card.laneId, ch.value_cards);
      }
      return cardOut(await apply({ type: 'card.update', cardId: id, patch }), id);
    }
    case 'set_status': {
      const id = cardRef();
      const applied = await apply({
        type: 'card.setStatus',
        cardId: id,
        statusId: statusId(b, reqString(a, 'status')),
      });
      return cardOut(applied, id);
    }
    case 'move_card': {
      const id = cardRef();
      const clone = target?.via ? b.clones?.find((k) => k.id === id) : undefined;
      if (clone) {
        const lane = laneId(b, reqString(a, 'lane'));
        const zoneArg = columnArg(a);
        const zone = zoneArg !== undefined ? zoneId(b, zoneArg) : lane === clone.laneId ? clone.zoneId : null;
        const { x, y } = placeCard(b, lane, zone, []);
        const moved = await apply({ type: 'clone.move', cloneId: id, laneId: lane, zoneId: zone, x, y });
        const now = moved.board.clones?.find((k) => k.id === id) ?? clone;
        return { clone: cloneOut(ctx, moved.board, now), url: ctx.urlFor(boardId, id) };
      }
      const card = b.cards.find((c) => c.id === id);
      if (!card) throw new CommandError('not_found', `card "${id}" not found`);
      const lane = laneId(b, reqString(a, 'lane'));
      const zoneArg = columnArg(a);
      const zone = zoneArg !== undefined ? zoneId(b, zoneArg) : lane === card.laneId ? card.zoneId : null;
      // The card lands after its group (#50): the one given, else its own. Placed as if it had left already.
      const group = a.group !== undefined ? groupArg(a.group) : (card.group ?? null);
      const from = group ? { ...b, cards: b.cards.filter((c) => c.id !== id) } : b;
      const { x, y } = placeCard(from, lane, zone, [], group ?? undefined);
      const move: Command = { type: 'card.move', cardId: id, laneId: lane, zoneId: zone, x, y };
      const regroup = a.group !== undefined && group !== (card.group ?? null);
      const setGroup: Command = { type: 'card.update', cardId: id, patch: { group: group ?? '' } };
      return cardOut(await apply(regroup ? { type: 'batch', commands: [setGroup, move] } : move), id);
    }
    case 'add_relation': {
      const from = cardIdOn(ctx.store, boardId, reqString(a, 'from'));
      const applied = await apply({
        type: 'relation.add',
        relation: {
          typeId: relationTypeId(b, reqString(a, 'type')),
          from,
          to: cardIdOn(ctx.store, boardId, reqString(a, 'to')),
        },
      });
      const cmd = applied.change.command;
      const id = cmd.type === 'relation.add' ? (cmd.relation.id as Id) : '';
      return { relation: applied.board.relations.find((r) => r.id === id), url: ctx.urlFor(boardId, from) };
    }
    case 'remove_relation': {
      const id = reqString(a, 'relation');
      const rel = b.relations.find((r) => r.id === id);
      await apply({ type: 'relation.remove', relationId: id });
      return { removed: id, url: ctx.urlFor(boardId, rel?.from) };
    }
    case 'reverse_relation': {
      const id = reqString(a, 'relation');
      const applied = await apply({ type: 'relation.reverse', relationId: id });
      const relation = applied.board.relations.find((r) => r.id === id);
      return { relation, url: ctx.urlFor(boardId, relation?.from) };
    }
    case 'retype_relation': {
      const id = reqString(a, 'relation');
      const applied = await apply({
        type: 'relation.retype',
        relationId: id,
        typeId: relationTypeId(b, reqString(a, 'type')),
      });
      const relation = applied.board.relations.find((r) => r.id === id);
      return { relation, url: ctx.urlFor(boardId, relation?.from) };
    }
    case 'set_presence': {
      if (!ctx.opts.live) throw new ToolError('live presence is not available on this server');
      const card = a.card;
      if (card !== null && (typeof card !== 'string' || card.trim() === '')) {
        throw new ToolError('card must be a card id, or null to clear');
      }
      if (a.doing !== undefined && typeof a.doing !== 'string') throw new ToolError('doing must be a string');
      ctx.opts.live.setAgentPresence(boardId, actor, card, a.doing);
      return { ok: true };
    }
    case 'add_note': {
      const id = cardRef();
      return cardOut(await apply({ type: 'note.add', cardId: id, text: reqString(a, 'text') }), id);
    }
    case 'set_column': {
      const { width, ...look } = columnPatch(a);
      const ref = optString(a, 'column');
      let id: Id;
      let applied: { board: Board };
      if (ref === undefined) {
        const { name, ...rest } = look;
        if (name === undefined) throw new ToolError('name is required to create a column');
        // A new column has nothing to clear: null fields are left out.
        const given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null));
        const added = await apply({ type: 'zone.add', zone: { name, ...given } });
        id = (findStep(added.change.command, 'zone.add')?.zone.id as Id) ?? '';
        applied = added;
        if (width !== undefined) applied = await apply({ type: 'zone.update', zoneId: id, patch: { width } });
      } else {
        id = zoneId(b, ref);
        applied = await apply({
          type: 'zone.update',
          zoneId: id,
          patch: { ...look, ...(width !== undefined && { width }) },
        });
      }
      return { column: applied.board.zones.find((z) => z.id === id), url: ctx.urlFor(boardId) };
    }
    case 'add_value_card': {
      const lane = laneId(b, reqString(a, 'lane'));
      const applied = await apply({
        type: 'valueCard.add',
        laneId: lane,
        valueCard: {
          title: reqString(a, 'title'),
          ...(a.target !== undefined && { target: a.target as { current: number; target: number; unit: string } }),
        },
      });
      const cmd = applied.change.command;
      const id = cmd.type === 'valueCard.add' ? cmd.valueCard.id : undefined;
      return { lane: applied.board.lanes.find((l) => l.id === lane), valueCard: id, url: ctx.urlFor(boardId) };
    }
  }
  throw new RpcError(-32602, `unknown tool ${name}`);
}
