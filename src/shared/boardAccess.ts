import { CommandError } from './commands';
import { USER_ID } from './ids';
import type { Board, Command, Id } from './types';

/** Who may edit a board: `everyone` who can read it, or only its admins and named editors. */
export type Editing = 'everyone' | 'named';

export interface BoardAccess {
  admins: Id[];
  editors: Id[];
  editing: Editing;
}

/** The most ids one list holds; the board is rewritten whole on each commit. */
export const MAX_ACCESS_PEOPLE = 500;

export const EDITING_VALUES: readonly Editing[] = ['everyone', 'named'];

export type BoardAccessCommand = Extract<
  Command,
  { type: 'board.addAdmin' | 'board.removeAdmin' | 'board.addEditor' | 'board.removeEditor' | 'board.setEditing' }
>;

/** A board's access; a board stored without any has no admins and lets everyone edit. */
export function boardAccessOf(board: Pick<Board, 'access'>): BoardAccess {
  return board.access ?? { admins: [], editors: [], editing: 'everyone' };
}

const byId = (a: Id, b: Id) => (a < b ? -1 : a > b ? 1 : 0);

/** Problems with a stored access value. */
export function boardAccessErrors(board: Pick<Board, 'access'>): string[] {
  const access: unknown = board.access;
  if (access === undefined) return [];
  if (typeof access !== 'object' || access === null || Array.isArray(access)) return ['board access must be an object'];
  const a = access as Record<string, unknown>;
  const errors: string[] = [];
  if (!(EDITING_VALUES as readonly unknown[]).includes(a.editing)) {
    errors.push(`board access editing must be one of ${EDITING_VALUES.join(', ')}`);
  }
  for (const key of ['admins', 'editors'] as const) {
    const list = a[key];
    if (!Array.isArray(list)) {
      errors.push(`board access ${key} must be an array`);
      continue;
    }
    if (list.length > MAX_ACCESS_PEOPLE) errors.push(`a board lists at most ${MAX_ACCESS_PEOPLE} ${key}`);
    for (const id of list) {
      if (typeof id !== 'string' || !USER_ID.test(id)) errors.push(`board access user id "${String(id)}" is not valid`);
    }
    if (new Set(list).size !== list.length) errors.push(`board access ${key} lists a user twice`);
  }
  return errors;
}

function userIdOf(userId: unknown): Id {
  if (typeof userId !== 'string' || !USER_ID.test(userId)) {
    throw new CommandError('invalid', `user id "${String(userId)}" must match ${USER_ID}`);
  }
  return userId;
}

const isDefault = (a: BoardAccess) => a.admins.length === 0 && a.editors.length === 0 && a.editing === 'everyone';

/**
 * Applies one access command to a copy of the board and returns it with the command that undoes it. Throws
 * CommandError('invalid'). Lists stay sorted by id, so an undo restores the board exactly; access that is back to the
 * default is dropped, so an undone first change leaves the key off. Whether the user is an account (and not a viewer)
 * is the store's check.
 */
export function applyBoardAccessCommand(
  board: Board,
  command: BoardAccessCommand,
): { board: Board; inverse: BoardAccessCommand } {
  const next = structuredClone(board);
  const access = structuredClone(boardAccessOf(next));
  let inverse: BoardAccessCommand;

  if (command.type === 'board.setEditing') {
    if (!(EDITING_VALUES as readonly unknown[]).includes(command.editing)) {
      throw new CommandError('invalid', `editing must be one of ${EDITING_VALUES.join(', ')}`);
    }
    inverse = { type: 'board.setEditing', editing: access.editing };
    access.editing = command.editing;
  } else {
    const userId = userIdOf(command.userId);
    const isAdmin = command.type === 'board.addAdmin' || command.type === 'board.removeAdmin';
    const key = isAdmin ? 'admins' : 'editors';
    const noun = isAdmin ? 'board admin' : 'named editor';
    const list = access[key];
    if (command.type === 'board.addAdmin' || command.type === 'board.addEditor') {
      if (list.includes(userId)) throw new CommandError('invalid', `"${userId}" is already a ${noun}`);
      if (list.length >= MAX_ACCESS_PEOPLE) {
        throw new CommandError('invalid', `a board lists at most ${MAX_ACCESS_PEOPLE} ${key}`);
      }
      list.push(userId);
      list.sort(byId);
      inverse = { type: isAdmin ? 'board.removeAdmin' : 'board.removeEditor', userId };
    } else {
      if (!list.includes(userId)) throw new CommandError('invalid', `"${userId}" is not a ${noun}`);
      if (isAdmin && list.length === 1) throw new CommandError('invalid', 'a board keeps at least one board admin');
      access[key] = list.filter((id) => id !== userId);
      inverse = { type: isAdmin ? 'board.addAdmin' : 'board.addEditor', userId };
    }
  }

  if (isDefault(access)) delete next.access;
  else next.access = access;
  return { board: next, inverse };
}

export type CanvasAdminCommand = { type: 'canvas.addAdmin' | 'canvas.removeAdmin'; userId: Id };

/** Problems with the admin list of a canvas doc. */
export function canvasAdminErrors(doc: { admins: Id[] }): string[] {
  const list: unknown = doc.admins;
  if (!Array.isArray(list)) return ['canvas admins must be an array'];
  const errors: string[] = [];
  if (list.length > MAX_ACCESS_PEOPLE) errors.push(`a canvas lists at most ${MAX_ACCESS_PEOPLE} admins`);
  for (const id of list) {
    if (typeof id !== 'string' || !USER_ID.test(id)) errors.push(`canvas admin id "${String(id)}" is not valid`);
  }
  if (new Set(list).size !== list.length) errors.push('canvas admins lists a user twice');
  return errors;
}

/** Applies one canvas admin command to the copy of the doc it is given (as `applyAccessCommand` does). */
export function applyCanvasAdminCommand<C extends CanvasAdminCommand, D extends { admins: Id[] }>(
  doc: D,
  cmd: C,
): { resolved: C; inverse: CanvasAdminCommand } {
  const userId = userIdOf(cmd.userId);
  if (cmd.type === 'canvas.addAdmin') {
    if (doc.admins.includes(userId)) throw new CommandError('invalid', `"${userId}" is already a canvas admin`);
    if (doc.admins.length >= MAX_ACCESS_PEOPLE) {
      throw new CommandError('invalid', `a canvas lists at most ${MAX_ACCESS_PEOPLE} admins`);
    }
    doc.admins = [...doc.admins, userId].sort(byId);
    return { resolved: cmd, inverse: { type: 'canvas.removeAdmin', userId } };
  }
  if (!doc.admins.includes(userId)) throw new CommandError('invalid', `"${userId}" is not a canvas admin`);
  if (doc.admins.length === 1) throw new CommandError('invalid', 'a canvas keeps at least one canvas admin');
  doc.admins = doc.admins.filter((id) => id !== userId);
  return { resolved: cmd, inverse: { type: 'canvas.addAdmin', userId } };
}
