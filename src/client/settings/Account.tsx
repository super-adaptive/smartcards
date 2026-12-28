import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { signOut } from '../api';
import { Cross } from '../canvas/CardEditor';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import { useSession } from '../session';
import './BoardSettings.css';
import './Account.css';
import { ChangePassword } from './ChangePassword';
import { OverrideDialog } from './Override';
import { Tokens } from './Tokens';

type Section = 'tokens';

/** Where users of this server get its source, as the AGPL asks: a changed version must point at its own. */
const SOURCE_URL = 'https://github.com/super-adaptive/smartcards';

const LABEL: Record<Section, string> = { tokens: 'My tokens' };

function Panel({ id, active, hint, children }: { id: Section; active: boolean; hint: string; children: ReactNode }) {
  return (
    <section role="tabpanel" id={`account-panel-${id}`} aria-label={LABEL[id]} hidden={!active} className="sd-panel">
      <header className="sd-panel-head">
        <h3>{LABEL[id]}</h3>
        <p>{hint}</p>
      </header>
      <div className="sd-panel-body">{children}</div>
    </section>
  );
}

/**
 * The account dialog, in the look of Board settings. Both sections stay mounted, so a new token's secret survives
 * switching; it goes with the dialog. Owns the keyboard (data-no-shortcuts).
 */
function AccountDialog({
  orgAdmin,
  sections,
  start,
  onClose,
}: {
  orgAdmin: boolean;
  sections: Section[];
  start: Section;
  onClose: () => void;
}) {
  const [tab, setTab] = useState(start);
  const [secretShown, setSecretShown] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const focusTab = (id: Section) => dialog.current?.querySelector<HTMLElement>(`#account-tab-${id}`)?.focus();
  // A slip must not lose a secret that can't be shown again; Done or the close button is a decision.
  const closeBySlip = () => {
    if (!secretShown) onClose();
  };
  useModal(dialog, {
    onEscape: closeBySlip,
    onBackdrop: closeBySlip,
    initialFocus: () => dialog.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'),
  });
  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const step = e.key === 'ArrowDown' ? 1 : sections.length - 1;
    const next = sections[(sections.indexOf(tab) + step) % sections.length] as Section;
    e.preventDefault();
    setTab(next);
    focusTab(next);
  };
  return (
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        className="modal cm-modal sd-modal nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-title"
        tabIndex={-1}
        ref={dialog}
      >
        <header className="sd-head">
          <div className="ac-title">
            <h2 id="account-title">Account</h2>
            {orgAdmin && <span className="ac-tag">Organisation admin</span>}
          </div>
          <button
            type="button"
            className="cm-icon-btn cm-close"
            aria-label="Close account"
            title="Close (Esc)"
            onClick={onClose}
          >
            <Cross />
          </button>
        </header>
        <div className="sd-body">
          <nav className="sd-nav">
            <div role="tablist" aria-label="Account sections" aria-orientation="vertical" onKeyDown={onTabKey}>
              {sections.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`account-tab-${id}`}
                  aria-controls={`account-panel-${id}`}
                  aria-selected={tab === id}
                  tabIndex={tab === id ? 0 : -1}
                  onClick={() => setTab(id)}
                >
                  {LABEL[id]}
                </button>
              ))}
            </div>
          </nav>
          <div className="sd-content">
            <Panel id="tokens" active={tab === 'tokens'} hint="Tokens let your agents act as you, with your role.">
              <Tokens onSecretShown={setSecretShown} />
            </Panel>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Who is signed in: one compact button with the person's name that opens a small menu with the way to tokens, users and
 * a new password, and the way out. It sits in the canvas's toolbar, which must stay one line, so everything else (the
 * Organisation admin tag included) is inside the menu.
 */
export function AccountBadge() {
  const { session } = useSession();
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState<Section | null>(null);
  const [changing, setChanging] = useState(false);
  const [overriding, setOverriding] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const sections: Section[] = ['tokens'];

  // Closes on Escape (focus goes back to the button) and on a press anywhere outside the badge.
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setMenu(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [menu]);

  const choose = (action: () => void) => () => {
    setMenu(false);
    action();
  };
  return (
    <span className="account" ref={root}>
      <button
        type="button"
        ref={button}
        className="me"
        data-testid="account-menu-button"
        aria-haspopup="menu"
        aria-expanded={menu}
        title="Account"
        onClick={() => setMenu((m) => !m)}
      >
        {session.user.name}
      </button>
      {menu && (
        <div className="account-menu" role="menu" aria-label="Account" data-testid="account-menu">
          {session.user.orgAdmin && <span className="ac-tag">Organisation admin</span>}
          {sections.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              data-testid={`account-menu-${id}`}
              onClick={choose(() => setOpen(id))}
            >
              {LABEL[id]}
            </button>
          ))}
          {session.user.orgAdmin && (
            <a role="menuitem" data-testid="account-menu-users" href="/?tab=users" onClick={() => setMenu(false)}>
              Users
            </a>
          )}
          {session.user.orgAdmin && !session.override && (
            <button
              type="button"
              role="menuitem"
              data-testid="account-menu-override"
              onClick={choose(() => setOverriding(true))}
            >
              Emergency override…
            </button>
          )}
          {session.user.hasPassword && (
            <button
              type="button"
              role="menuitem"
              data-testid="account-menu-password"
              onClick={choose(() => setChanging(true))}
            >
              Change password
            </button>
          )}
          <a
            role="menuitem"
            data-testid="account-menu-source"
            href={SOURCE_URL}
            target="_blank"
            rel="noreferrer"
            onClick={() => setMenu(false)}
          >
            Source code (AGPL-3.0)
          </a>
          <button
            type="button"
            role="menuitem"
            data-testid="account-menu-sign-out"
            onClick={choose(() => {
              setSignOutFailed(false);
              signOut().catch(() => setSignOutFailed(true));
            })}
          >
            Sign out
          </button>
        </div>
      )}
      {signOutFailed && (
        <span role="alert" className="error">
          Could not sign out. Please try again.
        </span>
      )}
      {/* In the body, because the badge can sit in the canvas's toolbar. */}
      {open &&
        createPortal(
          <AccountDialog
            orgAdmin={session.user.orgAdmin}
            sections={sections}
            start={open}
            onClose={() => setOpen(null)}
          />,
          document.body,
        )}
      {changing && createPortal(<ChangePassword onClose={() => setChanging(false)} />, document.body)}
      {overriding && createPortal(<OverrideDialog onClose={() => setOverriding(false)} />, document.body)}
    </span>
  );
}
