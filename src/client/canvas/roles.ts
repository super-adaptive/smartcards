import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountKind } from '../../shared/accounts';
import { BRAINSTORM_TYPE, boardTypeOf } from '../../shared/boardTypes/registry';
import { DEFAULT_POLICIES, type Policies } from '../../shared/org';
import { can } from '../../shared/permissions';
import { allows, type BoardRole, type CanvasRole } from '../../shared/roles';
import type { Board, Id } from '../../shared/types';
import { ApiError, fetchMe, onRoleDenied } from '../api';
import { useSession } from '../session';

/** Your role on the open canvas and on each of its boards, from `/api/me?canvas=`, with what the organisation lets members do. */
export interface Roles {
  roles: ReadonlyMap<Id, BoardRole>;
  canvas: CanvasRole | null;
  orgAdmin: boolean;
  /** Your emergency override while one is on (it makes you board admin and canvas admin everywhere). */
  override: { id: Id; until: string } | null;
  policies: Policies;
  /** The signed-in account's kind; a `viewer` account never writes, even its own stickies. Absent reads as a member. */
  kind?: AccountKind;
}

/**
 * The roles of the open canvas; null only where no canvas provides them (a component on its own), which reads as full
 * access. A new value only when some role changed, so a canvas change that changes none renders no card again.
 */
export const RolesContext = createContext<Roles | null>(null);

export interface BoardAccess {
  role: BoardRole | null;
  canWrite: boolean;
  canManageBoard: boolean;
  /** Decides pending links that ask a board admin's approval. */
  canApproveLinks: boolean;
  /**
   * A board viewer who is a member account on a brainstorm board: the server lets them add stickies and change only
   * their own (ruling R6), so the client keeps N and the drag for those. False everywhere else.
   */
  canWriteOwn: boolean;
}

const accessOf = (role: BoardRole | null): BoardAccess => ({
  role,
  canWrite: can(role, 'write'),
  canManageBoard: can(role, 'manageBoard'),
  canApproveLinks: can(role, 'approveLink'),
  canWriteOwn: false,
});
// One object per role, so what a component gets back can be compared, or be a dependency.
const BY_ROLE = new Map<BoardRole | null, BoardAccess>(
  ([null, 'viewer', 'editor', 'admin'] as const).map((r) => [r, accessOf(r)]),
);
const NO_CANVAS: BoardAccess = {
  role: null,
  canWrite: true,
  canManageBoard: true,
  canApproveLinks: true,
  canWriteOwn: false,
};
const VIEWER_OWN: BoardAccess = { ...accessOf('viewer'), canWriteOwn: true };

/**
 * What your role allows on one board: no roles at all (no canvas around) everything; a board the roles don't know yet,
 * nothing. Given the board, a viewer's member account on a brainstorm board may also write its own stickies.
 */
export function boardAccess(roles: Roles | null, boardId: Id, board?: Pick<Board, 'type'>): BoardAccess {
  if (!roles) return NO_CANVAS;
  const role = roles.roles.get(boardId) ?? null;
  if (role === 'viewer' && board && boardTypeOf(board) === BRAINSTORM_TYPE && roles.kind !== 'viewer')
    return VIEWER_OWN;
  return BY_ROLE.get(role) as BoardAccess;
}

export const useBoardAccess = (boardId: Id, board?: Pick<Board, 'type'>): BoardAccess =>
  boardAccess(useContext(RolesContext), boardId, board);

/** Whether you are a canvas admin of the open canvas (with no roles around, as everywhere: yes). */
export const managesCanvas = (roles: Roles | null): boolean => !roles || roles.canvas === 'admin';

/**
 * Whether you may move a board's frame on the open canvas (`arrangeBoard`): its board admin or a canvas admin, as the
 * server allows `canvas.placeBoard`.
 */
export const arrangesBoard = (roles: Roles | null, boardId: Id): boolean =>
  boardAccess(roles, boardId).canManageBoard || managesCanvas(roles);

/** Whether you may make a board on the open canvas: a canvas admin always, a member while the policy lets members. */
export const mayCreateBoard = (role: CanvasRole | null | undefined, policies: Policies): boolean =>
  role === 'admin' || (role === 'member' && policies.createBoard === 'members');

/** Whether you may make a canvas: a member account, an organisation admin always, anyone while the policy says members. */
export const mayCreateCanvas = (user: { orgAdmin: boolean; kind: 'member' | 'viewer' }, policies: Policies): boolean =>
  allows({ orgAdmin: user.orgAdmin, account: user.kind }, 'createCanvas', policies);

export const createsBoard = (roles: Roles | null): boolean => !roles || mayCreateBoard(roles.canvas, roles.policies);

/** What your role allows on the open canvas itself (areas, the admins dialog, a new board). */
export function useCanvasAccess(): { canManageCanvas: boolean; canCreateBoard: boolean } {
  const roles = useContext(RolesContext);
  const canManageCanvas = managesCanvas(roles);
  const canCreateBoard = createsBoard(roles);
  return useMemo(() => ({ canManageCanvas, canCreateBoard }), [canManageCanvas, canCreateBoard]);
}

const EMPTY: ReadonlyMap<Id, BoardRole> = new Map();

function mapOf(record: Record<Id, BoardRole | null> | undefined): ReadonlyMap<Id, BoardRole> {
  const out = new Map<Id, BoardRole>();
  for (const [id, role] of Object.entries(record ?? {})) if (role) out.set(id, role);
  return out;
}

const sameMap = (a: ReadonlyMap<Id, BoardRole>, b: ReadonlyMap<Id, BoardRole>) =>
  a.size === b.size && [...a].every(([id, role]) => b.get(id) === role);

const samePolicies = (a: Policies, b: Policies) => a.createBoard === b.createBoard && a.createCanvas === b.createCanvas;

const same = (a: Roles, b: Roles) =>
  a.orgAdmin === b.orgAdmin &&
  a.canvas === b.canvas &&
  a.override?.id === b.override?.id &&
  a.kind === b.kind &&
  samePolicies(a.policies, b.policies) &&
  sameMap(a.roles, b.roles);

/** What `useRoles` gives: the roles, whether the first read is over, and why the roles are unknown, while they are. */
export interface RolesState {
  value: Roles | null;
  ready: boolean;
  /** Set while a read failed and is being retried; the last known roles (or none) stay meanwhile. */
  error: string | null;
}

const RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

/**
 * Reads the roles of a canvas at open, whenever `accessVersion` moves (a canvas change, an owner change, an `access`
 * message: see `useCanvas`) and after any 403 for the role. `ready` once the first answer is in, or the first read
 * failed. A failed read keeps the last known roles, says so in `error` and is tried again, from 1 s doubling to 30 s,
 * or sooner on the next trigger. A 404 is the canvas being gone (the canvas's own load and socket say so), not
 * retried. A changed organisation admin flag also refreshes the session.
 */
export function useRoles(canvasId: Id, accessVersion: number): RolesState {
  const { session, refresh } = useSession();
  const orgAdmin = session.user.orgAdmin;
  const sessionFlag = useRef(orgAdmin);
  sessionFlag.current = orgAdmin;
  // Switching the override on or off (the session is read again then) changes every role: read them again.
  const overrideId = session.override?.id ?? null;
  const sessionOverride = useRef(overrideId);
  sessionOverride.current = overrideId;
  const [state, setState] = useState<RolesState>(() => ({
    value: { roles: EMPTY, canvas: null, orgAdmin, override: null, policies: DEFAULT_POLICIES },
    ready: false,
    error: null,
  }));
  const [denied, setDenied] = useState(0);
  useEffect(() => onRoleDenied(() => setDenied((n) => n + 1)), []);
  const [retry, setRetry] = useState(0);
  const failures = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `accessVersion`, `denied`, `retry` and `overrideId` say when to read again
  useEffect(() => {
    // The latest read wins: an answer to an earlier one may come later, and be older.
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetchMe(canvasId)
      .then((me) => {
        if (!current) return;
        failures.current = 0;
        const next: Roles = {
          roles: mapOf(me.roles),
          canvas: me.canvas?.role ?? null,
          orgAdmin: me.user.orgAdmin,
          override: me.override ?? null,
          policies: me.policies ?? DEFAULT_POLICIES,
          kind: me.user.kind,
        };
        setState((was) =>
          was.ready && !was.error && was.value && same(was.value, next)
            ? was
            : { value: was.value && same(was.value, next) ? was.value : next, ready: true, error: null },
        );
        if (me.user.orgAdmin !== sessionFlag.current || (me.override?.id ?? null) !== sessionOverride.current) {
          void refresh();
        }
      })
      .catch((e: Error) => {
        if (!current) return;
        if (e instanceof ApiError && e.status === 404) {
          setState((was) => (was.ready ? was : { ...was, ready: true }));
          return;
        }
        const error = `Your roles on this canvas could not be read (${e.message}): retrying.`;
        setState((was) => (was.ready && was.error === error ? was : { ...was, ready: true, error }));
        const delay = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** failures.current);
        failures.current++;
        timer = setTimeout(() => setRetry((n) => n + 1), delay);
      });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [canvasId, accessVersion, denied, retry, refresh, overrideId]);
  return state;
}
