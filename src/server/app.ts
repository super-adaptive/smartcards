import { extname } from 'node:path';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { type SSEStreamingApi, stream, streamSSE } from 'hono/streaming';
import { accountKindOf, isOrgAdmin, type User } from '../shared/accounts';
import { boardAccessOf } from '../shared/boardAccess';
import { type BurnupScope, burnup } from '../shared/burnup';
import { DEFAULT_CANVAS_ID } from '../shared/canvas';
import { ICON_PACKS, type IconPack } from '../shared/columns';
import { CommandError } from '../shared/commands';
import { cardHistory } from '../shared/history';
import { DEFAULT_POLICIES, POLICY_VALUES, type Policies } from '../shared/org';
import type { Action } from '../shared/permissions';
import type { BoardRole } from '../shared/roles';
import type { BoardTemplate } from '../shared/templates/model';
import type { Actor, Id } from '../shared/types';
import { auditLines, parseAuditFilter, storeAuditSource } from './audit';
import { createAdminRoutes, orgAdminOnly, sessionOnly } from './auth/admin-routes';
import { type Authorize, createAuthorize, type Scope } from './auth/authorize';
import { GateBusy } from './auth/gate';
import { type Auth, mustChangePassword, type Principal } from './auth/oidc';
import { ensureOnRoster } from './auth/roster';
import { body } from './body';
import type { CreationTarget } from './canvasStore';
import type { LoadedTypes } from './cardTypes/load';
import { writeBoardCommand, writeCanvasCommand } from './commandWrites';
import { createGuards, type Guards } from './guards';
import { storeHistoryLogs } from './historySource';
import { iconSvg, searchPackIcons } from './icons';
import { createImportRoutes } from './import/routes';
import type { LiveHub } from './live/hub';
import type { OrgState } from './org';
import { MAX_SCALE, MIN_SCALE, renderBoard } from './render';
import { serveClient } from './static';
import type { Applied, BoardStore } from './store';
import { createTemplateRoutes } from './templates/routes';
import type { TemplateService } from './templates/service';
import { createTrackerRoutes } from './trackers/routes';
import type { TrackerService } from './trackers/service';
import { createViewRoutes } from './views';

declare module 'hono' {
  interface ContextVariableMap {
    /** Who is signed in: set on every /api and /mcp request (the middleware answers 401 without one). */
    principal?: Principal;
  }
}

export interface AppOptions {
  port: number;
  /** Task 8's MCP handler, mounted at /mcp for every method (Streamable HTTP also uses GET and DELETE). */
  mcp?: (req: Request, principal: Principal) => Promise<Response>;
  /** Absolute path of the built client (dist/); served for non-API GETs, behind the same guards. */
  clientDir?: string;
  /** Where the server is reached when that is not loopback (for example https://board.example.com); its host and origin are allowed too. */
  publicUrl?: string;
  /** The Host and Origin rule; shared with the live socket. Built from `port` and `publicUrl` when not given. */
  guards?: Guards;
  /** Sign-in and sessions, mounted at /auth behind the same guards; every /api and /mcp request needs one or the other. */
  auth: Auth;
  /** Where agents say they are working (`POST /api/boards/:id/presence`). */
  live?: Pick<LiveHub, 'setAgentPresence'>;
  /** The loaded card types, served to the browser under /api/card-types. */
  cardTypes?: LoadedTypes;
  /** The server's one guard, shared with MCP and the live socket; built from the store when not given. */
  authorize?: Authorize;
  /** The organisation's policies and overrides; without it the policies are the defaults and no override exists. */
  org?: OrgState;
  /** Issue tracker connections, import and export; without it those routes are not there. */
  trackers?: TrackerService;
  /** Organisation board templates; without it those routes are not there. */
  templates?: TemplateService;
}

const STATUS = { invalid: 400, forbidden: 403, not_found: 404, conflict: 409 } as const;
const PING_MS = 25_000;
const SIGN_IN = 'sign in required';
const CHANGE_PASSWORD = 'password change required';
/** The sign-in pages' own forms post here as plain HTML forms; everything else takes JSON only. */
const FORM_POSTS = new Set(['/auth/password', '/auth/change-password']);

const fail = (message: string) => ({ ok: false as const, error: message });
const isString = (v: unknown): v is string => typeof v === 'string';

const isId = (v: unknown): v is string => isString(v) && v.trim() !== '';

const badActor = (problem: string) => new CommandError('invalid', `actor${problem}`);

/** A canonical actor built from the body (extra keys dropped); a malformed one is refused naming what is wrong (#57). */
function toActor(a: unknown): Actor {
  if (typeof a !== 'object' || a === null) {
    throw badActor(' is missing: send { kind: "agent", agentId, initiative } or { kind: "person", personId }');
  }
  const o = a as Record<string, unknown>;
  if (o.kind === 'person') {
    if (!isId(o.personId)) throw badActor('.personId is required for a person actor');
    return { kind: 'person', personId: o.personId };
  }
  if (o.kind !== 'agent') throw badActor('.kind must be "agent" or "person"');
  if (!isId(o.agentId)) throw badActor('.agentId is required for an agent actor');
  if (o.initiative === 'self') return { kind: 'agent', agentId: o.agentId, initiative: 'self' };
  if (o.initiative !== 'request') throw badActor(".initiative is required for an agent actor ('request' or 'self')");
  if (!isId(o.onBehalfOf)) throw badActor(".onBehalfOf is required when initiative is 'request'");
  return { kind: 'agent', agentId: o.agentId, initiative: 'request', onBehalfOf: o.onBehalfOf };
}

/** An agent keeps its name and initiative, but who asked is always the token's owner; anything else is the owner in person. */
function tokenActor(raw: unknown, ownerId: string): Actor {
  const isAgent = typeof raw === 'object' && raw !== null && (raw as { kind?: unknown }).kind === 'agent';
  return isAgent ? toActor({ ...raw, onBehalfOf: ownerId }) : { kind: 'person', personId: ownerId };
}

/** A route reached without a principal: the middleware should have answered, so this is a 401 rather than a guess. */
class NotSignedIn extends Error {}

/** Who is signed in on this request; every /api and /mcp route has one. */
function principalOf(c: Context): Principal {
  const principal = c.get('principal');
  if (!principal) throw new NotSignedIn();
  return principal;
}

/** Who a write is by: the token's owner (or their agent), or the signed-in person; a body's person actor is ignored. */
export function requestActor(c: Context, rawActor: unknown): Actor {
  const principal = principalOf(c);
  if (principal.via === 'token') return tokenActor(rawActor, principal.user.id);
  return { kind: 'person', personId: principal.user.id };
}

/** A browser opening a page of the client, rather than an API call or an asset of the page. */
const isPageRequest = (accept: string | undefined, pathname: string) =>
  accept?.includes('text/html') === true && ['', '.html'].includes(extname(pathname));

export function createApp(store: BoardStore, opts: AppOptions): Hono {
  const guards = opts.guards ?? createGuards(opts);
  const { auth, org } = opts;
  const authorize = opts.authorize ?? createAuthorize(store);
  const app = new Hono();

  // For container and load balancer probes, which call by IP: before the Host guard, and it says nothing but "up". The
  // server listens only once its storage is open, and exits when it loses it, so up also means ready.
  app.get('/healthz', (c) => c.json({ ok: true }, 200, { 'Cache-Control': 'no-store' }));

  app.use('*', async (c, next) => {
    if (!guards.hostAllowed(c.req.header('host') ?? null)) return c.json(fail('forbidden host'), 403);
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin !== undefined && !guards.originAllowed(origin)) return c.json(fail('forbidden origin'), 403);
    }
    await next();
  });

  app.use('/api/*', async (c, next) => {
    const principal = await auth.authenticate(c.req.raw);
    if (!principal) return c.json(fail(SIGN_IN), 401);
    if (mustChangePassword(principal)) return c.json(fail(CHANGE_PASSWORD), 403);
    c.set('principal', principal);
    await next();
  });
  // Agents only: a browser session doesn't open this. Every request is checked, before any tool runs.
  app.use('/mcp', async (c, next) => {
    const principal = await auth.authenticateToken(c.req.raw);
    if (!principal) return c.json(fail(SIGN_IN), 401, { 'WWW-Authenticate': 'Bearer' });
    c.set('principal', principal);
    await next();
  });

  app.use('*', async (c, next) => {
    if (['POST', 'PUT', 'PATCH'].includes(c.req.method)) {
      const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
      const formPost = type === 'application/x-www-form-urlencoded' && FORM_POSTS.has(c.req.path);
      // Any site can post a form, so one must carry its Origin, which the guard above has checked against ours.
      if (formPost && c.req.header('origin') === undefined) return c.json(fail('forbidden origin'), 403);
      if (type !== 'application/json' && !formPost) return c.json(fail('content-type must be application/json'), 415);
    }
    await next();
  });

  app.onError((e, c) => {
    if (e instanceof CommandError) return c.json(fail(e.message), STATUS[e.code]);
    if (e instanceof NotSignedIn) return c.json(fail(SIGN_IN), 401);
    if (e instanceof GateBusy) {
      // Too many passwords being hashed at once (an admin creating or resetting accounts): try again shortly.
      c.header('Retry-After', String(e.retryAfterS));
      return c.json(fail('the server is busy checking other passwords; try again in a few seconds'), 503);
    }
    console.error(e);
    return c.json(fail('internal error'), 500);
  });
  app.notFound((c) => c.json(fail('not found'), 404));

  /** A missing board answers as one; its scope is on the canvas it is on. */
  const boardScope = (boardId: Id): Scope => {
    const meta = store.boardMeta(boardId);
    if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
    return { canvasId: meta.canvasId, boardId };
  };
  const canvasScope = (c: Context): Scope => ({ canvasId: c.req.param('id') as Id });
  const boardScopeOf = (c: Context): Scope => boardScope(c.req.param('id') as Id);

  /**
   * Every route asks the guard (design, REST), against the user record of this request, so a role change applies on
   * the next one.
   */
  const guard =
    (action: Action, scopeOf: (c: Context) => Scope): MiddlewareHandler =>
    async (c, next) => {
      authorize.authorize(principalOf(c), scopeOf(c), action);
      await next();
    };

  /** The canvas role and each board's role on a canvas the user reads, for the client's controls (design call 9). */
  const rolesOn = (user: User, canvasId: Id) => {
    const role = authorize.roleOn(user, { canvasId }).canvas;
    const roles: Record<Id, BoardRole> = {};
    for (const b of store.list()) {
      if (b.canvasId !== canvasId) continue;
      const board = authorize.roleOn(user, { canvasId, boardId: b.id }).board;
      if (board) roles[b.id] = board;
    }
    return { canvas: role ? { role } : null, roles };
  };

  /** Who the browser is, read on each call; with `?canvas=` also their role on it and on each of its boards. */
  app.get('/api/me', (c) => {
    const principal = principalOf(c);
    const { user } = principal;
    const headers = { 'Cache-Control': 'no-store' };
    const me = {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        orgAdmin: isOrgAdmin(user),
        kind: accountKindOf(user),
        mustChangePassword: user.mustChangePassword === true,
        // Whether there is a password to change; never the hash itself (R10).
        hasPassword: user.passwordHash !== undefined,
      },
      oidc: auth.oidcLabel ? { label: auth.oidcLabel } : null,
      policies: org?.policies() ?? DEFAULT_POLICIES,
      // Only the signed-in user's own, with what the banner needs.
      override: ((o) => (o ? { id: o.id, until: o.until } : null))(org?.overrideOf(user.id)),
    };
    const canvasId = c.req.query('canvas');
    if (canvasId === undefined) return c.json(me, 200, headers);
    authorize.authorize(principal, { canvasId }, 'read');
    return c.json({ ...me, ...rolesOn(user, canvasId) }, 200, headers);
  });

  // The audit export (C3): an organisation admin's, by browser session or personal token so it can be scripted.
  app.get('/api/audit', orgAdminOnly, async (c) => {
    const filter = parseAuditFilter({
      since: c.req.query('since'),
      until: c.req.query('until'),
      canvas: c.req.query('canvas'),
      board: c.req.query('board'),
    });
    // Awaited before the first byte: a bad id is a 400/404, not a broken stream.
    const lines = await auditLines(storeAuditSource(store), filter);
    c.header('Content-Type', 'application/x-ndjson');
    c.header('Cache-Control', 'no-store');
    return stream(c, async (out) => {
      try {
        for await (const line of lines) await out.write(line);
      } catch (e) {
        // The 200 has gone out, so this can't become a status. A client that went away is no failure; anything else is said.
        if (!out.aborted) console.error('audit export failed part-way', e);
      }
    });
  });

  // The organisation's settings and the emergency override: the organisation admin's, from the flag of this request's account.
  if (org) {
    // As /admin/*: a browser session only (a stolen token must not change them), never cached.
    app.use('/api/org/*', sessionOnly, orgAdminOnly);

    app.put('/api/org/policies', async (c) => {
      const { policy, value } = await body(c);
      if (!isString(policy) || !Object.hasOwn(POLICY_VALUES, policy) || !isString(value)) {
        throw new CommandError('invalid', 'policy and value must name a policy and one of its values');
      }
      await org.setPolicy(principalOf(c).user, policy as keyof Policies, value);
      return c.json(org.policies());
    });

    app.post('/api/org/override', async (c) => {
      const { reason } = await body(c);
      return c.json(await org.startOverride(principalOf(c).user, isString(reason) ? reason : ''), 201);
    });

    app.delete('/api/org/override', async (c) => {
      await org.stopOverride(principalOf(c).user);
      return c.body(null, 204);
    });
  }

  app.get('/api/canvases', (c) => {
    const readable = authorize.readableCanvases(principalOf(c));
    return c.json(store.canvases.list().filter((s) => readable(s.id)));
  });

  // A new canvas is on no canvas yet: creating one follows the `createCanvas` policy, from this request's account.
  const mayCreateCanvas: MiddlewareHandler = async (c, next) => {
    authorize.authorizeNewCanvas(principalOf(c));
    await next();
  };

  app.post('/api/canvases', mayCreateCanvas, async (c) => {
    const { id, name, description, actor: rawActor } = await body(c);
    if (!isString(id) || !isString(name)) throw new CommandError('invalid', 'id and name must be strings');
    if (description !== undefined && !isString(description)) {
      throw new CommandError('invalid', 'description must be a string');
    }
    const actor = requestActor(c, rawActor);
    // Its creator is its only canvas admin (R17).
    const admin = principalOf(c).user.id;
    return c.json(await store.canvases.create(id, name, description ?? '', actor, { admin }), 201);
  });

  app.get('/api/canvases/:id', guard('read', canvasScope), (c) => c.json(store.canvases.get(c.req.param('id'))));

  app.post('/api/canvases/:id/commands', guard('read', canvasScope), async (c) => {
    const { command, actor: rawActor, undo } = await body(c);
    const actor = requestActor(c, rawActor);
    const canvasId = c.req.param('id');
    return c.json(await writeCanvasCommand(store, authorize, principalOf(c), canvasId, command, actor, undo === true));
  });

  // Personal views: `read` on the canvas, and only ever the caller's own. Shared views are canvas commands (above).
  app.route('/api', createViewRoutes(store, authorize));
  // Tracker connections and runs: the service asks the guard itself, so REST and MCP ask the same.
  if (opts.trackers) app.route('/api', createTrackerRoutes(opts.trackers, principalOf));
  // Importing a document (#54): the service asks the guard itself, so REST and MCP ask the same.
  app.route('/api', createImportRoutes(store, authorize, principalOf, requestActor));
  if (opts.templates) app.route('/api', createTemplateRoutes(opts.templates, principalOf));

  /** Every account's name, e-mail, kind and state, for the people pickers: anyone signed in reads it (R19). */
  app.get('/api/people', async (c) => {
    principalOf(c);
    const users = await store.accounts.listUsers();
    return c.json(
      users.map((u) => ({ id: u.id, name: u.name, email: u.email, kind: accountKindOf(u), disabled: u.disabled })),
      200,
      { 'Cache-Control': 'no-store' },
    );
  });

  app.get('/api/canvases/:id/changes', guard('read', canvasScope), (c) => {
    const { afterSeq } = c.req.query();
    let after: number | undefined;
    if (afterSeq !== undefined) {
      after = Number(afterSeq);
      if (afterSeq.trim() === '' || !Number.isInteger(after)) {
        throw new CommandError('invalid', 'afterSeq must be an integer');
      }
    }
    return c.json(store.canvases.changes(c.req.param('id'), { afterSeq: after }));
  });

  app.get('/api/boards', (c) => {
    const canvas = c.req.query('canvas');
    const principal = principalOf(c);
    const readable = authorize.readableCanvases(principal);
    // Archived boards (brainstorm §9) only when asked for: `?archived=1` lists them beside the live ones.
    const boards = c.req.query('archived') === '1' ? store.list() : store.list().filter((b) => !b.archived);
    if (canvas === undefined) return c.json(boards.filter((b) => readable(b.canvasId)));
    authorize.authorize(principal, { canvasId: canvas }, 'read');
    if (!store.canvases.has(canvas)) throw new CommandError('not_found', `canvas "${canvas}" not found`);
    return c.json(boards.filter((b) => b.canvasId === canvas));
  });

  app.post('/api/boards', async (c) => {
    const {
      id,
      title,
      canvasId: rawCanvasId,
      type,
      mainBoardId,
      at,
      template: templateId,
      actor: rawActor,
    } = await body(c);
    if (!isString(id) || !isString(title)) throw new CommandError('invalid', 'id and title must be strings');
    if (rawCanvasId !== undefined && !isString(rawCanvasId)) {
      throw new CommandError('invalid', 'canvasId must be a string');
    }
    if (type !== undefined && !isString(type)) throw new CommandError('invalid', 'type must be a string');
    if (mainBoardId !== undefined && !isString(mainBoardId)) {
      throw new CommandError('invalid', 'mainBoardId must be a string');
    }
    const isPoint = (v: unknown): v is { x: number; y: number } =>
      typeof v === 'object' &&
      v !== null &&
      !Array.isArray(v) &&
      Number.isFinite((v as { x?: unknown }).x) &&
      Number.isFinite((v as { y?: unknown }).y) &&
      typeof (v as { x?: unknown }).x === 'number' &&
      typeof (v as { y?: unknown }).y === 'number';
    if (at !== undefined && !isPoint(at)) throw new CommandError('invalid', 'at must be { x, y } numbers');
    if (templateId !== undefined && !isString(templateId))
      throw new CommandError('invalid', 'template must be a string');
    // The creator is the actor of the board's placement.
    const actor = requestActor(c, rawActor);
    const principal = principalOf(c);
    const canvasId = rawCanvasId ?? DEFAULT_CANVAS_ID;
    // `createBoard` on the canvas under the policy (R17), and for a story map `write` on its main board: asked here, and
    // again first in the canvas turn.
    const check = (target: CreationTarget) => {
      authorize.authorize(principal, { canvasId }, 'createBoard');
      if (target.mainBoardId !== undefined) {
        authorize.authorize(principal, { canvasId, boardId: target.mainBoardId }, 'write');
      }
    };
    check(store.canvases.creationTarget(canvasId, { type, mainBoardId }));
    // Resolved before anything is created: a removed or unknown template is a 404 and no board.
    let template: BoardTemplate | undefined;
    if (templateId !== undefined) {
      if (!opts.templates) throw new CommandError('invalid', 'board templates are not available on this server');
      template = await opts.templates.get(templateId);
    }
    const created = await store.canvases.createBoard(canvasId, id, title, actor, {
      principal: principal.user.id,
      check,
      ...(type !== undefined && { type }),
      ...(mainBoardId !== undefined && { mainBoardId }),
      ...(template && { template }),
      ...(at !== undefined && { at: { x: at.x, y: at.y } }),
    });
    return c.json(created, 201);
  });

  app.get('/api/boards/:id', guard('read', boardScopeOf), async (c) => {
    const boardId = c.req.param('id');
    const principal = principalOf(c);
    // HEAD runs this route too, and must not write. Opening a board is a person's: a token joins on its first write.
    // Only someone who may write there joins its roster.
    if (
      principal.via === 'session' &&
      c.req.method === 'GET' &&
      authorize.may(principal.user, boardScope(boardId), 'write')
    ) {
      try {
        await ensureOnRoster(store, boardId, principal.user);
      } catch (e) {
        if (e instanceof CommandError && e.code === 'not_found') throw e;
        // Seeing the board matters more than being assignable on it; the next open or write tries again.
        console.error(`board "${boardId}": could not add user ${principal.user.id} to the roster`, e);
      }
    }
    return c.json(store.get(boardId));
  });

  app.post('/api/boards/:id/commands', guard('read', boardScopeOf), async (c) => {
    const { command, actor: rawActor, undo } = await body(c);
    const actor = requestActor(c, rawActor);
    // Undo and redo send the same command with `undo: true`, so they are asked the same; the checks are MCP's too.
    const boardId = c.req.param('id');
    return c.json(await writeBoardCommand(store, authorize, principalOf(c), boardId, command, actor, undo === true));
  });

  app.get('/api/card-types', (c) =>
    c.json({ types: opts.cardTypes?.list() ?? [], unavailable: opts.cardTypes?.unavailable ?? [] }),
  );

  app.get('/api/card-types/:id/:file', (c) => {
    const { id, file } = c.req.param();
    const part = file === 'behavior.js' ? 'behavior' : file === 'face.js' ? 'face' : null;
    const source = part ? opts.cardTypes?.module(id, part) : undefined;
    if (!part || source === undefined) return c.json(fail('not found'), 404);
    const etag = opts.cardTypes?.etag(id, part);
    // Compiled once at startup: the browser may keep it, but asks again so a restarted server's new build is used.
    const headers = {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      ...(etag ? { ETag: etag } : {}),
    };
    if (etag && c.req.header('if-none-match') === etag) return c.body(null, 304, headers);
    return c.body(source, 200, headers);
  });

  app.get('/api/icons/search', (c) => {
    const pack = c.req.query('pack');
    const limit = c.req.query('limit') === undefined ? 120 : Number(c.req.query('limit'));
    if (pack !== undefined && !ICON_PACKS.some((p) => p.prefix === pack)) return c.json(fail('unknown icon pack'), 400);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return c.json(fail('limit must be 1 to 500'), 400);
    return c.json(searchPackIcons(c.req.query('q') ?? '', { pack: pack as IconPack | undefined, limit }));
  });

  app.get('/api/icons/:pack/:file', (c) => {
    const { pack, file } = c.req.param();
    const svg = file.endsWith('.svg') ? iconSvg(`${pack}:${file.slice(0, -4)}`) : undefined;
    if (svg === undefined) return c.json(fail('not found'), 404);
    // Drawn as a mask, never run: the policy keeps an SVG opened on its own from doing anything.
    return c.body(svg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
    });
  });

  /** A board as PNG or SVG (#56): for anyone who reads it; the longer side capped, the scale used in X-Render-Scale. */
  app.get('/api/boards/:id/render', guard('read', boardScopeOf), async (c) => {
    const board = store.get(c.req.param('id'));
    const q = c.req.query();
    const format = q.format ?? 'png';
    if (format !== 'png' && format !== 'svg') throw new CommandError('invalid', 'format must be png or svg');
    const scale = q.scale === undefined ? 1 : Number(q.scale);
    if (!Number.isFinite(scale) || scale < MIN_SCALE || scale > MAX_SCALE) {
      throw new CommandError('invalid', `scale must be a number from ${MIN_SCALE} to ${MAX_SCALE}`);
    }
    if (q.problems !== undefined && q.problems !== '0' && q.problems !== '1') {
      throw new CommandError('invalid', 'problems must be 0 or 1');
    }
    const lane = q.lane === undefined ? undefined : board.lanes.find((l) => l.id === q.lane || l.title === q.lane);
    if (q.lane !== undefined && !lane) throw new CommandError('not_found', `lane "${q.lane}" not found`);
    const out = await renderBoard(board, format, scale, { laneId: lane?.id, problems: q.problems === '1' });
    return c.body(out.body as never, 200, {
      'Content-Type': format === 'svg' ? 'image/svg+xml; charset=utf-8' : 'image/png',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'X-Render-Scale': String(out.scale),
    });
  });

  app.post('/api/boards/:id/presence', guard('write', boardScopeOf), async (c) => {
    const live = opts.live;
    if (!live) return c.notFound();
    const { actor: rawActor, cardId, doing } = await body(c);
    const principal = principalOf(c);
    // Presence is an agent's: a person's is their open socket. Only a token can speak for an agent.
    const actor = principal.via === 'token' ? tokenActor(rawActor, principal.user.id) : null;
    if (actor?.kind !== 'agent') throw new CommandError('invalid', 'actor must be an agent');
    if (cardId !== null && !isId(cardId)) throw new CommandError('invalid', 'cardId must be a card id or null');
    if (doing !== undefined && !isString(doing)) throw new CommandError('invalid', 'doing must be a string');
    live.setAgentPresence(c.req.param('id'), actor, cardId, doing);
    return c.json({ ok: true });
  });

  app.get('/api/boards/:id/changes', guard('read', boardScopeOf), (c) => {
    const { afterSeq, since } = c.req.query();
    let after: number | undefined;
    if (afterSeq !== undefined) {
      after = Number(afterSeq);
      if (afterSeq.trim() === '' || !Number.isInteger(after)) {
        throw new CommandError('invalid', 'afterSeq must be an integer');
      }
    }
    return c.json(store.changes(c.req.param('id'), { afterSeq: after, sinceIso: since }));
  });

  app.get('/api/boards/:id/cards/:cardId/history', guard('read', boardScopeOf), (c) => {
    const boardId = c.req.param('id');
    const cardId = c.req.param('cardId');
    const items = cardHistory(storeHistoryLogs(store), boardId, cardId);
    if (!items) throw new CommandError('not_found', `no card "${cardId}" on board "${boardId}"`);
    return c.json(items);
  });

  // A goal's or a lane's burn-up, worked out from the log per request.
  const serveBurnup = (c: Context, scope: BurnupScope) => {
    const { weeks } = c.req.query();
    if (weeks !== undefined && !/^\d{1,2}$/.test(weeks))
      throw new CommandError('invalid', 'weeks must be a whole number');
    const held = store.peek(c.req.param('id')!);
    if (!held) throw new CommandError('not_found', `board "${c.req.param('id')}" not found`);
    const now = new Date().toISOString();
    return c.json(
      burnup(held.board, held.changes, scope, { now, ...(weeks !== undefined && { weeks: Number(weeks) }) }),
    );
  };
  app.get('/api/boards/:id/value-cards/:valueCardId/burnup', guard('read', boardScopeOf), (c) =>
    serveBurnup(c, { valueCardId: c.req.param('valueCardId') }),
  );
  app.get('/api/boards/:id/lanes/:laneId/burnup', guard('read', boardScopeOf), (c) =>
    serveBurnup(c, { laneId: c.req.param('laneId') }),
  );

  app.get('/api/boards/:id/snapshots/:checkInId', guard('read', boardScopeOf), async (c) =>
    c.json(await store.snapshot(c.req.param('id'), c.req.param('checkInId'))),
  );

  app.get('/api/boards/:id/events', guard('read', boardScopeOf), async (c) => {
    // HEAD runs this route and drops the body, so nothing would ever cancel a stream started for it.
    if (c.req.method === 'HEAD') {
      store.get(c.req.param('id'));
      return c.body(null, 200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    }
    // Subscribe before the stream starts so a command landing right after the response headers is not missed.
    const queue: Applied[] = [];
    let wake: (() => void) | null = null;
    let open = true;
    let sse: SSEStreamingApi | undefined;
    let untrack = () => {};
    let unwatchCanvas = () => {};
    const boardId = c.req.param('id');
    const unsubscribe = store.subscribe(boardId, (applied) => {
      queue.push(applied);
      wake?.();
    });
    const close = () => {
      if (!open) return;
      open = false;
      unsubscribe();
      unwatchCanvas();
      untrack();
      wake?.();
      // Aborting also frees a write stuck on a client that stopped reading.
      sse?.abort();
    };
    const principal = principalOf(c);
    const scope = boardScope(boardId);
    let user = principal.user;
    // A canvas that is deleted is when read can be lost (design call 27), apart from a disabled account.
    const stillReads = () => {
      if (!authorize.may(user, scope, 'read')) close();
    };
    // The organisation admin flag lives in accounts: the users screen asks for this after changing it. A failed read closes the
    // stream rather than keep a flag that may be stale: the client reconnects and is authorized again.
    const refresh = async () => {
      const fresh = await auth.accounts.getUser(user.id).catch((e) => {
        close();
        throw e;
      });
      if (!fresh) return close();
      user = fresh;
      stillReads();
    };
    untrack = auth.connections.track(user.id, principal.tokenId, close, refresh, principal.sessionHash);
    // An organisation admin may watch a board of a deleted canvas, which has no changes to watch.
    if (store.canvases.has(scope.canvasId)) unwatchCanvas = store.canvases.subscribe(scope.canvasId, stillReads);
    // Someone disabled while the guard looked them up was not tracked yet, so nothing would close this stream for them.
    const current = await auth.authenticate(c.req.raw).catch((e) => {
      close();
      throw e;
    });
    if (!current) {
      close();
      return c.json(fail(SIGN_IN), 401);
    }
    user = current.user;
    stillReads();
    if (!open) throw new CommandError('not_found', `board "${boardId}" not found`);
    return streamSSE(c, async (stream) => {
      sse = stream;
      stream.onAbort(close);
      let lastWrite = Date.now();
      while (open) {
        const next = queue.shift();
        if (next) {
          await stream.writeSSE({ event: 'change', data: JSON.stringify(next.change) });
          lastWrite = Date.now();
          continue;
        }
        const idle = PING_MS - (Date.now() - lastWrite);
        if (idle <= 0) {
          await stream.write(': ping\n\n');
          lastWrite = Date.now();
          continue;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, idle);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = null;
      }
    });
  });

  app.route('/auth', auth.routes);
  /** A board whose only enabled, non-viewer board admin is this user, read from memory and the accounts now. */
  const lastBoardAdminOf = async (userId: Id): Promise<Id | null> => {
    const users = new Map((await store.accounts.listUsers()).map((u) => [u.id, u]));
    const able = (id: Id) => {
      const u = users.get(id);
      return u !== undefined && !u.disabled && accountKindOf(u) !== 'viewer';
    };
    if (!able(userId)) return null;
    for (const b of store.list()) {
      const { admins } = boardAccessOf(store.boardMeta(b.id) ?? {});
      if (admins.includes(userId) && !admins.some((id) => id !== userId && able(id))) return b.id;
    }
    return null;
  };
  app.route(
    '/api',
    createAdminRoutes(auth, {
      lastBoardAdminOf,
      ...(org && { accountChanged: (user: User, actor: Actor) => org.accountChanged(user, actor) }),
    }),
  );

  const mcp = opts.mcp;
  if (mcp) app.all('/mcp', (c) => mcp(c.req.raw, principalOf(c)));

  const clientDir = opts.clientDir;
  if (clientDir) {
    app.get('*', async (c) => {
      const { pathname, search } = new URL(c.req.url);
      if (pathname === '/api' || pathname.startsWith('/api/') || pathname === '/mcp') return c.notFound();
      if (pathname === '/auth' || pathname.startsWith('/auth/')) return c.notFound();
      // No OAuth here: an MCP client's discovery probe must get a 404, not the shell's HTML.
      if (pathname === '/.well-known' || pathname.startsWith('/.well-known/')) return c.notFound();
      if (isPageRequest(c.req.header('accept'), pathname)) {
        const principal = await auth.authenticate(c.req.raw);
        const returnTo = encodeURIComponent(pathname + search);
        if (!principal) return c.redirect(`/auth/login?returnTo=${returnTo}`);
        if (mustChangePassword(principal)) return c.redirect(`/auth/change-password?returnTo=${returnTo}`);
      }
      return (await serveClient(clientDir, pathname)) ?? c.notFound();
    });
  }

  return app;
}
