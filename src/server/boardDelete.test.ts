// Deleting and restoring a board (#54 follow-up; docs/superpowers/specs/2026-11-16-delete-board-design.md): who may, what
// a deleted board still is, what refuses a deletion or a restore, and that it all survives a reopen.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_CANVAS_ID } from '../shared/canvas';
import { CommandError } from '../shared/commands';
import type { Command, Id } from '../shared/types';
import type { Principal } from './auth/oidc';
import { makeBoardAdmin, makeCanvasAdmin } from './auth/testing';
import { writeBoardCommand } from './commandWrites';
import { MIGRATION_ACTOR } from './migrateRoles';
import { FileBackend } from './storage/file';
import { BoardStore } from './store';
import { type SignedInApp, signedInApp, testUser } from './testing/auth';

const HOST = '127.0.0.1:4020';
const me = MIGRATION_ACTOR;
const DELETE: Command = { type: 'board.delete' };
const RESTORE: Command = { type: 'board.restore' };

let dir: string;
let s: SignedInApp;
const cookies = new Map<Id, string>();

async function call(method: string, path: string, cookie: string, body?: unknown) {
  const res = await s.app.request(`http://${HOST}${path}`, {
    method,
    headers: { host: HOST, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: a test reads whatever shape the route answered
  return { status: res.status, json: (text ? JSON.parse(text) : null) as any };
}
const send = (boardId: Id, command: Command, who: Id, undo = false) =>
  call('POST', `/api/boards/${boardId}/commands`, cookies.get(who)!, { command, ...(undo ? { undo } : {}) });
const listed = () => s.store.list().map((b) => b.id);

async function mcp(name: string, args: Record<string, unknown>) {
  const res = await s.app.request(`http://${HOST}/mcp`, {
    method: 'POST',
    headers: { host: HOST, authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { agent_id: 'claude-1', initiative: 'request', ...args } },
    }),
  });
  const reply = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  const text = reply.result.content[0]!.text;
  return reply.result.isError ? { error: text } : JSON.parse(text);
}

/** A placed board with one lane and one card, made by the migration agent. */
async function boardWithCard(id: Id, title = id.toUpperCase()) {
  await s.store.canvases.createBoard(DEFAULT_CANVAS_ID, id, title, me);
  await s.store.apply(id, { type: 'lane.create', lane: { id: 'lane', title: 'Lane' } }, me);
  await s.store.apply(
    id,
    { type: 'card.create', card: { id: `${id}-c`, laneId: 'lane', title: 'Card', x: 20, y: 20 } },
    me,
  );
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sab-board-delete-'));
  s = await signedInApp({ role: 'none', mcp: true, store: await BoardStore.open(new FileBackend(dir)) });
  for (const id of ['u-member', 'u-viewer', 'u-badmin', 'u-cadmin']) {
    cookies.set(id, await s.signIn(testUser(id, id === 'u-viewer' ? { kind: 'viewer' } : {})));
  }
  await boardWithCard('b');
  await makeBoardAdmin(s.store, 'b', 'u-badmin');
  await makeCanvasAdmin(s.store, DEFAULT_CANVAS_ID, 'u-cadmin');
});
afterEach(async () => {
  cookies.clear();
  await s.close();
  await rm(dir, { recursive: true, force: true });
});

describe('who may delete and restore a board', () => {
  test('a viewer and an editor are refused (403); its board admin and a canvas admin may (200)', async () => {
    for (const who of ['u-viewer', 'u-member']) {
      const res = await send('b', DELETE, who);
      expect([who, res.status]).toEqual([who, 403]);
    }
    expect(listed()).toEqual(['b']);
    expect((await send('b', DELETE, 'u-badmin')).status).toBe(200);
    for (const who of ['u-viewer', 'u-member']) {
      const res = await send('b', RESTORE, who);
      expect([who, res.status]).toEqual([who, 403]);
    }
    expect((await send('b', RESTORE, 'u-cadmin')).status).toBe(200);
    expect((await send('b', DELETE, 'u-cadmin')).status).toBe(200);
    expect((await send('b', RESTORE, 'u-badmin')).status).toBe(200);
    expect(listed()).toEqual(['b']);
  });

  test('an account with no role (disabled) is answered as if the board were missing (404)', async () => {
    const principal = { user: { ...testUser('u-member'), disabled: true } } as Principal;
    const refused = await writeBoardCommand(s.store, s.authorize, principal, 'b', DELETE, me).catch((e) => e);
    expect(refused).toBeInstanceOf(CommandError);
    expect(refused).toMatchObject({ code: 'not_found', message: 'board "b" not found' });
    expect(s.store.get('b').deleted).toBeUndefined();
  });

  test('a canvas admin who never opened the board restores it without joining its people', async () => {
    await send('b', DELETE, 'u-badmin');
    expect((await send('b', RESTORE, 'u-cadmin')).status).toBe(200);
    expect(s.store.get('b').people.map((p) => p.id)).not.toContain('u-cadmin');
  });
});

describe('a deleted board', () => {
  test('leaves the lists, the canvas and its counts, takes no write, and its restore brings it back whole', async () => {
    const before = s.store.get('b');
    const placed = s.store.canvases.get(DEFAULT_CANVAS_ID).placements.b;
    const res = await send('b', DELETE, 'u-badmin');
    expect(res.json.change.command).toMatchObject({ type: 'board.delete', deleted: { at: expect.any(String) } });
    expect(res.json.change.inverse).toEqual(RESTORE);
    expect(listed()).toEqual([]);
    expect((await call('GET', '/api/boards', cookies.get('u-member')!)).json).toEqual([]);
    expect(s.store.framesOnCanvas(DEFAULT_CANVAS_ID)).toEqual([]);
    expect(s.store.canvases.list().find((c) => c.id === DEFAULT_CANVAS_ID)?.boards).toBe(0);
    // Still there to read, as an archived board is; every write but its restore answers as a missing board.
    expect((await call('GET', '/api/boards/b', cookies.get('u-member')!)).status).toBe(200);
    const write = await send('b', { type: 'card.update', cardId: 'b-c', patch: { title: 'X' } }, 'u-badmin');
    expect([write.status, write.json.error]).toEqual([404, 'board "b" not found']);
    expect((await send('b', DELETE, 'u-badmin')).status).toBe(409);
    // The undo the client sends: the logged inverse, as an undo.
    const back = await send('b', res.json.change.inverse, 'u-badmin', true);
    expect(back.status).toBe(200);
    expect(back.json.change.inverse).toEqual(DELETE);
    expect(listed()).toEqual(['b']);
    const after = s.store.get('b');
    expect([after.deleted, after.cards, after.lanes]).toEqual([undefined, before.cards, before.lanes]);
    expect(s.store.canvases.get(DEFAULT_CANVAS_ID).placements.b).toEqual(placed);
    expect(
      s.store
        .changes('b')
        .slice(-2)
        .map((e) => e.command.type),
    ).toEqual(['board.delete', 'board.restore']);
    expect((await send('b', RESTORE, 'u-badmin')).status).toBe(409);
  });

  test('a deletion is never part of a batch, and its stamp is the server’s', async () => {
    // A batch holding it fails closed to the canvas admin, and even they are refused it.
    expect((await send('b', { type: 'batch', commands: [DELETE] }, 'u-badmin')).status).toBe(403);
    const batch = await send('b', { type: 'batch', commands: [DELETE] }, 'u-cadmin');
    expect([batch.status, batch.json.error]).toEqual([400, 'board.delete cannot be part of a batch']);
    const stamped = await send(
      'b',
      { type: 'board.delete', deleted: { by: me, at: '2020-01-01T00:00:00Z' } },
      'u-badmin',
    );
    expect([stamped.status, stamped.json.error]).toEqual([400, 'a deletion is stamped by the server']);
    expect(s.store.get('b').deleted).toBeUndefined();
  });

  test('stays deleted after a reopen, and is restored after it', async () => {
    await send('b', DELETE, 'u-badmin');
    await s.close();
    const store = await BoardStore.open(new FileBackend(dir));
    try {
      expect(store.list()).toEqual([]);
      expect(store.get('b').deleted).toMatchObject({ at: expect.any(String) });
      await store.apply('b', RESTORE, me);
      expect(store.list().map((b) => b.id)).toEqual(['b']);
    } finally {
      await store.close();
    }
    s = await signedInApp({ role: 'none', mcp: true, store: await BoardStore.open(new FileBackend(dir)) });
    expect(listed()).toEqual(['b']);
  });

  test('a canvas whose only board is deleted may be deleted; the board comes back only with its canvas', async () => {
    await s.store.canvases.create('ops', 'Ops', '', me);
    await s.store.canvases.createBoard('ops', 'o', 'Ops board', me);
    await s.store.apply('o', DELETE, me);
    await s.store.canvases.apply('ops', { type: 'canvas.delete' }, me);
    await expect(s.store.apply('o', RESTORE, me)).rejects.toThrow('canvas "ops" not found');
    await s.store.canvases.apply('ops', { type: 'canvas.restore' }, me);
    await s.store.apply('o', RESTORE, me);
    expect(listed()).toEqual(['b', 'o']);
  });
});

describe('what a deletion or a restore must not break', () => {
  test('a main board with a story map is refused; a deleted story map frees its main board', async () => {
    await s.store.canvases.createBoard(DEFAULT_CANVAS_ID, 'map', 'Map', me, { type: 'story-map', mainBoardId: 'b' });
    await expect(s.store.apply('b', DELETE, me)).rejects.toThrow(
      'board "b" has a story map, "map": delete the story map first',
    );
    await s.store.apply('map', DELETE, me);
    expect(s.store.storyMapsOf('b')).toEqual([]);
    await s.store.apply('b', DELETE, me);
    await expect(s.store.apply('map', RESTORE, me)).rejects.toThrow(
      'story map "map" feeds board "b", which is deleted: restore it first',
    );
    await s.store.apply('b', RESTORE, me);
    await s.store.apply('map', RESTORE, me);
    expect(s.store.storyMapsOf('b')).toEqual(['map']);
  });

  test('cards shown as linked clones elsewhere refuse it, until the host is gone', async () => {
    await boardWithCard('h');
    await s.store.apply(
      'h',
      { type: 'clone.add', clone: { id: 'k', of: { boardId: 'b', cardId: 'b-c' }, laneId: 'lane' } },
      me,
    );
    await expect(s.store.apply('b', DELETE, me)).rejects.toThrow(
      'cards of board "b" are shown as linked clones on "h": remove those clones first',
    );
    // The host may go: its clones go with it, and a change to the card still notes them there.
    await s.store.apply('h', DELETE, me);
    await s.store.apply('b', { type: 'card.update', cardId: 'b-c', patch: { title: 'Renamed' } }, me);
    expect(s.store.changes('h').at(-1)?.command.type).toBe('clone.noted');
    await s.store.apply('b', DELETE, me);
    // Nothing is cloned off, nor linked to, a deleted board.
    await s.store.apply('h', RESTORE, me);
    await expect(
      s.store.apply(
        'h',
        { type: 'clone.add', clone: { id: 'k2', of: { boardId: 'b', cardId: 'b-c' }, laneId: 'lane' } },
        me,
      ),
    ).rejects.toThrow();
    expect(s.store.linkBoard(DEFAULT_CANVAS_ID, 'b')).toBeNull();
  });
});

describe('MCP delete_board and restore_board', () => {
  test('delete and restore as the agent, for the person who asked', async () => {
    await makeBoardAdmin(s.store, 'b', s.user.id);
    const gone = await mcp('delete_board', { board: 'b' });
    expect(gone).toMatchObject({ board: 'b', deleted: true, change: { command: { type: 'board.delete' } } });
    expect(s.store.changes('b').at(-1)!.actor).toMatchObject({ kind: 'agent', agentId: 'claude-1' });
    expect(await mcp('list_boards', {})).toEqual([]);
    const back = await mcp('restore_board', { board: 'b' });
    expect(back).toMatchObject({ board: 'b', deleted: false, url: expect.stringContaining('board=b') });
    expect(listed()).toEqual(['b']);
  });

  test('a member who is not its board admin is told who may', async () => {
    const out = await mcp('delete_board', { board: 'b' });
    expect(out.error).toBe('that needs a board admin of "b"');
  });
});
