import { ControlButton, Panel } from '@xyflow/react';
import { useEffect, useRef } from 'react';
import { inNoShortcutsZone, isEditable } from '../interaction/useShortcuts';
import { isMac, keyLabel, lockedReason, META_HINT, SHORTCUT_GROUPS } from './shortcuts';
import './ShortcutLegend.css';

/** `?` toggles the legend, except while typing in a field or inside a dialog that owns the keyboard. */
export function useLegendKey(toggle: () => void, disabled?: boolean): void {
  const latest = useRef({ toggle, disabled });
  latest.current = { toggle, disabled };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (latest.current.disabled || isEditable(e.target) || inNoShortcutsZone(e.target)) return;
      e.preventDefault();
      latest.current.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The "?" button: always on screen, a button of React Flow's own control column, just above the zoom controls. */
export function ShortcutLegendButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <Panel position="bottom-left" className="react-flow__controls shortcut-legend-button">
      <ControlButton
        aria-label="Keyboard shortcuts"
        aria-expanded={open}
        aria-controls="shortcut-legend"
        title="Shortcuts (?)"
        onClick={onClick}
      >
        <span aria-hidden="true">?</span>
      </ControlButton>
    </Panel>
  );
}

/**
 * The shortcut legend: a floating panel above the zoom bar. Not a dialog: no backdrop, no focus trap, and the board
 * stays fully usable while it is open. Renders nothing when closed.
 */
export function ShortcutLegend({
  open,
  onClose,
  readOnly,
  canManage = true,
}: {
  open: boolean;
  onClose: () => void;
  readOnly?: boolean;
  canManage?: boolean;
}) {
  if (!open) return null;
  const mac = isMac();
  return (
    <Panel
      position="bottom-left"
      className="shortcut-legend"
      id="shortcut-legend"
      role="region"
      aria-label="Keyboard shortcuts"
      data-testid="shortcut-legend"
    >
      <div className="shortcut-legend-head">
        <strong>Shortcuts</strong>
        <button type="button" aria-label="Close shortcuts" title="Close (Esc or ?)" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="shortcut-legend-body">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.entries.map((e) => {
                const locked = lockedReason(e, { write: !readOnly, manage: canManage });
                return (
                  <div key={e.keys} className={locked ? 'locked' : undefined}>
                    <dt>
                      <kbd title={!mac && e.keys.includes('{meta}') ? META_HINT : undefined}>
                        {keyLabel(e.keys, mac)}
                      </kbd>
                    </dt>
                    <dd>
                      {e.does}
                      {locked && ` (${locked})`}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        ))}
      </div>
    </Panel>
  );
}
