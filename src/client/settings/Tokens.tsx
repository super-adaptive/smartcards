import { type FormEvent, useEffect, useState } from 'react';
import { createToken, errorText, fetchTokens, type NewToken, revokeToken, type TokenRow } from '../api';
import { formatStamp } from '../canvas/CardEditor';
import { ConnectAgent, CopyButton } from './ConnectAgent';

function TokenItem({ token, onRevoked }: { token: TokenRow; onRevoked: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revoke = async () => {
    setError(null);
    try {
      await revokeToken(token.id);
      onRevoked();
    } catch (e) {
      setError(errorText(e as Error));
    }
  };
  return (
    <li className="ac-token" data-revoked={token.revokedAt ? '' : undefined}>
      <span className="sd-name">{token.name}</span>
      <span>Created {formatStamp(token.createdAt)}</span>
      <span>Last used {token.lastUsedAt ? formatStamp(token.lastUsedAt) : 'Never'}</span>
      {token.revokedAt ? (
        <span>Revoked {formatStamp(token.revokedAt)}</span>
      ) : confirming ? (
        <button
          type="button"
          className="cm-btn cm-btn-quiet-danger"
          aria-label={`Confirm revoking ${token.name}`}
          onClick={revoke}
        >
          Agents stop. Revoke?
        </button>
      ) : (
        <button
          type="button"
          className="cm-btn"
          aria-label={`Revoke ${token.name}`}
          onClick={() => setConfirming(true)}
        >
          Revoke
        </button>
      )}
      {error && (
        <p role="alert" className="sd-error">
          {error}
        </p>
      )}
    </li>
  );
}

/** A list of tokens from `load`, each with its own Revoke. Loads again when `version` moves or a token is revoked. */
export function TokenList({ load, version = 0 }: { load: () => Promise<TokenRow[]>; version?: number }) {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [revoked, setRevoked] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version and revoked are what asks for another load
  useEffect(() => {
    setError(null);
    load()
      .then(setTokens)
      .catch((e: Error) => setError(errorText(e)));
  }, [load, version, revoked]);
  if (error) {
    return (
      <p role="alert" className="sd-error">
        {error}
      </p>
    );
  }
  if (!tokens) return <p>Loading…</p>;
  if (tokens.length === 0) return <p className="ac-empty">No tokens yet</p>;
  return (
    <ul className="ac-tokens">
      {tokens.map((token) => (
        <TokenItem key={token.id} token={token} onRevoked={() => setRevoked((n) => n + 1)} />
      ))}
    </ul>
  );
}

/** The secret of a token just made. It lives only here, in memory, and is gone with Done or with the panel. */
function NewSecret({ created, onDone }: { created: NewToken; onDone: () => void }) {
  return (
    <div className="ac-secret" data-testid="token-secret">
      <strong>Shown only once. Copy it now: it can't be shown again.</strong>
      <div className="ac-secret-value">
        <code>{created.secret}</code>
        <CopyButton text={created.secret} label="Copy token" />
      </div>
      <ConnectAgent mcpUrl={created.mcpUrl} secret={created.secret} />
      <button type="button" className="cm-btn sd-primary" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

/** Your own tokens, for agents. Viewers have them too, for reading. */
export function Tokens({ onSecretShown }: { onSecretShown?: (shown: boolean) => void }) {
  const [name, setName] = useState('');
  const [created, setCreated] = useState<NewToken | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Told in the same update as the secret itself: an effect would leave a moment on screen when Esc could still lose it.
  const show = (next: NewToken | null) => {
    setCreated(next);
    onSecretShown?.(next !== null);
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      show(await createToken(name.trim()));
      setName('');
      setVersion((v) => v + 1);
    } catch (err) {
      setError(errorText(err as Error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {created ? (
        <NewSecret key={created.token.id} created={created} onDone={() => show(null)} />
      ) : (
        <p className="ac-hint">
          To connect Claude Code, Claude Desktop or another agent, create a token named after it. You then get the exact
          setup to paste, with this token filled in.
        </p>
      )}
      <TokenList load={fetchTokens} version={version} />
      <form className="sd-add" onSubmit={create}>
        <input
          aria-label="New token name"
          placeholder="New token, named after its agent"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="cm-btn" disabled={busy || !name.trim()}>
          Create token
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
