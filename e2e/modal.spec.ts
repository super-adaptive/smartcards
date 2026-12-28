import { expect, type Page, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId, viewport } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('modal');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: {
      id: 'c1',
      laneId: 'lane-1',
      title: 'Edit me',
      description: 'Some text '.repeat(40),
      statusId: 'in-progress',
      x: 40,
      y: 60,
    },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  return boardId;
}

test('cmd-click opens a large modal without flipping; editing the title updates the card', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('card-back-c1')).toHaveCount(0);
  const vp = page.viewportSize() as { width: number; height: number };
  const box = (await modal.boundingBox()) as { width: number; height: number };
  // Large but filled: min(1100px, 90vw) wide, as tall as its content up to 85vh.
  expect(box.width).toBeCloseTo(Math.min(1100, vp.width * 0.9), 0);
  expect(box.height).toBeLessThanOrEqual(vp.height * 0.85 + 1);
  expect(box.height).toBeGreaterThanOrEqual(300);
  await expect(modal.getByLabel('Title')).toBeFocused();
  await page.screenshot({ path: 'test-results/modal-open.png' });

  await modal.getByLabel('Title').fill('Renamed in modal');
  await modal.getByLabel('Title').press('Enter');
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.title).toBe('Renamed in modal');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('card-c1')).toContainText('Renamed in modal');
});

test('Esc and the backdrop close the modal; N does nothing while it is open', async ({ page, request }) => {
  const boardId = await open(page, request);
  const modal = page.getByRole('dialog');
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await expect(modal).toBeVisible();
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  await modal.getByRole('button', { name: 'Close' }).focus();
  await page.keyboard.press('n');
  expect((await getBoard(request, boardId)).cards).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);

  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await expect(modal).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(modal).toHaveCount(0);
});

test('the modal closes when the card is deleted underneath it, and Tab stays inside', async ({ page, request }) => {
  const boardId = await open(page, request);
  const modal = page.getByRole('dialog');
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await expect(modal).toBeVisible();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  await command(request, boardId, { type: 'card.delete', cardId: 'c1' });
  await expect(modal).toHaveCount(0);
});

test('a flipped back has no scrollbar and no form controls', async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId('card-c1').click();
  const back = page.getByTestId('card-back-c1');
  await expect(back).toBeVisible();
  await expect(back.locator('input, select, textarea, button, a')).toHaveCount(0);
  const m = await back.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    inner:
      Math.max(...[...el.querySelectorAll('*')].map((n) => n.getBoundingClientRect().bottom)) -
      el.getBoundingClientRect().top,
    box: el.getBoundingClientRect().height,
  }));
  expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight);
  expect(m.inner).toBeLessThanOrEqual(m.box + 1);
  await page.waitForTimeout(500); // flip animation, for the screenshot only
  await page.screenshot({ path: 'test-results/back-fitted.png' });
});

test('wheel over the open modal does not move the board; page zoom is blocked', async ({ page, request }) => {
  await open(page, request);
  const before = await viewport(page);
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  const box = (await modal.boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 200);
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 200);
  await page.keyboard.up('Shift');
  await page.mouse.wheel(200, 0);
  const prevented = await page.evaluate(() => {
    const ev = new WheelEvent('wheel', { ctrlKey: true, deltaY: -50, bubbles: true, cancelable: true });
    document.querySelector('.modal')?.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(prevented).toBe(false); // over the modal the browser handles it
  expect(await viewport(page)).toEqual(before);
});

test('ctrl/cmd+wheel over the canvas is defaultPrevented so the page never zooms', async ({ page, request }) => {
  await open(page, request);
  const result = await page.evaluate(() => {
    const pane = document.querySelector('.react-flow__pane') as HTMLElement;
    return [{ ctrlKey: true }, { metaKey: true }].map((mod) => {
      const ev = new WheelEvent('wheel', { ...mod, deltaY: -10, bubbles: true, cancelable: true });
      pane.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
  });
  expect(result).toEqual([true, true]);
});

test('shift-zoom keys are inert while the modal is open, and focus returns to the canvas on close', async ({
  page,
  request,
}) => {
  await open(page, request);
  const before = await viewport(page);
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Digit3', key: '#', shiftKey: true, bubbles: true, cancelable: true }),
    );
  });
  await page.waitForTimeout(500); // negative check: give a (wrongly) triggered zoom time to start
  expect((await viewport(page)).zoom).toBeCloseTo(before.zoom, 5);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
});

test('Esc closes the modal from inside the title, the description and a select, committing the edit', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  const modal = page.getByRole('dialog');
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await expect(modal.getByLabel('Title')).toBeFocused();
  await page.keyboard.type(' now');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.title).toBe('Edit me now');

  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await modal.getByLabel('Description').click();
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.description.includes('!')).toBe(true);

  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await modal.getByLabel('Priority').focus();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});

test.describe('at page zoom 130%', () => {
  // Chrome page zoom on a retina screen: a smaller CSS viewport and devicePixelRatio 2 × 1.3.
  test.use({ viewport: { width: 1108, height: 640 }, deviceScaleFactor: 2.6 });

  test('a click on the backdrop margin closes; a drag that starts inside the dialog does not', async ({
    page,
    request,
  }) => {
    await open(page, request);
    const modal = page.getByRole('dialog');
    await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
    await expect(modal).toBeVisible();
    const box = (await modal.boundingBox()) as { x: number; y: number; width: number; height: number };
    // Text-selection drag from inside the dialog to the backdrop: stays open.
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 20, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(modal).toBeVisible();
    // The narrow margin left of the dialog.
    await page.mouse.click(box.x / 2, box.y + box.height / 2);
    await expect(modal).toHaveCount(0);

    await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
    await expect(modal).toBeVisible();
    await modal.getByLabel('Title').focus();
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  });
});

test('Esc with the status pop-up open closes the pop-up first, even from the title; the next Esc closes the modal', async ({
  page,
  request,
}) => {
  await open(page, request);
  const modal = page.getByRole('dialog');
  const popup = page.getByTestId('status-popup');
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await modal.getByRole('button', { name: /^Status:/ }).click();
  await expect(popup).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(modal.getByLabel('Title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(modal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});

test('a board status pop-up left open behind the modal never blocks its Esc', async ({ page, request }) => {
  await open(page, request);
  const modal = page.getByRole('dialog');
  await page.getByTestId('card-c1').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
    el.dispatchEvent(new MouseEvent('contextmenu', { ...at, ctrlKey: true }));
  });
  await expect(page.getByTestId('status-popup')).toBeVisible();
  // A click event without a pointerdown, so the board pop-up stays mounted behind the modal.
  await page.getByTestId('card-c1').evaluate((el) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, clientX: r.x + 5, clientY: r.y + 5 }),
    );
  });
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel('Title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});

test('a drag that starts on the backdrop and ends inside the dialog does not close it', async ({ page, request }) => {
  await open(page, request);
  const modal = page.getByRole('dialog');
  await page.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  const box = (await modal.boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.mouse.move(box.x / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(modal).toBeVisible();
  await page.mouse.click(box.x / 2, box.y + box.height / 2);
  await expect(modal).toHaveCount(0);
});
