import { expect, type Page, test } from './fixtures';
import { API, command, seedBoard, uniqueBoardId, viewport } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('legend');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Legend me', statusId: 'in-progress', x: 40, y: 60 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
}

const legend = (page: Page) => page.getByTestId('shortcut-legend');

test('the ? button opens the legend, the board stays usable, Esc closes it', async ({ page, request }) => {
  await open(page, request);
  await expect(legend(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click();
  await expect(legend(page)).toBeVisible();
  await expect(legend(page)).toContainText('During a meeting');

  // Not modal: the board still pans and takes meeting gestures.
  const before = await viewport(page);
  const pane = page.locator('.react-flow__pane');
  await pane.hover({ position: { x: 700, y: 150 } });
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await viewport(page)).y).not.toBe(before.y);
  const card = page.getByTestId('card-c1');
  await card.click({ modifiers: ['Alt'] });
  await expect(card).toHaveAttribute('data-status', 'done');
  await expect(legend(page)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(legend(page)).toHaveCount(0);

  await page.keyboard.press('?');
  await expect(legend(page)).toBeVisible();
  await page.keyboard.press('?');
  await expect(legend(page)).toHaveCount(0);
});

test('? typed into a field does not open the legend', async ({ page, request }) => {
  await open(page, request);
  await page.keyboard.press('v'); // the view picker takes the focus in its search field
  const search = page.getByPlaceholder('Search views');
  await expect(search).toBeFocused();
  await search.press('?');
  await expect(search).toHaveValue('?');
  await expect(legend(page)).toHaveCount(0);
});

test('the ? button is on screen while the canvas has no focused board', async ({ page, request }) => {
  const boardId = uniqueBoardId('legend');
  await seedBoard(request, boardId);
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByRole('button', { name: 'Keyboard shortcuts' })).toBeVisible();
  // It is there with no focused board at all: an empty canvas has none.
  const canvasId = uniqueBoardId('legend-empty');
  await request.post(`${API}/api/canvases`, { data: { id: canvasId, name: canvasId } });
  await page.goto(`/?canvas=${canvasId}`);
  await expect(page.getByRole('button', { name: 'Keyboard shortcuts' })).toBeVisible();
  await expect(page.getByTestId('card-c1')).toHaveCount(0);
});

test('Esc closes the legend first and leaves the selected card selected', async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId('card-c1').click();
  const selected = page.locator('.react-flow__node.selected');
  await expect(selected).toHaveCount(1);
  await page.getByRole('button', { name: 'Keyboard shortcuts' }).click();
  await expect(legend(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(legend(page)).toHaveCount(0);
  await expect(selected).toHaveCount(1);
  await page.keyboard.press('Escape'); // the next Esc is the board's own again
  await expect(selected).toHaveCount(0);
});

test('the legend sits by its button, clear of the zoom controls and the roll-up chip, and the button joins the control column', async ({
  page,
  request,
}) => {
  await open(page, request);
  const button = page.getByRole('button', { name: 'Keyboard shortcuts' });
  await button.click();
  await expect(legend(page)).toBeVisible();
  const box = async (loc: ReturnType<Page['locator']>) => {
    const b = await loc.boundingBox();
    if (!b) throw new Error('not on screen');
    return { l: b.x, t: b.y, r: b.x + b.width, b: b.y + b.height, w: b.width, h: b.height };
  };
  const intersects = (a: Awaited<ReturnType<typeof box>>, c: Awaited<ReturnType<typeof box>>) =>
    a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b;
  const help = await box(button);
  const panel = await box(legend(page));
  const controls = await box(page.locator('.react-flow__controls:not(.shortcut-legend-button)'));
  const zoomBar = await box(page.locator('.creation-toolbar'));

  // The button is a control-column button: the same left edge and width, a small gap above the zoom buttons.
  const zoomIn = await box(page.locator('.react-flow__controls:not(.shortcut-legend-button) button').first());
  expect(help.l).toBeCloseTo(zoomIn.l, 0);
  expect(help.w).toBeCloseTo(zoomIn.w, 0);
  expect(controls.t - help.b).toBeGreaterThanOrEqual(4);
  expect(controls.t - help.b).toBeLessThanOrEqual(12);

  // The panel is anchored to the button: just right of the column, its bottom level with the button's.
  expect(panel.l - help.r).toBeGreaterThanOrEqual(0);
  expect(panel.l - help.r).toBeLessThanOrEqual(12);
  expect(Math.abs(panel.b - help.b)).toBeLessThanOrEqual(2);
  for (const other of [help, controls, zoomBar]) expect(intersects(panel, other)).toBe(false);

  // The roll-up chip (bottom left, 64px from the edge, 14px up) is clear of it too: put one there as the real CSS draws it.
  await page.evaluate(() => {
    const chip = document.createElement('div');
    chip.className = 'react-flow__panel bottom left rollup-level-panel';
    chip.id = 'fake-chip';
    chip.innerHTML = '<div class="rollup-level">Departments</div>';
    document.querySelector('.react-flow')?.append(chip);
  });
  const chip = await box(page.locator('#fake-chip'));
  expect(intersects(panel, chip)).toBe(false);
});
