import { afterEach, expect, test } from 'bun:test';
import { applyCommand } from '../src/shared/commands';
import { createBoard } from '../src/shared/defaults';
import { startCrowd } from './simulate-lib';

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));

/** A server that answers like the real one for everything the crowd asks before its sockets, and refuses the sockets. */
function stub(log: string[]) {
  const ctx = {
    actor: { kind: 'agent', agentId: 't', initiative: 'self' } as const,
    now: '2026-11-10T08:00:00.000Z',
    newId: () => 'x',
  };
  const withLane = applyCommand(
    createBoard('b1', 'B'),
    { type: 'lane.create', lane: { id: 'l1', title: 'L' } },
    ctx,
  ).board;
  const board = applyCommand(
    withLane,
    { type: 'card.create', card: { id: 'c1', laneId: 'l1', title: 'C', statusId: 'in-progress', x: 0, y: 0 } },
    ctx,
  ).board;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      log.push(`${req.method} ${pathname}`);
      if (pathname === '/auth/password') {
        return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': 'sab_session=s; Path=/' } });
      }
      if (pathname === '/api/me') return json({ user: { id: 'u-x' } });
      if (pathname === '/api/boards/b1') return json(board);
      if (pathname === '/api/canvases/default/commands') return json({});
      if (pathname === '/api/tokens' && req.method === 'POST')
        return json({ secret: 'sat_x', token: { id: 't1' } }, 201);
      if (pathname === '/api/tokens/t1') return new Response(null, { status: 204 });
      return json({ ok: false }, 404);
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

test('a crowd that fails after its token was made revokes the token before it rethrows', async () => {
  const log: string[] = [];
  const baseUrl = stub(log);
  await expect(startCrowd({ baseUrl, board: 'b1', roamers: 1, draggers: 1 })).rejects.toThrow('no user could connect');
  expect(log).toContain('POST /api/tokens');
  expect(log).toContain('DELETE /api/tokens/t1');
  // The token is the last thing made: nothing but the sockets came between it and the failure.
  expect(log.indexOf('POST /api/tokens')).toBeGreaterThan(log.lastIndexOf('POST /api/canvases/default/commands'));
});
