import type { Board } from '../src/shared/types';
import { expect, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

const cardX = (b: Board, id: string) => b.cards.find((c) => c.id === id)?.x;

test('columns: add, edit, resize with their cards, undo, and they persist', async ({ page, request }) => {
  const boardId = uniqueBoardId('columns');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a', laneId: 'lane-1', title: 'A', x: 40, y: 40 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-a')).toBeVisible();

  // A board without columns: no header row, "+ Column" in the toolbar. The first column takes the card along.
  await page.getByTestId('column-add').click();
  await expect.poll(async () => (await getBoard(request, boardId)).zones.length).toBe(1);
  const first = (await getBoard(request, boardId)).zones[0];
  if (!first) throw new Error('no first column');
  expect((await getBoard(request, boardId)).cards[0]?.zoneId).toBe(first.id);
  await page.getByTestId('column-add').click();
  await expect.poll(async () => (await getBoard(request, boardId)).zones.length).toBe(2);
  const second = (await getBoard(request, boardId)).zones[1];
  if (!second) throw new Error('no second column');
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'b', laneId: 'lane-1', zoneId: second.id, title: 'B', x: second.x + 40, y: 40 },
  });
  await expect(page.getByTestId('card-b')).toBeAttached();

  // Edit the first column in its popover: name, icon, tint.
  await page.getByRole('button', { name: `Column ${first.name}: edit` }).click();
  const editor = page.getByTestId('column-editor');
  await editor.getByRole('textbox', { name: 'Column name' }).fill('Team Payments');
  await editor.getByRole('textbox', { name: 'Column name' }).press('Enter');
  await editor.getByRole('button', { name: 'Icon Rocket' }).click();
  await editor.getByRole('button', { name: 'Teal' }).click();
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByTestId(`column-head-${first.id}`)).toContainText('Team Payments');
  await expect(page.getByTestId(`column-head-${first.id}`).locator('[data-icon="Rocket"]')).toBeVisible();
  await expect(page.getByTestId(`column-tint-${first.id}`)).toBeAttached();

  // Narrow the first column from its header edge: the second column and its card move along, exactly.
  const before = await getBoard(request, boardId);
  const handle = await page.getByTestId(`column-resize-${first.id}`).boundingBox();
  if (!handle) throw new Error('no resize handle');
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 150, y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await getBoard(request, boardId)).zones[0]?.width).toBeLessThan(first.width);
  const after = await getBoard(request, boardId);
  const shrink = (before.zones[0]?.width ?? 0) - (after.zones[0]?.width ?? 0);
  expect(after.zones[1]?.x).toBe((before.zones[1]?.x ?? 0) - shrink);
  expect(cardX(after, 'b')).toBe((cardX(before, 'b') ?? 0) - shrink);
  expect(cardX(after, 'a')).toBe(cardX(before, 'a'));

  // ⌘Z puts the column and its card back in one step.
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => cardX(await getBoard(request, boardId), 'b')).toBe(cardX(before, 'b'));

  // After a reload the board still shows the column as edited.
  await page.reload();
  await expect(page.getByTestId(`column-head-${first.id}`)).toContainText('Team Payments');
  await expect(page.getByTestId(`column-head-${first.id}`).locator('[data-icon="Rocket"]')).toBeVisible();

  // Any Lucide icon is a search away: it loads on demand, is stored by name and draws again after a reload.
  await page.getByRole('button', { name: 'Column Team Payments: edit' }).click();
  await editor.getByRole('searchbox', { name: 'Search icons' }).fill('store');
  await editor.getByRole('button', { name: 'Icon Store' }).click();
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => (await getBoard(request, boardId)).zones[0]?.icon).toBe('Store');
  await expect(page.getByTestId(`column-head-${first.id}`).locator('svg[data-icon="Store"]')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId(`column-head-${first.id}`).locator('svg[data-icon="Store"]')).toBeVisible();

  // Other packs come from the server: pick Tabler, search, and the header draws the served SVG.
  await page.getByRole('button', { name: 'Column Team Payments: edit' }).click();
  await editor.getByRole('combobox', { name: 'Icon pack' }).selectOption('tabler');
  await editor.getByRole('searchbox', { name: 'Search icons' }).fill('building store');
  const served = page.waitForResponse((r) => r.url().includes('/api/icons/tabler/building-store.svg'));
  await editor.getByRole('button', { name: 'Icon tabler:building-store', exact: true }).click();
  expect((await served).status()).toBe(200);
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => (await getBoard(request, boardId)).zones[0]?.icon).toBe('tabler:building-store');
  const badge = page.getByTestId(`column-head-${first.id}`).locator('[data-icon="tabler:building-store"]');
  await expect(badge).toBeVisible();
  expect(await badge.evaluate((el) => getComputedStyle(el).maskImage)).toContain('building-store.svg');
});

test('a board without columns has no header row, and + Column sits in the toolbar', async ({ page, request }) => {
  const boardId = uniqueBoardId('columns-none');
  await seedBoard(request, boardId);
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('column-add')).toBeVisible();
  await expect(page.locator('.column-head')).toHaveCount(0);
});
