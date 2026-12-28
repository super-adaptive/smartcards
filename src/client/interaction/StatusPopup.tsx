import { type RefObject, useEffect, useRef } from 'react';
import type { Board, Id } from '../../shared/types';
import { isEditable } from './useShortcuts';

interface Props {
  board: Board;
  at: { x: number; y: number };
  current: Id;
  onPick: (statusId: Id) => void;
  onClose: () => void;
  /** The control that toggles the pop-up: a press on it is not an outside click (it toggles instead). */
  anchor?: RefObject<HTMLElement | null>;
}

/** One key sets the status: no dialog, no confirm. Esc or a click outside closes it. */
export function StatusPopup({ board, at, current, onPick, onClose, anchor }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ board, onPick, onClose, anchor });
  latest.current = { board, onPick, onClose, anchor };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target)) return;
      const { board, onPick, onClose } = latest.current;
      if (e.key === 'Escape') {
        e.stopPropagation();
        return onClose();
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const status = board.statuses.find((s) => s.key === e.key);
      if (!status) return;
      e.preventDefault();
      e.stopPropagation();
      onPick(status.id);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !latest.current.anchor?.current?.contains(target)) latest.current.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  return (
    <div ref={ref} className="status-popup" data-testid="status-popup" style={{ left: at.x, top: at.y }}>
      {board.statuses.map((s) => (
        <button
          key={s.id}
          type="button"
          className={s.id === current ? 'current' : undefined}
          onClick={() => onPick(s.id)}
        >
          <kbd>{s.key}</kbd>
          <span className="swatch" style={{ background: s.color }}>
            {s.badge}
          </span>
          {s.name}
        </button>
      ))}
    </div>
  );
}
