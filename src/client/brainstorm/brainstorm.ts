import { authorLabel } from '../../shared/authors';
import { brainstormOf, proposalRect } from '../../shared/brainstorm';
import { CARD_H, CARD_W, type Rect } from '../../shared/layout';
import type { Board, Id } from '../../shared/types';

export interface ProposalView {
  id: Id;
  title: string;
  description: string;
  /** The dashed outline: the card and every spot its stickies gathered to (board coordinates within the lane). */
  rect: Rect;
  /** The proposal card itself. */
  card: Rect;
  count: number;
  /** Who proposed it, as a name. */
  by: string;
}

/** What a brainstorm board draws for its pending proposals; none on any other board. Pure: the server decides. */
export function proposalViews(board: Board): ProposalView[] {
  const state = brainstormOf(board);
  if (!state) return [];
  return state.proposals.map((p) => ({
    id: p.id,
    title: p.title,
    description: p.description,
    rect: proposalRect(board, p),
    card: { x: p.at.x, y: p.at.y, w: CARD_W, h: CARD_H },
    count: p.cardIds.length,
    by: authorLabel(board, p.createdBy.by),
  }));
}

/** "1 sticky" or "N stickies". */
export const stickyCount = (n: number): string => `${n} ${n === 1 ? 'sticky' : 'stickies'}`;

/**
 * The pending proposals in the order Tab walks them: nearest the view's centre first. `points` are the proposal
 * cards' centres in canvas coordinates; ties keep the order they came in.
 */
export function proposalOrder(points: { id: Id; x: number; y: number }[], centre: { x: number; y: number }): Id[] {
  const dist = (p: { x: number; y: number }) => (p.x - centre.x) ** 2 + (p.y - centre.y) ** 2;
  return points
    .map((p, i) => ({ id: p.id, d: dist(p), i }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((p) => p.id);
}

/**
 * Where Tab (`dir` 1) or ⇧Tab (-1) goes from `current` in `order`, wrapping round. With nothing selected Tab takes the
 * nearest and ⇧Tab the farthest; a `current` no longer pending counts as nothing selected.
 */
export function stepProposal(order: Id[], current: Id | null, dir: 1 | -1): Id | null {
  if (order.length === 0) return null;
  const at = current === null ? -1 : order.indexOf(current);
  if (at < 0) return dir === 1 ? (order[0] ?? null) : (order[order.length - 1] ?? null);
  return order[(at + dir + order.length) % order.length] ?? null;
}

/**
 * Whether Enter and Esc act on the selected proposal: it is selected, you may manage the board, and nothing else owns
 * the key (the shortcut legend and the drop choice close on Esc first; a pop-up or modal owns the keyboard).
 */
export function proposalKeysLive(a: {
  selected: boolean;
  canManage: boolean;
  legendOpen: boolean;
  dropOpen: boolean;
  busy: boolean;
}): boolean {
  return a.selected && a.canManage && !a.legendOpen && !a.dropOpen && !a.busy;
}

/** Whether Tab walks the proposals: one is selected, or the canvas pane itself has the focus (never the page or toolbar). */
export function tabWalksProposals(selected: boolean, active: Element | null): boolean {
  return selected || !!active?.closest('.react-flow__pane, .react-flow__renderer');
}
