import { expect, type Page, test } from './fixtures';
import { BOARD_ORIGIN, command, seedBoard, uniqueBoardId, viewport } from './helpers';

async function flowAtCentre(page: Page) {
  const pane = (await page.locator('.react-flow').boundingBox()) as { width: number; height: number };
  const vp = await viewport(page);
  return { x: (pane.width / 2 - vp.x) / vp.zoom, y: (pane.height / 2 - vp.y) / vp.zoom };
}

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('zoom');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Zoom me', statusId: 'blocked', x: 40, y: 60 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  return boardId;
}

test('Far preset keeps centre and shows the far canvas, no card DOM nodes', async ({ page, request }) => {
  await open(page, request);
  await expect(page.getByTestId('far-canvas')).toHaveCount(0);
  const before = await flowAtCentre(page);

  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.2, 2);
  const after = await flowAtCentre(page);
  expect(after.x).toBeCloseTo(before.x, 0);
  expect(after.y).toBeCloseTo(before.y, 0);

  const canvas = page.getByTestId('far-canvas');
  await expect(canvas).toBeVisible();
  // No card content at far: card nodes are hidden there. The minimap draws the cards from the board, not the nodes.
  await expect(page.locator('[data-testid^="card-"], .react-flow__node .card')).toHaveCount(0);
  await expect(page.locator('path.react-flow__minimap-node')).not.toHaveCount(0);

  // The card is drawn as a tile in its status colour (blocked = #d64545).
  const vp = await viewport(page);
  const px = await canvas.evaluate(
    (el, { o, ...v }) => {
      const c = el as HTMLCanvasElement;
      const ratio = c.width / c.getBoundingClientRect().width;
      const sx = (o.x + 260 + 40 + 100) * v.zoom + v.x;
      const sy = (o.y + 60 + 65) * v.zoom + v.y;
      return Array.from(c.getContext('2d')?.getImageData(sx * ratio, sy * ratio, 1, 1).data ?? []);
    },
    { ...vp, o: BOARD_ORIGIN },
  );
  expect(px.slice(0, 3)).toEqual([0xd6, 0x45, 0x45]);

  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-c1')).toBeVisible();
  await expect(canvas).toHaveCount(0);
});

test('Fit lane frames the lane under the centre', async ({ page, request }) => {
  await open(page, request);
  const centre = await flowAtCentre(page);
  await page.getByRole('button', { name: 'Fit lane' }).click();
  const pane = (await page.locator('.react-flow').boundingBox()) as { x: number; y: number; width: number };
  // Lane heights are 240 each: the lane containing the old centre is the one that fills the pane.
  const laneId = centre.y < 240 ? 'lane-1' : 'lane-2';
  await expect
    .poll(async () => ((await page.getByTestId(`lane-${laneId}`).boundingBox())?.width ?? 0) > pane.width * 0.85)
    .toBe(true);
  const box = (await page.getByTestId(`lane-${laneId}`).boundingBox()) as { x: number; width: number };
  expect(box.x).toBeGreaterThanOrEqual(pane.x - 2);
  expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width + 2);
  expect(box.width).toBeGreaterThan(pane.width * 0.85);
});

test('Mid look shows title and status dot only', async ({ page, request }) => {
  await open(page, request);
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  const card = page.getByTestId('card-c1');
  await expect(card.locator('.mid-title')).toHaveText('Zoom me');
  await expect(card.locator('.mid-dot')).toBeVisible();
  await expect(card.locator('.foot')).toBeHidden();
  await expect(card.locator('.meta')).toBeHidden();
});

test('Shift+0 fits the whole board and Shift+L fits a lane', async ({ page, request }) => {
  await open(page, request);
  const pane = (await page.locator('.react-flow').boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const inPane = async (id: string) => {
    const b = await page.getByTestId(`lane-${id}`).boundingBox();
    return (
      !!b &&
      b.x >= pane.x - 2 &&
      b.y >= pane.y - 2 &&
      b.x + b.width <= pane.x + pane.width + 2 &&
      b.y + b.height <= pane.y + pane.height + 2
    );
  };
  await page.keyboard.press('Shift+Digit0');
  await expect.poll(async () => (await inPane('lane-1')) && (await inPane('lane-2'))).toBe(true);

  await page.keyboard.press('Shift+KeyL');
  await expect
    .poll(async () => ((await page.getByTestId('lane-lane-1').boundingBox())?.width ?? 0) > pane.width * 0.85)
    .toBe(true);
});

test('shift+digit shortcuts switch zoom, but not while typing', async ({ page, request }) => {
  await open(page, request);
  await page.keyboard.press('Shift+Digit1');
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await page.keyboard.press('Shift+Digit3');
  await expect(page.getByTestId('card-c1')).toBeVisible();

  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'scratch';
    document.body.appendChild(input);
    input.focus();
  });
  await page.keyboard.press('Shift+Digit1');
  await page.waitForTimeout(400);
  await expect(page.getByTestId('far-canvas')).toHaveCount(0);
});

test('at far zoom a P1 tile has a red top-right corner mark; a P2 tile does not', async ({ page, request }) => {
  const boardId = uniqueBoardId('zoom');
  await seedBoard(request, boardId);
  for (const [id, priority, x] of [
    ['p1', 1, 40],
    ['p2', 2, 400],
  ] as const) {
    await command(request, boardId, {
      type: 'card.create',
      card: { id, laneId: 'lane-1', title: id, statusId: 'in-progress', priority, x, y: 60 },
    });
  }
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-p1')).toBeVisible();
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.2, 2);
  const canvas = page.getByTestId('far-canvas');
  await expect(canvas).toBeVisible();
  const vp = await viewport(page);
  /** Pixel just inside the top-right corner of the tile of a card at content x, y = 60. */
  const corner = (cardX: number) =>
    canvas.evaluate(
      (el, { v, cx, o }) => {
        const c = el as HTMLCanvasElement;
        const ratio = c.width / c.getBoundingClientRect().width;
        const sx = (o.x + 260 + cx + 200 - 20) * v.zoom + v.x;
        const sy = (o.y + 60 + 16) * v.zoom + v.y;
        return Array.from(c.getContext('2d')?.getImageData(sx * ratio, sy * ratio, 1, 1).data ?? []).slice(0, 3);
      },
      { v: vp, cx: cardX, o: BOARD_ORIGIN },
    );
  await expect.poll(() => corner(40)).toEqual([0xb4, 0x23, 0x18]);
  expect(await corner(400)).toEqual([0xe0, 0xa1, 0x00]);
});
