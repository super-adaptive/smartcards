import { useContext, useMemo } from 'react';
import type { BoardTypeRegistry } from '../../shared/boardTypes/api';
import {
  BUILT_IN_BOARD_TYPES,
  boardTypeOf,
  crossBoard,
  MAIN_BOARD_TYPE,
  STORY_MAP_TYPE,
  typeAllows,
} from '../../shared/boardTypes/registry';
import { archivedOf } from '../../shared/brainstorm';
import { NO_CARDS_ONTO_STORY_MAP, STORY_CARDS_REACH_MAIN_BY_RELEASE } from '../../shared/cardMove';
import { type Clone, clonesOf } from '../../shared/clones';
import { closedLaneIds } from '../../shared/derive';
import type { Rect } from '../../shared/layout';
import { type CloneDrop, defaultPlace, planMovePlaces } from '../../shared/placement';
import { itemsOf, slotX, slotY } from '../../shared/storyMap';
import type { Board, Card, Command, Id, MovePlace } from '../../shared/types';
import { slotAt } from '../storyMap/storyMap';
import { CanvasToolsContext } from './boardContexts';
import type { CardFlowNode } from './CardNode';
import type { DragMode } from './dragMode';
import type { BoardTarget } from './menus';
import { boardAccess, RolesContext } from './roles';
import type { BoardHandlers } from './scopes';
import type { BoardWrites } from './useBoardWrites';

/** What a host's gestures need to act for the owner of a clone (F14): its writes, the viewer's role on it, its title. */
export interface CloneTools {
  /** The owner's writes: its feed (so the change shows at once) and its undo target. Null while that board has none. */
  writesOf(boardId: Id): Pick<BoardWrites, 'run' | 'boardRef'> | null;
  canWriteOf(boardId: Id): boolean;
  /** The title of a board, for the words of a refusal. */
  titleOf(boardId: Id): string;
}

export const NO_CLONE_TOOLS: CloneTools = {
  writesOf: () => null,
  canWriteOf: () => false,
  titleOf: () => 'its board',
};

export function useCloneTools(): CloneTools {
  const { writesOf } = useContext(CanvasToolsContext);
  const roles = useContext(RolesContext);
  return useMemo<CloneTools>(
    () => ({
      writesOf: writesOf ?? (() => null),
      canWriteOf: (boardId) => boardAccess(roles, boardId).canWrite,
      titleOf: (boardId) => writesOf?.(boardId)?.boardRef.current?.title || 'its board',
    }),
    [writesOf, roles],
  );
}

/** Who a gesture on a card of the host really acts on: the card itself, or for a clone the owner's card. */
export interface Acting {
  /** The board whose lookups, statuses and writes the gesture uses: the owner's for a clone. */
  board: Board;
  /** The card's id on that board. */
  cardId: Id;
  /** Null for a placeholder (the owner's card or board is gone, or not known). */
  card: Card | undefined;
  canWrite: boolean;
  run: BoardWrites['run'];
  clone: Clone | null;
}

/** Resolves the card a gesture on `cardId` acts on: the owner's for a clone (F14), else the host's own. */
export function actingOn(
  host: { board: Board; canWrite: boolean; run: BoardWrites['run'] },
  cardId: Id,
  tools: CloneTools,
): Acting {
  const clone = clonesOf(host.board).find((k) => k.id === cardId);
  if (!clone) {
    return {
      board: host.board,
      cardId,
      card: host.board.cards.find((c) => c.id === cardId),
      canWrite: host.canWrite,
      run: host.run,
      clone: null,
    };
  }
  const owner = tools.writesOf(clone.of.boardId);
  const board = owner?.boardRef.current ?? host.board;
  return {
    board,
    cardId: clone.of.cardId,
    card: owner ? board.cards.find((c) => c.id === clone.of.cardId) : undefined,
    canWrite: tools.canWriteOf(clone.of.boardId),
    run: owner?.run ?? (() => {}),
    clone,
  };
}

export const readOnlyText = (boardTitle: string) => `Read-only: you may not edit ${boardTitle}`;
export const placeRefusedText = (boardTitle: string) => `You can't place cards on ${boardTitle}: you may not edit it`;

/** The cards of a drag that a drop on `host` would clone: not the host's own, not clones, not one the host already shows. */
function cloneable(host: Board, nodes: readonly CardFlowNode[]): CardFlowNode[] {
  const shown = new Set(clonesOf(host).map((k) => JSON.stringify([k.of.boardId, k.of.cardId])));
  return nodes.filter(
    (n) => !n.data.clone && n.data.boardId !== host.id && !shown.has(JSON.stringify([n.data.boardId, n.data.card.id])),
  );
}

/**
 * The cards of a drag that a drop on `host` clones (F21): not the host's own, not clones (they snap back), not a card the
 * host already shows. `rectOf` says where a node was let go, in the host's coordinates.
 */
export function cloneDrops(
  host: Board,
  nodes: readonly CardFlowNode[],
  rectOf: (node: CardFlowNode) => Rect,
): CloneDrop[] {
  return cloneable(host, nodes).map((n) => ({
    of: { boardId: n.data.boardId, cardId: n.data.card.id },
    rect: rectOf(n),
  }));
}

/**
 * The cards of a drag that a move from `home` takes (M10): its real cards, also one the host already shows as a clone
 * (the server removes that clone). Clones in the drag snap back and are ignored. `rectOf` is in the host's coordinates.
 */
export function moveDrops(
  home: Board,
  nodes: readonly CardFlowNode[],
  rectOf: (node: CardFlowNode) => Rect,
): { cardId: Id; rect: Rect }[] {
  return nodes
    .filter((n) => !n.data.clone && n.data.boardId === home.id)
    .map((n) => ({ cardId: n.data.card.id, rect: rectOf(n) }));
}

export { NO_CARDS_ONTO_STORY_MAP, STORY_CARDS_REACH_MAIN_BY_RELEASE };

/** A board's type as this build reads it: one it does not know is a main board. */
const knownType = (b: Pick<Board, 'type'>, registry: BoardTypeRegistry) =>
  registry.get(boardTypeOf(b)) ? boardTypeOf(b) : MAIN_BOARD_TYPE;

/**
 * What letting cards of `home` go over `host` does (F20): `'clone'` (PR 9: a linked clone of each on `host`) when both
 * board types consent, else the words of the refusal. A story map's cards reach the main board only by a release, and a
 * story map takes none from other boards, whichever boards they are. A type this build does not know is a main board.
 */
export function crossDrop(
  home: Pick<Board, 'type'>,
  host: Pick<Board, 'type' | 'title'>,
  registry: BoardTypeRegistry = BUILT_IN_BOARD_TYPES,
): 'clone' | { refused: string } {
  const [from, to] = [knownType(home, registry), knownType(host, registry)];
  const hostType = registry.get(to);
  if (crossBoard(registry, 'clone', from, to) && hostType && typeAllows(hostType, 'clone.add')) return 'clone';
  if (from === STORY_MAP_TYPE) return { refused: STORY_CARDS_REACH_MAIN_BY_RELEASE };
  if (to === STORY_MAP_TYPE) return { refused: NO_CARDS_ONTO_STORY_MAP };
  return { refused: `${host.title} takes no cards from other boards` };
}

/** What the viewer may do with a drag of `home`'s cards let go over another board (M10). */
export interface DropChoices {
  /** The drop is a send (§8): it runs at once, with no pop-up, and never clones. */
  send?: true;
  /** Move here: write on both boards, both types allow `card.moveToBoard`, at least one dropped card is no clone. */
  move: boolean;
  /** Clone here: today's `crossDrop === 'clone'`, write on the host, and a dropped card the host does not show yet. */
  clone: boolean;
  /** When neither is offered, the words that say why (absent when the drag held only clones, or nothing new). */
  refused?: string;
}

export function dropChoices(
  home: Board,
  host: Board,
  dropped: readonly CardFlowNode[],
  may: { writeHome: boolean; writeHost: boolean; adminHome?: boolean },
  registry: BoardTypeRegistry = BUILT_IN_BOARD_TYPES,
): DropChoices {
  const allows = (b: Board) => {
    const type = registry.get(knownType(b, registry));
    return !!type && typeAllows(type, 'card.moveToBoard');
  };
  const own = dropped.filter((n) => !n.data.clone && n.data.boardId === home.id);
  if (registry.get(knownType(home, registry))?.leavesCloneOnMove) return sendChoices(home, host, own, may, registry);
  const cross = crossDrop(home, host, registry);
  const move = may.writeHome && may.writeHost && allows(home) && allows(host) && own.length > 0;
  const clone = cross === 'clone' && may.writeHost && cloneable(host, own).length > 0;
  if (move || clone || own.length === 0) return { move, clone };
  if (cross !== 'clone') return { move, clone, refused: cross.refused };
  if (!may.writeHost) return { move, clone, refused: placeRefusedText(host.title) };
  return { move, clone };
}

export const sendNeedsAdminText = (homeTitle: string) => `Only a board admin of ${homeTitle} can send its cards`;
export const archivedSendText = (homeTitle: string) => `${homeTitle} is archived: it sends nothing`;

/**
 * A drop from a board whose moves are sends (a brainstorm board, §8): never a clone, and the send itself needs board admin
 * of the home board and write on the target. The target's type decides the rest on the server; the words of its refusal
 * come back in the notice.
 */
function sendChoices(
  home: Board,
  host: Board,
  own: readonly CardFlowNode[],
  may: { writeHome: boolean; writeHost: boolean; adminHome?: boolean },
  registry: BoardTypeRegistry,
): DropChoices {
  const no = (refused?: string): DropChoices => ({ move: false, clone: false, ...(refused && { refused }) });
  if (own.length === 0) return no();
  const [from, to] = [knownType(home, registry), knownType(host, registry)];
  const hostType = registry.get(to);
  if (archivedOf(home)) return no(archivedSendText(home.title));
  if (!hostType || !typeAllows(hostType, 'card.arrive') || !crossBoard(registry, 'transfer', from, to)) {
    return no(`${host.title} takes no cards from other boards`);
  }
  if (!may.writeHome || !may.adminHome) return no(sendNeedsAdminText(home.title));
  if (!may.writeHost) return no(placeRefusedText(host.title));
  return { move: true, clone: false, send: true };
}

/**
 * The boards the card menu offers for one real card of `home` (M12): the same `dropChoices` a drop asks, per other board
 * `may` lets the viewer write, so the menu and the drop never disagree. A board with no choice is left out.
 */
export function cardTargets(
  home: Board,
  boards: readonly Board[],
  card: Card,
  writeHome: boolean,
  writes: (boardId: Id) => boolean,
  registry: BoardTypeRegistry = BUILT_IN_BOARD_TYPES,
  adminHome = false,
): BoardTarget[] {
  // `dropChoices` reads a dragged node's board, card and clone flag only.
  const node = { data: { boardId: home.id, card } } as unknown as CardFlowNode;
  const out: BoardTarget[] = [];
  for (const host of boards) {
    if (host.id === home.id) continue;
    const may = { writeHome, writeHost: writes(host.id), adminHome };
    const { move, clone, send } = dropChoices(home, host, [node], may, registry);
    if (!move && !clone) continue;
    const closed = closedLaneIds(host);
    // A story map takes a card into a column, so its column names stand where lanes would.
    const lanes = host.storyMap
      ? host.zones.map((z) => ({ id: z.id, name: z.name }))
      : host.lanes.filter((l) => !closed.has(l.id)).map((l) => ({ id: l.id, name: l.title }));
    out.push({ boardId: host.id, title: host.title, lanes, move, clone, ...(send && { send }) });
  }
  return out;
}

/** Where the menu's Move to board puts the card on `host`: the lane's default point, in the column it sits in. */
export function menuMovePlace(host: Board, cardId: Id, laneId: Id): MovePlace {
  // A story map's "lane" is a column: the card goes under the last item of that column.
  if (host.storyMap) {
    const last = Math.max(
      -1,
      ...itemsOf(host)
        .filter((i) => i.zoneId === laneId)
        .map((i) => i.slot),
    );
    return { cardId, laneId: host.lanes[0]?.id ?? 'story', zoneId: laneId, x: slotX(host, laneId), y: slotY(last + 1) };
  }
  const { x, y, zoneId } = defaultPlace(host, laneId);
  return { cardId, laneId, zoneId, x, y };
}

/** The `clone.add` the menu's Clone to board sends to `host`, at the same place. */
export function menuCloneCommand(host: Board, of: { boardId: Id; cardId: Id }, laneId: Id): Command {
  const { x, y, zoneId } = defaultPlace(host, laneId);
  return { type: 'clone.add', clone: { of, laneId, zoneId, x, y } };
}

/**
 * Where cards let go on a story map land (§8): the slot under each one's centre, top card first. A card that falls on a slot
 * an earlier card of the same drop took goes to the next one, so a selection keeps its order. `rect`s are in the board's
 * coordinates. The server's planner inserts and pushes the cards already there.
 */
export function planSlotPlaces(
  host: Board,
  drops: { cardId: Id; rect: Rect }[],
): { places: MovePlace[]; snapBack: Id[] } {
  const places: MovePlace[] = [];
  const snapBack: Id[] = [];
  const taken = new Map<Id, number>();
  const laneId = host.lanes[0]?.id ?? 'story';
  for (const { cardId, rect } of [...drops].sort((a, b) => a.rect.y - b.rect.y)) {
    const at = slotAt(host, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
    if (!at) {
      snapBack.push(cardId);
      continue;
    }
    const slot = Math.max(at.slot, (taken.get(at.zoneId) ?? -1) + 1);
    taken.set(at.zoneId, slot);
    places.push({ cardId, laneId, zoneId: at.zoneId, x: slotX(host, at.zoneId), y: slotY(slot) });
  }
  return { places, snapBack };
}

/** The words for cards of a move that no open lane of `hostTitle` took. */
export const didNotFitText = (n: number, hostTitle: string) =>
  `${n} ${n === 1 ? 'card' : 'cards'} didn't fit a lane on ${hostTitle}`;

/** The choices of a drop, ready to run: only those the viewer may make are present. */
export interface DropOffer {
  /** A send: it runs at once on let-go and has no pop-up (§8). */
  send?: true;
  move?: () => void;
  clone?: () => void;
}

/**
 * Cards of `home` let go over another board `host`: they always go back home first (M10). Then the choices the viewer
 * may make are returned, to be picked in the drop pop-up or by ⌥ (M11); nothing is sent until one runs. With no choice
 * the board says why on its notice line (when there is something to say) and null is returned.
 */
export function dropAcross(
  home: { board: Board; handlers: Pick<BoardHandlers, 'snapBack' | 'notice' | 'moveCards'> },
  host: { board: Board; handlers: Pick<BoardHandlers, 'placeClones'> },
  dropped: CardFlowNode[],
  rectOf: (node: CardFlowNode) => Rect,
  may: { writeHome: boolean; writeHost: boolean; adminHome?: boolean },
  registry: BoardTypeRegistry = BUILT_IN_BOARD_TYPES,
): DropOffer | null {
  home.handlers.snapBack(dropped);
  const choices = dropChoices(home.board, host.board, dropped, may, registry);
  if (!choices.move && !choices.clone) {
    if (choices.refused) home.handlers.notice(choices.refused);
    return null;
  }
  const offer: DropOffer = choices.send ? { send: true } : {};
  if (choices.move) {
    const drops = moveDrops(home.board, dropped, rectOf);
    const { places, snapBack } = host.board.storyMap
      ? planSlotPlaces(host.board, drops)
      : planMovePlaces(host.board, drops);
    offer.move = () => {
      // The cards outside every open lane of the host stay home (they snapped back); the rest move.
      if (places.length > 0) home.handlers.moveCards(host.board.id, places);
      // After the send: `run` clears the notice line as it sends, and a refusal then replaces these words.
      if (snapBack.length > 0) home.handlers.notice(didNotFitText(snapBack.length, host.board.title));
    };
  }
  if (choices.clone) {
    const drops = cloneDrops(host.board, dropped, rectOf);
    offer.clone = () => host.handlers.placeClones(drops);
  }
  return offer;
}

/**
 * What letting go over another board does with its offer (M11): with ⌥ shown (`'clone'`) and Clone offered, the clone is
 * placed at once and no pop-up opens; otherwise the pop-up opens with the offer. ⌥ never moves.
 */
export function letGo(offer: DropOffer | null, mode: DragMode, open: (offer: DropOffer) => void): void {
  if (!offer) return;
  if (offer.send && offer.move) offer.move();
  else if (mode === 'clone' && offer.clone) offer.clone();
  else open(offer);
}
