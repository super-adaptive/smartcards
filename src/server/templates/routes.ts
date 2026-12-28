// REST for organisation board templates; the service asks who may do what.

import type { Context } from 'hono';
import { Hono } from 'hono';
import { CommandError } from '../../shared/commands';
import { templateOutline } from '../../shared/templates/model';
import type { Actor } from '../../shared/types';
import { requestActor } from '../app';
import type { Principal } from '../auth/oidc';
import { body } from '../body';
import type { TemplateService } from './service';

const NO_STORE = { 'Cache-Control': 'no-store' };

export function createTemplateRoutes(templates: TemplateService, principalOf: (c: Context) => Principal): Hono {
  const app = new Hono();
  const actorOf = (c: Context, raw: unknown): Actor => requestActor(c, raw);
  const str = (v: unknown, what: string) => {
    if (typeof v !== 'string') throw new CommandError('invalid', `${what} must be a string`);
    return v;
  };

  app.get('/templates', async (c) => {
    principalOf(c);
    const list = await templates.list();
    return c.json(
      list.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        boardType: t.boardType,
        version: t.version,
        builtIn: t.builtIn === true,
        outline: templateOutline(t),
      })),
      200,
      NO_STORE,
    );
  });

  app.get('/templates/:id', async (c) => {
    principalOf(c);
    return c.json(await templates.get(c.req.param('id')), 200, NO_STORE);
  });

  app.post('/templates', async (c) => {
    const p = principalOf(c);
    const b = await body(c);
    const t = await templates.save(
      p,
      {
        fromBoard: str(b.fromBoard, 'fromBoard'),
        name: str(b.name, 'name'),
        ...(b.description !== undefined && { description: str(b.description, 'description') }),
      },
      actorOf(c, b.actor),
    );
    return c.json(t, 201, NO_STORE);
  });

  app.put('/templates/:id', async (c) => {
    const p = principalOf(c);
    const b = await body(c);
    return c.json(
      await templates.replace(p, c.req.param('id'), str(b.fromBoard, 'fromBoard'), actorOf(c, b.actor)),
      200,
      NO_STORE,
    );
  });

  app.patch('/templates/:id', async (c) => {
    const p = principalOf(c);
    const b = await body(c);
    const patch = {
      ...(b.name !== undefined && { name: str(b.name, 'name') }),
      ...(b.description !== undefined && { description: str(b.description, 'description') }),
    };
    return c.json(await templates.update(p, c.req.param('id'), patch, actorOf(c, b.actor)), 200, NO_STORE);
  });

  app.delete('/templates/:id', async (c) => {
    const p = principalOf(c);
    await templates.remove(p, c.req.param('id'), actorOf(c, undefined));
    return c.body(null, 204);
  });

  return app;
}
