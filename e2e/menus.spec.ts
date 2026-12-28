// Right-click menus on the canvas background, a board's frame, an area's title and a lane's header.
// Each test seeds its own canvas; the pages act as the org admin.

import { storageStateFor } from './auth';
import { type APIRequestContext, expect, type Page, test } from './fixtures';
import {
  area,
  areaTitle,
  cameraSettled,
  canvasCommand,
  cardNode,
  command,
  frame,
  getBoard,
  getCanvas,
  relationEdge,
  revealLines,
  seedArea,
  seedCanvas,
  uniqueBoardId,
} from './helpers';

async function open(page: Page, canvasId: string) {
  await page.goto(`/?canvas=${canvasId}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await cameraSettled(page);
}

const entry = (page: Page, label: string) => page.getByRole('menuitem', { name: label, exact: true });

test('the canvas menu makes a board at the pointer', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-canvas');
  await seedCanvas(request, canvasId, [`${canvasId}-a`]);
  await open(page, canvasId);
  const pane = await page.locator('.react-flow__pane').boundingBox();
  if (!pane) throw new Error('no pane');
  // Beside the one board (the open view keeps a margin around it), clear of the controls and the minimap.
  await page.mouse.click(pane.x + pane.width - 20, pane.y + pane.height / 2, { button: 'right' });
  await expect(entry(page, 'New board here')).toBeVisible();
  await expect(entry(page, 'Fit canvas')).toBeVisible();
  await entry(page, 'New board here').click();
  await page.getByLabel('Board name').fill('Menu made');
  await page.keyboard.press('Enter');
  await expect(frame(page, 'menu-made')).toBeVisible();
  const placement = (await getCanvas(request, canvasId)).placements['menu-made'];
  expect(placement).toBeDefined();
});

test('the frame menu renames a board in place and moves it to the unplaced row', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-frame');
  const boardId = `${canvasId}-a`;
  await seedCanvas(request, canvasId, [boardId]);
  await open(page, canvasId);
  await frame(page, boardId).locator('.board-frame-title').click({ button: 'right' });
  await expect(entry(page, '+ Lane')).toBeVisible();
  await expect(entry(page, 'Access…')).toBeVisible();
  await entry(page, 'Rename').click();
  const input = page.getByTestId(`board-frame-rename-${boardId}`);
  await expect(input).toBeFocused();
  const original = (await getBoard(request, boardId)).title;
  await input.fill('Renamed by menu');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getBoard(request, boardId)).title).toBe('Renamed by menu');
  // Esc cancels.
  await frame(page, boardId).locator('.board-frame-title').click({ button: 'right' });
  await entry(page, 'Rename').click();
  await page.getByTestId(`board-frame-rename-${boardId}`).fill('Nope');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`board-frame-rename-${boardId}`)).toHaveCount(0);
  expect((await getBoard(request, boardId)).title).toBe('Renamed by menu');
  // ⌘Z puts the old name back: the rename is one undo step.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await getBoard(request, boardId)).title).toBe(original);
  // Access… opens Board settings on its access section.
  await frame(page, boardId).locator('.board-frame-title').click({ button: 'right' });
  await entry(page, 'Access…').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  // + Lane adds a lane.
  const before = (await getBoard(request, boardId)).lanes.length;
  await frame(page, boardId).locator('.board-frame-title').click({ button: 'right' });
  await entry(page, '+ Lane').click();
  await expect.poll(async () => (await getBoard(request, boardId)).lanes.length).toBe(before + 1);
  // Move to unplaced row.
  await frame(page, boardId).locator('.board-frame-title').click({ button: 'right' });
  await entry(page, 'Move to unplaced row').click();
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[boardId]).toBeUndefined();
});

test('the area menu edits, fits and removes an area', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-area');
  const boardId = `${canvasId}-a`;
  await seedCanvas(request, canvasId, [boardId]);
  await seedArea(request, canvasId, { id: 'zone', title: 'Zone' }, [boardId]);
  await open(page, canvasId);
  await areaTitle(page, 'zone').click({ button: 'right' });
  await expect(entry(page, 'Fit area')).toBeVisible();
  await entry(page, 'Edit…').click();
  await expect(page.getByTestId('area-editor')).toBeVisible();
  await page.keyboard.press('Escape');
  await areaTitle(page, 'zone').click({ button: 'right' });
  await entry(page, 'Fit area').click();
  await cameraSettled(page);
  await expect(area(page, 'zone')).toBeVisible();
  await areaTitle(page, 'zone').click({ button: 'right' });
  await entry(page, 'Remove').click();
  await expect.poll(async () => (await getCanvas(request, canvasId)).areas.length).toBe(0);
});

test('the lane menu renames a lane, adds a card and removes an empty lane', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-lane');
  const boardId = `${canvasId}-a`;
  await seedCanvas(request, canvasId, [boardId]);
  await open(page, canvasId);
  const header = page.locator('.lane-header').first();
  await header.click({ button: 'right' });
  await entry(page, 'Rename').click();
  await page.getByLabel('Lane title').fill('Renamed lane');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getBoard(request, boardId)).lanes[0]?.title).toBe('Renamed lane');
  await header.click({ button: 'right' });
  await entry(page, 'New card here').click();
  await expect.poll(async () => (await getBoard(request, boardId)).cards.length).toBeGreaterThan(0);
  // The card lands in the lane under the pointer; read which one, rather than assume the first.
  const cardLane = (await getBoard(request, boardId)).cards[0]?.laneId;
  const lanes = (await getBoard(request, boardId)).lanes.map((l) => l.id);
  const [busy, empty] = [lanes.indexOf(cardLane ?? ''), lanes.findIndex((id) => id !== cardLane)];
  expect(busy).toBeGreaterThanOrEqual(0);
  // The menu is built when it opens, from the cards this browser holds: wait until the new card is drawn here, or the
  // occupied lane can still look empty and offer "Remove lane".
  await expect(page.locator(`.react-flow__node[data-id^="${boardId}/"]`)).toHaveCount(1);
  // A new card opens its title for typing, and Esc there throws an untitled card away, or not, depending on whether the
  // input has taken focus yet: name it with Enter so the card is kept either way.
  await page.getByLabel('Card title').fill('Kept card');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.title).toBe('Kept card');
  // The lane with the card can't be removed; the empty one can.
  await page.locator('.lane-header').nth(busy).click({ button: 'right' });
  await expect(entry(page, 'Rename')).toBeVisible();
  await expect(entry(page, 'Remove lane')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('.lane-header').nth(empty).click({ button: 'right' });
  await entry(page, 'Remove lane').click();
  await expect.poll(async () => (await getBoard(request, boardId)).lanes.length).toBe(1);
});

test('a right-click on the canvas never shows the browser menu', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-native');
  await seedCanvas(request, canvasId, [`${canvasId}-a`]);
  await open(page, canvasId);
  const prevented = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const pane = document.querySelector('.react-flow__pane');
        window.addEventListener('contextmenu', (e) => queueMicrotask(() => resolve(e.defaultPrevented)), {
          once: true,
        });
        pane?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
      }),
  );
  expect(prevented).toBe(true);
});

// --- cards, clones and lines -----------------------------------------------------------------------------------------

/** A canvas with one board and cards c1 and c2 (in progress); opens it. */
async function openCards(page: Page, request: APIRequestContext, prefix: string) {
  const canvasId = uniqueBoardId(prefix);
  const boardId = `${canvasId}-a`;
  await seedCanvas(request, canvasId, [boardId]);
  for (const [id, x] of [
    ['c1', 40],
    ['c2', 320],
  ] as const) {
    await command(request, boardId, {
      type: 'card.create',
      card: { id, laneId: 'lane-1', title: `Card ${id}`, statusId: 'in-progress', x, y: 60 },
    });
  }
  await open(page, canvasId);
  await expect(cardNode(page, boardId, 'c1')).toBeVisible();
  return { canvasId, boardId };
}

const statusOf = async (request: APIRequestContext, boardId: string, cardId: string) =>
  (await getBoard(request, boardId)).cards.find((c) => c.id === cardId)?.statusId;

test('a right-click on a card shows its menu; ⌃-click still opens the status pop-up', async ({ page, request }) => {
  const { boardId } = await openCards(page, request, 'menu-card');
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  for (const label of ['Open', 'History', 'Set status', 'Toggle done', 'Highlight chain', 'Delete'])
    await expect(entry(page, label)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(entry(page, 'Open')).toBeHidden();
  // What macOS does for ⌃-click: a contextmenu event with ctrlKey and button 0.
  const cancelled = await cardNode(page, boardId, 'c1').evaluate((el) => {
    const card = el.querySelector('[data-testid="card-c1"]') ?? el;
    const r = card.getBoundingClientRect();
    const ev = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      button: 0,
      clientX: r.x + r.width / 2,
      clientY: r.y + r.height / 2,
    });
    card.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(cancelled).toBe(true);
  await expect(page.getByTestId('status-popup')).toBeVisible();
  await expect(entry(page, 'Open')).toBeHidden();
});

test('Set status then ⌘Z, Toggle done and Delete from the card menu', async ({ page, request }) => {
  const { boardId } = await openCards(page, request, 'menu-status');
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  await entry(page, 'Set status').click();
  await page.getByRole('menuitem', { name: 'Done', exact: true }).click();
  await expect.poll(() => statusOf(request, boardId, 'c1')).toBe('done');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => statusOf(request, boardId, 'c1')).toBe('in-progress');
  // Toggle done, then Delete at once; ⌘Z brings the card back.
  await cardNode(page, boardId, 'c2').click({ button: 'right' });
  await entry(page, 'Toggle done').click();
  await expect.poll(() => statusOf(request, boardId, 'c2')).toBe('done');
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  await entry(page, 'Delete').click();
  await expect.poll(async () => (await getBoard(request, boardId)).cards.some((c) => c.id === 'c1')).toBe(false);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await getBoard(request, boardId)).cards.some((c) => c.id === 'c1')).toBe(true);
});

test('an open card menu keeps the board keys away; Space activates the focused entry', async ({ page, request }) => {
  const { boardId } = await openCards(page, request, 'menu-keys');
  // Something of mine to undo (c2 done), and a selection that Delete would remove (c1).
  await page.getByTestId('card-c2').click({ modifiers: ['Alt'] });
  await expect.poll(() => statusOf(request, boardId, 'c2')).toBe('done');
  await page.getByTestId('card-c1').click();
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  await expect(entry(page, 'Open')).toBeFocused();
  const lane = await page.getByTestId('lane-lane-1').boundingBox();
  if (!lane) throw new Error('no lane');
  await page.mouse.move(lane.x + lane.width * 0.8, lane.y + lane.height / 2);
  // N last: it would open a title field that takes the keys after it.
  for (const key of ['ControlOrMeta+z', 'Delete', 'Backspace', 'ArrowRight', 'n']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(300);
  const board = await getBoard(request, boardId);
  expect(board.cards.map((c) => c.id).sort()).toEqual(['c1', 'c2']);
  expect(board.cards.find((c) => c.id === 'c2')?.statusId).toBe('done');
  await expect(page.getByLabel('Card title')).toHaveCount(0);
  await expect(entry(page, 'Open')).toBeFocused();
  // Space presses the focused entry: Open opens the card.
  await page.keyboard.press('Space');
  await expect(page.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'Details' })).toHaveCount(0);
  // During a check-in walk, → and ← on an open menu don't step the walk.
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  const bar = page.getByTestId('checkin-bar');
  await expect(bar).toContainText('lane 1 of');
  const before = await bar.textContent();
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  await expect(entry(page, 'Open')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  await expect(bar).toHaveText(before ?? '');
  await expect(page.locator('.react-flow__node.checkin-focus')).toHaveCount(0);
});

test('History opens the card on its History tab; Open on Details', async ({ page, request }) => {
  const { boardId } = await openCards(page, request, 'menu-history');
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  await entry(page, 'History').click();
  await expect(page.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await cardNode(page, boardId, 'c1').click({ button: 'right' });
  await entry(page, 'Open').click();
  await expect(page.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true');
});

test('Change type on a relation line is one step, and ⌘Z puts it back', async ({ page, request }) => {
  const { boardId } = await openCards(page, request, 'menu-relation');
  await command(request, boardId, {
    type: 'relation.add',
    relation: { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
  });
  await expect(relationEdge(page, boardId, 'r1')).toBeAttached();
  await revealLines(cardNode(page, boardId, 'c1'));
  await clickPath(page, `${boardId}/r1`, 'right');
  await expect(entry(page, 'Change type')).toBeVisible();
  await entry(page, 'Change type').click();
  await page.getByRole('menuitem', { name: 'Needs', exact: true }).click();
  const typeOf = async () => (await getBoard(request, boardId)).relations.find((r) => r.id === 'r1')?.typeId;
  await expect.poll(typeOf).toBe('needs');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(typeOf).toBe('blocks');
  await revealLines(cardNode(page, boardId, 'c1'));
  // What macOS sends for ⌃-click on the line: a contextmenu with ctrlKey and button 0. No browser menu, no line menu.
  const cancelled = await page
    .locator(`.react-flow__edge[data-id="${boardId}/r1"] path.react-flow__edge-interaction`)
    .evaluate((el) => {
      const p = el as unknown as SVGPathElement;
      const m = p.getPointAtLength(p.getTotalLength() / 2);
      const ctm = (p as unknown as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
      const ev = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        button: 0,
        clientX: m.x * ctm.a + m.y * ctm.c + ctm.e,
        clientY: m.x * ctm.b + m.y * ctm.d + ctm.f,
      });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
  expect(cancelled).toBe(true);
  await expect(entry(page, 'Change type')).toBeHidden();
});

test('a clone menu goes to the source, moves the clone to a lane and removes it', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-clone');
  const [a, b] = [`${canvasId}-a`, `${canvasId}-b`];
  await seedCanvas(request, canvasId, [a, b]);
  await command(request, a, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Source card', statusId: 'in-progress', x: 40, y: 60 },
  });
  await command(request, b, {
    type: 'clone.add',
    clone: { id: 'k1', of: { boardId: a, cardId: 'c1' }, laneId: 'lane-1', x: 40, y: 60 },
  });
  await open(page, canvasId);
  await expect(cardNode(page, b, 'k1')).toBeVisible();
  const cloneOf = async () => (await getBoard(request, b)).clones?.find((k) => k.id === 'k1');
  await cardNode(page, b, 'k1').click({ button: 'right' });
  await expect(entry(page, 'Go to source')).toBeVisible();
  await entry(page, 'Move clone').click();
  await page.getByRole('menuitem', { name: 'Second lane', exact: true }).click();
  await expect.poll(async () => (await cloneOf())?.laneId).toBe('lane-2');
  await cardNode(page, b, 'k1').click({ button: 'right' });
  await entry(page, 'Remove clone').click();
  await expect.poll(cloneOf).toBeUndefined();
});

test('a link line menu changes its type; ⌘Z puts it back', async ({ page, request }) => {
  const canvasId = uniqueBoardId('menu-link');
  const [a, b] = [`${canvasId}-a`, `${canvasId}-b`];
  await seedCanvas(request, canvasId, [a, b]);
  for (const [boardId, x] of [
    [a, 600],
    [b, 40],
  ] as const) {
    await command(request, boardId, {
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-1', title: `Card ${boardId}`, statusId: 'in-progress', x, y: 60 },
    });
  }
  await canvasCommand(request, canvasId, {
    type: 'link.add',
    link: { id: 'l1', typeId: 'blocks', from: { boardId: a, cardId: 'c1' }, to: { boardId: b, cardId: 'c1' } },
    via: 'from',
  });
  await open(page, canvasId);
  await expect(page.locator('.react-flow__edge[data-id="link:l1"]')).toBeAttached();
  const typeOf = async () => (await getCanvas(request, canvasId)).links.find((l) => l.id === 'l1')?.typeId;
  await revealLines(cardNode(page, a, 'c1'));
  await clickPath(page, 'link:l1', 'right');
  await expect(entry(page, 'Reverse direction')).toBeVisible();
  await entry(page, 'Change type').click();
  await page.getByRole('menuitem', { name: 'Needs', exact: true }).click();
  await expect.poll(typeOf).toBe('needs');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(typeOf).toBe('blocks');
});

test.describe('as a viewer', () => {
  test.use({ storageState: storageStateFor('viewer') });
  test("a viewer's card menu has no write entries", async ({ page, request }) => {
    const { boardId } = await openCards(page, request, 'menu-viewer');
    await cardNode(page, boardId, 'c1').click({ button: 'right' });
    await expect(entry(page, 'Open')).toBeVisible();
    await expect(entry(page, 'History')).toBeVisible();
    await expect(entry(page, 'Highlight chain')).toBeVisible();
    for (const label of ['Set status', 'Toggle done', 'Delete']) await expect(entry(page, label)).toHaveCount(0);
  });
});

/** A press on the middle of an edge's line (the middle of the bounding box can be off a curve). */
async function clickPath(page: Page, edgeId: string, button: 'left' | 'right') {
  const path = page.locator(`.react-flow__edge[data-id="${edgeId}"] path.react-flow__edge-interaction`);
  const at = await path.evaluate((el) => {
    const p = el as unknown as SVGPathElement;
    const m = p.getPointAtLength(p.getTotalLength() / 2);
    const ctm = (p as unknown as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
    return { x: m.x * ctm.a + m.y * ctm.c + ctm.e, y: m.x * ctm.b + m.y * ctm.d + ctm.f };
  });
  await page.mouse.click(at.x, at.y, { button });
}
