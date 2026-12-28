import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Id } from '../../shared/types';
import {
  errorText,
  fetchTemplates,
  replaceTemplate,
  saveTemplate,
  type TemplateSummary,
  type TemplateWritten,
} from '../api';
import { Cross } from '../canvas/CardEditor';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import './BoardSettings.css';
import './Account.css';

/**
 * Save a board's setup (lanes, statuses, types, columns, widgets; never its cards) as a template: a new one under a
 * name, or in place of one of the organisation's own (its version goes up). Owns the keyboard (data-no-shortcuts).
 */
export function SaveAsTemplate({
  boardId,
  onSaved,
  onClose,
}: {
  boardId: Id;
  onSaved: (template: TemplateWritten) => void;
  onClose: () => void;
}) {
  const [existing, setExisting] = useState<TemplateSummary[]>([]);
  const [replacing, setReplacing] = useState<Id | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog, {
    onEscape: onClose,
    onBackdrop: onClose,
    initialFocus: () => dialog.current?.querySelector<HTMLElement>('input'),
  });
  useEffect(() => {
    fetchTemplates().then(
      (list) => setExisting(list.filter((t) => !t.builtIn)),
      () => {},
    );
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      onSaved(
        replacing
          ? await replaceTemplate(replacing, boardId)
          : await saveTemplate(boardId, name.trim(), description.trim()),
      );
    } catch (err) {
      setError(errorText(err as Error));
      setBusy(false);
    }
  };
  return createPortal(
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        className="modal cm-modal ac-password nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-template-title"
        tabIndex={-1}
        ref={dialog}
      >
        <header className="sd-head">
          <h2 id="save-template-title">Save as template</h2>
          <button
            type="button"
            className="cm-icon-btn cm-close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <Cross />
          </button>
        </header>
        <form className="ac-password-body" onSubmit={submit}>
          {existing.length > 0 && (
            <fieldset className="ac-template-choice">
              <legend className="visually-hidden">Save as</legend>
              <label>
                <input type="radio" name="template-target" checked={!replacing} onChange={() => setReplacing(null)} />{' '}
                New template
              </label>
              {existing.map((t) => (
                <label key={t.id}>
                  <input
                    type="radio"
                    name="template-target"
                    checked={replacing === t.id}
                    onChange={() => setReplacing(t.id)}
                  />{' '}
                  Replace "{t.name}"
                </label>
              ))}
            </fieldset>
          )}
          {!replacing && (
            <>
              <label>
                Name
                <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                Description
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
            </>
          )}
          {error && (
            <p role="alert" className="sd-error">
              {error}
            </p>
          )}
          <div className="ac-password-actions">
            <button type="button" className="cm-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="cm-btn sd-primary" disabled={busy || (!replacing && !name.trim())}>
              Save template
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
