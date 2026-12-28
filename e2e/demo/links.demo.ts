import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN } from '../../src/shared/layout';
import {
  ADMIN,
  actor,
  addBoardAdmin,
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
import { cameraSettled, cardNode } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-links';
const PAY = 'demo-links-pay';
const PLAT = 'demo-links-plat';
const DANA: Identity = { sub: 'demo-links-dana', name: 'Dana Dev' };
const PAT: Identity = { sub: 'demo-links-pat', name: 'Pat Platform' };
const VIC: Identity = { sub: 'demo-links-vic', name: 'Vic Viewer' };
const LANES = ['Customer value', 'Delivery', 'Enablement'];

interface DemoCard {
  id: string;
  title: string;
  lane: number;
  x: number;
  y: number;
  status: string;
}
// "Refund API" sits at Payments' right edge and "Idempotency keys" at Platform's left, so both share the Close view;
// the rest of each board runs away from the gap, so no line is drawn across a card.
const PAYMENTS: DemoCard[] = [
  { id: 'c1', title: 'Refund API', lane: 1, x: 1150, y: 40, status: 'in-progress' },
  { id: 'c2', title: 'Card tokenisation', lane: 1, x: 930, y: 40, status: 'done' },
  { id: 'c3', title: 'Checkout redesign', lane: 1, x: 710, y: 40, status: 'in-progress' },
  { id: 'c4', title: 'Ledger export', lane: 2, x: 1150, y: 40, status: 'not-started' },
  { id: 'c5', title: 'Fraud rules v2', lane: 2, x: 930, y: 40, status: 'blocked' },
  { id: 'c6', title: 'Payout schedule', lane: 3, x: 1150, y: 40, status: 'needs-decision' },
  { id: 'c7', title: 'Dispute handling', lane: 3, x: 930, y: 40, status: 'in-progress' },
];
const PLATFORM: DemoCard[] = [
  { id: 'c1', title: 'Idempotency keys', lane: 1, x: 40, y: 100, status: 'in-progress' },
  { id: 'c2', title: 'Rate limits', lane: 1, x: 260, y: 100, status: 'not-started' },
  { id: 'c3', title: 'Audit log', lane: 1, x: 480, y: 100, status: 'in-progress' },
  { id: 'c4', title: 'Service mesh', lane: 2, x: 40, y: 100, status: 'done' },
  { id: 'c5', title: 'Secrets rotation', lane: 2, x: 260, y: 100, status: 'blocked' },
  { id: 'c6', title: 'Runbook library', lane: 3, x: 40, y: 100, status: 'in-progress' },
  { id: 'c7', title: 'Error budgets', lane: 3, x: 260, y: 100, status: 'needs-decision' },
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
    await send(admin, boardId, { type: 'lane.create', lane: { id: `lane-${i + 1}`, title: laneTitle } });
  }
  for (const c of cards) {
    await send(admin, boardId, {
      type: 'card.create',
      card: { id: c.id, laneId: `lane-${c.lane}`, title: c.title, statusId: c.status, x: c.x, y: c.y },
    });
  }
}

/** The mouse to the centre of a locator, in steps so the cursor dot is seen travelling. */
async function glideTo(page: Page, target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 25 });
}

test('cross-board links walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; each person signs in once so they are accounts.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  await signIn(browser, baseURL, request, PAT);
  await signIn(browser, baseURL, request, VIC);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Delivery canvas' });
  await seedBoard(admin, PAY, 'Payments', [DANA], PAYMENTS);
  await seedBoard(admin, PLAT, 'Platform', [], PLATFORM);
  await addBoardAdmin(admin, PLAT, PAT);
  // Chains inside each board, so a chain that crosses the link has something to light up.
  await send(admin, PAY, { type: 'relation.add', relation: { id: 'r1', typeId: 'needs', from: 'c2', to: 'c1' } });
  await send(admin, PLAT, { type: 'relation.add', relation: { id: 'r1', typeId: 'needs', from: 'c1', to: 'c2' } });
  await send(admin, PLAT, { type: 'config.update', patch: { incomingLinks: 'editor' } });
  const doc = (await (await admin.request.get(`/api/canvases/${CANVAS}`)).json()) as CanvasDoc;
  const [pp, pl] = [doc.placements[PAY], doc.placements[PLAT]];
  if (!pp || !pl) throw new Error('the boards are not placed');
  // The shared view "Facing edges": Close, centred on the gap between Payments' right edge and Platform's left.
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

  const refund = () => cardNode(page, PAY, 'c1');
  const idem = () => cardNode(page, PLAT, 'c1');
  const edges = page.locator('[data-testid^="link-edge-"]');
  const facing = async () => {
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await cameraSettled(page);
    await openPicker(page);
    await jump(page, 'Facing edges');
    await expect(refund()).toBeVisible();
    await expect(idem()).toBeVisible();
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

  // 1. Dana, a named editor of Payments, opens the canvas on the facing edges of the two boards.
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?board=${PAY}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(page.getByTestId(`board-frame-${PAY}`)).toBeVisible();
  await facing();
  await page.mouse.move(720, 540);
  await caption(page, 'Payments and Platform: two teams, two boards, one canvas', 2800);

  // 2. She drags from "Refund API" to "Idempotency keys"; Platform's setting decides what happens.
  await glideTo(page, refund());
  const dot = await refund().locator('.react-flow__handle.source').boundingBox();
  if (!dot) throw new Error('no source dot');
  // The outer half of the dot: its inner half lies under the card's face.
  const [dx, dy] = [dot.x + dot.width - 3, dot.y + dot.height / 2];
  await page.mouse.move(dx, dy, { steps: 10 });
  await page.waitForTimeout(500);
  await page.mouse.down();
  const to = await idem().boundingBox();
  if (!to) throw new Error('no target card');
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 40 });
  await page.waitForTimeout(400);
  await page.mouse.up();
  const picker = page.getByTestId('relation-picker');
  await expect(picker).toBeVisible();
  await expect(page.getByTestId('relation-picker-outcome')).toHaveText('Waits for an EDITOR of Platform');
  await caption(page, "Link a card to another team's board: their setting decides", 3200);
  await picker.getByRole('button', { name: /needs/ }).hover();
  await page.waitForTimeout(500);
  await picker.getByRole('button', { name: /needs/ }).click();
  // Lines draw only for the cards one looks at: rest the pointer on the linked card.
  await glideTo(page, idem());
  const edge = edges.first();
  await expect(edge).toHaveAttribute('data-pending', 'true');
  await caption(page, 'Waiting links are dashed until Platform answers', 3200);

  // 3. Pat, a board admin of Platform, sees the request on his own board and approves it.
  await signInAs(PAT);
  await page.goto(`/?board=${PLAT}`);
  await expect(page.getByTestId(`board-frame-${PLAT}`)).toBeVisible();
  await expect(page.getByTestId('link-requests-button')).toHaveText('Requests (1)');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await page.getByTestId('link-requests-button').hover();
  await page.waitForTimeout(500);
  await page.getByTestId('link-requests-button').click();
  const pop = page.getByRole('dialog', { name: 'Link requests' });
  await expect(pop).toBeVisible();
  await caption(page, 'Platform sees the request on its own board', 3000);
  const approve = pop.getByRole('button', { name: /^Approve/ });
  await approve.hover();
  await page.waitForTimeout(600);
  await approve.click();
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await facing();
  await glideTo(page, idem());
  await expect(edges.first()).toHaveAttribute('data-pending', 'false');
  await caption(page, 'Approved, logged and live on both boards', 3000);

  // 4. Pat selects "Refund API": what is outside its chain dims, on both boards.
  await glideTo(page, refund().getByTestId('card-c1'));
  await page.waitForTimeout(400);
  await refund().getByTestId('card-c1').click();
  await expect(cardNode(page, PAY, 'c7')).toHaveClass(/dimmed/);
  await expect(cardNode(page, PLAT, 'c7')).toHaveClass(/dimmed/);
  await expect(idem()).not.toHaveClass(/dimmed/);
  await page.mouse.move(720, 900, { steps: 15 });
  await caption(page, 'Chains follow links across boards', 3400);

  // A click flips the card to its back, where the mark would be out of sight: flip it back, then clear the selection.
  const back = await refund().boundingBox();
  if (!back) throw new Error('no card');
  await page.mouse.click(back.x + back.width / 2, back.y + back.height - 12);
  await page.waitForTimeout(700);
  await page.mouse.click(720, 200);
  await expect(cardNode(page, PAY, 'c7')).not.toHaveClass(/dimmed/);

  // 5. The admin (second, unrecorded window) deletes "Idempotency keys": the link dangles; undo draws it again.
  const removed = await send(admin, PLAT, { type: 'card.delete', cardId: 'c1' });
  const { change } = (await removed.json()) as { change: { inverse: unknown } };
  await expect(idem()).toHaveCount(0);
  await expect(page.getByTestId(`link-dangling-${PAY}/c1`)).toBeVisible();
  // The mark is 12 px: a demo-only ring points at it (the video shows no tooltips and the mark is easy to miss).
  const mark = await page.getByTestId(`link-dangling-${PAY}/c1`).boundingBox();
  if (!mark) throw new Error('no mark');
  await page.evaluate(
    ({ x, y }) => {
      const ring = document.createElement('div');
      ring.id = 'demo-ring';
      ring.style.cssText = `position:fixed;left:${x - 22}px;top:${y - 22}px;width:44px;height:44px;border-radius:50%;border:4px solid #d92d20;z-index:2147483646;pointer-events:none;`;
      document.body.appendChild(ring);
    },
    { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 },
  );
  await caption(page, 'A deleted card leaves the link visibly dangling', 3600);
  await send(admin, PLAT, change.inverse, { undo: true });
  await page.evaluate(() => document.getElementById('demo-ring')?.remove());
  await expect(idem()).toBeVisible();
  await expect(page.getByTestId(`link-dangling-${PAY}/c1`)).toHaveCount(0);
  await glideTo(page, idem());
  await expect(edges.first()).toBeVisible();
  await caption(page, 'Undo brings the link back', 3000);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/links.webm');
});
