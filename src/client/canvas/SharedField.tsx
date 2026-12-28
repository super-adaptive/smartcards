import { EditorState, type Extension, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next';
import * as Y from 'yjs';
import { MAX_DESCRIPTION, MAX_TITLE, type TextField } from '../../shared/live';
import type { Id } from '../../shared/types';
import type { LiveConnection } from '../live/connection';
import { TextDoc } from '../live/textDoc';
import './SharedField.css';
import type { UnconfirmedEdit } from './saveUnconfirmed';

const LIMITS: Record<TextField, { max: number; reason: string }> = {
  title: { max: MAX_TITLE, reason: `A title can have at most ${MAX_TITLE.toLocaleString('en-US')} characters` },
  description: {
    max: MAX_DESCRIPTION,
    reason: `A description can have at most ${MAX_DESCRIPTION.toLocaleString('en-US')} characters`,
  },
};

/** Characters as the server counts them (code points). UTF-16 length is an upper bound, so most checks stop there. */
function overLimit(field: TextField, length: number, text: () => string): boolean {
  const { max } = LIMITS[field];
  return length > max && Array.from(text()).length > max;
}

/**
 * Where a position goes when the text changes under it: the same offset while the text up to it is the same, the same
 * distance from the end while the text after it is. So a merge elsewhere doesn't drop the caret into someone's word.
 */
export function keepPosition(at: number, before: string, after: string): number {
  let start = 0;
  while (start < at && before[start] === after[start]) start++;
  if (start === at) return Math.min(at, after.length);
  const fromEnd = before.length - at;
  let same = 0;
  while (same < fromEnd && before[before.length - 1 - same] === after[after.length - 1 - same]) same++;
  return same === fromEnd ? Math.max(after.length - fromEnd, 0) : Math.min(at, after.length);
}

const isBlank = (field: TextField, text: string) => field === 'title' && text.trim() === '';

function isInvalid(field: TextField, state: EditorState): boolean {
  // Only a title can be blank, and it's short enough to read on every change.
  return (
    (field === 'title' && isBlank(field, state.doc.toString())) ||
    overLimit(field, state.doc.length, () => state.doc.toString())
  );
}

/** What a person types or pastes: plain text within the limit, and on one line in a title. Text from the server passes. */
function typingFilter(field: TextField, onRefuse: (reason: string) => void): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.annotation(ySyncAnnotation) !== undefined) return tr;
    const newline = field === 'title' ? ' ' : '\n';
    let cleaned = false;
    const specs: { from: number; to: number; insert: string }[] = [];
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      const text = inserted.toString();
      // A title takes a space for each line break; in a description a lone \r would throw positions off from Y.Text.
      const insert = text.replace(field === 'title' ? /\r\n?|\n/g : /\r\n?/g, newline);
      cleaned ||= insert !== text;
      specs.push({ from, to, insert });
    });
    const changes = cleaned ? tr.startState.changes(specs) : tr.changes;
    const next = cleaned ? changes.apply(tr.startState.doc) : tr.newDoc;
    if (
      next.length > tr.startState.doc.length &&
      overLimit(field, next.length, () => next.toString()) &&
      // Text already over the limit (from an agent, say) can't grow, but it can be edited down.
      Array.from(next.toString()).length > Array.from(tr.startState.doc.toString()).length
    ) {
      onRefuse(LIMITS[field].reason);
      return [];
    }
    if (!cleaned) return tr;
    const userEvent = tr.annotation(Transaction.userEvent);
    return {
      changes,
      // Where the transaction meant it to go, which is the end of a paste, in the text as it is now.
      selection: tr.selection && {
        anchor: changes.mapPos(tr.changes.invertedDesc.mapPos(tr.selection.main.head, 1), 1),
      },
      scrollIntoView: tr.scrollIntoView,
      annotations: userEvent ? Transaction.userEvent.of(userEvent) : [],
    };
  });
}

/** Everything of the field that doesn't depend on a document: the rest is added when one is bound. */
export function fieldExtensions(field: TextField, onRefuse: (reason: string) => void): Extension {
  return [
    // Positions in CodeMirror and Y.Text must match, so a \r in saved text stays the one character it is.
    EditorState.lineSeparator.of('\n'),
    EditorView.lineWrapping,
    typingFilter(field, onRefuse),
  ];
}

/** Nothing in the modal has the focus yet: the page, or the dialog itself, which the modal focuses when it opens. */
function focusIsFree(): boolean {
  const active = document.activeElement;
  return active === document.body || (active as HTMLElement | null)?.getAttribute('role') === 'dialog';
}

/**
 * A title or description several people type in at once, with each other's carets. Shows `fallback` until the session's
 * text has arrived, as clients never seed. CodeMirror and Yjs come with this file's lazy chunk.
 */
export default function SharedField({
  boardId,
  cardId,
  field,
  connection,
  me,
  label,
  saved,
  readOnly = false,
  placeholder,
  className,
  fallback,
  onUnavailable,
  onReady,
  unconfirmed,
}: {
  boardId: Id;
  cardId: Id;
  field: TextField;
  connection: LiveConnection;
  me: { name: string; color: string };
  label: string;
  /** The board's text of this field: it moving on means a save went through. */
  saved: string;
  readOnly?: boolean;
  placeholder?: string;
  className?: string;
  fallback: ReactNode;
  /** The session can't be had: the modal goes solo. */
  onUnavailable: () => void;
  /** The session's text is here. */
  onReady: () => void;
  /** Hands over how to read what must still be saved another way when the modal closes: see `TextDoc.pendingEdit`. */
  unconfirmed?: (read: () => Promise<UnconfirmedEdit | null>) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<TextDoc | null>(null);
  const [ready, setReady] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const focusOnReady = useRef(false);
  const everReady = useRef(false);
  const savedSeen = useRef(saved);
  /** Where the caret was, for the view that replaces this one. */
  const kept = useRef<{ doc: TextDoc; text: string; anchor: number; head: number; focused: boolean } | null>(null);
  const latest = useRef({ me, saved, onUnavailable, onReady, unconfirmed });
  latest.current = { me, saved, onUnavailable, onReady, unconfirmed };

  useEffect(() => {
    const textDoc = new TextDoc({ connection, boardId, cardId, field, me: latest.current.me });
    const sync = (status: TextDoc['status']) => {
      setReconnecting(status === 'reconnecting');
      if (status === 'reconnecting' && !everReady.current) latest.current.onUnavailable();
      if (status !== 'live' || everReady.current) return;
      everReady.current = true;
      // The title starts with the focus, unless someone has already gone somewhere else in the modal.
      focusOnReady.current = field === 'title' && focusIsFree();
      setReady(true);
      latest.current.onReady();
    };
    const onError = (message: string) => {
      if (!everReady.current) latest.current.onUnavailable();
      else setProblem(message);
    };
    const offs = [
      textDoc.on('status', sync),
      textDoc.on('error', onError),
      // At once: the old view's document is gone, and a keystroke before the next render would go nowhere.
      textDoc.on('replaced', () => flushSync(() => setGeneration((g) => g + 1))),
    ];
    everReady.current = false;
    setDoc(textDoc);
    latest.current.unconfirmed?.(() => textDoc.pendingEdit());
    sync(textDoc.status);
    return () => {
      for (const off of offs) off();
      textDoc.destroy();
    };
  }, [connection, boardId, cardId, field]);

  useEffect(() => {
    if (savedSeen.current === saved) return;
    savedSeen.current = saved;
    setProblem(null);
  }, [saved]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `generation` is when the document's text object changed
  useLayoutEffect(() => {
    if (!doc || !ready || !host.current) return;
    // `Y.UndoManager` tracks only what the editor binding did, so ⌘Z here undoes this person's typing and no one else's.
    const undoManager = new Y.UndoManager(doc.text);
    let invalid = false;
    const before = kept.current?.doc === doc ? kept.current : null;
    const initial = doc.text.toString();
    const moved = (at: number) => keepPosition(at, before?.text ?? '', initial);
    const state = EditorState.create({
      doc: initial,
      selection: before ? { anchor: moved(before.anchor), head: moved(before.head) } : { anchor: doc.text.length },
      extensions: [
        fieldExtensions(field, setRefusal),
        yCollab(doc.text, doc.awareness, { undoManager }),
        keymap.of(yUndoManagerKeymap),
        field === 'title'
          ? Prec.high(
              keymap.of([
                {
                  key: 'Enter',
                  run: (v) => {
                    v.contentDOM.blur();
                    return true;
                  },
                },
              ]),
            )
          : [],
        placeholder ? placeholderText(placeholder) : [],
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({
          'aria-label': label,
          'aria-multiline': field === 'title' ? 'false' : 'true',
          // Not editable means not focusable by itself, and a viewer still reads and selects it from the keyboard.
          ...(readOnly ? { tabindex: '0', 'aria-readonly': 'true' } : {}),
        }),
        EditorView.updateListener.of((update) => {
          // The binding leaves a caret where it was on blur, and others would see me in a field I left.
          if (update.focusChanged && !update.view.hasFocus) doc.awareness.setLocalStateField('cursor', null);
          if (!update.docChanged) return;
          setRefusal(null);
          const nowInvalid = isInvalid(field, update.state);
          if (invalid && !nowInvalid) setProblem(null);
          invalid = nowInvalid;
        }),
      ],
    });
    invalid = isInvalid(field, state);
    const view = new EditorView({ state, parent: host.current });
    // Asked again here: the editor is drawn a render after the text arrived, and the user may have gone to another
    // field in between (their typing would land in the title). Taken either way: a later rebuild must not take the focus.
    const wantsFocus = focusOnReady.current;
    focusOnReady.current = false;
    if ((wantsFocus && focusIsFree()) || before?.focused) view.focus();
    return () => {
      const { anchor, head } = view.state.selection.main;
      kept.current = { doc, text: view.state.doc.toString(), anchor, head, focused: view.hasFocus };
      view.destroy();
      undoManager.destroy();
    };
  }, [doc, ready, generation, field, label, placeholder, readOnly]);

  const hint = refusal ?? problem;
  return (
    <div className="shared-field-wrap">
      {!ready && fallback}
      <div className={`shared-field ${className ?? ''}`} ref={host} hidden={!ready} />
      {hint && (
        <p className="shared-field-hint" role="alert">
          {hint}
        </p>
      )}
      {reconnecting && field === 'title' && (
        <p className="shared-field-status" role="status">
          Reconnecting…
        </p>
      )}
    </div>
  );
}
