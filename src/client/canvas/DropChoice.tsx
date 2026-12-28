import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import '../interaction/ContextMenu.css';

const EDGE = 4;
const MODIFIERS = new Set(['Shift', 'Alt', 'Control', 'Meta']);

export interface DropChoiceProps {
  /** The drop point, in client coordinates. */
  at: { x: number; y: number };
  move?: () => void;
  clone?: () => void;
  onClose: () => void;
}

/**
 * What cards let go over another board do (M10): Move here (M), Clone here (C), Cancel (Esc). Not a modal: no backdrop,
 * the canvas keeps panning under it; a press outside or Esc cancels, and M or C pick without a click (meeting gestures
 * never need a dialog). While it is open it owns the keyboard without taking focus: every key is caught on the window
 * before the board's shortcuts, and any key but M, C or a lone modifier cancels it (N makes no card). It has the
 * context menu's look and keeps inside the window as that does.
 */
export function DropChoice({ at, move, clone, onClose }: DropChoiceProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  const latest = useRef({ move, clone, onClose });
  latest.current = { move, clone, onClose };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const maxLeft = Math.max(0, window.innerWidth - width - EDGE);
    const maxTop = Math.max(0, window.innerHeight - height - EDGE);
    setPos({ left: Math.max(0, Math.min(at.x, maxLeft)), top: Math.max(0, Math.min(at.y, maxTop)) });
  }, [at.x, at.y]);

  useEffect(() => {
    // Captured on the window before the board's shortcuts see it: no key reaches the board while this is open.
    const onKeyDown = (e: KeyboardEvent) => {
      e.stopPropagation();
      // A modifier pressed on its own is the start of a chord (⌘Z): it doesn't close this yet.
      if (MODIFIERS.has(e.key)) return;
      e.preventDefault();
      const { move, clone, onClose } = latest.current;
      const plain = !(e.metaKey || e.ctrlKey || e.altKey);
      const key = e.key.toLowerCase();
      // M and C pick when offered; when not, they do nothing and the pop-up stays.
      const pick = plain && key === 'm' ? 'move' : plain && key === 'c' ? 'clone' : null;
      if (pick) {
        const run = pick === 'move' ? move : clone;
        if (!run) return;
        run();
      }
      // A pick, Esc, or any other key closes it; an unpicked close is a Cancel.
      onClose();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node | null)) latest.current.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  const item = (id: string, label: string, run?: () => void) => (
    <button
      type="button"
      role="menuitem"
      data-testid={`drop-choice-${id}`}
      className="context-menu-item"
      onClick={() => {
        run?.();
        onClose();
      }}
    >
      <span className="context-menu-label">{label}</span>
    </button>
  );

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Drop the cards"
      className="context-menu"
      data-testid="drop-choice"
      // A key inside it is the window listener's too; this keeps the board's own guards off it as well.
      data-no-shortcuts=""
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {move && item('move', 'Move here (M)', move)}
      {clone && item('clone', 'Clone here (C)', clone)}
      {item('cancel', 'Cancel (Esc)')}
    </div>
  );
}
