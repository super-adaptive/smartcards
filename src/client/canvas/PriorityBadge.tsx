import type { Card } from '../../shared/types';
import './priority.css';

/**
 * Priority as shape + weight, never just another colour fill (status owns colour on a card): four signal bars, as
 * many lit as the priority is urgent (P1 = 4 … P4 = 1). P1/P2 are solid pills, P3/P4 outlined. No priority, no badge.
 */
export function PriorityBadge({
  priority,
  size = 'card',
}: {
  priority: Card['priority'];
  size?: 'card' | 'mid' | 'chip';
}) {
  if (!priority) return null;
  const lit = 5 - priority;
  return (
    <span
      className={`prio-badge prio-${size}`}
      data-level={priority}
      role="img"
      aria-label={`Priority ${priority}`}
      title={`Priority ${priority}`}
    >
      <svg className="prio-bars" viewBox="0 0 14 12" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <rect
            key={i}
            className={`prio-bar${i < lit ? ' lit' : ''}`}
            x={i * 3.6}
            y={9 - i * 3}
            width="2.6"
            height={3 + i * 3}
            rx="0.6"
          />
        ))}
      </svg>
      P{priority}
    </span>
  );
}
