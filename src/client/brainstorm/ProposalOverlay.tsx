import { memo, useContext, useMemo } from 'react';
import type { Board } from '../../shared/types';
import { useBoardAccess } from '../canvas/roles';
import { proposalViews, stickyCount } from './brainstorm';
import { ProposalContext } from './ProposalContext';
import './Brainstorm.css';

/**
 * A brainstorm board's pending proposals: a dashed outline around the stickies each would gather, and the proposal
 * card above them ("Proposed by <actor> · N stickies"). Drawn inside the board's frame in lane coordinates, so an
 * off-screen board's proposals are culled with it. The outline takes no pointer events (stickies under it stay
 * draggable); only the card does. A click selects a proposal (Enter accepts it, Esc rejects it, Tab walks them); a board
 * admin also gets Accept and Reject buttons and a menu, which do the same at once, with no dialog.
 */
export const ProposalOverlay = memo(function ProposalOverlay({
  board,
  headerWidth,
}: {
  board: Board;
  headerWidth: number;
}) {
  // Built once per change of the proposals or of who the names come from, not per card.
  const { brainstorm, people, agents } = board;
  const { canManageBoard } = useBoardAccess(board.id);
  const actions = useContext(ProposalContext);
  const selectedId = actions.selected?.boardId === board.id ? actions.selected.proposalId : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: proposalViews reads exactly these parts of the board
  const views = useMemo(() => proposalViews(board), [brainstorm, people, agents]);
  if (views.length === 0) return null;
  return (
    <>
      {views.map((v) => (
        <div
          key={v.id}
          className="proposal-outline"
          data-testid={`proposal-outline-${v.id}`}
          style={{
            left: headerWidth + v.rect.x,
            top: v.rect.y,
            width: v.rect.w,
            height: v.rect.h,
            pointerEvents: 'none',
          }}
        >
          {/* biome-ignore lint/a11y/useSemanticElements: the card holds Accept and Reject buttons, which a <button> cannot */}
          <div
            className={`proposal-card nodrag nopan${v.id === selectedId ? ' selected' : ''}`}
            role="button"
            tabIndex={0}
            aria-pressed={v.id === selectedId}
            onKeyDown={(e) => {
              if (e.key === ' ' && e.target === e.currentTarget) {
                e.preventDefault();
                actions.select(board.id, v.id);
              }
            }}
            onClick={() => actions.select(board.id, v.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              actions.select(board.id, v.id);
              actions.menu(e, board.id, v.id);
            }}
            data-testid={`proposal-${v.id}`}
            title={v.description || v.title}
            style={{
              left: v.card.x - v.rect.x,
              top: v.card.y - v.rect.y,
              width: v.card.w,
              height: v.card.h,
              pointerEvents: 'auto',
            }}
          >
            <div className="proposal-title">{v.title}</div>
            <div className="proposal-by">{`Proposed by ${v.by} · ${stickyCount(v.count)}`}</div>
            {canManageBoard && (
              <div className="proposal-buttons">
                <button
                  type="button"
                  data-testid={`proposal-accept-${v.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.accept(board.id, v.id);
                  }}
                >
                  Accept
                </button>
                <button
                  type="button"
                  data-testid={`proposal-reject-${v.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    actions.reject(board.id, v.id);
                  }}
                >
                  Reject
                </button>
              </div>
            )}
          </div>
        </div>
      ))}
    </>
  );
});
