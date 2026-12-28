/**
 * Moving cards to another board of the same canvas (phase 5, "Move semantics"), and the way back. Pure plans over the
 * boards and the canvas links: the store runs them in the canvas queue, holding the source, target and host board queues,
 * and commits what they return with one `commitMany`. The source logs the `card.moveToBoard` with its `moved` record,
 * the target a `card.arrive`, each third host a `clone.repoint`, the canvas a `link.rehome`. A refusal is words only:
 * the store answers a move's with 400 and an undo's with 409.
 */
import type { BoardTypeRegistry } from './boardTypes/api';
import { BUILT_IN_BOARD_TYPES, boardTypeOf, crossBoard, STORY_MAP_TYPE, typeAllows } from './boardTypes/registry';
import { brainstormOf, prunesFor } from './brainstorm';
import type { CanvasCommand } from './canvas';
import { type Clone, clonesOf, MAX_CLONES } from './clones';
import { isLaneClosed } from './derive';
import { sameValue } from './json';
import { CARD_H, GAP } from './layout';
import { type CanvasLink, type CardRef, LINK_TYPES } from './links';
import { passesForPerson } from './people';
import { itemsOf, MAX_SLOTS, placeItem, SLOT_PITCH, type SlotMove, slotOf } from './storyMap';
import { mapCardTo, touchedSince } from './storyMapRelease';
import type {
  Actor,
  AgentDef,
  Board,
  Card,
  ChangeEntry,
  Command,
  Id,
  MovedRecord,
  MovePlace,
  Person,
  Relation,
  Stamp,
} from './types';
import { MAX_MOVE } from './types';

export { touchedSince };

export const STORY_CARDS_REACH_MAIN_BY_RELEASE = 'Cards reach the main board by releasing a slice';
export const NO_CARDS_ONTO_STORY_MAP = 'A story map takes no cards from other boards';
export const undoMoveRefusal = (reason: string): string => `Can't undo the move: ${reason}`;

type Move = Extract<Command, { type: 'card.moveToBoard' }>;
type MoveBack = Extract<Command, { type: 'card.moveBack' }>;
type Arrive = Extract<Command, { type: 'card.arrive' }>;
type Depart = Extract<Command, { type: 'card.depart' }>;
type Rehome = Extract<CanvasCommand, { type: 'link.rehome' }>;
type Repoint = { boardId: Id; command: Command };

/**
 * The cross-board move a command carries: the command itself, or the one move step of a batch (the settle pass wraps a
 * move that achieves a goal on the source in a batch, and its inverse holds the undo the same way); null otherwise.
 */
export function moveStepOf(command: unknown): Move | MoveBack | null {
  if (typeof command !== 'object' || command === null) return null;
  const { type, commands } = command as { type?: unknown; commands?: unknown };
  if (type === 'card.moveToBoard' || type === 'card.moveBack') return command as Move | MoveBack;
  if (type !== 'batch' || !Array.isArray(commands)) return null;
  const steps = commands.filter(
    (c): c is Move | MoveBack =>
      typeof c === 'object' && c !== null && (c.type === 'card.moveToBoard' || c.type === 'card.moveBack'),
  );
  return steps.length === 1 ? steps[0]! : null;
}

export interface MoveWorld {
  source: Board;
  target: Board;
  places: MovePlace[];
  /** The canvas links as they are now. */
  links: readonly CanvasLink[];
  /** Boards with a clone of a moved card (the target among them, or not: its clones are read from `target`). */
  hosts: readonly Board[];
  /** The seq the move gets on the source, and the arrival on the target. */
  sourceSeq: number;
  targetSeq: number;
  /** Who moves, and when: the stamp of every link the move makes. */
  actor: Stamp;
  /** Ids for the links and relations the move makes. */
  newId: () => Id;
  registry?: BoardTypeRegistry;
}

export interface MovePlan {
  /**
   * The source's `card.moveToBoard`, with `moved` filled; for a send of proposal members, a batch of the prunes and then
   * the move (R11), which `moveStepOf` reads.
   */
  move: Command;
  /** The target's `card.arrive`. */
  arrive: Command;
  /** One `clone.repoint` per third board holding a clone of a moved card. */
  repoints: Repoint[];
  /** The canvas's `link.rehome`, or null when no link changes. */
  rehome: CanvasCommand | null;
}

export interface UnmoveWorld {
  source: Board;
  target: Board;
  /** The source's logged `card.moveToBoard`. */
  moveEntry: ChangeEntry;
  /** The target's logged `card.arrive` of that move (at `moved.toSeq`): what it added and removed goes back. */
  arrival: ChangeEntry;
  /** The canvas's logged `link.rehome` of that move, or null when it made none. */
  rehome: CanvasCommand | null;
  /** The target's log after `moved.toSeq`. */
  targetChanges: readonly ChangeEntry[];
  links: readonly CanvasLink[];
  /** Boards with a clone of a moved card as it is now (on the target). */
  hosts: readonly Board[];
  sourceSeq: number;
  targetSeq: number;
  actor: Stamp;
  registry?: BoardTypeRegistry;
  /** The boards the store holds as gone (off the canvas, or on a deleted one). */
  gone?: readonly Id[];
}

export interface UnmovePlan {
  /** The source's `card.moveBack`, with `moved` filled. */
  unmove: Command;
  /** The target's `card.depart`. */
  depart: Command;
  repoints: Repoint[];
  rehome: CanvasCommand | null;
}

type Refused = { refused: string };
const refused = (words: string): Refused => ({ refused: words });

const relationKey = (r: Pick<Relation, 'typeId' | 'from' | 'to'>) => JSON.stringify([r.typeId, r.from, r.to]);
const sameRef = (a: CardRef, b: CardRef) => a.boardId === b.boardId && a.cardId === b.cardId;

/** Why the two boards' types don't let cards move between them, or null when they do. */
function typeRefusal(source: Board, target: Board, registry: BoardTypeRegistry): string | null {
  const from = boardTypeOf(source);
  const to = boardTypeOf(target);
  const fromType = registry.get(from);
  const toType = registry.get(to);
  if (from === STORY_MAP_TYPE || (fromType && !typeAllows(fromType, 'card.moveToBoard'))) {
    return from === STORY_MAP_TYPE
      ? STORY_CARDS_REACH_MAIN_BY_RELEASE
      : `${source.title} is a "${from}" board, which does not move cards to other boards`;
  }
  // A story map takes cards only from a board whose moves are sends (brainstorm §8), into a slot.
  if (to === STORY_MAP_TYPE && !(fromType?.leavesCloneOnMove && crossBoard(registry, 'transfer', from, to))) {
    return NO_CARDS_ONTO_STORY_MAP;
  }
  if (!fromType || !toType || !typeAllows(toType, 'card.arrive') || !crossBoard(registry, 'transfer', from, to)) {
    return `${target.title} takes no cards from other boards`;
  }
  // A send leaves a clone of the card on the source, which must be able to show one of the target's cards.
  if (fromType.leavesCloneOnMove && !crossBoard(registry, 'clone', to, from)) {
    return `${source.title} can't show a clone of a card on ${target.title}`;
  }
  return null;
}

/**
 * A send onto a story map (brainstorm §8): each card is put on the slot its place names, inserting and pushing as
 * `storyMap.place` does, on a working copy. The arriving cards' final spots, the pushes of items already there, and the
 * lane's new height; or a refusal.
 */
function planSlots(
  target: Board,
  places: MovePlace[],
  arriving: Card[],
): { cards: Card[]; moves: SlotMove[]; height: number } | Refused {
  const copy = structuredClone(target);
  const core = { error: (_code: string, message: string) => new Error(message) };
  for (const [i, p] of places.entries()) {
    const slot = slotOf(p);
    if (p.zoneId === null || slot === null || slot >= MAX_SLOTS) {
      return refused('a story map takes a card into a column slot');
    }
    // Off the grid until placed, as `storyMap.add` parks a new card.
    copy.cards.push({ ...structuredClone(arriving[i]!), y: -SLOT_PITCH });
    try {
      placeItem(copy, p.cardId, p.zoneId, slot, core);
    } catch (e) {
      return refused(e instanceof Error ? e.message : String(e));
    }
  }
  const ids = new Set(places.map((p) => p.cardId));
  const before = new Map(itemsOf(target).map((i) => [i.id, i]));
  const moves: SlotMove[] = [];
  for (const now of itemsOf(copy)) {
    const was = before.get(now.id);
    if (ids.has(now.id) || !was || (was.zoneId === now.zoneId && was.slot === now.slot)) continue;
    moves.push({
      id: now.id,
      from: { zoneId: was.zoneId, slot: was.slot },
      to: { zoneId: now.zoneId, slot: now.slot },
    });
  }
  // Deepest first, as `placeItem` lists a push.
  moves.sort((a, b) => b.to.slot - a.to.slot);
  const cards = arriving.map((c) => {
    const at = copy.cards.find((x) => x.id === c.id)!;
    return { ...c, zoneId: at.zoneId, x: at.x, y: at.y };
  });
  return { cards, moves, height: copy.lanes.find((l) => l.id === places[0]!.laneId)!.height };
}

/** The type a relation keeps on `board`: its own, else `relates-to` when the board has it, else none. */
function typeOn(board: Board, typeId: Id): Id | null {
  if (board.relationTypes.some((t) => t.id === typeId)) return typeId;
  return board.relationTypes.some((t) => t.id === 'relates-to') ? 'relates-to' : null;
}

/** Who a card names as author: persons (an agent acting for a person names that person too) and agents. */
function namedBy(card: Card): { people: Id[]; agents: Id[] } {
  const actors: Actor[] = [card.createdBy.by, ...card.notes.map((n) => n.by)];
  const people = actors.flatMap((a) =>
    a.kind === 'person' ? [a.personId] : a.initiative === 'request' ? [a.onBehalfOf] : [],
  );
  const agents = actors.flatMap((a) => (a.kind === 'agent' ? [a.agentId] : []));
  if (card.owner?.kind === 'person') people.push(card.owner.id);
  if (card.owner?.kind === 'agent') agents.push(card.owner.id);
  return { people, agents };
}

/**
 * Plans moving the cards of `places` from `source` to `target` (design §2.2 "Move semantics", rulings M1–M8): the cards
 * arrive whole (mapped by id, `mapCardTo`) where they were dropped, their authors and owner join the target's roster,
 * relations to cards that stay become active links (a custom type becomes `relates-to`, named in `retyped`), links to
 * target cards become relations (a rejected one just goes), links to third boards and clones on third boards follow the
 * card, and a clone of a moved card on the target goes. Refused, in words, when a board type or a story map holding a
 * released card says no, a host can't show the target's cards, or a place is not one the target takes.
 */
export function planMove(w: MoveWorld): MovePlan | Refused {
  const registry = w.registry ?? BUILT_IN_BOARD_TYPES;
  const { source, target } = w;
  const byType = typeRefusal(source, target, registry);
  if (byType) return refused(byType);
  if (!Array.isArray(w.places) || w.places.length < 1 || w.places.length > MAX_MOVE) {
    return refused(`a move takes 1 to ${MAX_MOVE} cards`);
  }

  // The places: each a card of the source, once, into an open lane (and a column) of the target.
  const places: MovePlace[] = [];
  const originals: Card[] = [];
  for (const p of w.places) {
    if (places.some((q) => q.cardId === p.cardId)) return refused(`card "${p.cardId}" is moved twice`);
    if (clonesOf(source).some((k) => k.id === p.cardId)) {
      return refused(`"${p.cardId}" is a linked clone: only cards move to another board`);
    }
    const card = source.cards.find((c) => c.id === p.cardId);
    if (!card) return refused(`card "${p.cardId}" not found`);
    const lane = target.lanes.find((l) => l.id === p.laneId);
    if (!lane) return refused(`lane "${p.laneId}" not found`);
    if (isLaneClosed(lane)) return refused(`lane "${lane.title}" on ${target.title} is closed`);
    if (p.zoneId !== null && !target.zones.some((z) => z.id === p.zoneId)) {
      return refused(`column "${p.zoneId}" not found`);
    }
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return refused(`card "${p.cardId}" needs a finite x and y`);
    if (target.cards.some((c) => c.id === card.id) || clonesOf(target).some((k) => k.id === card.id)) {
      return refused(`card "${card.id}" is already on ${target.title}`);
    }
    places.push({ cardId: p.cardId, laneId: p.laneId, zoneId: p.zoneId, x: Math.max(p.x, 0), y: Math.max(p.y, 0) });
    originals.push(card);
  }
  const ids = new Set(places.map((p) => p.cardId));
  const draft: Move = { type: 'card.moveToBoard', to: target.id, places };
  // A send leaves a clone per card on the source, which holds at most MAX_CLONES (brainstorm §8).
  const sends = registry.get(boardTypeOf(source))?.leavesCloneOnMove === true;
  if (sends && clonesOf(source).length + places.length > MAX_CLONES) {
    return refused(`${source.title} holds at most ${MAX_CLONES} linked clones`);
  }

  // A story map holding a released card refuses (its type's `vetoLinked`); a third host must take the target's clones.
  const hosts = w.hosts.filter((h) => h.id !== target.id && h.id !== source.id);
  for (const host of hosts) {
    const veto = registry.get(boardTypeOf(host))?.vetoLinked?.(host, source, draft) ?? [];
    if (veto.length > 0) return refused(veto[0]!);
  }
  const repoints: Repoint[] = [];
  for (const host of hosts) {
    const clones = clonesOf(host).filter((k) => k.of.boardId === source.id && ids.has(k.of.cardId));
    if (clones.length === 0) continue;
    if (!crossBoard(registry, 'clone', boardTypeOf(target), boardTypeOf(host))) {
      return refused(`${host.title} can't show a clone of a card on ${target.title}`);
    }
    repoints.push({
      boardId: host.id,
      command: {
        type: 'clone.repoint',
        from: { boardId: source.id, seq: w.sourceSeq },
        clones: clones.map((k) => ({ cloneId: k.id, of: { boardId: target.id, cardId: k.of.cardId } })),
      },
    });
  }

  // The cards as the target holds them, and who joins its roster with them (authors and owner, as on the source).
  const people: Person[] = [];
  const agents: AgentDef[] = [];
  const cards: Card[] = [];
  for (const [i, original] of originals.entries()) {
    const p = places[i]!;
    const names = namedBy(original);
    for (const id of names.people) {
      if (target.people.some((x) => x.id === id) || people.some((x) => x.id === id)) continue;
      const person = source.people.find((x) => x.id === id);
      if (!person) return refused(`"${original.title}" names "${id}", who is not on ${source.title}`);
      people.push(structuredClone(person));
    }
    for (const id of names.agents) {
      if (target.agents.some((x) => x.id === id) || agents.some((x) => x.id === id)) continue;
      agents.push(structuredClone(source.agents.find((x) => x.id === id) ?? { id, name: id }));
    }
    const arriving: Card = { ...mapCardTo(target, original), laneId: p.laneId, zoneId: p.zoneId, x: p.x, y: p.y };
    if (original.owner) arriving.owner = structuredClone(original.owner);
    if (sends) {
      // A sent sticky carries no status of its own (call R10): it arrives as a plain card with the board's first one.
      arriving.statusId = target.statuses[0]?.id ?? arriving.statusId;
      arriving.previousStatusId = null;
      arriving.typeId = null;
      delete arriving.typeData;
    }
    cards.push(arriving);
  }
  // Onto a story map, each card lands in its slot by insert and push; the places log where they ended up.
  let slotMoves: SlotMove[] = [];
  let slotHeight: number | null = null;
  if (boardTypeOf(target) === STORY_MAP_TYPE) {
    const slots = planSlots(target, places, cards);
    if ('refused' in slots) return slots;
    cards.splice(0, cards.length, ...slots.cards);
    for (const [i, c] of slots.cards.entries()) places[i] = { ...places[i]!, zoneId: c.zoneId, x: c.x, y: c.y };
    slotMoves = slots.moves;
    slotHeight = slots.height;
  }
  // An agent may not arrive under an id or name that reads as a person there (the rule `roster.ts` holds agents to).
  const named = [...target.people, ...people];
  for (const agent of agents) {
    for (const value of [agent.id, agent.name]) {
      if (passesForPerson(value, named)) {
        return refused(`an agent may not arrive on ${target.title} as "${value}": it reads as a person`);
      }
    }
  }

  // Each target lane grows to hold the cards that land below its bottom.
  // A story map's lane grows by its own rule instead (`placeItem`: two rows below the lowest item).
  const heights: Arrive['heights'] = [];
  for (const lane of target.lanes) {
    const bottoms = places.filter((p) => p.laneId === lane.id).map((p) => p.y + CARD_H);
    const lowest = Math.max(0, ...bottoms);
    if (slotHeight !== null) {
      if (bottoms.length > 0 && slotHeight > lane.height)
        heights.push({ laneId: lane.id, from: lane.height, to: slotHeight });
    } else if (lowest > lane.height) heights.push({ laneId: lane.id, from: lane.height, to: lowest + GAP });
  }

  // Relations on the source: among the moved cards they move; to a card that stays they become links.
  const relations: Relation[] = [];
  const keys = new Set(target.relations.map(relationKey));
  const arriveRelation = (r: Relation, typeId: Id): void => {
    const made = { ...r, typeId };
    if (keys.has(relationKey(made))) return;
    keys.add(relationKey(made));
    relations.push(made);
  };
  const add: CanvasLink[] = [];
  const retyped: Rehome['retyped'] = [];
  const end = (cardId: Id): CardRef => ({ boardId: ids.has(cardId) ? target.id : source.id, cardId });
  const leaving = source.relations.filter((r) => ids.has(r.from) || ids.has(r.to));
  for (const r of leaving) {
    if (ids.has(r.from) && ids.has(r.to)) {
      const typeId = typeOn(target, r.typeId);
      if (!typeId) return refused(`${target.title} has no relation type for a relation of "${r.typeId}"`);
      arriveRelation(r, typeId);
      continue;
    }
    const linkType = LINK_TYPES.some((t) => t.id === r.typeId) ? r.typeId : 'relates-to';
    const made: CanvasLink = {
      id: w.newId(),
      typeId: linkType,
      from: end(r.from),
      to: end(r.to),
      state: 'active',
      askedFrom: 'from',
      approval: null,
      createdBy: structuredClone(w.actor),
      decidedBy: null,
    };
    add.push(made);
    if (linkType !== r.typeId) retyped.push({ linkId: made.id, relationTypeId: r.typeId });
  }

  // Canvas links of the moved cards: to a target card they become relations (a rejected one goes), else they follow.
  const remove: CanvasLink[] = [];
  const repoint: Rehome['repoint'] = [];
  const moves = (ref: CardRef) => ref.boardId === source.id && ids.has(ref.cardId);
  for (const l of w.links) {
    if (!moves(l.from) && !moves(l.to)) continue;
    const other = moves(l.from) ? l.to : l.from;
    if (other.boardId === target.id) {
      remove.push(structuredClone(l));
      // A rejected link just goes, and so does one whose target card was deleted (links stay dangling, PR 8): there is
      // no card to relate to. The undo puts both back.
      if (l.state === 'rejected' || !target.cards.some((c) => c.id === other.cardId)) continue;
      const typeId = typeOn(target, l.typeId);
      if (!typeId) return refused(`${target.title} has no relation type for a link of "${l.typeId}"`);
      arriveRelation({ id: w.newId(), typeId: l.typeId, from: l.from.cardId, to: l.to.cardId }, typeId);
      continue;
    }
    const follow = (ref: CardRef): CardRef => (moves(ref) ? { boardId: target.id, cardId: ref.cardId } : { ...ref });
    repoint.push({ linkId: l.id, from: follow(l.from), to: follow(l.to) });
  }

  const moved: MovedRecord = {
    toSeq: w.targetSeq,
    cards: structuredClone(originals),
    relations: structuredClone(leaving),
    // Only cards that stay on the source are named here. Value cards live on lanes and never move, so a staying card
    // loses no value link; a moved card's own links travel in `cards` above and come back with it.
    valueRefs: [],
    heights: [...new Set(originals.map((c) => c.laneId))].map((laneId) => ({
      laneId,
      height: source.lanes.find((l) => l.id === laneId)!.height,
    })),
    // A send: a clone with each card's id, where the card was, showing it on the target.
    ...(sends
      ? {
          leftClones: originals.map(
            (c): Clone => ({
              id: c.id,
              of: { boardId: target.id, cardId: c.id },
              laneId: c.laneId,
              zoneId: c.zoneId,
              x: c.x,
              y: c.y,
              createdBy: structuredClone(w.actor),
            }),
          ),
        }
      : {}),
  };
  const removeClones = clonesOf(target).filter((k) => k.of.boardId === source.id && ids.has(k.of.cardId));
  const arrive: Arrive = {
    type: 'card.arrive',
    from: { boardId: source.id, seq: w.sourceSeq },
    cards,
    heights,
    people,
    agents,
    relations,
    removeClones: structuredClone(removeClones),
    ...(slotMoves.length > 0 ? { moves: slotMoves } : {}),
  };
  const linksChange = add.length + remove.length + repoint.length > 0;
  // A sent proposal member leaves its proposal first (R11), so the undo has the card back before the membership.
  const prunes = brainstormOf(source) ? prunesFor(source, [...ids]) : [];
  const move: Command = { ...draft, moved };
  return {
    move: prunes.length > 0 ? { type: 'batch', commands: [...prunes, move] } : move,
    arrive,
    repoints,
    rehome: linksChange
      ? { type: 'link.rehome', from: { boardId: source.id, seq: w.sourceSeq }, add, remove, repoint, retyped }
      : null,
  };
}

/**
 * Plans the undo of the move logged in `moveEntry` (ruling M9), from the logs and the boards as they are: refused when a
 * board is gone, a source lane is gone, a moved card changed on the target since the arrival, a link the move made or
 * re-pointed is not as it left it, or the source now shows a clone of a moved card. Otherwise the cards go back as they
 * were, the arrival's relations leave and its removed clones return, the links are put back, and every clone now
 * showing a moved card (made before the move or since) is re-pointed at the source.
 */
export function planUnmove(w: UnmoveWorld): UnmovePlan | Refused {
  const registry = w.registry ?? BUILT_IN_BOARD_TYPES;
  const { source, target } = w;
  const no = (reason: string) => refused(undoMoveRefusal(reason));
  for (const board of [source, target]) if (w.gone?.includes(board.id)) return no(`${board.title} is gone`);
  const logged = w.moveEntry.command;
  if (logged.type !== 'card.moveToBoard' || !logged.moved || logged.to !== target.id) {
    return no('no move at that change');
  }
  const moved = logged.moved;
  const arrival = w.arrival.command;
  if (
    arrival.type !== 'card.arrive' ||
    w.arrival.seq !== moved.toSeq ||
    arrival.from.boardId !== source.id ||
    arrival.from.seq !== w.moveEntry.seq
  ) {
    return no(`its arrival is not in the log of ${target.title}`);
  }

  const ids = new Set(moved.cards.map((c) => c.id));
  for (const card of moved.cards) {
    if (!source.lanes.some((l) => l.id === card.laneId)) return no(`lane "${card.laneId}" on ${source.title} is gone`);
  }
  // The relations come back only whole: each staying end still on the source, each type still defined there. Neither
  // title is on the board any more, so the words name the id.
  for (const r of moved.relations) {
    for (const end of [r.from, r.to]) {
      if (!ids.has(end) && !source.cards.some((c) => c.id === end)) return no(`"${end}" on ${source.title} is gone`);
    }
    if (!source.relationTypes.some((t) => t.id === r.typeId)) {
      return no(`relation type "${r.typeId}" on ${source.title} is gone`);
    }
  }
  for (const card of moved.cards) {
    if (touchedSince(w.targetChanges, card.id) || !target.cards.some((c) => c.id === card.id)) {
      return no(`"${card.title}" changed on ${target.title} since`);
    }
    // The clone a send left is not such a clone: the undo removes it (`card.moveBack`).
    const left = (k: Clone) => k.id === card.id && (moved.leftClones ?? []).some((l) => l.id === k.id);
    if (clonesOf(source).some((k) => k.of.boardId === target.id && k.of.cardId === card.id && !left(k))) {
      return no(`"${card.title}" is shown on ${source.title} as a linked clone now`);
    }
  }

  // The links: each the move made must be as it made it, each it re-pointed must still have those ends.
  const rehome =
    w.rehome?.type === 'link.rehome' && w.rehome.from.boardId === source.id && w.rehome.from.seq === w.moveEntry.seq
      ? w.rehome
      : null;
  if (w.rehome && !rehome) return no('its links are not in the log of the canvas');
  const titleAt = (ref: CardRef) => moved.cards.find((c) => c.id === ref.cardId)?.title ?? ref.cardId;
  const onTarget = (ref: CardRef) => ref.boardId === target.id && ids.has(ref.cardId);
  const movedEnd = (l: Pick<CanvasLink, 'from' | 'to'>) => (onTarget(l.from) ? l.from : l.to);
  for (const made of rehome?.add ?? []) {
    const now = w.links.find((l) => l.id === made.id);
    if (!now || !sameValue(now, made)) return no(`a link of "${titleAt(movedEnd(made))}" changed since`);
  }
  for (const to of rehome?.repoint ?? []) {
    const now = w.links.find((l) => l.id === to.linkId);
    if (!now || !sameRef(now.from, to.from) || !sameRef(now.to, to.to)) {
      return no(`a link of "${titleAt(movedEnd(to))}" changed since`);
    }
  }

  // A link made since that names a moved card where it is now would be left pointing at nothing, or join two cards of
  // the source: the undo is refused instead.
  const known = new Set([...(rehome?.add ?? []).map((l) => l.id), ...(rehome?.repoint ?? []).map((r) => r.linkId)]);
  const since = w.links.find((l) => !known.has(l.id) && (onTarget(l.from) || onTarget(l.to)));
  if (since) return no(`a link of "${titleAt(movedEnd(since))}" changed since`);

  // A source column gone since: the card comes back outside every column rather than not at all.
  const cards = moved.cards.map((c) =>
    c.zoneId !== null && !source.zones.some((z) => z.id === c.zoneId) ? { ...c, zoneId: null } : structuredClone(c),
  );

  // Every clone that shows a moved card now goes back to showing it on the source.
  const repoints: Repoint[] = [];
  for (const host of w.hosts) {
    if (host.id === source.id || host.id === target.id) continue;
    const clones = clonesOf(host).filter((k) => onTarget(k.of));
    if (clones.length === 0) continue;
    if (!crossBoard(registry, 'clone', boardTypeOf(source), boardTypeOf(host))) {
      return no(`${host.title} can't show a clone of a card on ${source.title}`);
    }
    repoints.push({
      boardId: host.id,
      command: {
        type: 'clone.repoint',
        from: { boardId: source.id, seq: w.sourceSeq },
        clones: clones.map((k) => ({ cloneId: k.id, of: { boardId: source.id, cardId: k.of.cardId } })),
      },
    });
  }

  // A send onto a story map pushed stories down: each goes back up while it sits where the push left it (an edit of its
  // text doesn't stop it; a move does). Top first per column, the story map's undo order (`moveBackSteps`), and a column's
  // put-backs stop at the first story that stays: every slot one goes back to was freed by the departing card or by the
  // story just put back above it, so no two stories ever land in one slot.
  const items = new Map(itemsOf(target).map((i) => [i.id, i]));
  const pushes = (arrival.moves ?? []).filter((m) => m.from !== null);
  const slotMoves: SlotMove[] = [];
  const stopped = new Set<Id>();
  for (const m of [...pushes].sort((a, b) => a.from!.slot - b.from!.slot)) {
    const now = items.get(m.id);
    const stays = stopped.has(m.to.zoneId) || now?.zoneId !== m.to.zoneId || now.slot !== m.to.slot;
    if (stays) stopped.add(m.to.zoneId);
    else slotMoves.push({ id: m.id, from: m.to, to: m.from! });
  }
  const putBack = new Set(slotMoves.map((m) => m.id));
  const staying = (c: Card) => pushes.some((m) => m.id === c.id) && !putBack.has(c.id);

  // A lane the arrival grew goes back while it is as the arrival left it and nothing placed since sits below (a pushed
  // story left where it is counts too).
  const lowest = (laneId: Id) =>
    Math.max(
      0,
      ...[
        ...clonesOf(target),
        ...target.cards.filter((c) => !ids.has(c.id) && (touchedSince(w.targetChanges, c.id) || staying(c))),
      ]
        .filter((k) => k.laneId === laneId)
        .map((k) => k.y + CARD_H),
    );
  const heights = arrival.heights.flatMap((h) =>
    target.lanes.some((l) => l.id === h.laneId && l.height === h.to) && lowest(h.laneId) <= h.from
      ? [{ laneId: h.laneId, height: h.from }]
      : [],
  );
  const restoreClones: Clone[] = structuredClone(arrival.removeClones ?? []);
  const depart: Depart = {
    type: 'card.depart',
    to: { boardId: source.id, seq: w.sourceSeq },
    cardIds: moved.cards.map((c) => c.id),
    heights,
    people: (arrival.people ?? []).map((p) => p.id),
    agents: (arrival.agents ?? []).map((a) => a.id),
    relationIds: (arrival.relations ?? []).map((r) => r.id),
    restoreClones,
    ...(slotMoves.length > 0 ? { moves: slotMoves } : {}),
  };
  const unmove: MoveBack = {
    type: 'card.moveBack',
    moveSeq: w.moveEntry.seq,
    moved: { ...structuredClone(moved), cards, places: structuredClone(logged.places), to: target.id },
  };
  const back = (ref: CardRef): CardRef => (onTarget(ref) ? { boardId: source.id, cardId: ref.cardId } : { ...ref });
  const linksBack: Rehome | null = rehome
    ? {
        type: 'link.rehome',
        from: { boardId: source.id, seq: w.sourceSeq },
        add: structuredClone(rehome.remove),
        remove: structuredClone(rehome.add),
        repoint: rehome.repoint.map((r) => ({ linkId: r.linkId, from: back(r.from), to: back(r.to) })),
        retyped: [],
      }
    : null;
  return { unmove, depart, repoints, rehome: linksBack };
}
