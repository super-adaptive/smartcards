import { useEffect, useRef } from 'react';
import type { CheckInSummary } from '../../shared/checkin';
import type { Board, Id } from '../../shared/types';

function StatusBadge({ board, statusId }: { board: Board; statusId: Id }) {
  const s = board.statuses.find((x) => x.id === statusId);
  return (
    <span className="badge" style={{ background: s?.color ?? '#8a94a6' }}>
      {s ? `${s.badge} ${s.name}` : statusId}
    </span>
  );
}

const by = (agent: boolean) => (
  <span className="summary-by" title={agent ? 'By an agent' : 'By a person'}>
    {agent ? 'by an agent' : 'by a person'}
  </span>
);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What the meeting changed, shown once the check-in has ended (and its snapshot is saved). Esc or Close dismisses it. */
export function Summary({ board, summary, onClose }: { board: Board; summary: CheckInSummary; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    closeButton.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        // The dialog is modal: Tab cycles inside it instead of reaching the board behind.
        const items = [...(dialog.current?.querySelectorAll<HTMLElement>('button, [href], input, [tabindex]') ?? [])];
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        const at = document.activeElement;
        if (!dialog.current?.contains(at) || (e.shiftKey && at === first) || (!e.shiftKey && at === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
        return;
      }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const title = (cardId: Id) => board.cards.find((c) => c.id === cardId)?.title ?? cardId;
  const goal = (laneId: Id, valueCardId: Id) => {
    const lane = board.lanes.find((l) => l.id === laneId);
    return { lane: lane?.title ?? laneId, goal: lane?.valueCards.find((v) => v.id === valueCardId)?.title ?? '' };
  };
  const goalRow = ({ laneId, valueCardId }: CheckInSummary['goalsAchieved'][number], icon: string) => {
    const { lane, goal: text } = goal(laneId, valueCardId);
    return (
      <div key={`${laneId}/${valueCardId}`} className="summary-row" data-testid={`summary-goal-${valueCardId}`}>
        <span className="summary-title">
          {icon} {text}
        </span>
        <span className="summary-lane">{lane}</span>
      </div>
    );
  };
  const nothing = <p className="summary-none">None</p>;

  return (
    <div className="modal-backdrop summary-backdrop" data-no-shortcuts="">
      <div
        ref={dialog}
        className="modal checkin-summary"
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkin-summary-title"
        data-testid="checkin-summary"
      >
        <header>
          <h2 id="checkin-summary-title">Check-in summary</h2>
          <p className="summary-counts">
            {plural(summary.byPeople, 'change')} by people · {summary.byAgents} by agents
          </p>
        </header>
        <div className="summary-grid">
          <section>
            <h3>Status changes</h3>
            {summary.statusChanges.length === 0
              ? nothing
              : summary.statusChanges.map((c) => (
                  <div key={c.cardId} className="summary-row" data-testid={`summary-status-${c.cardId}`}>
                    <span className="summary-title">{title(c.cardId)}</span>
                    <span className="summary-move">
                      <StatusBadge board={board} statusId={c.from} />→<StatusBadge board={board} statusId={c.to} />
                    </span>
                    {by(c.byAgent)}
                  </div>
                ))}
          </section>
          <section>
            <h3>New cards</h3>
            {summary.newCards.length === 0
              ? nothing
              : summary.newCards.map((c) => (
                  <div key={c.cardId} className="summary-row">
                    <span className="summary-title">{title(c.cardId)}</span>
                    {by(c.byAgent)}
                  </div>
                ))}
          </section>
          <section>
            <h3>Goals achieved</h3>
            {summary.goalsAchieved.length === 0 ? nothing : summary.goalsAchieved.map((g) => goalRow(g, '🏁'))}
          </section>
          {summary.goalsUnachieved.length > 0 && (
            <section>
              <h3>Goals no longer achieved</h3>
              {summary.goalsUnachieved.map((g) => goalRow(g, '↩'))}
            </section>
          )}
          <section>
            <h3>Still blocked</h3>
            {summary.stillBlocked.length === 0
              ? nothing
              : summary.stillBlocked.map((id) => {
                  const card = board.cards.find((c) => c.id === id);
                  return (
                    <div key={id} className="summary-row">
                      <span className="summary-title">{title(id)}</span>
                      {card && <StatusBadge board={board} statusId={card.statusId} />}
                    </div>
                  );
                })}
          </section>
        </div>
        <footer>
          <button type="button" ref={closeButton} onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
