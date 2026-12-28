import { type FormEvent, useRef, useState } from 'react';
import { passwordProblem } from '../../shared/accounts';
import { ApiError, changePassword, errorText } from '../api';
import { Cross } from '../canvas/CardEditor';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import './BoardSettings.css';
import './Account.css';

/** The server's 403 here is about the password typed, never a role. */
const failure = (e: Error) =>
  e instanceof ApiError && e.status === 403 ? 'The current password is wrong.' : errorText(e);

/**
 * Your own password: the current one, then the new one twice. Your other sessions end; this one goes on (R14). Owns the
 * keyboard (data-no-shortcuts).
 */
export function ChangePassword({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog, {
    onEscape: onClose,
    onBackdrop: onClose,
    initialFocus: () => dialog.current?.querySelector<HTMLElement>('input'),
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = next !== again ? 'The new passwords do not match.' : passwordProblem(next);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await changePassword(current, next);
      setDone(true);
    } catch (err) {
      setError(failure(err as Error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        className="modal cm-modal ac-password nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="change-password-title"
        tabIndex={-1}
        ref={dialog}
      >
        <header className="sd-head">
          <h2 id="change-password-title">Change password</h2>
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
        {done ? (
          <div className="ac-password-body">
            <p role="status">Password changed. Your other sessions are signed out.</p>
            <div className="ac-password-actions">
              <button type="button" className="cm-btn sd-primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form className="ac-password-body" onSubmit={submit}>
            <label>
              Current password
              <input
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </label>
            <label>
              New password
              <input
                type="password"
                autoComplete="new-password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
              />
            </label>
            <label>
              Repeat new password
              <input
                type="password"
                autoComplete="new-password"
                value={again}
                onChange={(e) => setAgain(e.target.value)}
              />
            </label>
            {error && (
              <p role="alert" className="sd-error">
                {error}
              </p>
            )}
            <div className="ac-password-actions">
              <button type="button" className="cm-btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="cm-btn sd-primary" disabled={busy || current === '' || next === ''}>
                Change password
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
