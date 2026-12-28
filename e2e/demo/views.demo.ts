import { expect, type Page, test } from '@playwright/test';
import {
  ADMIN,
  addBoardAdmin,
  addView,
  chooseNext,
  type Identity,
  OFFSET,
  post,
  seedAreaAs,
  signIn,
  viaProvider,
} from '../access-helpers';
import { area, areaTitle, cameraSettled } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-views';
const VIC: Identity = { sub: 'demo-vic', name: 'Vic Viewer' };
const DANA: Identity = { sub: 'demo-dana', name: 'Dana Dev' };
const STATUSES = ['not-started', 'in-progress', 'blocked', 'needs-decision', 'done'];
const LANES = ['Customer value', 'Delivery', 'Enablement'];
const BOARDS = [
  { id: 'demo-payments', title: 'Payments', group: 'commerce', n: 10 },
  { id: 'demo-checkout', title: 'Checkout', group: 'commerce', n: 9 },
  { id: 'demo-platform', title: 'Platform', group: 'platform', n: 12 },
];
const actor = { kind: 'person', personId: 'ignored' };

/** Three lanes and `n` cards per board, a few of them done; made by the admin over REST. */
async function seed(admin: Page) {
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Delivery canvas' });
  for (const b of BOARDS) {
    await post(admin, '/api/boards', { id: b.id, title: b.title, canvasId: CANVAS });
    const send = (command: unknown) => post(admin, `/api/boards/${b.id}/commands`, { command, actor });
    for (const [i, title] of LANES.entries()) {
      await send({ type: 'lane.create', lane: { id: `lane-${i + 1}`, title } });
    }
    for (let i = 0; i < b.n; i++) {
      await send({
        type: 'card.create',
        card: {
          id: `c${i + 1}`,
          laneId: `lane-${(i % 3) + 1}`,
          title: `${b.title} item ${i}`,
          statusId: STATUSES[(i * 2 + (i % 3)) % STATUSES.length],
          x: 40 + Math.floor(i / 3) * 240,
          y: 30 + ((i * 7) % 3) * 8,
        },
      });
    }
  }
}

test('views walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; Vic and Dana sign in once so they are accounts.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await seed(admin);
  await seedAreaAs(admin, CANVAS, { id: 'commerce-area', title: 'Commerce' }, ['demo-payments', 'demo-checkout']);
  await signIn(browser, baseURL, request, VIC);
  const dana = await signIn(browser, baseURL, request, DANA);
  // Dana runs the Commerce boards: their board admin.
  for (const b of BOARDS.filter((b) => b.group === 'commerce')) await addBoardAdmin(admin, b.id, DANA);
  // What Dana already has: a view of her own and one the canvas shares (made by the admin).
  await post(dana, `/api/canvases/${CANVAS}/my-views`, {
    name: 'My Payments corner',
    target: { kind: 'board', id: 'demo-payments' },
    filter: null,
  });
  await addView(admin, CANVAS, {
    name: 'Team roadmap',
    target: { kind: 'board', id: 'demo-checkout' },
    filter: null,
    scope: { kind: 'canvas' },
  });

  const filters = page.getByRole('button', { name: /^Filters/ });
  const doneChip = page.getByRole('group', { name: 'Filters', exact: true }).getByRole('button', { name: /Done/ });
  const picker = page.getByTestId('view-picker');
  const openPicker = async () => {
    await page.keyboard.press('v');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('view-search')).toBeFocused();
  };
  const saveView = async (name: string, share?: string) => {
    if (share) await picker.getByLabel('Share with', { exact: true }).selectOption({ label: share });
    await picker.getByLabel('View name').fill(name);
    await page.waitForTimeout(500);
    await picker.getByLabel('View name').press('Enter');
    await expect(picker.getByText(name, { exact: true })).toBeVisible();
  };
  const openBoard = async (boardId: string) => {
    await page.goto(`/?board=${boardId}`);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByTestId('card-c1')).toBeVisible();
  };

  // 1. Vic opens the canvas.
  await chooseNext(request, VIC);
  await showCursor(page);
  await page.goto(`/?canvas=${CANVAS}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await page.waitForTimeout(1800);

  // 2. He looks at a corner of Platform, zoomed in with Done hidden, and saves it.
  await openBoard('demo-platform');
  const pane = (await page.locator('.react-flow').boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await page.keyboard.down('Meta');
  await page.mouse.wheel(0, -250);
  await page.keyboard.up('Meta');
  await page.mouse.wheel(0, 300);
  await cameraSettled(page);
  await filters.click();
  await doneChip.click();
  await expect(filters).toHaveText('Filters (1)');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  await openPicker();
  await saveView('My Platform corner');
  await caption(page, 'Save the place you are looking at, with its filter', 2200);
  await page.keyboard.press('Escape');

  // 3. Somewhere else, unfiltered; then V and 1.
  await page.keyboard.press('Shift+Digit0');
  await cameraSettled(page);
  await doneChip.click().catch(() => undefined);
  await page.waitForTimeout(1200);
  await openPicker();
  await page.waitForTimeout(800);
  await page.keyboard.press('1');
  await cameraSettled(page);
  await expect(filters).toHaveText('Filters (1)');
  await caption(page, 'One key brings you back', 2200);

  // 4. Dana, a board admin of Payments, shares a view with her board.
  await chooseNext(request, DANA);
  await page.getByTestId('account-menu-button').click();
  await page.getByTestId('account-menu-sign-out').click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await viaProvider(page);
  await expect(page.locator('.account .me')).toHaveText(DANA.name);
  await openBoard('demo-payments');
  await page.waitForTimeout(800);
  await openPicker();
  await saveView('Payments standup', 'Board "Payments"');
  await caption(page, 'A board admin shares a view with their board', 2400);

  // The admin, unrecorded, adds an area view and a canvas view; the open picker shows them without a reload.
  await addView(admin, CANVAS, {
    name: 'Commerce',
    target: { kind: 'area', id: 'commerce-area' },
    filter: null,
    scope: { kind: 'area', areaId: 'commerce-area' },
  });
  await addView(admin, CANVAS, {
    name: 'Whole canvas',
    target: { kind: 'viewport', x: 0, y: 0, zoom: 0.25 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  await expect(page.getByTestId('view-section-canvas')).toContainText('Whole canvas');
  await expect(page.getByTestId('view-section-area')).toContainText('Commerce');
  await caption(page, 'Canvas admins share area and canvas views; they arrive live', 2800);

  // 5. The picker's sections, then search.
  await caption(page, 'Your views first, then the ones around the board you are on', 2800);
  await picker.getByTestId('view-search').pressSequentially('comm', { delay: 150 });
  await page.waitForTimeout(700);
  // The group's view matches "comm" through its scope and comes first; one arrow down is the area view.
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(500);
  await page.keyboard.press('Enter');
  await cameraSettled(page);
  await caption(page, 'Search, 1-9 or Enter to jump', 2400);

  // 6. The area is removed (by the admin, unrecorded): its view leaves the picker, and undo brings it back.
  await admin.goto(`/?canvas=${CANVAS}`);
  await expect(area(admin, 'commerce-area')).toBeVisible();
  await admin.keyboard.press('Shift+Digit0');
  await cameraSettled(admin);
  await openBoard('demo-payments');
  await openPicker();
  await expect(page.getByTestId('view-section-area')).toContainText('Commerce');
  await page.waitForTimeout(1000);
  await areaTitle(admin, 'commerce-area').click();
  await admin.getByTestId('area-editor').getByTestId('delete-area').click();
  await expect(area(admin, 'commerce-area')).toHaveCount(0);
  await expect(page.getByTestId('view-section-area')).toHaveCount(0);
  await caption(page, 'A view whose area is gone hides instead of breaking', 3000);
  await admin.keyboard.press('Meta+z');
  await expect(area(admin, 'commerce-area')).toBeVisible();
  await expect(page.getByTestId('view-section-area')).toContainText('Commerce');
  await caption(page, 'Undo the removal and the view is back', 2500);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/views.webm');
});
