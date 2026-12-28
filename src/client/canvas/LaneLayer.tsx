import { useReactFlowStoreApi } from '@xyflow/react';
import { memo, useContext } from 'react';
import { brainstormOf } from '../../shared/brainstorm';
import { isLaneClosed } from '../../shared/derive';
import { boardLayout, CARD_H, CARD_W, GAP, laneTops } from '../../shared/layout';
import { slotY } from '../../shared/storyMap';
import type { Actor, Board, BoardLayout, Command, Id } from '../../shared/types';
import { ProposalOverlay } from '../brainstorm/ProposalOverlay';
import { CelebrationContext } from '../effects/useCelebrations';
import { SliceLine } from '../storyMap/SliceLine';
import { SlotTargetContext } from './boardContexts';
import { ColumnHeaders } from './ColumnHeaders';
import { LaneHeader, LaneResizeHandle, LayoutResizeHandle } from './LaneHeader';
import { useBoardAccess } from './roles';

export interface LaneLayerProps {
  board: Board;
  /** Lanes drawn collapsed (closed, not celebrating, not unfolded by this viewer). */
  collapsed: ReadonlySet<Id>;
  /** Closed lanes this viewer unfolded; `onToggleFold` folds or unfolds a closed lane. */
  unfolded: ReadonlySet<Id>;
  onToggleFold: (laneId: Id) => void;
  me: Actor;
  send: (command: Command, onError?: () => void) => void;
  /** Layout being dragged (the canvas moves the cards with it); null shows the board's own layout. */
  preview: BoardLayout | null;
  onPreview: (layout: BoardLayout | null) => void;
  /** The lane a check-in walk stands in: it is outlined. */
  focusLaneId?: Id | null;
}

/**
 * Lane bands, columns (tints, separators, header row) and the lane header column, in board coordinates behind the
 * cards. Drawn inside the board's frame node, so an off-screen board's lanes are culled with it. Memoised: the frame
 * renders again when the zoom level changes, which changes nothing here.
 */
export const LaneLayer = memo(function LaneLayer({
  board,
  collapsed,
  unfolded,
  onToggleFold,
  me,
  send,
  preview,
  onPreview,
  focusLaneId = null,
}: LaneLayerProps) {
  const store = useReactFlowStoreApi().viewportStore;
  const { canWrite } = useBoardAccess(board.id);
  // A release writes both boards: the main board's editors only.
  const canRelease = useBoardAccess(board.storyMap?.mainBoardId ?? board.id).canWrite && canWrite;
  const getZoom = () => store.getState().transform[2];
  const shown = preview ?? boardLayout(board);
  const { headerWidth, contentWidth } = shown;
  const { closingLaneIds } = useContext(CelebrationContext);
  const slotTarget = useContext(SlotTargetContext);
  const targetZone = slotTarget?.boardId === board.id ? board.zones.find((z) => z.id === slotTarget.zoneId) : undefined;
  const brainstorm = brainstormOf(board) !== null;
  const tops = laneTops(board, collapsed);
  const width = headerWidth + contentWidth;
  const total = [...tops.values()].reduce((sum, t) => sum + t.height, 0);
  return (
    <div className="lane-layer" style={{ width }}>
      {board.lanes.map((lane, i) => {
        const t = tops.get(lane.id);
        if (!t) return null;
        const closed = collapsed.has(lane.id);
        // A closed lane (past its celebration) folds and unfolds from its title.
        const foldable = isLaneClosed(lane) && !closingLaneIds.has(lane.id);
        return (
          <div
            key={lane.id}
            className={`lane ${i % 2 ? 'odd' : 'even'}${closed ? ' closed' : foldable ? ' unfolded' : ''}${
              lane.id === focusLaneId ? ' checkin-lane' : ''
            }`}
            data-testid={`lane-${lane.id}`}
            style={{ top: t.top, height: t.height, width }}
          >
            {!brainstorm && (
              <LaneHeader
                board={board}
                lane={lane}
                closed={closed}
                fold={foldable ? { expanded: unfolded.has(lane.id), onToggle: () => onToggleFold(lane.id) } : undefined}
                tops={tops}
                me={me}
                send={send}
                getZoom={getZoom}
                headerWidth={headerWidth}
              />
            )}
            {brainstorm && i === 0 && <ProposalOverlay board={board} headerWidth={headerWidth} />}
            {board.storyMap && i === 0 && (
              <SliceLine
                board={board}
                canRelease={canRelease}
                canSlice={canWrite}
                getZoom={getZoom}
                onSlice={(slice) => send({ type: 'storyMap.setSlice', slice })}
                onRelease={() => send({ type: 'storyMap.release' })}
              />
            )}
            {board.storyMap && i === 0 && slotTarget && targetZone && (
              <div
                className="story-slot-target"
                data-testid="story-slot-target"
                style={{
                  left: headerWidth + targetZone.x + GAP,
                  top: slotY(slotTarget.slot),
                  width: CARD_W,
                  height: CARD_H,
                  pointerEvents: 'none',
                }}
              />
            )}
            {canWrite && !closed && <LaneResizeHandle board={board} lane={lane} send={send} getZoom={getZoom} />}
            {canWrite && (
              <>
                {!brainstorm && (
                  <LayoutResizeHandle
                    board={board}
                    edge="header"
                    send={send}
                    onPreview={onPreview}
                    getZoom={getZoom}
                    shown={shown}
                  />
                )}
                <LayoutResizeHandle
                  board={board}
                  edge="content"
                  send={send}
                  onPreview={onPreview}
                  getZoom={getZoom}
                  shown={shown}
                />
              </>
            )}
          </div>
        );
      })}
      {preview && <div className="layout-resize-guide" style={{ left: headerWidth, height: total }} />}
      {preview && <div className="layout-resize-guide" style={{ left: width, height: total }} />}
      <ColumnHeaders
        board={board}
        headerWidth={headerWidth}
        contentWidth={contentWidth}
        total={total}
        send={send}
        getZoom={getZoom}
      />
    </div>
  );
});
