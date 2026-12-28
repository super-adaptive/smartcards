/**
 * Linked clones (PR 9): a card of another board of the canvas, shown on this one. The card lives on its owning board; the
 * host board holds only where it sits here (lane, column, position). See the linked clones design.
 */
import type { BoardTypeId } from './boardTypes/api';
import { boardTypeOf, crossBoard } from './boardTypes/registry';
import { canvasOf } from './canvas';
import { type ApplyContext, CommandError, laneOf, type Outcome, zoneOf } from './commands';
import { BOARD_ID } from './ids';
import { isObject, isStamp } from './json';
import { boardLayout, CARD_H, CARD_W, zoneAt } from './layout';
import { type CardRef, type LinkEnd, linkEnd } from './links';
import { placeCard } from './placement';
import type { Board, Card, Command, Id, Stamp } from './types';

export { placedItems } from './layout';

/** A card of another board shown on this board. Lives in `Board.clones`, in the order added. */
export interface Clone {
  /** Unique among this board's cards and clones: a card id on this board. */
  id: Id;
  /** The card it shows: on another board of the same canvas. */
  of: CardRef;
  laneId: Id;
  zoneId: Id | null;
  /** Relative to the lane content area, as a card's. */
  x: number;
  y: number;
  /** The actor and time of its `clone.add`; the server's, never sent by a client. */
  createdBy: Stamp;
}

/** What `clone.add` takes; `createdBy` only ever arrives in a logged (resolved) command. */
export type CloneInput = Pick<Clone, 'of' | 'laneId'> & Partial<Omit<Clone, 'of' | 'laneId'>>;

export const CLONE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_CLONES = 500;

export function clonesOf(board: Pick<Board, 'clones'>): readonly Clone[] {
  return board.clones ?? [];
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isRef = (v: unknown): v is CardRef =>
  isObject(v) && typeof v.cardId === 'string' && v.cardId !== '' && typeof v.boardId === 'string';

/**
 * Problems with the clones of a board as stored. Whether the card a clone shows exists is not checked here: that is
 * checked when a clone is made, never after (a deleted card leaves its clones dangling).
 */
export function cloneErrors(board: Board): string[] {
  const clones: unknown = board.clones;
  if (clones === undefined) return [];
  if (!Array.isArray(clones)) return ['clones must be a list'];
  const errors: string[] = [];
  if (clones.length > MAX_CLONES) errors.push(`a board holds at most ${MAX_CLONES} linked clones`);
  const taken = new Set(board.cards.map((c) => c.id));
  const shown = new Set<string>();
  const laneIds = new Set(board.lanes.map((l) => l.id));
  const zoneIds = new Set(board.zones.map((z) => z.id));
  for (const k of clones as Record<string, unknown>[]) {
    if (!isObject(k)) {
      errors.push('clone must be an object');
      continue;
    }
    const w = `clone ${String(k.id)}`;
    if (typeof k.id !== 'string' || !CLONE_ID.test(k.id)) errors.push(`${w}: id must match ${CLONE_ID}`);
    else if (taken.has(k.id)) errors.push(`duplicate card id "${k.id}"`);
    else taken.add(k.id);
    const of = k.of;
    if (!isRef(of) || !BOARD_ID.test(of.boardId))
      errors.push(`${w}: of must be a { boardId, cardId } with a valid board id`);
    else if (of.boardId === board.id) errors.push(`${w}: of must be a card of another board`);
    else {
      const key = JSON.stringify([of.boardId, of.cardId]);
      if (shown.has(key)) errors.push(`card "${of.cardId}" of board "${of.boardId}" is on this board twice`);
      shown.add(key);
    }
    if (typeof k.laneId !== 'string' || !laneIds.has(k.laneId)) errors.push(`${w}: unknown lane "${String(k.laneId)}"`);
    if (k.zoneId !== null && !(typeof k.zoneId === 'string' && zoneIds.has(k.zoneId))) {
      errors.push(`${w}: unknown zone "${String(k.zoneId)}"`);
    }
    if (!isFiniteNumber(k.x)) errors.push(`${w}: x must be a finite number`);
    if (!isFiniteNumber(k.y)) errors.push(`${w}: y must be a finite number`);
    if (!isStamp(k.createdBy)) errors.push(`${w}: createdBy must be a { by, at } stamp`);
  }
  return errors;
}

/** What `ApplyContext.cloneSource` answers: the card a `clone.add` names, as its board holds it now. */
export type CloneSource = {
  boardType: BoardTypeId;
  card: 'card' | { cloneOf: CardRef } | 'missing';
} | null;

/** The card a clone shows as it is now. The PR 8 resolver: never throws. */
export function cloneEnd(
  clone: Pick<Clone, 'of'>,
  boardOf: (boardId: Id) => Board | undefined,
  cardOf?: (board: Board, cardId: Id) => Card | undefined,
): LinkEnd {
  return linkEnd(clone.of, boardOf, cardOf);
}

/**
 * Why a clone would be cut off by its lane (or, with `edges: 'both'`, by the right edge of the lanes), else null. New
 * clones and moved ones must fit, so every state a move can be undone to fits too.
 */
export function cloneCutOff(board: Board, k: Clone, edges: 'both' | 'bottom' = 'both'): string | null {
  const lane = board.lanes.find((l) => l.id === k.laneId);
  if (lane && k.y + CARD_H > lane.height) {
    return `linked clone "${k.id}" would be cut off by lane "${k.laneId}" (it needs a height of ${k.y + CARD_H})`;
  }
  if (edges === 'both' && k.x + CARD_W > boardLayout(board).contentWidth) {
    return `linked clone "${k.id}" would be cut off by the right edge of the lanes`;
  }
  return null;
}

export type CloneCommand = Extract<Command, { type: `clone.${string}` }>;

const plus = (board: Board, id: Id) => board.cards.some((c) => c.id === id) || clonesOf(board).some((k) => k.id === id);

function cloneOf(board: Board, cloneId: Id): Clone {
  const clone = board.clones?.find((k) => k.id === cloneId);
  if (!clone) throw new CommandError('not_found', `linked clone "${cloneId}" not found`);
  return clone;
}

/** Drops the key again with the last clone, so an undone first clone leaves the board as it was. */
function tidyClones(board: Board) {
  if (board.clones && board.clones.length === 0) delete board.clones;
}

function alreadyShown(board: Board, of: CardRef): void {
  const other = clonesOf(board).find((k) => k.of.boardId === of.boardId && k.of.cardId === of.cardId);
  if (other) {
    throw new CommandError(
      'conflict',
      `card "${of.cardId}" of board "${of.boardId}" is already on this board: "${other.id}"`,
    );
  }
}

/** Applies a clone command to `board` (already a copy). Every command changes one clone. */
export function applyCloneCommand(board: Board, cmd: CloneCommand, ctx: ApplyContext): Outcome {
  switch (cmd.type) {
    case 'clone.add': {
      const input = cmd.clone;
      // New writes (the store gives `boardTypes`) are checked against the source; replay takes the logged clone as it is.
      const fresh = ctx.boardTypes !== undefined;
      if (fresh && input.createdBy !== undefined) {
        throw new CommandError('invalid', "a clone's createdBy is set by the server");
      }
      if (!isRef(input.of)) throw new CommandError('invalid', 'a clone needs of: { boardId, cardId }');
      const of: CardRef = { boardId: input.of.boardId, cardId: input.of.cardId };
      if (of.boardId === board.id) throw new CommandError('invalid', `card "${of.cardId}" is already on this board`);
      if (fresh) {
        if (!ctx.cloneSource) throw new CommandError('invalid', "clone sources can't be checked here");
        const source = ctx.cloneSource(of);
        if (!source) {
          throw new CommandError('not_found', `board "${of.boardId}" is not on canvas "${canvasOf(board)}"`);
        }
        if (source.card === 'missing') {
          throw new CommandError('not_found', `card "${of.cardId}" is not on board "${of.boardId}"`);
        }
        if (source.card !== 'card') {
          const c = source.card.cloneOf;
          throw new CommandError(
            'invalid',
            `card "${of.cardId}" on board "${of.boardId}" is a linked clone of card "${c.cardId}" on board "${c.boardId}": clone that card`,
          );
        }
        const hostType = boardTypeOf(board);
        if (!crossBoard(ctx.boardTypes!, 'clone', source.boardType, hostType)) {
          throw new CommandError(
            'invalid',
            `a "${source.boardType}" board's cards can't be cloned onto a "${hostType}" board`,
          );
        }
      }
      alreadyShown(board, of);
      if (clonesOf(board).length >= MAX_CLONES) {
        throw new CommandError('invalid', `a board holds at most ${MAX_CLONES} linked clones`);
      }
      const id = input.id ?? ctx.newId();
      if (plus(board, id)) throw new CommandError('conflict', `card "${id}" already exists`);
      laneOf(board, input.laneId);
      const zoneId =
        input.zoneId !== undefined
          ? input.zoneId
          : input.x !== undefined
            ? zoneAt(board, input.x)
            : (board.zones[0]?.id ?? null);
      if (zoneId !== null) zoneOf(board, zoneId);
      const placed = input.x === undefined || input.y === undefined ? placeCard(board, input.laneId, zoneId, []) : null;
      const clone: Clone = {
        id,
        of,
        laneId: input.laneId,
        zoneId,
        x: input.x ?? placed!.x,
        y: input.y ?? placed!.y,
        createdBy: structuredClone(input.createdBy ?? { by: ctx.actor, at: ctx.now }),
      };
      if (fresh) {
        const cut = cloneCutOff(board, clone);
        if (cut) throw new CommandError('invalid', cut);
      }
      board.clones = [...clonesOf(board), clone];
      return {
        resolved: { type: 'clone.add', clone: structuredClone(clone) },
        inverse: { type: 'clone.remove', cloneId: id },
        cardIds: [id],
      };
    }

    case 'clone.move': {
      const clone = cloneOf(board, cmd.cloneId);
      laneOf(board, cmd.laneId);
      if (cmd.zoneId !== null) zoneOf(board, cmd.zoneId);
      const was = { laneId: clone.laneId, zoneId: clone.zoneId, x: clone.x, y: clone.y };
      Object.assign(clone, { laneId: cmd.laneId, zoneId: cmd.zoneId, x: cmd.x, y: cmd.y });
      return { resolved: cmd, inverse: { type: 'clone.move', cloneId: clone.id, ...was }, cardIds: [clone.id] };
    }

    case 'clone.remove': {
      const clone = cloneOf(board, cmd.cloneId);
      board.clones = board.clones!.filter((k) => k !== clone);
      tidyClones(board);
      return {
        resolved: cmd,
        inverse: { type: 'clone.restore', clone: structuredClone(clone) },
        cardIds: [clone.id],
      };
    }

    case 'clone.restore': {
      // The exact inverse of a logged removal only (`checkRestore` in the store): it skips the source and consent checks,
      // since it may come back dangling as it left, but keeps the id, cap and one-clone-per-card rules.
      // On a new write only what the store vouches for (the exact logged inverse of a removal) may come back: the undo
      // flag is the client's, so nothing the client carries is trusted. Replay takes the logged restore as it is.
      if (ctx.boardTypes !== undefined && !ctx.verifiedRestore?.(cmd)) {
        throw new CommandError('conflict', 'restore must match a recorded deletion');
      }
      const given = cmd.clone;
      if (!isObject(given) || !isRef(given.of)) throw new CommandError('invalid', 'a clone restore needs a clone');
      // Only the named fields are kept, as `clone.add` builds them.
      const clone: Clone = {
        id: given.id,
        of: { boardId: given.of.boardId, cardId: given.of.cardId },
        laneId: given.laneId,
        zoneId: given.zoneId,
        x: given.x,
        y: given.y,
        createdBy: structuredClone(given.createdBy),
      };
      alreadyShown(board, clone.of);
      if (clonesOf(board).length >= MAX_CLONES) {
        throw new CommandError('invalid', `a board holds at most ${MAX_CLONES} linked clones`);
      }
      if (plus(board, clone.id)) throw new CommandError('conflict', `card "${clone.id}" already exists`);
      board.clones = [...clonesOf(board), clone];
      return {
        resolved: cmd,
        inverse: { type: 'clone.remove', cloneId: clone.id },
        cardIds: [clone.id],
      };
    }

    case 'clone.repoint': {
      // A move's third-board side: each clone now shows the card on its new owner. Replay never refuses.
      const fresh = ctx.boardTypes !== undefined;
      if (fresh && !ctx.serverNote) throw new CommandError('invalid', '"clone.repoint" is written by the server only');
      const f = cmd.from;
      if (
        !isObject(f) ||
        typeof f.boardId !== 'string' ||
        !Number.isInteger(f.seq) ||
        !Array.isArray(cmd.clones) ||
        cmd.clones.some((c) => !isObject(c) || typeof c.cloneId !== 'string' || !isRef(c.of))
      ) {
        throw new CommandError('invalid', 'clone.repoint needs from { boardId, seq } and clones { cloneId, of }');
      }
      for (const { cloneId, of } of cmd.clones) {
        const k = cloneOf(board, cloneId);
        k.of = { boardId: of.boardId, cardId: of.cardId };
      }
      return { resolved: cmd, inverse: null, cardIds: cmd.clones.map((c) => c.cloneId) };
    }

    case 'clone.noted': {
      // The server's reference entry: it changes nothing but the version. A new write is checked; replay never refuses.
      const ids = Array.isArray(cmd.cloneIds) ? cmd.cloneIds : [];
      if (ctx.boardTypes !== undefined) {
        if (!ctx.serverNote) throw new CommandError('invalid', '"clone.noted" is written by the server only');
        const o = cmd.owner;
        if (
          !isObject(o) ||
          typeof o.boardId !== 'string' ||
          !Number.isInteger(o.seq) ||
          typeof o.command !== 'string' ||
          !Array.isArray(cmd.cloneIds) ||
          cmd.cloneIds.some((id) => typeof id !== 'string')
        ) {
          throw new CommandError('invalid', 'clone.noted needs an owner { boardId, seq, command } and cloneIds');
        }
        for (const id of ids) cloneOf(board, id);
      }
      return { resolved: cmd, inverse: null, cardIds: [...ids] };
    }
  }
}
