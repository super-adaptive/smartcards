import { useMemo, useState } from 'react';
import type { Board } from '../../shared/types';
import { useAxisDrag } from '../canvas/LaneHeader';
import { releaseCount, sliceAt, sliceY } from './storyMap';
import './StoryMap.css';

interface Props {
  board: Board;
  /** Write on the story map and on its main board: a release touches both. */
  canRelease: boolean;
  /** Write on the story map: only then may the line be dragged (the default). */
  canSlice?: boolean;
  /** The slice the line was let go at, once, and only when it moved. */
  onSlice: (slice: number) => void;
  onRelease: () => void;
  getZoom?: () => number;
}

/**
 * A story map's slice line: a dashed line across the lane at `sliceY(slice)` that takes no pointer events, with a
 * handle at its left that is dragged to a slot boundary and carries the Release button. The drag offset lives here in
 * local state and moves one transform: no card or board state changes until the line is let go.
 */
export function SliceLine({ board, canRelease, canSlice = true, onSlice, onRelease, getZoom = () => 1 }: Props) {
  const slice = board.storyMap?.slice ?? 0;
  const [dy, setDy] = useState(0);
  const count = useMemo(() => releaseCount(board), [board]);
  const drag = useAxisDrag('y', getZoom, canSlice ? setDy : () => {}, (delta) => {
    if (!canSlice) return;
    const to = sliceAt(sliceY(slice) + delta);
    if (to !== slice) onSlice(to);
  });
  return (
    <div
      className="story-slice"
      style={{ top: sliceY(slice), transform: dy ? `translateY(${dy}px)` : undefined, pointerEvents: 'none' }}
    >
      <div
        className="story-slice-line"
        data-testid={`story-slice-line-${board.id}`}
        style={{ pointerEvents: 'none' }}
      />
      <div
        className="story-slice-handle nodrag nopan"
        data-testid={`story-slice-${board.id}`}
        aria-disabled={!canSlice}
        title={canSlice ? 'Drag to move the slice line' : 'The slice line'}
        style={{ pointerEvents: 'auto' }}
        {...drag}
      >
        <span aria-hidden="true">≡</span>
        <button
          type="button"
          data-testid={`story-release-${board.id}`}
          disabled={!canRelease || count === 0}
          title={
            !canRelease
              ? 'Releasing needs EDITOR on both the story map and its main board'
              : count === 0
                ? 'Nothing above the slice line to release'
                : 'Move the cards above the line to the main board'
          }
          // The press must not start the handle's drag.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onRelease}
        >
          {`Release slice · ${count}`}
        </button>
      </div>
    </div>
  );
}
