import { useState } from 'react';
import {
  type AgentClient,
  claudeCodeCheck,
  claudeCodeCommand,
  claudeDesktopConfig,
  genericConfig,
  isLoopback,
  SERVER_NAME,
} from './agentSetup';

/** A button that copies `text` and says whether it worked. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <button type="button" className="cm-btn" onClick={copy}>
        {state === 'copied' ? 'Copied' : label}
      </button>
      {state === 'failed' && <span className="sd-error">Could not copy: select it and copy by hand.</span>}
    </>
  );
}

function Snippet({ text, label }: { text: string; label: string }) {
  return (
    <div className="ac-snippet">
      <pre>{text}</pre>
      <CopyButton text={text} label={label} />
    </div>
  );
}

const CLIENTS: { id: AgentClient; name: string }[] = [
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'claude-desktop', name: 'Claude Desktop' },
  { id: 'other', name: 'Other clients' },
];

/** Step-by-step setup for the token just made, with the token and this server's MCP URL already filled in. */
export function ConnectAgent({ mcpUrl, secret }: { mcpUrl: string; secret: string }) {
  const [client, setClient] = useState<AgentClient>('claude-code');
  return (
    <section className="ac-connect" aria-label="Connect an agent">
      <strong>Connect an agent</strong>
      <fieldset className="ac-connect-tabs" aria-label="Agent client">
        {CLIENTS.map((c) => (
          <button
            key={c.id}
            type="button"
            className="cm-btn"
            aria-pressed={client === c.id}
            onClick={() => setClient(c.id)}
          >
            {c.name}
          </button>
        ))}
      </fieldset>
      {isLoopback(mcpUrl) && (
        <p>This board answers only on this computer, so the agent has to run on this computer too.</p>
      )}
      {client === 'claude-code' && (
        <ol>
          <li>
            Run this in a terminal. It replaces an older <code>{SERVER_NAME}</code> entry and adds the board for all
            your projects:
            <Snippet text={claudeCodeCommand(mcpUrl, secret)} label="Copy command" />
          </li>
          <li>
            Check it. It should say <code>✔ Connected</code>:
            <Snippet text={claudeCodeCheck} label="Copy check" />
          </li>
          <li>
            Start <code>claude</code> (restart a session that was already open) and ask it to list your boards.
          </li>
        </ol>
      )}
      {client === 'claude-desktop' && (
        <ol>
          <li>
            Open Claude Desktop's Settings → Developer → Edit Config. That opens <code>claude_desktop_config.json</code>{' '}
            (macOS: <code>~/Library/Application Support/Claude/</code>, Windows: <code>%APPDATA%\Claude\</code>).
          </li>
          <li>
            Paste this into it. If the file already has <code>mcpServers</code>, add only the{' '}
            <code>"{SERVER_NAME}"</code> entry inside it:
            <Snippet text={claudeDesktopConfig(mcpUrl, secret)} label="Copy config" />
          </li>
          <li>
            Quit Claude Desktop completely and open it again. It needs Node.js (for <code>npx</code>); the board shows
            under the tools button of a new chat.
          </li>
        </ol>
      )}
      {client === 'other' && (
        <ol>
          <li>
            Give the client this MCP server (Streamable HTTP) and header:
            <Snippet text={`${mcpUrl}\nAuthorization: Bearer ${secret}`} label="Copy URL and header" />
          </li>
          <li>
            Clients configured with JSON (Cursor, pi, VS Code and most others) take this shape; the file and the key's
            name differ per client:
            <Snippet text={genericConfig(mcpUrl, secret)} label="Copy JSON" />
          </li>
          <li>
            Microsoft Copilot Studio: Tools → Add a tool → Model Context Protocol, authentication API key, type Header,
            name <code>Authorization</code>, value <code>Bearer</code> and the token. It calls from Microsoft's cloud,
            so the board must be reachable from the internet.
          </li>
        </ol>
      )}
      <p>
        Did it connect before and now fails with 401 <code>sign in required</code>? The token was revoked or the data
        was reset: make a new token and run its setup again.
      </p>
    </section>
  );
}
