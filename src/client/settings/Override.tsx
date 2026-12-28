import { type FormEvent, useRef, useState } from 'react';
import { MAX_OVERRIDE_REASON } from '../../shared/org';
import { errorText, startOverride, stopOverride } from '../api';
import { Cross } from '../canvas/CardEditor';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import { useSession } from '../session';
import './BoardSettings.css';
import './Account.css';

/** 24-hour local time, `HH:MM`. */
const clock = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

/**
 * Switches the emergency override on: for one hour you act as board admin and canvas admin everywhere. A reason is
 * required and goes in the organisation log and on every change made meanwhile. Owns the keyboard (data-no-shortcuts).
 */
export function OverrideDialog({ onClose }: { onClose: () => void }) {
  const { refresh } = useSession();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog, {
    onEscape: onClose,
    onBackdrop: onClose,
    initialFocus: () => dialog.current?.querySelector<HTMLElement>('textarea'),
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = reason.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    try {
      await startOverride(text);
      await refresh();
      onClose();
    } catch (err) {
      setError(errorText(err as Error));
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        className="modal cm-modal ac-password nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="override-title"
        tabIndex={-1}
        ref={dialog}
      >
        <header className="sd-head">
          <h2 id="override-title">Emergency override</h2>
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
          <p>
            For one hour you act as board admin and canvas admin everywhere. Every change is logged with your reason.
          </p>
          <label>
            Reason
            <textarea
              value={reason}
              maxLength={MAX_OVERRIDE_REASON}
              rows={3}
              onChange={(e) => setReason(e.target.value)}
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
            <button type="submit" className="cm-btn sd-primary" disabled={busy || reason.trim() === ''}>
              Switch on
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** While your override is on, a pill over the page says until when, with the way to stop it. Nothing without one. */
export function OverrideBanner() {
  const { session, refresh } = useSession();
  const [error, setError] = useState<string | null>(null);
  const override = session.override;
  if (!override) return null;
  const stop = async () => {
    setError(null);
    try {
      await stopOverride();
      await refresh();
    } catch (e) {
      setError(errorText(e as Error));
    }
  };
  return (
    <div className="override-banner" role="status" data-testid="override-banner">
      <span>Override on until {clock(override.until)}</span>
      <button type="button" onClick={stop}>
        Stop
      </button>
      {error && <span className="error">{error}</span>}
    </div>
  );
}
