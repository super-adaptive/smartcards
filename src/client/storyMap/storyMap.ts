/**
 * Where things land on a story map, worked out by pure functions of the board so the drawing and the handlers stay thin
 * and every rule is tested without a browser. Points and rects are in flow coordinates relative to the board's origin
 * (its top left, so the value column is to the left of the first column). The server decides everything else: these
 * only say which slot a gesture means.
 */

import { sameValue } from '../../shared/json';
import { boardLayout, GAP, type Rect, zoneAt } from '../../shared/layout';
import type { Drop } from '../../shared/placement';
import { itemsOf, MAX_SLOTS, SLOT_PITCH, type SlotPos, storyMapOf } from '../../shared/storyMap';
import type { Board, Command, Id } from '../../shared/types';
import type { CloneView } from '../canvas/clones';
import { cardOf } from '../canvas/links';

/** The y of the slice line above slot row `slice`: half a gap above the card at that slot. */
export const sliceY = (slice: number): number => slice * SLOT_PITCH + GAP / 2;

/** The slice a y position snaps to: the nearest slot boundary, from 0 to `MAX_SLOTS`. */
export const sliceAt = (y: number): number => Math.min(MAX_SLOTS, Math.max(0, Math.round((y - GAP / 2) / SLOT_PITCH)));

/** The column and slot under a point, or null in the value column, above the lane, past the last slot or outside the columns. */
export function slotAt(board: Board, point: { x: number; y: number }): SlotPos | null {
  if (point.y < 0) return null;
  const zoneId = zoneAt(board, point.x - boardLayout(board).headerWidth);
  if (zoneId === null) return null;
  const slot = Math.max(0, Math.floor((point.y - GAP / 2) / SLOT_PITCH));
  return slot < MAX_SLOTS ? { zoneId, slot } : null;
}

/** Where a card lies for a drop and its outline alike: the slot under its centre decides, not the pointer. */
const centreOf = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/**
 * What dropping cards or released items on a story map does: the slot under each one's centre, one `storyMap.place` for
 * one and a `batch` of them top to bottom for a selection (one undo step). The ones let go outside the columns, on
 * their own slot, or that the board doesn't hold snap back.
 */
export function planStoryDrop(board: Board, drops: Drop[]): { command: Command | null; snapBack: Id[] } {
  const items = new Map(itemsOf(board).map((i) => [i.id, i]));
  const commands: Command[] = [];
  const snapBack: Id[] = [];
  for (const drop of [...drops].sort((a, b) => a.rect.y - b.rect.y)) {
    const at = slotAt(board, centreOf(drop.rect));
    const item = items.get(drop.cardId);
    if (!at || !item || (item.zoneId === at.zoneId && item.slot === at.slot)) snapBack.push(drop.cardId);
    else commands.push({ type: 'storyMap.place', itemId: drop.cardId, zoneId: at.zoneId, slot: at.slot });
  }
  const command: Command | null =
    commands.length === 0 ? null : commands.length === 1 ? commands[0]! : { type: 'batch', commands };
  return { command, snapBack };
}

/** The slot a drag is over: the outline `story-slot-target` is drawn there. */
export interface SlotTarget extends SlotPos {
  boardId: Id;
}

/**
 * The slot an outline marks while cards are dragged over `board` at `rect` (the dragged card, relative to its origin; its centre decides, as in `planStoryDrop`), or null: not a story
 * map, outside the columns, a card of another board (it would be refused) or the one dragged card's own slot (a no-op).
 */
export function slotTargetFor(
  board: Board,
  dragged: readonly { boardId: Id; cardId: Id }[],
  rect: Rect,
  /** Whether the cards of this board are sent here (a brainstorm board, §8): they are outlined like the map's own. */
  sendsFrom: (boardId: Id) => boolean = () => false,
): SlotTarget | null {
  if (!board.storyMap || dragged.length === 0) return null;
  const foreign = dragged.filter((d) => d.boardId !== board.id);
  if (foreign.length > 0 && (foreign.length !== dragged.length || !foreign.every((d) => sendsFrom(d.boardId)))) {
    return null;
  }
  const at = slotAt(board, centreOf(rect));
  if (!at) return null;
  if (dragged.length === 1) {
    const own = itemsOf(board).find((i) => i.id === dragged[0]!.cardId);
    if (own && own.zoneId === at.zoneId && own.slot === at.slot) return null;
  }
  return { boardId: board.id, ...at };
}

/** The `storyMap.add` that N makes at a point, or null when the point is on no slot. */
export function storyCreate(board: Board, point: { x: number; y: number }, title: string): Command | null {
  const at = slotAt(board, point);
  return at ? { type: 'storyMap.add', card: { title }, zoneId: at.zoneId, slot: at.slot } : null;
}

/** How many cards "Release slice" would release: the unreleased cards above the line, in a column that feeds a lane. */
export function releaseCount(board: Board): number {
  const map = storyMapOf(board);
  if (!map) return 0;
  let n = 0;
  for (const item of itemsOf(board)) {
    if (!item.released && item.slot < map.slice && map.columns[item.zoneId] !== undefined) n++;
  }
  return n;
}

/** What a story map's frame and column headers read of its main board: its title and its lanes' titles. */
export interface StoryMain {
  title: string;
  lanes: readonly { id: Id; title: string }[];
}

const NO_MAINS: ReadonlyMap<Id, StoryMain> = new Map();

/**
 * For each story map among the boards, its main board's title and lanes, once the main board has loaded. Kept by value
 * with `previous` (the feed makes every board new on every change), so a main board changing a card renders no header.
 * A canvas without story maps answers one constant.
 */
export function storyMains(
  boards: ReadonlyMap<Id, Board | 'loading'>,
  previous?: ReadonlyMap<Id, StoryMain>,
): ReadonlyMap<Id, StoryMain> {
  const fresh = new Map<Id, StoryMain>();
  for (const [id, board] of boards) {
    if (board === 'loading') continue;
    const mainId = storyMapOf(board)?.mainBoardId;
    const main = mainId === undefined ? undefined : boards.get(mainId);
    if (!main || main === 'loading') continue;
    const next: StoryMain = { title: main.title, lanes: main.lanes.map((l) => ({ id: l.id, title: l.title })) };
    const was = previous?.get(id);
    fresh.set(id, was && sameValue(was, next) ? was : next);
  }
  if (fresh.size === 0) return NO_MAINS;
  const same = previous && previous.size === fresh.size && [...fresh].every(([id, m]) => previous.get(id) === m);
  return same ? previous : fresh;
}

/** The title of the main board lane a column feeds, or null while the main board is missing or has no such lane. */
export function columnLaneTitle(map: Board, zoneId: Id, main: StoryMain | undefined): string | null {
  const laneId = storyMapOf(map)?.columns[zoneId];
  if (laneId === undefined) return null;
  return main?.lanes.find((l) => l.id === laneId)?.title ?? null;
}

/** "Now in <lane>": the main card's lane title when the card has left the lane its column feeds, otherwise null. */
export function releasedNote(view: CloneView, map: Board, main: Board | undefined): { laneTitle: string } | null {
  if (view.gone !== null || !main) return null;
  const zoneId = view.clone.zoneId;
  const linked = zoneId === null ? undefined : storyMapOf(map)?.columns[zoneId];
  const card = cardOf(main, view.clone.of.cardId);
  if (linked === undefined || !card || card.laneId === linked) return null;
  const lane = main.lanes.find((l) => l.id === card.laneId);
  return lane ? { laneTitle: lane.title } : null;
}

const NO_STORY_MAPS: ReadonlyMap<Id, Id> = new Map();

/**
 * The story map of each main board among the boards, by the main board's id. Kept by value with `previous` (the feed
 * makes every board new on every change); a canvas without story maps answers one constant.
 */
export function storyMapsOf(
  boards: ReadonlyMap<Id, Board | 'loading'>,
  previous?: ReadonlyMap<Id, Id>,
): ReadonlyMap<Id, Id> {
  const fresh = new Map<Id, Id>();
  for (const [id, board] of boards) {
    const mainId = board === 'loading' ? undefined : storyMapOf(board)?.mainBoardId;
    if (mainId !== undefined && !fresh.has(mainId)) fresh.set(mainId, id);
  }
  if (fresh.size === 0) return NO_STORY_MAPS;
  return previous && sameValue(Object.fromEntries(previous), Object.fromEntries(fresh)) ? previous : fresh;
}
