import { type RefObject, useEffect, useRef } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

export interface ModalOptions {
  /** Esc, wherever focus is. */
  onEscape: () => void;
  /** A press that starts and ends on the `.modal-backdrop`. */
  onBackdrop: () => void;
  /** Focused on open; defaults to the dialog itself. */
  initialFocus?: () => HTMLElement | null | undefined;
  /** Focused on close; defaults to whatever had focus on open. */
  returnFocus?: () => HTMLElement | null | undefined;
}

/**
 * Keyboard and pointer handling shared by the app's dialogs: focus starts inside and returns on close, Tab cycles
 * inside (skipping hidden panels), Esc and the backdrop call back. Window listeners, because after a field blurs focus
 * can sit on <body>, and Esc must still close and Tab stay inside.
 */
export function useModal(dialog: RefObject<HTMLElement | null>, options: ModalOptions): void {
  const opts = useRef(options);
  opts.current = options;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per open; options are read through the ref
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (opts.current.initialFocus?.() ?? dialog.current)?.focus();
    return () => {
      const target = opts.current.returnFocus?.() ?? previous;
      if (target?.isConnected && target !== document.body) target.focus();
      else {
        const pane = document.querySelector<HTMLElement>('.react-flow__pane');
        pane?.setAttribute('tabindex', '-1');
        pane?.focus();
      }
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per open; options are read through the ref
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        opts.current.onEscape();
      } else if (e.key === 'Tab') {
        const items = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
          (el) => el.tabIndex >= 0 && !el.closest('[hidden]'),
        );
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        const active = document.activeElement;
        const outside = !dialog.current?.contains(active);
        if (e.shiftKey && (active === first || outside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || outside)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    // Click semantics: only a press that starts and ends on the backdrop counts (never a drag into or out of the dialog).
    let downOnBackdrop = false;
    const onBackdrop = (e: MouseEvent) => (e.target as HTMLElement).classList.contains('modal-backdrop');
    const onMouseDown = (e: MouseEvent) => {
      downOnBackdrop = onBackdrop(e);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (downOnBackdrop && onBackdrop(e)) opts.current.onBackdrop();
      downOnBackdrop = false;
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp, true);
    };
  }, []);
}
