import { useEffect, useRef } from 'react';

export interface Shortcuts {
  onNewCard: () => void;
  onFlip: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onEscape: () => void;
  /** Backspace / Delete outside an editable element. */
  onDelete?: () => void;
  /** Check-in walk: → or Space steps forward, ← back. Absent outside a check-in, so the keys keep their defaults. */
  onNext?: () => void;
  onPrev?: () => void;
  /** ⌘, (Ctrl+, off macOS) opens the board settings. */
  onSettings?: () => void;
  /**
   * A card type's own key on the card under the pointer. Returns true when a type took the key. Never called for the
   * meeting keys (N, F, Space, ⌘Z): card types cannot register those.
   */
  onGesture?: (key: string) => boolean;
  /** V opens the view picker. Absent during a check-in walk, which owns the camera. */
  onViews?: () => void;
  /**
   * A brainstorm proposal is selected (call 9): Enter accepts it, Esc rejects it (instead of `onEscape`), and Tab / ⇧Tab
   * (`onCycle(1)` / `onCycle(-1)`) walk the pending proposals. Absent otherwise, so the keys keep their defaults; a
   * button or link that has the focus keeps Enter and Tab for itself.
   */
  onAccept?: () => void;
  onReject?: () => void;
  onCycle?: (dir: 1 | -1) => boolean;
  /** Viewers: the keys that change the board (N, ⌘Z, ⇧⌘Z, Delete) do nothing. */
  readOnly?: boolean;
}

/** Keys a card type can never take (0 is Fit board, V the views); the loader refuses them too. */
export const RESERVED = new Set(['n', 'z', 'f', ' ', '0', 'v']);

export function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

/** A control that takes Enter or Tab itself: a button, link, menu or select with the focus. */
const ownsKey = (target: EventTarget | null): boolean =>
  !!(target as HTMLElement | null)?.closest?.('button, a, select, [role="menu"], [role="menuitem"], [role="dialog"]');

/** Parts of the UI (the settings dialog, the card modal) that own the keyboard: board shortcuts ignore keys pressed inside them. */
export function inNoShortcutsZone(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.('[data-no-shortcuts]');
}

/** Global keys: N new card, F flip selected, V views, ⌘Z / ⇧⌘Z undo / redo, ⌘, settings, Esc, → / Space / ← walk. Never while typing in a field. */
export function useShortcuts(handlers: Shortcuts): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target) || inNoShortcutsZone(e.target) || e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      const h = ref.current;
      if (key === 'escape') return h.onReject && !e.metaKey && !e.ctrlKey && !e.altKey ? h.onReject() : h.onEscape();
      if ((key === 'enter' || key === 'tab') && !e.metaKey && !e.ctrlKey && !e.altKey && !ownsKey(e.target)) {
        if (key === 'enter' && h.onAccept) {
          e.preventDefault();
          return h.onAccept();
        }
        // It answers whether it took the key: when not, Tab moves the focus as the browser does.
        if (key === 'tab' && h.onCycle?.(e.shiftKey ? -1 : 1)) {
          e.preventDefault();
          return;
        }
      }
      if (key === 'backspace' || key === 'delete') return h.readOnly ? undefined : h.onDelete?.();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && key === 'z') {
        e.preventDefault();
        if (h.readOnly) return;
        return e.shiftKey ? h.onRedo() : h.onUndo();
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && key === ',') {
        e.preventDefault();
        return h.onSettings?.();
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && ![...RESERVED].includes(key) && h.onGesture?.(e.key)) {
        e.preventDefault();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const step = key === 'arrowright' || key === ' ' ? h.onNext : key === 'arrowleft' ? h.onPrev : undefined;
      if (step) {
        e.preventDefault(); // also keeps Space from pressing a focused button
        return step();
      }
      if (key === 'n') {
        if (!h.readOnly) h.onNewCard();
      } else if (key === 'f') h.onFlip();
      else if (key === 'v' && h.onViews) {
        e.preventDefault(); // or the v would be typed into the search field that takes the focus
        h.onViews();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
