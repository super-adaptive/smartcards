// Lane widgets (side stack W) in a real browser, on the login server (access project): an editor adds a widget from
// the lane menu and from "+ widget", ⌘Z takes it away again, the counts and a goal's and a lane's burn-up follow the board live, a
// viewer reads them without tools, and nothing is drawn at Far.

import { actor, openBoard, post, seedBoard } from './access-helpers';
import { storageStateFor } from './auth';
import { type Browser, expect, type Page, test } from './fixtures';
import { cameraSettled } from './helpers';

test.setTimeout(90_000);

const send = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });
const widgetsOf = async (page: Page, boardId: string) =>
  ((await (await page.request.get(`/api/boards/${boardId}`)).json()) as { widgets?: { id: string; kind: string }[] })
    .widgets ?? [];
const entry = (page: Page, label: string) => page.getByRole('menuitem', { name: label, exact: true });

async function viewerPage(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL, storageState: storageStateFor('viewer', 'access') });
  return context.newPage();
}

test('an editor adds cards per status from the lane menu, ⌘Z removes it, and the counts follow the board', async ({
  page,
}) => {
  const boardId = await seedBoard(page);
  await openBoard(page, boardId);
  // Close centres the card, which can leave the lane header off the page: Fit board shows the whole lane (Mid draws
  // headers too).
  await page.keyboard.press('0');
  await cameraSettled(page);
  const header = page.getByTestId('lane-lane-1').locator('.lane-header');
  await header.locator('.lane-head-row').click({ button: 'right' });
  await entry(page, 'Add widget').click();
  await entry(page, 'Cards per status').click();
  const widget = page.locator('.lane-widget');
  await expect(widget).toHaveCount(1);
  await expect(widget.getByTestId('widget-count-in-progress')).toHaveText('In progress1');
  await expect.poll(async () => (await widgetsOf(page, boardId)).map((w) => w.kind)).toEqual(['statusCounts']);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(widget).toHaveCount(0);
  await expect.poll(async () => (await widgetsOf(page, boardId)).length).toBe(0);

  // "+ widget" in the header adds it too; then a change made elsewhere shows in the counts.
  await header.getByRole('button', { name: '+ widget' }).click();
  await header.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(widget).toHaveCount(1);
  await send(page, boardId, { type: 'card.setStatus', cardId: 'c1', statusId: 'done' });
  await expect(widget.getByTestId('widget-count-done')).toHaveText('Done1');
  await expect(widget.getByTestId('widget-count-in-progress')).toHaveCount(0);
});

test('a burn-up and a burn-down follow their goal or lane live; a viewer reads it without tools; nothing is drawn at Far', async ({
  page,
  browser,
  baseURL,
}) => {
  const boardId = await seedBoard(page);
  await send(page, boardId, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: 'v1', title: 'Launch' } });
  await send(page, boardId, { type: 'card.update', cardId: 'c1', patch: { valueCardIds: ['v1'] } });
  await send(page, boardId, {
    type: 'card.create',
    card: { id: 'c2', laneId: 'lane-1', title: 'Second', statusId: 'in-progress', x: 260, y: 60, valueCardIds: ['v1'] },
  });
  await send(page, boardId, {
    type: 'widget.add',
    widget: { id: 'bd', laneId: 'lane-1', kind: 'burnup', valueCardId: 'v1' },
  });
  await send(page, boardId, { type: 'widget.add', widget: { id: 'bl', laneId: 'lane-1', kind: 'burnup' } });
  await send(page, boardId, { type: 'widget.add', widget: { id: 'bb', laneId: 'lane-1', kind: 'burndown' } });
  await openBoard(page, boardId);
  const widget = page.getByTestId('widget-bd');
  const lane = page.getByTestId('widget-bl');
  await expect(widget.getByText('Burn-up · Launch')).toBeVisible();
  await expect(widget.getByTestId('widget-done')).toHaveText('0 of 2 done');
  await expect(widget.getByRole('img', { name: 'Burn-up chart' })).toBeVisible();
  await expect(lane.getByText(/^Burn-up · /)).toBeVisible();
  const laneDone = await lane.getByTestId('widget-done').textContent();
  await send(page, boardId, { type: 'card.setStatus', cardId: 'c1', statusId: 'done' });
  await expect(widget.getByTestId('widget-done')).toHaveText('1 of 2 done');
  // The lane's burn-up counts every card of the lane, linked or not: one more is done.
  await expect(lane.getByTestId('widget-done')).not.toHaveText(laneDone!);
  await expect(lane.getByTestId('widget-done')).toHaveText(/^1 of \d+ done$/);
  // The lane's burn-down: one day of history so far, so bars but no lines yet.
  const bars = page.getByTestId('widget-bb');
  await expect(bars.getByText(/^Burn-down · /)).toBeVisible();
  await expect(bars.getByRole('img', { name: 'Burn-down chart' })).toBeVisible();
  await expect(bars.getByTestId('widget-left')).toHaveText(/^\d+ left · \+0 added since day one$/);
  await expect(bars.getByTestId('widget-estimate')).toHaveText('No estimate yet: less than two days of history');
  await expect(widget.getByTestId('widget-estimate')).toContainText('Done around');

  const viewer = await viewerPage(browser, baseURL);
  await openBoard(viewer, boardId);
  const seen = viewer.getByTestId('widget-bd');
  await expect(seen.getByTestId('widget-done')).toHaveText('1 of 2 done');
  await expect(seen.getByRole('button', { name: 'Remove widget' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: '+ widget' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect(page.locator('.lane-widget')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(widget).toBeVisible();
});
