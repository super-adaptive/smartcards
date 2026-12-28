/**
 * The story map (PR 10): a board whose columns are initiatives and whose items sit one per invisible slot, top to bottom
 * in priority order. Pure model, slot geometry, insert and push, and the story map's own commands. See the story map
 * design. This module and the board type import nothing from `commands.ts` (no import cycle): the core helpers arrive as
 * an argument of `applyStoryMapCommand`.
 */
import type { CoreHelpers } from './boardTypes/api';
import { rightEdge } from './columns';
import type { ApplyContext, Outcome } from './commands';
import { BOARD_ID } from './ids';
import { boardLayout, CARD_H, CARD_W, DEFAULT_LANE_H, GAP, minContentWidth } from './layout';
import type { Board, Card, Command, Id, Lane, ZoneDef } from './types';

export interface StoryMap {
  /** The main board this story map feeds: on the same canvas, of type `main`, fixed at creation. */
  mainBoardId: Id;
  /** For every column of the story map, the main board lane it feeds: chosen when the column is made, never changed. */
  columns: Record<Id /* zoneId */, Id /* laneId on the main board */>;
  /** The slice line: the number of slot rows above it (0 = at the top, nothing above). */
  slice: number;
}

export const STORY_MAP_TYPE = 'story-map';
/** Slots per column: 0..499. */
export const MAX_SLOTS = 500;

/**
 * The story map commands that act on two boards, or on a lane list another board can change: the canvas queue's, never
 * batch steps, and the ones that need `write` on the main board too.
 */
export const LINKED_COMMANDS: readonly string[] = ['storyMap.release', 'storyMap.unrelease', 'storyMap.addColumn'];
export const SLOT_PITCH = CARD_H + GAP;
/** One card wide, the least a story map column may be. */
export const STORY_COLUMN_W = CARD_W + 2 * GAP;

/** Where an item sits: a column and a slot in it. */
export interface SlotPos {
  zoneId: Id;
  slot: number;
}
/** One item's move by insert and push: `from` is null for a card that is new. Logged, so replay never recomputes it. */
export interface SlotMove {
  id: Id;
  from: SlotPos | null;
  to: SlotPos;
}
/** A column's new `x`, logged by `storyMap.addColumn` and `storyMap.removeColumn`: the items follow their column. */
export interface ColumnShift {
  zoneId: Id;
  x: number;
}

/**
 * One card of a resolved release: the story map card as it was (`card`, so the undo restores exactly what was released),
 * the id it has on the main board, and the clone that takes its slot (the clone has the card's own id). `index` is where
 * the card sat in the board's `cards`, so an undo puts it back in the same order.
 */
export interface ReleasedItem {
  id: Id;
  card: Card;
  mainCardId: Id;
  laneId: Id;
  zoneId: Id | null;
  x: number;
  y: number;
  index: number;
}
/** One card of a resolved unrelease: the card to restore, at the slot its clone sits on when the undo is resolved. */
export interface UnreleasedItem {
  id: Id;
  card: Card;
  zoneId: Id | null;
  x: number;
  y: number;
  index: number;
}

/** A card of the story map (unreleased) or a linked clone on it (released), with its column and slot. */
export interface StoryItem {
  id: Id;
  released: boolean;
  zoneId: Id;
  slot: number;
}

type Placed = Card | NonNullable<Board['clones']>[number];

export const storyMapOf = (board: Board): StoryMap | null => board.storyMap ?? null;

const clonesIn = (board: Board) => board.clones ?? [];
const isInteger = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The slot an item's y puts it on, or null when it is on none (above the first, between two, or not a number). */
export function slotOf(item: { y: number }): number | null {
  const s = (item.y - GAP) / SLOT_PITCH;
  return Number.isInteger(s) && s >= 0 ? s : null;
}

export const slotY = (slot: number): number => GAP + slot * SLOT_PITCH;

/** The x of items in a column. */
export function slotX(board: Board, zoneId: Id): number {
  const zone = board.zones.find((z) => z.id === zoneId);
  if (!zone) throw new Error(`column "${zoneId}" not found`);
  return zone.x + GAP;
}

/** Every card and clone that sits on a slot of a column. Items off the grid are left to `slotErrors`. */
export function itemsOf(board: Board): StoryItem[] {
  const items: StoryItem[] = [];
  const add = (list: readonly Placed[], released: boolean) => {
    for (const item of list) {
      const slot = slotOf(item);
      if (item.zoneId !== null && slot !== null) items.push({ id: item.id, released, zoneId: item.zoneId, slot });
    }
  };
  add(board.cards, false);
  add(clonesIn(board), true);
  return items;
}

/** The problems with the story map link of a board, on every board (`validateBoard`). */
export function storyMapShapeErrors(board: Board): string[] {
  const map: unknown = board.storyMap;
  const isMap = board.type === STORY_MAP_TYPE;
  if (map === undefined) return isMap ? [`a "${STORY_MAP_TYPE}" board needs its story map`] : [];
  if (!isMap) return ['only a story map has a story map'];
  const errors: string[] = [];
  const m = map as Partial<StoryMap> | null;
  if (typeof m !== 'object' || m === null) return ['story map must be an object'];
  if (typeof m.mainBoardId !== 'string' || !BOARD_ID.test(m.mainBoardId) || m.mainBoardId === board.id) {
    errors.push('story map: mainBoardId must be the id of another board');
  }
  const columns: unknown = m.columns;
  if (typeof columns !== 'object' || columns === null || Array.isArray(columns)) {
    errors.push('story map: columns must be a record');
  } else {
    const links = columns as Record<string, unknown>;
    const zoneIds = new Set(board.zones.map((z) => z.id));
    for (const id of zoneIds) {
      if (typeof links[id] !== 'string') errors.push(`column "${id}" has no main board lane`);
    }
    for (const id of Object.keys(links)) {
      if (!zoneIds.has(id)) errors.push(`story map link names column "${id}", which is not on this board`);
    }
  }
  if (!isInteger(m.slice) || m.slice < 0 || m.slice > MAX_SLOTS) {
    errors.push(`story map: slice must be an integer from 0 to ${MAX_SLOTS}`);
  }
  return errors;
}

/** What a story map must be beyond `validateBoard`: the slot invariant. New writes and creation only. */
export function slotErrors(board: Board): string[] {
  const errors: string[] = [];
  if (board.lanes.length !== 1) errors.push('a story map has exactly one lane');
  if (board.relations.length > 0) errors.push('a story map has no relations');
  if (board.lanes.some((l) => l.valueCards.length > 0)) errors.push('a story map has no value cards');
  if (board.activeCheckIn) errors.push('a story map has no check-in');
  for (const z of board.zones) {
    if (z.width < STORY_COLUMN_W) errors.push(`column "${z.name}" must be at least ${STORY_COLUMN_W} wide`);
  }
  const lane = board.lanes[0];
  const taken = new Map<string, Id>();
  const items: Placed[] = [...board.cards, ...clonesIn(board)];
  for (const item of items) {
    if (lane && item.laneId !== lane.id) {
      errors.push(`"${item.id}" is not in the story map's lane`);
      continue;
    }
    const zone = item.zoneId === null ? undefined : board.zones.find((z) => z.id === item.zoneId);
    if (!zone) {
      errors.push(`"${item.id}" must sit in a column`);
      continue;
    }
    const slot = slotOf(item);
    if (slot === null || item.x !== zone.x + GAP) {
      errors.push(
        `"${item.id}" is not on a slot of column "${zone.name}" (x must be ${zone.x + GAP}, y must be ${GAP} plus a multiple of ${SLOT_PITCH})`,
      );
      continue;
    }
    if (slot >= MAX_SLOTS) {
      errors.push(`"${item.id}" is past the last slot of column "${zone.name}" (${MAX_SLOTS - 1})`);
      continue;
    }
    const key = `${zone.id}/${slot}`;
    const other = taken.get(key);
    if (other !== undefined) errors.push(`slot ${slot} of column "${zone.name}" holds "${other}" and "${item.id}"`);
    else taken.set(key, item.id);
    if (lane && item.y + CARD_H > lane.height) {
      errors.push(`lane "${lane.id}" is too short for "${item.id}" (it needs a height of ${item.y + CARD_H})`);
    }
  }
  return errors;
}

/** The board a story map creation starts from: one lane, no columns, the main board's vocabulary, slice 0. */
export function initStoryMap(board: Board, input: { linked: Board | null }): Board | string[] {
  const { linked } = input;
  if (!linked) return ['a story map needs a main board to feed'];
  const linkedType = linked.type ?? 'main';
  if (linkedType !== 'main') return [`a story map feeds a main board, not a "${linkedType}" board`];
  return {
    ...board,
    type: STORY_MAP_TYPE,
    statuses: structuredClone(linked.statuses),
    doneStatusId: linked.doneStatusId,
    types: structuredClone(linked.types),
    fields: structuredClone(linked.fields),
    lanes: [{ id: 'story', title: 'Story map', height: DEFAULT_LANE_H, valueCards: [] }],
    zones: [],
    storyMap: { mainBoardId: linked.id, columns: {}, slice: 0 },
  };
}

type Refuse = Pick<CoreHelpers, 'error'>;

const itemById = (board: Board, id: Id): Placed | undefined =>
  board.cards.find((c) => c.id === id) ?? clonesIn(board).find((k) => k.id === id);

/**
 * Puts an item (a card or a clone of the board) on `slot` of column `zoneId`, inserting and pushing; mutates the working
 * copy. The item leaves its old slot first, then: an empty slot takes it; otherwise the run of items from `slot` down to
 * the first empty slot moves down by one. The lane grows (never shrinks) to two rows below the lowest item. Returns every
 * item that moved, the placed one included, and the lane's new height when it grew.
 */
export function placeItem(
  board: Board,
  itemId: Id,
  zoneId: Id,
  slot: number,
  core: Refuse,
): { moves: SlotMove[]; height: number | null } {
  const item = itemById(board, itemId);
  if (!item) throw core.error('not_found', `card "${itemId}" not found`);
  const zone = board.zones.find((z) => z.id === zoneId);
  if (!zone) throw core.error('not_found', `column "${zoneId}" not found`);
  const lane = board.lanes.find((l) => l.id === item.laneId);
  const was = itemsOf(board).find((i) => i.id === itemId);
  const from: SlotPos | null = was ? { zoneId: was.zoneId, slot: was.slot } : null;

  // The item has left its slot: what is left in the column is what it has to fit around.
  const rest = itemsOf(board).filter((i) => i.zoneId === zoneId && i.id !== itemId);
  const bySlot = new Map(rest.map((i) => [i.slot, i.id]));
  let end = slot;
  while (bySlot.has(end)) end++;
  if (end >= MAX_SLOTS) throw core.error('invalid', `column "${zone.name}" is full`);

  const moves: SlotMove[] = [];
  const x = slotX(board, zoneId);
  for (let s = end - 1; s >= slot; s--) {
    const pushed = itemById(board, bySlot.get(s)!)!;
    pushed.y = slotY(s + 1);
    moves.push({ id: pushed.id, from: { zoneId, slot: s }, to: { zoneId, slot: s + 1 } });
  }
  item.zoneId = zoneId;
  item.x = x;
  item.y = slotY(slot);
  if (from === null || from.zoneId !== zoneId || from.slot !== slot) {
    moves.push({ id: itemId, from, to: { zoneId, slot } });
  }
  return { moves, height: lane ? growLane(board, lane) : null };
}

/** Grows the lane to two rows below its lowest item, never shrinking it. The new height, or null when unchanged. */
function growLane(board: Board, lane: Lane): number | null {
  const lowest = Math.max(-1, ...itemsOf(board).map((i) => i.slot));
  const needed = GAP + (lowest + 2) * SLOT_PITCH;
  if (needed <= lane.height) return null;
  lane.height = needed;
  return needed;
}

/** Puts items where logged slot moves say (a send's `card.arrive`, which the planner worked out with `placeItem`). */
export function applySlotMoves(board: Board, moves: readonly SlotMove[], now: string, core: Refuse): void {
  applyMoves(board, moves, null, now, core);
}

/** Puts items where a logged entry says, and the lane at its logged height. Never decides anything. */
function applyMoves(
  board: Board,
  moves: readonly SlotMove[],
  height: number | null | undefined,
  now: string,
  core: Refuse,
) {
  for (const move of moves) {
    const item = itemById(board, move.id);
    if (!item) throw core.error('not_found', `card "${move.id}" not found`);
    item.zoneId = move.to.zoneId;
    item.x = slotX(board, move.to.zoneId);
    item.y = slotY(move.to.slot);
    if ('updatedAt' in item) item.updatedAt = now;
  }
  const lane = board.lanes[0];
  if (lane && typeof height === 'number') lane.height = height;
}

/** The steps that put moved items back where they were (not the ones that were new: those are deleted instead). */
function moveBackSteps(board: Board, moves: readonly SlotMove[]): Command[] {
  return moves
    .filter((m) => m.from !== null)
    .sort((a, b) => a.from!.slot - b.from!.slot)
    .map((m): Command => {
      const item = itemById(board, m.id)!;
      const back = {
        laneId: item.laneId,
        zoneId: m.from!.zoneId,
        x: slotX(board, m.from!.zoneId),
        y: slotY(m.from!.slot),
      };
      return 'of' in item
        ? { type: 'clone.move', cloneId: item.id, ...back }
        : { type: 'card.move', cardId: item.id, ...back };
    });
}

const checkSlot = (slot: unknown, core: Refuse): number => {
  if (!isInteger(slot) || slot < 0 || slot >= MAX_SLOTS) {
    throw core.error('invalid', `slot must be an integer from 0 to ${MAX_SLOTS - 1}`);
  }
  return slot;
};

function mapOf(board: Board, core: Refuse): StoryMap {
  const map = storyMapOf(board);
  if (!map) throw core.error('invalid', `board "${board.id}" is not a story map`);
  return map;
}

function laneHeightBack(lane: Lane | undefined, height: number | null | undefined, was: number): Command[] {
  return lane && typeof height === 'number' ? [{ type: 'lane.update', laneId: lane.id, patch: { height: was } }] : [];
}

type Of<T extends Command['type']> = Extract<Command, { type: T }>;

/** Applies one of the story map's commands to `board` (already a copy). */
export function applyStoryMapCommand(board: Board, cmd: Command, ctx: ApplyContext, core: CoreHelpers): Outcome {
  // New writes (the store gives `boardTypes`) are computed here; a replay puts things where the entry says they went.
  const fresh = ctx.boardTypes !== undefined;
  switch (cmd.type) {
    case 'storyMap.add':
      return addStory(board, cmd, ctx, core, fresh);
    case 'storyMap.place':
      return placeStory(board, cmd, ctx, core, fresh);
    case 'storyMap.setSlice': {
      const map = mapOf(board, core);
      if (!isInteger(cmd.slice) || cmd.slice < 0 || cmd.slice > MAX_SLOTS) {
        throw core.error('invalid', `slice must be an integer from 0 to ${MAX_SLOTS}`);
      }
      const was = map.slice;
      map.slice = cmd.slice;
      return { resolved: cmd, inverse: { type: 'storyMap.setSlice', slice: was }, cardIds: [] };
    }
    case 'storyMap.addColumn':
      return addColumn(board, cmd, ctx, core, fresh);
    case 'storyMap.removeColumn':
      return removeColumn(board, cmd, ctx, core, fresh);
    case 'storyMap.release':
      return applyRelease(board, cmd, ctx, core, fresh);
    case 'storyMap.unrelease':
      return applyUnrelease(board, cmd, ctx, core, fresh);
    default:
      throw core.error('invalid', `malformed command: "${(cmd as { type: string }).type}" is not a story map command`);
  }
}

/** Where a new card waits while insert and push settles it: on no slot at all. */
const PARKED_Y = -SLOT_PITCH;

function addStory(
  board: Board,
  cmd: Of<'storyMap.add'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  mapOf(board, core);
  const lane = board.lanes[0];
  if (!lane) throw core.error('invalid', 'a story map has no lane');
  core.zoneOf(board, cmd.zoneId);
  const slot = fresh ? checkSlot(cmd.slot, core) : cmd.slot;
  // Only what card.create takes from a client is kept: the place is the slot's, whatever the card carried.
  const rest: Record<string, unknown> = { ...cmd.card };
  for (const key of ['laneId', 'x', 'y', 'zoneId', 'relatedTo']) delete rest[key];
  const id = (rest.id as Id | undefined) ?? ctx.newId();
  const input = { ...rest, id, laneId: lane.id, zoneId: cmd.zoneId, x: slotX(board, cmd.zoneId), y: PARKED_Y };
  const made = core.apply(board, { type: 'card.create', card: input as Of<'card.create'>['card'] }, ctx);
  const was = lane.height;
  let moves: SlotMove[];
  let height: number | null;
  if (fresh || !Array.isArray(cmd.moves)) {
    ({ moves, height } = placeItem(board, id, cmd.zoneId, slot, core));
    for (const m of moves) {
      const item = itemById(board, m.id);
      if (item && 'updatedAt' in item) item.updatedAt = ctx.now;
    }
  } else {
    moves = cmd.moves;
    height = cmd.height ?? null;
    applyMoves(board, moves, height, ctx.now, core);
  }
  const logged = (made.resolved as Of<'card.create'>).card;
  const { laneId: _lane, x: _x, y: _y, zoneId: _zone, relatedTo: _related, ...card } = logged;
  const pushed = moves.filter((m) => m.id !== id);
  return {
    resolved: { type: 'storyMap.add', card, zoneId: cmd.zoneId, slot, moves, height },
    inverse: {
      type: 'batch',
      commands: [
        { type: 'card.delete', cardId: id },
        ...moveBackSteps(board, pushed),
        ...laneHeightBack(lane, height, was),
      ],
    },
    cardIds: moves.map((m) => m.id),
  };
}

function placeStory(
  board: Board,
  cmd: Of<'storyMap.place'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  mapOf(board, core);
  const lane = board.lanes[0];
  const item = itemById(board, cmd.itemId);
  if (!item) throw core.error('not_found', `card "${cmd.itemId}" not found`);
  core.zoneOf(board, cmd.zoneId);
  const slot = fresh ? checkSlot(cmd.slot, core) : cmd.slot;
  const was = lane?.height ?? 0;
  let moves: SlotMove[];
  let height: number | null;
  if (fresh || !Array.isArray(cmd.moves)) {
    ({ moves, height } = placeItem(board, cmd.itemId, cmd.zoneId, slot, core));
    for (const m of moves) {
      const moved = itemById(board, m.id);
      if (moved && 'updatedAt' in moved) moved.updatedAt = ctx.now;
    }
  } else {
    moves = cmd.moves;
    height = cmd.height ?? null;
    applyMoves(board, moves, height, ctx.now, core);
  }
  return {
    resolved: { type: 'storyMap.place', itemId: cmd.itemId, zoneId: cmd.zoneId, slot, moves, height },
    // A drop onto the item's own slot changes nothing: no inverse, so the client's undo stack gets no entry for it.
    inverse:
      moves.length === 0 && height === null
        ? null
        : { type: 'batch', commands: [...moveBackSteps(board, moves), ...laneHeightBack(lane, height, was)] },
    cardIds: moves.map((m) => m.id),
  };
}

const LOOK_KEYS = ['description', 'icon', 'image', 'color'] as const;

/** A column as the story map stores it, from what a command carried: only the keys a column has. */
function columnFrom(input: Of<'storyMap.addColumn'>['column'], id: Id, x: number, width: number): ZoneDef {
  const zone: ZoneDef = { id, name: input.name, x, width };
  for (const key of LOOK_KEYS) {
    const value = input[key];
    if (value !== undefined) (zone as unknown as Record<string, unknown>)[key] = structuredClone(value);
  }
  return zone;
}

function addColumn(
  board: Board,
  cmd: Of<'storyMap.addColumn'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const map = mapOf(board, core);
  const input = cmd.column;
  const id = input.id ?? ctx.newId();
  if (fresh) {
    if (!ctx.linkedLanes) throw core.error('invalid', "story map columns can't be checked here");
    if (!ctx.linkedLanes()?.includes(cmd.laneId)) {
      throw core.error('not_found', `lane "${String(cmd.laneId)}" is not on board "${map.mainBoardId}"`);
    }
  }
  if (board.zones.some((z) => z.id === id)) throw core.error('conflict', `column "${id}" already exists`);
  const zones = board.zones;
  const index = cmd.index ?? zones.length;
  if (!isInteger(index) || index < 0 || index > zones.length) {
    throw core.error('invalid', `column index ${String(index)} is out of range`);
  }
  const width = input.width ?? STORY_COLUMN_W;
  if (typeof width !== 'number' || !Number.isFinite(width))
    throw core.error('invalid', 'column width must be a number');
  if (fresh && width < STORY_COLUMN_W) {
    throw core.error('invalid', `column width must be at least ${STORY_COLUMN_W} (one card wide)`);
  }
  // A first column is one card wide, never the content width (`appendColumn`'s rule is not a story map's).
  const x = fresh ? (index < zones.length ? zones[index]!.x : rightEdge(zones)) : (input.x ?? rightEdge(zones));
  const moves: ColumnShift[] = fresh
    ? zones.slice(index).map((z) => ({ zoneId: z.id, x: z.x + width }))
    : [...(cmd.moves ?? [])];
  const shift = new Map(moves.map((m) => [m.zoneId, m.x]));
  const zone = columnFrom(input, id, x, width);
  const next = [
    ...zones.slice(0, index),
    zone,
    ...zones.slice(index).map((z) => ({ ...z, x: shift.get(z.id) ?? z.x })),
  ];
  // The lanes grow to fit the new column (a column past the content width would refuse every later write). A replay
  // takes the logged width; a new write takes the larger of what fits and what an undo asks to get back.
  const was = boardLayout(board).contentWidth;
  const asked =
    fresh && typeof cmd.contentWidth === 'number' && Number.isFinite(cmd.contentWidth) ? cmd.contentWidth : 0;
  const contentWidth = fresh ? Math.max(was, rightEdge(next), asked) : (cmd.contentWidth ?? was);
  core.apply(board, { type: 'config.update', patch: { zones: next, ...layoutPatch(board, contentWidth) } }, ctx);
  map.columns[id] = cmd.laneId;
  return {
    resolved: { type: 'storyMap.addColumn', column: { ...zone }, laneId: cmd.laneId, index, moves, contentWidth },
    inverse: { type: 'storyMap.removeColumn', zoneId: id, contentWidth: was, ifWidth: contentWidth },
    cardIds: [],
  };
}

/** The `layout` part of a zones patch, when the content width changes. */
function layoutPatch(board: Board, contentWidth: number): { layout?: { headerWidth: number; contentWidth: number } } {
  const layout = boardLayout(board);
  return contentWidth === layout.contentWidth && board.layout ? {} : { layout: { ...layout, contentWidth } };
}

function removeColumn(
  board: Board,
  cmd: Of<'storyMap.removeColumn'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const map = mapOf(board, core);
  const zone = core.zoneOf(board, cmd.zoneId);
  if (fresh) {
    const held = [...board.cards, ...clonesIn(board)].filter((c) => c.zoneId === zone.id).length;
    if (held > 0) throw core.error('conflict', `column "${zone.name}" still holds ${plural(held, 'card')}`);
  }
  const index = board.zones.indexOf(zone);
  const laneId = map.columns[zone.id]!;
  // The columns to its right close the gap, their items with them (the zones patch moves the items).
  const moves: ColumnShift[] = fresh
    ? board.zones
        .filter((z) => z !== zone && z.x >= zone.x + zone.width)
        .map((z) => ({ zoneId: z.id, x: z.x - zone.width }))
    : [...(cmd.moves ?? [])];
  const shift = new Map(moves.map((m) => [m.zoneId, m.x]));
  const was = boardLayout(board).contentWidth;
  const rest = board.zones.filter((z) => z !== zone).map((z) => ({ ...z, x: shift.get(z.id) ?? z.x }));
  // Removing a column leaves the width alone. An undo of an add asks for the width from before it, but only while the
  // width is still the one the add set (as `card.depart` does for a lane height); never below what still fits.
  const asks = typeof cmd.contentWidth === 'number' && Number.isFinite(cmd.contentWidth);
  let asked = was;
  if (asks && (!fresh || cmd.ifWidth === undefined || cmd.ifWidth === was)) asked = cmd.contentWidth!;
  if (fresh) asked = Math.max(asked, minContentWidth({ ...board, zones: rest }));
  core.apply(
    board,
    {
      type: 'config.update',
      patch: {
        zones: rest,
        ...layoutPatch(board, asked),
      },
    },
    ctx,
  );
  delete map.columns[zone.id];
  const { id, x: _x, ...column } = zone;
  return {
    resolved: { type: 'storyMap.removeColumn', zoneId: zone.id, moves, contentWidth: asked },
    inverse: { type: 'storyMap.addColumn', column: { ...column, id }, laneId, index, contentWidth: was },
    cardIds: [],
  };
}

/**
 * Applies a resolved release: each released card is replaced, in its slot, by a linked clone with the card's own id. A
 * release is resolved by the store (`planRelease`), which alone may send it on a new write (`serverNote`); replay takes
 * the logged entry as it is.
 */
function applyRelease(
  board: Board,
  cmd: Of<'storyMap.release'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  const map = mapOf(board, core);
  if (fresh && (!ctx.serverNote || !Array.isArray(cmd.items))) {
    throw core.error('invalid', 'a release is resolved by the server');
  }
  if (fresh && ctx.seq === undefined) throw core.error('invalid', 'a release needs its seq');
  if (!Array.isArray(cmd.items) || typeof cmd.mainBoardId !== 'string' || !cmd.createdBy) {
    throw core.error('invalid', 'malformed command: a release needs items, mainBoardId and createdBy');
  }
  if (fresh && cmd.mainBoardId !== map.mainBoardId) {
    throw core.error('invalid', `a release goes to board "${map.mainBoardId}", not "${cmd.mainBoardId}"`);
  }
  const clones: NonNullable<Board['clones']> = [];
  for (const item of cmd.items) {
    const at = board.cards.findIndex((c) => c.id === item.id);
    if (at < 0) throw core.error('not_found', `card "${item.id}" not found`);
    board.cards.splice(at, 1);
    clones.push({
      id: item.id,
      of: { boardId: cmd.mainBoardId, cardId: item.mainCardId },
      laneId: item.laneId,
      zoneId: item.zoneId,
      x: item.x,
      y: item.y,
      createdBy: structuredClone(cmd.createdBy),
    });
  }
  board.clones = [...clonesIn(board), ...clones];
  return {
    resolved: cmd,
    // Replay takes the logged inverse; only a new write knows its own seq.
    inverse: ctx.seq === undefined ? null : { type: 'storyMap.unrelease', releaseSeq: ctx.seq },
    cardIds: cmd.items.map((i) => i.id),
  };
}

/**
 * Applies a resolved unrelease: each clone becomes the card it was released as, at the slot the clone sits on, and the
 * cards go back where they stood in the board's list. The board drops its `clones` key with the last clone, as it had it.
 */
function applyUnrelease(
  board: Board,
  cmd: Of<'storyMap.unrelease'>,
  ctx: ApplyContext,
  core: CoreHelpers,
  fresh: boolean,
): Outcome {
  mapOf(board, core);
  if (fresh && (!ctx.serverNote || !Array.isArray(cmd.items))) {
    throw core.error('invalid', 'a release is resolved by the server');
  }
  if (!Array.isArray(cmd.items)) throw core.error('invalid', 'malformed command: an unrelease needs items');
  for (const item of cmd.items) {
    const at = clonesIn(board).findIndex((k) => k.id === item.id);
    if (at < 0) throw core.error('not_found', `linked clone "${item.id}" not found`);
    board.clones!.splice(at, 1);
  }
  if (board.clones && board.clones.length === 0) delete board.clones;
  // Ascending by the place each card had, so every insertion lands where the card stood.
  for (const item of [...cmd.items].sort((a, b) => a.index - b.index)) {
    const card: Card = structuredClone(item.card);
    Object.assign(card, { zoneId: item.zoneId, x: item.x, y: item.y });
    const at =
      Number.isInteger(item.index) && item.index >= 0 ? Math.min(item.index, board.cards.length) : board.cards.length;
    board.cards.splice(at, 0, card);
  }
  const ids = cmd.items.map((i) => i.id);
  return { resolved: cmd, inverse: { type: 'storyMap.release', cardIds: ids }, cardIds: ids };
}

/**
 * What a story map says to a write on its main board: the deletion of a lane one of its columns feeds is refused, alone
 * or as a batch step (an undo of a lane creation included). Asked by the store only, and only for lane deletions.
 */
export function vetoLinkedLaneDelete(self: Board, other: Board, resolved: Command): string[] {
  const map = storyMapOf(self);
  if (!map) return [];
  const steps: readonly Command[] =
    resolved.type === 'batch' && Array.isArray(resolved.commands) ? resolved.commands : [resolved];
  const messages: string[] = [];
  for (const step of steps) {
    if (step?.type !== 'lane.delete') continue;
    const lane = other.lanes.find((l) => l.id === step.laneId);
    for (const [zoneId, laneId] of Object.entries(map.columns)) {
      if (laneId !== step.laneId) continue;
      const column = self.zones.find((z) => z.id === zoneId);
      messages.push(
        `lane "${lane?.title ?? step.laneId}" feeds column "${column?.name ?? zoneId}" of story map "${self.title}": remove that column first`,
      );
    }
  }
  return messages;
}

/**
 * What a story map says to a cross-board move of cards on its main board (phase 5, M8): a card it holds as released (a
 * linked clone of the main card, which only a release makes) stays on that board. Asked by the move planner.
 */
export function vetoReleasedMove(self: Board, other: Board, resolved: Command): string[] {
  if (!storyMapOf(self) || resolved?.type !== 'card.moveToBoard' || !Array.isArray(resolved.places)) return [];
  const moving = new Set(resolved.places.map((p) => p?.cardId));
  return clonesIn(self)
    .filter((k) => k.of.boardId === other.id && moving.has(k.of.cardId))
    .map((k) => {
      const title = other.cards.find((c) => c.id === k.of.cardId)?.title ?? k.of.cardId;
      return `"${title}" was released from ${self.title}: it stays on ${other.title}`;
    });
}

/** Everything a story map refuses on a board it is linked to: a lane deletion it feeds, a move of a released card. */
export function vetoLinkedWrite(self: Board, other: Board, resolved: Command): string[] {
  return [...vetoLinkedLaneDelete(self, other, resolved), ...vetoReleasedMove(self, other, resolved)];
}

const MAX_BOARD_ID = 63; // the length `BOARD_ID` allows

/** The id of the story map made for `mainId`: `<mainId>-map`, or `-map-2`, `-map-3` … when taken; always a board id's length. */
export function storyMapId(mainId: Id, taken: ReadonlySet<Id>): Id {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '-map' : `-map-${n}`;
    const id = mainId.slice(0, MAX_BOARD_ID - suffix.length) + suffix;
    if (!taken.has(id)) return id;
  }
}
