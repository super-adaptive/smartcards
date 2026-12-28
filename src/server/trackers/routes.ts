// REST for issue trackers: a board's connection (never its secret) and its import and export runs.

import { type Context, Hono } from 'hono';
import type { Principal } from '../auth/oidc';
import { body } from '../body';
import { TrackerError } from './api';
import type { RunResult, TrackerService } from './service';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** A tracker that failed is the tracker's problem, not the request's: 502, with our own short message. */
async function run(c: Context, go: () => Promise<RunResult>) {
  try {
    const result = await go();
    return c.json(result.error ? { ok: false, ...result } : result, result.error ? 502 : 200, NO_STORE);
  } catch (e) {
    if (e instanceof TrackerError) return c.json({ ok: false, error: e.message }, 502, NO_STORE);
    throw e;
  }
}

/** A call that asks the tracker (its states) answers 502 with our own message when the tracker fails. */
async function ask<T>(c: Context, go: () => Promise<T>) {
  try {
    return c.json(await go(), 200, NO_STORE);
  } catch (e) {
    if (e instanceof TrackerError) return c.json({ ok: false, error: e.message }, 502, NO_STORE);
    throw e;
  }
}

export function createTrackerRoutes(trackers: TrackerService, principalOf: (c: Context) => Principal): Hono {
  const app = new Hono();

  app.get('/trackers', (c) => {
    principalOf(c);
    return c.json(trackers.providers(), 200, NO_STORE);
  });

  app.get('/boards/:id/tracker', async (c) => {
    const principal = principalOf(c);
    const boardId = c.req.param('id');
    const connection = await trackers.connection(principal, boardId);
    return c.json({ connection, health: trackers.health(principal, boardId) }, 200, NO_STORE);
  });

  app.post('/boards/:id/tracker/sync', async (c) =>
    c.json(await trackers.syncNow(principalOf(c), c.req.param('id')), 200, NO_STORE),
  );

  app.put('/boards/:id/tracker', async (c) => {
    const request = await body(c);
    return ask(c, () => trackers.setConnection(principalOf(c), c.req.param('id'), request));
  });

  // The states a target's issues can be in, for the Tracker tab (a POST: it may carry a secret not saved yet).
  app.post('/boards/:id/tracker/states', async (c) => {
    const request = await body(c);
    return ask(c, () => trackers.states(principalOf(c), c.req.param('id'), request));
  });

  app.delete('/boards/:id/tracker', async (c) => {
    const removed = await trackers.removeConnection(principalOf(c), c.req.param('id'));
    return removed ? c.body(null, 204) : c.json({ ok: false, error: 'this board has no tracker connection' }, 404);
  });

  app.post('/boards/:id/tracker/import', async (c) => {
    const request = await body(c);
    return run(c, () => trackers.import(principalOf(c), c.req.param('id'), request));
  });

  app.post('/boards/:id/tracker/export', async (c) => {
    const request = await body(c);
    return run(c, () => trackers.export(principalOf(c), c.req.param('id'), request));
  });

  return app;
}
