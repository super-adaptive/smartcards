import { type Edge, MarkerType } from '@xyflow/react';
import { cardOf } from '../../shared/cardIndex';
import type { ChainMarks } from '../../shared/chain';
import { sameValue } from '../../shared/json';
import {
  type CanvasLink,
  type CardRef,
  consentingEnd,
  LINK_TYPES,
  linkEnd,
  type linkOutcome,
} from '../../shared/links';
import type { Board, Id, RelationTypeDef } from '../../shared/types';
import { labelFractions } from './EdgeLabel';
import { nodeId } from './nodeIds';

export type LinkEdgeData = {
  link: CanvasLink;
  type: RelationTypeDef;
  pending: boolean;
  dimmed: boolean;
  /** Where on the line its label sits (0..1), apart from the labels of lines between the same two cards. */
  labelAt?: number;
};
export type LinkFlowEdge = Edge<LinkEdgeData, 'link'>;

export const linkEdgeId = (linkId: Id): string => `link:${linkId}`;
export function parseLinkEdgeId(id: string): Id | null {
  return id.startsWith('link:') && id.length > 5 ? id.slice(5) : null;
}

/** What the client knows of a board: loaded, listed but still loading (never "gone", F19), or not on the canvas. */
export type ClientLinkBoard = Board | 'loading' | undefined;
export type LinkBoardOf = (boardId: Id) => ClientLinkBoard;

/** How the canvas currently looks to links; `typeHidden` reads the effective (focused-only) filter of a board (F32). */
export interface LinkLook {
  hidden(ref: CardRef): boolean;
  dimmed(ref: CardRef): boolean;
  typeHidden(boardId: Id, typeId: Id): boolean;
  chain: Pick<ChainMarks, 'cards'> | null;
}

export { cardOf };

type End = 'card' | 'card-gone' | 'board-gone' | 'loading';
function endOf(ref: CardRef, boardOf: LinkBoardOf): End {
  const board = boardOf(ref.boardId);
  if (board === 'loading') return 'loading';
  return linkEnd(ref, () => board, cardOf).kind;
}

/** A link with an end gone (its card deleted or its board off the canvas); an end still loading is not gone (F19). */
export function linkDangling(link: CanvasLink, boardOf: LinkBoardOf): boolean {
  const gone = (end: End) => end === 'card-gone' || end === 'board-gone';
  return gone(endOf(link.from, boardOf)) || gone(endOf(link.to, boardOf));
}

const typeById = new Map(LINK_TYPES.map((t) => [t.id, t]));

/** A link that draws, with its type and whether it is dimmed. */
export interface Drawable {
  link: CanvasLink;
  type: RelationTypeDef;
  dimmed: boolean;
}

/** The links that draw: not rejected, both ends cards, neither end nor the type hidden. Worked out once per render. */
export function drawableLinks(links: readonly CanvasLink[], boardOf: LinkBoardOf, look: LinkLook): Drawable[] {
  const out: Drawable[] = [];
  for (const link of links) {
    if (link.state === 'rejected') continue;
    const type = typeById.get(link.typeId);
    if (!type) continue;
    if (endOf(link.from, boardOf) !== 'card' || endOf(link.to, boardOf) !== 'card') continue;
    if (look.hidden(link.from) || look.hidden(link.to)) continue;
    if (look.typeHidden(link.from.boardId, link.typeId) || look.typeHidden(link.to.boardId, link.typeId)) continue;
    const chain = look.chain;
    const inChain = (r: CardRef) => chain?.cards.get(r.boardId)?.has(r.cardId) === true;
    const dimmed =
      look.dimmed(link.from) || look.dimmed(link.to) || (chain !== null && !(inChain(link.from) && inChain(link.to)));
    out.push({ link, type, dimmed });
  }
  return out;
}

/**
 * The React Flow edges of the links. An edge object is kept when its link (by value: the canvas doc is cloned on every
 * change, F15), `pending` and `dimmed` are unchanged, so a board edit elsewhere never redraws it.
 */
export function linkEdges(
  drawables: readonly Drawable[],
  previous?: ReadonlyMap<Id, LinkFlowEdge>,
): { edges: LinkFlowEdge[]; byId: Map<Id, LinkFlowEdge> } {
  const edges: LinkFlowEdge[] = [];
  const byId = new Map<Id, LinkFlowEdge>();
  const labelAt = labelFractions(
    drawables.map(({ link }) => ({
      id: link.id,
      from: `${link.from.boardId}/${link.from.cardId}`,
      to: `${link.to.boardId}/${link.to.cardId}`,
    })),
  );
  for (const { link, type, dimmed } of drawables) {
    const pending = link.state === 'pending';
    const old = previous?.get(link.id);
    const at = labelAt.get(link.id);
    const edge =
      old?.data &&
      old.data.pending === pending &&
      old.data.dimmed === dimmed &&
      old.data.labelAt === at &&
      sameValue(old.data.link, link)
        ? old
        : ({
            id: linkEdgeId(link.id),
            type: 'link',
            source: nodeId(link.from.boardId, link.from.cardId),
            target: nodeId(link.to.boardId, link.to.cardId),
            zIndex: 1,
            markerEnd: { type: MarkerType.ArrowClosed, color: type.color },
            data: { link, type, pending, dimmed, labelAt: at },
          } satisfies LinkFlowEdge);
    edges.push(edge);
    byId.set(link.id, edge);
  }
  return { edges, byId };
}

/** A link as the Far layer strokes it. */
export interface FarLink {
  from: CardRef;
  to: CardRef;
  pending: boolean;
  color: string;
  /** Outside the focused chain, or with an end dimmed: drawn faint. */
  dimmed: boolean;
}

/** The links the Far layer strokes, with their state and their type's colour. */
export function farLinks(drawables: readonly Drawable[]): FarLink[] {
  return drawables.map(({ link, type, dimmed }) => ({
    from: link.from,
    to: link.to,
    pending: link.state === 'pending',
    color: type.color,
    dimmed,
  }));
}

/** Why a link end is gone: its card was deleted, or its board is not on this canvas. */
export type DanglingReason = 'card' | 'board';
const sameReasons = (a: ReadonlyMap<Id, DanglingReason>, b: ReadonlyMap<Id, DanglingReason>) =>
  a.size === b.size && [...a].every(([id, reason]) => b.get(id) === reason);

/**
 * Per board, the cards whose link has one end gone, with why: the live ends of dangling links that aren't rejected. A
 * board still loading is not gone (F19). With `previous`, a board's map and the whole map keep their identity while
 * equal (F20).
 */
export function danglingCards(
  links: readonly CanvasLink[],
  boardOf: LinkBoardOf,
  previous?: ReadonlyMap<Id, ReadonlyMap<Id, DanglingReason>>,
): Map<Id, Map<Id, DanglingReason>> {
  const fresh = new Map<Id, Map<Id, DanglingReason>>();
  for (const link of links) {
    if (link.state === 'rejected') continue;
    const from = endOf(link.from, boardOf);
    const to = endOf(link.to, boardOf);
    if (from === 'loading' || to === 'loading') continue;
    if (from === 'card' && to === 'card') continue;
    for (const [end, ref, other] of [
      [from, link.from, to],
      [to, link.to, from],
    ] as const) {
      if (end !== 'card') continue;
      const marks = fresh.get(ref.boardId) ?? new Map<Id, DanglingReason>();
      fresh.set(ref.boardId, marks);
      // A card dangling for both reasons keeps 'board', the stronger one, whatever the order of the links.
      if (other === 'board-gone' || !marks.has(ref.cardId))
        marks.set(ref.cardId, other === 'board-gone' ? 'board' : 'card');
    }
  }
  if (!previous) return fresh;
  let same = previous.size === fresh.size;
  for (const [boardId, marks] of fresh) {
    const old = previous.get(boardId);
    if (old && sameReasons(old, marks)) fresh.set(boardId, old as Map<Id, DanglingReason>);
    else same = false;
  }
  return same ? (previous as Map<Id, Map<Id, DanglingReason>>) : fresh;
}

const newestFirst = (a: CanvasLink, b: CanvasLink) =>
  a.createdBy.at < b.createdBy.at ? 1 : a.createdBy.at > b.createdBy.at ? -1 : 0;

/** A board's request list: links waiting on it, and links it asked that wait or were rejected. */
export function linkRequests(links: readonly CanvasLink[], boardId: Id): { asked: CanvasLink[]; sent: CanvasLink[] } {
  const asked: CanvasLink[] = [];
  const sent: CanvasLink[] = [];
  for (const l of links) {
    if (l.state === 'pending' && l[consentingEnd(l)].boardId === boardId) asked.push(l);
    if (l.state !== 'active' && l[l.askedFrom].boardId === boardId) sent.push(l);
  }
  return { asked: asked.sort(newestFirst), sent: sent.sort(newestFirst) };
}

export function outcomeText(outcome: ReturnType<typeof linkOutcome>, otherBoardTitle: string): string | null {
  if (outcome.state === 'active') return null;
  return `Waits for an ${outcome.approval === 'admin' ? 'ADMIN' : 'EDITOR'} of ${otherBoardTitle}`;
}

export function stateText(link: Pick<CanvasLink, 'state'>, boardTitle: string, personName: string): string {
  if (link.state === 'active') return 'Active';
  if (link.state === 'pending') return `Waiting for ${boardTitle}`;
  return `Rejected by ${personName}`;
}
