import { CARD_H } from '../src/shared/layout';
import type { Board } from '../src/shared/types';
import { expect, type Page, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

type Box = { x: number; y: number; width: number; height: number };
type Request = Parameters<typeof seedBoard>[0];

async function open(page: Page, request: Request, cards: { id: string; x: number; y: number }[]) {
  const boardId = uniqueBoardId('size');
  await seedBoard(request, boardId);
  for (const c of cards) {
    await command(request, boardId, { type: 'card.create', card: { laneId: 'lane-1', title: c.id, ...c } });
  }
  await page.goto(`/?board=${boardId}`);
  for (const c of cards) await expect(page.getByTestId(`card-${c.id}`)).toBeVisible();
  return boardId;
}

const box = async (page: Page, testId: string, within?: string) => {
  const loc = within ? page.getByTestId(within).getByTestId(testId) : page.getByTestId(testId);
  const b = await loc.boundingBox();
  if (!b) throw new Error(`no box for ${testId}`);
  return b as Box;
};

/** Press at the centre of `from`, move by (dx, dy) screen pixels, release. */
async function drag(page: Page, from: Box, dx: number, dy: number) {
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
  // A width drag keeps its preview (and guides) until the page has the new board.
  await expect(page.locator('.layout-resize-guide')).toHaveCount(0);
}

const cardOf = (b: Board, id: string) => b.cards.find((c) => c.id === id);
const lane1 = (b: Board) => b.lanes.find((l) => l.id === 'lane-1');

test('a card dropped 30% over the top of a lane grows the lane upward; ⌘Z undoes it in one step', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request, [
    { id: 'a', x: 40, y: 60 },
    { id: 'b', x: 400, y: 60 },
  ]);
  const lane = await box(page, 'lane-lane-1');
  const card = await box(page, 'card-a');
  await drag(page, card, 0, lane.y - card.height * 0.3 - card.y);
  await expect.poll(async () => lane1(await getBoard(request, boardId))?.height ?? 0).toBeGreaterThan(280);
  const after = await getBoard(request, boardId);
  const grown = (lane1(after)?.height ?? 0) - 240;
  // About 30% of the card plus GAP; the drag threshold costs a few pixels.
  expect(Math.abs(grown - (Math.round(CARD_H * 0.3) + 20))).toBeLessThanOrEqual(12);
  expect(cardOf(after, 'a')).toMatchObject({ laneId: 'lane-1', y: 20 });
  // The other card moved down with the lane: it keeps its distance to the dropped card.
  expect(cardOf(after, 'b')?.y).toBe(60 + grown);
  // The dropped card sits fully inside the lane on screen.
  await expect
    .poll(async () => (await box(page, 'card-a')).y - (await box(page, 'lane-lane-1')).y)
    .toBeGreaterThanOrEqual(0);

  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => lane1(await getBoard(request, boardId))?.height).toBe(240);
  const undone = await getBoard(request, boardId);
  expect([cardOf(undone, 'a')?.y, cardOf(undone, 'b')?.y]).toEqual([60, 60]);
});

test('a card dropped 70% into the next lane moves there', async ({ page, request }) => {
  const boardId = await open(page, request, [{ id: 'a', x: 40, y: 60 }]);
  const lane2 = await box(page, 'lane-lane-2');
  const card = await box(page, 'card-a');
  await drag(page, card, 0, lane2.y - card.height * 0.3 - card.y);
  await expect.poll(async () => cardOf(await getBoard(request, boardId), 'a')?.laneId).toBe('lane-2');
  expect(cardOf(await getBoard(request, boardId), 'a')?.y).toBe(20);
});

test('dragging a lane right edge widens every lane, never below the rightmost card', async ({ page, request }) => {
  const boardId = await open(page, request, [{ id: 'a', x: 900, y: 40 }]);
  const before2 = await box(page, 'lane-lane-2');
  await drag(page, await box(page, 'lane-width-resize', 'lane-lane-1'), 80, 0);
  await expect
    .poll(async () => (await getBoard(request, boardId)).layout?.contentWidth ?? 0)
    .toBeGreaterThan(1400 + 100);
  await expect.poll(async () => (await box(page, 'lane-lane-2')).width).toBeGreaterThan(before2.width + 70);
  await drag(page, await box(page, 'lane-width-resize', 'lane-lane-2'), -600, 0);
  await expect.poll(async () => (await getBoard(request, boardId)).layout?.contentWidth).toBe(900 + 200 + 20);
});

test('dragging the value column edge widens the header and shifts the cards right, within 180–600', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request, [{ id: 'a', x: 40, y: 40 }]);
  const cardBefore = await box(page, 'card-a');
  await drag(page, await box(page, 'header-resize', 'lane-lane-1'), 70, 0);
  await expect.poll(async () => (await getBoard(request, boardId)).layout?.headerWidth ?? 0).toBeGreaterThan(260 + 60);
  await expect.poll(async () => (await box(page, 'card-a')).x).toBeGreaterThan(cardBefore.x + 40);
  await drag(page, await box(page, 'header-resize', 'lane-lane-2'), -2000, 0);
  await expect.poll(async () => (await getBoard(request, boardId)).layout?.headerWidth).toBe(180);
  // Wait until the page shows the narrow column before grabbing its edge again.
  await expect.poll(async () => (await box(page, 'card-a')).x).toBeLessThan(cardBefore.x);
  await drag(page, await box(page, 'header-resize', 'lane-lane-1'), 600, 0);
  await expect.poll(async () => (await getBoard(request, boardId)).layout?.headerWidth).toBe(600);
});

test('the lane height handle never cuts off a card', async ({ page, request }) => {
  const boardId = await open(page, request, [{ id: 'a', x: 40, y: 60 }]);
  await command(request, boardId, { type: 'lane.update', laneId: 'lane-1', patch: { height: 400 } });
  await command(request, boardId, { type: 'card.move', cardId: 'a', laneId: 'lane-1', zoneId: null, x: 40, y: 200 });
  await expect.poll(async () => (await box(page, 'lane-lane-1')).height).toBeGreaterThan(250);
  await drag(page, await box(page, 'lane-resize', 'lane-lane-1'), 0, -1000);
  await expect.poll(async () => lane1(await getBoard(request, boardId))?.height).toBe(200 + CARD_H + 20);
});

test('cards follow the value column edge while it is dragged, without a jump on release', async ({ page, request }) => {
  const boardId = await open(page, request, [{ id: 'a', x: 40, y: 40 }]);
  const cardBefore = await box(page, 'card-a');
  const handle = await box(page, 'header-resize', 'lane-lane-1');
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y, { steps: 6 });
  // Mid-drag: the card already moved with the column.
  await expect.poll(async () => (await box(page, 'card-a')).x).toBeGreaterThan(cardBefore.x + 60);
  const mid = (await box(page, 'card-a')).x;
  // Watch every frame from the release until the board has the new width: the card never jumps back.
  await page.evaluate(() => {
    const w = window as unknown as { minCardX: number };
    w.minCardX = Number.POSITIVE_INFINITY;
    const tick = () => {
      const el = document.querySelector('[data-testid="card-a"]');
      if (el) w.minCardX = Math.min(w.minCardX, el.getBoundingClientRect().x);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.up();
  await expect.poll(async () => (await getBoard(request, boardId)).layout?.headerWidth ?? 0).toBeGreaterThan(300);
  await page.waitForTimeout(200);
  const minX = await page.evaluate(() => (window as unknown as { minCardX: number }).minCardX);
  expect(minX).toBeGreaterThan(mid - 3);
});
