// Story map tools of the MCP server: making a story map, its columns, its slots and its releases, and how a story map
// reads in get_board.

import { CommandError } from '../../shared/commands';
import { BOARD_ID_MAX } from '../../shared/ids';
import { itemsOf, STORY_MAP_TYPE, storyMapOf } from '../../shared/storyMap';
import type { Board, Id, ZonePatch } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { CreationTarget } from '../canvasStore';
import type { ToolContext } from '../mcp';
import type { BoardStore } from '../store';
import { type Args, actorOf, columnArg, demandRealIcon, laneId, optString, reqString, ToolError, zoneId } from './args';
import { boardWriter } from './boardTools';
import { boardArg } from './canvasTools';

/**
 * What get_board adds on a story map: its `story_map` section, and for each card and clone its `slot` and whether it is
 * `released`. Null for any other board.
 */
export function storyMapSection(b: Board, store: BoardStore) {
  const map = storyMapOf(b);
  if (!map) return null;
  const main = store.boardMeta(map.mainBoardId) ? store.get(map.mainBoardId) : null;
  const items = new Map(itemsOf(b).map((i) => [i.id, i]));
  return {
    story_map: {
      main_board: map.mainBoardId,
      slice: map.slice,
      columns: b.zones.map((z) => {
        const lane = map.columns[z.id];
        return {
          id: z.id,
          name: z.name,
          lane: lane ?? null,
          lane_title: main?.lanes.find((l) => l.id === lane)?.title ?? null,
        };
      }),
    },
    /** A card's or clone's place in its column. */
    mark: (id: Id) => ({ slot: items.get(id)?.slot ?? null, released: items.get(id)?.released ?? false }),
  };
}

/**
 * The story map a tool was named for and its main board. A story map's release and its columns also need `write` on the
 * main board, asked here before the roster is joined (as REST does up front, F21); the board's queue turn asks again.
 */
async function storyMapWriter(ctx: ToolContext, a: Args, principal: Principal, needsMain: boolean) {
  const { boardId, canvasId } = boardArg(ctx, a, principal);
  const mainId = ctx.store.mainBoardOf(boardId);
  if (mainId === null) throw new ToolError(`board "${boardId}" is not a story map`);
  if (needsMain) ctx.authorize.authorize(principal, { canvasId, boardId: mainId }, 'write');
  return { ...(await boardWriter(ctx, a, principal, { boardId, canvasId })), boardId, mainId };
}

/** The first of `<main>-map`, `<main>-map-2`, … that is not a board yet, cut to a board id's length. */
function freeMapId(store: BoardStore, mainId: Id): Id {
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '-map' : `-map-${n}`;
    const candidate = mainId.slice(0, BOARD_ID_MAX - tail.length) + tail;
    if (!store.boardMeta(candidate)) return candidate;
  }
}

export async function createStoryMap(ctx: ToolContext, a: Args, principal: Principal) {
  const { boardId: mainId, canvasId } = boardArg(ctx, { board: reqString(a, 'main_board') }, principal);
  // As REST asks: `createBoard` on the canvas, then `write` on the main board; again first in the canvas turn.
  const check = (target: CreationTarget) => {
    ctx.authorize.authorize(principal, { canvasId }, 'createBoard');
    if (target.mainBoardId !== undefined) {
      ctx.authorize.authorize(principal, { canvasId, boardId: target.mainBoardId }, 'write');
    }
  };
  const options = { type: STORY_MAP_TYPE, mainBoardId: mainId };
  check(ctx.store.canvases.creationTarget(canvasId, options));
  const actor = actorOf(a, principal);
  const title = optString(a, 'title') ?? `${ctx.store.get(mainId).title} story map`;
  const id = freeMapId(ctx.store, mainId);
  const made = await ctx.store.canvases.createBoard(canvasId, id, title, actor, {
    principal: principal.user.id,
    check,
    type: STORY_MAP_TYPE,
    mainBoardId: mainId,
  });
  return { board: made.id, title: made.title, main_board: mainId, url: ctx.urlFor(made.id) };
}

export async function addStoryColumn(ctx: ToolContext, a: Args, principal: Principal) {
  const { apply, boardId, mainId } = await storyMapWriter(ctx, a, principal, true);
  const main = ctx.store.get(mainId);
  const lane = laneId(main, reqString(a, 'lane'));
  const color = optString(a, 'color');
  const icon = optString(a, 'icon');
  demandRealIcon(a);
  const applied = await apply({
    type: 'storyMap.addColumn',
    column: {
      name: reqString(a, 'name'),
      ...(color !== undefined && { color: color as NonNullable<ZonePatch['color']> }),
      ...(icon !== undefined && { icon }),
    },
    laneId: lane,
  });
  const cmd = applied.change.command;
  const id = cmd.type === 'storyMap.addColumn' ? (cmd.column.id as Id) : '';
  const zone = applied.board.zones.find((z) => z.id === id);
  return {
    column: { ...zone, id, lane, lane_title: main.lanes.find((l) => l.id === lane)?.title ?? null },
    url: ctx.urlFor(boardId),
  };
}

export async function placeStory(ctx: ToolContext, a: Args, principal: Principal) {
  const { apply, board, boardId } = await storyMapWriter(ctx, a, principal, false);
  const b = board();
  const column = columnArg(a);
  if (column === undefined) throw new ToolError('column is required');
  const zone = zoneId(b, column);
  const card = optString(a, 'card');
  const title = optString(a, 'title');
  if (card === undefined && title === undefined) throw new ToolError('give card (to move it) or title (to create one)');
  if (card !== undefined && title !== undefined) {
    throw new ToolError('give either card (to move it) or title (to create one), not both');
  }
  let slot = a.slot;
  if (slot !== undefined && (typeof slot !== 'number' || !Number.isInteger(slot))) {
    throw new ToolError('slot must be a whole number');
  }
  if (slot === undefined) {
    // The moved item doesn't count; when it is the column's lowest already, it stays where it is (a no-op).
    const inColumn = itemsOf(b).filter((i) => i.zoneId === zone);
    const own = inColumn.find((i) => i.id === card);
    const lowest = Math.max(-1, ...inColumn.filter((i) => i.id !== card).map((i) => i.slot));
    slot = own && own.slot > lowest ? own.slot : lowest + 1;
  }
  const applied = await apply(
    card !== undefined
      ? { type: 'storyMap.place', itemId: card, zoneId: zone, slot: slot as number }
      : { type: 'storyMap.add', card: { title: title as string }, zoneId: zone, slot: slot as number },
  );
  const cmd = applied.change.command;
  const itemId = cmd.type === 'storyMap.add' ? (cmd.card.id as Id) : (card as Id);
  const moves = cmd.type === 'storyMap.add' || cmd.type === 'storyMap.place' ? (cmd.moves ?? []) : [];
  return {
    item: {
      id: itemId,
      column: zone,
      slot: slot as number,
      released: !applied.board.cards.some((c) => c.id === itemId),
    },
    card: applied.board.cards.find((c) => c.id === itemId),
    pushed: moves.filter((m) => m.id !== itemId).map((m) => ({ card: m.id, slot: m.to.slot })),
    url: ctx.urlFor(boardId, itemId),
  };
}

export async function setSlice(ctx: ToolContext, a: Args, principal: Principal) {
  const { apply, boardId } = await storyMapWriter(ctx, a, principal, false);
  const slice = a.slice;
  if (typeof slice !== 'number' || !Number.isInteger(slice)) throw new ToolError('slice must be a whole number');
  await apply({ type: 'storyMap.setSlice', slice });
  return { slice, url: ctx.urlFor(boardId) };
}

export async function releaseSlice(ctx: ToolContext, a: Args, principal: Principal) {
  const { apply, boardId, mainId } = await storyMapWriter(ctx, a, principal, true);
  const cards = a.cards;
  if (cards !== undefined && (!Array.isArray(cards) || cards.some((c) => typeof c !== 'string'))) {
    throw new ToolError('cards must be an array of card ids');
  }
  const applied = await apply({ type: 'storyMap.release', ...(cards !== undefined && { cardIds: cards as Id[] }) });
  const cmd = applied.change.command;
  if (cmd.type !== 'storyMap.release') throw new CommandError('invalid', 'the release was not recorded');
  const lanes = ctx.store.get(mainId).lanes;
  // A released card's lane on the main board is its column's; the item's own laneId is the story map's single lane.
  const laneOf = (zoneId: Id | null) => (zoneId === null ? null : (applied.board.storyMap?.columns[zoneId] ?? null));
  return {
    main_board: mainId,
    released: (cmd.items ?? []).map((i) => {
      const lane = laneOf(i.zoneId);
      return {
        card: i.id,
        main_card: i.mainCardId,
        lane,
        lane_title: lanes.find((l) => l.id === lane)?.title ?? null,
      };
    }),
    url: ctx.urlFor(boardId),
  };
}
