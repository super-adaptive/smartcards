import type { BoardType } from './boardTypes/api';
import type { CanvasCommand } from './canvas';
import { moveStepOf } from './cardMove';
import { isObject } from './json';
import { type CanvasLink, consentingEnd } from './links';
import { DEFAULT_POLICIES } from './org';
import { type AccountLevel, type Action, allows, type BoardRole, type Need } from './roles';
import { LINKED_COMMANDS } from './storyMap';
import type { Board, Command, Id } from './types';

export type { Action, Need };

/** The message of the 403 for a role that may not do this; the client words it as a role change. */
export const ROLE_DENIED = 'your role does not allow this';

/**
 * Whether a board role meets an action on its own board, for the client's controls: `read`, `write`, `manageBoard` and
 * `approveLink`. Canvas and organisation actions need `allows`, with the canvas role and the policies.
 */
export function can(role: BoardRole | null, action: Action): boolean {
  return allows({ board: role, orgAdmin: false, account: role === null ? null : 'member' }, action, DEFAULT_POLICIES);
}

/**
 * The action each board command needs on its own board. A record over every command type, so a new type without a line
 * here is a type error. `config.update` and `batch` are refined by `boardCommandAction` from their content.
 */
export const BOARD_COMMAND_ACTIONS: Readonly<Record<Command['type'], Action>> = {
  'card.create': 'write',
  'card.update': 'write',
  'card.setStatus': 'write',
  'card.toggleDone': 'write',
  'card.move': 'write',
  'card.delete': 'write',
  'card.setExternal': 'write',
  'card.syncMarks': 'write',
  'card.restore': 'write',
  'note.add': 'write',
  'note.remove': 'write',
  'note.restore': 'write',
  'relation.add': 'write',
  'relation.remove': 'write',
  'relation.reverse': 'write',
  'relation.retype': 'write',
  'lane.create': 'write',
  'lane.update': 'write',
  'lane.growUp': 'write',
  'lane.reorder': 'write',
  'lane.delete': 'write',
  'valueCard.add': 'write',
  'valueCard.update': 'write',
  'valueCard.setAchieved': 'write',
  'valueCard.remove': 'write',
  'zone.add': 'write',
  'zone.update': 'write',
  'zone.move': 'write',
  'zone.remove': 'write',
  'widget.add': 'write',
  'widget.update': 'write',
  'widget.move': 'write',
  'widget.remove': 'write',
  'clone.add': 'write',
  'clone.move': 'write',
  'clone.remove': 'write',
  'clone.restore': 'write',
  // The server's reference entry: no principal may send it, and `applyCommand` refuses it without the store's marker.
  'clone.noted': 'serverOnly',
  // A release's main board side and its undo: the server writes them beside the story map's entry, never a principal.
  'card.arrive': 'serverOnly',
  'card.depart': 'serverOnly',
  // A move to another board: write on the source here, and on the target (see `boardCommandNeeds`).
  'card.moveToBoard': 'write',
  'card.moveBack': 'write',
  // A move's third-board side: the server only.
  'clone.repoint': 'serverOnly',
  'storyMap.add': 'write',
  'storyMap.place': 'write',
  'storyMap.setSlice': 'write',
  'storyMap.addColumn': 'write',
  'storyMap.removeColumn': 'write',
  'storyMap.release': 'write',
  'storyMap.unrelease': 'write',
  // A brainstorm board (design section 5): editors propose and withdraw; the facilitator decides. restoreProposal is the
  // inverse of a withdraw (editor) and of a reject (facilitator), so it takes the lower need.
  'brainstorm.propose': 'write',
  'brainstorm.withdraw': 'write',
  'brainstorm.reject': 'manageBoard',
  'brainstorm.restoreProposal': 'write',
  'brainstorm.prune': 'write',
  'brainstorm.accept': 'manageBoard',
  'brainstorm.unaccept': 'manageBoard',
  'brainstorm.breakOpen': 'manageBoard',
  'brainstorm.regather': 'manageBoard',
  'brainstorm.archive': 'manageBoard',
  'brainstorm.restore': 'manageBoard',
  'config.update': 'manageBoard',
  batch: 'write',
  'checkIn.start': 'write',
  'checkIn.end': 'write',
  'board.addAdmin': 'manageBoard',
  'board.removeAdmin': 'manageBoard',
  'board.addEditor': 'manageBoard',
  'board.removeEditor': 'manageBoard',
  'board.setEditing': 'manageBoard',
  // The group migration's last step on a board, written by the server alone (`migrateGroups`).
  'board.retireLegacy': 'serverOnly',
  // Deleting a board and bringing it back: its board admin or a canvas admin, as placing it is (delete-board design).
  'board.delete': 'arrangeBoard',
  'board.restore': 'arrangeBoard',
};

/** One command's action, not looking into a batch; a type the table doesn't know (a client can send anything) fails closed. */
function singleAction(command: unknown): Action {
  if (!isObject(command)) return 'manageCanvas';
  const { type } = command;
  // Own keys only: `constructor` or `toString` would otherwise resolve to an inherited function.
  if (typeof type !== 'string' || !Object.hasOwn(BOARD_COMMAND_ACTIONS, type)) return 'manageCanvas';
  // Lane and column widths are meeting work (design call 5); every other settings key is the board admin's.
  if (type === 'config.update') {
    const { patch } = command;
    return isObject(patch) && Object.keys(patch).every((k) => k === 'layout') ? 'write' : 'manageBoard';
  }
  return BOARD_COMMAND_ACTIONS[type as Command['type']];
}

/**
 * The action a board command needs on its own board. A batch needs its strongest step (`write` < `manageBoard`); a step
 * that is neither, a nested batch or an unknown command included, fails closed. An empty or malformed batch is `write`,
 * and `applyCommand` refuses it.
 */
export function boardCommandAction(command: Command): Action {
  const own = singleAction(command);
  if (own !== 'write' || command.type !== 'batch') return own;
  const steps: unknown = (command as { commands?: unknown }).commands;
  if (!Array.isArray(steps)) return 'write';
  let action: Action = 'write';
  for (const step of steps) {
    const needed = isObject(step) && step.type === 'batch' ? 'manageCanvas' : singleAction(step);
    if (needed === 'serverOnly') return 'serverOnly';
    if (needed === 'manageBoard') action = 'manageBoard';
    else if (needed !== 'write') return 'manageCanvas';
  }
  return action;
}

/**
 * Whether the command is one a board type lets its viewers write (`BoardType.viewerWrites`): one of its commands, or a
 * non-empty batch of them; a nested batch or anything malformed is not.
 */
function viewerWritable(command: Command, type: Pick<BoardType, 'viewerWrites'> | undefined): boolean {
  const named = type?.viewerWrites?.commands;
  if (!named) return false;
  const one = (c: unknown) =>
    isObject(c) && typeof c.type === 'string' && c.type !== 'batch' && named.includes(c.type as Command['type']);
  if (command.type !== 'batch') return one(command);
  const steps: unknown = (command as { commands?: unknown }).commands;
  return Array.isArray(steps) && steps.length > 0 && steps.every(one);
}

/**
 * Every need of a board command: its action on the board (`manageCanvas` on the canvas when it fails closed) and, for a story map's release, its undo and `storyMap.addColumn`, `write` on the main
 * board (`mainBoardId`, when the caller knows it). For a move's undo, `mainBoardId` is the move's target, which the
 * server reads from the logged move. With `type`, a command its `viewerWrites` names needs only `read` on the board:
 * the guard passes the type only once its own-sticky rule holds (`authorize.boardCommand`). `boardType` is the board's
 * own type, always, whatever the rule: a move off a type that leaves clones (a send) needs `manageBoard` there too, and
 * so does a write its `adminWrites` names on `board` (a brainstorm theme's edit, move or deletion, R14).
 */
export function boardCommandNeeds(
  command: Command,
  mainBoardId?: Id,
  type?: Pick<BoardType, 'viewerWrites'>,
  boardType?: Pick<BoardType, 'leavesCloneOnMove' | 'adminWrites'>,
  board?: Board,
): Need[] {
  const own = boardCommandAction(command);
  // The own-sticky rule: only `read` on the board, the rest is the guard's (`mayWrite`, asked in `boardCommand`).
  const action = own === 'write' && viewerWritable(command, type) ? 'read' : own;
  // Failing closed is the canvas admin's, on the canvas, as in the canvas table.
  const needs: Need[] = [{ action, on: action === 'manageCanvas' ? 'canvas' : 'board' }];
  if (board && boardType?.adminWrites?.(board, command)) needs.push({ action: 'manageBoard', on: 'board' });
  if (mainBoardId !== undefined && LINKED_COMMANDS.includes(command.type)) {
    needs.push({ action: 'write', on: { boardId: mainBoardId } });
  }
  // A move needs write on the other board too: the command's `to`, and for the undo the target the server passes. The
  // settle pass may wrap either in a batch (`moveStepOf`), which needs the same.
  const step = moveStepOf(command);
  if (step) {
    // A send (a move off a type that leaves clones, the brainstorm board's) is the facilitator's: board admin (call 6).
    if (boardType?.leavesCloneOnMove) needs.push({ action: 'manageBoard', on: 'board' });
    const other = step.type === 'card.moveToBoard' ? step.to : mainBoardId;
    needs.push(typeof other === 'string' ? { action: 'write', on: { boardId: other } } : manageCanvas());
  }
  return needs;
}

/**
 * What each canvas command needs, and on what: the canvas, or the board its `boardId` names; a view command's need
 * follows the view's scope (`viewScopeNeed`), a link command's the link (`linkNeed`). A record over every canvas command
 * type; a type it doesn't list needs `manageCanvas` on the canvas.
 */
export const CANVAS_COMMAND_NEEDS: Readonly<
  Record<CanvasCommand['type'], { action: Action; on: 'canvas' | 'boardId' } | { on: 'viewScope' | 'link' }>
> = {
  'canvas.update': { action: 'manageCanvas', on: 'canvas' },
  'canvas.delete': { action: 'manageCanvas', on: 'canvas' },
  'canvas.restore': { action: 'manageCanvas', on: 'canvas' },
  // The board's admin or a canvas admin; an area named in the placement is part of the drop (design call 6).
  'canvas.placeBoard': { action: 'arrangeBoard', on: 'boardId' },
  'canvas.unplaceBoard': { action: 'arrangeBoard', on: 'boardId' },
  'area.add': { action: 'manageCanvas', on: 'canvas' },
  'area.update': { action: 'manageCanvas', on: 'canvas' },
  'area.move': { action: 'manageCanvas', on: 'canvas' },
  'area.resize': { action: 'manageCanvas', on: 'canvas' },
  'area.remove': { action: 'manageCanvas', on: 'canvas' },
  'canvas.addAdmin': { action: 'manageCanvas', on: 'canvas' },
  'canvas.removeAdmin': { action: 'manageCanvas', on: 'canvas' },
  // The group migration's last step on a canvas, written by the server alone (`migrateGroups`).
  'canvas.retireLegacy': { action: 'serverOnly', on: 'canvas' },
  // The scope the command names; the apply refuses one that differs from the stored view's (views design call 2).
  'view.add': { on: 'viewScope' },
  'view.update': { on: 'viewScope' },
  'view.remove': { on: 'viewScope' },
  // Worked out by `linkNeed`: the via end, the end named, or the stored link's own approval level.
  'link.add': { on: 'link' },
  'link.decide': { on: 'link' },
  'link.remove': { on: 'link' },
  'link.reverse': { on: 'link' },
  'link.retype': { on: 'link' },
  // A move's links: written by the server alone, beside the boards' entries.
  'link.rehome': { action: 'serverOnly', on: 'canvas' },
};

const manageCanvas = (): Need => ({ action: 'manageCanvas', on: 'canvas' });
const failClosed = (): Need[] => [manageCanvas()];

/**
 * What editing a shared view of this scope needs: a board's `manageBoard`, and `manageCanvas` for an area, the canvas
 * or a scope that is missing, malformed or of an unknown kind (the retired cluster scope among them). With `onCanvas`, a board
 * scope whose board isn't on the canvas needs `manageCanvas` too, so a canvas admin can still remove such a view.
 */
export function viewScopeNeed(scope: unknown, onCanvas?: (boardId: Id) => boolean): Need {
  if (!isObject(scope)) return manageCanvas();
  if (scope.kind === 'board' && typeof scope.boardId === 'string') {
    return onCanvas && !onCanvas(scope.boardId)
      ? manageCanvas()
      : { action: 'manageBoard', on: { boardId: scope.boardId } };
  }
  return manageCanvas();
}

/**
 * What a link command needs (links design, Who may do what): `write` on the board of the end it acts for (`link.add`'s
 * `via`, `link.remove`'s `boardId`, `link.reverse`'s `via` of the reversed link, read from `linkOf`), and for
 * `link.decide` what the stored link asked for: `write` on the consenting board at the editor level, `approveLink` (its
 * board admin) at the admin level, `read` when there is nothing to decide (the apply refuses it). The level is read from
 * `linkOf`, never from the command; without `linkOf` a decision, and anything malformed, needs `manageCanvas`. With
 * `onCanvas`, a board that isn't on the canvas needs `manageCanvas` too, so a canvas admin can still clean up after a
 * board that left.
 */
export function linkNeed(
  command: unknown,
  linkOf?: (linkId: Id) => CanvasLink | undefined,
  onCanvas?: (boardId: Id) => boolean,
): Need {
  if (!isObject(command)) return manageCanvas();
  const on = (action: Action, boardId: unknown): Need =>
    typeof boardId !== 'string' || (onCanvas && !onCanvas(boardId)) ? manageCanvas() : { action, on: { boardId } };
  if (command.type === 'link.add') {
    const { via, link } = command;
    if ((via !== 'from' && via !== 'to') || !isObject(link)) return manageCanvas();
    const end = link[via];
    return on('write', isObject(end) ? end.boardId : undefined);
  }
  if (command.type === 'link.remove') {
    return typeof command.linkId === 'string' ? on('write', command.boardId) : manageCanvas();
  }
  if (command.type === 'link.reverse') {
    const { via } = command;
    if (!linkOf || typeof command.linkId !== 'string' || (via !== 'from' && via !== 'to')) return manageCanvas();
    const stored = linkOf(command.linkId);
    // Nothing to reverse: the apply answers that it isn't there, or that it changed since.
    if (!stored) return { action: 'read', on: 'canvas' };
    // Every reversal swaps the ends: the board at `via` of the result is the other end of the link as it is.
    const end = stored[via === 'from' ? 'to' : 'from'];
    return on('write', isObject(end) ? end.boardId : undefined);
  }
  if (command.type === 'link.decide') {
    if (!linkOf || typeof command.linkId !== 'string') return manageCanvas();
    const stored = linkOf(command.linkId);
    if (!stored || stored.approval === null) return { action: 'read', on: 'canvas' };
    const end = stored[consentingEnd(stored)];
    const boardId = isObject(end) ? end.boardId : undefined;
    // Only the two known levels name an action; anything else a stored link might hold fails closed.
    if (stored.approval === 'editor') return on('write', boardId);
    if (stored.approval === 'admin') return on('approveLink', boardId);
    return manageCanvas();
  }
  if (command.type === 'link.retype') {
    const { via } = command;
    if (!linkOf || typeof command.linkId !== 'string' || (via !== 'from' && via !== 'to')) return manageCanvas();
    const stored = linkOf(command.linkId);
    if (!stored) return { action: 'read', on: 'canvas' };
    // The ends stay: the board at `via` is the link's own end.
    const end = stored[via];
    return on('write', isObject(end) ? end.boardId : undefined);
  }
  return manageCanvas();
}

/**
 * Every need of a canvas command; `onCanvas` (whether a board is on this canvas) refines view scopes, see
 * `viewScopeNeed`; `linkOf` (the stored link of an id) refines link decisions, see `linkNeed`.
 */
export function canvasCommandNeeds(
  command: CanvasCommand,
  onCanvas?: (boardId: Id) => boolean,
  linkOf?: (linkId: Id) => CanvasLink | undefined,
): Need[] {
  const record: unknown = command;
  if (!isObject(record) || typeof record.type !== 'string' || !Object.hasOwn(CANVAS_COMMAND_NEEDS, record.type)) {
    return failClosed();
  }
  const line = CANVAS_COMMAND_NEEDS[record.type as CanvasCommand['type']];
  if (line.on === 'link') return [linkNeed(record, linkOf, onCanvas)];
  if (line.on === 'viewScope') {
    const scope = record.type === 'view.add' ? (isObject(record.view) ? record.view.scope : undefined) : record.scope;
    return [viewScopeNeed(scope, onCanvas)];
  }
  if (!('action' in line)) return failClosed();
  const { action, on } = line;
  if (on === 'canvas') return [{ action, on }];
  const id = record[on];
  if (typeof id !== 'string') return failClosed();
  return [{ action, on: { boardId: id } }];
}

/**
 * The MCP refusal for a need that wasn't met, naming the role it takes: a board's admin, or its named editors for a
 * write, a canvas's admin, or an organisation admin. `ids` names the board or canvas a need on `'board'` or `'canvas'`
 * is about. A viewer-kind account (`account: 'viewer'`) holds no role that would help, so it is told why instead, in
 * the action's own sentence (Ruling T4-b).
 */
export function deniedMessage(need: Need, ids: { boardId?: Id; canvasId?: Id }, account?: AccountLevel): string {
  const { action, on } = need;
  const boardId = on === 'board' ? (ids.boardId ?? '') : on === 'canvas' ? '' : on.boardId;
  const canvasId = ids.canvasId ?? '';
  if (account === 'viewer' && action !== 'serverOnly') {
    const why = 'viewer accounts change nothing';
    if (action === 'createBoard') return `you can't create boards: ${why}`;
    if (action === 'createCanvas') return `you can't create canvases: ${why}`;
    if (action === 'manageOrg') return `you can't manage the organisation: ${why}`;
    if (on === 'canvas') return `you can't manage canvas "${canvasId}": ${why}`;
    if (action === 'write' || action === 'read') return `you can read board "${boardId}" but not change it: ${why}`;
    return `you can't manage board "${boardId}": ${why}`;
  }
  if (action === 'createCanvas' || action === 'manageOrg' || action === 'serverOnly') {
    return 'that needs an organisation admin';
  }
  if (on === 'canvas') return `that needs a canvas admin of "${canvasId}"`;
  if (action === 'write' || action === 'read') {
    return `you can read board "${boardId}" but not change it: it is restricted to named editors`;
  }
  return `that needs a board admin of "${boardId}"`;
}
