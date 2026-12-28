import { type ComponentProps, useMemo, useRef } from 'react';
import type { TextField } from '../../shared/live';
import type { Board, Card, Command } from '../../shared/types';
import { fetchBoard } from '../api';
import { CardEditor } from './CardEditor';
import './CardModal.css';
import { saveUnconfirmed, type UnconfirmedEdit, type UnconfirmedEdits } from './saveUnconfirmed';
import { useModal } from './useModal';

/**
 * The whole card in a large dialog (⌘-click). Owns the keyboard (data-no-shortcuts): Esc, ✕ and the backdrop close it,
 * Tab cycles inside it, focus starts on the title and returns to where it was on close.
 */
export function CardModal({
  card,
  board,
  onCommand,
  readOnly,
  onClose,
  onNotice,
  sharedText,
  clone,
  alsoOn,
  initialTab,
}: {
  card: Card;
  board: Board;
  onCommand: (command: Command, onError?: (e: Error) => void) => void;
  /** Shows the card without anything to change it (viewers). */
  readOnly?: boolean;
  onClose: () => void;
  /** Something the modal can't say any more, as it has closed. */
  onNotice?: (message: string) => void;
  /** Typing together over the live socket; see CardEditor. */
  sharedText?: ComponentProps<typeof CardEditor>['sharedText'];
  clone?: ComponentProps<typeof CardEditor>['clone'];
  alsoOn?: ComponentProps<typeof CardEditor>['alsoOn'];
  initialTab?: ComponentProps<typeof CardEditor>['initialTab'];
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const popupEscape = useRef<(() => void) | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const unconfirmed = useRef(new Map<TextField, () => Promise<UnconfirmedEdit | null>>());
  const shared = useMemo(
    () =>
      sharedText && {
        ...sharedText,
        unconfirmed: (field: TextField, read: () => Promise<UnconfirmedEdit | null>) =>
          void unconfirmed.current.set(field, read),
      },
    [sharedText],
  );

  /** What leaving the session can't save, as it never got there: REST does. The reads take what's there before closing. */
  const sendUnconfirmed = async () => {
    const reads = [...unconfirmed.current].map(async ([field, read]) => [field, await read()] as const);
    const edits: UnconfirmedEdits = {};
    for (const [field, edit] of await Promise.all(reads)) if (edit) edits[field] = edit;
    if (Object.keys(edits).length === 0) return;
    const { id: boardId } = board;
    const cardId = card.id;
    saveUnconfirmed({
      edits,
      latest: () => fetchBoard(boardId).then((latest) => latest.cards.find((c) => c.id === cardId)),
      send: (patch, onError) => onCommand({ type: 'card.update', cardId, patch }, onError),
      onGiveUp: (why) =>
        onNotice?.(
          `Could not save your text in "${card.title}": ${
            why === 'refused' ? 'the server refused it' : 'no connection for 5 minutes'
          }`,
        ),
    });
  };

  const closeSaving = () => {
    // A focused plain field commits on blur, so an edit in progress is saved, not dropped. A shared field is saved by
    // leaving the session, which closing does; `sendUnconfirmed` covers what can't get there that way.
    // Close even if that commit throws: Esc and the backdrop must always get the user out.
    try {
      (document.activeElement as HTMLElement | null)?.blur();
      void sendUnconfirmed();
    } finally {
      close.current();
    }
  };

  useModal(dialog, {
    // An open pop-up of the modal's own takes the first Esc, wherever focus is; the next one closes the modal.
    onEscape: () => (popupEscape.current ? popupEscape.current() : closeSaving()),
    onBackdrop: closeSaving,
    initialFocus: () => {
      // Only a plain field. A shared one takes the focus itself once its text is there; its stand-in takes none.
      const title = dialog.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Title"]');
      if (title?.closest('[data-shared-fallback]')) return null;
      title?.focus();
      title?.setSelectionRange(title.value.length, title.value.length); // caret at the end, ready to append
      return title;
    },
  });

  return (
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        className="modal cm-modal nowheel"
        role="dialog"
        aria-modal="true"
        aria-label={`Card: ${card.title}`}
        tabIndex={-1}
        ref={dialog}
      >
        <CardEditor
          card={card}
          board={board}
          onCommand={onCommand}
          readOnly={readOnly}
          onClose={closeSaving}
          escapeRef={popupEscape}
          sharedText={shared}
          clone={clone}
          alsoOn={alsoOn}
          initialTab={initialTab}
        />
      </div>
    </div>
  );
}
