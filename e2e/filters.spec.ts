import { expect, type Page, test } from './fixtures';
import { bot, cardNode, command, getBoard, relationEdge, revealLines, seedBoard, uniqueBoardId } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('flt');
  await seedBoard(request, boardId);
  for (const [id, x] of [
    ['a', 120],
    ['b', 420],
    ['c', 720],
  ] as const) {
    await command(request, boardId, {
      type: 'card.create',
      card: { id, laneId: 'lane-1', title: `Card ${id}`, x, y: 100 },
    });
  }
  await command(request, boardId, { type: 'card.setStatus', cardId: 'c', statusId: 'done' });
  await command(request, boardId, {
    type: 'relation.add',
    relation: { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' },
  });
  await command(request, boardId, {
    type: 'relation.add',
    relation: { id: 'r2', typeId: 'needs', from: 'b', to: 'c' },
  });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-a')).toBeVisible();
  return boardId;
}

const openFilters = (page: Page) => page.getByRole('button', { name: /^Filters/ }).click();
const chip = (page: Page, name: RegExp | string) =>
  page
    .getByRole('group', { name: 'Filters', exact: true })
    .getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });

test('hide Done + show only blocks relations, then switch to dim', async ({ page, request }) => {
  const boardId = await open(page, request);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await openFilters(page);
  await chip(page, /Done/).click();
  await expect(page.getByTestId('card-c')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1); // r2 touches the hidden card
  await chip(page, 'Needs').click();
  await chip(page, 'Relates to').click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(relationEdge(page, boardId, 'r1')).toHaveCount(1);
  await chip(page, 'Dim').click();
  await expect(page.getByTestId('card-c')).toBeVisible();
  await expect(cardNode(page, boardId, 'c')).toHaveClass(/dimmed/);
  await expect(cardNode(page, boardId, 'a')).not.toHaveClass(/dimmed/);
});

test('changed-since marker appears on a card an agent changed after the last check-in', async ({ page, request }) => {
  const boardId = await open(page, request);
  await command(request, boardId, { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } });
  await command(request, boardId, { type: 'checkIn.end' });
  await expect(page.getByTestId('changed-b')).toHaveCount(0);
  await command(request, boardId, { type: 'card.update', cardId: 'b', patch: { title: 'Card b (agent)' } }, bot);
  await expect(page.getByTestId('changed-b')).toBeVisible();
  await expect(page.getByTestId('changed-a')).toHaveCount(0);
});

test('a view saved from the picker brings back its place and filter after a reload', async ({ page, request }) => {
  await open(page, request);
  await openFilters(page);
  await chip(page, /Done/).click();
  await expect(page.getByTestId('card-c')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Mid', exact: true })).toHaveClass(/active/); // the preset animates
  // Saved for myself, at the exact position, with the filter: one Enter.
  await page.getByTestId('views-button').click();
  const picker = page.getByTestId('view-picker');
  await expect(picker.getByLabel('Include filters')).toBeChecked();
  await picker.getByLabel('View name').fill('No done');
  await picker.getByLabel('View name').press('Enter');
  await expect(page.getByTestId('view-section-mine')).toContainText('No done');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  // Clear the filter and move away from Mid, then reload.
  await chip(page, /Done/).click();
  await expect(page.getByTestId('card-c')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toHaveClass(/active/);
  await page.reload();
  await expect(page.getByTestId('card-c')).toBeVisible();
  await page.getByTestId('views-button').click();
  await page.getByTestId('view-section-mine').getByText('No done', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Mid', exact: true })).toHaveClass(/active/);
  await expect(page.getByTestId('card-c')).toHaveCount(0);
  await openFilters(page);
  await expect(chip(page, /Done/)).toHaveAttribute('aria-pressed', 'false');
});

test('N with a priority filter active still opens the title editor on the new card', async ({ page, request }) => {
  const boardId = await open(page, request);
  await openFilters(page);
  await chip(page, 'P4').click();
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  const editor = page.locator('input.title-edit');
  await expect(editor).toBeFocused();
  await page.keyboard.type('Typed title');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getBoard(request, boardId)).cards.map((c) => c.title)).toContain('Typed title');
});

test('a selected card that the filter hides no longer dims the rest of the board', async ({ page, request }) => {
  const boardId = await open(page, request);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'd', laneId: 'lane-1', title: 'Card d', x: 1020, y: 100 },
  });
  await command(request, boardId, { type: 'card.setStatus', cardId: 'a', statusId: 'blocked' });
  await page.getByTestId('card-a').click();
  await expect(cardNode(page, boardId, 'd')).toHaveClass(/dimmed/);
  await openFilters(page);
  await chip(page, 'Blocked').click();
  await expect(page.getByTestId('card-a')).toHaveCount(0);
  await expect(cardNode(page, boardId, 'd')).not.toHaveClass(/dimmed/);
});

test('Backspace on a focused chip does not delete a selected relation that the filter hid', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await revealLines(page.getByTestId('card-a'));
  await relationEdge(page, boardId, 'r1').click({ force: true });
  await openFilters(page);
  await chip(page, 'Blocks').click();
  await expect(relationEdge(page, boardId, 'r1')).toHaveCount(0);
  await chip(page, 'Blocks').focus();
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(300);
  expect((await getBoard(request, boardId)).relations.map((r) => r.id)).toContain('r1');
});
