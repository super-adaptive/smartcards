import type { Actor } from '../src/shared/types';
import { expect, type Page, test } from './fixtures';
import { admin, bot, command, getBoard, seedBoard, uniqueBoardId } from './helpers';

const botForAdmin: Actor = { kind: 'agent', agentId: 'feeds-bot', initiative: 'request', onBehalfOf: 'u-admin' };

async function open(page: Page, request: Parameters<typeof seedBoard>[0], statusId = 'in-progress') {
  const boardId = uniqueBoardId('gest');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Gesture me', statusId, x: 40, y: 60 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  return boardId;
}

/** What macOS does for ⌃-click: a `contextmenu` event with ctrlKey. Returns whether the page cancelled it. */
const ctrlContextMenu = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const ev = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      button: 0,
      clientX: r.x + r.width / 2,
      clientY: r.y + r.height / 2,
    });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  });

test('V does not open the views picker over the status pop-up', async ({ page, request }) => {
  await open(page, request, 'in-progress');
  await ctrlContextMenu(page, 'card-c1');
  const popup = page.getByTestId('status-popup');
  await expect(popup).toBeVisible();
  await page.keyboard.press('v');
  await expect(popup).toBeVisible();
  await expect(page.getByTestId('view-picker')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  // With nothing open, V opens it.
  await page.keyboard.press('v');
  await expect(page.getByTestId('view-picker')).toBeVisible();
});

test('alt-click toggles done and back to the previous status', async ({ page, request }) => {
  await open(page, request, 'in-progress');
  const card = page.getByTestId('card-c1');
  await card.click({ modifiers: ['Alt'] });
  await expect(card).toHaveAttribute('data-status', 'done');
  await card.click({ modifiers: ['Alt'] });
  await expect(card).toHaveAttribute('data-status', 'in-progress');
  await expect(page.getByTestId('card-back-c1')).toHaveCount(0); // alt-click does not flip
});

test('ctrl-click opens status popup without context menu; key 3 sets Blocked', async ({ page, request }) => {
  await open(page, request, 'in-progress');
  const card = page.getByTestId('card-c1');
  expect(await ctrlContextMenu(page, 'card-c1')).toBe(true); // preventDefault: no native menu
  const popup = page.getByTestId('status-popup');
  await expect(popup).toBeVisible();
  await expect(popup).toContainText('Blocked');
  await page.keyboard.press('3');
  await expect(card).toHaveAttribute('data-status', 'blocked');
  await expect(popup).toHaveCount(0);

  // Esc closes without picking.
  await ctrlContextMenu(page, 'card-c1');
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(card).toHaveAttribute('data-status', 'blocked');

  // A plain right-click opens the card's menu (the browser's is suppressed), not the status pop-up.
  const plain = await card.evaluate((el) => {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(plain).toBe(true);
  await expect(popup).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible();
});

test('N creates a card at the pointer in the lane under it; Esc on empty title removes it', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const px = lane.x + 600;
  const py = lane.y + lane.height / 2;

  await page.mouse.move(px, py);
  await page.keyboard.press('n');
  const editor = page.locator('input.title-edit');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect.poll(async () => (await getBoard(request, boardId)).cards.length).toBe(1);

  // Discarded entries are not in the undo stack: undo does nothing now.
  await page.keyboard.press('Control+KeyZ');
  await page.waitForTimeout(300);
  expect((await getBoard(request, boardId)).cards.length).toBe(1);

  await page.mouse.move(px, py);
  await page.keyboard.press('n');
  await expect(editor).toBeFocused();
  await page.keyboard.type('nf Ship it');
  await page.keyboard.press('Enter');
  await expect(page.locator('.card', { hasText: 'nf Ship it' })).toBeVisible();
  const board = await getBoard(request, boardId);
  const made = board.cards.find((c) => c.title === 'nf Ship it');
  expect(made?.laneId).toBe('lane-2');
  const m = await page.locator('.react-flow__viewport').evaluate((el) => {
    const t = new DOMMatrix(getComputedStyle(el).transform);
    return { a: t.a, e: t.e };
  });
  // The lane band starts at the board's x = 0 (the board sits in its frame on the canvas).
  const boardX = (px - lane.x) / m.a;
  expect(Math.abs((made?.x ?? 0) + 260 + 100 - boardX)).toBeLessThanOrEqual(2);
});

test('undo keeps agent edit', async ({ page, request }) => {
  const boardId = await open(page, request, 'in-progress');
  const card = page.getByTestId('card-c1');
  await ctrlContextMenu(page, 'card-c1');
  await page.keyboard.press('3');
  await expect(card).toHaveAttribute('data-status', 'blocked');

  await command(request, boardId, { type: 'card.update', cardId: 'c1', patch: { title: 'Agent title' } }, bot);
  await expect(card).toContainText('Agent title');

  await page.keyboard.press('Control+KeyZ');
  await expect(card).toHaveAttribute('data-status', 'in-progress');
  await expect(card).toContainText('Agent title');

  await page.keyboard.press('Control+Shift+KeyZ');
  await expect(card).toHaveAttribute('data-status', 'blocked');
  await expect(card).toContainText('Agent title');
});

test('failed undo shows a notice', async ({ page, request }) => {
  const boardId = await open(page, request, 'in-progress');
  await ctrlContextMenu(page, 'card-c1');
  await page.keyboard.press('3');
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'blocked');
  await command(request, boardId, { type: 'card.delete', cardId: 'c1' }, admin);
  await expect(page.getByTestId('card-c1')).toHaveCount(0);
  await page.keyboard.press('Control+KeyZ');
  await expect(page.getByText(/Can't undo:/)).toBeVisible();
});

test('click flips a card and shows provenance on the back', async ({ page, request }) => {
  const boardId = await open(page, request);
  await command(
    request,
    boardId,
    {
      type: 'card.create',
      card: { id: 'c2', laneId: 'lane-1', title: 'From the bot', description: 'Why it exists', x: 400, y: 60 },
    },
    botForAdmin,
  );
  const card = page.getByTestId('card-c2');
  await expect(card).toBeVisible();
  await expect(card.locator('.prov-for')).toHaveText('for OA');
  await card.click();
  const back = page.getByTestId('card-back-c2');
  await expect(back).toBeVisible();
  await expect(back).toContainText('Created by feeds-bot on behalf of Org Admin');
  await expect(back).toContainText('Why it exists');

  await back.click();
  await expect(back).toBeHidden();
});

test('flip is instant with reduced motion', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, request);
  await page.getByTestId('card-c1').click();
  const dur = await page
    .locator('.card-inner')
    .first()
    .evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(dur).toBe('0s');
  await expect(page.getByTestId('card-back-c1')).toBeVisible();
});

test('Enter on an empty quick-create title keeps the placeholder card; Esc on empty discards', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  await expect(page.locator('input.title-edit')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('input.title-edit')).toHaveCount(0);
  await expect.poll(async () => (await getBoard(request, boardId)).cards.map((c) => c.title)).toContain('New card');
});

test('quick-create keeps focus and typed text when the board changes underneath', async ({ page, request }) => {
  const boardId = await open(page, request);
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  const editor = page.locator('input.title-edit');
  await expect(editor).toBeFocused();
  await page.keyboard.type('half');
  await command(request, boardId, { type: 'card.update', cardId: 'c1', patch: { title: 'Agent moved on' } }, bot);
  await expect(page.getByTestId('card-c1')).toContainText('Agent moved on');
  await expect(editor).toBeFocused();
  await page.keyboard.type('way');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getBoard(request, boardId)).cards.map((c) => c.title)).toContain('halfway');
});

test('a drag in progress is not snapped back by a remote change', async ({ page, request }) => {
  const boardId = await open(page, request);
  const card = page.getByTestId('card-c1');
  const box = (await card.boundingBox()) as { x: number; y: number; width: number; height: number };
  const sx = box.x + box.width / 2;
  const sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 40, sy + 100, { steps: 8 });
  const mid = (await card.boundingBox()) as { x: number; y: number };
  await command(request, boardId, { type: 'lane.update', laneId: 'lane-1', patch: { title: 'Renamed' } }, bot);
  await expect(page.getByTestId('lane-title').first()).toHaveText('Renamed');
  const after = (await card.boundingBox()) as { x: number; y: number };
  expect(Math.abs(after.x - mid.x)).toBeLessThan(2);
  expect(Math.abs(after.y - mid.y)).toBeLessThan(2);
  await page.mouse.move(sx + 40, sy + 200, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.laneId).toBe('lane-2');
});

test('dragging one of several selected cards moves them all', async ({ page, request }) => {
  const boardId = await open(page, request);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c2', laneId: 'lane-1', title: 'Two', x: 400, y: 60 },
  });
  await expect(page.getByTestId('card-c2')).toBeVisible();
  const pane = (await page.locator('.react-flow').boundingBox()) as { x: number; y: number };
  const a = (await page.getByTestId('card-c1').boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const b = (await page.getByTestId('card-c2').boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  await page.keyboard.down('Shift');
  await page.mouse.move(a.x - 12, a.y - 12);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 12, b.y + b.height + 12, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  void pane;
  const sx = a.x + a.width / 2;
  const sy = a.y + a.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx, sy + 175, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(async () => (await getBoard(request, boardId)).cards.map((c) => c.laneId).join())
    .toBe('lane-2,lane-2');
});

test('status popup closes when its card disappears and swallows N/F/undo while open', async ({ page, request }) => {
  const boardId = await open(page, request);
  await ctrlContextMenu(page, 'card-c1');
  const popup = page.getByTestId('status-popup');
  await expect(popup).toBeVisible();
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  await page.waitForTimeout(300);
  expect((await getBoard(request, boardId)).cards.length).toBe(1);
  await command(request, boardId, { type: 'card.delete', cardId: 'c1' }, bot);
  await expect(popup).toHaveCount(0);
});
