import { crossBoard } from './boardTypes/registry';
import type { CanvasApplyContext, CanvasCommand, CanvasDoc, LinkBoard, LoggedBy } from './canvas';
import { CommandError } from './commands';
import { DEFAULT_RELATION_TYPES } from './defaults';
import { BOARD_ID } from './ids';
import { isObject, isStamp, sameValue } from './json';
import type { Board, Card, Id, RelationTypeDef, Stamp } from './types';

/** One end of a link: a card on a board. */
export interface CardRef {
  boardId: Id;
  cardId: Id;
}
export type LinkState = 'active' | 'pending' | 'rejected';
/** A board's setting for links asked by people who aren't its EDITORs (design call 5). */
export type IncomingLinks = 'open' | 'editor' | 'admin';

/** A relation between cards on two boards of one canvas. Lives in the canvas doc, in the order added. */
export interface CanvasLink {
  id: Id;
  typeId: Id;
  from: CardRef;
  to: CardRef;
  state: LinkState;
  /** The end of the person who asked, where they may write; the other end is the one that consents (call 4). */
  askedFrom: 'from' | 'to';
  /** What the consenting board asked for when the link was made; null when it was active at once (call 6). */
  approval: 'editor' | 'admin' | null;
  /** The actor and time of its `link.add`. */
  createdBy: Stamp;
  /** The latest `link.decide`; null while pending or when nothing was decided. */
  decidedBy: Stamp | null;
}

/** Link types are a frozen copy of the default relation types, the same on every canvas (call 2). */
export const LINK_TYPES: readonly RelationTypeDef[] = Object.freeze(
  DEFAULT_RELATION_TYPES.map((t) => Object.freeze({ ...t })),
);
/** The target side's name of a type: its own `inverse`, else the built-in one while the name is the default. */
export function inverseNameOf(type: Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>): string {
  if (typeof type.inverse === 'string' && type.inverse.trim() !== '') return type.inverse;
  const builtIn = DEFAULT_RELATION_TYPES.find((t) => t.id === type.id);
  return builtIn?.inverse && builtIn.name === type.name ? builtIn.inverse : type.name;
}
/** Whether the target side has a name of its own: an explicit inverse, or a built-in type under its default name. */
export function hasInverse(type: Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>): boolean {
  if (typeof type.inverse === 'string' && type.inverse.trim() !== '') return true;
  const builtIn = DEFAULT_RELATION_TYPES.find((t) => t.id === type.id);
  return Boolean(builtIn?.inverse) && builtIn?.name === type.name;
}
/** Both sides read the same because an inverse says so ("Relates to"); reversing only moves the arrow head. */
export function isSymmetric(type: Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>): boolean {
  return hasInverse(type) && relationPhrase(type, 'from') === relationPhrase(type, 'to');
}
/**
 * How a card reads a link to `other`: "Blocks B" on the source; "Blocked by A" on the target, or, when the type has no
 * inverse, "A depends on this card" so the sentence never turns around.
 */
export function relationReading(
  type: Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>,
  side: 'from' | 'to',
  other: string,
): string {
  if (side === 'to' && !hasInverse(type)) return linkSentence(type, other, 'this card');
  return `${relationPhrase(type, side)} ${other}`;
}
/** How a card reads a link of this type: the name on the source side, the inverse on the target side. */
export function relationPhrase(type: Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>, side: 'from' | 'to'): string {
  return side === 'from' ? type.name : inverseNameOf(type);
}
/** The phrase for a relation of a type id on a board: the type's own phrase, or the id itself when the type is gone. */
export function phraseForTypeId(
  types: readonly Pick<RelationTypeDef, 'id' | 'name' | 'inverse'>[],
  typeId: string,
  side: 'from' | 'to',
): string {
  const type = types.find((t) => t.id === typeId);
  return type ? relationPhrase(type, side) : typeId;
}
/** A link as a sentence, source first ("B blocks A"). */
export function linkSentence(type: Pick<RelationTypeDef, 'name'>, fromTitle: string, toTitle: string): string {
  return `${fromTitle} ${type.name.toLowerCase()} ${toTitle}`;
}
/** The text on a link's line. */
export function edgeLabel(type: Pick<RelationTypeDef, 'name'>, pending: boolean): string {
  return pending ? `${type.name.toLowerCase()} (pending)` : type.name.toLowerCase();
}
export const LINK_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_LINKS = 500;
export const INCOMING_LINKS = ['open', 'editor', 'admin'] as const;

export type LinkCommand = Extract<CanvasCommand, { type: `link.${string}` }>;

export function incomingLinksOf(board: Pick<Board, 'incomingLinks'>): IncomingLinks {
  return board.incomingLinks ?? 'editor';
}

const isRef = (v: unknown): v is CardRef =>
  isObject(v) &&
  typeof v.cardId === 'string' &&
  v.cardId !== '' &&
  typeof v.boardId === 'string' &&
  BOARD_ID.test(v.boardId);
const STATES: readonly unknown[] = ['active', 'pending', 'rejected'];
const ENDS: readonly unknown[] = ['from', 'to'];
const APPROVALS: readonly unknown[] = [null, 'editor', 'admin'];

/** Problems with one link as stored. */
function oneLinkErrors(l: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (!LINK_TYPES.some((t) => t.id === l.typeId)) errors.push(`type "${String(l.typeId)}" is not known`);
  for (const end of ['from', 'to'] as const) {
    if (!isRef(l[end])) errors.push(`${end} must be a { boardId, cardId } with a valid board id`);
  }
  if (isRef(l.from) && isRef(l.to) && l.from.boardId === l.to.boardId) errors.push('a link joins two boards');
  if (!STATES.includes(l.state)) errors.push('state must be active, pending or rejected');
  if (!ENDS.includes(l.askedFrom)) errors.push('askedFrom must be "from" or "to"');
  if (!APPROVALS.includes(l.approval)) errors.push('approval must be null, "editor" or "admin"');
  else if (l.approval === null && l.state !== 'active') errors.push('only an active link may have no approval');
  if (l.state === 'pending' || l.approval === null) {
    if (l.decidedBy !== null) errors.push('decidedBy must be null while pending or when no approval was asked');
  } else if (!isStamp(l.decidedBy)) errors.push('decidedBy must be a { by, at } stamp');
  if (!isStamp(l.createdBy)) errors.push('createdBy must be a { by, at } stamp');
  return errors;
}

/**
 * Problems with the links of a canvas doc: a list; ids valid and unique; at most `MAX_LINKS`; every shape. Whether an
 * end's board or card exists is not checked here: that is checked when a link is asked for and approved, never after.
 */
export function linkErrors(doc: Pick<CanvasDoc, 'links'>): string[] {
  const links: unknown = doc.links;
  if (!Array.isArray(links)) return ['canvas links must be a list'];
  const errors: string[] = [];
  if (links.length > MAX_LINKS) errors.push(`a canvas holds at most ${MAX_LINKS} links`);
  const seen = new Set<string>();
  for (const l of links) {
    if (!isObject(l)) {
      errors.push('link must be an object');
      continue;
    }
    const w = `link ${String(l.id)}`;
    if (typeof l.id !== 'string' || !LINK_ID.test(l.id)) errors.push(`${w}: id must match ${LINK_ID}`);
    else if (seen.has(l.id)) errors.push(`${w}: duplicate id`);
    else seen.add(l.id);
    errors.push(...oneLinkErrors(l).map((e) => `${w}: ${e}`));
  }
  return errors;
}

/**
 * The state of a new link, chosen by the server (design, The state of a new link): active at once when the asker may
 * write the other board too, or the other board takes links openly; otherwise it waits at the level that board asks.
 */
export function linkOutcome(
  writesOther: boolean,
  other: IncomingLinks,
): { state: 'active'; approval: null } | { state: 'pending'; approval: 'editor' | 'admin' } {
  if (writesOther || other === 'open') return { state: 'active', approval: null };
  return { state: 'pending', approval: other };
}

/** The end of a link whose board consents: the one that isn't where the person asked. */
export function consentingEnd(link: Pick<CanvasLink, 'askedFrom'>): 'from' | 'to' {
  return link.askedFrom === 'from' ? 'to' : 'from';
}

const cleanRef = (r: unknown): unknown => (isObject(r) ? { boardId: r.boardId, cardId: r.cardId } : r);
const cleanStamp = (s: unknown): unknown => (isObject(s) ? { by: s.by, at: s.at } : s);
const SENT_KEYS = ['state', 'askedFrom', 'approval', 'createdBy', 'decidedBy'] as const;
const RESTORE_MESSAGE = (id: Id) => `a whole link may be sent only by the undo of a removal of link "${id}"`;
const UNCHECKED = "link ends can't be checked here";

/** The stored link of a command's known fields only, so a caller's extra keys never reach the doc or the log. */
function cleanLink(given: Record<string, unknown>, id: Id): CanvasLink {
  const whole = SENT_KEYS.some((k) => given[k] !== undefined);
  const base = { id, typeId: given.typeId, from: cleanRef(given.from), to: cleanRef(given.to) };
  if (!whole) return base as unknown as CanvasLink;
  return {
    ...base,
    state: given.state,
    askedFrom: given.askedFrom,
    approval: given.approval,
    createdBy: cleanStamp(given.createdBy),
    decidedBy: given.decidedBy === null || given.decidedBy === undefined ? null : cleanStamp(given.decidedBy),
  } as unknown as CanvasLink;
}

const inverseRemove = (link: CanvasLink, via: 'from' | 'to'): CanvasCommand => ({
  type: 'link.remove',
  linkId: link.id,
  boardId: link[via].boardId,
});

function applyAdd(
  doc: CanvasDoc,
  cmd: Extract<LinkCommand, { type: 'link.add' }>,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  const given: unknown = cmd.link;
  if (!isObject(given)) throw new CommandError('invalid', 'link must be an object');
  const via: unknown = cmd.via;
  if (via !== 'from' && via !== 'to') throw new CommandError('invalid', 'via must be "from" or "to"');
  const id = given.id === undefined ? ctx.newId() : given.id;
  if (typeof id !== 'string' || !LINK_ID.test(id)) throw new CommandError('invalid', `link id must match ${LINK_ID}`);
  const sent = cleanLink(given, id);
  const whole = SENT_KEYS.some((k) => given[k] !== undefined);
  const resolvedOf = (stored: CanvasLink): { resolved: CanvasCommand; inverse: CanvasCommand } => {
    doc.links.push(stored);
    return {
      resolved: { type: 'link.add', link: structuredClone(stored), via },
      inverse: inverseRemove(stored, via),
    };
  };
  // Replay takes the logged, resolved link as it is; validateCanvasDoc still checks its shape.
  if (ctx.replay) return resolvedOf(sent);

  if (!isRef(sent.from) || !isRef(sent.to))
    throw new CommandError('invalid', 'a link end needs a boardId and a cardId');
  if (sent.from.boardId === sent.to.boardId) {
    throw new CommandError('invalid', 'a link joins two boards: use relation.add on one board');
  }
  let stored: CanvasLink;
  if (whole) {
    // Only the undo of a logged removal brings a link back with its state, and only as it was removed, through the end
    // it left by: `undo` alone is the client's word, and the need comes from `via`.
    const logged = ctx.undo ? ctx.removedLinks?.(id)?.filter((r) => r.via === via && sameValue(r.link, sent)) : [];
    if (!logged?.length) throw new CommandError('invalid', RESTORE_MESSAGE(id));
    stored = putBack(logged, via, ctx);
  } else {
    stored = checkNew(doc, sent, via, ctx);
  }
  if (doc.links.some((l) => l.id === id)) throw new CommandError('conflict', `link "${id}" already exists`);
  // A rejected link is not live: it is always restorable, and never blocks (call 12).
  if (stored.state !== 'rejected') refuseTwin(doc, stored);
  if (doc.links.length >= MAX_LINKS) throw new CommandError('invalid', `a canvas holds at most ${MAX_LINKS} links`);
  return resolvedOf(stored);
}

/** At most one live (active or pending) link per type and ends; rejected ones are not live (calls 11, 12). */
function refuseTwin(doc: CanvasDoc, link: CanvasLink): void {
  const same = (a: CardRef, b: CardRef) => a.boardId === b.boardId && a.cardId === b.cardId;
  const twin = doc.links.find(
    (l) =>
      l.id !== link.id &&
      l.state !== 'rejected' &&
      l.typeId === link.typeId &&
      same(l.from, link.from) &&
      same(l.to, link.to),
  );
  if (twin) throw new CommandError('conflict', `an equal link already exists: "${twin.id}"`);
}

/** Checks a new request against the world and decides its state; the whole link as it will be stored. */
function checkNew(doc: CanvasDoc, sent: CanvasLink, via: 'from' | 'to', ctx: CanvasApplyContext): CanvasLink {
  if (!ctx.linkBoard) throw new CommandError('invalid', UNCHECKED);
  const ends = [sent.from, sent.to].map((end) => {
    const board = ctx.linkBoard?.(end.boardId);
    if (!board) throw new CommandError('not_found', `board "${end.boardId}" is not on canvas "${doc.id}"`);
    if (!board.hasCard(end.cardId)) {
      throw new CommandError('not_found', `card "${end.cardId}" is not on board "${end.boardId}"`);
    }
    return board;
  }) as [LinkBoard, LinkBoard];
  if (!LINK_TYPES.some((t) => t.id === sent.typeId)) {
    throw new CommandError('invalid', `link type "${String(sent.typeId)}" is not known`);
  }
  const [from, to] = ends;
  if (ctx.boardTypes && !crossBoard(ctx.boardTypes, 'link', from.type, to.type)) {
    throw new CommandError('invalid', `a "${from.type}" board can't link to a "${to.type}" board`);
  }
  const other = via === 'from' ? sent.to : sent.from;
  const otherBoard = via === 'from' ? to : from;
  const outcome = linkOutcome(ctx.mayWrite ? ctx.mayWrite(other.boardId) : true, otherBoard.incomingLinks);
  return {
    ...sent,
    ...outcome,
    askedFrom: via,
    createdBy: { by: ctx.actor, at: ctx.now },
    decidedBy: null,
  };
}

/** Whether a logged change was the sender's own: the same signed-in user, or without login the same actor. */
const isOwn = (by: LoggedBy | undefined, ctx: CanvasApplyContext): boolean =>
  by !== undefined && (ctx.principal !== undefined ? by.principal === ctx.principal : sameValue(by.actor, ctx.actor));

/**
 * The link a put-back (the logged undo or redo of a removal, reversal or retyping) stores; `logged` are the log's
 * pairs it equals, all with the same link (issue #37, ruling G8 as changed). The undo or redo of the sender's own step
 * puts the link back as logged. Anyone else's that would leave it active asks the other board again, as `link.add`
 * would for the sender through `via`: when the sender can't write that board and it doesn't take links openly, the
 * link waits at its level, asked by the sender. A board that is gone counts as asking at the editor level. A pending or
 * rejected link always comes back as logged.
 */
function putBack(
  logged: readonly { link: CanvasLink; by?: LoggedBy }[],
  via: 'from' | 'to',
  ctx: CanvasApplyContext,
): CanvasLink {
  const link = structuredClone((logged[0] as { link: CanvasLink }).link);
  if (link.state !== 'active' || logged.some((r) => isOwn(r.by, ctx))) return link;
  const other = link[opposite(via)].boardId;
  const incoming = ctx.linkBoard?.(other)?.incomingLinks ?? 'editor';
  const outcome = linkOutcome(ctx.mayWrite ? ctx.mayWrite(other) : true, incoming);
  if (outcome.state === 'active') return link;
  return { ...link, ...outcome, askedFrom: via, createdBy: { by: ctx.actor, at: ctx.now }, decidedBy: null };
}

const storedLink = (doc: CanvasDoc, linkId: unknown): CanvasLink => {
  const link = doc.links.find((l) => l.id === linkId);
  if (!link) throw new CommandError('not_found', `link "${String(linkId)}" not found`);
  return link;
};

function applyDecide(
  doc: CanvasDoc,
  cmd: Extract<LinkCommand, { type: 'link.decide' }>,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  const link = storedLink(doc, cmd.linkId);
  const state: unknown = cmd.state;
  if (!STATES.includes(state)) throw new CommandError('invalid', 'state must be "active", "rejected" or "pending"');
  if (link.approval === null) {
    throw new CommandError('invalid', `link "${link.id}" was active at once: there is nothing to decide`);
  }
  if (link.state === state) throw new CommandError('conflict', `link "${link.id}" is already ${link.state}`);
  if (state === 'active' && !ctx.replay) {
    if (!ctx.linkBoard) throw new CommandError('invalid', UNCHECKED);
    for (const end of [link.from, link.to]) {
      const board = ctx.linkBoard(end.boardId);
      if (!board) {
        throw new CommandError(
          'invalid',
          `link "${link.id}" can't be approved: board "${end.boardId}" is not on canvas "${doc.id}"`,
        );
      }
      if (!board.hasCard(end.cardId)) {
        throw new CommandError(
          'invalid',
          `link "${link.id}" can't be approved: card "${end.cardId}" is gone from board "${end.boardId}"`,
        );
      }
    }
  }
  if (state !== 'rejected' && !ctx.replay) refuseTwin(doc, link);
  const before = link.state;
  const beforeBy = link.decidedBy;
  link.state = state as LinkState;
  // A replay puts back the logged stamp. A live undo may put back a stamp the log holds for this link, and nothing
  // else: the undo flag and the stamp come from the client.
  const carried =
    cmd.decidedBy !== undefined &&
    isStamp(cmd.decidedBy) &&
    (ctx.replay ||
      (ctx.undo &&
        ctx.decidedStamps?.(link.id).some((k) => k.state === state && sameValue(k.decidedBy, cmd.decidedBy)) === true));
  link.decidedBy = state === 'pending' ? null : carried ? (cmd.decidedBy as Stamp) : { by: ctx.actor, at: ctx.now };
  return {
    // A sent `ends` is never read: the log names the ends the link has.
    resolved: {
      type: 'link.decide',
      linkId: link.id,
      state: link.state,
      ends: { from: structuredClone(link.from), to: structuredClone(link.to) },
      decidedBy: structuredClone(link.decidedBy),
    },
    inverse: { type: 'link.decide', linkId: link.id, state: before, decidedBy: structuredClone(beforeBy) },
  };
}

function applyRemove(
  doc: CanvasDoc,
  cmd: Extract<LinkCommand, { type: 'link.remove' }>,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  const link = storedLink(doc, cmd.linkId);
  const via = link.from.boardId === cmd.boardId ? 'from' : link.to.boardId === cmd.boardId ? 'to' : null;
  if (!via) throw new CommandError('conflict', `link "${link.id}" doesn't touch board "${String(cmd.boardId)}"`);
  doc.links = doc.links.filter((l) => l !== link);
  return {
    resolved: { type: 'link.remove', linkId: link.id, boardId: cmd.boardId },
    inverse: { type: 'link.add', link: structuredClone(link), via },
  };
}

const opposite = (end: 'from' | 'to'): 'from' | 'to' => (end === 'from' ? 'to' : 'from');

type Logged = ReturnType<NonNullable<CanvasApplyContext['reversedLinks']>> | undefined;

interface Rewrite {
  type: 'link.reverse' | 'link.retype';
  /** "reversal" / "retyping": what the put-back message names; `verb` is the past tense the conflict uses. */
  noun: string;
  verb: string;
  /** Whether the inverse asks through the other end (the ends swap), or the same one. */
  swapsEnds: boolean;
  /** The log's pairs for this command type. */
  logged: (ctx: CanvasApplyContext, linkId: Id) => Logged;
  /** The link as it will be sent through `checkNew`; throws for a link that can't change this way. */
  next: (current: CanvasLink) => CanvasLink;
}

/**
 * A change to a stored link under its id (a reversal or a retyping). A new write asks again, as `link.add` would for the
 * changed link through `via` (an end of the link as it will run): the ends must exist, the board types consent, and the
 * state, approval, askedFrom and stamps are worked out anew, so an active link may become pending. A put-back (an undo
 * or redo, carrying `expected` and `link`) must equal a change the log holds, through the same end, and is refused while
 * the link is no longer as it left it.
 */
function applyRewrite(
  doc: CanvasDoc,
  cmd: Extract<LinkCommand, { type: 'link.reverse' | 'link.retype' }>,
  ctx: CanvasApplyContext,
  how: Rewrite,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  const via: unknown = cmd.via;
  if (via !== 'from' && via !== 'to') throw new CommandError('invalid', 'via must be "from" or "to"');
  const putBackMessage = `a ${how.verb} link may be put back only by the undo of its ${how.noun} (link "${String(cmd.linkId)}")`;
  const commit = (index: number, before: CanvasLink, after: CanvasLink) => {
    doc.links[index] = after;
    const step = (v: 'from' | 'to', expected: CanvasLink, link: CanvasLink): CanvasCommand =>
      ({
        type: how.type,
        linkId: after.id,
        via: v,
        expected: structuredClone(expected),
        link: structuredClone(link),
        ...(how.type === 'link.retype' ? { typeId: link.typeId } : {}),
      }) as CanvasCommand;
    return {
      resolved: step(via, before, after),
      inverse: step(how.swapsEnds ? opposite(via) : via, after, before),
    };
  };
  const index = doc.links.findIndex((l) => l.id === cmd.linkId);
  const current = index < 0 ? undefined : doc.links[index];

  if (ctx.replay || cmd.expected !== undefined || cmd.link !== undefined) {
    if (!isObject(cmd.expected) || !isObject(cmd.link)) throw new CommandError('invalid', putBackMessage);
    // Replay takes the logged result as it is; validateCanvasDoc still checks its shape.
    if (ctx.replay) {
      if (!current) throw new CommandError('not_found', `link "${String(cmd.linkId)}" not found`);
      return commit(index, current, cleanLink(cmd.link, current.id));
    }
    // `undo` is the client's word, so the pair must be one the log holds, through the end it names.
    const sent = { expected: cmd.expected, link: cmd.link };
    const logged = ctx.undo
      ? how
          .logged(ctx, cmd.linkId)
          ?.filter((r) => r.via === via && sameValue(r.expected, sent.expected) && sameValue(r.link, sent.link))
      : [];
    if (!logged?.length) throw new CommandError('invalid', putBackMessage);
    if (!current || !sameValue(current, logged[0]?.expected)) {
      throw new CommandError('conflict', `link "${String(cmd.linkId)}" changed since it was ${how.verb}`);
    }
    const after = putBack(logged, via, ctx);
    if (after.state !== 'rejected') refuseTwin(doc, after);
    return commit(index, current, after);
  }

  if (!current) throw new CommandError('not_found', `link "${String(cmd.linkId)}" not found`);
  const after = checkNew(doc, how.next(current), via, ctx);
  refuseTwin(doc, after);
  return commit(index, current, after);
}

const REVERSE: Rewrite = {
  type: 'link.reverse',
  noun: 'reversal',
  verb: 'reversed',
  swapsEnds: true,
  logged: (ctx, id) => ctx.reversedLinks?.(id),
  next: (current) => {
    if (current.state === 'rejected') {
      throw new CommandError('invalid', `link "${current.id}" was rejected: there is nothing to reverse`);
    }
    return { ...current, from: current.to, to: current.from };
  },
};

const retypeOf = (typeId: unknown): Rewrite => ({
  type: 'link.retype',
  noun: 'retyping',
  verb: 'retyped',
  swapsEnds: false,
  logged: (ctx, id) => ctx.retypedLinks?.(id),
  next: (current) => {
    if (current.state === 'rejected') {
      throw new CommandError('invalid', `link "${current.id}" was rejected: there is nothing to retype`);
    }
    if (current.typeId === typeId) {
      throw new CommandError('invalid', `link "${current.id}" already has type "${current.typeId}"`);
    }
    return { ...current, typeId: typeId as Id };
  },
});

/**
 * A move's links in one step: whole links are added and removed, and some change an end. A new write is the server's
 * (`ctx.serverNote`) and each removal must equal the stored link; replay takes the logged entry as it is. No inverse:
 * the way back is `card.moveBack`, planned by the server.
 */
function applyRehome(
  doc: CanvasDoc,
  cmd: Extract<LinkCommand, { type: 'link.rehome' }>,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  const fresh = !ctx.replay;
  if (fresh && !ctx.serverNote) throw new CommandError('invalid', '"link.rehome" is written by the server only');
  if (
    !isObject(cmd.from) ||
    typeof cmd.from.boardId !== 'string' ||
    !Number.isInteger(cmd.from.seq) ||
    !Array.isArray(cmd.add) ||
    !Array.isArray(cmd.remove) ||
    !Array.isArray(cmd.repoint) ||
    !Array.isArray(cmd.retyped)
  ) {
    throw new CommandError('invalid', 'link.rehome needs from, add, remove, repoint and retyped');
  }
  for (const gone of cmd.remove) {
    const at = doc.links.findIndex((l) => l.id === gone.id);
    if (at < 0) {
      if (fresh) throw new CommandError('not_found', `link "${gone.id}" not found`);
      continue;
    }
    if (fresh && !sameValue(doc.links[at], gone)) {
      throw new CommandError('conflict', `link "${gone.id}" changed since the move was planned`);
    }
    doc.links.splice(at, 1);
  }
  for (const to of cmd.repoint) {
    const link = doc.links.find((l) => l.id === to.linkId);
    if (!link) {
      if (fresh) throw new CommandError('not_found', `link "${to.linkId}" not found`);
      continue;
    }
    link.from = { boardId: to.from.boardId, cardId: to.from.cardId };
    link.to = { boardId: to.to.boardId, cardId: to.to.cardId };
  }
  for (const made of cmd.add) {
    if (fresh && doc.links.some((l) => l.id === made.id)) {
      throw new CommandError('conflict', `link "${made.id}" already exists`);
    }
    doc.links.push(structuredClone(made));
  }
  return { resolved: cmd, inverse: null };
}

/** Applies one link command to `doc` (a copy the caller owns). Existence and consent are checked against the context, except on replay. */
export function applyLinkCommand(
  doc: CanvasDoc,
  cmd: LinkCommand,
  ctx: CanvasApplyContext,
): { resolved: CanvasCommand; inverse: CanvasCommand | null } {
  if (!Array.isArray(doc.links)) throw new CommandError('invalid', 'canvas links must be a list');
  switch (cmd.type) {
    case 'link.add':
      return applyAdd(doc, cmd, ctx);
    case 'link.decide':
      return applyDecide(doc, cmd, ctx);
    case 'link.remove':
      return applyRemove(doc, cmd);
    case 'link.rehome':
      return applyRehome(doc, cmd, ctx);
    case 'link.reverse':
      return applyRewrite(doc, cmd, ctx, REVERSE);
    case 'link.retype':
      return applyRewrite(doc, cmd, ctx, retypeOf(cmd.typeId));
  }
}

export type LinkEnd =
  | { kind: 'card'; board: Board; card: Card }
  | { kind: 'card-gone'; boardId: Id; cardId: Id }
  | { kind: 'board-gone'; boardId: Id; cardId: Id };

/** One end of a link as it is now. The one place that decides whether an end exists; never throws. */
export function linkEnd(
  ref: CardRef,
  boardOf: (boardId: Id) => Board | undefined,
  /** Finds a card faster than scanning `board.cards` (the client's cached id maps). */
  cardOf: (board: Board, cardId: Id) => Card | undefined = (b, id) => b.cards.find((c) => c.id === id),
): LinkEnd {
  const board = boardOf(ref.boardId);
  if (!board) return { kind: 'board-gone', boardId: ref.boardId, cardId: ref.cardId };
  const card = cardOf(board, ref.cardId);
  return card ? { kind: 'card', board, card } : { kind: 'card-gone', boardId: ref.boardId, cardId: ref.cardId };
}

export function resolveLink(
  link: CanvasLink,
  boardOf: (boardId: Id) => Board | undefined,
): { from: LinkEnd; to: LinkEnd; dangling: boolean } {
  const from = linkEnd(link.from, boardOf);
  const to = linkEnd(link.to, boardOf);
  return { from, to, dangling: from.kind !== 'card' || to.kind !== 'card' };
}
