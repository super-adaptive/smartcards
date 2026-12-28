// REST for importing a document (#54): into a board, or as a new board on a canvas. `dry_run: true` is the preview.

import { type Context, Hono } from 'hono';
import type { Actor } from '../../shared/types';
import type { Authorize } from '../auth/authorize';
import type { Principal } from '../auth/oidc';
import { body } from '../body';
import type { BoardStore } from '../store';
import { type ImportResult, importIntoBoard, importNewBoard } from './service';

const NO_STORE = { 'Cache-Control': 'no-store' };

const answer = (c: Context, r: ImportResult, created = false) =>
  c.json({ ...r.plan, change: r.change }, created ? 201 : 200, NO_STORE);

export function createImportRoutes(
  store: BoardStore,
  authorize: Authorize,
  principalOf: (c: Context) => Principal,
  actorOf: (c: Context, raw: unknown) => Actor,
): Hono {
  const app = new Hono();

  app.post('/boards/:id/import', async (c) => {
    const raw = await body(c);
    const principal = principalOf(c);
    const r = await importIntoBoard(store, authorize, principal, c.req.param('id'), raw, actorOf(c, raw.actor));
    return answer(c, r);
  });

  app.post('/canvases/:id/import', async (c) => {
    const raw = await body(c);
    const principal = principalOf(c);
    const r = await importNewBoard(store, authorize, principal, c.req.param('id'), raw, actorOf(c, raw.actor));
    return answer(c, r, r.plan.applied);
  });

  return app;
}
