// Importing a document over REST and MCP (#54): the ticket's acceptance criteria against a signed-in app.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { BoardType } from '../../shared/boardTypes/api';
import { brainstormBoardType } from '../../shared/boardTypes/brainstorm';
import { mainBoardType } from '../../shared/boardTypes/main';
import { boardTypeRegistry, stepTypes } from '../../shared/boardTypes/registry';
import { storyMapBoardType } from '../../shared/boardTypes/storyMap';
import type { Command } from '../../shared/types';
import { makeOrgAdmin } from '../auth/testing';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { type SignedInApp, signedInApp, testUser } from '../testing/auth';
import { ROADMAP, roadmapMarkdown } from './roadmapFixture';

const HOST = '127.0.0.1:4020';

let env: SignedInApp;
let viewer: string;

async function call(method: string, path: string, cookie: string, body?: unknown) {
  const res = await env.app.request(`http://${HOST}${path}`, {
    method,
    headers: { host: HOST, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the route answered
  return { status: res.status, json: (text ? JSON.parse(text) : null) as any };
}
const importNew = (body: Record<string, unknown>, cookie = env.cookie) =>
  call('POST', '/api/canvases/default/import', cookie, { title: 'Roadmap', ...body });
const importInto = (boardId: string, body: Record<string, unknown>, cookie = env.cookie) =>
  call('POST', `/api/boards/${boardId}/import`, cookie, body);
const boardsNow = () => env.store.list().map((b) => b.id);

async function mcp(name: string, args: Record<string, unknown>) {
  const res = await env.app.request(`http://${HOST}/mcp`, {
    method: 'POST',
    headers: { host: HOST, authorization: `Bearer ${env.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const reply = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  const text = reply.result.content[0]!.text;
  return reply.result.isError ? { error: text } : JSON.parse(text);
}
const agent = { agent_id: 'claude-1', initiative: 'request' };

beforeEach(async () => {
  env = await signedInApp({ role: 'none', mcp: true });
  viewer = await env.signIn(testUser('u-vic', { kind: 'viewer' }));
});
afterEach(async () => {
  await env.close();
});

/** The roadmap imported as a new board; its id. */
async function roadmapBoard(): Promise<string> {
  const res = await importNew({ markdown: roadmapMarkdown() });
  expect(res.status).toBe(201);
  return res.json.boardId;
}

describe('import a document (#54)', () => {
  test('the roadmap becomes a new board in one change, and one undo deletes the board; redo brings it back', async () => {
    const res = await importNew({ markdown: roadmapMarkdown() });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      boardId: 'roadmap',
      applied: true,
      cards: { new: ROADMAP.cards, updated: 0, unchanged: 0 },
      relations: { new: ROADMAP.relations, removed: 0, unchanged: 0 },
      warnings: [],
      missing: [],
    });
    const b = env.store.get('roadmap');
    expect(b.canvasId ?? 'default').toBe('default');
    expect(b.lanes).toHaveLength(ROADMAP.lanes);
    expect(b.lanes.flatMap((l) => l.valueCards)).toHaveLength(ROADMAP.themes);
    expect(b.cards.filter((c) => c.key)).toHaveLength(ROADMAP.cards);
    expect(b.relations.filter((r) => r.typeId === 'needs')).toHaveLength(ROADMAP.relations);
    // One log entry for the import, by the person (after the importer joins the board's people, as any first write
    // does), and the importer is the new board's admin.
    const log = env.store.changes('roadmap').filter((e) => e.command.type === 'batch');
    expect(env.store.changes('roadmap').map((e) => e.command.type)).toEqual(['config.update', 'batch']);
    expect(log).toHaveLength(1);
    expect(log[0]!.actor).toEqual({ kind: 'person', personId: env.user.id });
    expect(b.access?.admins).toEqual([env.user.id]);
    expect(res.json.change.seq).toBe(log[0]!.seq);
    // One undo for the whole import (the owner's decision on D8/D9): it deletes the board the import made.
    expect(res.json.change.inverse).toEqual({ type: 'board.delete' });
    const step = (command: Command) =>
      call('POST', '/api/boards/roadmap/commands', env.cookie, { command, undo: true });
    const undo = await step(res.json.change.inverse);
    expect(undo.status).toBe(200);
    expect(boardsNow()).toEqual([]);
    expect(env.store.canvases.list()[0]!.boards).toBe(0);
    // Its redo, the deletion's own inverse, brings the board back as the import left it.
    expect(undo.json.change.inverse).toEqual({ type: 'board.restore' });
    expect((await step(undo.json.change.inverse)).status).toBe(200);
    expect(boardsNow()).toEqual(['roadmap']);
    const back = env.store.get('roadmap');
    expect([back.lanes, back.cards, back.relations]).toEqual([b.lanes, b.cards, b.relations]);
  });

  test('importing the same document again: 0 new, 159 unchanged, and applying writes nothing', async () => {
    const id = await roadmapBoard();
    const version = env.store.get(id).version;
    const preview = await importInto(id, { markdown: roadmapMarkdown(), dry_run: true });
    expect(preview.status).toBe(200);
    expect(preview.json).toMatchObject({
      boardId: id,
      applied: false,
      cards: { new: 0, updated: 0, unchanged: ROADMAP.cards },
      change: null,
    });
    const again = await importInto(id, { markdown: roadmapMarkdown() });
    expect(again.json).toMatchObject({ applied: false, change: null, cards: { new: 0, unchanged: ROADMAP.cards } });
    expect(env.store.get(id).version).toBe(version);
  });

  test('one changed status and one removed row: 1 updated, 1 missing; only that status changes', async () => {
    const id = await roadmapBoard();
    const before = env.store.get(id);
    const md = roadmapMarkdown({ status: { 'T-5': 'Done' }, drop: ['T-100'] });
    const preview = await importInto(id, { markdown: md, dry_run: true });
    expect(preview.json.cards).toMatchObject({ new: 0, updated: 1, unchanged: ROADMAP.cards - 2 });
    expect(preview.json.missing).toEqual([{ key: 'T-100', title: 'Ticket 100 | part 20', lane: 'Wave 4' }]);
    expect(env.store.get(id).version).toBe(before.version);
    const applied = await importInto(id, { markdown: md });
    expect(applied.json.applied).toBe(true);
    const after = env.store.get(id);
    expect(after.version).toBe(before.version + 1);
    const changed = after.cards.filter((c) => {
      const was = before.cards.find((x) => x.id === c.id)!;
      return was.statusId !== c.statusId || was.title !== c.title || was.laneId !== c.laneId;
    });
    expect(changed.map((c) => [c.key, c.statusId])).toEqual([['T-5', 'done']]);
    expect(after.cards.find((c) => c.key === 'T-100')).toBeDefined();
    expect(after.cards).toHaveLength(ROADMAP.cards);
  });

  test('a preview lists the warnings and writes nothing, not even a new board', async () => {
    const md = '## L\n| Key | Title | Status | After |\n|---|---|---|---|\n| A | a | Someday | NOPE |\n| A | b | | |';
    const res = await importNew({ markdown: md, dry_run: true });
    expect(res.status).toBe(200);
    expect(res.json.boardId).toBeNull();
    expect(res.json.warnings).toEqual([
      'duplicate key "A" on lines 4 and 5: the later row is skipped',
      'line 4: "After" names "NOPE", which is not in the document or on the board',
      'unknown status "Someday": new cards get "Not started", known cards keep theirs',
    ]);
    expect(boardsNow()).toEqual([]);
  });

  test('a viewer cannot import into a board, not even a preview (403)', async () => {
    const id = await roadmapBoard();
    const version = env.store.get(id).version;
    for (const dry_run of [true, false]) {
      const res = await importInto(id, { markdown: roadmapMarkdown(), dry_run }, viewer);
      expect(res.status).toBe(403);
    }
    expect(env.store.get(id).version).toBe(version);
  });

  test('a new board follows the createBoard policy: refused, nothing is made', async () => {
    const boss = 'u-boss';
    const bossCookie = await env.signIn(testUser(boss));
    await makeOrgAdmin(env.store, boss);
    expect(
      (await call('PUT', '/api/org/policies', bossCookie, { policy: 'createBoard', value: 'canvasAdmins' })).status,
    ).toBe(200);
    const res = await importNew({ markdown: roadmapMarkdown() });
    expect(res.status).toBe(403);
    expect(boardsNow()).toEqual([]);
  });

  test('1,001 rows or a 1.1 MB document are refused with the counts', async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => `| K-${i} | t |`);
    const many = await importNew({ markdown: ['## L', '| Key | Title |', '|---|---|', ...rows].join('\n') });
    expect(many.status).toBe(400);
    expect(many.json.error).toBe('the document has 1,001 rows; at most 1,000 cards');
    const big = await importNew({ markdown: 'x'.repeat(1_153_434) });
    expect(big.status).toBe(400);
    expect(big.json.error).toBe('the document is 1.1 MB (1,153,434 bytes); at most 1 MB (1,048,576 bytes)');
    expect(boardsNow()).toEqual([]);
  });

  test('MCP import_document with dry_run answers the same plan as the REST preview', async () => {
    const id = await roadmapBoard();
    const md = roadmapMarkdown({ status: { 'T-1': 'Blocked' }, drop: ['T-7'] });
    const { change: _, ...rest } = (await importInto(id, { markdown: md, dry_run: true })).json;
    const { url, ...plan } = await mcp('import_document', { ...agent, board: id, markdown: md, dry_run: true });
    expect(plan).toEqual(rest);
    expect(url).toContain(`board=${id}`);
    // And for a new board.
    const restNew = (await importNew({ markdown: md, dry_run: true })).json;
    delete restNew.change;
    expect(
      await mcp('import_document', { ...agent, canvas: 'default', title: 'Roadmap', markdown: md, dry_run: true }),
    ).toEqual(restNew);
  });

  test('MCP import_document applies as the agent, for the person who asked', async () => {
    const made = await mcp('import_document', { ...agent, canvas: 'default', markdown: roadmapMarkdown() });
    expect(made).toMatchObject({ boardId: 'roadmap', applied: true });
    expect(env.store.changes('roadmap').at(-1)!.actor).toEqual({
      kind: 'agent',
      agentId: 'claude-1',
      initiative: 'request',
      onBehalfOf: env.user.id,
    });
  });
});

describe('a refused import into a new board', () => {
  let dir: string;
  beforeEach(async () => {
    await env.close();
    // A main board whose rules refuse a card titled "Refuse me": the import's own checks meet it before the board exists.
    const refusing: BoardType = {
      ...mainBoardType,
      checkWrite: (board, resolved: Command) => [
        ...(mainBoardType.checkWrite?.(board, resolved) ?? []),
        ...(stepTypes(resolved).includes('card.create') &&
        (resolved.type === 'batch' ? resolved.commands : [resolved]).some(
          (c) => c.type === 'card.create' && c.card.title === 'Refuse me',
        )
          ? ['no card may be called "Refuse me"']
          : []),
      ],
    };
    dir = await mkdtemp(join(tmpdir(), 'sab-import-refused-'));
    const store = await BoardStore.open(new FileBackend(dir), {
      boardTypes: boardTypeRegistry(refusing, storyMapBoardType, brainstormBoardType),
    });
    env = await signedInApp({ role: 'none', store });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('leaves no board behind', async () => {
    const res = await importNew({ markdown: '## L\n| Key | Title |\n|---|---|\n| A | Refuse me |' });
    expect(res.status).toBe(400);
    expect(res.json.error).toContain('no card may be called "Refuse me"');
    expect(boardsNow()).toEqual([]);
    expect(env.store.canvases.get('default').placements).toEqual({});
  });
});

describe('an import refused after its board was made', () => {
  let dir: string;
  beforeEach(async () => {
    await env.close();
    // Storage refuses the import's batch: the plan applied on the empty board, so only the write itself fails.
    class RefusingBatches extends FileBackend {
      override async commit(...args: Parameters<FileBackend['commit']>): Promise<void> {
        if (args[1].command.type === 'batch') throw new Error('storage refused the import');
        return super.commit(...args);
      }
    }
    dir = await mkdtemp(join(tmpdir(), 'sab-import-failed-'));
    env = await signedInApp({ role: 'none', store: await BoardStore.open(new RefusingBatches(dir)) });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('deletes the board it made', async () => {
    const res = await importNew({ markdown: roadmapMarkdown() });
    expect(res.status).toBe(500);
    expect(boardsNow()).toEqual([]);
    expect(env.store.get('roadmap').deleted).toMatchObject({ by: { kind: 'person', personId: env.user.id } });
    expect(env.store.changes('roadmap').map((e) => e.command.type)).toEqual(['config.update', 'board.delete']);
    // Its id stays taken, so a second try is made beside it.
    const again = await importNew({ markdown: roadmapMarkdown() });
    expect(again.status).toBe(500);
    expect(env.store.get('roadmap-2').deleted).toBeDefined();
  });
});
