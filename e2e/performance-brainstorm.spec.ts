import { startCrowd } from '../scripts/simulate-lib';
import type { Command } from '../src/shared/types';
import { storageStateFor } from './auth';
import { expect, type Page, test } from './fixtures';
import { API, bot, command, getBoard, viewport } from './helpers';
import {
  CARDS,
  dragPan,
  expectWithinBudget,
  frameTimes,
  nextFrame,
  pointerToCentre,
  preset,
  scroll,
  shiftScroll,
  zoomMidClose,
  zoomSweep,
} from './performance-helpers';

// `perfb-bs` (a brainstorm of 1,000 stickies in a grid, 14 to a row, on its one lane) is seeded before the API server
// starts (playwright.config.ts) on canvas `perfb`. Its ten proposals of five stickies each are made in beforeAll by an
// agent (once: a rerun on the same storage finds them pending), laid out four to a row around the board's centre, where
// the presets look, so they are in view while the crowd works there.
const BOARD = 'perfb-bs';
const STICKIES = 1000;
const PROPOSALS = 10;
const MEMBERS = 5;
/** Stickies per row of the seeded grid (scripts/seed-demo.ts `--type brainstorm`). */
const ROW = 14;
/** Where proposal k's card goes: a grid of four columns 760 apart and rows 520 apart, round the lane's middle. */
const proposalAt = (k: number, middle: number) => ({
  x: 260 + (k % 4) * 760,
  y: middle - 720 + Math.floor(k / 4) * 520,
});
const proposalTitle = (k: number) => `Perf theme ${k + 1}`;
/** Proposal k gathers five stickies of seeded row 4 + 2k (their homes, well apart from the other proposals' members). */
const membersOf = (k: number) =>
  Array.from({ length: MEMBERS }, (_, i) => `s-${String((4 + 2 * k) * ROW + i + 1).padStart(4, '0')}`);
/** The crowd's adders and draggers write about every 2 s each, 9 of them: 4.5 writes a second. */
const MIN_WRITES_PER_SECOND = 2;

// Same rule as the other performance specs: no retries, a first-attempt budget failure fails the run.
test.describe.configure({ retries: 0 });

const pointerCount = (page: Page) => page.getByTestId('pointer-layer').getAttribute('data-pointer-count').then(Number);
const outlines = (page: Page) => page.locator('[data-testid^="proposal-outline-"]');

test.describe(`a brainstorm of ${STICKIES} stickies with ${PROPOSALS} pending proposals`, () => {
  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext({ storageState: storageStateFor('admin') });
    try {
      let board = await getBoard(request, BOARD);
      expect(board.type, 'the seeded board is a brainstorm').toBe('brainstorm');
      const stickies = board.cards.filter((c) => !c.gathered?.length);
      expect(stickies.length, 'the seeded brainstorm is full-size').toBeGreaterThanOrEqual(STICKIES);
      const middle = Math.round(board.lanes[0]!.height / 2);
      const pending = new Set((board.brainstorm?.proposals ?? []).map((p) => p.title));
      for (let k = 0; k < PROPOSALS; k++) {
        if (pending.has(proposalTitle(k))) continue;
        const propose: Command = {
          type: 'brainstorm.propose',
          title: proposalTitle(k),
          description: `Five stickies that belong together (${k + 1} of ${PROPOSALS})`,
          cardIds: membersOf(k),
          at: proposalAt(k, middle),
        };
        await command(request, BOARD, propose, bot);
      }
      board = await getBoard(request, BOARD);
      const mine = (board.brainstorm?.proposals ?? []).filter((p) => p.title.startsWith('Perf theme '));
      expect(mine, 'pending proposals').toHaveLength(PROPOSALS);
      for (const p of mine) expect(p.cardIds).toHaveLength(MEMBERS);
    } finally {
      await request.dispose();
    }
  });

  test('scroll, drag pan and ⌘-wheel zoom at Far, Mid and Close while 19 others add and drag stickies', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    // Ten roam (pointers sweeping the board), five drag stickies near the centre (never a proposal's member) and four
    // add new stickies there: 19 people, each with a pointer on the measured user's screen.
    const crowd = await startCrowd({ baseUrl: API, board: BOARD, roamers: 10, draggers: 5, adders: 4 });
    try {
      await page.goto(`/?board=${BOARD}`);
      await expect(page.locator(CARDS).first()).toBeVisible();
      await expect.poll(() => pointerCount(page)).toBe(19);
      const before = crowd.stats();
      const startedAt = Date.now();
      const times: Record<string, number[]> = {};

      await preset(page, 'Far', 0.2);
      await expect(page.getByTestId('far-canvas')).toBeVisible();
      // Far is the light rendering, as on every board: no card and no proposal DOM (the proposals are drawn from Mid).
      await expect(outlines(page), 'no proposal DOM at Far').toHaveCount(0);
      times['far zoom far-mid-close-mid-far'] = await zoomSweep(page);
      await preset(page, 'Far', 0.2);
      times['far scroll'] = await scroll(page);
      times['far shift-scroll'] = await shiftScroll(page);
      times['far drag'] = await dragPan(page);

      await preset(page, 'Mid', 0.5);
      await expect(page.locator(CARDS).first()).toBeVisible();
      await expect(outlines(page), 'every proposal outlined at Mid').toHaveCount(PROPOSALS);
      await expect(outlines(page).first()).toBeInViewport();
      times['mid scroll'] = await scroll(page);
      times['mid shift-scroll'] = await shiftScroll(page);
      times['mid drag'] = await dragPan(page);
      await preset(page, 'Mid', 0.5);
      times['mid zoom mid-close-mid'] = await zoomMidClose(page);

      await preset(page, 'Close', 1);
      await expect(page.locator(CARDS).first()).toBeVisible();
      await expect(outlines(page).first()).toBeAttached();
      const closeWritesBefore = crowd.stats().writes;
      const crowdInView = await page
        .locator([...crowd.draggerCardIds].map((id) => `[data-testid="card-${id}"]`).join(', '))
        .count();
      times['close scroll'] = await scroll(page);
      times['close shift-scroll'] = await shiftScroll(page);
      times['close drag'] = await dragPan(page);
      await preset(page, 'Close', 1);
      times['close zoom close-far-close'] = await zoomCloseOut(page);
      const closeWrites = crowd.stats().writes - closeWritesBefore;

      const seconds = (Date.now() - startedAt) / 1000;
      const after = crowd.stats();
      console.log(
        `${Math.round(seconds)} s measured, ${after.writes - before.writes} crowd writes ` +
          `(${after.adds - before.adds} stickies added), ${after.connected} bots connected, ` +
          `${crowdInView} dragged stickies in view at Close, ${closeWrites} crowd writes during the Close gestures`,
      );
      expectWithinBudget(times);
      expect(after.errors, 'the crowd reported errors').toEqual([]);
      expect(after.connected, 'bots still connected after the gestures').toBe(19);
      expect(await pointerCount(page), 'pointers still drawn after the gestures').toBe(19);
      expect(after.adds - before.adds, 'stickies added during the measurement').toBeGreaterThan(0);
      expect(after.writes - before.writes, `the crowd kept writing through ${Math.round(seconds)} s`).toBeGreaterThan(
        MIN_WRITES_PER_SECOND * seconds,
      );
      expect(crowdInView, 'a dragged sticky in view at Close').toBeGreaterThan(0);
      expect(closeWrites, 'crowd writes during the Close gestures').toBeGreaterThan(0);
      // Nobody dragged a member out: the ten proposals are still pending.
      const board = await getBoard(request, BOARD);
      expect((board.brainstorm?.proposals ?? []).filter((p) => p.title.startsWith('Perf theme '))).toHaveLength(
        PROPOSALS,
      );
    } finally {
      await crowd.stop();
    }
  });
});

/** ⌘ + wheel from Close down through Mid to Far and back up: the swaps in the other order, starting at Close. */
async function zoomCloseOut(page: Page): Promise<number[]> {
  await pointerToCentre(page);
  await page.keyboard.down('Meta');
  try {
    return await frameTimes(page, async () => {
      for (let i = 0; i < 12; i++) {
        await page.mouse.wheel(0, 100);
        await nextFrame(page);
      }
      expect((await viewport(page)).zoom, 'the sweep must reach Far').toBeLessThan(0.25);
      await expect(page.getByTestId('far-canvas')).toBeVisible();
      for (let i = 0; i < 12; i++) {
        await page.mouse.wheel(0, -100);
        await nextFrame(page);
      }
      expect((await viewport(page)).zoom, 'the sweep must come back to Close').toBeGreaterThan(0.9);
    });
  } finally {
    await page.keyboard.up('Meta');
  }
}
