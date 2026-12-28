// #57: MCP apply_command / apply_canvas_command answer exactly as the HTTP command routes do, for every role.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { boardAccessOf } from '../shared/boardAccess';
import { DEFAULT_CANVAS_ID } from '../shared/canvas';
import { ROLE_DENIED } from '../shared/permissions';
import type { Id } from '../shared/types';
import { makeBoardAdmin, makeCanvasAdmin, makeOrgAdmin } from './auth/testing';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { type SignedInApp, signedInApp, TEST_USER_ID, testUser } from './testing/auth';

const BASE = 'http://127.0.0.1:4020';
const agent = { kind: 'agent', agentId: 'claude-1', initiative: 'request' };
let s: SignedInApp;
let dir: string;
let backend: FileBackend;
const tokens = new Map<Id, string>();

const headers = (token: string) => ({
  host: '127.0.0.1:4020',
  'content-type': 'application/json',
  authorization: `Bearer ${token}`,
});

/** One outcome, read the same way from both routes: applied, or refused with the message. */
type Outcome = { ok: true } | { ok: false; message: string };

/**
 * What both routes must agree on: applied, refused for a role, or the same error. A role refusal reads differently by
 * design: REST answers the generic ROLE_DENIED, MCP names the role to ask for (`deniedMessage`).
 */
const verdict = (o: Outcome) =>
  o.ok ? 'applied' : o.message === ROLE_DENIED || /^(you can|that needs )/.test(o.message) ? 'role refused' : o.message;

async function viaHttp(path: string, command: unknown, token: string): Promise<Outcome & { status: number }> {
  const res = await s.app.request(`${BASE}${path}`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({ command, actor: agent }),
  });
  if (res.status === 200) return { ok: true, status: 200 };
  return { ok: false, status: res.status, message: ((await res.json()) as { error: string }).error };
}

async function viaMcp(tool: string, args: Record<string, unknown>, token: string): Promise<Outcome> {
  const res = await s.app.request(`${BASE}/mcp`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool, arguments: { agent_id: 'claude-1', initiative: 'request', ...args } },
    }),
  });
  const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  return json.result.isError ? { ok: false, message: json.result.content[0]!.text } : { ok: true };
}

const ROLES = ['u-member', 'u-viewer', 'u-badmin', 'u-cadmin', 'u-org'] as const;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-parity-'));
  backend = new FileBackend(dir);
  s = await signedInApp({ mcp: true, store: await BoardStore.open(backend) });
  const { store } = s;
  for (const id of ROLES) {
    const user = testUser(id, id === 'u-viewer' ? { kind: 'viewer' } : {});
    await s.signIn(user);
    tokens.set(id, await s.tokenFor(id));
  }
  await makeOrgAdmin(store, 'u-org');
  await makeCanvasAdmin(store, DEFAULT_CANVAS_ID, 'u-cadmin');
  // "open": everyone edits; "closed": named editors only (none), so a member only reads it.
  await store.create('open', 'Open', { admin: TEST_USER_ID });
  await store.create('closed', 'Closed', { admin: TEST_USER_ID });
  await store.create('ideas', 'Ideas', { type: 'brainstorm', admin: TEST_USER_ID });
  await makeBoardAdmin(store, 'open', 'u-badmin');
  const me = MIGRATION_ACTOR;
  for (const id of ['open', 'closed']) {
    await store.apply(id, { type: 'lane.create', lane: { id: 'lane-a', title: 'A' } }, me);
    await store.apply(
      id,
      { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'One', x: 20, y: 20 } },
      me,
    );
  }
  await store.apply('closed', { type: 'board.setEditing', editing: 'named' }, me);
  await store.apply('ideas', { type: 'board.setEditing', editing: 'named' }, me);
});
afterEach(async () => {
  tokens.clear();
  await s.close();
  await rm(dir, { recursive: true, force: true });
});

/** Board commands whose second run answers as the first did, so both routes can be asked in turn. */
const BOARD_CASES: [string, Id, Record<string, unknown>][] = [
  ['lane height', 'open', { type: 'lane.update', laneId: 'lane-a', patch: { height: 600 } }],
  ['content width', 'open', { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 2000 } } }],
  ['card on a named-editors board', 'closed', { type: 'card.update', cardId: 'c1', patch: { title: 'X' } }],
  ['editing rule (board admin)', 'open', { type: 'board.setEditing', editing: 'everyone' }],
  ['move to a board one may not edit', 'open', { type: 'card.moveToBoard', to: 'closed', places: [] }],
  ['own sticky on a brainstorm board', 'ideas', { type: 'card.create', card: { laneId: 'ideas', title: 'Idea' } }],
  ['missing board', 'nope', { type: 'lane.update', laneId: 'lane-a', patch: { height: 600 } }],
];

describe('apply_command answers as POST /api/boards/:id/commands (#57)', () => {
  for (const [what, board, command] of BOARD_CASES) {
    test(what, async () => {
      for (const role of ROLES) {
        const token = tokens.get(role)!;
        const http = await viaHttp(`/api/boards/${board}/commands`, command, token);
        const mcp = await viaMcp('apply_command', { board, command }, token);
        expect([role, verdict(mcp)]).toEqual([role, verdict(http)]);
      }
    });
  }
});

describe('apply_canvas_command answers as POST /api/canvases/:id/commands (#57)', () => {
  test('renaming the canvas', async () => {
    const command = { type: 'canvas.update', patch: { name: 'Renamed' } };
    for (const role of ROLES) {
      const token = tokens.get(role)!;
      const http = await viaHttp(`/api/canvases/${DEFAULT_CANVAS_ID}/commands`, command, token);
      const mcp = await viaMcp('apply_canvas_command', { canvas: DEFAULT_CANVAS_ID, command }, token);
      expect([role, verdict(mcp)]).toEqual([role, verdict(http)]);
    }
  });
});

describe('apply_command (#57)', () => {
  test('lane height, lane deletion and the content width land in the log with the agent actor', async () => {
    const token = s.token;
    await s.store.apply('open', { type: 'lane.create', lane: { id: 'lane-x', title: 'X' } }, MIGRATION_ACTOR);
    for (const command of [
      { type: 'lane.update', laneId: 'lane-a', patch: { height: 700 } },
      { type: 'lane.delete', laneId: 'lane-x' },
      { type: 'config.update', patch: { layout: { headerWidth: 260, contentWidth: 2400 } } },
    ]) {
      expect(await viaMcp('apply_command', { board: 'open', command }, token)).toEqual({ ok: true });
    }
    const board = s.store.get('open');
    expect(board.lanes.map((l) => [l.id, l.height])).toEqual([['lane-a', 700]]);
    expect(board.layout?.contentWidth).toBe(2400);
    const last = s.store.changes('open').at(-1)!;
    expect(last.actor).toEqual({ kind: 'agent', agentId: 'claude-1', initiative: 'request', onBehalfOf: TEST_USER_ID });
  });

  test('server-only commands are refused, alone and in a batch, with the HTTP error', async () => {
    const noted = { type: 'clone.noted', owner: { boardId: 'closed', seq: 1, command: 'card.update' }, cloneIds: [] };
    for (const command of [noted, { type: 'batch', commands: [noted] }]) {
      const http = await viaHttp('/api/boards/open/commands', command, s.token);
      expect(http.ok).toBe(false);
      expect(verdict(await viaMcp('apply_command', { board: 'open', command }, s.token))).toBe(verdict(http));
    }
  });

  test('an undo argument is refused, never passed on', async () => {
    const command = { type: 'lane.update', laneId: 'lane-a', patch: { height: 650 } };
    const refused = await viaMcp('apply_command', { board: 'open', command, undo: true }, s.token);
    expect(refused).toEqual({ ok: false, message: 'undo is not available over MCP: send the inverse command instead' });
    expect(s.store.get('open').lanes[0]!.height).not.toBe(650);
  });

  test('a demotion between the check and the queue turn still refuses the write', async () => {
    // The board's queue is held by a slow commit, so the member's write passes its early check and then waits.
    let open!: () => void;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const commit = backend.commit.bind(backend);
    let first = true;
    backend.commit = async (...args: Parameters<typeof commit>) => {
      if (first) {
        first = false;
        await gate;
      }
      return commit(...args);
    };
    const slow = s.store.apply(
      'open',
      { type: 'lane.update', laneId: 'lane-a', patch: { title: 'Slow' } },
      MIGRATION_ACTOR,
    );
    // An organisation admin under the emergency override is board admin; the override ends while the write waits.
    const org = (await s.store.accounts.getUser('u-org'))!;
    await s.org.startOverride(org, 'parity test');
    const command = { type: 'board.setEditing', editing: 'named' };
    const write = viaMcp('apply_command', { board: 'open', command }, tokens.get('u-org')!);
    await new Promise((r) => setTimeout(r, 50));
    await s.org.stopOverride(org);
    open();
    await slow;
    expect(verdict(await write)).toBe('role refused');
    expect(boardAccessOf(s.store.get('open')).editing).toBe('everyone');
  });

  test('tools/list names both tools', async () => {
    const res = await s.app.request(`${BASE}/mcp`, {
      method: 'POST',
      headers: headers(s.token),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['apply_command', 'apply_canvas_command']));
  });
});

describe('the HTTP actor error (#57)', () => {
  test('names what is missing', async () => {
    const res = await s.app.request(`${BASE}/api/boards/open/commands`, {
      method: 'POST',
      headers: headers(s.token),
      body: JSON.stringify({
        command: { type: 'lane.update', laneId: 'lane-a', patch: { height: 600 } },
        actor: { kind: 'agent', agentId: 'claude-1' },
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "actor.initiative is required for an agent actor ('request' or 'self')",
    );
  });
});
