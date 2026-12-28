import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { UNPLACED_GAP } from '../../src/shared/framePlacement';
import {
  boardFrameSize,
  boardLayout,
  boardTop,
  CARD_H,
  CARD_W,
  DEFAULT_HEADER_WIDTH,
  FRAME_MARGIN,
  FRAME_TITLE_H,
} from '../../src/shared/layout';
import { SLOT_PITCH, slotX, slotY } from '../../src/shared/storyMap';
import type { Command } from '../../src/shared/types';
import {
  ADMIN,
  actor,
  addStory,
  addView,
  boardOf,
  canvasCommand,
  chooseNext,
  type Identity,
  jump,
  OFFSET,
  openPicker,
  post,
  signIn,
  viaProvider,
} from '../access-helpers';
import { cameraSettled, cardNode, viewport } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-story';
const MAIN = 'demo-story-main';
const MAP = `${MAIN}-map`;
const DANA: Identity = { sub: 'demo-story-dana', name: 'Dana Product' };
const LANES = [
  { id: 'search', title: 'Search' },
  { id: 'accounts', title: 'Accounts' },
  { id: 'reports', title: 'Reports' },
];
const DELIVERY: { id: string; title: string; lane: string; x: number; y: number; status: string }[] = [
  { id: 'd1', title: 'Login page refresh', lane: 'accounts', x: 40, y: 60, status: 'in-progress' },
  { id: 'd2', title: 'Password policy', lane: 'accounts', x: 240, y: 60, status: 'not-started' },
  { id: 'd3', title: 'Session timeout', lane: 'accounts', x: 440, y: 60, status: 'done' },
  { id: 'd4', title: 'Weekly usage report', lane: 'reports', x: 40, y: 60, status: 'blocked' },
  { id: 'd5', title: 'Export to CSV', lane: 'reports', x: 240, y: 60, status: 'needs-decision' },
  { id: 'd6', title: 'Dashboard filters', lane: 'reports', x: 440, y: 60, status: 'in-progress' },
];
const SAVED = ['Save a query', 'Name a search', 'Share a search', 'Search history', 'Pin a search'];
const SSO = ['Sign in with Entra', 'Map roles', 'Just-in-time accounts', 'Sign out everywhere', 'Audit sign-ins'];

const send = (page: Page, boardId: string, command: Command, extra: object = {}) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor, ...extra });

const face = (page: Page, boardId: string, cardId: string) =>
  cardNode(page, boardId, cardId).locator('.card:not(.back)');
const frameOf = (page: Page, boardId: string) => page.getByTestId(`board-frame-${boardId}`);
const boxOf = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
};
const centreOf = async (locator: Locator) => {
  const b = await boxOf(locator);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** The screen centre of slot `slot` of column `zoneId` of the story map: where a card in it is drawn. */
async function slotCentre(page: Page, zoneId: string, slot: number) {
  const [board, frame, { zoom }] = [await boardOf(page, MAP), await boxOf(frameOf(page, MAP)), await viewport(page)];
  const x = frame.x + (FRAME_MARGIN + boardLayout(board).headerWidth + slotX(board, zoneId)) * zoom;
  const y = frame.y + (FRAME_TITLE_H - boardTop(board) + slotY(slot)) * zoom;
  return { x: x + (CARD_W * zoom) / 2, y: y + (CARD_H * zoom) / 2 };
}

/** Moves the cursor to a point slowly enough that its dot is seen travelling. */
const glide = async (page: Page, at: { x: number; y: number }) => {
  await page.mouse.move(at.x, at.y, { steps: 30 });
  await page.waitForTimeout(400);
};

/** A click on empty canvas below the boards: clears the selection, whose focus mode would fade other cards. */
async function clearSelection(page: Page) {
  await page.mouse.move(720, 1010, { steps: 10 });
  await page.mouse.click(720, 1010);
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
  await page.waitForTimeout(300);
}

async function altClickAt(page: Page, at: { x: number; y: number }) {
  await glide(page, at);
  await page.keyboard.down('Alt');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Alt');
}

async function fitCanvas(page: Page) {
  await page.getByRole('button', { name: 'Fit canvas' }).click();
  await cameraSettled(page);
}

/** Jumps to the shared view "Side by side": the story map and Delivery on one page at Close. */
async function sideBySide(page: Page) {
  await openPicker(page);
  await jump(page, 'Side by side');
  await expect(frameOf(page, MAP)).toBeVisible();
}

test('story map walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; Dana signs in once so she is an account.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Product canvas' });
  await post(admin, '/api/boards', { id: MAIN, title: 'Delivery', canvasId: CANVAS });
  for (const lane of LANES) await send(admin, MAIN, { type: 'lane.create', lane });
  await send(admin, MAIN, {
    type: 'config.update',
    patch: { layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: 600 } },
  });
  for (const c of DELIVERY) {
    await send(admin, MAIN, {
      type: 'card.create',
      card: { id: c.id, laneId: c.lane, title: c.title, statusId: c.status, x: c.x, y: c.y },
    });
  }
  // Creating a story map needs createBoard (every member, by default) and write on the main board (everyone may).

  const mainCards = async () => (await boardOf(admin, MAIN)).cards;
  const noticeLine = page.locator('span.error');

  // 1. Dana opens the canvas, fitted on Delivery.
  page.setDefaultTimeout(20_000);
  await chooseNext(request, DANA);
  await showCursor(page);
  // The notice line is small on a 1440 px capture: larger, so a refusal can be read.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'span.error { font-size: 20px !important; font-weight: 600; }';
      document.head.appendChild(style);
    });
  });
  await page.goto(`/?canvas=${CANVAS}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(frameOf(page, MAIN)).toBeVisible();
  await fitCanvas(page);
  await page.mouse.move(720, 1010);
  await caption(page, 'Delivery: three lanes, one team', 2400);

  // 2. She makes a story map: it appears to the left of the main board, then she adds two columns.
  await glide(page, await centreOf(page.getByTestId(`story-map-open-${MAIN}`)));
  await page.getByTestId(`story-map-open-${MAIN}`).click();
  await expect(page.getByTestId(`story-map-frame-${MAP}`)).toBeVisible();
  // The story map is narrow so both boards fit one page at Close; the shared view frames them.
  await send(admin, MAP, {
    type: 'config.update',
    patch: { layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: 600 } },
  });
  const doc = (await (await admin.request.get(`/api/canvases/${CANVAS}`)).json()) as CanvasDoc;
  const mainAt = doc.placements[MAIN];
  if (!mainAt) throw new Error('the main board is not placed');
  // Narrowed, the story map is moved to keep the gap it was made with.
  const mapWidth = boardFrameSize(await boardOf(admin, MAP), new Set()).width;
  const at = { x: mainAt.x - UNPLACED_GAP - mapWidth, y: mainAt.y };
  await canvasCommand(admin, CANVAS, { type: 'canvas.placeBoard', boardId: MAP, ...at });
  const mainWidth = boardFrameSize(await boardOf(admin, MAIN), new Set()).width;
  await addView(admin, CANVAS, {
    name: 'Side by side',
    target: { kind: 'viewport', x: (at.x + mainAt.x + mainWidth) / 2, y: mainAt.y + 330, zoom: 0.6 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  await caption(page, 'Dana adds two columns and picks the lane each one feeds', 0);
  for (const [name, lane] of [
    ['Saved searches', 'Search'],
    ['Single sign-on', 'Accounts'],
  ] as const) {
    if (!(await page.getByTestId('story-column-add').isVisible())) {
      // The toolbar follows the active board: a click on the story map's title makes it the active one.
      const frame = await boxOf(page.getByTestId(`story-map-frame-${MAP}`));
      await page.mouse.click(frame.x + 30, frame.y + 8);
    }
    await glide(page, await centreOf(page.getByTestId('story-column-add')));
    await page.getByTestId('story-column-add').click();
    const adder = page.getByTestId('story-column-adder');
    await adder.getByLabel('Column name').fill('');
    await adder.getByLabel('Column name').pressSequentially(name, { delay: 60 });
    await adder.getByTestId('story-column-lane-select').selectOption({ label: lane });
    await page.waitForTimeout(600);
    await adder.getByRole('button', { name: 'Add column' }).click();
    await expect(adder).toHaveCount(0);
  }
  await expect.poll(async () => (await boardOf(admin, MAP)).zones.length).toBe(2);
  const [colSaved, colSso] = (await boardOf(admin, MAP)).zones.map((z) => z.id) as [string, string];
  await addView(admin, CANVAS, {
    name: 'Delivery lanes',
    target: { kind: 'viewport', x: mainAt.x + mainWidth / 2, y: mainAt.y + 330, zoom: 0.9 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  await sideBySide(page);
  await page.mouse.move(720, 1010, { steps: 20 });
  await caption(page, 'A story map sits next to its main board', 3000);
  await caption(page, 'Each column feeds one lane of the main board', 3200);

  // 2b. Dana, close to Delivery, tries to delete "Search": the notice explains why she can't.
  await openPicker(page);
  await jump(page, 'Delivery lanes');
  await caption(page, 'Dana tries to delete the Search lane', 0);
  const del = frameOf(page, MAIN).getByRole('button', { name: 'Delete lane' }).first();
  await glide(page, await centreOf(del));
  await del.click();
  const yes = frameOf(page, MAIN).getByRole('button', { name: 'Yes, delete' });
  await glide(page, await centreOf(yes));
  await yes.click();
  await expect(noticeLine).toContainText('feeds column');
  await caption(page, "A lane a column feeds can't be deleted", 5000);
  await frameOf(page, MAIN).getByRole('button', { name: 'Cancel' }).click();
  await openPicker(page);
  await jump(page, 'Side by side');
  await page.mouse.move(720, 1010, { steps: 20 });

  // The stories arrive from the second window, over REST, without a reload.
  for (const [i, title] of SAVED.entries())
    await addStory(admin, MAP, { id: `ss${i + 1}`, title, zoneId: colSaved, slot: i });
  for (const [i, title] of SSO.entries())
    await addStory(admin, MAP, { id: `sso${i + 1}`, title, zoneId: colSso, slot: i });
  await expect(face(page, MAP, 'sso5')).toBeVisible();
  await page.waitForTimeout(1500);

  // 3. She drags "Audit sign-ins" onto the taken second slot of "Saved searches": the cards below slide down.
  await caption(page, 'Dana drags a story onto a slot that is already taken', 0);
  const outline = page.getByTestId('story-slot-target');
  await cameraSettled(page);
  const target = await slotCentre(page, colSaved, 1);
  await glide(page, await centreOf(face(page, MAP, 'sso5')));
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 50 });
  await page.mouse.move(target.x, target.y + 1);
  await page.mouse.move(target.x, target.y);
  await expect(outline).toBeVisible();
  await caption(page, 'Drop on a taken slot: it inserts and pushes the rest down', 3000);
  await page.mouse.up();
  await expect(outline).toHaveCount(0);
  await expect.poll(async () => (await boardOf(admin, MAP)).cards.find((c) => c.id === 'sso5')?.zoneId).toBe(colSaved);
  await clearSelection(page);
  await page.waitForTimeout(1500);

  // 4. She drags the slice line down two rows and presses Release.
  await caption(page, 'Drag the slice line: the cards above it are the slice', 0);
  const grip = await centreOf(page.getByTestId(`story-slice-${MAP}`).locator('span[aria-hidden]'));
  const { zoom } = await viewport(page);
  await glide(page, grip);
  await page.mouse.down();
  await page.mouse.move(grip.x, grip.y + SLOT_PITCH * zoom, { steps: 25 });
  await page.waitForTimeout(500);
  await page.mouse.move(grip.x, grip.y + 2 * SLOT_PITCH * zoom, { steps: 25 });
  await caption(page, 'Drag the slice line: the cards above it are the slice', 2600);
  await page.mouse.up();
  await expect.poll(async () => (await boardOf(admin, MAP)).storyMap?.slice).toBe(2);
  const release = page.getByTestId(`story-release-${MAP}`);
  await expect(release).toHaveText('Release slice · 4');
  await glide(page, await centreOf(release));
  await release.click();
  await expect.poll(async () => (await mainCards()).length).toBe(DELIVERY.length + 4);
  await expect(page.getByTestId('story-released-ss1')).toBeVisible();
  await page.mouse.move(720, 1010, { steps: 20 });
  await caption(page, 'Release the slice: the cards above the line move to their lanes', 3800);

  // 6. One undo takes the release back from both boards; redo releases again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await mainCards()).length).toBe(DELIVERY.length);
  await expect(page.getByTestId('story-released-ss1')).toHaveCount(0);
  await caption(page, 'One undo takes the release back from both boards', 3600);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await mainCards()).length).toBe(DELIVERY.length + 4);
  await expect(page.getByTestId('story-released-ss1')).toBeVisible();
  await caption(page, 'Redo releases the same cards again', 2600);

  // 7c. Dana renames a released card on Delivery; the first undo takes the rename back, the second is refused.
  await caption(page, 'Dana renames a released card on Delivery', 0);
  await face(page, MAIN, 'ss1').click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.getByLabel('Title').fill('Save a query, renamed');
  await expect
    .poll(async () => (await mainCards()).find((c) => c.id === 'ss1')?.title, { timeout: 20_000 })
    .toBe('Save a query, renamed');
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(face(page, MAP, 'ss1')).toContainText('renamed');
  await clearSelection(page);
  await caption(page, 'Renamed on Delivery: the story map shows the same card', 2800);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await mainCards()).find((c) => c.id === 'ss1')?.title).toBe('Save a query');
  await page.waitForTimeout(800);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(noticeLine).toContainText('changed on Delivery since the release');
  await clearSelection(page);
  await caption(page, "Once a released card has changed, the release can't be undone", 5000);

  // 5. She ⌥-clicks a released card on the story map: it turns Done on both boards.
  await clearSelection(page);
  await caption(page, 'Dana ⌥-clicks a released card on the story map', 0);
  await altClickAt(page, await centreOf(face(page, MAP, 'ss1')));
  await expect(face(page, MAP, 'ss1')).toHaveAttribute('data-status', 'done');
  await expect(face(page, MAIN, 'ss1')).toHaveAttribute('data-status', 'done');
  await clearSelection(page);
  await caption(page, 'One card, shown in both places', 3400);

  // 7. The second window moves a released card to Reports on Delivery: its slot says where it went.
  await send(admin, MAIN, { type: 'card.move', cardId: 'sso1', laneId: 'reports', zoneId: null, x: 440, y: 60 });
  await expect(page.getByTestId('story-moved-sso1')).toHaveText('Now in Reports');
  await caption(page, 'The story map says where a released card went', 3800);

  // 7b. The second window deletes another released card, then undoes it.
  const removed = await send(admin, MAIN, { type: 'card.delete', cardId: 'sso2' });
  const { change } = (await removed.json()) as { change: { inverse: Command } };
  await expect(page.getByTestId('clone-gone-sso2')).toBeVisible();
  await caption(page, 'Deleted on the main board: a placeholder, until undo brings it back', 4200);
  await send(admin, MAIN, change.inverse, { undo: true });
  await expect(page.getByTestId('clone-gone-sso2')).toHaveCount(0);
  await expect(face(page, MAP, 'sso2')).toContainText('Map roles');
  await caption(page, 'Undo on the main board brings the story back', 2800);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/story-map.webm');
});
