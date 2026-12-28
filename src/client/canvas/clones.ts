import { type Clone, cloneEnd, clonesOf } from '../../shared/clones';
import { sameValue } from '../../shared/json';
import type { CardRef } from '../../shared/links';
import { storyMapOf } from '../../shared/storyMap';
import type { Board, Card, Id } from '../../shared/types';
import { releasedNote } from '../storyMap/storyMap';
import { cardOf } from './links';

/** What the client holds of the canvas's boards: loaded, listed but still loading (never "gone"), or absent (not on it). */
export type CloneBoards = ReadonlyMap<Id, Board | 'loading'>;

/** What a host draws for one of its clones. */
export interface CloneView {
  clone: Clone;
  /** The owner's card at the clone's place (`id`, lane, column, x and y are the clone's); null when it is gone. */
  card: Card | null;
  /** Why there is no card: it was deleted on its board, or its board is not on this canvas. */
  gone: 'card' | 'board' | null;
  ownerTitle: string;
  /** The title of the lane the card sits in on its own board. */
  laneTitle: string | null;
  /** On a story map: the lane the main card has moved to, when it left its column's lane ("Now in …"); else null. */
  movedTo?: string | null;
}

/** A clone of a card, as the owner's card shows it: the board it is on and its id there. */
export interface ClonedOn {
  boardId: Id;
  cloneId: Id;
}

/** What a canvas without clones answers: one constant map each, so nothing downstream sees a change. */
export const NO_VIEWS: ReadonlyMap<Id, readonly CloneView[]> = new Map();
export const NO_CLONED_ON: ReadonlyMap<Id, ReadonlyMap<Id, readonly ClonedOn[]>> = new Map();

const hasClones = (boards: CloneBoards): boolean => {
  for (const board of boards.values()) if (board !== 'loading' && clonesOf(board).length > 0) return true;
  return false;
};

function viewOf(clone: Clone, boards: CloneBoards): CloneView | null {
  const owner = boards.get(clone.of.boardId);
  if (owner === 'loading') return null;
  const end = cloneEnd(clone, () => owner, cardOf);
  if (end.kind === 'board-gone') {
    return { clone, card: null, gone: 'board', ownerTitle: clone.of.boardId, laneTitle: null };
  }
  if (end.kind === 'card-gone') {
    return { clone, card: null, gone: 'card', ownerTitle: (owner as Board).title, laneTitle: null };
  }
  const { id, laneId, zoneId, x, y } = clone;
  return {
    clone,
    card: { ...end.card, id, laneId, zoneId, x, y },
    gone: null,
    ownerTitle: end.board.title,
    laneTitle: end.board.lanes.find((l) => l.id === end.card.laneId)?.title ?? null,
  };
}

const sameView = (a: CloneView, b: CloneView): boolean =>
  a.gone === b.gone &&
  a.ownerTitle === b.ownerTitle &&
  a.laneTitle === b.laneTitle &&
  a.movedTo === b.movedTo &&
  sameValue(a.clone, b.clone) &&
  sameValue(a.card, b.card);

/**
 * What each host draws for its clones, worked out from the loaded boards. A clone whose owner board is still loading
 * gets no view yet; one whose board isn't on the canvas, or whose card was deleted, gets a placeholder.
 *
 * With `previous`, a view is kept while it is equal by value (the feed clones the whole board on every change, so object
 * identity never holds, F5), a host's array while all its views are, and the whole map while all its arrays are.
 * A canvas without clones answers one constant map.
 */
export function cloneViews(
  boards: CloneBoards,
  previous?: ReadonlyMap<Id, readonly CloneView[]>,
): ReadonlyMap<Id, readonly CloneView[]> {
  if (!hasClones(boards)) return NO_VIEWS;
  const fresh = new Map<Id, readonly CloneView[]>();
  for (const [hostId, host] of boards) {
    if (host === 'loading') continue;
    const clones = clonesOf(host);
    if (clones.length === 0) continue;
    const old = previous?.get(hostId);
    const mainId = storyMapOf(host)?.mainBoardId;
    const main = mainId === undefined ? undefined : boards.get(mainId);
    const mainOf = main && main !== 'loading' ? main : undefined;
    const oldById = old && new Map(old.map((v) => [v.clone.id, v]));
    const views: CloneView[] = [];
    for (const clone of clones) {
      const view = viewOf(clone, boards);
      if (!view) continue;
      if (mainOf) view.movedTo = releasedNote(view, host, mainOf)?.laneTitle ?? null;
      const was = oldById?.get(clone.id);
      views.push(was && sameView(was, view) ? was : view);
    }
    if (views.length === 0) continue;
    fresh.set(hostId, old && old.length === views.length && old.every((v, i) => v === views[i]) ? old : views);
  }
  const same =
    previous && previous.size === fresh.size && [...fresh].every(([id, views]) => previous.get(id) === views);
  return same ? previous : fresh;
}

/**
 * For each owning board and card, the clones of it and the boards they are on. Entries hold the board and clone ids only,
 * so a `clone.move` changes nothing an owner shows (F15). Kept by value like `cloneViews`.
 */
export function clonedOn(
  boards: CloneBoards,
  previous?: ReadonlyMap<Id, ReadonlyMap<Id, readonly ClonedOn[]>>,
): ReadonlyMap<Id, ReadonlyMap<Id, readonly ClonedOn[]>> {
  if (!hasClones(boards)) return NO_CLONED_ON;
  const built = new Map<Id, Map<Id, ClonedOn[]>>();
  for (const [hostId, host] of boards) {
    if (host === 'loading') continue;
    for (const clone of clonesOf(host)) {
      const cards = built.get(clone.of.boardId) ?? new Map<Id, ClonedOn[]>();
      built.set(clone.of.boardId, cards);
      const entry = { boardId: hostId, cloneId: clone.id };
      const list = cards.get(clone.of.cardId);
      if (list) list.push(entry);
      else cards.set(clone.of.cardId, [entry]);
    }
  }
  if (!previous) return built;
  let same = previous.size === built.size;
  for (const [ownerId, cards] of built) {
    const old = previous.get(ownerId);
    let ownerSame = old !== undefined && old.size === cards.size;
    for (const [cardId, list] of cards) {
      const was = old?.get(cardId);
      if (was && sameValue(was, list)) cards.set(cardId, was as ClonedOn[]);
      else ownerSame = false;
    }
    if (old && ownerSame) built.set(ownerId, old as Map<Id, ClonedOn[]>);
    else same = false;
  }
  return same ? previous : built;
}

/** The card a gesture on a node acts on: the owner's for a clone, the node's own card otherwise (F14). */
export function cloneTarget(data: { boardId: Id; card: Card; clone?: { of: CardRef } }): CardRef {
  const of = data.clone?.of;
  return of ? { boardId: of.boardId, cardId: of.cardId } : { boardId: data.boardId, cardId: data.card.id };
}

/**
 * The boards that own the clones on the given hosts, once each, in the order met: kept subscribed with them (F24). A story
 * map's main board is one too: its column headers and released cards read it.
 */
export function cloneOwners(hostIds: readonly Id[], boards: CloneBoards): Id[] {
  const owners = new Set<Id>();
  for (const id of hostIds) {
    const host = boards.get(id);
    if (!host || host === 'loading') continue;
    const main = storyMapOf(host)?.mainBoardId;
    if (main !== undefined && main !== id) owners.add(main);
    for (const clone of clonesOf(host)) if (clone.of.boardId !== id) owners.add(clone.of.boardId);
  }
  return [...owners];
}

/** A clone as the Far layer draws it. */
export interface FarClone {
  /** The clone's id: unique among its board's cards, so the Far layer's marks can name it. */
  id: Id;
  laneId: Id;
  x: number;
  y: number;
  color: string;
  gone: boolean;
}

const far = new WeakMap<readonly CloneView[], { colorOf: (view: CloneView) => string; out: FarClone[] }>();

/** The Far layer's clones, worked out once per views array and colour function, never in the draw loop (F22). */
export function farClones(views: readonly CloneView[], colorOf: (view: CloneView) => string): FarClone[] {
  const cached = far.get(views);
  if (cached && cached.colorOf === colorOf) return cached.out;
  const out = views.map((v) => ({
    id: v.clone.id,
    laneId: v.clone.laneId,
    x: v.clone.x,
    y: v.clone.y,
    color: colorOf(v),
    gone: v.gone !== null,
  }));
  far.set(views, { colorOf, out });
  return out;
}

/**
 * The card a clone's node holds: the owner's card at the clone's place, or for a placeholder a bare stand-in carrying the
 * clone's id and place (nothing of the owner's is known of a card that is gone).
 */
export function viewCard(view: CloneView): Card {
  if (view.card) return view.card;
  const { id, laneId, zoneId, x, y, createdBy } = view.clone;
  return {
    id,
    laneId,
    zoneId,
    x,
    y,
    title: '',
    typeId: null,
    statusId: '',
    previousStatusId: null,
    priority: null,
    owner: null,
    description: '',
    fields: {},
    notes: [],
    link: null,
    createdBy,
    updatedAt: createdBy.at,
  };
}

export function cloneMarkText(view: Pick<CloneView, 'ownerTitle' | 'laneTitle'>): {
  title: string;
  location: string;
} {
  return {
    title: `Linked clone: the card lives on ${view.ownerTitle}`,
    location: view.laneTitle === null ? view.ownerTitle : `${view.ownerTitle} · ${view.laneTitle}`,
  };
}

/** The source chip's text: the first board that shows the card, and how many more. */
export function clonedOnText(titles: readonly string[]): string {
  return titles.length > 1 ? `${titles[0]} +${titles.length - 1}` : (titles[0] ?? '');
}

export function goneText(gone: 'card' | 'board', ownerTitle: string): string {
  return gone === 'card' ? `Deleted on ${ownerTitle}` : "Its board isn't on this canvas";
}
