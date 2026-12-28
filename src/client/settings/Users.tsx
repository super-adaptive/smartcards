import { type CSSProperties, type FormEvent, useCallback, useEffect, useState } from 'react';
import type { AccountKind } from '../../shared/accounts';
import type { Id } from '../../shared/types';
import {
  createUser,
  errorText,
  fetchUsers,
  fetchUserTokens,
  resetPassword,
  setKind,
  type UserRow,
  updateUser,
} from '../api';
import { formatStamp } from '../canvas/CardEditor';
import { Policies } from './Policies';
import { TokenList } from './Tokens';

const COLS = 'minmax(120px, 1fr) 96px 136px 120px 96px 76px 136px';

function KindOptions() {
  return (
    <>
      <option value="member">Member</option>
      <option value="viewer">Viewer</option>
    </>
  );
}

/** A local account with an initial password, which the person must change at their first sign-in. */
function NewUser({ onCreated, onCancel }: { onCreated: (user: UserRow) => void; onCancel: () => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [kind, setNewKind] = useState<AccountKind>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      onCreated(await createUser({ email, name, password, kind }));
    } catch (err) {
      setError(errorText(err as Error));
      setBusy(false);
    }
  };
  return (
    <form className="ac-new-user" aria-label="New user" onSubmit={submit}>
      <label>
        E-mail
        <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label>
        Name
        <input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Initial password
        <input
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <label>
        Kind
        <select value={kind} onChange={(e) => setNewKind(e.target.value as AccountKind)}>
          <KindOptions />
        </select>
      </label>
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
      <div className="ac-password-actions">
        <button type="button" className="cm-btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="cm-btn sd-primary"
          disabled={busy || !email.trim() || !name.trim() || !password}
        >
          Create user
        </button>
      </div>
    </form>
  );
}

/** A row's reset: a new password the person must change at their next sign-in; their sessions end. */
function ResetPassword({ user, onDone, onCancel }: { user: UserRow; onDone: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await resetPassword(user.id, password);
      onDone();
    } catch (err) {
      setError(errorText(err as Error));
      setBusy(false);
    }
  };
  return (
    <>
      <form className="ac-reset" onSubmit={submit}>
        <input
          type="password"
          autoComplete="new-password"
          aria-label={`New password for ${user.name}`}
          placeholder="New password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="button" className="cm-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="cm-btn" disabled={busy || !password}>
          Set password
        </button>
      </form>
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
    </>
  );
}

function UserItem({ user, isMe, onChange }: { user: UserRow; isMe: boolean; onChange: (user: UserRow) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roleChanged, setRoleChanged] = useState(false);
  const [showTokens, setShowTokens] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const loadTokens = useCallback(() => fetchUserTokens(user.id), [user.id]);
  /** Refusals show on the row, which keeps what the server holds. Kind goes on its own, as the server wants it. */
  const change = async (patch: { orgAdmin?: boolean; disabled?: boolean } | { kind: AccountKind }) => {
    setError(null);
    setBusy(true);
    try {
      onChange(await ('kind' in patch ? setKind(user.id, patch.kind) : updateUser(user.id, patch)));
      if ('orgAdmin' in patch) setRoleChanged(true);
    } catch (e) {
      setError(errorText(e as Error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="ac-user" data-disabled={user.disabled ? '' : undefined}>
      <div className="sd-row">
        <span>
          <span className="sd-name">{user.name}</span>
          {user.disabled && <span className="ac-tag">Disabled</span>}
          {user.email && <span className="ac-email">{user.email}</span>}
        </span>
        <select
          aria-label={`Kind of ${user.name}`}
          value={user.kind}
          disabled={busy}
          onChange={(e) => void change({ kind: e.target.value as AccountKind })}
        >
          <KindOptions />
        </select>
        <label className="ac-super">
          <input
            type="checkbox"
            data-testid={`superadmin-${user.id}`}
            aria-label={`Organisation admin ${user.name}`}
            checked={user.orgAdmin}
            disabled={busy}
            onChange={(e) => void change({ orgAdmin: e.target.checked })}
          />{' '}
          Organisation admin
        </label>
        <span>{formatStamp(user.lastLoginAt)}</span>
        {user.disabled ? (
          <button
            type="button"
            className="cm-btn"
            disabled={busy}
            aria-label={`Enable ${user.name}`}
            onClick={() => void change({ disabled: false })}
          >
            Enable
          </button>
        ) : confirming ? (
          <button
            type="button"
            className="cm-btn cm-btn-quiet-danger"
            disabled={busy}
            aria-label={`Confirm disabling ${user.name}`}
            onClick={() => {
              setConfirming(false);
              void change({ disabled: true });
            }}
          >
            Disable?
          </button>
        ) : (
          <button
            type="button"
            className="cm-btn"
            disabled={busy}
            aria-label={`Disable ${user.name}`}
            onClick={() => setConfirming(true)}
          >
            Disable
          </button>
        )}
        <button
          type="button"
          className="cm-btn"
          aria-label={`Tokens of ${user.name}`}
          aria-expanded={showTokens}
          onClick={() => setShowTokens((s) => !s)}
        >
          Tokens
        </button>
        {/* An account that signs in through its provider has no password here to reset. */}
        {user.local ? (
          <button
            type="button"
            className="cm-btn"
            aria-label={`Reset password of ${user.name}`}
            aria-expanded={resetting}
            onClick={() => {
              setResetDone(false);
              setResetting((r) => !r);
            }}
          >
            Reset password
          </button>
        ) : (
          <span />
        )}
      </div>
      {resetting && user.local && (
        <ResetPassword
          user={user}
          onCancel={() => setResetting(false)}
          onDone={() => {
            setResetting(false);
            setResetDone(true);
          }}
        />
      )}
      {resetDone && (
        <p role="status">{`Password set. ${user.name} is signed out and must choose a new one at the next sign-in.`}</p>
      )}
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
      {isMe && confirming && <p role="status">This signs you out, and only another admin can let you back in.</p>}
      {isMe && roleChanged && <p role="status">Your new role applies straight away.</p>}
      {showTokens && <TokenList load={loadTokens} />}
    </li>
  );
}

/**
 * The organisation's policies, then every account: New user, the kind, the Organisation admin flag, disabling, a
 * password reset and their tokens. Each change is sent right away, on its own.
 */
export function Users({ meId }: { meId: Id }) {
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    fetchUsers()
      .then(setUsers)
      .catch((e: Error) => setError(errorText(e)));
  }, []);
  if (error) {
    return (
      <p role="alert" className="sd-error">
        {error}
      </p>
    );
  }
  if (!users) return <p>Loading…</p>;
  const replace = (next: UserRow) => setUsers((all) => all?.map((u) => (u.id === next.id ? next : u)) ?? null);
  const newUser = adding ? (
    <NewUser
      onCancel={() => setAdding(false)}
      onCreated={(user) => {
        setAdding(false);
        setUsers((all) => [...(all ?? []), user]);
      }}
    />
  ) : (
    <div className="ac-users-actions">
      <button type="button" className="cm-btn" onClick={() => setAdding(true)}>
        New user
      </button>
    </div>
  );
  if (users.length === 0) {
    return (
      <>
        <Policies />
        {newUser}
        <p className="ac-empty">No users yet</p>
      </>
    );
  }
  return (
    <div className="sd-list" style={{ '--sd-cols': COLS } as CSSProperties}>
      <Policies />
      {newUser}
      <div className="sd-row sd-row-head" aria-hidden="true">
        <span>Name</span>
        <span>Kind</span>
        <span>Organisation admin</span>
        <span>Last sign-in</span>
        <span />
        <span />
        <span />
      </div>
      <ul>
        {users.map((user) => (
          <UserItem key={user.id} user={user} isMe={user.id === meId} onChange={replace} />
        ))}
      </ul>
    </div>
  );
}
