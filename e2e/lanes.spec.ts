import { expect, type Page, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0], seed?: (id: string) => Promise<void>) {
  const boardId = uniqueBoardId('lane');
  await seedBoard(request, boardId);
  await seed?.(boardId);
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('lane-lane-1')).toBeVisible();
  return boardId;
}

const centre = async (page: Page, selector: string) => {
  const b = await page.locator(selector).boundingBox();
  if (!b) throw new Error(`no box for ${selector}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('achieving the last value card collapses the lane and its cards disappear', async ({ page, request }) => {
  const boardId = await open(page, request, async (id) => {
    await command(request, id, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: 'v1', title: 'Ship it' } });
    await command(request, id, {
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-1', title: 'Work', x: 40, y: 40 },
    });
  });
  await expect(page.getByTestId('card-c1')).toBeVisible();
  const before = (await page.getByTestId('lane-lane-1').boundingBox())?.height ?? 0;
  await page.getByTestId('vc-v1').getByRole('button', { name: 'Mark achieved' }).click();
  await expect(page.getByTestId('card-c1')).toHaveCount(0);
  await expect
    .poll(async () => (await page.getByTestId('lane-lane-1').boundingBox())?.height ?? 999)
    .toBeLessThan(before / 2);
  await expect(page.getByTestId('vc-v1')).toContainText('✓ Org Admin');
  const board = await getBoard(request, boardId);
  expect(board.lanes[0]?.valueCards[0]?.achieved).not.toBeNull();
  // Undo achieved brings the lane and its cards back.
  await page.getByTestId('vc-v1').getByRole('button', { name: 'Undo achieved' }).click();
  await expect(page.getByTestId('card-c1')).toBeVisible();
});

test('a closed lane keeps every value card and its Undo achieved button reachable', async ({ page, request }) => {
  const boardId = await open(page, request, async (id) => {
    for (const [vid, title] of [
      ['v1', 'Ship the first thing'],
      ['v2', 'Ship the second thing'],
    ] as const) {
      await command(request, id, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: vid, title } });
    }
  });
  const lane1 = page.getByTestId('lane-lane-1');
  const lane2 = page.getByTestId('lane-lane-2');
  const openHeight = (await lane1.boundingBox())?.height ?? 0;
  await page.getByTestId('vc-v1').getByRole('button', { name: 'Mark achieved' }).click();
  await page.getByTestId('vc-v2').getByRole('button', { name: 'Mark achieved' }).click();
  // Wait out the 2.5 s closing hold (LANE_CLOSED_MS), then the lane collapses.
  await expect
    .poll(async () => (await lane1.boundingBox())?.height ?? 999, { timeout: 8000 })
    .toBeLessThan(openHeight / 2);
  const box1 = await lane1.boundingBox();
  const box2 = await lane2.boundingBox();
  if (!box1 || !box2) throw new Error('lanes not laid out');
  expect(box1.y + box1.height).toBeLessThanOrEqual(box2.y + 1);
  for (const vid of ['v1', 'v2']) {
    const row = page.getByTestId(`vc-${vid}`);
    await expect(row).toHaveCSS('background-color', 'rgb(220, 242, 224)');
    await expect(row).toHaveCSS('border-left-color', 'rgb(46, 139, 74)');
    const undo = page.getByTestId(`vc-${vid}`).getByRole('button', { name: 'Undo achieved' });
    await expect(undo).toBeVisible();
    const b = await undo.boundingBox();
    if (!b) throw new Error('no undo box');
    expect(b.y).toBeGreaterThanOrEqual(box1.y);
    expect(b.y + b.height).toBeLessThanOrEqual(box1.y + box1.height + 1);
  }
  await page.getByTestId('vc-v2').getByRole('button', { name: 'Undo achieved' }).click();
  await expect.poll(async () => (await lane1.boundingBox())?.height ?? 0).toBeGreaterThan(openHeight - 1);
  expect((await getBoard(request, boardId)).lanes[0]?.valueCards.map((v) => v.achieved === null)).toEqual([
    false,
    true,
  ]);
});

test('a long lane title and long value-card titles keep every Undo achieved inside the closed lane', async ({
  page,
  request,
}) => {
  const long = 'An extremely long title that would wrap over several lines if nothing truncated it at all';
  await open(page, request, async (id) => {
    await command(request, id, { type: 'lane.update', laneId: 'lane-1', patch: { title: long } });
    for (const vid of ['v1', 'v2']) {
      await command(request, id, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: vid, title: long } });
    }
  });
  const lane1 = page.getByTestId('lane-lane-1');
  for (const vid of ['v1', 'v2']) {
    await page.getByTestId(`vc-${vid}`).getByRole('button', { name: 'Mark achieved' }).click();
  }
  const openHeight = (await lane1.boundingBox())?.height ?? 0;
  await expect
    .poll(async () => (await lane1.boundingBox())?.height ?? 999, { timeout: 8000 })
    .toBeLessThan(openHeight / 2);
  const box = await lane1.boundingBox();
  if (!box) throw new Error('lane not laid out');
  // The tooltip keeps the full title (then the fold hint).
  await expect(page.getByTestId('lane-title').first()).toHaveAttribute('title', new RegExp(`^${long}\n`));
  for (const vid of ['v1', 'v2']) {
    const undo = page.getByRole('button', { name: `Undo achieved: ${long}` }).nth(vid === 'v1' ? 0 : 1);
    await expect(undo).toBeVisible();
    const b = await undo.boundingBox();
    if (!b) throw new Error('no undo box');
    expect(b.y).toBeGreaterThanOrEqual(box.y);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height + 1);
  }
});

test('achieved value cards in an open lane are green, KPI ones too', async ({ page, request }) => {
  await open(page, request, async (id) => {
    await command(request, id, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: 'v1', title: 'Plain' } });
    await command(request, id, {
      type: 'valueCard.add',
      laneId: 'lane-1',
      valueCard: { id: 'v2', title: 'Kpi', target: { current: 1, target: 5, unit: '' } },
    });
    await command(request, id, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: 'v3', title: 'Open' } });
  });
  await page.getByTestId('vc-v1').getByRole('button', { name: 'Mark achieved' }).click();
  await page.getByTestId('vc-v2').getByRole('button', { name: 'Mark achieved' }).click();
  for (const vid of ['v1', 'v2']) {
    const card = page.getByTestId(`vc-${vid}`);
    await expect(card).toHaveCSS('background-color', 'rgb(220, 242, 224)');
    await expect(card).toHaveCSS('border-left-color', 'rgb(46, 139, 74)');
  }
  await expect(page.getByTestId('vc-v2')).toHaveClass(/kpi/);
  await expect(page.getByTestId('vc-v3')).not.toHaveCSS('background-color', 'rgb(220, 242, 224)');
});

test('reordering lanes by drag persists', async ({ page, request }) => {
  const boardId = await open(page, request);
  const viewport = page.locator('.react-flow__viewport');
  const transformBefore = await viewport.evaluate((el) => (el as HTMLElement).style.transform);
  const from = await centre(page, '[data-testid="lane-lane-1"] [data-testid="lane-drag"]');
  const to = await centre(page, '[data-testid="lane-lane-2"]');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 60, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(async () => (await getBoard(request, boardId)).lanes.map((l) => l.id))
    .toEqual(['lane-2', 'lane-1']);
  // The drag moved the lane, not the pane.
  expect(await viewport.evaluate((el) => (el as HTMLElement).style.transform)).toBe(transformBefore);
});

test('dragging the bottom handle resizes a lane, never below 160', async ({ page, request }) => {
  const boardId = await open(page, request);
  const from = await centre(page, '[data-testid="lane-lane-1"] [data-testid="lane-resize"]');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 100, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await getBoard(request, boardId)).lanes[0]?.height).toBeGreaterThan(240);
  const laneBox = page.getByTestId('lane-lane-1');
  await expect.poll(async () => (await laneBox.boundingBox())?.height ?? 0).toBeGreaterThan(240 * 0.7 + 50);
  const handle = await centre(page, '[data-testid="lane-lane-1"] [data-testid="lane-resize"]');
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x, handle.y - 1000, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await getBoard(request, boardId)).lanes[0]?.height).toBe(160);
});

test('Tidy up arranges blocked cards first in a grid', async ({ page, request }) => {
  const boardId = await open(page, request, async (id) => {
    const cards = [
      { id: 'a', title: 'Alpha', statusId: 'in-progress', x: 600, y: 90 },
      { id: 'b', title: 'Bravo', statusId: 'blocked', x: 300, y: 10 },
      { id: 'c', title: 'Charlie', statusId: 'not-started', x: 900, y: 50 },
    ];
    for (const c of cards) await command(request, id, { type: 'card.create', card: { laneId: 'lane-1', ...c } });
  });
  await page.getByTestId('lane-lane-1').getByRole('button', { name: 'Tidy up' }).click();
  await expect
    .poll(async () => {
      const b = await getBoard(request, boardId);
      return ['b', 'a', 'c'].map((id) => {
        const c = b.cards.find((x) => x.id === id);
        return [c?.x, c?.y];
      });
    })
    .toEqual([
      [20, 20],
      [240, 20],
      [460, 20],
    ]);
});
