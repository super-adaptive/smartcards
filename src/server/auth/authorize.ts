import { isOrgAdmin, type User } from '../../shared/accounts';
import type { BoardType } from '../../shared/boardTypes/api';
import { boardTypeOf } from '../../shared/boardTypes/registry';
import { type CanvasCommand, type CanvasDoc, canvasOf } from '../../shared/canvas';
import { CommandError } from '../../shared/commands';
import { DEFAULT_POLICIES, type Policies } from '../../shared/org';
import { boardCommandNeeds, canvasCommandNeeds, type Need, ROLE_DENIED } from '../../shared/permissions';
import {
  type AccountLevel,
  type Action,
  accountLevel,
  allows,
  type BoardRole,
  boardRole,
  type CanvasRole,
  canvasRole,
} from '../../shared/roles';
import type { Actor, Board, Command, Id } from '../../shared/types';
import type { BoardStore } from '../store';
import type { Principal } from './oidc';

/** What a request is about: a canvas, and on it maybe one board. */
export type Scope = { canvasId: Id; boardId?: Id };

/**
 * A user's roles on a scope: on its canvas (null: no role, a missing or deleted canvas, or a disabled account) and, for
 * a board scope, on the board (null: no role, or the board isn't on that canvas); `orgAdmin` is the account's flag.
 */
export interface ScopeRoles {
  board?: BoardRole | null;
  canvas: CanvasRole | null;
  orgAdmin: boolean;
}

/** The one guard (design, The guard): every route, tool and socket handler asks it, and every write is asked twice. */
export interface Authorize {
  /** The user's roles on the scope, from memory, with the override as it is now. */
  roleOn(user: User, scope: Scope): ScopeRoles;
  /** Whether the user may take the action on the scope; no role may do nothing. */
  may(user: User, scope: Scope, action: Action): boolean;
  /** No role is `not_found`, too low a role `forbidden`. */
  authorize(principal: Principal, scope: Scope, action: Action): void;
  /**
   * Every need of the board command, against the board as it is now; in the board's queue turn, through `loginWrite`.
   * `other` is the other board the server found for it (a move's undo: the move's target). `actor` is who the command
   * is on record as: without it, or for anyone but the user themselves, the own-sticky rule never applies.
   */
  boardCommand(user: User, board: Board, command: Command, other?: Id, actor?: Actor): void;
  /**
   * The board's type when its own-sticky rule (`BoardType.viewerWrites`, brainstorm call 7) lets this command through
   * at `read`: the actor is the user as a person, a member account, a board `viewer`, and every card it touches theirs.
   * Undefined otherwise, and the command needs its normal action. Pass it to `boardCommandNeeds`.
   */
  viewerWriteType(user: User, board: Board, command: Command, actor?: Actor): BoardType | undefined;
  /** Every need of the canvas command, against this doc; in the canvas's queue turn, through `loginCanvasWrite`. */
  canvasCommand(user: User, doc: CanvasDoc, command: CanvasCommand): void;
  /** Every need of a command whose own board or canvas is `own`, each asked on the scope it names, before it is queued. */
  authorizeNeeds(principal: Principal, own: Scope, needs: Need[]): void;
  /** Creating a canvas, which is on no canvas yet: an organisation admin's, or a member's under the `members` policy. */
  authorizeNewCanvas(principal: Principal): void;
  /** Which canvases the principal may read. */
  readableCanvases(principal: Principal): (canvasId: Id) => boolean;
}

/**
 * Too low a role: `forbidden` with `ROLE_DENIED`, as REST answers it, carrying the need that wasn't met (its board
 * named, never `'board'`) and the canvas it was asked on, so MCP can say which role it takes (`deniedMessage`), even
 * when refused in the queue turn.
 */
export class RoleDenied extends CommandError {
  constructor(
    public need: Need,
    public canvasId?: Id,
    /** The account level of whom it refused, so MCP can tell a viewer account why (Ruling T4-b). */
    public account?: AccountLevel,
  ) {
    super('forbidden', ROLE_DENIED);
  }
}

const canvasMissing = (canvasId: Id) => new CommandError('not_found', `canvas "${canvasId}" not found`);
const boardMissing = (boardId: Id) => new CommandError('not_found', `board "${boardId}" not found`);

/** The need of an action on a scope: on its board, else the canvas. */
function needOn(scope: Scope, action: Action): Need {
  return scope.boardId !== undefined ? { action, on: { boardId: scope.boardId } } : { action, on: 'canvas' };
}

/** The scope a need is about, given the command's own: its board, its canvas, or a board it names. */
function scopeOfNeed(need: Need, own: Scope): Scope {
  const { on } = need;
  if (on === 'board') return own;
  if (on === 'canvas') return { canvasId: own.canvasId };
  return { canvasId: own.canvasId, boardId: on.boardId };
}

export function createAuthorize(store: BoardStore): Authorize {
  const policies = (): Policies => store.org?.policies() ?? DEFAULT_POLICIES;
  /**
   * Read on every check, never through the organisation queue (R10), so an override that ended counts at once. The same
   * answer the log stamp reads (`store.overrideOf`, Ruling F-c); the flag is checked too, against a stale account record.
   */
  const overriding = (user: User) => isOrgAdmin(user) && store.overrideOf(user.id) !== undefined;

  /**
   * The role on a canvas, from the live doc through a getter (no queue, so board turns may ask). A deleted canvas is
   * gone except for its canvas admins, who may bring it back; a missing one grants nothing.
   */
  const canvasRoleOf = (user: User, canvasId: Id): CanvasRole | null => {
    const doc = store.canvases.roleCanvas(canvasId);
    if (!doc) return null;
    const role = canvasRole(user, doc, overriding(user));
    if (doc.deleted) return role === 'admin' ? role : null;
    return role;
  };

  /** The role on a board of this canvas; none when the canvas grants none, or the board is missing or elsewhere. */
  const boardRoleOf = (user: User, canvas: CanvasRole | null, canvasId: Id, boardId: Id): BoardRole | null => {
    if (canvas === null) return null;
    const meta = store.boardMeta(boardId);
    if (!meta || meta.canvasId !== canvasId) return null;
    return boardRole(user, meta, overriding(user));
  };

  const roleOn = (user: User, scope: Scope): ScopeRoles => {
    const canvas = canvasRoleOf(user, scope.canvasId);
    const roles: ScopeRoles = { canvas, orgAdmin: isOrgAdmin(user) };
    if (scope.boardId !== undefined) roles.board = boardRoleOf(user, canvas, scope.canvasId, scope.boardId);
    return roles;
  };

  /** Too low a role is refused; no role where the need is answers as the missing board or canvas would. */
  const demand = (user: User, roles: ScopeRoles, need: Need, canvasId: Id, missing: () => CommandError) => {
    const where = need.on === 'canvas' ? roles.canvas : roles.board;
    if (where === null || where === undefined) throw missing();
    if (!allows({ ...roles, account: accountLevel(user) }, need.action, policies())) {
      throw new RoleDenied(need, canvasId, accountLevel(user));
    }
  };

  const viewerWriteType = (user: User, board: Board, command: Command, actor?: Actor): BoardType | undefined => {
    const type = store.boardTypes.get(boardTypeOf(board));
    const rule = type?.viewerWrites;
    // Agents never get it: a token acts with its owner's role, but on record as an agent.
    if (!rule || actor?.kind !== 'person' || actor.personId !== user.id) return undefined;
    // Viewer-kind accounts change nothing (spec §13); editors and up need no relaxation.
    if (accountLevel(user) !== 'member' || canvasRoleOf(user, canvasOf(board)) === null) return undefined;
    if (boardRole(user, board, overriding(user)) !== 'viewer') return undefined;
    // The board's log as held, only when it is the log of this very board version (an undo is matched against it, R15).
    const held = store.peek(board.id);
    const changes = held && held.board.version === board.version ? held.changes : undefined;
    try {
      return rule.mayWrite(board, command, user.id, changes) ? type : undefined;
    } catch {
      return undefined;
    }
  };

  const authorize = (principal: Principal, scope: Scope, action: Action) => {
    const missing = () => (scope.boardId !== undefined ? boardMissing(scope.boardId) : canvasMissing(scope.canvasId));
    demand(principal.user, roleOn(principal.user, scope), needOn(scope, action), scope.canvasId, missing);
  };

  return {
    roleOn,
    authorize,

    may(user, scope, action) {
      const roles = roleOn(user, scope);
      const where = scope.boardId !== undefined ? roles.board : roles.canvas;
      return (
        where !== null && where !== undefined && allows({ ...roles, account: accountLevel(user) }, action, policies())
      );
    },

    authorizeNeeds(principal, own, needs) {
      for (const need of needs) authorize(principal, scopeOfNeed(need, own), need.action);
    },

    authorizeNewCanvas(principal) {
      const { user } = principal;
      if (!allows({ orgAdmin: isOrgAdmin(user), account: accountLevel(user) }, 'createCanvas', policies())) {
        throw new RoleDenied({ action: 'createCanvas', on: 'canvas' }, undefined, accountLevel(user));
      }
    },

    viewerWriteType,

    boardCommand(user, board, command, other, actor) {
      const canvasId = canvasOf(board);
      const canvas = canvasRoleOf(user, canvasId);
      // Its own board as the turn holds it, not as memory had it when the request was first checked.
      const own: ScopeRoles = {
        canvas,
        orgAdmin: isOrgAdmin(user),
        board: canvas === null ? null : boardRole(user, board, overriding(user)),
      };
      // A board command is about its board, so no role answers as a missing board, whatever the need is on.
      // The own-sticky rule asks only `read` on the board, and only when it holds; otherwise the need is `write`.
      const type = viewerWriteType(user, board, command, actor);
      // The board's own type, always: a send off a brainstorm board is its admin's (`leavesCloneOnMove`, call 6), and
      // so is a change to one of its themes (`adminWrites`, R14), judged against the board as the turn holds it.
      const boardType = store.boardTypes.get(boardTypeOf(board));
      for (const need of boardCommandNeeds(command, other ?? board.storyMap?.mainBoardId, type, boardType, board)) {
        const { on } = need;
        const named: Need = on === 'board' ? { ...need, on: { boardId: board.id } } : need;
        const roles =
          typeof on === 'object' && on.boardId !== board.id ? roleOn(user, { canvasId, boardId: on.boardId }) : own;
        demand(user, roles, named, canvasId, () => boardMissing(board.id));
      }
    },

    canvasCommand(user, doc, command) {
      const canvas = canvasRoleOf(user, doc.id);
      if (canvas === null) throw canvasMissing(doc.id);
      // A board-scope view whose board left the canvas is the canvas admin's (`viewScopeNeed`).
      const onCanvas = (boardId: Id) => store.boardMeta(boardId)?.canvasId === doc.id;
      // A decision is judged by the link as this doc holds it, not as it was when the request was first checked: a link
      // may have been removed and asked again under its id meanwhile, at another level.
      const linkOf = (linkId: Id) => doc.links.find((l) => l.id === linkId);
      for (const need of canvasCommandNeeds(command, onCanvas, linkOf)) {
        const { on } = need;
        const scope: Scope = typeof on === 'object' ? { canvasId: doc.id, boardId: on.boardId } : { canvasId: doc.id };
        const missing = () => (typeof on === 'object' ? boardMissing(on.boardId) : canvasMissing(doc.id));
        demand(user, roleOn(user, scope), need, doc.id, missing);
      }
    },

    readableCanvases(principal) {
      return (canvasId) => canvasRoleOf(principal.user, canvasId) !== null;
    },
  };
}
