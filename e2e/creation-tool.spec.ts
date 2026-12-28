// The creation toolbar's Card tool in a real browser, on the login server (access project): the viewer-kind account
// and the brainstorm board live there. Each test has a canvas and board of its own.

import {
  addEditor,
  boardCommand,
  boardOf,
  makeBrainstorm,
  meridian,
  openBoard,
  post,
  seedBoard,
  setEditing,
  stickiesOf,
} from './access-helpers';
import { SERVERS, storageStateFor } from './auth';
import { boxOf, notice } from './clone-world';
import { type Browser, expect, type Page, test } from './fixtures';
import { cameraSettled, cardNode, uniqueBoardId, viewport, zoomOutTo } from './helpers';

test.setTimeout(90_000);

const selectTool = (page: Page) => page.getByTestId('tool-select');
const cardTool = (page: Page) => page.getByTestId('tool-card');
const editor = (page: Page) => page.getByRole('textbox', { name: 'Card title' });
const toast = (page: Page) => page.locator('.canvas-toast');
const cardsOf = async (page: Page, boardId: string) => (await boardOf(page, boardId)).cards;

/** A board with `n` lanes (lane-1 .. lane-n, the first with card c1), opened at Close. Returns its id. */
async function world(admin: Page, lanes = 1) {
  const boardId = await seedBoard(admin);
  for (let i = 2; i <= lanes; i++) {
    await boardCommand(admin, boardId, { type: 'lane.create', lane: { id: `lane-${i}`, title: `Lane ${i}` } });
  }
  await openBoard(admin, boardId);
  await cameraSettled(admin); // the zoom to Close is animated; a point measured before it ends is off
  return boardId;
}

/** A point in the lane that is on screen (a lane can be taller than the window), `dx` right of its left edge. */
async function inLane(page: Page, laneId: string, dx = 500) {
  const box = await boxOf(page.getByTestId(`lane-${laneId}`));
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return { x: clamp(box.x + dx, 150, 1450), y: clamp(box.y + box.height / 2, 200, 700) };
}

async function as(browser: Browser, role: 'carol' | 'viewer') {
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor(role, 'access'),
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1600, height: 900 });
  return page;
}

test('one-shot: click Card, click a lane, a card appears with its title editing, tool back to Select', async ({
  page,
}) => {
  const boardId = await world(page);
  await cardTool(page).click();
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.canvas.creating')).toHaveCount(1);
  const at = await inLane(page, 'lane-1');
  await page.mouse.click(at.x, at.y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('One shot');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cardsOf(page, boardId)).map((c) => c.title)).toContain('One shot');
  await expect(selectTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.canvas.creating')).toHaveCount(0);
  // Back on Select, a click on the lane makes nothing.
  await page.mouse.click(at.x, at.y + 60);
  await page.waitForTimeout(300);
  expect(await cardsOf(page, boardId)).toHaveLength(2);
});

test('persistent: shift-click Card, click three lanes, three cards; Esc ends editing, tool stays; Esc again, Select', async ({
  page,
}) => {
  const boardId = await world(page, 3);
  await cardTool(page).click({ modifiers: ['Shift'] });
  await expect(cardTool(page)).toHaveAttribute('data-sticky', 'true');
  for (const [i, lane] of ['lane-1', 'lane-2', 'lane-3'].entries()) {
    const at = await inLane(page, lane, 700);
    await page.mouse.click(at.x, at.y);
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type(`Sticky ${i + 1}`);
    if (i < 2) await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  }
  // Enter commits the last title; the first two were committed by the clicks that made the next cards.
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await cardsOf(page, boardId)).map((c) => c.title).filter((t) => t.startsWith('Sticky')))
    .toEqual(['Sticky 1', 'Sticky 2', 'Sticky 3']);
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTool(page)).toHaveAttribute('data-sticky', 'true');
  // Esc while a title is edited ends the editing and keeps the tool; the next Esc leaves the mode.
  const at = await inLane(page, 'lane-1', 1000);
  await page.mouse.click(at.x, at.y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(selectTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTool(page)).not.toHaveAttribute('data-sticky', 'true');
});

test('outside a lane: no card, the notice "Click inside a lane", the tool stays armed', async ({ page }) => {
  const boardId = await world(page);
  await cardTool(page).click();
  // Pan the board off to the right, so the left of the window is bare canvas outside every frame.
  await page.mouse.move(800, 450);
  await page.mouse.wheel(-1000, 0);
  await cameraSettled(page);
  const frameBox = await boxOf(page.getByTestId(`board-frame-${boardId}`));
  expect(frameBox.x, 'bare canvas left of the frame').toBeGreaterThan(100);
  await page.mouse.click(frameBox.x - 60, 450);
  await expect(toast(page).or(notice(page)).filter({ hasText: 'Click inside a lane' }).first()).toBeVisible();
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  expect(await cardsOf(page, boardId)).toHaveLength(1);
});

test('inside a board but outside every lane: no card, the board notice, the tool stays armed', async ({ page }) => {
  const boardId = await world(page);
  await cardTool(page).click();
  // The lane header column sits inside the frame but is not the lane's body. At Close it is off the window's left: pan.
  await page.mouse.move(800, 450);
  await page.mouse.wheel(-600, 0);
  await cameraSettled(page);
  const head = await boxOf(page.locator('.lane-header').first());
  expect(head.x, 'the lane header is on screen').toBeGreaterThan(0);
  await page.mouse.click(head.x + 4, head.y + head.height - 6);
  await expect(page.locator('span.error')).toHaveText('Click inside a lane');
  await expect(toast(page)).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  expect(await cardsOf(page, boardId)).toHaveLength(1);
});

test('while armed, clicking an existing card creates beside it and does not select it', async ({ page }) => {
  const boardId = await world(page);
  const card = cardNode(page, boardId, 'c1');
  const box = await boxOf(card);
  // Positive control: with the Select tool, a click does select the card, so the class below is the right one.
  await card.click();
  await expect(card).toHaveClass(/selected/);
  await page.mouse.click(box.x + box.width + 300, box.y + box.height + 150);
  await expect(card).not.toHaveClass(/selected/);
  await cardTool(page).click();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(editor(page)).toBeFocused();
  await expect(card).not.toHaveClass(/selected/);
  await page.keyboard.type('Beside');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cardsOf(page, boardId)).length).toBe(2);
  await expect(card).not.toHaveClass(/selected/);
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
});

test('while armed (sticky), a modified click is a meeting gesture: ⌥-click marks Done, no card, tool stays', async ({
  page,
}) => {
  const boardId = await world(page);
  await expect(page.getByTestId('card-c1')).not.toHaveAttribute('data-status', 'done');
  await cardTool(page).click({ modifiers: ['Shift'] });
  await expect(cardTool(page)).toHaveAttribute('data-sticky', 'true');
  await cardNode(page, boardId, 'c1').click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  expect(await cardsOf(page, boardId)).toHaveLength(1);
  await expect(editor(page)).toHaveCount(0);
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTool(page)).toHaveAttribute('data-sticky', 'true');
});

test('Space-drag pan while armed creates nothing', async ({ page }) => {
  const boardId = await world(page);
  await cardTool(page).click();
  const before = await viewport(page);
  const at = await inLane(page, 'lane-1', 600);
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(at.x - 120, at.y - 40, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  await cameraSettled(page);
  const after = await viewport(page);
  expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y)).toBeGreaterThan(40);
  await expect(editor(page)).toHaveCount(0);
  expect(await cardsOf(page, boardId)).toHaveLength(1);
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
});

test('at Far, Card is disabled; zooming to Far while armed returns to Select', async ({ page }) => {
  await world(page);
  await cardTool(page).click();
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await cameraSettled(page);
  await expect(cardTool(page)).toBeDisabled();
  await expect(selectTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTool(page)).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await expect(cardTool(page)).toBeEnabled();
  // Zooming out by wheel while armed also disarms.
  await cardTool(page).click();
  await zoomOutTo(page, 0.1);
  await expect(selectTool(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(cardTool(page)).toBeDisabled();
});

test('a viewer-kind account sees no Card button', async ({ browser, page: admin }) => {
  const boardId = await world(admin);
  const hannah = await as(browser, 'viewer');
  await hannah.goto(`/?board=${boardId}`);
  await expect(hannah.getByTestId(`board-frame-${boardId}`)).toBeVisible();
  await expect(hannah.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await expect(cardTool(hannah)).toHaveCount(0);
  await expect(selectTool(hannah)).toHaveCount(0);
});

test('a member on a brainstorm board can place a sticky with Card', async ({ browser, page: admin }) => {
  const canvasId = uniqueBoardId('ct-bs');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const { id } = await makeBrainstorm(admin, { canvasId, id: `${canvasId}-bs`, title: 'Ideas' });
  await setEditing(admin, id, 'named');
  await addEditor(admin, id, meridian('bob'));
  // Carol is a member the board does not list: she may write her own stickies only, and the Card tool is there.
  const carol = await as(browser, 'carol');
  await carol.goto(`/?board=${id}`);
  await expect(carol.getByTestId(`board-frame-${id}`)).toBeVisible();
  await carol.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(carol);
  await expect(cardTool(carol)).toBeVisible();
  await cardTool(carol).click();
  const at = await inLane(carol, 'ideas', 600);
  await carol.mouse.click(at.x, at.y);
  await expect(editor(carol)).toBeFocused();
  await carol.keyboard.type('Carols sticky');
  await carol.keyboard.press('Enter');
  await expect.poll(async () => (await stickiesOf(carol, id)).map((c) => c.title)).toContain('Carols sticky');
  await expect(selectTool(carol)).toHaveAttribute('aria-pressed', 'true');
});

test('N still creates a card at the pointer', async ({ page }) => {
  const boardId = await world(page);
  const at = await inLane(page, 'lane-1', 700);
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('n');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('By N');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cardsOf(page, boardId)).map((c) => c.title)).toContain('By N');
  await expect(selectTool(page)).toHaveAttribute('aria-pressed', 'true');
});
