import { expect, type Locator, type Page, test } from '@playwright/test';
import { cameraSettled, cardNode, command, frame, getBoard, seedCanvas, uniqueBoardId } from '../helpers';
import { caption, showCursor } from './captions';

// The main server, signed in as the organisation admin (the demo project's default).
test.setTimeout(240_000);

/** Glides the cursor to the middle of a locator, pauses so the eye can follow, then presses it. */
async function glideClick(page: Page, target: Locator, button: 'left' | 'right' = 'left', fromLeft?: number) {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  const [x, y] = [fromLeft === undefined ? b.x + b.width / 2 : b.x + fromLeft, b.y + b.height / 2];
  await page.mouse.move(x, y, { steps: 30 });
  await page.waitForTimeout(600);
  await page.mouse.click(x, y, { button });
}

/** The middle of a line's path (the middle of its bounding box can be off a curve). */
async function lineMiddle(page: Page, edgeId: string) {
  const path = page.locator(`.react-flow__edge[data-id="${edgeId}"] path.react-flow__edge-interaction`);
  return path.evaluate((el) => {
    const p = el as unknown as SVGPathElement;
    const m = p.getPointAtLength(p.getTotalLength() / 2);
    const ctm = (p as unknown as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
    return { x: m.x * ctm.a + m.y * ctm.c + ctm.e, y: m.x * ctm.b + m.y * ctm.d + ctm.f };
  });
}

test('navigation walkthrough', async ({ page, request }) => {
  const canvasId = uniqueBoardId('demo-nav');
  const [a, b] = [`${canvasId}-orders`, `${canvasId}-billing`];
  await seedCanvas(request, canvasId, [a, b]);
  for (const [boardId, title] of [
    [a, 'Orders'],
    [b, 'Billing'],
  ] as const) {
    await command(request, boardId, { type: 'config.update', patch: { title } });
    for (const [id, x, status] of [
      ['c1', 40, 'in-progress'],
      ['c2', 320, 'blocked'],
    ] as const)
      await command(request, boardId, {
        type: 'card.create',
        card: {
          id,
          laneId: 'lane-1',
          title: `${title} ${id === 'c1' ? 'checkout' : 'refunds'}`,
          statusId: status,
          x,
          y: 60,
        },
      });
  }
  await command(request, a, { type: 'relation.add', relation: { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' } });

  await showCursor(page);
  await page.goto('/');
  await expect(page.getByTestId(`canvas-card-${canvasId}`)).toBeVisible();
  await page.mouse.move(720, 700, { steps: 15 });
  await caption(page, 'The Overview lists every canvas: name, boards and the last change', 3600);

  // 1. Open the canvas.
  await glideClick(page, page.getByTestId(`canvas-card-${canvasId}`));
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await cameraSettled(page);
  await caption(page, 'The breadcrumb shows where you are: Overview › canvas › board', 3600);

  // 2. + Board.
  await glideClick(page, page.getByTestId('new-board'));
  await page.getByLabel('Board name').pressSequentially('Shipping', { delay: 90 });
  await caption(page, '+ Board names a new board; the frame lands in the next free spot', 2600);
  await page.keyboard.press('Enter');
  await expect(frame(page, 'shipping')).toBeVisible();
  await page.waitForTimeout(1200);

  // 3. The decorator on the focused board.
  await page.getByRole('button', { name: 'Fit canvas', exact: true }).click();
  await cameraSettled(page);
  await glideClick(page, frame(page, b).locator('.board-frame-title'), 'left', 20);
  await page.getByRole('button', { name: 'Fit board', exact: true }).click();
  await cameraSettled(page);
  await expect(page.getByTestId('board-decorator')).toHaveAttribute('data-board', b);
  await caption(page, 'The focused board carries its own actions on its frame', 3600);

  // 4. Right-click a card: Set status.
  await page.goto(`/?board=${a}`);
  await cameraSettled(page);
  await expect(cardNode(page, a, 'c1')).toBeVisible();
  await glideClick(page, cardNode(page, a, 'c1').getByTestId('card-c1'), 'right');
  await caption(page, 'Right-click a card: its menu, no dialog', 3000);
  await page.getByRole('menuitem', { name: 'Set status', exact: true }).hover();
  await page.waitForTimeout(800);
  await page.getByRole('menuitem', { name: 'Done', exact: true }).click();
  await expect.poll(async () => (await getBoard(request, a)).cards.find((c) => c.id === 'c1')?.statusId).toBe('done');
  await caption(page, 'Set status: one click (⌘Z undoes it)', 3000);

  // 5. Right-click a line: Change type.
  // Lines draw only for the cards one looks at: point at c1 first, then glide onto its line.
  const c1 = (await cardNode(page, a, 'c1').boundingBox())!;
  await page.mouse.move(c1.x + 12, c1.y + 8, { steps: 20 });
  const at = await lineMiddle(page, `${a}/r1`);
  await page.mouse.move(at.x, at.y, { steps: 30 });
  await page.waitForTimeout(600);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Change type', exact: true }).hover();
  await caption(page, 'Right-click a line: change its type, reverse it or remove it', 3200);
  await page.getByRole('menuitem', { name: 'Needs', exact: true }).click();
  await expect
    .poll(async () => (await getBoard(request, a)).relations.find((r) => r.id === 'r1')?.typeId)
    .toBe('needs');
  await page.waitForTimeout(1500);

  // 6. Back to the Overview.
  await glideClick(page, page.getByTestId('breadcrumb-overview'));
  await expect(page.getByTestId('overview')).toBeVisible();
  await caption(page, 'The breadcrumb leads back to the Overview', 3000);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/navigation.webm');
});
