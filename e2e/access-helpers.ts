// Sign-in and role helpers for the login suite (e2e/access.spec.ts) and the demos that run on its server
// (e2e/access-server.ts: `--auth oidc`, a fake provider, the seeded org admin's e-mail as `--admin`). A test chooses who the next
// sign-in is by telling the provider before it opens a page; board and canvas access is given over REST by a board or
// canvas admin (the creator of a board or canvas is its only admin, R17).
import { type APIRequestContext, type Browser, expect, type Page } from '@playwright/test';
import { AREA_MIN_H, AREA_MIN_W, AREA_PADDING, AREA_TITLE_H } from '../src/shared/areas';
import type { CanvasDoc } from '../src/shared/canvas';
import type { CanvasLink } from '../src/shared/links';
import type { Figures } from '../src/shared/rollup';
import { itemsOf } from '../src/shared/storyMap';
import type { Board, ChangeEntry, Command } from '../src/shared/types';
import type { PersonalView, View } from '../src/shared/views';
import { ACCOUNTS, authHeaders, SEED_PASSWORD, SERVERS } from './auth';
import { cameraSettled, uniqueBoardId, viewport } from './helpers';

// E2E_PORT_OFFSET shifts every e2e port (playwright.config.ts), so a second checkout can run beside another.
export const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);
export const CONTROL = `http://127.0.0.1:${4033 + OFFSET}`;

export interface Identity {
  sub: string;
  name: string;
  email?: string;
}
/** The seeded org admin (organisation admin). It signs in with its password: an OIDC sign-in never links onto an org admin. */
export const ADMIN: Identity = { sub: 'admin-1', name: 'Org Admin', email: 'admin@example.test' };

export const emailOf = (who: Identity) => who.email ?? `${who.sub}@example.com`;

export async function chooseNext(request: APIRequestContext, who: Identity, forged = false) {
  const claims = { sub: who.sub, name: who.name, email: emailOf(who), email_verified: true };
  const res = await request.post(`${CONTROL}/next`, { data: { claims, forged } });
  expect(res.ok()).toBe(true);
}

/** A browser context with no session: the project's saved admin state would otherwise be signed in already. */
export const SIGNED_OUT = { cookies: [], origins: [] };

/** From the sign-in page, on to the provider: the page's "Sign in with <provider>" link starts the flow. */
export async function viaProvider(page: Page) {
  await page.getByRole('link', { name: /^Sign in with/ }).click();
}

/** A fresh browser, signed in as `who`, on the board picker: the org admin with its password, anyone else through the provider. */
export async function signIn(browser: Browser, baseURL: string | undefined, request: APIRequestContext, who: Identity) {
  const context = await browser.newContext({ baseURL, storageState: SIGNED_OUT });
  const page = await context.newPage();
  if (who === ADMIN) {
    await page.goto('/auth/login');
    await page.getByLabel('E-mail').fill(emailOf(who));
    await page.getByLabel('Password').fill(SEED_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
  } else {
    await chooseNext(request, who);
    await page.goto('/');
    await viaProvider(page);
  }
  await expect(page.getByRole('heading', { name: 'Smartcards' })).toBeVisible();
  await expect(page.locator('.account .me')).toHaveText(who.name);
  return page;
}

/** Sends a POST with the page's session; throws with the server's answer when it is refused. */
export async function post(page: Page, url: string, data: unknown) {
  const res = await page.request.post(url, { data });
  if (!res.ok()) throw new Error(`${url} failed: ${res.status()} ${await res.text()}`);
  return res;
}

/** The actor a REST command names; the server replaces it with the session's person. */
export const actor = { kind: 'person', personId: 'ignored' };

/** Sends one canvas command with the page's session; throws when it is refused. */
export const canvasCommand = (page: Page, canvasId: string, command: unknown) =>
  post(page, `/api/canvases/${canvasId}/commands`, { command, actor });

/**
 * A board on an existing canvas, with one lane and one in-progress card, made by the page's session.
 */
export async function addBoard(page: Page, { canvasId, boardId, laneId = 'lane-1', cardId = 'c1' }: AddBoard) {
  await post(page, '/api/boards', { id: boardId, title: boardId, canvasId });
  const send = (command: unknown) => post(page, `/api/boards/${boardId}/commands`, { command, actor });
  await send({ type: 'lane.create', lane: { id: laneId, title: 'First lane' } });
  await send({
    type: 'card.create',
    card: { id: cardId, laneId, title: 'Gesture me', statusId: 'in-progress', x: 40, y: 60 },
  });
}
interface AddBoard {
  canvasId: string;
  boardId: string;
  laneId?: string;
  cardId?: string;
}

/** A board with one lane and one in-progress card, made by the admin's session, on a canvas of its own (same id). */
export async function seedBoard(admin: Page) {
  const boardId = uniqueBoardId('acc');
  await post(admin, '/api/canvases', { id: boardId, name: boardId });
  await addBoard(admin, { canvasId: boardId, boardId });
  return boardId;
}

/** Opens a board and zooms to Close, where its cards are drawn. */
export async function openBoard(page: Page, boardId: string, cardId = 'c1') {
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId(`card-${cardId}`)).toBeVisible();
}

/** Picks an entry of the account badge's menu, which is opened first. */
export async function chooseAccount(page: Page, name: 'My tokens' | 'Users' | 'Change password' | 'Sign out') {
  await page.getByTestId('account-menu-button').click();
  await page.getByTestId('account-menu').getByRole('menuitem', { name, exact: true }).click();
}

/** The Account dialog, opened from the badge. */
export async function openAccount(page: Page, button: 'My tokens') {
  await chooseAccount(page, button);
  const dialog = page.getByRole('dialog', { name: 'Account' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The Overview's Users tab (`/?tab=users`), where the organisation admin manages accounts; returns the page's content area. */
export async function openUsers(page: Page) {
  await page.goto('/?tab=users');
  const overview = page.getByTestId('overview');
  await expect(page.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
  return overview;
}

/** The account id of someone who has signed in, found by e-mail address on the people list (R19: anyone may read it). */
export async function userIdOf(page: Page, who: Identity): Promise<string> {
  const res = await page.request.get('/api/people');
  expect(res.ok()).toBe(true);
  const user = ((await res.json()) as { id: string; email?: string }[]).find((u) => u.email === emailOf(who));
  if (!user) throw new Error(`${who.name} has not signed in`);
  return user.id;
}

/** Sets or clears the organisation admin flag of `who`, as the users screen does. */
export async function setOrgAdmin(admin: Page, who: Identity, on: boolean) {
  const res = await admin.request.patch(`/api/admin/users/${await userIdOf(admin, who)}`, {
    data: { orgAdmin: on },
  });
  if (!res.ok()) throw new Error(`setting orgAdmin failed: ${res.status()} ${await res.text()}`);
}

/** Sends one board command with the page's session; throws when it is refused. */
export const boardCommand = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });

/** Who may edit a board (R11): everyone signed in, or its board admins and named editors only. Needs a board admin. */
export const setEditing = (page: Page, boardId: string, editing: 'everyone' | 'named') =>
  boardCommand(page, boardId, { type: 'board.setEditing', editing });

/** Names `who` an editor of the board (it edits while editing is `named`). Needs a board admin. */
export const addEditor = async (page: Page, boardId: string, who: Identity) =>
  boardCommand(page, boardId, { type: 'board.addEditor', userId: await userIdOf(page, who) });

/** Makes `who` a board admin of the board. Needs a board admin. */
export const addBoardAdmin = async (page: Page, boardId: string, who: Identity) =>
  boardCommand(page, boardId, { type: 'board.addAdmin', userId: await userIdOf(page, who) });

/** Takes `who` off the board's admins (a board keeps at least one). Needs a board admin. */
export const removeBoardAdmin = async (page: Page, boardId: string, who: Identity) =>
  boardCommand(page, boardId, { type: 'board.removeAdmin', userId: await userIdOf(page, who) });

/** Makes `who` a canvas admin. Needs a canvas admin. */
export const addCanvasAdmin = async (page: Page, canvasId: string, who: Identity) =>
  canvasCommand(page, canvasId, { type: 'canvas.addAdmin', userId: await userIdOf(page, who) });

/** Takes `who` off the canvas admins (a canvas keeps at least one). Needs a canvas admin. */
export const removeCanvasAdmin = async (page: Page, canvasId: string, who: Identity) =>
  canvasCommand(page, canvasId, { type: 'canvas.removeAdmin', userId: await userIdOf(page, who) });

/**
 * An area round `boardIds` made by the page's session: its top-left `AREA_PADDING` left of and `AREA_TITLE_H +
 * AREA_PADDING` above the first board's placement, at the minimum size (the server fits it round the boards).
 */
export async function seedAreaAs(
  admin: Page,
  canvasId: string,
  area: { id: string; title: string },
  boardIds: string[],
) {
  const doc = (await (await admin.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;
  const first = boardIds[0] ? doc.placements[boardIds[0]] : undefined;
  await canvasCommand(admin, canvasId, {
    type: 'area.add',
    area: {
      ...area,
      x: (first?.x ?? 0) - AREA_PADDING,
      y: (first?.y ?? 0) - AREA_TITLE_H - AREA_PADDING,
      width: AREA_MIN_W,
      height: AREA_MIN_H,
    },
    boardIds,
  });
}

/** Adds a shared view over REST as the page's session; returns it as the canvas stored it. */
export async function addView(page: Page, canvasId: string, view: Omit<View, 'id' | 'createdBy'>) {
  const res = await canvasCommand(page, canvasId, { type: 'view.add', view });
  const { doc } = (await res.json()) as { doc: CanvasDoc };
  const added = doc.views.find((v) => v.name === view.name);
  if (!added) throw new Error(`view ${view.name} was not added`);
  return added;
}

/** The page's own views on a canvas, as the server lists them. */
export async function myViews(page: Page, canvasId: string) {
  const res = await page.request.get(`/api/canvases/${canvasId}/my-views`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as PersonalView[];
}

/** Opens the view picker with V and returns it. */
export async function openPicker(page: Page) {
  await page.keyboard.press('v');
  const picker = page.getByTestId('view-picker');
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('view-search')).toBeFocused();
  return picker;
}

/** Jumps to the view named `name` from the open picker, and waits for the camera to settle. */
export async function jump(page: Page, name: string) {
  await page.getByTestId('view-picker').getByText(name, { exact: true }).click();
  await expect(page.getByTestId('view-picker')).toHaveCount(0);
  await cameraSettled(page);
}

/** The canvas point at the centre of the pane, and the zoom: what a viewport target stores (views design call 5). */
export async function viewportCentre(page: Page) {
  const pane = await page.locator('.react-flow').boundingBox();
  if (!pane) throw new Error('no canvas pane');
  const vp = await viewport(page);
  return { x: (pane.width / 2 - vp.x) / vp.zoom, y: (pane.height / 2 - vp.y) / vp.zoom, zoom: vp.zoom };
}

/** The canvas a board is on, from the board list. */
async function canvasOf(page: Page, boardId: string) {
  const list = (await (await page.request.get('/api/boards')).json()) as { id: string; canvasId: string }[];
  const found = list.find((b) => b.id === boardId);
  if (!found) throw new Error(`board ${boardId} is not listed`);
  return found.canvasId;
}

/**
 * A story map for `mainId`, made over REST by the page's session (someone who may create boards and edit the main board).
 * The server places it next to the main board; its id is `<mainId>-map` unless one is named.
 */
export async function makeStoryMap(page: Page, mainId: string, opts: { id?: string; title?: string } = {}) {
  const id = opts.id ?? `${mainId}-map`;
  const main = await boardOf(page, mainId);
  await post(page, '/api/boards', {
    id,
    title: opts.title ?? `${main.title} story map`,
    canvasId: await canvasOf(page, mainId),
    type: 'story-map',
    mainBoardId: mainId,
  });
  return id;
}

const sendTo = (page: Page, boardId: string, command: Command) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });

/** Adds a column to a story map that feeds the main board lane `laneId` (`storyMap.addColumn`). */
export const addStoryColumn = (page: Page, mapId: string, column: { id: string; name: string; laneId: string }) =>
  sendTo(page, mapId, {
    type: 'storyMap.addColumn',
    column: { id: column.id, name: column.name },
    laneId: column.laneId,
  });

/** Adds a card to a story map in a slot (`storyMap.add`, inserting and pushing when it is taken). */
export const addStory = (
  page: Page,
  mapId: string,
  story: { id?: string; title: string; zoneId: string; slot: number },
) =>
  sendTo(page, mapId, {
    type: 'storyMap.add',
    card: { ...(story.id && { id: story.id }), title: story.title },
    zoneId: story.zoneId,
    slot: story.slot,
  });

/** A board as the server holds it. */
export async function boardOf(page: Page, boardId: string) {
  return (await (await page.request.get(`/api/boards/${boardId}`)).json()) as Board;
}

/** A board's change log as the server holds it. */
export async function changesOf(page: Page, boardId: string) {
  return (await (await page.request.get(`/api/boards/${boardId}/changes`)).json()) as ChangeEntry[];
}

/** The seeded Meridian accounts as identities, for the helpers that find an account by its e-mail (`userIdOf`). */
export const meridian = (role: keyof typeof ACCOUNTS): Identity => ({
  sub: ACCOUNTS[role].id,
  name: ACCOUNTS[role].name,
  email: ACCOUNTS[role].email,
});

/**
 * A brainstorm board (one lane, `ideas`) made by the page's session, who becomes its board admin (the facilitator). It
 * goes on `canvasId`, or on a canvas of its own when none is named; the id is `<canvasId>-bs` unless one is named. `at`
 * places the frame.
 */
export async function makeBrainstorm(
  page: Page,
  opts: { canvasId?: string; id?: string; title?: string; at?: { x: number; y: number } } = {},
) {
  const canvasId = opts.canvasId ?? uniqueBoardId('bs');
  const id = opts.id ?? `${canvasId}-bs`;
  if (!opts.canvasId) await post(page, '/api/canvases', { id: canvasId, name: canvasId });
  await post(page, '/api/boards', {
    id,
    title: opts.title ?? 'Brainstorm',
    canvasId,
    type: 'brainstorm',
    ...(opts.at && { at: opts.at }),
  });
  return { canvasId, id };
}

/** A sticky in the lane `ideas`, made over REST by the page's session (a member of a named board may add their own). */
export async function addSticky(
  page: Page,
  boardId: string,
  sticky: { id?: string; title: string; x: number; y: number },
) {
  await boardCommand(page, boardId, {
    type: 'card.create',
    card: { ...(sticky.id && { id: sticky.id }), laneId: 'ideas', title: sticky.title, x: sticky.x, y: sticky.y },
  });
}

/**
 * An agent's proposal (`brainstorm.propose`, what MCP `propose_theme` sends): over REST with `role`'s personal token, as an
 * agent working for that person. Returns the new proposal's id.
 */
export async function propose(
  request: APIRequestContext,
  boardId: string,
  proposal: { title: string; cardIds: string[]; description?: string },
  role: keyof typeof ACCOUNTS = 'ann',
) {
  const res = await request.post(`http://127.0.0.1:${SERVERS.access.api}/api/boards/${boardId}/commands`, {
    headers: authHeaders(role, 'access'),
    data: {
      command: { type: 'brainstorm.propose', description: 'because', ...proposal },
      actor: { kind: 'agent', agentId: 'brainstorm-bot', initiative: 'request', onBehalfOf: ACCOUNTS[role].id },
    },
  });
  if (!res.ok()) throw new Error(`propose failed: ${res.status()} ${await res.text()}`);
  const { board } = (await res.json()) as { board: Board };
  const made = board.brainstorm?.proposals.find((p) => p.title === proposal.title);
  if (!made) throw new Error('the proposal was not recorded');
  return made.id;
}

/** The stickies of a board as the server holds them: its cards that are not themes, by id. */
export async function stickiesOf(page: Page, boardId: string) {
  const board = await boardOf(page, boardId);
  return board.cards.filter((c) => !c.gathered?.length).sort((a, b) => a.id.localeCompare(b.id));
}

/** Every card and clone of a story map with its column and slot, sorted by column then slot. */
export async function slotsOf(page: Page, mapId: string) {
  return itemsOf(await boardOf(page, mapId)).sort((a, b) => a.zoneId.localeCompare(b.zoneId) || a.slot - b.slot);
}

/** Puts a board's frame at canvas point (x, y) (one `canvas.placeBoard`, sent by the page's session). */
export const placeAt = (admin: Page, canvasId: string, boardId: string, x: number, y: number) =>
  canvasCommand(admin, canvasId, { type: 'canvas.placeBoard', boardId, x, y });

const FIGURE_ATTRS: Record<keyof Figures, string> = {
  cards: 'data-cards',
  open: 'data-open',
  attention: 'data-attention',
  done: 'data-done',
  dropped: 'data-dropped',
  blocked: 'data-blocked',
  goalsOpen: 'data-goals-open',
  goalsAchieved: 'data-goals-achieved',
};

/** The figures a roll-up element states in its data attributes (a tile's header, a board row or a group row). */
export async function figuresOf(page: Page, testId: string): Promise<Figures> {
  const el = page.getByTestId(testId);
  const out: Partial<Figures> = {};
  for (const [key, attr] of Object.entries(FIGURE_ATTRS))
    out[key as keyof Figures] = Number(await el.getAttribute(attr));
  return out as Figures;
}

/** Adds up figures (the sum a group's row or a tile's totals should be). */
export function sumFigures(list: Figures[]): Figures {
  const total: Figures = {
    cards: 0,
    open: 0,
    attention: 0,
    done: 0,
    dropped: 0,
    blocked: 0,
    goalsOpen: 0,
    goalsAchieved: 0,
  };
  for (const f of list) for (const key of Object.keys(total) as (keyof Figures)[]) total[key] += f[key];
  return total;
}

/**
 * What a roll-up should say about `doc`, worked out with plain loops from the board's own words: cards by the role of
 * their status, cards waiting on an open card (through the board's `blocks` and `needs` relations, and through the
 * active canvas `links` whose other end is on `doc` or one of `others`), and value cards by achieved or not. It never
 * imports the code under test.
 */
export function expectedFigures(doc: Board, others: Board[] = [], links: CanvasLink[] = []): Figures {
  const roleOf = (board: Board, statusId: string) => board.statuses.find((s) => s.id === statusId)?.role;
  const closed = (board: Board, statusId: string) => ['done', 'dropped'].includes(roleOf(board, statusId) ?? '');
  const f: Figures = {
    cards: 0,
    open: 0,
    attention: 0,
    done: 0,
    dropped: 0,
    blocked: 0,
    goalsOpen: 0,
    goalsAchieved: 0,
  };
  for (const card of doc.cards) {
    f.cards++;
    const role = roleOf(doc, card.statusId) as 'open' | 'attention' | 'done' | 'dropped';
    f[role]++;
  }
  const waitingOn = (typeId: string, from: string, to: string) =>
    typeId === 'blocks' ? { waiting: to, blocker: from } : typeId === 'needs' ? { waiting: from, blocker: to } : null;
  const blocked = new Set<string>();
  for (const r of doc.relations) {
    const pair = waitingOn(r.typeId, r.from, r.to);
    const blocker = pair && doc.cards.find((c) => c.id === pair.blocker);
    if (pair && blocker && !closed(doc, blocker.statusId)) blocked.add(pair.waiting);
  }
  const all = [doc, ...others];
  for (const l of links) {
    if (l.state !== 'active') continue;
    const ends = l.typeId === 'blocks' ? [l.to, l.from] : l.typeId === 'needs' ? [l.from, l.to] : null;
    if (!ends) continue;
    const [waitingEnd, blockerEnd] = ends as [CanvasLink['from'], CanvasLink['from']];
    if (waitingEnd.boardId !== doc.id) continue;
    const blockerBoard = all.find((b) => b.id === blockerEnd.boardId);
    const blocker = blockerBoard?.cards.find((c) => c.id === blockerEnd.cardId);
    if (blockerBoard && blocker && !closed(blockerBoard, blocker.statusId)) blocked.add(waitingEnd.cardId);
  }
  for (const id of blocked) {
    const card = doc.cards.find((c) => c.id === id);
    if (card && !closed(doc, card.statusId)) f.blocked++;
  }
  for (const lane of doc.lanes) {
    for (const v of lane.valueCards) {
      if (v.achieved === null) f.goalsOpen++;
      else f.goalsAchieved++;
    }
  }
  return f;
}
