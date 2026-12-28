import { expect, type Page, test } from './fixtures';
import { command, seedBoard, uniqueBoardId, viewport } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('nav');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Nav', x: 40, y: 60 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  // an empty spot of the pane, clear of the lane headers, minimap and controls
  const pane = (await page.locator('.react-flow').boundingBox()) as { x: number; y: number; width: number };
  await page.mouse.move(pane.x + pane.width - 300, pane.y + 300);
}

test('wheel pans vertically and never zooms', async ({ page, request }) => {
  await open(page, request);
  const before = await viewport(page);
  await page.mouse.wheel(0, 200);
  await expect.poll(async () => (await viewport(page)).y).toBeLessThan(before.y - 20);
  const after = await viewport(page);
  expect(after.zoom).toBeCloseTo(before.zoom, 5);
  expect(after.x).toBeCloseTo(before.x, 3);
});

test('shift+wheel pans horizontally', async ({ page, request }) => {
  await open(page, request);
  const before = await viewport(page);
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 200);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await viewport(page)).x).toBeLessThan(before.x - 20);
  const after = await viewport(page);
  expect(after.y).toBeCloseTo(before.y, 3);
  expect(after.zoom).toBeCloseTo(before.zoom, 5);
});

test('horizontal wheel delta pans horizontally', async ({ page, request }) => {
  await open(page, request);
  const before = await viewport(page);
  await page.mouse.wheel(200, 0);
  await expect.poll(async () => (await viewport(page)).x).toBeLessThan(before.x - 20);
});

test('cmd+wheel zooms around the pointer', async ({ page, request }) => {
  await open(page, request);
  const before = await viewport(page);
  await page.keyboard.down('Meta');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Meta');
  await expect.poll(async () => (await viewport(page)).zoom).toBeGreaterThan(before.zoom * 1.05);
});

for (const target of ['a card', 'a value card in a lane header', 'an empty lane band'] as const) {
  test(`over ${target}: cmd+wheel zooms, wheel pans vertically, shift+wheel pans horizontally`, async ({
    page,
    request,
  }) => {
    const boardId = uniqueBoardId('nav');
    await seedBoard(request, boardId);
    await command(request, boardId, {
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-1', title: 'Nav', x: 40, y: 60 },
    });
    await command(request, boardId, {
      type: 'valueCard.add',
      laneId: 'lane-1',
      valueCard: { id: 'v1', title: 'Goal' },
    });
    await page.goto(`/?board=${boardId}`);
    await expect(page.getByTestId('card-c1')).toBeVisible();
    const point = async () => {
      const testId = target === 'a card' ? 'card-c1' : target === 'an empty lane band' ? 'lane-lane-2' : 'vc-v1';
      const b = (await page.getByTestId(testId).boundingBox()) as {
        x: number;
        y: number;
        width: number;
        height: number;
      };
      return target === 'an empty lane band'
        ? { x: b.x + b.width * 0.6, y: b.y + b.height / 2 }
        : { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const hover = async () => {
      const p = await point();
      await page.mouse.move(p.x, p.y);
    };

    await hover();
    let before = await viewport(page);
    await page.keyboard.down('Meta');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Meta');
    await expect.poll(async () => (await viewport(page)).zoom).toBeGreaterThan(before.zoom * 1.05);

    await hover();
    before = await viewport(page);
    await page.mouse.wheel(0, 120);
    await expect.poll(async () => (await viewport(page)).y).toBeLessThan(before.y - 20);
    expect((await viewport(page)).zoom).toBeCloseTo(before.zoom, 5);

    await hover();
    before = await viewport(page);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 120);
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await viewport(page)).x).toBeLessThan(before.x - 20);
    expect((await viewport(page)).zoom).toBeCloseTo(before.zoom, 5);
  });
}
