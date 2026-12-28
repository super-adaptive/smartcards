/**
 * Releasing a story map slice to its main board, and undoing it (PR 10). Pure plans over the boards (and, for the undo,
 * both change logs): the store runs them in the canvas queue, holding both boards' queues, and applies the resolved
 * commands they return with `serverNote`. Nothing a client sends beyond a seq (and, for a redo, the card ids) is used.
 * They live beside `storyMap.ts`, not in it, because they throw `CommandError` and the type module imports nothing from
 * `commands.ts`.
 */
import type { BoardTypeRegistry } from './boardTypes/api';
import { boardTypeOf, crossBoard } from './boardTypes/registry';
import { BRAINSTORM_TYPE } from './brainstorm';
import { clonesOf, MAX_CLONES } from './clones';
import { CommandError } from './commands';
import { boardLayout, CARD_H, columnBands, GAP, placedItems } from './layout';
import type { CanvasLink, CardRef } from './links';
import { passesForPerson, USER_ID_PREFIX } from './people';
import { type Area, columnsOf, PITCH_X, PITCH_Y } from './placement';
import {
  itemsOf,
  type ReleasedItem,
  STORY_MAP_TYPE,
  type StoryItem,
  storyMapOf,
  type UnreleasedItem,
} from './storyMap';
import type { Actor, AgentDef, Board, Card, ChangeEntry, Command, FieldDef, Id, Person } from './types';
import { isHttpUrl } from './validate';

/** A story map shows at most as many released cards as a board holds clones (PR 9's cap, per board: F4). */
export const MAX_RELEASED = MAX_CLONES;

type Release = Extract<Command, { type: 'storyMap.release' }>;
type Unrelease = Extract<Command, { type: 'storyMap.unrelease' }>;
type Arrive = Extract<Command, { type: 'card.arrive' }>;
type Depart = Extract<Command, { type: 'card.depart' }>;

/** A place on the main board a released card lands on. */
export interface ReleaseSpot {
  zoneId: Id | null;
  x: number;
  y: number;
}

/**
 * Where `n` released cards land in a lane of the main board: its leftmost column by `x` (the band reaches the content
 * edge when it is also the last column; none when there is no column), left to right and row by row on the rows below
 * the lowest item of that column in that lane (from the top when it has none), within the band as `placeCard`'s grid
 * has it (at least one card per row). Also the height the lane needs for them; it is never less than it has.
 */
export function releaseSpots(main: Board, laneId: Id, n: number): { spots: ReleaseSpot[]; height: number } {
  const lane = main.lanes.find((l) => l.id === laneId);
  if (!lane) throw new CommandError('not_found', `lane "${laneId}" is not on board "${main.id}"`);
  const first = columnBands(main)[0];
  const area: Area = first ? { x: first.x, width: first.width } : { x: 0, width: boardLayout(main).contentWidth };
  const zoneId = first?.id ?? null;
  const there = placedItems(main).filter((c) => c.laneId === laneId && (first === undefined || c.zoneId === zoneId));
  const top = there.length > 0 ? Math.max(...there.map((c) => c.y + CARD_H)) + GAP : GAP;
  const perRow = columnsOf(area);
  const spots: ReleaseSpot[] = Array.from({ length: n }, (_, i) => ({
    zoneId,
    x: area.x + GAP + (i % perRow) * PITCH_X,
    y: top + Math.floor(i / perRow) * PITCH_Y,
  }));
  const lowest = spots.length > 0 ? Math.max(...spots.map((s) => s.y)) + CARD_H + GAP : 0;
  return { spots, height: Math.max(lane.height, lowest) };
}

const isStatus = (board: Board, id: Id | null) => id !== null && board.statuses.some((s) => s.id === id);

/** Whether `board`'s definition of a field takes the value (`validateBoard`'s rule). */
function fieldTakes(def: FieldDef, value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  return def.kind !== 'link' || isHttpUrl(value);
}

/**
 * The card as `board` can hold it, by id (design call 9, F14): a status it lacks becomes its first, an unknown previous
 * status becomes none, a type it lacks becomes none and takes the card's type data along, a field it lacks is dropped
 * and so is a value its definition of the field refuses, an owner off its roster becomes none, value cards are dropped
 * (they belong to lanes). Everything else is kept, the id and the position included. Pure; the identity when `board`
 * has the card's whole vocabulary.
 */
export function mapCardTo(board: Board, card: Card): Card {
  const out = structuredClone(card);
  out.statusId = isStatus(board, card.statusId) ? card.statusId : (board.statuses[0]?.id ?? card.statusId);
  out.previousStatusId = isStatus(board, card.previousStatusId) ? card.previousStatusId : null;
  const hadType = card.typeId !== null;
  out.typeId = hadType && board.types.some((t) => t.id === card.typeId) ? card.typeId : null;
  if (out.typeData) {
    const codeTypes = new Set(board.types.flatMap((t) => (t.codeType === undefined ? [] : [t.codeType])));
    const kept = hadType && out.typeId === null ? [] : Object.entries(out.typeData).filter(([k]) => codeTypes.has(k));
    if (kept.length === 0) delete out.typeData;
    else out.typeData = Object.fromEntries(kept);
  }
  out.fields = Object.fromEntries(
    Object.entries(card.fields).filter(([id, value]) => {
      const def = board.fields.find((f) => f.id === id);
      return def !== undefined && fieldTakes(def, value);
    }),
  );
  const owner = card.owner;
  const known =
    owner === null ||
    (owner.kind === 'person'
      ? board.people.some((p) => p.id === owner.id)
      : board.agents.some((a) => a.id === owner.id));
  out.owner = known ? out.owner : null;
  delete out.valueCardIds;
  return out;
}

/** Who a card names as author: persons (an agent acting for a person names that person too) and agents. */
function authorsOf(card: Card): { people: Id[]; agents: Id[] } {
  const actors: Actor[] = [card.createdBy.by, ...card.notes.map((n) => n.by)];
  const people = actors.flatMap((a) =>
    a.kind === 'person' ? [a.personId] : a.initiative === 'request' ? [a.onBehalfOf] : [],
  );
  return { people, agents: actors.flatMap((a) => (a.kind === 'agent' ? [a.agentId] : [])) };
}

export interface ReleaseContext {
  now: string;
  actor: Actor;
  newId: () => Id;
  registry: BoardTypeRegistry;
  /** The story map's next seq: the release's own, named by `card.arrive` and by the inverse (F7). */
  seq: number;
  /**
   * The store's lookup of a signed-in user's roster entry, from the login record (what main's own join would write), or
   * undefined when there is none. Asked for `u-` ids only; a legacy id is copied from the story map's roster.
   */
  personFor: (id: Id) => Person | undefined;
}

const refuse = (code: CommandError['code'], message: string) => new CommandError(code, message);

/** The unreleased cards a release takes, in column then slot order. */
function chosen(map: Board, ids: readonly Id[] | undefined): StoryItem[] {
  const sm = storyMapOf(map)!;
  const order = new Map([...map.zones].sort((a, b) => a.x - b.x).map((z, i) => [z.id, i] as const));
  const cards = itemsOf(map).filter((i) => !i.released && sm.columns[i.zoneId] !== undefined);
  let picked: StoryItem[];
  if (ids === undefined) {
    picked = cards.filter((i) => i.slot < sm.slice);
  } else {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
      throw refuse('invalid', 'cardIds must be a list of card ids');
    }
    picked = [];
    for (const id of new Set(ids)) {
      const item = cards.find((i) => i.id === id);
      if (!item) {
        throw refuse('conflict', `card "${id}" can't be released: it is not an unreleased card of this story map`);
      }
      picked.push(item);
    }
  }
  return picked.sort((a, b) => order.get(a.zoneId)! - order.get(b.zoneId)! || a.slot - b.slot);
}

/**
 * The releasing actor is written into main's log too, a write the login guard never sees there: an agent actor may not
 * go by an id or name that reads as a person on main (or one arriving with the cards), as `roster.ts` holds it to.
 */
function refuseImpostorActor(actor: Actor, main: Board, arriving: readonly Person[], verb: string): void {
  if (actor.kind !== 'agent') return;
  const named = [...main.people, ...arriving];
  for (const value of [actor.agentId, main.agents.find((a) => a.id === actor.agentId)?.name]) {
    if (passesForPerson(value, named)) {
      throw refuse('invalid', `an agent may not ${verb} "${main.title}" as "${value}": it reads as a person`);
    }
  }
}

/**
 * Plans a release (design: "What a release does"): which cards, where they land on `main`, what arrives (whole, mapped
 * by id) and under which id. `taken(id)` is the store's free-id test (F3): the main board holds a card or clone of that
 * id, a board clones `{ main, id }`, or a main log entry names it other than this story map's own arrivals and
 * departures. Returns the story map's resolved release and the main board's `card.arrive`; both are applied with the
 * server's note, and committed together.
 */
export function planRelease(
  map: Board,
  main: Board,
  cmd: { cardIds?: Id[] },
  ctx: ReleaseContext,
  taken: (id: Id) => boolean,
): { release: Release; arrive: Arrive } {
  const sm = storyMapOf(map);
  if (!sm || boardTypeOf(map) !== STORY_MAP_TYPE) throw refuse('invalid', `board "${map.id}" is not a story map`);
  if (sm.mainBoardId !== main.id) {
    throw refuse('invalid', `story map "${map.id}" feeds board "${sm.mainBoardId}", not "${main.id}"`);
  }
  const mainType = boardTypeOf(main);
  if (!crossBoard(ctx.registry, 'transfer', STORY_MAP_TYPE, mainType)) {
    throw refuse('invalid', `a "${STORY_MAP_TYPE}" board's cards can't be released to a "${mainType}" board`);
  }
  if (!crossBoard(ctx.registry, 'clone', mainType, STORY_MAP_TYPE)) {
    throw refuse('invalid', `a "${mainType}" board's cards can't be shown on a "${STORY_MAP_TYPE}" board`);
  }
  const picked = chosen(map, cmd.cardIds);
  if (picked.length === 0) throw refuse('invalid', 'nothing above the slice line to release');
  const released = clonesOf(map).length + picked.length;
  if (released > MAX_RELEASED) {
    throw refuse(
      'invalid',
      `a story map shows at most ${MAX_RELEASED} released cards; this release would make ${released}`,
    );
  }

  // Where each lane's cards land: the lanes are asked in the order the cards come.
  const byLane = new Map<Id, StoryItem[]>();
  for (const item of picked) {
    const laneId = sm.columns[item.zoneId]!;
    if (!main.lanes.some((l) => l.id === laneId)) {
      throw refuse('not_found', `lane "${laneId}" is not on board "${main.id}"`);
    }
    byLane.set(laneId, [...(byLane.get(laneId) ?? []), item]);
  }
  const spotFor = new Map<Id, ReleaseSpot>();
  const heights: Arrive['heights'] = [];
  for (const [laneId, items] of byLane) {
    const { spots, height } = releaseSpots(main, laneId, items.length);
    for (const [i, item] of items.entries()) spotFor.set(item.id, spots[i]!);
    const from = main.lanes.find((l) => l.id === laneId)!.height;
    if (height > from) heights.push({ laneId, from, to: height });
  }

  const used = new Set<Id>();
  const freshId = (): Id => {
    let id = ctx.newId();
    while (taken(id) || used.has(id)) id = ctx.newId();
    return id;
  };
  const items: ReleasedItem[] = [];
  const cards: Card[] = [];
  const people: Person[] = [];
  const agents: AgentDef[] = [];
  const owners = new Map<Id, Card['owner']>();
  for (const picks of picked) {
    const card = map.cards.find((c) => c.id === picks.id)!;
    const spot = spotFor.get(card.id)!;
    const mainCardId = !taken(card.id) && !used.has(card.id) ? card.id : freshId();
    used.add(mainCardId);
    const laneId = sm.columns[picks.zoneId]!;
    const arriving = {
      ...mapCardTo(main, card),
      id: mainCardId,
      laneId,
      zoneId: spot.zoneId,
      x: spot.x,
      y: spot.y,
    };
    // A person who only wrote on the story map joins the main roster with the card: a signed-in user as their login
    // record has them, a legacy entry as the story map has it. Agents come with the story map's name.
    const authors = authorsOf(arriving);
    for (const id of authors.people) {
      if (main.people.some((p) => p.id === id) || people.some((p) => p.id === id)) continue;
      const person = id.startsWith(USER_ID_PREFIX) ? ctx.personFor(id) : map.people.find((p) => p.id === id);
      if (!person) {
        const why = id.startsWith(USER_ID_PREFIX) ? 'who has no login record' : 'who is on neither roster';
        throw refuse('conflict', `"${card.title}" was written by "${id}", ${why}`);
      }
      people.push(structuredClone(person));
    }
    for (const id of authors.agents) {
      if (main.agents.some((a) => a.id === id) || agents.some((a) => a.id === id)) continue;
      agents.push(structuredClone(map.agents.find((a) => a.id === id) ?? { id, name: id }));
    }
    // The owner stays when that person or agent is on main after the arrival; mapCardTo dropped it otherwise.
    owners.set(mainCardId, card.owner);
    cards.push(arriving);
    items.push({
      id: card.id,
      card: structuredClone(card),
      mainCardId,
      laneId: card.laneId,
      zoneId: card.zoneId,
      x: card.x,
      y: card.y,
      index: map.cards.indexOf(card),
    });
  }
  // An agent may not arrive under an id or a name that reads as a person on main (or one arriving with it): the rule
  // `roster.ts` holds an agent to under login, applied here because the arrival is not a write the login guard sees.
  const named = [...main.people, ...people];
  for (const agent of agents) {
    for (const value of [agent.id, agent.name]) {
      if (passesForPerson(value, named)) {
        throw refuse('invalid', `an agent may not arrive on "${main.title}" as "${value}": it reads as a person`);
      }
    }
  }
  refuseImpostorActor(ctx.actor, main, people, 'arrive on');
  for (const card of cards) {
    const owner = owners.get(card.id);
    if (!owner) continue;
    const there =
      owner.kind === 'person'
        ? main.people.some((p) => p.id === owner.id) || people.some((p) => p.id === owner.id)
        : main.agents.some((a) => a.id === owner.id) || agents.some((a) => a.id === owner.id);
    if (there) card.owner = structuredClone(owner);
  }
  return {
    release: {
      type: 'storyMap.release',
      mainBoardId: main.id,
      mainSeq: main.version + 1,
      items,
      createdBy: { by: structuredClone(ctx.actor), at: ctx.now },
    },
    arrive: { type: 'card.arrive', from: { boardId: map.id, seq: ctx.seq }, cards, heights, people, agents },
  };
}

/** Whether a change in `changes` (a board's log after some seq) touched the card: the "changed since" test of an undo. */
export function touchedSince(changes: readonly ChangeEntry[], cardId: Id): boolean {
  return changes.some((c) => c.cardIds.includes(cardId));
}

/**
 * What the store knows that a pure plan of an undo cannot: other boards' clones, canvas links, board titles and
 * (to word a refusal) board types.
 */
export interface UnreleaseRefs {
  clonesOf(ref: CardRef): readonly { boardId: Id; cloneId: Id }[];
  linksNaming(ref: CardRef): readonly CanvasLink[];
  boardTitle(boardId: Id): string;
  boardType?(boardId: Id): string | undefined;
}

/**
 * Plans the undo of the release logged at `releaseSeq` of the story map, from the logs alone (nothing a client sent but
 * the seq): refused when no release is there or it was already undone, when a released card changed on the main board
 * since (by its `mainCardId`, in the main board's log), is gone from the story map, is also cloned on another board, or
 * is named by a canvas link. Returns the story map's resolved unrelease (each card at the slot its clone sits on now) and
 * the main board's `card.depart`. `seq` is the story map's next seq, named by the departure.
 */
export function planUnrelease(
  mapChanges: readonly ChangeEntry[],
  mainChanges: readonly ChangeEntry[],
  map: Board,
  main: Board,
  releaseSeq: number,
  refs: UnreleaseRefs,
  seq: number,
  actor: Actor,
): { unrelease: Unrelease; depart: Depart } {
  refuseImpostorActor(actor, main, [], 'depart from');
  const logged = mapChanges.find((c) => c.seq === releaseSeq && c.command.type === 'storyMap.release');
  const release = logged?.command as Release | undefined;
  if (!release || !Array.isArray(release.items) || typeof release.mainSeq !== 'number') {
    throw refuse('not_found', `no release at change ${String(releaseSeq)} of this story map`);
  }
  if (mapChanges.some((c) => c.command.type === 'storyMap.unrelease' && c.command.releaseSeq === releaseSeq)) {
    throw refuse('conflict', 'that release was already undone');
  }
  const arrival = mainChanges.find(
    (c) =>
      c.seq === release.mainSeq &&
      c.command.type === 'card.arrive' &&
      c.command.from.boardId === map.id &&
      c.command.from.seq === releaseSeq,
  );
  if (!arrival) {
    throw refuse('conflict', `the arrival of this release is not in the log of "${main.title}", so it can't be undone`);
  }

  const cantUndo = (card: Card, why: string) =>
    refuse('conflict', `"${card.title}" ${why}, so the release can't be undone`);
  const later = mainChanges.filter((c) => c.seq > release.mainSeq!);
  for (const item of release.items) {
    if (touchedSince(later, item.mainCardId)) {
      throw cantUndo(item.card, `changed on ${main.title} since the release`);
    }
  }
  const items: UnreleasedItem[] = [];
  for (const item of release.items) {
    const clone = clonesOf(map).find((k) => k.id === item.id);
    if (!clone || clone.of.boardId !== main.id || clone.of.cardId !== item.mainCardId) {
      throw cantUndo(item.card, 'is no longer on the story map');
    }
    const ref: CardRef = { boardId: main.id, cardId: item.mainCardId };
    const elsewhere = refs.clonesOf(ref).find((at) => at.boardId !== map.id);
    if (elsewhere) {
      const host = refs.boardTitle(elsewhere.boardId);
      // A card sent here from a brainstorm board: the release repointed its link there to main (brainstorm §8).
      throw cantUndo(
        item.card,
        refs.boardType?.(elsewhere.boardId) === BRAINSTORM_TYPE
          ? `was sent on from brainstorm ${host}; its link now points at ${main.title}`
          : `is also shown on ${host}`,
      );
    }
    const link = refs.linksNaming(ref)[0];
    if (link) {
      const other = link.from.boardId === ref.boardId && link.from.cardId === ref.cardId ? link.to : link.from;
      throw cantUndo(item.card, `is linked from ${refs.boardTitle(other.boardId)}`);
    }
    // The card is mapped onto the story map as it is now (a status removed since is not a reason to refuse), and put at
    // the slot its clone sits on.
    // Whoever wrote the card must still be on the story map's roster, or the restored card would not validate.
    const authors = authorsOf(item.card);
    const missing =
      authors.people.find((id) => !map.people.some((p) => p.id === id)) ??
      authors.agents.find((id) => !map.agents.some((a) => a.id === id));
    if (missing !== undefined) {
      throw cantUndo(item.card, `was written by "${missing}", who is no longer on this story map`);
    }
    const card = { ...mapCardTo(map, item.card), laneId: clone.laneId, zoneId: clone.zoneId, x: clone.x, y: clone.y };
    items.push({ id: item.id, card, zoneId: clone.zoneId, x: clone.x, y: clone.y, index: item.index });
  }

  // A lane goes back only while it is still as the release left it: someone's resize since is not undone (F10).
  // Nor is a lane cut off below a clone, or below a card a change since the release placed (pressed N or dropped in the
  // area the release grew). `checkClonesFit` refuses only clones, so a card that already overhung its lane before the
  // release, and wasn't touched since, does not hold it up.
  const touchedIds = new Set(later.flatMap((c) => c.cardIds));
  const lowest = (laneId: Id) =>
    Math.max(
      0,
      ...[...clonesOf(main), ...main.cards.filter((c) => touchedIds.has(c.id))]
        .filter((k) => k.laneId === laneId)
        .map((k) => k.y + CARD_H),
    );
  const arrived = arrival.command as Arrive;
  const back = arrived.heights.flatMap((h) =>
    main.lanes.some((l) => l.id === h.laneId && l.height === h.to) && lowest(h.laneId) <= h.from
      ? [{ laneId: h.laneId, height: h.from }]
      : [],
  );
  return {
    unrelease: {
      type: 'storyMap.unrelease',
      releaseSeq,
      mainBoardId: main.id,
      mainSeq: release.mainSeq,
      items,
    },
    depart: {
      type: 'card.depart',
      to: { boardId: map.id, seq },
      cardIds: release.items.map((i) => i.mainCardId),
      heights: back,
      people: (arrived.people ?? []).map((p) => p.id),
      agents: (arrived.agents ?? []).map((a) => a.id),
    },
  };
}
