import { expect, type Locator, type Page, test } from '@playwright/test';
import { storageStateFor } from '../auth';
import { caption, showCursor } from './captions';

// The seeded Meridian Freight organisation on the main server, as Ann (board admin of Customer Experience).
test.use({ storageState: storageStateFor('ann') });
test.setTimeout(240_000);

/** Glides the cursor to the locator, pauses so the eye can follow, then clicks it (⌘-click opens the card editor). */
async function glideClick(page: Page, target: Locator, meta = false) {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y, { steps: 30 });
  await page.waitForTimeout(600);
  if (meta) await page.keyboard.down('Meta');
  await page.mouse.click(x, y);
  if (meta) await page.keyboard.up('Meta');
}

async function showHistory(page: Page, cardId: string) {
  await glideClick(page, page.getByTestId(`card-${cardId}`), true);
  await glideClick(page, page.getByRole('tab', { name: 'History' }));
  await expect(page.locator('li.cm-history-item').first()).toBeVisible();
}

test('card history walkthrough', async ({ page }) => {
  await showCursor(page);
  await page.goto('/?board=customer-experience');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-sm-1')).toBeVisible();
  await page.mouse.move(720, 960, { steps: 15 });
  await caption(page, 'Every card keeps its story, derived from the logs', 3000);

  // 1. A card released from the story map: where it came from, then its older life on the map.
  await showHistory(page, 'sm-1');
  await caption(page, 'History tab: moved here from the story map, and what happened there before', 4200);
  await page.locator('.cm-body-history').evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }));
  await page.waitForTimeout(1800);
  await page.keyboard.press('Escape');

  // 2. The clone of "Single customer identity": the same story, wherever it is shown.
  await expect(page.getByTestId('card-k-identity-ce')).toBeVisible();
  await showHistory(page, 'k-identity-ce');
  await caption(page, 'A clone shows where it was cloned and the history of the card it shows', 4600);
  await page.locator('.cm-body-history').evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }));
  await page.waitForTimeout(1800);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/card-history.webm');
});
