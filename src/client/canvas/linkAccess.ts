import type { CanvasLink } from '../../shared/links';
import { can, linkNeed, type Need } from '../../shared/permissions';
import type { Id } from '../../shared/types';
import { boardAccess, managesCanvas, type Roles } from './roles';

/** Whether the viewer's role meets a need; with login off (no roles) everything is allowed. */
export function meets(roles: Roles | null, need: Need): boolean {
  if (!roles) return true;
  if (typeof need.on === 'object' && 'boardId' in need.on) {
    return can(boardAccess(roles, need.on.boardId).role, need.action);
  }
  return managesCanvas(roles);
}

/** Whether the viewer may decide a waiting link, and when not, the role that may. */
export function decideAccess(
  roles: Roles | null,
  link: CanvasLink,
): { allowed: true } | { allowed: false; needs: string } {
  const need = linkNeed({ type: 'link.decide', linkId: link.id }, () => link);
  if (meets(roles, need)) return { allowed: true };
  return { allowed: false, needs: link.approval === 'admin' ? 'ADMIN' : 'EDITOR' };
}

/**
 * The end a link may be removed through: the board the viewer is looking at when they may write it, else the other
 * end when they may write that, else null (a link removal needs `write` on the end it goes through).
 */
export function removeVia(roles: Roles | null, link: CanvasLink, prefer?: Id): Id | null {
  const ends = [link.from.boardId, link.to.boardId];
  if (prefer && ends.includes(prefer)) ends.sort((a) => (a === prefer ? -1 : 1));
  return ends.find((boardId) => meets(roles, linkNeed({ type: 'link.remove', linkId: link.id, boardId }))) ?? null;
}

/**
 * The `via` for reversing a link from this board's end, when the viewer may write that board, else null: reversed,
 * the board's end swaps, so `via` names the other letter of the link as it is now.
 */
export function reverseVia(roles: Roles | null, link: CanvasLink, boardId: Id): 'from' | 'to' | null {
  const at = link.from.boardId === boardId ? 'from' : link.to.boardId === boardId ? 'to' : null;
  if (at === null) return null;
  const via = at === 'from' ? 'to' : 'from';
  return meets(
    roles,
    linkNeed({ type: 'link.reverse', linkId: link.id, via }, () => link),
  )
    ? via
    : null;
}

/**
 * The `via` for retyping a link: an end whose board the viewer may write (the ends stay, so the board at `via` is the
 * link's own). When both qualify, the end the link was asked from (`askedFrom`); null when neither does.
 */
export function retypeVia(roles: Roles | null, link: CanvasLink): 'from' | 'to' | null {
  const may = (via: 'from' | 'to') =>
    meets(
      roles,
      linkNeed({ type: 'link.retype', linkId: link.id, typeId: link.typeId, via }, () => link),
    );
  const other = link.askedFrom === 'from' ? 'to' : 'from';
  return may(link.askedFrom) ? link.askedFrom : may(other) ? other : null;
}
