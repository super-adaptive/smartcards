import { expect, test } from './fixtures';
import { API, bot, command, getBoard, seedBoard, seedCanvas, uniqueBoardId } from './helpers';

test('a link to a canvas that does not exist says so and leads back to the Overview', async ({ page }) => {
  await page.goto('/?canvas=no-such-canvas');
  await expect(page.getByText('Canvas not found')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the Overview' }).click();
  await expect(page.getByTestId('overview')).toBeVisible();
});

test('a deleted canvas leaves the Overview and its link says not found', async ({ page, request }) => {
  const id = uniqueBoardId('gone');
  await seedCanvas(request, id, []); // a canvas with boards can't be deleted
  await page.goto('/');
  await expect(page.getByTestId(`canvas-card-${id}`)).toBeVisible();
  await page.getByTestId(`delete-canvas-${id}`).click();
  await expect(page.getByText(`Deleted "${id}"`)).toBeVisible();
  await expect(page.getByTestId(`canvas-card-${id}`)).toHaveCount(0);
  await page.goto(`/?canvas=${id}`);
  await expect(page.getByText('Canvas not found')).toBeVisible();
  await page.goto('/');
  await expect(page.getByTestId(`canvas-card-${id}`)).toHaveCount(0);
});

test('create board, add lane, card created by agent appears live', async ({ page, request }) => {
  const name = uniqueBoardId('demo');
  await seedBoard(request, name);
  await page.goto(`/?board=${name}`);

  await page.getByRole('button', { name: '+ Lane' }).click();
  await expect(page.getByTestId('lane-title')).toHaveCount(3); // the two seeded lanes and the new one

  const boardId = new URL(page.url()).searchParams.get('board') as string;
  const { lanes } = await getBoard(request, boardId);
  const laneId = (lanes[0] as { id: string }).id;
  await command(
    request,
    boardId,
    { type: 'card.create', card: { id: 'agent-card', laneId, title: 'From the agent', statusId: 'blocked' } },
    bot,
  );

  const card = page.getByTestId('card-agent-card');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'blocked');
  await expect(card).toContainText('From the agent');
});

test('drag a card into the other lane moves it and survives reload', async ({ page, request }) => {
  const boardId = uniqueBoardId('drag');
  await seedBoard(request, boardId);
  await command(request, boardId, { type: 'card.create', card: { id: 'c1', laneId: 'lane-1', title: 'Move me' } });
  await page.goto(`/?board=${boardId}`);

  const card = page.getByTestId('card-c1');
  await expect(card).toBeVisible();
  const box = (await card.boundingBox()) as { x: number; y: number; width: number; height: number };
  const lane2 = (await page.getByTestId('lane-lane-2').boundingBox()) as { y: number; height: number };
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 20, startY + 40, { steps: 5 });
  await page.mouse.move(startX + 20, lane2.y + lane2.height / 2, { steps: 10 });
  await page.mouse.up();

  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.laneId).toBe('lane-2');
  await page.reload();
  await expect(page.getByTestId('card-c1')).toBeVisible();
  expect((await getBoard(request, boardId)).cards[0]?.laneId).toBe('lane-2');
});

test('a card move the server rejects snaps back', async ({ page, request }) => {
  const boardId = uniqueBoardId('reject');
  await seedBoard(request, boardId);
  await command(request, boardId, { type: 'card.create', card: { id: 'c1', laneId: 'lane-1', title: 'Stay put' } });
  await page.route('**/api/boards/*/commands', (route) =>
    route.request().postData()?.includes('card.move')
      ? route.fulfill({ status: 409, contentType: 'application/json', body: '{"ok":false,"error":"nope"}' })
      : route.continue(),
  );
  await page.goto(`/?board=${boardId}`);
  const card = page.getByTestId('card-c1');
  await expect(card).toBeVisible();
  const before = (await card.boundingBox()) as { x: number; y: number; width: number; height: number };
  const x = before.x + before.width / 2;
  const y = before.y + before.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 60, { steps: 5 });
  await page.mouse.move(x + 30, y + 150, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByText('nope')).toBeVisible();
  await expect.poll(async () => (await card.boundingBox())?.y).toBeCloseTo(before.y, 0);
  expect((await card.boundingBox())?.x).toBeCloseTo(before.x, 0);
});

test("a board dragged by its title bar at Far is drawn where it's dragged before it's let go", async ({
  page,
  request,
}) => {
  const a = uniqueBoardId('far-drag');
  await seedBoard(request, a);
  const b = `${a}-b`;
  await request.post(`${API}/api/boards`, { data: { id: b, title: 'Board B', canvasId: a } });
  await command(request, b, { type: 'lane.create', lane: { id: 'lane-b', title: 'B lane' } });
  await page.goto(`/?canvas=${a}`);
  const frame = page.getByTestId(`board-frame-${b}`);
  // The shortcut is listened for once the canvas is up: pressed earlier, it is lost.
  await expect(frame).toBeAttached();
  await expect(page.getByRole('button', { name: 'Far', exact: true })).toBeVisible();
  await page.keyboard.press('Shift+Digit1');
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await page.waitForTimeout(400); // the camera settles
  const box = (await frame.boundingBox()) as { x: number; y: number; width: number; height: number };
  // A point straight below the frame, on empty canvas now, and inside the frame once it is dragged down by its height.
  const probe = { x: box.x + box.width / 2, y: box.y + box.height * 1.5 };
  const pixel = () =>
    page.getByTestId('far-canvas').evaluate((c, p) => {
      const canvas = c as HTMLCanvasElement;
      const r = canvas.getBoundingClientRect();
      const dpr = canvas.width / r.width;
      const d = canvas.getContext('2d')?.getImageData((p.x - r.x) * dpr, (p.y - r.y) * dpr, 1, 1).data;
      return d ? Array.from(d).join(',') : '';
    }, probe);
  const empty = await pixel();
  const title = await frame.locator('.board-frame-title').boundingBox();
  if (!title) throw new Error('no title bar at Far');
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2 + box.height + 10, { steps: 10 });
  await expect.poll(pixel).not.toBe(empty);
  await page.mouse.up();
});
