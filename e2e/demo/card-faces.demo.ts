import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN } from '../../src/shared/layout';
import {
  ADMIN,
  actor,
  addView,
  chooseNext,
  type Identity,
  jump,
  OFFSET,
  openPicker,
  post,
  signIn,
  viaProvider,
} from '../access-helpers';
import { cameraSettled, cardNode } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the clones demo uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-faces';
const PREP = 'demo-faces-prep';
const IMPL = 'demo-faces-impl';
const DANA: Identity = { sub: 'demo-faces-dana', name: 'Dana Product' };
const LANES = ['Customer value', 'Delivery'];
const ROW_Y = 90;

const send = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });

async function seedBoard(admin: Page, boardId: string, title: string, cards: [string, string, number][]) {
  await post(admin, '/api/boards', { id: boardId, title, canvasId: CANVAS });
  for (const [i, laneTitle] of LANES.entries()) {
    await send(admin, boardId, { type: 'lane.create', lane: { id: `${boardId}-lane-${i + 1}`, title: laneTitle } });
  }
  for (const [id, title, x] of cards) {
    await send(admin, boardId, {
      type: 'card.create',
      card: { id, laneId: `${boardId}-lane-1`, title, statusId: 'in-progress', x, y: ROW_Y },
    });
  }
}

const centreOf = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Glides the cursor to the locator, pauses so the eye can follow, then clicks it. */
async function glideClick(page: Page, target: Locator) {
  const at = await centreOf(target);
  await page.mouse.move(at.x, at.y, { steps: 30 });
  await page.waitForTimeout(600);
  await page.mouse.click(at.x, at.y);
}

test('card faces walkthrough', async ({ page, browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Product canvas' });
  await seedBoard(admin, PREP, 'Backlog preparation', [
    ['p1', 'Saved searches', 1150],
    ['p2', 'Import wizard', 930],
  ]);
  await seedBoard(admin, IMPL, 'Implementation', [['i1', 'Importer API', 700]]);
  await send(admin, IMPL, {
    type: 'clone.add',
    clone: { id: 'k1', of: { boardId: PREP, cardId: 'p1' }, laneId: `${IMPL}-lane-1`, x: 40, y: ROW_Y },
  });
  const doc = (await (await admin.request.get(`/api/canvases/${CANVAS}`)).json()) as CanvasDoc;
  const [pp, pl] = [doc.placements[PREP], doc.placements[IMPL]];
  if (!pp || !pl) throw new Error('the boards are not placed');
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

  const source = () => cardNode(page, PREP, 'p1').locator('.card:not(.back)');
  const clone = () => cardNode(page, IMPL, 'k1').locator('.card:not(.back)');
  const idle = () => page.mouse.move(720, 960, { steps: 15 });

  // 1. Dana opens the canvas on the facing edges: the source carries a chip, the clone another.
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?canvas=${CANVAS}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(page.getByTestId(`board-frame-${PREP}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Facing edges');
  await expect(source()).toBeVisible();
  await expect(clone()).toBeVisible();
  await idle();
  await caption(page, 'One card on two boards: both show where the other one is', 3600);

  // 2. She flips the clone: the chip is on the back too, and nothing of the front shows through.
  await glideClick(page, page.getByTestId('card-k1'));
  await expect(page.getByTestId('clone-mark-k1-back')).toBeVisible();
  await idle();
  await caption(page, 'Flip the clone: the location is on its back too', 3600);
  await glideClick(page, page.getByTestId('card-back-k1'));
  await expect(page.getByTestId('card-k1')).toBeVisible();

  // 3. She flips the source: the same chip, naming the board that shows it.
  await glideClick(page, page.getByTestId('card-p1'));
  await expect(page.getByTestId('also-on-p1-back')).toBeVisible();
  await idle();
  await caption(page, 'The source says where it is also shown', 3400);
  await glideClick(page, page.getByTestId('card-back-p1'));
  await expect(page.getByTestId('card-p1')).toBeVisible();

  // 4. Jump: clone → source → clone.
  await glideClick(page, page.getByTestId('clone-mark-k1').locator('.clone-chip-text'));
  await cameraSettled(page);
  await expect(source()).toBeVisible();
  await idle();
  await caption(page, 'Click the location: the camera takes you to the source card', 3600);
  await glideClick(page, page.getByTestId('also-on-p1').locator('.clone-chip-text'));
  await cameraSettled(page);
  await expect(clone()).toBeVisible();
  await idle();
  await caption(page, 'And back to the clone', 3200);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/card-faces.webm');
});
