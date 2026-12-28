/** What the token screen hands out to connect an agent: ready-to-paste setup for each kind of client. */

/** The name agents know this server by. Re-running a setup replaces the entry of that name. */
export const SERVER_NAME = 'smartcards';

export type AgentClient = 'claude-code' | 'claude-desktop' | 'other';

/**
 * One shell line for Claude Code: drops an older entry of the same name (a local one would win over the new one), then
 * adds the server for every project of this user. Safe to run again with a new token.
 */
export function claudeCodeCommand(mcpUrl: string, secret: string): string {
  return [
    `claude mcp remove ${SERVER_NAME} -s local 2>/dev/null`,
    `claude mcp remove ${SERVER_NAME} -s user 2>/dev/null`,
    `claude mcp add --transport http --scope user ${SERVER_NAME} ${mcpUrl} --header "Authorization: Bearer ${secret}"`,
  ].join('; ');
}

/** The check that it worked: Claude Code prints `✔ Connected`. */
export const claudeCodeCheck = `claude mcp get ${SERVER_NAME}`;

/**
 * The `mcpServers` entry for `claude_desktop_config.json`. Claude Desktop's own connectors are reached from Anthropic's
 * cloud, so a board on this computer or a private network goes through the `mcp-remote` bridge, run locally by npx.
 */
export function claudeDesktopConfig(mcpUrl: string, secret: string): string {
  const entry = {
    mcpServers: {
      [SERVER_NAME]: {
        command: 'npx',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote expands it from env, not JavaScript
        args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${SMARTCARDS_AUTH}'],
        env: { SMARTCARDS_AUTH: `Bearer ${secret}` },
      },
    },
  };
  return JSON.stringify(entry, null, 2);
}

/** The generic shape most MCP clients take (Cursor, pi, VS Code and others). */
export function genericConfig(mcpUrl: string, secret: string): string {
  const entry = { mcpServers: { [SERVER_NAME]: { url: mcpUrl, headers: { Authorization: `Bearer ${secret}` } } } };
  return JSON.stringify(entry, null, 2);
}

/** True when the board answers only on this computer, so the agent has to run here too. */
export function isLoopback(mcpUrl: string): boolean {
  try {
    const host = new URL(mcpUrl).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}
