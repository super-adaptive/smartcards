/**
 * The shortcut legend's text, in ONE list. `shortcuts.test.ts` fails when a key handled by `useShortcuts` or the zoom
 * keys of `ZoomControls` has no entry here, so the legend cannot fall out of step with the keyboard.
 * Keys not handled in those two files (pointer gestures, scroll) have no `handler`/`code`.
 */
export interface ShortcutEntry {
  /** What is pressed. `{mod}` is ⌘ (Ctrl off macOS), `{shiftmod}` ⇧⌘ (Ctrl+Shift), `{meta}` ⌘ (Meta off macOS), `{alt}` ⌥ (Alt), `{ctrl}` ⌃ (Ctrl). */
  keys: string;
  /** What it does. */
  does: string;
  /** Changes the board: viewers see it greyed out ("editors only"). */
  edits?: boolean;
  /** Needs the right to manage the board: people without it see it greyed out ("admins only"). */
  manages?: boolean;
  /** The `Shortcuts` handlers of `useShortcuts` this entry documents. */
  handlers?: readonly string[];
  /** The `event.code`s of the zoom keys of `ZoomControls` this entry documents (with ⇧, except Fit board). */
  codes?: readonly string[];
}

export interface ShortcutGroup {
  title: string;
  entries: readonly ShortcutEntry[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'During a meeting',
    entries: [
      { keys: '{alt}-click', does: 'toggle Done', edits: true },
      { keys: '{ctrl}-click', does: 'open the status pop-up, then one key sets the status', edits: true },
      { keys: 'N', does: 'new card at the pointer', edits: true, handlers: ['onNewCard'] },
      { keys: '{mod}Z', does: 'undo', edits: true, handlers: ['onUndo'] },
      { keys: '{shiftmod}Z', does: 'redo', edits: true, handlers: ['onRedo'] },
    ],
  },
  {
    title: 'Cards',
    entries: [
      { keys: 'Click or F', does: 'flip the card', handlers: ['onFlip'] },
      { keys: '{meta}-click', does: 'open the card' },
      { keys: 'Delete / Backspace', does: 'remove the selected card or link', edits: true, handlers: ['onDelete'] },
    ],
  },
  {
    title: 'Getting around',
    entries: [
      { keys: 'Scroll, ⇧-scroll, drag', does: 'pan' },
      { keys: '{meta}-scroll', does: 'zoom' },
      { keys: '⇧1 ⇧2 ⇧3', does: 'zoom Far / Mid / Close', codes: ['Digit1', 'Digit2', 'Digit3'] },
      { keys: '0', does: 'fit the board', codes: ['Digit0'] },
      { keys: '⇧0', does: 'fit the canvas', codes: ['Digit0'] },
      { keys: '⇧L', does: 'fit the lane', codes: ['KeyL'] },
      { keys: 'V', does: 'saved views', handlers: ['onViews'] },
    ],
  },
  {
    title: 'Check-in walk',
    entries: [
      { keys: '→ or Space', does: 'next card', handlers: ['onNext'] },
      { keys: '←', does: 'back', handlers: ['onPrev'] },
    ],
  },
  {
    title: 'Board',
    entries: [{ keys: '{mod}, ', does: 'board settings', manages: true, handlers: ['onSettings'] }],
  },
  {
    title: 'Brainstorm proposals',
    entries: [
      { keys: 'Tab / ⇧Tab', does: 'select the next or previous pending proposal', handlers: ['onCycle'] },
      { keys: 'Enter', does: 'accept the selected proposal', manages: true, handlers: ['onAccept'] },
      { keys: 'Esc', does: 'reject the selected proposal', manages: true, handlers: ['onReject'] },
    ],
  },
];

/** Handlers of `useShortcuts` that need no legend line: Esc closes whatever is open; card-type keys are not in scope. */
export const UNLISTED_HANDLERS: ReadonlySet<string> = new Set(['onEscape', 'onGesture']);

export function isMac(): boolean {
  if (typeof navigator === 'undefined') return true;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad/i.test(nav.userAgentData?.platform ?? nav.platform ?? '');
}

/** An entry's keys as this platform writes them. */
export function keyLabel(keys: string, mac: boolean): string {
  return keys
    .replaceAll('{shiftmod}', mac ? '⇧⌘' : 'Ctrl+Shift+')
    .replaceAll('{mod}', mac ? '⌘' : 'Ctrl+')
    .replaceAll('{meta}', mac ? '⌘' : 'Meta')
    .replaceAll('{alt}', mac ? '⌥' : 'Alt')
    .replaceAll('{ctrl}', mac ? '⌃' : 'Ctrl')
    .trim();
}

/** Off macOS the Meta key is not on every keyboard's face: say which one it is. */
export const META_HINT = 'Meta is the Windows or Super key';

/** What stops this viewer from using an entry, if anything. */
export function lockedReason(e: ShortcutEntry, can: { write: boolean; manage: boolean }): string | null {
  if (e.edits && !can.write) return 'editors only';
  if (e.manages && !can.manage) return 'admins only';
  return null;
}

/** Esc with the legend open closes it and nothing else. Returns true when the legend took the key. */
export function escapeClosesLegend(legendShown: boolean, close: () => void): boolean {
  if (!legendShown) return false;
  close();
  return true;
}
