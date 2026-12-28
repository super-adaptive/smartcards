import { type APIRequestContext, expect, type Locator, type Page } from '@playwright/test';
import { AREA_MIN_H, AREA_MIN_W, AREA_PADDING, AREA_TITLE_H, type Area } from '../src/shared/areas';
import type { CanvasChangeEntry, CanvasCommand, CanvasDoc } from '../src/shared/canvas';
import { FRAME_MARGIN, FRAME_TITLE_H } from '../src/shared/layout';
import type { Actor, Board, ChangeEntry, Command } from '../src/shared/types';
import { authHeaders, sessionCookieFor } from './auth';

export const API = `http://127.0.0.1:${4021 + Number(process.env.E2E_PORT_OFFSET ?? 0)}`;
/** The org admin (organisation admin), who the suites sign in as. A token's owner acts as this person unless the actor is an agent. */
export const admin: Actor = { kind: 'person', personId: 'u-admin' };
export const bot: Actor = { kind: 'agent', agentId: 'feeds-bot', initiative: 'self' };

export const uniqueBoardId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** REST calls carry the admin's personal token: a session ignores the body's actor, a token keeps an agent's. */
const headers = () => authHeaders('admin');

export async function command(request: APIRequestContext, boardId: string, command: Command, actor: Actor = admin) {
  const res = await request.post(`${API}/api/boards/${boardId}/commands`, {
    data: { command, actor },
    headers: headers(),
  });
  if (!res.ok()) throw new Error(`${command.type} failed: ${res.status()} ${await res.text()}`);
  return (await res.json()) as { board: Board; change: ChangeEntry };
}

/**
 * A board with two lanes (`lane-1`, `lane-2`), made by the admin. It is on a canvas of its own, with the board's id, so
 * opening it never loads another test's boards.
 */
export async function seedBoard(request: APIRequestContext, boardId: string) {
  await seedCanvas(request, boardId, [boardId]);
}

/**
 * A canvas holding `boardIds`, each made like `seedBoard`'s board (titled with its id) and created in this order, so
 * the server places them in a row.
 */
export async function seedCanvas(request: APIRequestContext, canvasId: string, boardIds: string[]): Promise<void> {
  await request.post(`${API}/api/canvases`, { data: { id: canvasId, name: canvasId }, headers: headers() });
  for (const boardId of boardIds) {
    const res = await request.post(`${API}/api/boards`, {
      data: { id: boardId, title: boardId, canvasId },
      headers: headers(),
    });
    if (!res.ok()) throw new Error(`creating ${boardId} failed: ${res.status()} ${await res.text()}`);
    await command(request, boardId, { type: 'lane.create', lane: { id: 'lane-1', title: 'First lane' } });
    await command(request, boardId, { type: 'lane.create', lane: { id: 'lane-2', title: 'Second lane' } });
  }
}

/** A board's frame on the canvas: its title bar is `.board-frame-title`. */
export const frame = (page: Page, boardId: string) => page.getByTestId(`board-frame-${boardId}`);

/** A card's React Flow node: node ids are namespaced by board. */
export const cardNode = (page: Page, boardId: string, cardId: string) =>
  page.locator(`.react-flow__node[data-id="${boardId}/${cardId}"]`);

/** A relation's React Flow edge: edge ids are namespaced by board. */
export const relationEdge = (page: Page, boardId: string, relationId: string) =>
  page.locator(`.react-flow__edge[data-id="${boardId}/${relationId}"]`);

/**
 * Relation and link lines draw at Mid and Close only while someone looks at one of their cards (lineReveal): this
 * hovers the card so its lines draw. The pointer can then go straight onto one of those lines: the hover lingers for a
 * moment after it leaves the card and holds while it is on a line. The pointer rests near the top-left corner of the
 * card's part on screen: a line drawn across the card (another card's, still lingering) runs through its middle and
 * would take the hover.
 */
export async function revealLines(card: Locator) {
  const box = await card.boundingBox();
  if (!box) throw new Error('the card is not on screen');
  const x = Math.min(Math.max(12, 12 - box.x), box.width - 1);
  const y = Math.min(Math.max(6, 6 - box.y), box.height - 1);
  await card.hover({ position: { x, y } });
}

export async function getBoard(request: APIRequestContext, boardId: string) {
  return (await (await request.get(`${API}/api/boards/${boardId}`, { headers: headers() })).json()) as Board;
}

/**
 * Where board point (0, 0) is on the canvas for a test board alone on its canvas without columns: its frame is at
 * (0, 0), and the lanes start inside the frame's margin and under its title bar.
 */
export const BOARD_ORIGIN = { x: FRAME_MARGIN, y: FRAME_TITLE_H };

/** The React Flow viewport transform: translate(x, y) scale(zoom). */
export async function viewport(page: Page) {
  const t = await page
    .locator('.react-flow__viewport')
    .evaluate((el) => (el as HTMLElement).style.transform || getComputedStyle(el).transform);
  const m = t.match(/translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\((-?[\d.]+)\)/);
  if (m) return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
  const mx = t.match(/matrix\(([^)]+)\)/);
  const [a, , , , e, f] = (mx?.[1] ?? '1,0,0,1,0,0').split(',').map(Number);
  return { x: e as number, y: f as number, zoom: a as number };
}

/** Waits until the camera has stopped: two viewport reads 100 ms apart agree. */
export async function cameraSettled(page: Page) {
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await viewport(page));
        const same = now === last;
        last = now;
        return same;
      },
      { message: 'the camera settles', intervals: [100] },
    )
    .toBe(true);
}

/** The React Flow pane's box on the page. */
async function paneBox(page: Page) {
  const b = await page.locator('.react-flow').boundingBox();
  if (!b) throw new Error('no canvas pane');
  return b;
}

/** A screen point (page coordinates) as a canvas point. */
export async function screenToCanvas(page: Page, p: { x: number; y: number }) {
  const [pane, vp] = [await paneBox(page), await viewport(page)];
  return { x: (p.x - pane.x - vp.x) / vp.zoom, y: (p.y - pane.y - vp.y) / vp.zoom };
}

/** A canvas point as a screen point (page coordinates). */
export async function canvasToScreen(page: Page, p: { x: number; y: number }) {
  const [pane, vp] = [await paneBox(page), await viewport(page)];
  return { x: pane.x + vp.x + p.x * vp.zoom, y: pane.y + vp.y + p.y * vp.zoom };
}

/** Sends one canvas command over REST and returns the logged change. */
export async function canvasCommand(
  request: APIRequestContext,
  canvasId: string,
  command: CanvasCommand,
  actor: Actor = admin,
): Promise<CanvasChangeEntry> {
  const res = await request.post(`${API}/api/canvases/${canvasId}/commands`, {
    data: { command, actor },
    headers: headers(),
  });
  if (!res.ok()) throw new Error(`${command.type} failed: ${res.status()} ${await res.text()}`);
  return ((await res.json()) as { doc: CanvasDoc; change: CanvasChangeEntry }).change;
}

/**
 * Opening a board as a signed-in person puts them on its roster, one logged change (the server's join). A spec that
 * counts a board's versions joins the people it opens it as first, so that change is not taken for a write of the test.
 * `sessionCookie` is the person's `sab_session`; the admin's by default.
 */
export async function joinRoster(boardId: string, sessionCookie = sessionCookieFor('admin')) {
  const res = await fetch(`${API}/api/boards/${encodeURIComponent(boardId)}`, { headers: { cookie: sessionCookie } });
  if (!res.ok) throw new Error(`joining ${boardId} failed: ${res.status}`);
}

export async function getCanvas(request: APIRequestContext, canvasId: string) {
  return (await (await request.get(`${API}/api/canvases/${canvasId}`, { headers: headers() })).json()) as CanvasDoc;
}

export async function canvasChanges(request: APIRequestContext, canvasId: string) {
  return (await (
    await request.get(`${API}/api/canvases/${canvasId}/changes`, { headers: headers() })
  ).json()) as CanvasChangeEntry[];
}

/**
 * An area round `boardIds` (placed and loose): its top-left `AREA_PADDING` left of and `AREA_TITLE_H + AREA_PADDING`
 * above the first board's placement, at the given size (default the minimum; the server fits it round the boards).
 */
export async function seedArea(
  request: APIRequestContext,
  canvasId: string,
  area: { id: string; title: string; width?: number; height?: number },
  boardIds: string[],
): Promise<Area> {
  const first = boardIds[0] ? (await getCanvas(request, canvasId)).placements[boardIds[0]] : undefined;
  const x = (first?.x ?? 0) - AREA_PADDING;
  const y = (first?.y ?? 0) - AREA_TITLE_H - AREA_PADDING;
  const change = await canvasCommand(request, canvasId, {
    type: 'area.add',
    area: { id: area.id, title: area.title, x, y, width: area.width ?? AREA_MIN_W, height: area.height ?? AREA_MIN_H },
    ...(boardIds.length > 0 ? { boardIds } : {}),
  });
  const added = (await getCanvas(request, canvasId)).areas.find((a) => a.id === area.id);
  if (!added || change.command.type !== 'area.add') throw new Error(`area ${area.id} was not added`);
  return added;
}

/** An area's React Flow node, and its title band (the part that takes the pointer). */
export const area = (page: Page, areaId: string) => page.getByTestId(`area-${areaId}`);
export const areaTitle = (page: Page, areaId: string) => area(page, areaId).locator('.area-title');

export async function boardChanges(request: APIRequestContext, boardId: string) {
  return (await (
    await request.get(`${API}/api/boards/${boardId}/changes`, { headers: headers() })
  ).json()) as ChangeEntry[];
}

/** The owner chip on a board's frame (shown at Mid and Close). */
export const owner = (page: Page, boardId: string) => page.getByTestId(`frame-owner-${boardId}`);

/** Asserts `read()` stays `expected` for a second, polled: proof that nothing happened, without one fixed sleep. */
export async function stillFor<T>(read: () => Promise<T>, expected: T, message: string) {
  const until = Date.now() + 1000;
  do {
    expect((await read()) as unknown, message).toEqual(expected);
    await new Promise((r) => setTimeout(r, 100));
  } while (Date.now() < until);
}

/** The pane's centre is where ⌘-wheel zooming is aimed, so whatever the canvas is centred on stays in view. */
async function pointerToPaneCentre(page: Page) {
  const pane = await paneBox(page);
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
}

/**
 * One ⌘-wheel step at the pane centre, then a paint. A `deltaY` of 100 changes the zoom by about 15 % (d3-zoom, 0.002 per
 * pixel; positive zooms out), a `deltaY` of 20 by about 3 %.
 */
export async function zoomStep(page: Page, deltaY: number) {
  await pointerToPaneCentre(page);
  await page.keyboard.down('Meta');
  try {
    await page.mouse.wheel(0, deltaY);
  } finally {
    await page.keyboard.up('Meta');
  }
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

/** Zooms out in steps of about 6 % until the zoom is below `below`, and waits for the camera to settle. */
export async function zoomOutTo(page: Page, below: number) {
  for (let i = 0; i < 80 && (await viewport(page)).zoom >= below; i++) await zoomStep(page, 40);
  await cameraSettled(page);
  expect((await viewport(page)).zoom, `zoomed out below ${below}`).toBeLessThan(below);
}

/** Zooms in in steps of about 6 % until the zoom is at least `atLeast`, and waits for the camera to settle. */
export async function zoomInTo(page: Page, atLeast: number) {
  for (let i = 0; i < 80 && (await viewport(page)).zoom < atLeast; i++) await zoomStep(page, -40);
  await cameraSettled(page);
  expect((await viewport(page)).zoom, `zoomed in to ${atLeast}`).toBeGreaterThanOrEqual(atLeast);
}

/**
 * The mirror guard: nothing on a card's front may show while its back does. Waits for the flip to end, then asserts that
 * no part of the front face can be seen or hit: it is `visibility: hidden` with no visible descendant, and no point of a
 * grid over the card (grown by 12 px, to catch marks hanging outside) hits it. `front` is the front face (`card-<id>`),
 * by test id or, where that id is on more than one board, as a locator. Every new card mark adds a variant; the header
 * of e2e/card-faces.spec.ts lists where the variants live.
 */
export async function expectNoFrontOnBack(page: Page, front: string | Locator) {
  const face = typeof front === 'string' ? page.getByTestId(front) : front;
  await expect
    .poll(
      // Transitions only: a presence pulse is an endless CSS animation. -1 while the card is not flipped.
      () =>
        face.evaluate((el) => {
          const inner = el.closest('.card-inner.flipped');
          return inner ? inner.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition).length : -1;
        }),
      { message: 'the card is flipped and the flip has ended' },
    )
    .toBe(0);
  const result = await face.evaluate((el) => {
    const frontVisible = getComputedStyle(el).visibility;
    const visibleChildren = [...el.querySelectorAll('*')].filter((d) => getComputedStyle(d).visibility === 'visible');
    const r = el.getBoundingClientRect();
    const hits: string[] = [];
    const pad = 12;
    for (let i = 0; i < 12; i++) {
      for (let j = 0; j < 8; j++) {
        const x = r.left - pad + ((r.width + 2 * pad) * (i + 0.5)) / 12;
        const y = r.top - pad + ((r.height + 2 * pad) * (j + 0.5)) / 8;
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit)) hits.push(`${hit.className || hit.tagName} at ${Math.round(x)},${Math.round(y)}`);
      }
    }
    return { frontVisible, visibleChildren: visibleChildren.map((d) => String(d.className || d.tagName)), hits };
  });
  expect(result.frontVisible, 'the front face is hidden').toBe('hidden');
  expect(result.visibleChildren, 'nothing inside the front is visible').toEqual([]);
  expect(result.hits, 'no point over the card hits the front').toEqual([]);
}
