import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { CARD_H, CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN, FRAME_TITLE_H } from '../../src/shared/layout';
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

const CANVAS = 'demo-move';
const PREP = 'demo-move-prep';
const IMPL = 'demo-move-impl';
const DANA: Identity = { sub: 'demo-move-dana', name: 'Dana Product' };
const LANES = ['Customer value', 'Delivery', 'Enablement'];
const ROW_Y = 90;

interface DemoCard {
  id: string;
  title: string;
  lane: number;
  x: number;
  status: string;
}
// The cards that travel sit at Preparation's right edge and Implementation's lanes are clear at its left edge, so the
// drag paths cross no card.
const PREPARATION: DemoCard[] = [
  { id: 'p1', title: 'Saved searches', lane: 1, x: 1150, status: 'in-progress' },
  { id: 'p2', title: 'Import wizard', lane: 1, x: 930, status: 'not-started' },
  { id: 'p3', title: 'Pricing page copy', lane: 1, x: 710, status: 'done' },
  { id: 'p4', title: 'Onboarding emails', lane: 2, x: 1150, status: 'needs-decision' },
  { id: 'p5', title: 'Usage report', lane: 2, x: 930, status: 'in-progress' },
  { id: 'p6', title: 'Partner brief', lane: 3, x: 1150, status: 'not-started' },
];
const IMPLEMENTATION: DemoCard[] = [
  { id: 'i1', title: 'Search index rebuild', lane: 1, x: 480, status: 'in-progress' },
  { id: 'i2', title: 'Importer API', lane: 1, x: 700, status: 'in-progress' },
  { id: 'i4', title: 'Staging refresh', lane: 2, x: 480, status: 'done' },
  { id: 'i6', title: 'Runbook update', lane: 3, x: 480, status: 'blocked' },
];

const send = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });

/** A board made by the admin (its board admin), for its named editors only. */
async function seedBoard(admin: Page, boardId: string, title: string, editors: Identity[], cards: DemoCard[]) {
  await post(admin, '/api/boards', { id: boardId, title, canvasId: CANVAS });
  await setEditing(admin, boardId, 'named');
  for (const who of editors) await addEditor(admin, boardId, who);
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

/** Takes `from` and glides it to a screen point, slowly enough that the cursor dot is seen travelling; still held. */
async function dragHeld(page: Page, from: Locator, to: { x: number; y: number }) {
  const start = await centreOf(from);
  await page.mouse.move(start.x, start.y, { steps: 25 });
  await page.waitForTimeout(500);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 45 });
  await page.waitForTimeout(400);
}

/** Glides the cursor to the middle of a locator, pauses so the eye can follow, then presses it. */
async function glideClick(page: Page, target: Locator, button: 'left' | 'right' = 'left') {
  const at = await centreOf(target);
  await page.mouse.move(at.x, at.y, { steps: 25 });
  await page.waitForTimeout(500);
  await page.mouse.click(at.x, at.y, { button });
}

/** A click on empty canvas: clears the selection, whose focus mode would otherwise fade the other cards. */
async function clearSelection(page: Page) {
  await page.mouse.move(720, 150, { steps: 10 });
  await page.mouse.click(720, 150);
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
  await page.waitForTimeout(300);
}

test('move or clone walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; Dana signs in once so she is an account.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Product canvas' });
  await seedBoard(admin, PREP, 'Backlog preparation', [DANA], PREPARATION);
  await seedBoard(admin, IMPL, 'Implementation', [DANA], IMPLEMENTATION);
  await send(admin, PREP, { type: 'relation.add', relation: { typeId: 'blocks', from: 'p1', to: 'p2' } });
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
  const cardOn = async (boardId: string, cardId: string) =>
    ((await (await admin.request.get(`/api/boards/${boardId}`)).json()) as { cards: { id: string }[] }).cards.some(
      (c) => c.id === cardId,
    );
  const clones = async () =>
    ((await (await admin.request.get(`/api/boards/${IMPL}`)).json()) as { clones?: { id: string }[] }).clones ?? [];
  const faceOf = (boardId: string, cardId: string) => cardNode(page, boardId, cardId).locator('.card:not(.back)');

  // 1. Dana, a named editor of both boards, opens the canvas on their facing edges.
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?canvas=${CANVAS}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(page.getByTestId(`board-frame-${PREP}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Facing edges');
  await expect(faceOf(PREP, 'p1')).toBeVisible();
  await page.mouse.move(720, 900);
  await caption(page, '"Saved searches" blocks "Import wizard": both on Backlog preparation', 3000);

  // 2. She drags "Saved searches" onto Implementation and lets go: the board asks what to do.
  await dragHeld(page, faceOf(PREP, 'p1'), await boardPoint(page, IMPL, 40));
  await page.mouse.up();
  await expect(page.getByTestId('drop-choice')).toBeVisible();
  await caption(page, 'Let go on another board: Move here, Clone here or Cancel', 3200);
  await page.keyboard.press('m');
  await expect.poll(() => cardOn(IMPL, 'p1')).toBe(true);
  await expect(faceOf(IMPL, 'p1')).toBeVisible();
  await page.mouse.move(720, 900, { steps: 20 });
  await caption(page, 'Moved: the card now lives on Implementation, its relation became a link', 3800);

  // 3. Its history says where it came from.
  await faceOf(IMPL, 'p1').click({ modifiers: ['Meta'] });
  await glideClick(page, page.getByRole('tab', { name: 'History' }));
  await expect(
    page.locator('li.cm-history-item').filter({ hasText: 'Moved here from Backlog preparation' }),
  ).toHaveCount(1);
  await caption(page, 'Its history goes with it', 2800);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // 4. ⌘Z: one step brings it home, with its relation.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => cardOn(PREP, 'p1')).toBe(true);
  await expect(faceOf(PREP, 'p1')).toBeVisible();
  await caption(page, 'One ⌘Z brings it back, relation and all', 3000);
  await clearSelection(page);

  // 5. ⌥-drag "Import wizard": the mark says it will clone, and letting go clones at once.
  await dragHeld(page, faceOf(PREP, 'p2'), await boardPoint(page, IMPL, 260));
  await page.keyboard.down('Alt');
  await expect(page.getByTestId('card-p2').locator('span.drag-clone-mark')).toBeVisible();
  await caption(page, 'Hold ⌥ while dragging: the card is marked to clone', 3000);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect.poll(async () => (await clones()).length).toBe(1);
  await expect(page.getByTestId('drop-choice')).toHaveCount(0);
  await page.mouse.move(720, 900, { steps: 20 });
  await caption(page, 'Let go: a linked clone, no question asked', 3000);
  await clearSelection(page);

  // 6. The card menu: Move to board ▸ Implementation ▸ Delivery.
  await glideClick(page, faceOf(PREP, 'p5'), 'right');
  await glideClick(page, page.getByTestId('menu-move-to-board'));
  await glideClick(page, page.getByTestId(`menu-move-board-${IMPL}`));
  await expect(page.getByTestId(`menu-move-lane-${IMPL}-${IMPL}-lane-2`)).toBeVisible();
  await caption(page, 'Or from the card menu: Move to board, then a lane', 2600);
  await glideClick(page, page.getByTestId(`menu-move-lane-${IMPL}-${IMPL}-lane-2`));
  await expect.poll(() => cardOn(IMPL, 'p5')).toBe(true);
  await expect(faceOf(IMPL, 'p5')).toBeVisible();
  await page.mouse.move(720, 900, { steps: 20 });
  await caption(page, '"Usage report" is now in Delivery on Implementation', 3200);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/move-or-clone.webm');
});
