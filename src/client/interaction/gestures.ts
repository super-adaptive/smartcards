export type CardPointerAction =
  'toggleDone' | 'statusPopup' | 'contextMenu' | 'openModal' | 'flip' | 'chainUp' | 'chainDown' | 'none';

export interface PointerInfo {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey?: boolean;
  button: number;
  type: 'click' | 'contextmenu';
}

/**
 * What a pointer event on a card means. On macOS ⌃-click arrives as `contextmenu` (the caller must preventDefault);
 * elsewhere ⌃-click is a plain click with ctrlKey, which opens the same pop-up. Without write access the two gestures
 * that change a card mean nothing. A real right-click (`button` 2) opens the context menu, with or without ⌃ and write
 * access: the menu itself hides what the role can't do. ⇧-click shows the upstream chain and ⇧⌘-click the
 * downstream one (chain-modes design 2.1), for anyone; ⌥ and ⌃ keep the meeting gestures with ⇧ held.
 */
export function cardPointerAction(e: PointerInfo, canWrite = true): CardPointerAction {
  if (e.type === 'contextmenu' && e.button === 2) return 'contextMenu';
  if (e.type === 'contextmenu') return e.ctrlKey && canWrite ? 'statusPopup' : 'none';
  if (e.button !== 0) return 'none';
  if (e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey) return 'chainDown';
  if (e.metaKey) return 'openModal';
  if (e.ctrlKey) return canWrite ? 'statusPopup' : 'none';
  if (e.altKey) return canWrite ? 'toggleDone' : 'none';
  if (e.shiftKey) return 'chainUp';
  return 'flip';
}
