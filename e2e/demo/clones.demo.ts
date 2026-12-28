import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { CARD_H, CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN, FRAME_TITLE_H } from '../../src/shared/layout';
import type { Command } from '../../src/shared/types';
import {
  ADMIN,
  actor,
  addEditor,
  addView,
  chooseNext,
  type Identity,
  jump,
  OFFSET,
  openPicker,
  post,
  setEditing,
  signIn,
  viaProvider,
} from '../access-helpers';
import { cameraSettled, cardNode, viewport } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-clones';
const PREP = 'demo-clones-prep';
const IMPL = 'demo-clones-impl';
const DANA: Identity = { sub: 'demo-clones-dana', name: 'Dana Product' };
const HAL: Identity = { sub: 'demo-clones-hal', name: 'Hal Delivery' };
const LANES = ['Customer value', 'Delivery', 'Enablement'];
const ROW_Y = 90;

interface DemoCard {
  id: string;
  title: string;
  lane: number;
  x: number;
  status: string;
}
// "Saved searches" sits at Preparation's right edge and Implementation's first lane is clear at its left edge, so the
// drop path crosses no card; the rest of each board runs away from the gap.
const PREPARATION: DemoCard[] = [
  { id: 'p1', title: 'Saved searches', lane: 1, x: 1150, status: 'in-progress' },
  { id: 'p2', title: 'Import wizard', lane: 1, x: 930, status: 'not-started' },
  { id: 'p3', title: 'Pricing page copy', lane: 1, x: 710, status: 'done' },
  { id: 'p4', title: 'Onboarding emails', lane: 2, x: 1150, status: 'needs-decision' },
  { id: 'p5', title: 'Usage report', lane: 2, x: 930, status: 'in-progress' },
  { id: 'p6', title: 'Partner brief', lane: 3, x: 1150, status: 'not-started' },
  { id: 'p7', title: 'Churn survey', lane: 3, x: 930, status: 'blocked' },
];
const IMPLEMENTATION: DemoCard[] = [
  { id: 'i1', title: 'Search index rebuild', lane: 1, x: 480, status: 'in-progress' },
  { id: 'i2', title: 'Importer API', lane: 1, x: 700, status: 'in-progress' },
  { id: 'i3', title: 'Release train', lane: 1, x: 920, status: 'not-started' },
  { id: 'i4', title: 'Staging refresh', lane: 2, x: 40, status: 'done' },
  { id: 'i5', title: 'Feature flags', lane: 2, x: 260, status: 'in-progress' },
  { id: 'i6', title: 'Runbook update', lane: 3, x: 40, status: 'blocked' },
  { id: 'i7', title: 'Load test', lane: 3, x: 260, status: 'needs-decision' },
];

const send = (page: Page, boardId: string, command: unknown, extra: object = {}) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor, ...extra });

/** A board made by the admin (its board admin); with `editors`, for those named editors only. */
async function seedBoard(admin: Page, boardId: string, title: string, editors: Identity[] | null, cards: DemoCard[]) {
  await post(admin, '/api/boards', { id: boardId, title, canvasId: CANVAS });
  if (editors) {
    await setEditing(admin, boardId, 'named');
    for (const who of editors) await addEditor(admin, boardId, who);
  }
  for (const [i, laneTitle] of LANES.entries()) {
    await send(admin, boardId, { type: 'lane.create', lane: { id: `${boardId}-lane-${i + 1}`, title: laneTitle } });
  }
  for (const c of cards) {
    await send(admin, boardId, {
      type: 'card.create',
      card: { id: c.id, laneId: `${boardId}-lane-${c.lane}`, title: c.title, statusId: c.status, x: c.x, y: ROW_Y },
    });
  }
}

const boxOf = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
};
const centreOf = async (locator: Locator) => {
  const b = await boxOf(locator);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** The screen point at the centre of a card placed at board coordinates (x, ROW_Y) of `boardId`'s first lane. */
async function boardPoint(page: Page, boardId: string, x: number) {
  const frame = await boxOf(page.getByTestId(`board-frame-${boardId}`));
  const { zoom } = await viewport(page);
  return {
    x: frame.x + (FRAME_MARGIN + DEFAULT_HEADER_WIDTH + x + CARD_W / 2) * zoom,
    y: frame.y + (FRAME_TITLE_H + ROW_Y + CARD_H / 2) * zoom,
  };
}

/** Drags the centre of `from` to a screen point, slowly enough that the cursor dot is seen travelling. */
async function dragTo(page: Page, from: Locator, to: { x: number; y: number }) {
  const start = await centreOf(from);
  await page.mouse.move(start.x, start.y, { steps: 25 });
  await page.waitForTimeout(500);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 45 });
  await page.waitForTimeout(400);
  await page.mouse.up();
}

/** A click on empty canvas: clears the selection, whose focus mode would otherwise fade the host's other cards. */
async function clearSelection(page: Page) {
  await page.mouse.move(720, 150, { steps: 10 });
  await page.mouse.click(720, 150);
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
  await page.waitForTimeout(300);
}

/** ⌥-click at a screen point, after gliding there. */
async function altClickAt(page: Page, at: { x: number; y: number }) {
  await page.mouse.move(at.x, at.y, { steps: 25 });
  await page.waitForTimeout(500);
  await page.keyboard.down('Alt');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Alt');
}

test('linked clones walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; each person signs in once so they are accounts.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  await signIn(browser, baseURL, request, HAL);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Product canvas' });
  await seedBoard(admin, PREP, 'Backlog preparation', [DANA], PREPARATION);
  await seedBoard(admin, IMPL, 'Implementation', [DANA, HAL], IMPLEMENTATION);
  const doc = (await (await admin.request.get(`/api/canvases/${CANVAS}`)).json()) as CanvasDoc;
  const [pp, pl] = [doc.placements[PREP], doc.placements[IMPL]];
  if (!pp || !pl) throw new Error('the boards are not placed');
  // The shared view "Facing edges": Close, centred on the gap between Preparation's right edge and Implementation's left.
  await addView(admin, CANVAS, {
    name: 'Facing edges',
    target: {
      kind: 'viewport',
      x: (pp.x + pl.x + 2 * (FRAME_MARGIN + DEFAULT_HEADER_WIDTH) + 1150 + CARD_W + 40) / 2,
      y: pp.y + 330,
      zoom: 0.8,
    },
    filter: null,
    scope: { kind: 'canvas' },
  });

  const owner = () => cardNode(page, PREP, 'p1').locator('.card:not(.back)');
  const clones = async () =>
    ((await (await admin.request.get(`/api/boards/${IMPL}`)).json()) as { clones?: { id: string }[] }).clones ?? [];
  const facing = async () => {
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await cameraSettled(page);
    await openPicker(page);
    await jump(page, 'Facing edges');
    await expect(owner()).toBeVisible();
  };
  const signInAs = async (who: Identity) => {
    await chooseNext(request, who);
    await page.getByTestId('account-menu-button').click();
    await page.getByTestId('account-menu-sign-out').click();
    await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
    await page.getByRole('link', { name: 'Sign in' }).click();
    await viaProvider(page);
    await expect(page.locator('.account .me')).toHaveText(who.name);
  };

  // 1. Dana, a named editor of both boards, opens the canvas on the facing edges of the two boards.
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?canvas=${CANVAS}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(page.getByTestId(`board-frame-${PREP}`)).toBeVisible();
  await facing();
  await page.mouse.move(720, 900);
  await caption(page, 'Preparation and Implementation: two teams, two boards, one canvas', 2800);

  // 2. She drags "Saved searches" onto Implementation's first lane: a clone appears, the card stays home.
  await dragTo(page, owner(), await boardPoint(page, IMPL, 40));
  // The drop asks (phase 5): Clone here.
  await expect(page.getByTestId('drop-choice')).toBeVisible();
  await page.waitForTimeout(800);
  await page.keyboard.press('c');
  await expect.poll(async () => (await clones()).length).toBe(1);
  const clone = (await clones())[0];
  if (!clone) throw new Error('no clone');
  const cloneFace = () => cardNode(page, IMPL, clone.id).locator('.card:not(.back)');
  await expect(cloneFace()).toContainText('Saved searches');
  await expect(page.getByTestId(`clone-mark-${clone.id}`)).toBeVisible();
  await expect(page.getByTestId('also-on-p1')).toHaveText('Implementation');
  await page.mouse.move(720, 900, { steps: 20 });
  await caption(page, 'Drop a card on another board: one card, now in two places', 3600);

  // 3. She ⌥-clicks the clone: the card turns Done on both boards.
  await altClickAt(page, await centreOf(cloneFace()));
  await expect(cloneFace()).toHaveAttribute('data-status', 'done');
  await expect(owner()).toHaveAttribute('data-status', 'done');
  await page.mouse.move(720, 900, { steps: 20 });
  await caption(page, 'Change it on either board: it is the same card', 3400);
  await clearSelection(page);

  // 4. Hal, a named editor of Implementation only, may arrange the clone but not change the card.
  await signInAs(HAL);
  await page.goto(`/?canvas=${CANVAS}`);
  await expect(page.getByTestId(`board-frame-${IMPL}`)).toBeVisible();
  await facing();
  await expect(cloneFace()).toBeVisible();
  await altClickAt(page, await centreOf(cloneFace()));
  await expect(page.locator('span.error')).toBeVisible();
  await expect(cloneFace()).toHaveAttribute('data-status', 'done');
  await page.mouse.move(720, 900, { steps: 10 });
  await caption(page, 'Only the owning team changes the card', 4200);
  await clearSelection(page);
  const before = await boxOf(cloneFace());
  await dragTo(page, cloneFace(), { x: before.x + before.width / 2 + 150, y: before.y + before.height / 2 });
  await expect.poll(async () => (await boxOf(cloneFace())).x).toBeGreaterThan(before.x + 100);
  await page.mouse.move(720, 900, { steps: 10 });
  await clearSelection(page);
  await caption(page, 'Delivery arranges it on its own board', 3200);

  // 5. The admin (second, unrecorded window) deletes "Saved searches": a placeholder; undo makes the clone whole.
  const removed = await send(admin, PREP, { type: 'card.delete', cardId: 'p1' });
  const { change } = (await removed.json()) as { change: { inverse: Command } };
  await expect(page.getByTestId(`clone-gone-${clone.id}`)).toBeVisible();
  await caption(page, 'Deleted on its board: the clone shows a placeholder', 3800);
  await send(admin, PREP, change.inverse, { undo: true });
  await expect(page.getByTestId(`clone-gone-${clone.id}`)).toHaveCount(0);
  await expect(cloneFace()).toContainText('Saved searches');
  await caption(page, 'Undo on the owning board brings it back', 3200);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/clones.webm');
});
