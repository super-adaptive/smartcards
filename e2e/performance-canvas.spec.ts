import { AREA_MIN_H, AREA_MIN_W, AREA_PADDING, AREA_TITLE_H } from '../src/shared/areas';
import { isClosedStatus } from '../src/shared/derive';
import type { Board } from '../src/shared/types';
import { storageStateFor } from './auth';
import { expect, type Locator, type Page, test } from './fixtures';
import { API, canvasCommand, frame, getBoard, getCanvas, joinRoster, viewport } from './helpers';
import {
  CARDS,
  centreOn,
  dragArea,
  dragFrame,
  dragPan,
  expectWithinBudget,
  scroll,
  shiftScroll,
  zoomSweep,
} from './performance-helpers';

// Seeded before the API server starts (playwright.config.ts): three 1,000-card boards on canvas `perf3`, placed in a
// row as they were created. The test puts an area round the first two (once: a second run on the same storage finds it there).
const CANVAS = 'perf3';
const BOARDS = ['perf3-a', 'perf3-b', 'perf3-c'] as const;
const AREA = 'perf3-area';

// Same rule as performance.spec.ts: no retries, a first-attempt budget failure fails the run. Every frame time is in
// the failure message.
test.describe.configure({ retries: 0 });

type Rect = { x: number; y: number; w: number; h: number };

/** Each frame's rectangle in canvas coordinates, read from the screen. */
async function frameRects(page: Page): Promise<Record<string, Rect>> {
  const pane = (await page.locator('.react-flow').boundingBox())!;
  const vp = await viewport(page);
  const out: Record<string, Rect> = {};
  for (const id of BOARDS) {
    const r = (await frame(page, id).boundingBox())!;
    out[id] = {
      x: (r.x - pane.x - vp.x) / vp.zoom,
      y: (r.y - pane.y - vp.y) / vp.zoom,
      w: r.width / vp.zoom,
      h: r.height / vp.zoom,
    };
  }
  return out;
}

async function fitCanvas(page: Page) {
  await page.getByTestId('fit-canvas').click();
  await page.waitForTimeout(400); // the fit animates (300 ms)
}

/** A zoom preset centred on canvas point `at`. */
async function zoomTo(page: Page, name: 'Far' | 'Mid' | 'Close', zoom: number, at: { x: number; y: number }) {
  await page.getByRole('button', { name, exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(zoom, 2);
  await page.waitForTimeout(400);
  await centreOn(page, at);
}

const canvasVersion = async (request: import('@playwright/test').APIRequestContext) =>
  ((await (await request.get(`${API}/api/canvases/${CANVAS}`)).json()) as { version: number }).version;
const cardsOf = (page: Page, boardId: string) => page.locator(`.react-flow__node-card[data-id^="${boardId}/"]`);

test('three 1,000-card boards and an area in view: Far has no card DOM, and panning across boards, zooming and moving a board or an area stay responsive', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  for (const id of BOARDS) await joinRoster(id); // the admin's first open is a change of its own
  const seeded = await Promise.all(BOARDS.map((id) => getBoard(request, id)));
  for (const board of seeded) expect(board.cards).toHaveLength(1000); // the budget is for full-size boards
  // An area round perf3-a and perf3-b, so every gesture runs with one in view. By the top-left rule a board is a member
  // when its frame's top-left lies inside the area: the area starts just above and left of perf3-a, and the server
  // fits it round both boards.
  const before = await getCanvas(request, CANVAS);
  if (!before.areas.some((a) => a.id === AREA)) {
    const first = before.placements[BOARDS[0]]!;
    await canvasCommand(request, CANVAS, {
      type: 'area.add',
      area: {
        id: AREA,
        title: 'Delivery',
        color: 'blue', // the tint
        icon: 'Layers',
        x: first.x - AREA_PADDING,
        y: first.y - AREA_TITLE_H - AREA_PADDING,
        width: AREA_MIN_W,
        height: AREA_MIN_H,
      },
      boardIds: [BOARDS[0], BOARDS[1]],
    });
  }
  const placements = (await getCanvas(request, CANVAS)).placements;
  expect(
    BOARDS.map((id) => placements[id]?.areaId ?? null),
    'perf3-a and perf3-b in the area',
  ).toEqual([AREA, AREA, null]);
  const canvasAt = await canvasVersion(request);
  await page.goto(`/?canvas=${CANVAS}`);
  for (const id of BOARDS) await expect(frame(page, id)).toBeAttached();
  await expect(page.getByTestId(`area-${AREA}`)).toBeAttached();
  // Below a card width of 30 px (Fit canvas is further out) the area's roll-up tile would take the place of perf3-a
  // and perf3-b. This test measures the boards themselves (the tiles are performance-aggregation.spec.ts's), so the
  // boards level is pinned first, at Mid, where it is the level shown.
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.5, 2);
  await page.getByTestId('rollup-pin').click();
  await expect(page.getByTestId('rollup-level')).toContainText('Pinned: Boards');
  const times: Record<string, number[]> = {};

  await fitCanvas(page);
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await expect(page.locator(CARDS)).toHaveCount(0);
  const pane = (await page.locator('.react-flow').boundingBox())!;
  for (const id of BOARDS) {
    const r = (await frame(page, id).boundingBox())!;
    // Wholly inside across, and in view down: a 1,000-card board is about 27,000 units tall, more than the
    // lowest zoom (0.05) fits in the pane's height, so Fit canvas centres it vertically.
    const across = r.x >= pane.x && r.x + r.width <= pane.x + pane.width;
    const down = r.y < pane.y + pane.height && r.y + r.height > pane.y;
    expect(across && down, `${id} in view: ${JSON.stringify({ r, pane })}`).toBe(true);
  }
  const rects = await frameRects(page);
  const [a, b, c] = BOARDS.map((id) => rects[id]!) as [Rect, Rect, Rect];
  expect(a.x + a.w < b.x && b.x + b.w < c.x, 'three frames in a row').toBe(true);

  // On the boundary between perf3-a and perf3-b: both boards' cards are in the culling window at Mid and Close.
  const boundary = { x: (a.x + a.w + b.x) / 2, y: a.y + a.h / 2 };
  // The sweep starts at the Far preset (Fit canvas is further out still), first, while Mid and Close mount cold.
  await zoomTo(page, 'Far', 0.2, boundary);
  times['zoom far-mid-close-mid-far'] = await zoomSweep(page);

  // Far with all three boards in view.
  await fitCanvas(page);
  times['far scroll'] = await scroll(page);
  times['far shift-scroll'] = await shiftScroll(page);
  times['far drag'] = await dragPan(page);

  await zoomTo(page, 'Mid', 0.5, boundary);
  await expect(cardsOf(page, 'perf3-a').first()).toBeVisible();
  await expect(cardsOf(page, 'perf3-b').first()).toBeVisible();
  times['mid scroll'] = await scroll(page);
  times['mid shift-scroll'] = await shiftScroll(page);
  times['mid drag'] = await dragPan(page);

  await zoomTo(page, 'Close', 1, boundary);
  await expect(cardsOf(page, 'perf3-a').first()).toBeVisible();
  await expect(cardsOf(page, 'perf3-b').first()).toBeVisible();
  expect(await page.locator(CARDS).count()).toBeLessThan(300); // off-screen cards of both boards are culled
  times['close scroll'] = await scroll(page);
  times['close shift-scroll'] = await shiftScroll(page);
  times['close drag'] = await dragPan(page);

  // Measuring must not have moved anything: a drag that caught a card, a lane or a frame would be a write.
  for (const [i, id] of BOARDS.entries()) expect((await getBoard(request, id)).version).toBe(seeded[i]!.version);
  expect(await canvasVersion(request)).toBe(canvasAt);

  // The frame drags come last, on perf3-c's title bar (nothing to its right to run into). Each drag there and back
  // is two real writes, so the canvas version grows by two.
  await zoomTo(page, 'Far', 0.2, { x: c.x + c.w / 2, y: c.y + 28 });
  times['far frame drag'] = await dragFrame(page, 'perf3-c');
  expect(await canvasVersion(request)).toBe(canvasAt + 2);
  await zoomTo(page, 'Mid', 0.5, { x: c.x + 400, y: c.y + 28 });
  times['mid frame drag'] = await dragFrame(page, 'perf3-c');
  expect(await canvasVersion(request)).toBe(canvasAt + 4);

  // The area drags: the area is the parent node of two frames, so its two thousand cards' nodes move with it. Each
  // drag there and back is two real `area.move`s. At Far on the area's title band, at Mid centred on the band above
  // the perf3-a/perf3-b boundary, where both boards' cards are in view below it. Left first: perf3-c is 352 units to
  // the area's right, and the server refuses an area over a loose board.
  const area = (await getCanvas(request, CANVAS)).areas.find((a) => a.id === AREA)!;
  const band = area.y + AREA_TITLE_H / 2;
  await zoomTo(page, 'Far', 0.2, { x: area.x + area.width / 2, y: band });
  times['far area drag'] = await dragArea(page, CANVAS, AREA, 'left');
  await page.waitForTimeout(500);
  expect(await canvasVersion(request)).toBe(canvasAt + 6);
  await zoomTo(page, 'Mid', 0.5, { x: boundary.x, y: band });
  times['mid area drag'] = await dragArea(page, CANVAS, AREA, 'left');
  expect(await canvasVersion(request)).toBe(canvasAt + 8);
  const after = await getCanvas(request, CANVAS);
  expect(
    after.areas.find((a) => a.id === AREA),
    'the area is back where it was',
  ).toMatchObject({ x: area.x, y: area.y });
  for (const [i, id] of BOARDS.entries()) expect((await getBoard(request, id)).version).toBe(seeded[i]!.version);

  expectWithinBudget(times);
});

// Seeded before the API server starts (playwright.config.ts): two 1,000-card boards on canvas `perfl`, in a row. The
// links are added in beforeAll (once: a rerun on the same storage finds them there).
const LINK_CANVAS = 'perfl';
const LINK_A = 'perfl-a';
const LINK_B = 'perfl-b';
const LINKS = 300;
const MIN_FAR_STROKES = 50;
const LINK_TYPES = ['blocks', 'needs', 'relates-to'] as const;

test.describe('with 300 links between two boards', () => {
  let cardIds: { a: string[]; b: string[] };
  /** Cards of A whose `blocks` link joins two open cards: selecting one lights a root ring or an impact tint. */
  let blocking: Set<string>;

  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    const request = await playwright.request.newContext({ storageState: storageStateFor('admin') });
    try {
      const [a, b] = await Promise.all([getBoard(request, LINK_A), getBoard(request, LINK_B)]);
      expect(a.cards).toHaveLength(1000); // the budget is for full-size boards
      expect(b.cards).toHaveLength(1000);
      cardIds = { a: a.cards.map((c) => c.id), b: b.cards.map((c) => c.id) };
      const open = (board: Board, id: string) =>
        !isClosedStatus(board, board.cards.find((c) => c.id === id)?.statusId ?? '');
      blocking = new Set(
        cardIds.a
          .slice(0, LINKS)
          .filter((id, i) => LINK_TYPES[i % 3] === 'blocks' && open(a, id) && open(b, cardIds.b[(i * 7) % 1000]!)),
      );
      const have = (await getCanvas(request, LINK_CANVAS)).links.length;
      // A link from card i of A to card (i * 7) % 1000 of B, so the lines fan out across the gap between the frames.
      for (let i = have; i < LINKS; i++) {
        await canvasCommand(request, LINK_CANVAS, {
          type: 'link.add',
          link: {
            typeId: LINK_TYPES[i % 3]!,
            from: { boardId: LINK_A, cardId: cardIds.a[i]! },
            to: { boardId: LINK_B, cardId: cardIds.b[(i * 7) % 1000]! },
          },
          via: 'from',
        });
      }
      const links = (await getCanvas(request, LINK_CANVAS)).links;
      expect(links).toHaveLength(LINKS);
      expect(links.every((l) => l.state === 'active')).toBe(true);
    } finally {
      await request.dispose();
    }
  });

  const cardsOnBoard = (page: Page, boardId: string) => cardsOf(page, boardId);
  const edges = (page: Page) => page.locator('[data-testid^="link-edge-"]');
  /**
   * Lines draw on demand (lineReveal): with nothing selected and the pointer off the cards no link line is mounted. The
   * gestures below sweep the pointer across cards, so the lines of each card it passes appear and go while measured.
   */
  const expectNoIdleEdges = async (page: Page) => {
    // Off the canvas (at Close cards fill the whole pane, so no point of it is empty).
    await page.getByTestId('rollup-level').hover();
    await expect.poll(() => edges(page).count(), 'no link line drawn while nothing is looked at').toBe(0);
  };

  /**
   * Counts the Far canvas's strokes in a link type's colour (blocks, #d64545; nothing else is drawn in it on this canvas:
   * no relations are seeded). Installed before the page loads; `window.__linkStrokes` is read after the next draw.
   */
  const countLinkStrokes = (page: Page) =>
    page.addInitScript(() => {
      const w = window as unknown as { __linkStrokes: number };
      w.__linkStrokes = 0;
      const stroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function (...args: [Path2D?]) {
        if (String(this.strokeStyle).toLowerCase() === '#d64545') w.__linkStrokes++;
        return stroke.apply(this, args as [Path2D]);
      };
    });
  const linkStrokes = (page: Page) =>
    page.evaluate(() => (window as unknown as { __linkStrokes: number }).__linkStrokes);

  /** Opens the canvas and returns the point between the two frames' facing edges, near their tops. */
  async function open(page: Page) {
    await page.goto(`/?canvas=${LINK_CANVAS}`);
    for (const id of [LINK_A, LINK_B]) await expect(frame(page, id)).toBeAttached();
    // Fit canvas lands below a card width of 30 px, where board tiles would take the frames' place; this measures the
    // boards themselves (the tiles are performance-aggregation.spec.ts's), so the boards level is pinned first, at Mid.
    await page.getByRole('button', { name: 'Mid', exact: true }).click();
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.5, 2);
    await page.getByTestId('rollup-pin').click();
    await expect(page.getByTestId('rollup-level')).toContainText('Pinned: Boards');
    await fitCanvas(page);
    const pane = (await page.locator('.react-flow').boundingBox())!;
    const vp = await viewport(page);
    const rect = async (id: string) => {
      const r = (await frame(page, id).boundingBox())!;
      return { x: (r.x - pane.x - vp.x) / vp.zoom, y: (r.y - pane.y - vp.y) / vp.zoom, w: r.width / vp.zoom };
    };
    const [a, b] = [await rect(LINK_A), await rect(LINK_B)];
    return { x: (a.x + a.w + b.x) / 2, y: a.y + 600 };
  }

  test('scroll, ⇧-scroll and drag pan at Close and Mid with links in view', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    const times: Record<string, number[]> = {};
    await zoomTo(page, 'Mid', 0.5, at);
    await expect(cardsOnBoard(page, LINK_A).first()).toBeVisible();
    await expect(cardsOnBoard(page, LINK_B).first()).toBeVisible();
    await expectNoIdleEdges(page);
    times['links mid scroll'] = await scroll(page);
    times['links mid shift-scroll'] = await shiftScroll(page);
    times['links mid drag'] = await dragPan(page);
    await zoomTo(page, 'Close', 1, at);
    await expect(cardsOnBoard(page, LINK_A).first()).toBeVisible();
    await expect(cardsOnBoard(page, LINK_B).first()).toBeVisible();
    await expectNoIdleEdges(page);
    times['links close scroll'] = await scroll(page);
    times['links close shift-scroll'] = await shiftScroll(page);
    times['links close drag'] = await dragPan(page);
    expectWithinBudget(times);
  });

  test('a ⌘-wheel sweep through Far with link lines', async ({ page }) => {
    test.setTimeout(180_000);
    await countLinkStrokes(page);
    const at = await open(page);
    await zoomTo(page, 'Far', 0.2, at);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    await expect(page.locator(CARDS)).toHaveCount(0);
    await expect.poll(() => linkStrokes(page), 'link lines drawn on the Far layer').toBeGreaterThan(MIN_FAR_STROKES);
    expectWithinBudget({ 'links zoom far-mid-close-mid-far': await zoomSweep(page) });
  });

  test('drag pan with a selected card whose chain crosses to the other board', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    // Card 0 of A is not near the boundary, so the root is the first card of A in view that has a link (A's first 300
    // cards do): its chain reaches B.
    await zoomTo(page, 'Close', 1, at);
    await expect(cardsOnBoard(page, LINK_A).first()).toBeVisible();
    const visible = await cardsOnBoard(page, LINK_A).evaluateAll(
      (els, prefix) => els.map((el) => el.getAttribute('data-id')!.slice(prefix.length)),
      `${LINK_A}/`,
    );
    // A card whose link is `blocks` between two open cards, so the chain has a root block and an impacted card.
    const rootId = visible.find((id) => blocking.has(id));
    expect(rootId, 'a card of A in view with a blocks link between open cards').toBeDefined();
    const card = page.locator(`.react-flow__node-card[data-id="${LINK_A}/${rootId}"]`);
    await card.getByTestId(`card-${rootId}`).click();
    await expect(card).toHaveClass(/selected/);
    // The chain's marks are on (a root ring or an impact tint on a card in view) for the drag pan measured below.
    await expect
      .poll(() => page.locator('.react-flow__node-card.chain-root, .react-flow__node-card.chain-impacted').count())
      .toBeGreaterThan(0);
    // The chain crosses to B through the root's own link.
    const own = (await getCanvas(page.request, LINK_CANVAS)).links.find(
      (l) => l.from.boardId === LINK_A && l.from.cardId === rootId,
    )!;
    const opacityOf = (edge: Locator) =>
      edge
        .locator('path')
        .first()
        .evaluate((el) => getComputedStyle(el).opacity);
    // With the pointer off the canvas the chain's lines draw: the root's own link is shown at full strength.
    await page.getByTestId('rollup-level').hover();
    await expect.poll(() => opacityOf(edges(page).and(page.getByTestId(`link-edge-${own.id}`)))).toBe('1');
    // B is not focused, so only the canvas chain (through the link) decides its cards: those outside it are dimmed, and
    // the linked card, when it is in view, is not.
    await expect(cardsOnBoard(page, LINK_B).first()).toBeVisible();
    await expect
      .poll(
        () => cardsOnBoard(page, LINK_B).locator('xpath=self::*[contains(@class,"dimmed")]').count(),
        'B cards outside the chain dimmed',
      )
      .toBeGreaterThan(0);
    await expect(page.locator(`.react-flow__node-card[data-id="${LINK_B}/${own.to.cardId}"].dimmed`)).toHaveCount(0);
    expectWithinBudget({ 'links close drag, chain selected': await dragPan(page) });
  });

  test('drag pan at Close and Mid with "Impacted by a block" on, in Dim mode (S1)', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Close', 1, at);
    await expect(cardsOnBoard(page, LINK_A).first()).toBeVisible();
    // Focus A (Filters belong to the focused board), then drop the selection so no chain is shown.
    await cardsOnBoard(page, LINK_A).first().locator('[data-testid^="card-"]').first().click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Filters/ }).click();
    const filters = page.getByRole('group', { name: 'Filters', exact: true });
    await filters.getByRole('button', { name: 'Impacted by a block', exact: true }).click();
    // Dim keeps every card mounted: the heavier case.
    await filters.getByRole('button', { name: 'Dim', exact: true }).click();
    await expect
      .poll(() => cardsOnBoard(page, LINK_A).locator('xpath=self::*[contains(@class,"dimmed")]').count(), 'A dimmed')
      .toBeGreaterThan(0);
    await expect
      .poll(
        () => cardsOnBoard(page, LINK_A).locator('xpath=self::*[not(contains(@class,"dimmed"))]').count(),
        'A cards held up or holding up stay at full strength',
      )
      .toBeGreaterThan(0);
    const times: Record<string, number[]> = {};
    times['links close drag, blocked filter'] = await dragPan(page);
    await zoomTo(page, 'Mid', 0.5, at);
    await expect(cardsOnBoard(page, LINK_A).first()).toBeVisible();
    times['links mid drag, blocked filter'] = await dragPan(page);
    expectWithinBudget(times);
  });
});
