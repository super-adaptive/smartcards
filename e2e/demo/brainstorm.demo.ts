import { type Browser, expect, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { boardFrameSize, DEFAULT_HEADER_WIDTH } from '../../src/shared/layout';
import {
  addSticky,
  addStoryColumn,
  addView,
  boardOf,
  jump,
  makeBrainstorm,
  makeStoryMap,
  OFFSET,
  openPicker,
  placeAt,
  post,
  propose,
  stickiesOf,
} from '../access-helpers';
import { type E2eRole, SERVERS, storageStateFor } from '../auth';
import { boardCommand, boxOf, centreOf, dragTo, notice } from '../clone-world';
import { cameraSettled } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project with the seeded Meridian accounts: Ann (the facilitator, the recorded window)
// makes the board; Bob and Carol add their stickies from windows that are not recorded; the agent proposes with Ann's token.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}`, storageState: storageStateFor('ann', 'access') });
test.setTimeout(240_000);

const CANVAS = 'demo-brainstorm';
const BS = `${CANVAS}-bs`;
const MAIN = `${CANVAS}-main`;

/** A page signed in as `role` on the access server, not recorded. */
async function as(browser: Browser, role: E2eRole) {
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor(role, 'access'),
  });
  return context.newPage();
}

const sticky = (page: Page, id: string) => page.getByTestId(`card-${id}`);
const glide = async (page: Page, at: { x: number; y: number }) => {
  await page.mouse.move(at.x, at.y, { steps: 30 });
  await page.waitForTimeout(400);
};

test('brainstorm board walkthrough', async ({ page, browser, request }) => {
  const [admin, bob, carol] = [await as(browser, 'admin'), await as(browser, 'bob'), await as(browser, 'carol')];
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Planning week' });
  await makeBrainstorm(page, { canvasId: CANVAS, id: BS, title: 'Ideas night' });
  await post(page, '/api/boards', { id: MAIN, title: 'Delivery', canvasId: CANVAS });
  await boardCommand(page, MAIN, { type: 'lane.create', lane: { id: 'l1', title: 'Search' } });
  await boardCommand(page, MAIN, {
    type: 'config.update',
    patch: { layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: 600 } },
  });
  const map = await makeStoryMap(page, MAIN);
  await boardCommand(page, map, {
    type: 'config.update',
    patch: { layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: 600 } },
  });
  await addStoryColumn(page, map, { id: 'col-in', name: 'Ideas in', laneId: 'l1' });
  // Frames in a row from x = 0: the brainstorm board, then Delivery, then its story map.
  const bsW = boardFrameSize(await boardOf(page, BS), new Set()).width;
  const mainW = boardFrameSize(await boardOf(page, MAIN), new Set()).width;
  await placeAt(admin, CANVAS, BS, 0, 0);
  await placeAt(admin, CANVAS, MAIN, bsW + 60, 0);
  await placeAt(admin, CANVAS, map, bsW + 60 + mainW + 60, 0);
  await addView(admin, CANVAS, {
    name: 'Ideas',
    target: { kind: 'viewport', x: bsW - 560, y: 330, zoom: 0.85 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  await addView(admin, CANVAS, {
    name: 'Row',
    target: { kind: 'viewport', x: bsW + 640, y: 330, zoom: 0.55 },
    filter: null,
    scope: { kind: 'canvas' },
  });

  // 1. Ann opens the board; stickies arrive from three people.
  page.setDefaultTimeout(20_000);
  await showCursor(page);
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'span.error { font-size: 20px !important; font-weight: 600; }';
      document.head.appendChild(style);
    });
  });
  await page.goto(`/?canvas=${CANVAS}&board=${BS}`);
  await expect(page.getByTestId(`board-frame-${BS}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Ideas');
  await page.mouse.move(720, 1000);
  await caption(page, 'Ideas night: a brainstorm board, one lane of stickies', 2600);

  const x0 = bsW - 1100;
  await addSticky(page, BS, { id: 'a1', title: 'Guided first login', x: x0, y: 80 });
  await expect(sticky(page, 'a1')).toBeVisible();
  await caption(page, 'Ann adds a sticky', 1400);
  await addSticky(bob, BS, { id: 'b1', title: 'Import from CSV', x: x0 + 260, y: 200 });
  await expect(sticky(page, 'b1')).toBeVisible();
  await caption(page, 'Bob adds one from his own window', 1400);
  await addSticky(carol, BS, { id: 'c1', title: 'Welcome checklist', x: x0 + 520, y: 80 });
  await expect(sticky(page, 'c1')).toBeVisible();
  await caption(page, 'So does Carol: everyone writes their own stickies', 2200);
  await addSticky(page, BS, { id: 'a2', title: 'Saved searches', x: x0 + 780, y: 200 });
  await addSticky(bob, BS, { id: 'b2', title: 'Pricing page copy', x: x0 + 1040, y: 80 });
  await expect(sticky(page, 'b2')).toBeVisible();
  await page.waitForTimeout(800);

  // 2. The agent proposes a theme; Ann accepts it with Enter.
  const proposalId = await propose(request, BS, { title: 'Onboarding', cardIds: ['a1', 'b1', 'c1'] });
  await expect(page.getByTestId(`proposal-outline-${proposalId}`)).toBeVisible();
  await page.mouse.move(720, 1000, { steps: 10 });
  await caption(page, 'The agent proposes a theme: three stickies under a dashed outline', 3600);
  await caption(page, 'Nothing is decided yet: the room accepts or rejects', 2400);
  const title = page.getByTestId(`proposal-${proposalId}`).locator('.proposal-title');
  await glide(page, await centreOf(title));
  await title.click();
  await caption(page, 'Enter accepts, Escape rejects', 2200);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`proposal-outline-${proposalId}`)).toHaveCount(0);
  const theme = async () => (await boardOf(page, BS)).cards.find((c) => c.gathered?.length);
  await expect.poll(async () => (await theme())?.gathered?.length).toBe(3);
  const themeId = (await theme())?.id ?? '';
  await expect(page.getByTestId(`theme-count-${themeId}`)).toHaveText('3 stickies');
  await caption(page, 'Accepted: one theme holding three stickies', 3000);

  // 3. Break open, then undo.
  await glide(page, await centreOf(sticky(page, themeId)));
  await sticky(page, themeId).click({ button: 'right' });
  await caption(page, 'Break open spreads the stickies out again', 1800);
  await page.getByRole('menuitem', { name: 'Break open', exact: true }).click();
  await expect.poll(async () => await theme()).toBeUndefined();
  await page.mouse.move(720, 1000, { steps: 10 });
  await caption(page, 'The theme is gone, the stickies are back', 2600);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await theme())?.gathered?.length).toBe(3);
  await caption(page, 'One undo and the theme is back', 2400);

  // 4. Send the theme to the story map and a sticky to Delivery.
  await openPicker(page);
  await jump(page, 'Row');
  await page.mouse.move(720, 1000, { steps: 10 });
  await expect(page.getByTestId(`board-frame-${MAIN}`)).toBeVisible();
  await caption(page, 'Themes and stickies are sent on to a board: Delivery, or its story map', 3200);
  const themeNow = (await theme())?.id ?? '';
  await expect(sticky(page, themeNow)).toBeVisible();
  await glide(page, await centreOf(sticky(page, themeNow)));
  await sticky(page, themeNow).click({ button: 'right' });
  await page.getByTestId('menu-move-to-board').click();
  await page.getByTestId(`menu-move-board-${map}`).click();
  await caption(page, 'Card menu: Send to board, then the story map column', 2000);
  await page.getByTestId(`menu-move-lane-${map}-col-in`).click();
  await expect.poll(async () => (await boardOf(page, map)).cards.map((c) => c.id)).toEqual([themeNow]);
  await page.mouse.move(720, 1000, { steps: 10 });
  await expect(page.getByTestId(`sent-${themeNow}`)).toContainText('Sent · now on');
  await caption(page, 'It leaves a linked clone: Sent, now on the story map', 3600);

  await expect(sticky(page, 'a2')).toBeVisible();
  const lane = await boxOf(page.getByTestId('lane-l1'));
  await glide(page, await centreOf(sticky(page, 'a2')));
  await dragTo(page, sticky(page, 'a2'), { x: lane.x + lane.width * 0.6, y: lane.y + lane.height / 2 });
  await expect.poll(async () => (await boardOf(page, MAIN)).cards.map((c) => c.id)).toEqual(['a2']);
  await expect(page.getByTestId('sent-a2')).toContainText('Sent · now on Delivery / Search');
  await page.mouse.move(720, 1000, { steps: 10 });
  await caption(page, 'Or drag a sticky onto a lane of Delivery', 3400);

  // 5. Release the slice: the link follows the card to Delivery.
  await boardCommand(page, map, { type: 'storyMap.setSlice', slice: 1 });
  await page.getByTestId(`board-frame-${map}`).locator('.board-frame-title').click();
  const release = page.getByTestId(`story-release-${map}`);
  await expect(release).toHaveText('Release slice · 1');
  await caption(page, 'Release the slice on the story map', 1800);
  await glide(page, await centreOf(release));
  await expect(async () => {
    await release.click({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect
    .poll(async () => (await boardOf(page, MAIN)).cards.map((c) => c.id).sort())
    .toEqual([themeNow, 'a2'].sort());
  await expect
    .poll(async () => (await boardOf(page, BS)).clones?.find((k) => k.id === themeNow)?.of)
    .toEqual({ boardId: MAIN, cardId: themeNow });
  await page.mouse.move(720, 1000, { steps: 10 });
  await caption(page, "The brainstorm's link follows the card to Delivery", 3600);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(notice(page).first()).toContainText("the release can't be undone");
  await caption(page, 'A card that was sent on can no longer be un-released', 4200);

  // 6. Close the session: what is still unsent is listed, then the board is archived.
  await page.getByTestId(`board-frame-${BS}`).locator('.board-frame-title').click();
  await expect(page.getByTestId('close-session')).toBeVisible();
  await glide(page, await centreOf(page.getByTestId('close-session')));
  await page.getByTestId('close-session').click();
  await expect(page.getByTestId('unsent-stickies')).toBeVisible();
  await caption(page, 'Close session lists what is still unsent', 3400);
  const unsent = (await stickiesOf(page, BS)).length;
  expect(unsent).toBeGreaterThan(0);
  const archive = page.getByRole('button', { name: /^Archive with/ });
  await glide(page, await centreOf(archive));
  await archive.click();
  await expect(page.getByTestId(`board-frame-${BS}`)).toHaveCount(0);
  await caption(page, 'Archived: the board leaves the canvas but keeps the record', 3400);

  // 7. Restore it from the canvas menu.
  const pane = await boxOf(page.locator('.react-flow__pane'));
  await glide(page, { x: pane.x + 120, y: pane.y + pane.height / 2 });
  await page.mouse.click(pane.x + 120, pane.y + pane.height / 2, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Archived boards', exact: true }).click();
  const row = page.getByTestId(`archived-board-${BS}`);
  await expect(row).toContainText('Ideas night');
  await caption(page, 'Archived boards sit in the canvas menu', 2600);
  await glide(page, await centreOf(row.getByRole('button', { name: 'Restore' })));
  await row.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByTestId(`board-frame-${BS}`)).toBeVisible();
  const doc = (await (await page.request.get(`/api/canvases/${CANVAS}`)).json()) as CanvasDoc;
  expect(doc.placements[BS]).toBeDefined();
  await caption(page, 'Restore puts it back in a free spot, nothing lost', 3400);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/brainstorm.webm');
});
