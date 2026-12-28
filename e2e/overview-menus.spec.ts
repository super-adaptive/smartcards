// Phase 4 (navigation): the Overview, the breadcrumb, + Board, "New board here" at the pointer, the board decorator,
// and the viewer's chain highlight. Right-click menus themselves are in menus.spec.ts, the policy case in
// board-access.spec.ts. Ann (a member), Hannah (a viewer) and the admin sign in from e2e/auth.ts.

import { authHeaders, storageStateFor } from './auth';
import { type Browser, expect, type Page, test } from './fixtures';
import {
  API,
  cameraSettled,
  cardNode,
  command,
  frame,
  getBoard,
  getCanvas,
  screenToCanvas,
  seedCanvas,
  uniqueBoardId,
  viewport,
} from './helpers';

async function as(browser: Browser, role: 'ann' | 'viewer' | 'admin') {
  return (await browser.newContext({ storageState: storageStateFor(role) })).newPage();
}

async function open(page: Page, canvasId: string) {
  await page.goto(`/?canvas=${canvasId}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await cameraSettled(page);
}

test('the Overview lists a canvas and opens it; the breadcrumb leads back', async ({ page, request }) => {
  const canvasId = uniqueBoardId('nav-overview');
  await seedCanvas(request, canvasId, [`${canvasId}-a`]);
  await page.goto('/');
  const card = page.getByTestId(`canvas-card-${canvasId}`);
  await expect(card).toContainText('1 board');
  await card.click();
  await expect(page).toHaveURL(new RegExp(`canvas=${canvasId}`));
  await expect(page.getByTestId('breadcrumb-canvas')).toHaveText(canvasId);
  await page.getByTestId('breadcrumb-overview').click();
  await expect(page.getByTestId('overview')).toBeVisible();
  await expect(page).not.toHaveURL(/canvas=/);
});

test('the Users tab is the organisation admin only', async ({ page, browser }) => {
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Users' })).toBeVisible();
  const ann = await as(browser, 'ann');
  await ann.goto('/');
  await expect(ann.getByTestId('overview')).toBeVisible();
  await expect(ann.getByRole('tab', { name: 'Canvases' })).toBeVisible();
  await expect(ann.getByRole('tab', { name: 'Users' })).toHaveCount(0);
  await ann.goto('/?tab=users');
  await expect(ann.getByTestId('overview')).toBeVisible();
  await expect(ann.getByRole('tab', { name: 'Users' })).toHaveCount(0);
  await ann.context().close();
});

test('+ Board makes a board the member administers', async ({ browser, request }) => {
  const canvasId = uniqueBoardId('nav-newboard');
  await seedCanvas(request, canvasId, [`${canvasId}-a`]);
  // A name of this run only, so a rerun or a parallel run never meets a board left by another.
  const name = `Anns ${canvasId}`;
  const boardId = `anns-${canvasId}`;
  const ann = await as(browser, 'ann');
  try {
    await open(ann, canvasId);
    await ann.getByTestId('new-board').click();
    await ann.getByLabel('Board name').fill(name);
    await ann.keyboard.press('Enter');
    await expect(frame(ann, boardId)).toBeVisible();
    const board = await getBoard(request, boardId).catch(() => null);
    const access = (await fetch(`${API}/api/boards/${boardId}`, { headers: authHeaders('admin') }).then((r) =>
      r.json(),
    )) as { access?: { admins: string[] } };
    expect(board).not.toBeNull();
    expect(access.access?.admins).toContain('u-ann');
  } finally {
    await ann.context().close();
    await fetch(`${API}/api/boards/${boardId}`, { method: 'DELETE', headers: authHeaders('admin') });
  }
});

test('+ Board during a check-in walk makes the board but leaves the camera where the walk has it', async ({
  page,
  request,
}) => {
  const canvasId = uniqueBoardId('nav-walkboard');
  await seedCanvas(request, canvasId, [`${canvasId}-a`]);
  const boardId = `walked-${canvasId}`;
  try {
    await open(page, canvasId);
    await page.getByRole('button', { name: '▶ Start check-in' }).click();
    await page.getByRole('button', { name: '24 h' }).click();
    await expect(page.getByTestId('checkin-bar')).toBeVisible();
    await cameraSettled(page);
    const before = await viewport(page);
    await page.getByTestId('new-board').click();
    await page.getByLabel('Board name').fill(`Walked ${canvasId}`);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await getCanvas(request, canvasId)).placements[boardId]).toBeDefined();
    await page.waitForTimeout(800); // longer than the jump's animation
    expect(await viewport(page)).toEqual(before);
    await expect(page.getByTestId('checkin-bar')).toBeVisible();
  } finally {
    await fetch(`${API}/api/boards/${boardId}`, { method: 'DELETE', headers: authHeaders('admin') });
  }
});

test('New board here puts the frame at the pointer', async ({ page, request }) => {
  const canvasId = uniqueBoardId('nav-at');
  await seedCanvas(request, canvasId, [`${canvasId}-a`]);
  await open(page, canvasId);
  const pane = await page.locator('.react-flow__pane').boundingBox();
  if (!pane) throw new Error('no pane');
  const at = { x: pane.x + pane.width - 20, y: pane.y + pane.height / 2 };
  const flow = await screenToCanvas(page, at);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'New board here', exact: true }).click();
  await page.getByLabel('Board name').fill('At pointer');
  await page.keyboard.press('Enter');
  await expect(frame(page, 'at-pointer')).toBeVisible();
  const placement = (await getCanvas(request, canvasId)).placements['at-pointer'] as { x: number; y: number };
  expect(Math.abs(placement.x - flow.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(placement.y - flow.y)).toBeLessThanOrEqual(1);
});

test('the decorator follows the focused board and is hidden at Far', async ({ page, request }) => {
  const canvasId = uniqueBoardId('nav-deco');
  const [a, b] = [`${canvasId}-a`, `${canvasId}-b`];
  await seedCanvas(request, canvasId, [a, b]);
  await open(page, canvasId);
  const deco = page.getByTestId('board-decorator');
  // The first board starts focused; its decorator sits above its frame, clear of the other titles.
  await expect(deco).toHaveAttribute('data-board', a);
  await expect(deco).toBeVisible();
  await frame(page, b).locator('.board-frame-title').click();
  await expect(deco).toHaveAttribute('data-board', b);
  await frame(page, a).locator('.lane-header').first().click();
  await expect(deco).toHaveAttribute('data-board', a);
  await expect(deco).toHaveCount(1);
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await expect(deco).toBeHidden();
});

test.describe('as a viewer', () => {
  test.use({ storageState: storageStateFor('viewer') });
  test("a viewer's Highlight chain dims the cards outside the chain", async ({ page, request }) => {
    const canvasId = uniqueBoardId('nav-chain');
    const boardId = `${canvasId}-a`;
    await seedCanvas(request, canvasId, [boardId]);
    for (const [id, x] of [
      ['c1', 40],
      ['c2', 320],
      ['c3', 600],
    ] as const)
      await command(request, boardId, {
        type: 'card.create',
        card: { id, laneId: 'lane-1', title: `Card ${id}`, statusId: 'in-progress', x, y: 60 },
      });
    await command(request, boardId, {
      type: 'relation.add',
      relation: { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
    });
    await open(page, canvasId);
    await expect(cardNode(page, boardId, 'c3')).toBeVisible();
    await expect(cardNode(page, boardId, 'c3')).not.toHaveClass(/dimmed/);
    await cardNode(page, boardId, 'c1').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Highlight chain', exact: true }).click();
    await expect(cardNode(page, boardId, 'c3')).toHaveClass(/dimmed/);
    await expect(cardNode(page, boardId, 'c2')).not.toHaveClass(/dimmed/);
    await expect(cardNode(page, boardId, 'c1')).not.toHaveClass(/dimmed/);
  });
});
