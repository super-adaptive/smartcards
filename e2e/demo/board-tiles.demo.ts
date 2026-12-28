import { expect, type Locator, type Page, test } from '@playwright/test';
import { chooseNext, type Identity, OFFSET, openPicker, viaProvider } from '../access-helpers';
import { cameraSettled, frame, viewport, zoomStep } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it: it holds the Meridian
// Freight organisation (`seed --org`), whose canvas `obeya` has six boards in four areas, side by side.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'obeya';
const START = 'network-fleet';
const DANA: Identity = { sub: 'demo-tiles-dana', name: 'Dana Director' };

const chip = (page: Page) => page.getByTestId('rollup-level');
const chipLabel = (page: Page) => chip(page).locator('.rollup-level-label');

/** Waits for the level shown (1 board tiles, 2 areas; null: boards) and for the fade-in of the tiles. */
async function atLevel(page: Page, depth: 1 | 2 | null) {
  if (depth === null) await expect(chip(page)).not.toHaveAttribute('data-depth', /.*/);
  else await expect(chip(page)).toHaveAttribute('data-depth', String(depth));
  const first = page.locator(depth === 1 ? '.board-tile' : '.rollup-tile:not(.board-tile)').first();
  if (depth !== null) await expect(first).toHaveCSS('opacity', '1');
}

const centreOf = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Moves the cursor slowly enough that its dot is seen travelling. */
const glide = async (page: Page, at: { x: number; y: number }) => {
  await page.mouse.move(at.x, at.y, { steps: 30 });
  await page.waitForTimeout(400);
};

/** ⌘-wheel steps, slow enough for the camera and the fade to be seen, until the zoom is below `below`. */
async function slowZoomOut(page: Page, below: number) {
  for (let i = 0; i < 80 && (await viewport(page)).zoom >= below; i++) {
    await zoomStep(page, 25);
    await page.waitForTimeout(120);
  }
  await cameraSettled(page);
}

async function slowZoomIn(page: Page, atLeast: number) {
  for (let i = 0; i < 80 && (await viewport(page)).zoom < atLeast; i++) {
    await zoomStep(page, -25);
    await page.waitForTimeout(120);
  }
  await cameraSettled(page);
}

/** The board tile whose head is nearest the pane's centre, for a click the camera can see. */
async function centralTile(page: Page): Promise<string> {
  return page.evaluate(() => {
    const pane = (document.querySelector('.react-flow') as HTMLElement).getBoundingClientRect();
    const cx = pane.x + pane.width / 2;
    let best = { id: '', d: Number.POSITIVE_INFINITY };
    for (const head of document.querySelectorAll<HTMLElement>('[data-testid^="board-tile-head-"]')) {
      const r = head.getBoundingClientRect();
      if (r.right < pane.left || r.left > pane.right) continue;
      const d = Math.abs(r.x + r.width / 2 - cx);
      if (d < best.d) best = { id: (head.dataset.testid as string).replace('board-tile-head-', ''), d };
    }
    return best.id;
  });
}

test('board tiles walkthrough', async ({ page, request }) => {
  page.setDefaultTimeout(20_000);
  await chooseNext(request, DANA);
  await showCursor(page);

  // 1. Dana opens Meridian Freight's programme room on Network & Fleet, at Mid.
  await page.goto(`/?canvas=${CANVAS}&board=${START}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(frame(page, START)).toBeVisible();
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await cameraSettled(page);
  await atLevel(page, null);
  await page.mouse.move(720, 1010);
  await caption(page, 'Meridian Freight: six boards in four areas', 2800);

  // 2. Zoomed out past 30 px of card width, every frame gives way to its board tile.
  await caption(page, 'Dana zooms out', 0);
  await slowZoomOut(page, 0.13);
  await atLevel(page, 1);
  await expect(chipLabel(page)).toHaveText('Board tiles');
  await page.waitForTimeout(600);
  await caption(page, 'Past 30 px, each board becomes its tile', 3200);
  await caption(page, 'Cards per status, relations inside, links out and in', 4200);

  // 3. Further out, below 18 px, an area's boards become one area tile with the figures summed.
  await caption(page, 'Further out', 0);
  await slowZoomOut(page, 0.075);
  await atLevel(page, 2);
  await expect(chipLabel(page)).toHaveText('Areas');
  await page.waitForTimeout(600);
  await caption(page, "Below 18 px, an area's boards become one area tile", 4200);

  // 4. Back in to board tiles: a status row jumps to its board, drawn.
  await caption(page, 'Back in', 0);
  await slowZoomIn(page, 0.11);
  await atLevel(page, 1);
  const boardId = await centralTile(page);
  const head = page.getByTestId(`board-tile-head-${boardId}`);
  await expect(head).toBeVisible();
  await glide(page, await centreOf(head));
  await caption(page, "Click a tile's head to jump to its board", 0);
  await head.click();
  await cameraSettled(page);
  await atLevel(page, null);
  await expect(frame(page, boardId)).toBeInViewport();
  await page.mouse.move(720, 1010, { steps: 20 });
  await caption(page, "Click a tile's head to jump to its board", 3200);

  // 5. Pin Board tiles with the chip: they stay at every zoom, and a view saves the level.
  await caption(page, 'Dana zooms out again', 0);
  await slowZoomOut(page, 0.13);
  await atLevel(page, 1);
  const pin = page.getByTestId('rollup-pin');
  await glide(page, await centreOf(pin));
  await pin.click();
  await expect(chipLabel(page)).toHaveText('Pinned: Board tiles');
  await caption(page, 'Pin Board tiles to keep them at any zoom', 0);
  await page.mouse.move(720, 600, { steps: 20 });
  await slowZoomIn(page, 0.3);
  await expect(page.locator('.board-tile').first()).toBeVisible();
  await caption(page, 'Pin Board tiles to keep them at any zoom', 3200);
  const picker = await openPicker(page);
  await expect(picker.getByTestId('view-save-level')).toBeChecked();
  await picker.getByLabel('View name').pressSequentially('Board tiles overview', { delay: 60 });
  await page.waitForTimeout(500);
  await caption(page, 'Save a view with its level: the pin comes back with it', 0);
  await picker.getByLabel('View name').press('Enter');
  await expect(picker.getByText('Board tiles overview', { exact: true })).toBeVisible();
  await page.waitForTimeout(2800);
  await page.keyboard.press('Escape');

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/board-tiles.webm');
});
