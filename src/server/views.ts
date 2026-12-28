import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { CommandError, UNSAFE_KEYS } from '../shared/commands';
import { normalizeFilter } from '../shared/filters';
import type { Id } from '../shared/types';
import {
  checkTargetExists,
  cleanFilter,
  cleanLevel,
  cleanTarget,
  type PersonalView,
  type ViewLevel,
  viewShapeErrors,
  viewWorld,
} from '../shared/views';
import type { Authorize } from './auth/authorize';
import { body } from './body';
import type { BoardStore } from './store';

/** A request without a principal, which the /api middleware never lets through: it has nobody to keep views for. */
export const PERSONAL_VIEWS_NEED_LOGIN = 'personal views need login';

const PATCHABLE = ['name', 'target', 'filter', 'level'] as const;
type Fields = Pick<PersonalView, 'name' | 'target' | 'filter'> & { level?: ViewLevel };

/** One person's views on one canvas: what the REST routes and MCP both work on (design, Personal views). */
export interface PersonalViews {
  /** Ordered by id, unavailable ones included: whoever shows them splits them. */
  list(): Promise<PersonalView[]>;
  /** `{ name, target, filter?, level? }`; any other key is ignored, so an owner or id sent along is never used. */
  create(input: Record<string, unknown>): Promise<PersonalView>;
  /** A patch of `name`, `target`, `filter` and `level` (`null` removes it), at least one; `not_found` when the owner has no such view here. */
  update(viewId: Id, patch: Record<string, unknown>): Promise<PersonalView>;
  remove(viewId: Id): Promise<void>;
}

/**
 * The name trimmed, the target, filter and level cleaned as `view.add` cleans them, refused with the shared shape checks.
 * A level that is absent or `null` is left out of the fields, never stored as a key.
 */
function fieldsOf(given: Record<string, unknown>): Fields {
  const fields = {
    name: typeof given.name === 'string' ? given.name.trim() : given.name,
    target: cleanTarget(given.target),
    filter: cleanFilter(given.filter),
    ...(given.level === undefined || given.level === null ? {} : { level: cleanLevel(given.level) }),
  };
  const errors = viewShapeErrors(fields);
  if (errors.length) throw new CommandError('invalid', errors.join('; '));
  const valid = fields as Fields;
  const board = valid.filter?.board;
  if (board) board.state = normalizeFilter(board.state);
  return valid;
}

/** Each owner's writes, one at a time per store, so a change can never bring back a view a delete just removed. */
const queues = new WeakMap<BoardStore, Map<Id, Promise<void>>>();

function oneAtATime<T>(store: BoardStore, ownerId: Id, write: () => Promise<T>): Promise<T> {
  const owners = queues.get(store) ?? new Map<Id, Promise<void>>();
  queues.set(store, owners);
  const run = (owners.get(ownerId) ?? Promise.resolve()).then(write);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  owners.set(ownerId, tail);
  void tail.then(() => {
    if (owners.get(ownerId) === tail) owners.delete(ownerId);
  });
  return run;
}

/**
 * The views `ownerId` keeps on `canvasId`. The caller has already been allowed to read that canvas; the owner is always
 * the session's or the token's user, so nobody reaches another person's views through it.
 */
export function personalViews(store: BoardStore, ownerId: Id, canvasId: Id): PersonalViews {
  // An organisation admin may read any canvas id; one that doesn't exist has no views.
  const canvasExists = () => {
    if (!store.canvases.has(canvasId)) throw new CommandError('not_found', `canvas "${canvasId}" not found`);
  };
  const world = () =>
    viewWorld(
      store.canvases.get(canvasId),
      store.framesOnCanvas(canvasId).map((f) => f.id),
      (boardId) => store.lanesOnCanvas(canvasId, boardId),
    );
  const own = async (viewId: Id): Promise<PersonalView> => {
    const view = (await store.accounts.listViews(ownerId, canvasId)).find((v) => v.id === viewId);
    if (!view) throw new CommandError('not_found', `view "${viewId}" not found`);
    return view;
  };

  return {
    async list() {
      canvasExists();
      return store.accounts.listViews(ownerId, canvasId);
    },

    async create(input) {
      canvasExists();
      const fields = fieldsOf(input);
      checkTargetExists(fields.target, undefined, world());
      const view: PersonalView = { id: store.newId(), ownerId, canvasId, ...fields, updatedAt: store.now() };
      await oneAtATime(store, ownerId, () => store.accounts.putView(view));
      return view;
    },

    async update(viewId, patch) {
      canvasExists();
      const keys = Object.keys(patch);
      for (const key of keys) {
        if (UNSAFE_KEYS.includes(key) || !(PATCHABLE as readonly string[]).includes(key)) {
          throw new CommandError('invalid', `view field "${key}" cannot be patched`);
        }
      }
      if (keys.length === 0) {
        throw new CommandError('invalid', 'view patch needs at least one of name, target, filter, level');
      }
      return oneAtATime(store, ownerId, async () => {
        const stored = await own(viewId);
        const fields = fieldsOf({
          name: stored.name,
          target: stored.target,
          filter: stored.filter,
          level: stored.level,
          ...patch,
        });
        // As for `view.update`, only a target being saved must exist: renaming a view whose lane is gone still works.
        if (Object.hasOwn(patch, 'target')) checkTargetExists(fields.target, undefined, world());
        // `fields` lacks a removed or absent level, so spreading it over `stored` would keep the old one.
        const { level: _old, ...kept } = stored;
        const view: PersonalView = { ...kept, ...fields, updatedAt: store.now() };
        await store.accounts.putView(view);
        return view;
      });
    },

    async remove(viewId) {
      canvasExists();
      await oneAtATime(store, ownerId, async () => {
        await own(viewId);
        await store.accounts.deleteView(ownerId, viewId);
      });
    },
  };
}

/** The most bytes a personal-view request may carry. */
const MAX_VIEW_BODY = 256 * 1024;

/**
 * `GET/POST /api/canvases/:id/my-views`, `PATCH/DELETE /api/canvases/:id/my-views/:viewId`: `read` on the canvas from
 * the guard (no role is 404, as on every canvas route), then only ever the caller's own views.
 */
export function createViewRoutes(store: BoardStore, authorize: Authorize): Hono {
  const routes = new Hono();
  // A view is small (names and a few ids); 256 KB is far above any real one and keeps a request from being huge.
  const small = bodyLimit({
    maxSize: MAX_VIEW_BODY,
    onError: (c) => c.json({ error: 'request body too large' }, 413),
  });
  routes.use('/canvases/:id/my-views', small);
  routes.use('/canvases/:id/my-views/:viewId', small);

  const mine = (c: Context): PersonalViews => {
    const principal = c.get('principal');
    if (!principal) throw new CommandError('not_found', PERSONAL_VIEWS_NEED_LOGIN);
    const canvasId = c.req.param('id') as Id;
    authorize.authorize(principal, { canvasId }, 'read');
    return personalViews(store, principal.user.id, canvasId);
  };

  routes.get('/canvases/:id/my-views', async (c) => c.json(await mine(c).list()));
  routes.post('/canvases/:id/my-views', async (c) => {
    const views = mine(c);
    return c.json(await views.create(await body(c)), 201);
  });
  routes.patch('/canvases/:id/my-views/:viewId', async (c) => {
    const views = mine(c);
    return c.json(await views.update(c.req.param('viewId'), await body(c)));
  });
  routes.delete('/canvases/:id/my-views/:viewId', async (c) => {
    await mine(c).remove(c.req.param('viewId'));
    return c.body(null, 204);
  });
  return routes;
}
