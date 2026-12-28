import { expect, test } from 'vitest';
import { claudeCodeCommand, claudeDesktopConfig, genericConfig, isLoopback } from './agentSetup';

const URL_ = 'https://board.example.com/mcp';
const SECRET = 'sat_abc';

test('the Claude Code line replaces older entries, then adds the board for every project', () => {
  expect(claudeCodeCommand(URL_, SECRET)).toBe(
    'claude mcp remove smartcards -s local 2>/dev/null; claude mcp remove smartcards -s user 2>/dev/null; ' +
      'claude mcp add --transport http --scope user smartcards https://board.example.com/mcp ' +
      '--header "Authorization: Bearer sat_abc"',
  );
});

test('Claude Desktop goes through mcp-remote with the header from its env', () => {
  const entry = JSON.parse(claudeDesktopConfig(URL_, SECRET)).mcpServers.smartcards;
  expect(entry.command).toBe('npx');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own placeholder
  expect(entry.args).toEqual(['-y', 'mcp-remote', URL_, '--header', 'Authorization:${SMARTCARDS_AUTH}']);
  expect(entry.env).toEqual({ SMARTCARDS_AUTH: 'Bearer sat_abc' });
});

test('the generic JSON carries the URL and the header', () => {
  expect(JSON.parse(genericConfig(URL_, SECRET)).mcpServers.smartcards).toEqual({
    url: URL_,
    headers: { Authorization: 'Bearer sat_abc' },
  });
});

test('only this computer counts as loopback', () => {
  expect(isLoopback('http://127.0.0.1:4020/mcp')).toBe(true);
  expect(isLoopback('http://localhost:4020/mcp')).toBe(true);
  expect(isLoopback('http://[::1]:4020/mcp')).toBe(true);
  expect(isLoopback(URL_)).toBe(false);
});
