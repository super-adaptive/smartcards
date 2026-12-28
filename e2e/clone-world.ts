// The world of the linked-clones and move tests (e2e/clones.spec.ts, e2e/move-card.spec.ts), on the login server (access
// project): a canvas of its own with an owner board "Preparation" (cards p1 and p2) and a host "Implementation" (cards i1
// and i2) side by side, both for their named editors only, two lanes each (ids `prep-1`/`prep-2` and `impl-1`/`impl-2`,
// so a lane's test id names one board). Both boards fit one page at Close in the shared view "Both" (zoom 0.7).
import { expect, type Locator, type Page } from '@playwright/test';
import type { CanvasDoc } from '../src/shared/canvas';
import { CARD_H, CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN, FRAME_TITLE_H } from '../src/shared/layout';
import type { Board, ChangeEntry, Command } from '../src/shared/types';
import {
  ADMIN,
  actor,
  addEditor,
  addView,
  type Identity,
  jump,
  openPicker,
  post,
  setEditing,
  signIn,
} from './access-helpers';
import { cameraSettled, cardNode, uniqueBoardId, viewport } from './helpers';

export const ERIN: Identity = { sub: 'clones-erin', name: 'Erin Editor' }; // named editor of both boards

/** Owner cards sit near the owner's right edge and host cards near the host's left edge (both ends fit one page). */
export const OWNER_X = { p1: 710, p2: 930 } as const;
export const HOST_X = { i1: 40, i2: 260 } as const;
export const ROW_Y = 90;
/** Where a clone goes when a test drops or seeds one: right of i2, where nothing else is. */
export const CLONE_X = 480;

export interface World {
  canvasId: string;
  prep: string;
  impl: string;
}

export const boardCommand = (page: Page, boardId: string, command: Command) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });
export const boardOf = async (page: Page, boardId: string) =>
  (await (await page.request.get(`/api/boards/${boardId}`)).json()) as Board;
export const changesOf = async (page: Page, boardId: string) =>
  (await (await page.request.get(`/api/boards/${boardId}/changes`)).json()) as ChangeEntry[];
/** The types of the commands a change carries (a drop is a batch). */
export const stepsOf = (entry: ChangeEntry) =>
  (entry.command.type === 'batch' ? entry.command.commands : [entry.command]).map((c) => c.type);
export const cardOn = async (page: Page, boardId: string, cardId: string) =>
  (await boardOf(page, boardId)).cards.find((c) => c.id === cardId);
export const statusOf = async (page: Page, boardId: string, cardId: string) =>
  (await cardOn(page, boardId, cardId))?.statusId;

/** Every page error of a page, from now on. */
export function pageErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/**
 * A canvas of its own: Preparation with p1 "Refine the importer" (a field Size = "13 points") and p2, Implementation
 * with i1 and i2, and the shared view "Both". The admin made both (their board admin); each is for its named editors
 * only, `editors` (signed in already; Erin on both unless said otherwise).
 */
export async function makeWorld(
  admin: Page,
  prefix: string,
  editors: { prep: Identity[]; impl: Identity[] } = { prep: [ERIN], impl: [ERIN] },
): Promise<World> {
  const canvasId = uniqueBoardId(prefix);
  const [prep, impl] = [`${canvasId}-prep`, `${canvasId}-impl`];
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const boards = [
    { id: prep, title: 'Preparation', lanes: ['prep-1', 'prep-2'], x: OWNER_X, editors: editors.prep },
    { id: impl, title: 'Implementation', lanes: ['impl-1', 'impl-2'], x: HOST_X, editors: editors.impl },
  ] as const;
  for (const b of boards) {
    await post(admin, '/api/boards', { id: b.id, title: b.title, canvasId });
    await setEditing(admin, b.id, 'named');
    for (const who of b.editors) await addEditor(admin, b.id, who);
    for (const [n, laneId] of b.lanes.entries()) {
      await boardCommand(admin, b.id, { type: 'lane.create', lane: { id: laneId, title: `Lane ${n + 1}` } });
    }
    if (b.id === prep) {
      await boardCommand(admin, b.id, {
        type: 'config.update',
        patch: { fields: [{ id: 'f-size', name: 'Size', kind: 'text' }] },
      });
    }
    for (const [id, x] of Object.entries(b.x)) {
      await boardCommand(admin, b.id, {
        type: 'card.create',
        card: {
          id,
          laneId: b.lanes[0],
          title: id === 'p1' ? 'Refine the importer' : `${b.title} ${id}`,
          statusId: 'in-progress',
          x,
          y: ROW_Y,
          ...(id === 'p1' && { fields: { 'f-size': '13 points' } }),
        },
      });
    }
  }
  const doc = (await (await admin.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;
  const [pa, pb] = [doc.placements[prep], doc.placements[impl]];
  if (!pa || !pb) throw new Error('the boards are not placed');
  const header = FRAME_MARGIN + DEFAULT_HEADER_WIDTH;
  await addView(admin, canvasId, {
    name: 'Both',
    target: {
      kind: 'viewport',
      x: (pa.x + pb.x + 2 * header + OWNER_X.p1 + HOST_X.i2 + CLONE_X + CARD_W) / 2,
      y: pa.y + 300,
      zoom: 0.7,
    },
    filter: null,
    scope: { kind: 'canvas' },
  });
  return { canvasId, prep, impl };
}

/** Signs `who` in with a page 1,600 wide (a context made by `signIn` has the default size). */
export async function signInWide(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
  who: Identity,
) {
  const page = await signIn(browser, baseURL, request, who);
  await page.setViewportSize({ width: 1600, height: 900 });
  return page;
}

/** Opens a canvas on `boardId`, at Close, in the view named `view`. */
export async function openAt(page: Page, boardId: string, view = 'Both') {
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId(`board-frame-${boardId}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, view);
}

export const face = (page: Page, boardId: string, cardId: string) =>
  cardNode(page, boardId, cardId).locator('.card:not(.back)');
export const frameOf = (page: Page, boardId: string) => page.getByTestId(`board-frame-${boardId}`);
export const notice = (page: Page) => page.locator('span.error');

export const boxOf = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
};
export const centreOf = async (locator: Locator) => {
  const b = await boxOf(locator);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Drags the centre of `from` to the screen point `to`, in steps. */
export async function dragTo(page: Page, from: Locator, to: { x: number; y: number }) {
  const start = await centreOf(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 15 });
  await page.mouse.up();
}

/** Drags `from` onto another board and picks Clone here in the drop pop-up (M10). */
export async function cloneTo(page: Page, from: Locator, to: { x: number; y: number }) {
  await dragTo(page, from, to);
  await page.getByTestId('drop-choice-clone').click();
  await expect(page.getByTestId('drop-choice')).toHaveCount(0);
}

/** The screen point at the centre of a card placed at board coordinates (x, y) of `boardId`'s first lane. */
export async function boardPoint(page: Page, boardId: string, x: number, y = ROW_Y) {
  const frame = await boxOf(frameOf(page, boardId));
  const { zoom } = await viewport(page);
  return {
    x: frame.x + (FRAME_MARGIN + DEFAULT_HEADER_WIDTH + x + CARD_W / 2) * zoom,
    y: frame.y + (FRAME_TITLE_H + y + CARD_H / 2) * zoom,
  };
}

/** ⌥-click at a screen point (a mark takes no pointer events, so the click lands on the card beneath it). */
export async function altClickAt(page: Page, at: { x: number; y: number }) {
  await page.keyboard.down('Alt');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Alt');
}

/** Everyone who can edit both boards, signed in, with a world to work in. */
export async function erinWorld(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
  prefix: string,
) {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const w = await makeWorld(admin, prefix);
  return { admin, erin, w };
}
