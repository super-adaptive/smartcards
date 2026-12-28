import { CARD_H, CARD_W, GAP } from '../src/shared/layout';
import type { Command } from '../src/shared/types';
import { storageStateFor } from './auth';
import { type APIRequestContext, expect, type Page, test } from './fixtures';
import { boardChanges, command, frame, getBoard, viewport } from './helpers';
import { centreOn, dragPan, expectWithinBudget, scroll, shiftScroll, zoomSweep } from './performance-helpers';

// Seeded before the API server starts (playwright.config.ts): two 1,000-card boards on canvas `perfc`, in a row. The
// clones are added in beforeAll (once: a rerun on the same storage finds them there): 300 on perfc-b, in a lane of their
// own at the top, each showing a card of perfc-a.
const CANVAS = 'perfc';
const OWNER = 'perfc-a';
const HOST = 'perfc-b';
const CLONES = 300;
const PER_ROW = 10;
const LANE = 'clones';
const MIN_MOUNTED = 20;
const MIN_LANDED = 8;
const WRITE_EVERY_MS = 250;

// Same rule as the other performance specs: no retries, a first-attempt budget failure fails the run.
test.describe.configure({ retries: 0 });

const cloneId = (i: number) => `perfc-k${i}`;
/** The owner card clone `i` shows: every third card, so the clones are spread over the owner's lanes. */
const sourceIndex = (i: number) => i * 3;

test.describe(`with ${CLONES} linked clones on one board of two`, () => {
  let ownerCards: string[];

  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    const request = await playwright.request.newContext({ storageState: storageStateFor('admin') });
    try {
      const [owner, host] = await Promise.all([getBoard(request, OWNER), getBoard(request, HOST)]);
      expect(owner.cards).toHaveLength(1000); // the budget is for full-size boards
      expect(host.cards).toHaveLength(1000);
      ownerCards = owner.cards.map((c) => c.id);
      const have = (host.clones ?? []).length;
      if (have >= CLONES) return;
      // A lane at the top of the host, tall enough for all the clones, and a content width for ten to a row.
      const rows = Math.ceil(CLONES / PER_ROW);
      if (!host.lanes.some((l) => l.id === LANE))
        await command(request, HOST, {
          type: 'lane.create',
          lane: { id: LANE, title: 'Clones', index: 0, height: rows * (CARD_H + GAP) + GAP },
        });
      const width = PER_ROW * (CARD_W + GAP) + GAP;
      expect(host.layout, 'the seeded host has a layout').toBeDefined();
      if (host.layout!.contentWidth < width)
        await command(request, HOST, {
          type: 'config.update',
          patch: { layout: { ...host.layout!, contentWidth: width } },
        });
      const adds: Command[] = [];
      for (let i = have; i < CLONES; i++)
        adds.push({
          type: 'clone.add',
          clone: {
            id: cloneId(i),
            of: { boardId: OWNER, cardId: ownerCards[sourceIndex(i)]! },
            laneId: LANE,
            x: GAP + (i % PER_ROW) * (CARD_W + GAP),
            y: GAP + Math.floor(i / PER_ROW) * (CARD_H + GAP),
          },
        });
      await command(request, HOST, { type: 'batch', commands: adds });
      expect(((await getBoard(request, HOST)).clones ?? []).length).toBe(CLONES);
    } finally {
      await request.dispose();
    }
  });

  const marks = (page: Page) => page.locator('[data-testid^="clone-mark-"]');
  const expectMounted = async (page: Page) => {
    await expect
      .poll(() => marks(page).count(), `at least ${MIN_MOUNTED} clone nodes mounted`)
      .toBeGreaterThanOrEqual(MIN_MOUNTED);
    expect(await marks(page).count(), 'clone nodes outside the view are culled').toBeLessThan(CLONES);
  };

  /** Opens the canvas and returns the point in the middle of the clone grid (canvas coordinates). */
  async function open(page: Page) {
    await page.goto(`/?canvas=${CANVAS}`);
    for (const id of [OWNER, HOST]) await expect(frame(page, id)).toBeAttached();
    // Fit canvas lands below a card width of 30 px, where board tiles would take the frames' place; this measures the
    // boards themselves (the tiles are performance-aggregation.spec.ts's), so the boards level is pinned first, at Mid.
    await page.getByRole('button', { name: 'Mid', exact: true }).click();
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.5, 2);
    await page.getByTestId('rollup-pin').click();
    await expect(page.getByTestId('rollup-level')).toContainText('Pinned: Boards');
    await page.getByTestId('fit-canvas').click();
    await page.waitForTimeout(400); // the fit animates (300 ms)
    const pane = (await page.locator('.react-flow').boundingBox())!;
    const vp = await viewport(page);
    const r = (await frame(page, HOST).boundingBox())!;
    const host = await getBoard(page.request, HOST);
    const origin = { x: (r.x - pane.x - vp.x) / vp.zoom, y: (r.y - pane.y - vp.y) / vp.zoom };
    // Frame margin and title, the lane header, then the middle of the grid (ten wide, thirty tall).
    return {
      x: origin.x + 48 + (host.layout?.headerWidth ?? 260) + (PER_ROW * (CARD_W + GAP)) / 2,
      y: origin.y + 56 + 1000,
    };
  }

  async function zoomTo(page: Page, name: 'Far' | 'Mid' | 'Close', zoom: number, at: { x: number; y: number }) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(zoom, 2);
    await page.waitForTimeout(400);
    await centreOn(page, at);
  }

  test('scroll, ⇧-scroll and drag pan at Close and Mid over the clones', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    const times: Record<string, number[]> = {};
    await zoomTo(page, 'Mid', 0.5, at);
    await expectMounted(page);
    times['clones mid scroll'] = await scroll(page);
    times['clones mid shift-scroll'] = await shiftScroll(page);
    times['clones mid drag'] = await dragPan(page);
    await zoomTo(page, 'Close', 1, at);
    await expectMounted(page);
    times['clones close scroll'] = await scroll(page);
    times['clones close shift-scroll'] = await shiftScroll(page);
    times['clones close drag'] = await dragPan(page);
    expectWithinBudget(times);
  });

  test('a ⌘-wheel sweep through Far with clone tiles', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Far', 0.2, at);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    await expect(marks(page)).toHaveCount(0);
    const times = await zoomSweep(page);
    // The sweep ends at Far, where there is no card DOM: look at Mid afterwards to prove clone nodes mount there.
    await zoomTo(page, 'Mid', 0.5, at);
    await expectMounted(page);
    expectWithinBudget({ 'clones zoom far-mid-close-mid-far': times });
  });

  test('drag pan while an agent changes cloned cards', async ({ page, request }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Close', 1, at);
    await expectMounted(page);
    const before = (await boardChanges(request, HOST)).length;
    let landed = 0;
    let stop = false;
    const writer = (async () => {
      for (let i = 0; !stop; i++) {
        await toggleDone(request, ownerCards[sourceIndex(i % CLONES)]!);
        landed++;
        await new Promise((r) => setTimeout(r, WRITE_EVERY_MS));
      }
    })();
    // One drag pan lasts about 1.2 s, too short for eight writes 250 ms apart: three back to back (there and back each,
    // so the view stays over the clones) make one measured span of about 4 s.
    const times: number[] = [];
    try {
      for (let pass = 0; pass < 3; pass++) times.push(...(await dragPan(page)));
    } finally {
      stop = true;
      await writer;
    }
    expect(landed, 'writes that landed during the measured span').toBeGreaterThanOrEqual(MIN_LANDED);
    // Each landed with its reference entry on the host.
    await expect
      .poll(
        async () =>
          (await boardChanges(request, HOST)).slice(before).filter((e) => e.command.type === 'clone.noted').length,
      )
      .toBeGreaterThanOrEqual(MIN_LANDED);
    expectWithinBudget({ 'clones close drag, agent changing cloned cards': times });
  });
});

const toggleDone = (request: APIRequestContext, cardId: string) =>
  command(
    request,
    OWNER,
    { type: 'card.toggleDone', cardId },
    { kind: 'agent', agentId: 'perf-bot', initiative: 'self' },
  );
