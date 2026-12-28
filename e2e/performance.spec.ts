import { expect, test } from './fixtures';
import { getBoard, joinRoster } from './helpers';
import {
  CARDS,
  dragCard,
  dragPan,
  expectWithinBudget,
  preset,
  scroll,
  shiftScroll,
  zoomSweep,
} from './performance-helpers';

// Seeded before the API server starts (playwright.config.ts): `bun scripts/seed-demo.ts --board perf --cards 1000`.
const BOARD = 'perf';

// No retries: a budget that fails on the first attempt fails the run, even if a second attempt would pass. Headless
// Chromium reports frame times in whole vsyncs (16.7 / 33.3 / 50 ms), so one slow frame among the top 5% fails the
// p95 check; other runs on the machine can cause that, so check the load before calling it a flake. Every frame time
// is in the failure message.
test.describe.configure({ retries: 0 });

test('1,000 cards: far preset has no card DOM, and scrolling, panning and zooming stay responsive', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await joinRoster(BOARD);
  const seeded = await getBoard(request, BOARD);
  expect(seeded.cards).toHaveLength(1000); // the budget is for a full-size board
  await page.goto(`/?board=${BOARD}`);
  await expect(page.locator(CARDS).first()).toBeVisible();
  const times: Record<string, number[]> = {};

  await preset(page, 'Far', 0.2);
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await expect(page.locator(CARDS)).toHaveCount(0);
  times['zoom far-mid-close-mid-far'] = await zoomSweep(page); // first, while Mid and Close still mount cold

  await preset(page, 'Far', 0.2);
  times['far scroll'] = await scroll(page);
  times['far shift-scroll'] = await shiftScroll(page);
  times['far drag'] = await dragPan(page);

  await preset(page, 'Mid', 0.5);
  await expect(page.locator(CARDS).first()).toBeVisible();
  times['mid scroll'] = await scroll(page);
  times['mid shift-scroll'] = await shiftScroll(page);
  times['mid drag'] = await dragPan(page);

  await preset(page, 'Close', 1);
  await expect(page.locator(CARDS).first()).toBeVisible();
  expect(await page.locator(CARDS).count()).toBeLessThan(150); // off-screen cards are culled
  times['close scroll'] = await scroll(page);
  times['close shift-scroll'] = await shiftScroll(page);
  times['close drag'] = await dragPan(page);

  // Measuring must not have moved anything: a drag that caught a card or a lane would be a write.
  expect((await getBoard(request, BOARD)).version).toBe(seeded.version);

  // The card drags come last so the check above still holds. Each is a real write, so exactly two in all.
  await preset(page, 'Mid', 0.5);
  times['mid card drag'] = (await dragCard(page)).times;
  await preset(page, 'Close', 1);
  times['close card drag'] = (await dragCard(page)).times;
  expect((await getBoard(request, BOARD)).version).toBe(seeded.version + 2);

  expectWithinBudget(times);
});
