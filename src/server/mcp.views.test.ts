import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Id } from '../shared/types';
import { createAuthorize } from './auth/authorize';
import type { Principal } from './auth/oidc';
import { giveRole } from './auth/testing';
import { createMcpHandler } from './mcp';
import { TOOLS } from './mcp/schema';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';

const BASE = 'http://127.0.0.1:4020';
const self = { agent_id: 'claude-1', initiative: 'self' };
const viewport = { kind: 'viewport', x: 0, y: 0, zoom: 1 };
const CANVAS = { kind: 'canvas' };

type Reply = { result?: { content: { text: string }[]; isError?: boolean } };
const textOf = (r: Reply) => r.result?.content[0]?.text ?? '';
// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the tool answered
const jsonOf = (r: Reply): any => JSON.parse(textOf(r));

const PEOPLE = ['erin', 'root'] as const;
type Person = (typeof PEOPLE)[number];
const tokens = {} as Record<Person, Principal>;

let dir: string;
let store: BoardStore;
let handler: ReturnType<typeof createMcpHandler>;
let id = 1;

/** Erin is a viewer (so she may not save a canvas view); Root is an organisation admin. */
async function open() {
  dir = await mkdtemp(join(tmpdir(), 'sab-mcp-views-'));
  store = await BoardStore.open(new FileBackend(dir));
  const at = '2026-11-10T09:00:00.000Z';
  for (const name of PEOPLE) {
    await store.accounts.putUser({
      id: `u-${name}`,
      issuer: 'https://login.example.com/t',
      subject: `sub-${name}`,
      email: null,
      name,
      role: 'viewer',
      disabled: false,
      createdAt: at,
      lastLoginAt: at,
    });
  }
  await giveRole(store, 'u-erin', 'viewer');
  await giveRole(store, 'u-root', 'superadmin');
  for (const name of PEOPLE) {
    tokens[name] = { user: (await store.accounts.getUser(`u-${name}`))!, via: 'token', tokenId: `t-${name}` };
  }
  handler = createMcpHandler(store, {
    baseUrl: BASE,
    authorize: createAuthorize(store),
    auth: { authenticateToken: async () => null },
  });
}

const callAs = async (who: Person, name: string, args: Record<string, unknown>): Promise<Reply> => {
  const res = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } }),
    }),
    tokens[who],
  );
  return (await res.json()) as Reply;
};
const save = (who: Person, scope: unknown, more: Record<string, unknown> = {}) =>
  callAs(who, 'save_view', { ...self, name: 'View', scope, target: viewport, ...more });
const listed = async (who: Person) => jsonOf(await callAs(who, 'list_views', {})) as { id: string; level?: unknown }[];
const savedId = (r: Reply): Id => {
  expect(r.result?.isError, textOf(r)).toBeUndefined();
  return jsonOf(r).view.id;
};

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('MCP views with a level', () => {
  beforeEach(open);

  test('save_view stores a level and list_views shows it, shared and personal', async () => {
    const shared = jsonOf(await save('root', CANVAS, { level: 3 })).view;
    expect(shared.level).toBe(1);
    const tiles = jsonOf(await save('root', CANVAS, { level: 'tiles' })).view;
    expect(tiles.level).toBe('tiles');
    expect(store.canvases.get('default').views.find((v) => v.id === tiles.id)?.level).toEqual({ kind: 'boardTiles' });
    expect(store.canvases.get('default').views.find((v) => v.id === shared.id)?.level).toEqual({
      kind: 'rollUp',
      depth: 1,
    });
    const boards = jsonOf(await save('root', CANVAS, { level: 'boards' })).view;
    expect(boards.level).toBe('boards');
    expect(store.canvases.get('default').views.find((v) => v.id === boards.id)?.level).toEqual({ kind: 'boards' });
    const mine = jsonOf(await save('erin', 'personal', { level: 0 })).view;
    // Any number is the area level, saved as depth 1 (a depth of 0 included).
    expect(mine.level).toBe(1);
    const levels = Object.fromEntries((await listed('erin')).map((v) => [v.id, v.level]));
    expect(levels).toEqual({ [shared.id]: 1, [tiles.id]: 'tiles', [boards.id]: 'boards', [mine.id]: 1 });
  });

  test('save_view with level null removes it, and list_views leaves the key out', async () => {
    for (const [who, scope] of [
      ['root', CANVAS],
      ['erin', 'personal'],
    ] as const) {
      const viewId = savedId(await save(who, scope, { level: 3 }));
      const out = jsonOf(await callAs(who, 'save_view', { ...self, view: viewId, scope, level: null })).view;
      expect(out).not.toHaveProperty('level');
      const row = (await listed(who)).find((v) => v.id === viewId)!;
      expect(row).not.toHaveProperty('level');
    }
    expect(store.canvases.get('default').views[0]).not.toHaveProperty('level');
    const plain = jsonOf(await save('root', CANVAS)).view;
    expect(plain).not.toHaveProperty('level');
  });

  test('a view saved without touching level keeps it', async () => {
    const viewId = savedId(await save('root', CANVAS, { level: 1 }));
    await callAs('root', 'save_view', { ...self, view: viewId, scope: CANVAS, name: 'Renamed' });
    expect((await listed('root')).find((v) => v.id === viewId)).toMatchObject({ level: 1 });
  });

  test('a malformed level is refused with the view phrase', async () => {
    const kind = 'view level must be { kind: "boards" }, { kind: "boardTiles" } or { kind: "rollUp", depth }';
    const depth = 'view level: depth must be a whole number from 0 to 199';
    for (const scope of [CANVAS, 'personal'] as const) {
      const who = scope === 'personal' ? 'erin' : 'root';
      const refused: [unknown, string][] = [
        ['deep', kind],
        [true, kind],
        [{ kind: 'nope' }, kind],
        [1.5, depth],
        [-1, depth],
        [200, depth],
      ];
      for (const [level, phrase] of refused) {
        const r = await save(who, scope, { level });
        expect(r.result?.isError, JSON.stringify(level)).toBe(true);
        expect(textOf(r)).toContain(phrase);
      }
    }
    expect(store.canvases.get('default').views).toEqual([]);
  });

  test("save_view with a level is denied without the scope's role", async () => {
    const before = store.canvases.get('default').version;
    const made = await save('erin', CANVAS, { level: 1 });
    expect(made.result?.isError).toBe(true);
    expect(textOf(made)).toBe('you can\'t manage canvas "default": viewer accounts change nothing');
    const viewId = savedId(await save('root', CANVAS, { name: 'Team' }));
    const patched = await callAs('erin', 'save_view', { ...self, view: viewId, scope: CANVAS, level: 1 });
    expect(textOf(patched)).toBe('you can\'t manage canvas "default": viewer accounts change nothing');
    const removed = await callAs('erin', 'save_view', { ...self, view: viewId, scope: CANVAS, level: null });
    expect(removed.result?.isError).toBe(true);
    expect(store.canvases.get('default').views[0]).not.toHaveProperty('level');
    expect(store.canvases.get('default').version).toBe(before + 1);
  });

  test("save_view's schema lists level", () => {
    const tool = TOOLS.find((t) => t.name === 'save_view')!;
    const props = (tool.inputSchema as { properties: Record<string, { type?: unknown }> }).properties;
    expect(props).toHaveProperty('level');
    expect(props.level!.type).toEqual(['string', 'integer', 'null']);
    expect(tool.description).toContain('level');
  });
});
