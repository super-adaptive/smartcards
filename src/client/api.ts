import { useEffect, useMemo, useState } from 'react';
import type { AccountKind } from '../shared/accounts';
import type { BoardTypeId } from '../shared/boardTypes/api';
import type { Burnup, BurnupScope } from '../shared/burnup';
import type { CanvasChangeEntry, CanvasCommand, CanvasDoc, CanvasSummary } from '../shared/canvas';
import type { CheckInSummary } from '../shared/checkin';
import type { IconPack } from '../shared/columns';
import { changedCardIds } from '../shared/derive';
import type { Columns, ImportPlan, Subheadings } from '../shared/documentImport';
import type { HistoryItem } from '../shared/history';
import { slugOf } from '../shared/ids';
import type { Policies } from '../shared/org';
import { ROLE_DENIED } from '../shared/permissions';
import type { BoardRole, CanvasRole } from '../shared/roles';
import { STORY_MAP_TYPE, storyMapId } from '../shared/storyMap';
import type { PublicConnection, SyncHealth, TrackerMapping, TrackerState, TrackerSync } from '../shared/trackers';
import type { Actor, Board, ChangeEntry, Command, Id } from '../shared/types';
import type { PersonalView, ViewLevel } from '../shared/views';
import { useStableSet } from './useStableSet';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Where the browser goes to sign in; a seam so tests can watch it instead of navigating. */
export const login = {
  go: (returnTo: string) => window.location.assign(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`),
  signedOut: () => window.location.assign('/auth/signed-out'),
  /** A flagged password session may only change its password (dev, where Vite and not the server serves the pages). */
  changePassword: (returnTo: string) =>
    window.location.assign(`/auth/change-password?returnTo=${encodeURIComponent(returnTo)}`),
};

const roleDeniedListeners = new Set<() => void>();

/** Called on every 403 for the role: the roles shown are older than the server's, so they are read again. */
export function onRoleDenied(fn: () => void): () => void {
  roleDeniedListeners.add(fn);
  return () => {
    roleDeniedListeners.delete(fn);
  };
}

const PASSWORD_CHANGE_REQUIRED = 'password change required';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => null);
  // No session (or none any more): sign in again and come back to this page.
  if (res.status === 401) login.go(window.location.pathname + window.location.search);
  if (res.status === 403 && (body as { error?: string } | null)?.error === PASSWORD_CHANGE_REQUIRED)
    login.changePassword(window.location.pathname + window.location.search);
  if (!res.ok) {
    const error = new ApiError(res.status, (body as { error?: string } | null)?.error ?? res.statusText);
    if (isRoleDenied(error)) for (const fn of roleDeniedListeners) fn();
    throw error;
  }
  return body as T;
}

// The controls follow the role without a refresh, so the refused change is all there is to say.
const ROLE_CHANGED = 'Your role has changed: this was not saved.';

const isRoleDenied = (e: Error) => e instanceof ApiError && e.status === 403 && e.message === ROLE_DENIED;

/** What to show for a failed request: a 403 for the role means it changed since the controls were drawn. */
export function errorText(e: Error): string {
  return isRoleDenied(e) ? ROLE_CHANGED : e.message;
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** Who is signed in, whether they are an organisation admin, and with `?canvas=` their role on it and on each of its boards. */
export interface Me {
  /** The organisation's policies (the server always sends them). */
  policies?: Policies;
  user: {
    id: Id;
    name: string;
    email: string | null;
    orgAdmin: boolean;
    kind: AccountKind;
    /** The account must set a new password at its next password sign-in. */
    mustChangePassword: boolean;
    /** The account has a password held here, so it can change it. */
    hasPassword: boolean;
  };
  /** The identity provider's label, for "Sign in with …"; null when there is none. */
  oidc: { label: string } | null;
  /** With `?canvas=`: the role on each board of the canvas. */
  roles?: Record<Id, BoardRole>;
  /** With `?canvas=`: the role on the canvas, null for none. */
  canvas?: { role: CanvasRole } | null;
  /** The signed-in account's own emergency override while one is on; null or absent without one. */
  override?: { id: Id; until: string } | null;
}

/** With a canvas, also the role on it and on each of its boards. */
export const fetchMe = (canvasId?: Id): Promise<Me> =>
  request<Me>(canvasId === undefined ? '/api/me' : `/api/me?canvas=${encodeURIComponent(canvasId)}`, {
    cache: 'no-store',
  });

/** Rejects when the session may still be there, so nothing claims to be signed out when it isn't. */
export async function signOut(): Promise<void> {
  const res = await fetch('/auth/logout', post({}));
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  login.signedOut();
}

export interface BoardSummary {
  id: Id;
  title: string;
  canvasId: Id;
  /** The board's type; absent is `main`. */
  type?: BoardTypeId;
  /** Hidden from the canvas (§9); only `?archived=1` lists such boards. */
  archived?: boolean;
}

export const fetchBoards = () => request<BoardSummary[]>('/api/boards');
/** The boards of one canvas. */
export const fetchCanvasBoards = (canvasId: Id) =>
  request<BoardSummary[]>(`/api/boards?canvas=${encodeURIComponent(canvasId)}`);
/** The archived boards of one canvas, for the canvas menu's "Archived boards". */
export const fetchArchivedBoards = (canvasId: Id) =>
  request<BoardSummary[]>(`/api/boards?canvas=${encodeURIComponent(canvasId)}&archived=1`).then((list) =>
    list.filter((b) => b.archived),
  );
export const fetchCanvases = () => request<CanvasSummary[]>('/api/canvases');

/** Pack icons whose name holds `q`, in one pack or all of them (`GET /api/icons/search`). */
export const searchIconPacks = (q: string, pack?: IconPack, signal?: AbortSignal) =>
  request<{ ids: string[]; more: number }>(
    `/api/icons/search?${new URLSearchParams({ q, ...(pack ? { pack } : {}) })}`,
    {
      signal,
    },
  );
export const fetchCanvas = (canvasId: Id) => request<CanvasDoc>(`/api/canvases/${encodeURIComponent(canvasId)}`);
/** The creator becomes the board's only admin (the server does it in the same write). */
export { slugOf };
export const createBoard = (
  id: Id,
  title: string,
  canvasId?: Id,
  at?: { x: number; y: number },
  type?: BoardTypeId,
  template?: Id,
) =>
  request<Board>(
    '/api/boards',
    post({
      id,
      title,
      ...(canvasId ? { canvasId } : {}),
      ...(at ? { at } : {}),
      ...(type ? { type } : {}),
      ...(template ? { template } : {}),
    }),
  );

/** A board template as the list shows it: its outline stands for its setup. */
export interface TemplateSummary {
  id: Id;
  name: string;
  description: string;
  boardType: 'main';
  version: number;
  builtIn: boolean;
  outline: { lanes: string[]; types: string[] };
}
/** What a template write answers with (the full template; the outline is the list's). */
export type TemplateWritten = Pick<TemplateSummary, 'id' | 'name' | 'description' | 'version'>;
const templatePath = (id: Id) => `/api/templates/${encodeURIComponent(id)}`;
/** Built-ins first. */
export const fetchTemplates = () => request<TemplateSummary[]>('/api/templates', { cache: 'no-store' });
/** Saves `fromBoard`'s setup as a new template (organisation admin). */
export const saveTemplate = (fromBoard: Id, name: string, description: string) =>
  request<TemplateWritten>('/api/templates', post({ fromBoard, name, description }));
/** Replaces a template's setup with `fromBoard`'s; its version goes up by one. */
export const replaceTemplate = (id: Id, fromBoard: Id) =>
  request<TemplateWritten>(templatePath(id), { ...post({ fromBoard }), method: 'PUT' });
export const updateTemplate = (id: Id, patch: { name?: string; description?: string }) =>
  request<TemplateWritten>(templatePath(id), { ...post(patch), method: 'PATCH' });
export const removeTemplate = (id: Id) => request<null>(templatePath(id), { method: 'DELETE' });
/**
 * Makes a canvas named `name`; its id is the name as a slug ("canvas" for a name with no letters or digits), and when
 * that id is taken (409) the next one, `<slug>-2`, `<slug>-3`, and so on. The creator becomes its only canvas admin. A
 * new canvas has no boards and no changes.
 */
export async function createCanvas(name: string): Promise<CanvasSummary> {
  const trimmed = name.trim();
  const slug = slugOf(trimmed, 'canvas');
  for (let attempt = 1; ; attempt++) {
    const id = attempt === 1 ? slug : `${slug}-${attempt}`;
    try {
      const doc = await request<CanvasDoc>('/api/canvases', post({ id, name: trimmed }));
      return {
        id: doc.id,
        name: doc.name,
        description: doc.description,
        version: doc.version,
        boards: 0,
        changedAt: null,
      };
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || attempt >= 20) throw e;
    }
  }
}
/**
 * Makes the story map of a main board, in its canvas, with the same access: id `<mainId>-map` (`storyMapId`; the next
 * free one when the server says it is taken), titled "<main title> story map". Anything else the server refuses is said.
 */
export async function createStoryMap(
  main: Pick<Board, 'id' | 'title' | 'canvasId'>,
  taken: ReadonlySet<Id>,
): Promise<Board> {
  const tried = new Set(taken);
  for (let attempt = 0; ; attempt++) {
    const id = storyMapId(main.id, tried);
    try {
      return await request<Board>(
        '/api/boards',
        post({
          id,
          title: `${main.title} story map`,
          ...(main.canvasId ? { canvasId: main.canvasId } : {}),
          type: STORY_MAP_TYPE,
          mainBoardId: main.id,
        }),
      );
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
      // Someone made this board's story map a moment ago: that is the one to go to.
      const existing = /already has a story map: "([^"]+)"/.exec(e.message)?.[1];
      if (existing) return fetchBoard(existing);
      // An id is taken somewhere this view does not list (another canvas): the next one. Any other conflict is said.
      if (!/already exists/.test(e.message) || attempt >= 9) throw e;
      tried.add(id);
    }
  }
}
export const fetchBoard = (boardId: Id) => request<Board>(`/api/boards/${encodeURIComponent(boardId)}`);

/** What a personal view is made of; the server fills its id, owner, canvas and time. */
export type MyViewInput = Pick<PersonalView, 'name' | 'target' | 'filter' | 'level'>;
/** A change to a personal view; `level: null` removes its level. */
export type MyViewPatch = Partial<Omit<MyViewInput, 'level'>> & { level?: ViewLevel | null };
const myViews = (canvasId: Id, viewId?: Id) =>
  `/api/canvases/${encodeURIComponent(canvasId)}/my-views${viewId === undefined ? '' : `/${encodeURIComponent(viewId)}`}`;
/** The signed-in user's own views on a canvas, unavailable ones included. */
export const fetchMyViews = (canvasId: Id) => request<PersonalView[]>(myViews(canvasId), { cache: 'no-store' });
export const createMyView = (canvasId: Id, view: MyViewInput) => request<PersonalView>(myViews(canvasId), post(view));
export const patchMyView = (canvasId: Id, viewId: Id, patch: MyViewPatch) =>
  request<PersonalView>(myViews(canvasId, viewId), { ...post(patch), method: 'PATCH' });
export const deleteMyView = (canvasId: Id, viewId: Id) =>
  request<null>(myViews(canvasId, viewId), { method: 'DELETE' });

export interface UserRow {
  id: Id;
  name: string;
  email: string | null;
  orgAdmin: boolean;
  kind: AccountKind;
  disabled: boolean;
  mustChangePassword: boolean;
  /** Signs in with a password held here; only such an account's password can be reset. */
  local: boolean;
  lastLoginAt: string;
}

export interface TokenRow {
  id: Id;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** The only answer that ever holds a token's secret. */
export interface NewToken {
  token: TokenRow;
  secret: string;
  mcpUrl: string;
}

export const fetchUsers = () => request<UserRow[]>('/api/admin/users', { cache: 'no-store' });
export const updateUser = (id: Id, patch: { orgAdmin?: boolean; disabled?: boolean }) =>
  request<UserRow>(`/api/admin/users/${encodeURIComponent(id)}`, { ...post(patch), method: 'PATCH' });
/** A viewer-kind account never holds more than VIEWER; sent on its own. */
export const setKind = (id: Id, kind: AccountKind) =>
  request<UserRow>(`/api/admin/users/${encodeURIComponent(id)}`, { ...post({ kind }), method: 'PATCH' });
/** A local account that must change this password at its first sign-in. */
export const createUser = (user: { email: string; name: string; password: string; kind: AccountKind }) =>
  request<UserRow>('/api/admin/users', post(user));
/** A new password the user must change at their next sign-in; their sessions end. */
export const resetPassword = (id: Id, password: string) =>
  request<null>(`/api/admin/users/${encodeURIComponent(id)}/password`, post({ password }));
/** Your own password; your other sessions end, this one goes on. */
export const changePassword = (current: string, next: string) =>
  request<null>('/api/me/password', post({ current, next }));
/** Everyone with an account, for the people pickers: anyone signed in reads it. */
export interface Person {
  id: Id;
  name: string;
  email: string | null;
  kind: AccountKind;
  disabled: boolean;
}
export const fetchPeople = () => request<Person[]>('/api/people', { cache: 'no-store' });
/** Sets one organisation policy; answers all of them. An organisation admin's. */
export const setPolicy = (policy: keyof Policies, value: string) =>
  request<Policies>('/api/org/policies', { ...post({ policy, value }), method: 'PUT' });
/** Switches the emergency override on for one hour; the reason is logged with every change made meanwhile. */
export const startOverride = (reason: string) =>
  request<{ id: Id; until: string }>('/api/org/override', post({ reason }));
export const stopOverride = () => request<null>('/api/org/override', { method: 'DELETE' });
export const fetchUserTokens = (id: Id) =>
  request<TokenRow[]>(`/api/admin/users/${encodeURIComponent(id)}/tokens`, { cache: 'no-store' });
export const fetchTokens = () => request<TokenRow[]>('/api/tokens', { cache: 'no-store' });
export const createToken = (name: string) => request<NewToken>('/api/tokens', post({ name }));
export const revokeToken = (id: Id) => request<null>(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });

/** `undo` marks the stored inverse of an earlier change (undo or redo): the server applies it without card type reactions. */
/** A board's tracker connection and its runs. The secret goes up once and never comes back. */
export interface TrackerRun {
  created: number;
  updated: number;
  unchanged: number;
  skipped: { cardId?: Id; key?: string; reason: string }[];
  seq: number | null;
  error?: string;
}
const trackerPath = (boardId: Id) => `/api/boards/${encodeURIComponent(boardId)}/tracker`;
export const fetchTrackerProviders = () =>
  request<{ id: string; label: string }[]>('/api/trackers', { cache: 'no-store' });
export const fetchTracker = (boardId: Id) =>
  request<{ connection: PublicConnection | null; health: SyncHealth | null }>(trackerPath(boardId), {
    cache: 'no-store',
  });
export const saveTracker = (
  boardId: Id,
  connection: { provider: string; target: string; mapping: TrackerMapping; sync: TrackerSync | null; secret?: string },
) => request<PublicConnection>(trackerPath(boardId), { ...post(connection), method: 'PUT' });
export const removeTracker = (boardId: Id) => request<null>(trackerPath(boardId), { method: 'DELETE' });
/** The states a target's issues can be in (a board admin's): with the secret typed in, or the saved one for the target. */
export const fetchTrackerStates = (boardId: Id, body: { provider: string; target: string; secret?: string }) =>
  request<TrackerState[]>(`${trackerPath(boardId)}/states`, post(body));
export const runTrackerImport = (boardId: Id, body: { query?: { state?: 'open' | 'closed' | 'all' }; laneId?: Id }) =>
  request<TrackerRun>(`${trackerPath(boardId)}/import`, post(body));
export const runTrackerSync = (boardId: Id) => request<SyncHealth>(`${trackerPath(boardId)}/sync`, post({}));
export const runTrackerExport = (boardId: Id, body: { cardIds: Id[] } | { laneId: Id }) =>
  request<TrackerRun>(`${trackerPath(boardId)}/export`, post(body));

/** Where a document import goes (#54): into a board, or as a new board on a canvas (at a point of it). */
export type ImportTarget = { boardId: Id } | { canvasId: Id; at?: { x: number; y: number } };
export interface ImportRequest {
  markdown: string;
  title?: string;
  columns?: Columns;
  subheadings: Subheadings;
  dry_run: boolean;
}
/** The plan, and the written change for the undo stack (null on a preview or when nothing changed). */
export type ImportAnswer = ImportPlan & { change: { seq: number; inverse: Command | null } | null };
export function importDocument(target: ImportTarget, body: ImportRequest): Promise<ImportAnswer> {
  const path =
    'boardId' in target
      ? `/api/boards/${encodeURIComponent(target.boardId)}/import`
      : `/api/canvases/${encodeURIComponent(target.canvasId)}/import`;
  return request<ImportAnswer>(path, post({ ...body, ...('at' in target && target.at ? { at: target.at } : {}) }));
}

export interface SendOptions {
  undo?: boolean;
}

export function sendCommand(boardId: Id, command: Command, actor: Actor, opts: SendOptions = {}) {
  return request<{ board: Board; change: ChangeEntry; summary?: CheckInSummary }>(
    `/api/boards/${encodeURIComponent(boardId)}/commands`,
    post({ command, actor, ...(opts.undo ? { undo: true } : {}) }),
  );
}

/** `undo` as for boards; canvas commands have no reactions, so for now the server has nothing to skip. */
export function sendCanvasCommand(canvasId: Id, command: CanvasCommand, actor: Actor, opts: SendOptions = {}) {
  return request<{ doc: CanvasDoc; change: CanvasChangeEntry }>(
    `/api/canvases/${encodeURIComponent(canvasId)}/commands`,
    post({ command, actor, ...(opts.undo ? { undo: true } : {}) }),
  );
}

export function fetchChanges(boardId: Id, opts: { afterSeq?: number; since?: string } = {}) {
  const q = new URLSearchParams();
  if (opts.afterSeq !== undefined) q.set('afterSeq', String(opts.afterSeq));
  if (opts.since !== undefined) q.set('since', opts.since);
  const qs = q.size ? `?${q}` : '';
  return request<ChangeEntry[]>(`/api/boards/${encodeURIComponent(boardId)}/changes${qs}`);
}

/** Everything the logs say happened to one card, newest first (derived on the server; nothing extra is stored). */
export function fetchCardHistory(boardId: Id, cardId: Id) {
  return request<HistoryItem[]>(
    `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/history`,
  );
}

/** A goal's or a lane's burn-up, worked out on the server from the board's log (nothing extra is stored). */
export function fetchBurnup(boardId: Id, scope: BurnupScope, weeks?: number) {
  const qs = weeks === undefined ? '' : `?weeks=${weeks}`;
  const of =
    'valueCardId' in scope
      ? `value-cards/${encodeURIComponent(scope.valueCardId)}`
      : `lanes/${encodeURIComponent(scope.laneId)}`;
  return request<Burnup>(`/api/boards/${encodeURIComponent(boardId)}/${of}/burnup${qs}`);
}

/** `live` is false for entries replayed from /changes after a (re)connect: they are history, not news. */
export type ChangeListener = (before: Board, after: Board, entry: ChangeEntry, meta: { live: boolean }) => void;

/**
 * Cards touched since `since`. The server is asked for the window whenever it moves and after every board refetch
 * (`syncTick`), because the live `changes` of a board feed can have gaps; entries streamed in meanwhile are merged in.
 */
export function useChangedIds(boardId: Id, since: string | null, live: ChangeEntry[], syncTick: number): Set<Id> {
  const [fetched, setFetched] = useState<ChangeEntry[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: syncTick only re-triggers the fetch
  useEffect(() => {
    if (!since) {
      setFetched([]);
      return;
    }
    let current = true;
    fetchChanges(boardId, { since })
      .then((entries) => current && setFetched(entries))
      .catch(() => {}); // markers are advisory; the next sync tries again
    return () => {
      current = false;
    };
  }, [boardId, since, syncTick]);
  const ids = useMemo(
    () => (since ? changedCardIds([...fetched, ...live], since) : new Set<Id>()),
    [fetched, live, since],
  );
  // Every board change brings a new `live` array; the same cards keep the same Set, so the cards are not rendered again.
  return useStableSet(ids);
}
