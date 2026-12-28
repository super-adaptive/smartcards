import { expect, type Locator, type Page, test } from '@playwright/test';
import type { Command } from '../../src/shared/types';
import {
  ADMIN,
  actor,
  canvasCommand,
  chooseNext,
  type Identity,
  OFFSET,
  openPicker,
  placeAt,
  post,
  seedAreaAs,
  signIn,
  viaProvider,
} from '../access-helpers';
import { cameraSettled, frame, viewport, zoomStep } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-agg';
const DANA: Identity = { sub: 'demo-agg-dana', name: 'Dana Director' };
const ERIN: Identity = { sub: 'demo-agg-erin', name: 'Erin Editor' };

// Frames are about 1,756 px wide and 630 px tall: areas sit in blocks, 2,000 apart across and 2,400 down (Acme's own board 3,800 down). The
// rows are far apart for the video only: a tile's panel is clamped to its tile, and a 1440x1080 capture needs tiles
// tall enough to show every row of the panel.
const BOARDS = [
  { id: 'agg-search', title: 'Search', area: 'a-product', at: [0, 0] },
  { id: 'agg-search-2', title: 'Search relevance', area: 'a-product', at: [2000, 0] },
  { id: 'agg-accounts', title: 'Accounts', area: 'a-product', at: [0, 2400] },
  { id: 'agg-product', title: 'Product', area: 'a-product', at: [2000, 2400] },
  { id: 'agg-infra', title: 'Infra', area: 'a-platform', at: [4400, 0] },
  { id: 'agg-data', title: 'Data', area: 'a-platform', at: [4400, 2400] },
  { id: 'agg-acme', title: 'Acme', area: 'a-acme', at: [0, 3800] },
] as const;

const STATUSES = ['in-progress', 'not-started', 'blocked', 'needs-decision', 'done'];
const TITLES = [
  'Ranking model',
  'Query suggestions',
  'Typo tolerance',
  'Index rebuild',
  'Facet filters',
  'Synonyms list',
  'Result snippets',
  'Zero-result page',
  'Latency budget',
  'Saved searches',
];

const send = (page: Page, boardId: string, command: Command) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });

async function fill(admin: Page, boardId: string, index: number) {
  await send(admin, boardId, { type: 'lane.create', lane: { id: 'lane-1', title: 'Delivery' } });
  await send(admin, boardId, { type: 'lane.create', lane: { id: 'lane-2', title: 'Quality' } });
  const count = 8 + (index % 3);
  for (let k = 0; k < count; k++) {
    const statusId =
      k === 0 ? 'in-progress' : k === 2 ? 'not-started' : (STATUSES[(k + index) % STATUSES.length] as string);
    await send(admin, boardId, {
      type: 'card.create',
      card: {
        id: `c${k + 1}`,
        laneId: k % 2 === 0 ? 'lane-1' : 'lane-2',
        title: TITLES[k % TITLES.length] as string,
        statusId,
        x: 40 + 220 * Math.floor(k / 2),
        y: 60,
      },
    });
  }
  await send(admin, boardId, { type: 'relation.add', relation: { typeId: 'blocks', from: 'c1', to: 'c2' } });
  for (const [laneId, id, title] of [
    ['lane-1', 'v1', 'Launch on time'],
    ['lane-1', 'v2', 'Cut support load'],
    ['lane-2', 'v3', 'Fewer incidents'],
  ] as const) {
    await send(admin, boardId, { type: 'valueCard.add', laneId, valueCard: { id, title } });
  }
  await send(admin, boardId, { type: 'valueCard.setAchieved', laneId: 'lane-1', valueCardId: 'v1', achieved: true });
}

const chip = (page: Page) => page.getByTestId('rollup-level');
const tile = (page: Page, areaId: string) => page.getByTestId(`rollup-tile-${areaId}`);

/** Waits for the level shown (2: areas, 1: board tiles, null: boards) and for the fade-in of its first area tile. */
async function atLevel(page: Page, depth: number | null, firstTile?: string) {
  if (depth === null) await expect(chip(page)).not.toHaveAttribute('data-depth', /.*/);
  else await expect(chip(page)).toHaveAttribute('data-depth', String(depth));
  if (firstTile) await expect(tile(page, firstTile)).toHaveCSS('opacity', '1');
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

async function fitCanvas(page: Page) {
  await page.getByRole('button', { name: 'Fit canvas' }).click();
  await cameraSettled(page);
}

test('aggregation walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST in a window that is not recorded; Dana and Erin sign in once so they are accounts.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  const erin = await signIn(browser, baseURL, request, ERIN);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Acme canvas' });
  for (const b of BOARDS) {
    await post(admin, '/api/boards', { id: b.id, title: b.title, canvasId: CANVAS });
  }
  await Promise.all(BOARDS.map((b, i) => fill(admin, b.id, i)));
  // The server placed the frames in a row; stage them far apart first so no final place is taken by one not yet moved.
  for (const [i, b] of BOARDS.entries()) await placeAt(admin, CANVAS, b.id, i * 2000, 30_000);
  for (const b of BOARDS) await placeAt(admin, CANVAS, b.id, b.at[0], b.at[1]);
  const idsOf = (areaId: string) => BOARDS.filter((b) => b.area === areaId).map((b) => b.id);
  await seedAreaAs(admin, CANVAS, { id: 'a-product', title: 'Product' }, idsOf('a-product'));
  await seedAreaAs(admin, CANVAS, { id: 'a-platform', title: 'Platform' }, idsOf('a-platform'));
  await seedAreaAs(admin, CANVAS, { id: 'a-acme', title: 'Acme' }, idsOf('a-acme'));

  // Search blocks a card on Infra, and Acme waits on Product: red dotted lines join their tiles when zoomed out.
  for (const [from, to] of [
    [
      ['agg-search', 'c2'],
      ['agg-infra', 'c3'],
    ],
    [
      ['agg-product', 'c3'],
      ['agg-acme', 'c3'],
    ],
  ] as const) {
    await canvasCommand(admin, CANVAS, {
      type: 'link.add',
      link: {
        typeId: 'blocks',
        from: { boardId: from[0], cardId: from[1] },
        to: { boardId: to[0], cardId: to[1] },
      },
      via: 'from',
    });
  }

  // 1. Dana opens the canvas, fitted: the boards.
  page.setDefaultTimeout(20_000);
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?canvas=${CANVAS}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(frame(page, 'agg-search')).toBeVisible();
  await fitCanvas(page);
  await atLevel(page, null);
  await page.mouse.move(720, 1010);
  await caption(page, 'Seven boards, three areas, one canvas', 2800);

  // 2. She zooms out: each area's boards fade into one roll-up.
  await caption(page, 'Dana zooms out', 0);
  await slowZoomOut(page, 0.075);
  await atLevel(page, 2, 'a-product');
  await page.waitForTimeout(800);
  await caption(page, "Zoomed out, an area's boards become one roll-up", 4200);

  // 3. A tile's header steps in to its area's boards, as board tiles.
  const header = page.getByTestId('rollup-totals-a-platform');
  await glide(page, await centreOf(header));
  await caption(page, "A tile's header shows its area's boards", 0);
  await header.click();
  await cameraSettled(page);
  await atLevel(page, 1);
  await expect(page.getByTestId('board-tile-agg-infra')).toBeInViewport();
  await page.mouse.move(720, 1010, { steps: 20 });
  await caption(page, "A tile's header shows its area's boards", 3200);
  await fitCanvas(page);
  await slowZoomOut(page, 0.075);
  await atLevel(page, 2, 'a-product');

  // 4. Erin, in a second window, moves cards on Search: the numbers on Dana's tile follow, without a reload.
  const searchRow = page.getByTestId('rollup-row-board-agg-search');
  await expect(searchRow).toBeVisible();
  await caption(page, "Live: the numbers are the boards' numbers", 2600);
  for (const [cardId, statusId] of [
    ['c1', 'done'],
    ['c3', 'done'],
    ['c4', 'blocked'],
  ] as const) {
    await send(erin, 'agg-search', { type: 'card.setStatus', cardId, statusId });
    await page.waitForTimeout(1500);
  }
  await caption(page, "Live: the numbers are the boards' numbers", 3200);

  // 5. A blocking line joins the tiles; hovering it names the cards. Its header steps in to board tiles, whose head jumps to the board.
  const lineId = 'rollup-line-rollup:a-platform--rollup:a-product';
  const redLine = page.getByTestId(lineId);
  await expect(redLine).toBeAttached();
  await caption(page, 'Red dotted lines join tiles that block each other', 3200);
  const hit = redLine.locator('path.rollup-line-hit');
  await glide(page, await centreOf(hit));
  await expect(page.getByTestId('rollup-line-card')).toBeVisible();
  await caption(page, 'Hover a line to see which cards block which', 4200);
  await page.mouse.move(720, 1010, { steps: 20 });
  await header.click();
  await cameraSettled(page);
  await atLevel(page, 1);
  await caption(page, 'Board tiles fit their own boxes too', 2800);
  const tileHead = page.getByTestId('board-tile-head-agg-infra');
  await expect(tileHead).toBeVisible();
  await glide(page, await centreOf(tileHead));
  await caption(page, "Click a tile's head to jump to its board", 0);
  await tileHead.click();
  await cameraSettled(page);
  await atLevel(page, null);
  await expect(frame(page, 'agg-infra')).toBeInViewport();
  await page.mouse.move(720, 1010, { steps: 20 });
  await caption(page, "Click a tile's head to jump to its board", 3200);
  await caption(page, 'Dana zooms back out', 0);
  await slowZoomOut(page, 0.075);
  await atLevel(page, 2, 'a-product');
  const boardRow = page.getByTestId('rollup-row-board-agg-product');
  await expect(boardRow).toBeVisible();
  await glide(page, await centreOf(boardRow));
  await caption(page, 'Click a row to jump to its board', 0);
  await boardRow.click();
  await cameraSettled(page);
  await atLevel(page, null);
  await expect(frame(page, 'agg-product')).toBeInViewport();
  await page.mouse.move(720, 1010, { steps: 20 });
  await caption(page, 'Click a row to jump to its board', 3600);

  // 6. Pin a level with the chip, save it with a view, zoom in to Close: the tiles stay; unpin.
  await fitCanvas(page);
  await slowZoomOut(page, 0.075);
  await atLevel(page, 2, 'a-product');
  const pin = page.getByTestId('rollup-pin');
  await glide(page, await centreOf(pin));
  await pin.click();
  await expect(chip(page).locator('.rollup-level-label')).toHaveText('Pinned: Areas');
  await caption(page, 'Pin a level to keep it at any zoom', 0);
  await fitCanvas(page);
  await expect(tile(page, 'a-product')).toBeVisible();
  await page.mouse.move(720, 1010, { steps: 20 });
  await slowZoomIn(page, 0.5);
  await expect(tile(page, 'a-product')).toBeVisible();
  await caption(page, 'Pin a level to keep it at any zoom', 3800);
  await fitCanvas(page);
  const picker = await openPicker(page);
  await expect(picker.getByTestId('view-save-level')).toBeChecked();
  await picker.getByLabel('View name').pressSequentially('Area check-in', { delay: 60 });
  await page.waitForTimeout(500);
  await caption(page, 'Save a view with its level: the pin comes back with it', 0);
  await picker.getByLabel('View name').press('Enter');
  await expect(picker.getByText('Area check-in', { exact: true })).toBeVisible();
  await page.waitForTimeout(2800);
  await page.keyboard.press('Escape');
  await caption(page, 'Unpin to follow the zoom again', 0);
  const unpin = page.getByTestId('rollup-unpin');
  await glide(page, await centreOf(unpin));
  await unpin.click();
  await expect(chip(page).locator('.rollup-level-label')).not.toContainText('Pinned');
  await fitCanvas(page);
  await slowZoomOut(page, 0.075);
  await atLevel(page, 2, 'a-product');

  // 7. A roll-up is read-only: ⌥-click and N change nothing.
  const row = page.getByTestId('rollup-row-board-agg-search');
  const where = await viewport(page);
  await caption(page, 'A roll-up is read-only: nothing on it can be edited', 0);
  await glide(page, await centreOf(row));
  await page.keyboard.down('Alt');
  await page.mouse.click((await centreOf(row)).x, (await centreOf(row)).y);
  await page.keyboard.up('Alt');
  await page.waitForTimeout(800);
  await page.keyboard.press('n');
  await page.waitForTimeout(800);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await viewport(page)).toEqual(where);
  await caption(page, 'A roll-up is read-only: nothing on it can be edited', 3600);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/aggregation.webm');
});
