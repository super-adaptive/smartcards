import { authorLabel } from './authors';
import { type CanvasChangeEntry, type CanvasCommand, canvasOf } from './canvas';
import { clonesOf } from './clones';
import { loggedSteps } from './commands';
import { type CardRef, LINK_TYPES, phraseForTypeId, relationPhrase } from './links';
import { externalName, providerLabel, type SyncedField } from './trackers';
import type { Actor, Board, CardPatch, ChangeEntry, Command, Id, OwnerRef } from './types';

/** Titles that live on other boards: cards (for links) and boards (for clones, arrivals and links). */
export interface TitleLookup {
  card(ref: CardRef): string | null;
  board(id: Id): string | null;
  /** A link's type as first logged by its `link.add`, or null when unknown (a `link.decide` carries none). */
  linkType(linkId: Id): Id | null;
  /** A relation type's name on a board (a moved card's custom type lives on the board it left); null when unknown. */
  relationType?(boardId: Id, typeId: Id): string | null;
}

type Cmd = Command | CanvasCommand;

const CUT = 80;
const cut = (text: string) => (text.length > CUT ? `${text.slice(0, CUT)}…` : text);
const quote = (text: string) => `“${cut(text)}”`;

/** A synced field's value as history says it: the status, type or person by name, text quoted, nothing as "nothing". */
function syncValue(board: Board | undefined, field: SyncedField, value: string): string {
  if (value === '') return 'empty value';
  if (field === 'status') return quote(board?.statuses.find((s) => s.id === value)?.name ?? value);
  if (field === 'type') return quote(board?.types.find((t) => t.id === value)?.name ?? value);
  if (field === 'owner') return quote(board?.people.find((p) => p.id === value)?.name ?? value);
  return quote(value);
}

const laneName = (board: Board, id: Id) => board.lanes.find((l) => l.id === id)?.title ?? id;
const columnName = (board: Board, id: Id) => board.zones.find((z) => z.id === id)?.name ?? id;
const statusName = (board: Board, id: Id) => board.statuses.find((s) => s.id === id)?.name ?? id;
const typeName = (board: Board, id: Id | null | undefined) =>
  id ? (board.types.find((t) => t.id === id)?.name ?? id) : 'none';
const fieldName = (board: Board, id: Id) => board.fields.find((f) => f.id === id)?.name ?? id;
const ownerName = (board: Board, owner: OwnerRef | null | undefined) => {
  if (!owner) return 'nobody';
  const list = owner.kind === 'person' ? board.people : board.agents;
  return list.find((p) => p.id === owner.id)?.name ?? owner.id;
};
const place = (board: Board, laneId: Id, zoneId: Id | null) =>
  zoneId ? `${laneName(board, laneId)} · ${columnName(board, zoneId)}` : laneName(board, laneId);

/** The card's own title on `board`, else the lookup's, else the id. */
function cardTitle(board: Board, titles: TitleLookup, ref: CardRef): string {
  if (ref.boardId === board.id) {
    const card = board.cards.find((c) => c.id === ref.cardId);
    if (card) return card.title;
  }
  return titles.card(ref) ?? ref.cardId;
}
const boardTitle = (titles: TitleLookup, id: Id) => titles.board(id) ?? id;

/** "Blocks “B”" / "Blocked by “A”" for a relation of this board, read from `cardId`'s side; null when it doesn't touch it. */
function relationSentence(
  board: Board,
  titles: TitleLookup,
  r: { typeId: Id; from: Id; to: Id },
  cardId: Id,
): string | null {
  if (r.from !== cardId && r.to !== cardId) return null;
  const side = r.from === cardId ? 'from' : 'to';
  const other = side === 'from' ? r.to : r.from;
  return `${phraseForTypeId(board.relationTypes, r.typeId, side)} ${quote(cardTitle(board, titles, { boardId: board.id, cardId: other }))}`;
}

interface LinkLike {
  /** Absent on a `link.decide`, which doesn't carry the type: the line then names only the other card. */
  typeId?: Id;
  from: CardRef;
  to: CardRef;
}
/** A link from `cardId`'s side: "Blocks “B” on Other board"; null when the card is on neither end. */
function linkSentenceFor(board: Board, titles: TitleLookup, link: LinkLike, cardId: Id): string | null {
  const mine = (r: CardRef) => r.boardId === board.id && r.cardId === cardId;
  const side = mine(link.from) ? 'from' : mine(link.to) ? 'to' : null;
  if (!side) return null;
  const other = side === 'from' ? link.to : link.from;
  const type = link.typeId
    ? (LINK_TYPES.find((t) => t.id === link.typeId) ?? { id: link.typeId, name: link.typeId })
    : null;
  const phrase = type ? `${relationPhrase(type, side)} ` : '';
  return `${phrase}${quote(cardTitle(board, titles, other))} on ${boardTitle(titles, other.boardId)}`;
}

function describeUpdate(board: Board, patch: CardPatch, before: CardPatch | null): string[] {
  const lines: string[] = [];
  const old = before ?? {};
  if ('title' in patch) lines.push(`Title: ${quote(old.title ?? '')} → ${quote(patch.title ?? '')}`);
  if ('typeId' in patch) lines.push(`Type: ${typeName(board, old.typeId)} → ${typeName(board, patch.typeId)}`);
  if ('priority' in patch) lines.push(`Priority: ${old.priority ?? 'none'} → ${patch.priority ?? 'none'}`);
  if ('owner' in patch) lines.push(`Owner: ${ownerName(board, old.owner)} → ${ownerName(board, patch.owner)}`);
  if ('description' in patch) lines.push('Description changed');
  if ('fields' in patch) {
    const names = Object.keys(patch.fields ?? {}).map((id) => fieldName(board, id));
    lines.push(names.length ? `Fields changed: ${names.join(', ')}` : 'Fields changed');
  }
  if ('link' in patch) lines.push('Link changed');
  if ('valueCardIds' in patch) lines.push('Value cards changed');
  if ('group' in patch) lines.push(`Group: ${old.group || 'none'} → ${patch.group || 'none'}`);
  if ('key' in patch) lines.push(`Key: ${old.key || 'none'} → ${patch.key || 'none'}`);
  if ('typeData' in patch) lines.push('Type data changed');
  return lines.length ? lines : ['Card updated'];
}

/** Lines saying what one logged command did to one card, from that card's side; [] when it did nothing to it. */
export function describeEntry(
  command: Command | CanvasCommand,
  inverse: Command | CanvasCommand | null,
  cardId: Id,
  board: Board,
  titles: TitleLookup,
): string[] {
  if (command.type === 'batch') {
    return loggedSteps({ command, inverse: inverse as Command | null }).flatMap((s) =>
      describeEntry(s.command, s.inverse, cardId, board, titles),
    );
  }
  return describeOne(command, inverse, cardId, board, titles);
}

function describeOne(command: Cmd, inverse: Cmd | null, cardId: Id, board: Board, titles: TitleLookup): string[] {
  const host = () => titles.board(board.id) ?? board.title;
  switch (command.type) {
    case 'card.create':
      return command.card.id === cardId
        ? [`Created in ${place(board, command.card.laneId, command.card.zoneId ?? null)}`]
        : [];
    case 'card.update': {
      if (command.cardId !== cardId) return [];
      const before = inverse?.type === 'card.update' ? inverse.patch : null;
      return describeUpdate(board, command.patch, before);
    }
    case 'card.setStatus':
    case 'card.toggleDone': {
      if (command.cardId !== cardId) return [];
      const oldId = inverse?.type === 'card.setStatus' ? inverse.statusId : null;
      const old = oldId ? statusName(board, oldId) : 'unknown';
      if (command.type === 'card.setStatus') return [`Status: ${old} → ${statusName(board, command.statusId)}`];
      // A toggle's target is not logged: from not done it is the done status; off Done it is the card's previous one.
      const wasDone = oldId !== null && board.statuses.find((x) => x.id === oldId)?.role === 'done';
      if (!wasDone) return [`Status: ${old} → ${statusName(board, board.doneStatusId)}`];
      return [`Status: ${statusName(board, oldId)} → not done`];
    }
    case 'card.move': {
      if (command.cardId !== cardId) return [];
      const was = inverse?.type === 'card.move' ? inverse : null;
      if (was && was.laneId === command.laneId && was.zoneId === command.zoneId) {
        return [`Moved within ${laneName(board, command.laneId)}`];
      }
      return [`Moved to ${place(board, command.laneId, command.zoneId)}`];
    }
    case 'card.setExternal': {
      if (command.cardId !== cardId) return [];
      const was = inverse?.type === 'card.setExternal' ? inverse.external : null;
      if (command.external === null) return was ? [`Unlinked from ${externalName(was)}`] : [];
      if (was && was.provider === command.external.provider && was.key === command.external.key) {
        return [`Synced with ${externalName(command.external)}`];
      }
      return [`Linked to ${externalName(command.external)}`];
    }
    case 'card.syncMarks': {
      if (command.cardId !== cardId) return [];
      const note = command.note;
      if (!note) return command.marks === null || command.marks.length === 0 ? ['Sync marks cleared'] : [];
      if (note.kind === 'unmapped') return [`Not synced: ${note.detail}`];
      const provider = board?.cards.find((c) => c.id === cardId)?.external?.provider;
      const tracker = provider ? providerLabel(provider) : 'the tracker';
      const side = (s: 'board' | 'tracker') => (s === 'board' ? 'the board' : tracker);
      const value = syncValue(board, note.field, note.lost.value);
      return [
        `Sync conflict on ${note.field}: ${side(note.kept.side)}'s later change was kept; ${side(note.lost.side)}'s ${value} was overwritten`,
      ];
    }
    case 'card.delete':
      return command.cardId === cardId ? ['Deleted'] : [];
    case 'card.restore':
      return command.card.id === cardId ? ['Restored'] : [];
    case 'note.add':
      return command.cardId === cardId ? [`Note added: ${quote(command.text)}`] : [];
    case 'note.remove': {
      if (command.cardId !== cardId) return [];
      return inverse?.type === 'note.restore' ? [`Note removed: ${quote(inverse.note.text)}`] : ['Note removed'];
    }
    case 'note.restore':
      return command.cardId === cardId ? [`Note restored: ${quote(command.note.text)}`] : [];
    case 'relation.add': {
      const s = relationSentence(board, titles, command.relation, cardId);
      return s ? [`Relation added: ${s}`] : [];
    }
    case 'relation.remove': {
      const r = inverse?.type === 'relation.add' ? inverse.relation : null;
      const s = r && relationSentence(board, titles, r, cardId);
      return s ? [`Relation removed: ${s}`] : [];
    }
    case 'relation.reverse': {
      // Direction-free: the relation may have been reversed or removed since, so only the other card is named.
      const r = board.relations.find((x) => x.id === command.relationId);
      if (!r || (r.from !== cardId && r.to !== cardId)) return ['Relation reversed'];
      const other = r.from === cardId ? r.to : r.from;
      return [`Relation reversed with ${quote(cardTitle(board, titles, { boardId: board.id, cardId: other }))}`];
    }
    case 'relation.retype': {
      const r = board.relations.find((x) => x.id === command.relationId);
      if (r && r.from !== cardId && r.to !== cardId) return [];
      const type = board.relationTypes.find((t) => t.id === command.typeId);
      return [`Changed link type to ${type?.name ?? command.typeId}`];
    }
    case 'clone.add':
      return command.clone.id === cardId ? [`Cloned onto ${host()}`] : [];
    case 'clone.move':
      return command.cloneId === cardId ? [`Clone moved on ${host()}`] : [];
    case 'clone.remove':
      return command.cloneId === cardId ? [`Clone removed from ${host()}`] : [];
    case 'clone.restore':
      return command.clone.id === cardId ? [`Clone restored on ${host()}`] : [];
    case 'card.arrive':
      return command.cards.some((c) => c.id === cardId)
        ? [`Moved here from ${boardTitle(titles, command.from.boardId)}`]
        : [];
    case 'card.moveToBoard':
      return command.places.some((p) => p.cardId === cardId) ? [`Moved to ${boardTitle(titles, command.to)}`] : [];
    case 'card.moveBack':
      return command.moved?.places.some((p) => p.cardId === cardId) ? [`Moved back to ${board.title}`] : [];
    case 'link.rehome': {
      const mine = (r: CardRef) => r.boardId === board.id && r.cardId === cardId;
      return command.retyped.flatMap((t) => {
        const made = command.add.find((l) => l.id === t.linkId);
        if (!made || !(mine(made.from) || mine(made.to))) return [];
        const name =
          titles.relationType?.(command.from.boardId, t.relationTypeId) ??
          board.relationTypes.find((x) => x.id === t.relationTypeId)?.name ??
          t.relationTypeId;
        return [`Relation "${name}" became a relates-to link`];
      });
    }
    case 'brainstorm.propose':
      return command.cardIds.includes(cardId) ? [`Proposed in ${command.title}`] : [];
    case 'brainstorm.accept': {
      const was = inverse?.type === 'brainstorm.unaccept' ? inverse.proposal : null;
      return was?.cardIds.includes(cardId) ? [`Gathered into ${command.title ?? was.title}`] : [];
    }
    case 'brainstorm.regather':
      return command.theme.gathered?.some((s) => s.id === cardId) ? [`Gathered into ${command.theme.title}`] : [];
    case 'brainstorm.breakOpen': {
      const was = inverse?.type === 'brainstorm.regather' ? inverse.theme : null;
      return was?.gathered?.some((s) => s.id === cardId) ? [`Broken out of ${was.title}`] : [];
    }
    case 'brainstorm.withdraw':
    case 'brainstorm.reject':
      return command.moves?.some((m) => m.cardId === cardId) ? ['Put back'] : [];
    case 'brainstorm.unaccept':
      return command.proposal.cardIds.includes(cardId) ? ['Put back'] : [];
    case 'brainstorm.prune':
      return command.cardIds.includes(cardId) ? ['Put back'] : [];
    case 'card.depart':
      return command.cardIds.includes(cardId) ? [`Moved back to ${boardTitle(titles, command.to.boardId)}`] : [];
    case 'storyMap.add':
      return command.card.id === cardId ? [`Created in column ${columnName(board, command.zoneId)}`] : [];
    case 'storyMap.place':
      return command.itemId === cardId ? [`Placed in column ${columnName(board, command.zoneId)}`] : [];
    case 'storyMap.release': {
      const item = command.items?.find((i) => i.id === cardId || i.card.id === cardId);
      if (!item) return [];
      return [`Released to ${command.mainBoardId ? boardTitle(titles, command.mainBoardId) : 'the main board'}`];
    }
    case 'storyMap.unrelease':
      return command.items?.some((i) => i.id === cardId || i.card.id === cardId) ? ['Release undone'] : [];
    case 'link.add': {
      const s = linkSentenceFor(board, titles, command.link, cardId);
      return s ? [`Link added: ${s}${command.link.state === 'pending' ? ' (pending)' : ''}`] : [];
    }
    case 'link.decide': {
      const typeId = titles.linkType(command.linkId) ?? undefined;
      const s = command.ends && linkSentenceFor(board, titles, { ...command.ends, typeId }, cardId);
      return s ? [`${decided(command.state)}: ${s}`] : [];
    }
    case 'link.remove': {
      const link = inverse?.type === 'link.add' ? inverse.link : null;
      const s = link && linkSentenceFor(board, titles, link, cardId);
      return s ? [`Link removed: ${s}`] : [];
    }
    case 'link.reverse': {
      const s = command.link && linkSentenceFor(board, titles, command.link, cardId);
      return s ? [`Link reversed: now ${s}`] : [];
    }
    case 'link.retype': {
      const s = command.link && linkSentenceFor(board, titles, command.link, cardId);
      if (!s) return [];
      return [`Changed link type to ${LINK_TYPES.find((t) => t.id === command.typeId)?.name ?? command.typeId}`];
    }
    default:
      return names(command, cardId) ? [command.type] : [];
  }
}

const decided = (state: 'active' | 'pending' | 'rejected') =>
  state === 'active' ? 'Link accepted' : state === 'rejected' ? 'Link rejected' : 'Link pending';

/** Whether a command not described above names this card in one of the common fields. */
function names(command: Cmd, cardId: Id): boolean {
  const c = command as { cardId?: unknown; cardIds?: unknown; cloneIds?: unknown };
  return (
    c.cardId === cardId ||
    (Array.isArray(c.cardIds) && c.cardIds.includes(cardId)) ||
    (Array.isArray(c.cloneIds) && c.cloneIds.includes(cardId))
  );
}

/** What the history needs of the store: every board's log (deleted boards too) and the canvas log. */
export interface HistoryLogs {
  board(id: Id): { board: Board; changes: readonly ChangeEntry[] } | undefined;
  boardsOn(canvasId: Id): readonly Id[];
  canvasChanges(canvasId: Id): readonly CanvasChangeEntry[];
}

export interface HistoryItem {
  log: 'board' | 'canvas';
  /** A board-log item: that board. A canvas-log item: the card's owner board. */
  boardId: Id;
  boardTitle: string;
  seq: number;
  at: string;
  actor: Actor;
  by: string;
  override?: Id;
  lines: string[];
}

const sameRef = (a: CardRef, b: CardRef) => a.boardId === b.boardId && a.cardId === b.cardId;

/** The card a clone id on `boardId` shows: from the board as it is, else from the log that made it. */
function cloneTarget(logs: HistoryLogs, boardId: Id, id: Id): CardRef | null {
  const slot = logs.board(boardId);
  if (!slot) return null;
  const live = clonesOf(slot.board).find((k) => k.id === id);
  if (live) return live.of;
  for (const e of slot.changes) {
    const c = e.command;
    if ((c.type === 'clone.add' || c.type === 'clone.restore') && c.clone.id === id && c.clone.of) return c.clone.of;
  }
  return null;
}

/**
 * Every logged change to one card, newest first: its owner board's log, the logs of its clones, the story-map life it
 * had before a release, and the canvas links that name it. `null` when the board is unknown or nothing ever named the
 * id (a deleted card still has a history).
 */
export function cardHistory(logs: HistoryLogs, boardId: Id, cardId: Id): HistoryItem[] | null {
  const start = logs.board(boardId);
  if (!start) return null;
  const named = start.changes.some((e) => e.cardIds.includes(cardId));
  const exists = start.board.cards.some((c) => c.id === cardId) || clonesOf(start.board).some((k) => k.id === cardId);
  const target = cloneTarget(logs, boardId, cardId);
  if (!named && !exists && !target) return null;

  const ref: CardRef = target ?? { boardId, cardId };
  const ownerSlot = logs.board(ref.boardId);
  if (!ownerSlot) return null;
  const ownerBoard = ownerSlot.board;
  const canvasId = canvasOf(ownerBoard);
  const canvasLog = logs.canvasChanges(canvasId);

  const linkTypes = new Map<Id, Id>();
  for (const e of canvasLog) {
    const c = e.command;
    if (c.type === 'link.add' && c.link.id && !linkTypes.has(c.link.id)) linkTypes.set(c.link.id, c.link.typeId);
  }
  const titles: TitleLookup = {
    card: (r) => logs.board(r.boardId)?.board.cards.find((c) => c.id === r.cardId)?.title ?? null,
    board: (id) => logs.board(id)?.board.title ?? null,
    linkType: (id) => linkTypes.get(id) ?? null,
    relationType: (id, typeId) => logs.board(id)?.board.relationTypes.find((t) => t.id === typeId)?.name ?? null,
  };

  const items = new Map<string, HistoryItem>();
  const addBoardItems = (
    id: Id,
    ids: ReadonlySet<Id>,
    upTo = Number.POSITIVE_INFINITY,
    forced?: number,
    onlyClone = false,
  ) => {
    const slot = logs.board(id);
    if (!slot) return;
    for (const e of slot.changes) {
      if (e.command.type === 'clone.noted' || e.seq > upTo) continue;
      if (onlyClone && !e.command.type.startsWith('clone.')) continue;
      if (e.seq !== forced && !e.cardIds.some((c) => ids.has(c))) continue;
      const lines = [...ids].flatMap((c) => describeEntry(e.command, e.inverse, c, slot.board, titles));
      if (!lines.length) continue;
      const key = `board/${id}/${e.seq}`;
      if (items.has(key)) continue;
      items.set(key, {
        log: 'board',
        boardId: id,
        boardTitle: slot.board.title,
        seq: e.seq,
        at: e.at,
        actor: e.actor,
        by: authorLabel(slot.board, e.actor),
        ...(e.override ? { override: e.override } : {}),
        lines: [...new Set(lines)],
      });
    }
  };

  addBoardItems(ref.boardId, new Set([ref.cardId]));

  for (const other of logs.boardsOn(canvasId)) {
    if (other === ref.boardId) continue;
    const slot = logs.board(other);
    if (!slot) continue;
    const ids = new Set<Id>();
    for (const e of slot.changes) {
      const c = e.command;
      if (
        (c.type === 'clone.add' || c.type === 'clone.restore') &&
        c.clone.id &&
        c.clone.of &&
        sameRef(c.clone.of, ref)
      ) {
        ids.add(c.clone.id);
      }
    }
    if (ids.size) addBoardItems(other, ids);
    // A story map's released item is the card's clone from then on (same id): later clone.* changes are its history too.
    // The release entry itself is added below, keyed by board/seq, so it is never listed twice.
    const released = new Set<Id>();
    for (const e of slot.changes) {
      const c = e.command;
      if (c.type !== 'storyMap.release' || c.mainBoardId !== ref.boardId) continue;
      for (const i of c.items ?? []) if (i.mainCardId === ref.cardId) released.add(i.id);
    }
    if (released.size) addBoardItems(other, released, Number.POSITIVE_INFINITY, undefined, true);
  }

  // Where the card came from: a story-map release shows the item's life on the map; any other arrival (a move between
  // boards) shows the card's own life on the board it left, up to the move, and so on back through earlier moves.
  const walked = new Set<string>();
  const arrivedAt = (slot: { changes: readonly ChangeEntry[] }, id: Id) => {
    for (const e of slot.changes) {
      const c = e.command;
      if (c.type !== 'card.arrive' || !c.cards.some((k) => k.id === id)) continue;
      const key = `${c.from.boardId}/${c.from.seq}`;
      if (walked.has(key)) continue;
      walked.add(key);
      const source = logs.board(c.from.boardId);
      const origin = source?.changes.find((m) => m.seq === c.from.seq);
      if (!source || !origin) continue;
      if (origin.command.type === 'storyMap.release') {
        const itemId = origin.command.items?.find((i) => i.mainCardId === id)?.id;
        if (itemId) addBoardItems(c.from.boardId, new Set([itemId]), c.from.seq, c.from.seq);
      } else {
        addBoardItems(c.from.boardId, new Set([id]), c.from.seq, c.from.seq);
        arrivedAt(source, id);
      }
    }
  };
  arrivedAt(ownerSlot, ref.cardId);

  for (const e of canvasLog) {
    if (!e.command.type.startsWith('link.')) continue;
    const lines = describeEntry(e.command, e.inverse, ref.cardId, ownerBoard, titles);
    if (!lines.length) continue;
    items.set(`canvas/${e.seq}`, {
      log: 'canvas',
      boardId: ref.boardId,
      boardTitle: ownerBoard.title,
      seq: e.seq,
      at: e.at,
      actor: e.actor,
      by: authorLabel(ownerBoard, e.actor),
      ...(e.override ? { override: e.override } : {}),
      lines,
    });
  }

  const time = (at: string) => Date.parse(at) || 0;
  return [...items.values()].sort(
    (a, b) => time(b.at) - time(a.at) || (a.log === b.log ? 0 : a.log === 'board' ? -1 : 1) || b.seq - a.seq,
  );
}
