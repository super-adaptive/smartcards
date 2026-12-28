import { useState } from 'react';
import { type WalkPos, walkProgress } from '../../shared/checkin';
import type { Baseline, Board } from '../../shared/types';

const BASELINES: { label: string; baseline: Baseline }[] = [
  { label: 'Last check-in', baseline: { kind: 'lastCheckIn' } },
  { label: '24 h', baseline: { kind: 'window', hours: 24 } },
  { label: '7 days', baseline: { kind: 'window', hours: 168 } },
];

/**
 * Toolbar control: "Join check-in" while one runs, else "▶ Start check-in" with an inline baseline choice. Starting
 * writes, so someone who may not write is only offered to join.
 */
export function CheckInStart({
  board,
  canStart = true,
  joinable,
  onStart,
  onJoin,
}: {
  board: Board;
  canStart?: boolean;
  joinable: boolean;
  onStart: (baseline: Baseline) => void;
  onJoin: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  if (joinable) {
    return (
      <button type="button" className="checkin-start" onClick={onJoin}>
        Join check-in
      </button>
    );
  }
  if (!canStart) return null;
  if (!choosing) {
    return (
      <button type="button" className="checkin-start" onClick={() => setChoosing(true)}>
        ▶ Start check-in
      </button>
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own border and legend layout
    <span className="checkin-choice" role="group" aria-label="Compare with">
      <span className="chip-label">Changed since</span>
      {BASELINES.map(({ label, baseline }) => (
        <button
          key={label}
          type="button"
          className="chip"
          disabled={baseline.kind === 'lastCheckIn' && !board.lastCheckIn}
          title={baseline.kind === 'lastCheckIn' && !board.lastCheckIn ? 'No check-in has ended yet' : undefined}
          onClick={() => {
            setChoosing(false);
            onStart(baseline);
          }}
        >
          {label}
        </button>
      ))}
      <button type="button" className="chip" onClick={() => setChoosing(false)}>
        Cancel
      </button>
    </span>
  );
}

/**
 * Screen room the walk's framing leaves free: the toolbar above, and below the bar (`.checkin-bar`: 64 px from the
 * bottom, about 56 px tall) with a margin, so the bar never covers the lane or card under discussion.
 */
export const CHECKIN_INSETS = { top: 64, bottom: 136, side: 24 };

// Mouse clicks must not leave focus on a bar button, or the next Space would press it as well as step the walk.
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/** The walk's bottom bar: where we are, previous / next, and the way out. */
export function CheckInBar({
  board,
  pos,
  ending,
  canEnd = true,
  onPrev,
  onNext,
  onEnd,
  onLeave,
}: {
  board: Board;
  pos: WalkPos | null;
  ending: boolean;
  /** Ending writes the summary; someone who may not write can only stop following. */
  canEnd?: boolean;
  onPrev: () => void;
  onNext: () => void;
  onEnd: () => void;
  onLeave?: () => void;
}) {
  const lane = pos ? board.lanes.find((l) => l.id === pos.laneId) : undefined;
  const p = pos ? walkProgress(board, pos) : null;
  const where = !p
    ? 'Every lane is closed'
    : p.card === 0
      ? `${p.cards === 1 ? '1 open card' : `${p.cards} open cards`} · lane ${p.lane} of ${p.lanes}`
      : `card ${p.card} of ${p.cards} · lane ${p.lane} of ${p.lanes}`;
  return (
    <div className="checkin-bar" data-testid="checkin-bar">
      <span className="checkin-live" aria-hidden="true" />
      <span className="checkin-where" aria-live="polite">
        <strong>{lane?.title ?? 'Check-in'}</strong>
        <span>{where}</span>
      </span>
      <span className="checkin-nav">
        <button type="button" onMouseDown={keepFocus} onClick={onPrev} disabled={!pos} title="Previous (←)">
          ‹ Prev
        </button>
        <button type="button" onMouseDown={keepFocus} onClick={onNext} disabled={!pos} title="Next (→ or Space)">
          Next ›
        </button>
      </span>
      {canEnd ? (
        <button type="button" className="checkin-end" onMouseDown={keepFocus} onClick={onEnd} disabled={ending}>
          End check-in
        </button>
      ) : (
        <button type="button" className="checkin-end" onMouseDown={keepFocus} onClick={onLeave}>
          Leave check-in
        </button>
      )}
    </div>
  );
}
