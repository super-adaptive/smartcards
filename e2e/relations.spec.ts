import { expect, type Locator, type Page, test } from './fixtures';
import { cardNode, command, getBoard, relationEdge, revealLines, seedBoard, stillFor, uniqueBoardId } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0], relate = false) {
  const boardId = uniqueBoardId('rel');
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
  if (relate)
    await command(request, boardId, {
      type: 'relation.add',
      relation: { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' },
    });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-a')).toBeVisible();
  await page.waitForTimeout(800); // the preset animates the viewport
  return boardId;
}

const box = async (page: Page, selector: string | Locator) => {
  const b = await (typeof selector === 'string' ? page.locator(selector) : selector).boundingBox();
  if (!b) throw new Error(`no box for ${selector}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('drag from handle to card and pick "blocks" draws a dashed red edge', async ({ page, request }) => {
  const boardId = await open(page, request);
  const from = await box(page, cardNode(page, boardId, 'a').locator('.react-flow__handle.source'));
  const to = await box(page, cardNode(page, boardId, 'b').getByTestId('card-b'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('relation-picker')).toBeVisible();
  await expect(page.getByTestId('relation-picker')).toContainText('Card a blocks Card b');
  await page.keyboard.press('b');
  const path = page.locator('.react-flow__edge-path').first();
  await expect(path).toHaveCSS('stroke', 'rgb(214, 69, 69)');
  const dash = await path.evaluate((el) => getComputedStyle(el).strokeDasharray);
  expect(dash.replace(/px/g, '')).toBe('5, 3');
  const board = await getBoard(request, boardId);
  expect(board.relations).toMatchObject([{ typeId: 'blocks', from: 'a', to: 'b' }]);
});

/** The visible outer half of a card's dot: the card paints over the inner half, so a press there grabs the card. */
const dot = async (page: Page, cardId: string, side: 'left' | 'right') => {
  const kind = side === 'left' ? 'target' : 'source';
  // Each test opens one board, so the card's id ends its node's id.
  const centre = await box(page, page.locator(`.react-flow__node[data-id$="/${cardId}"] .react-flow__handle.${kind}`));
  return { x: centre.x + (side === 'left' ? -4 : 4), y: centre.y };
};

/** Drags with the mouse, picks "needs", and returns where the drawn line starts and ends on screen. */
async function relate(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('relation-picker')).toBeVisible();
  await page.keyboard.press('n');
  const path = page.locator('.react-flow__edge-path').first();
  await expect(path).toHaveCount(1);
  return path.evaluate((el) => {
    const line = el as SVGPathElement;
    const ctm = line.getScreenCTM();
    if (!ctm) throw new Error('no screen transform');
    const onScreen = (p: DOMPoint) => p.matrixTransform(ctm);
    return {
      start: onScreen(line.getPointAtLength(0)).x,
      end: onScreen(line.getPointAtLength(line.getTotalLength())).x,
    };
  });
}

test('a relation dragged right to left, handle to handle, runs from where the drag started', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await relate(page, await dot(page, 'b', 'left'), await dot(page, 'a', 'right'));
  const board = await getBoard(request, boardId);
  expect(board.relations).toMatchObject([{ typeId: 'needs', from: 'b', to: 'a' }]);
});

test('a relation dragged from the left dot onto a card body runs from where the drag started', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await relate(page, await dot(page, 'b', 'left'), await box(page, '[data-testid="card-a"]'));
  const board = await getBoard(request, boardId);
  expect(board.relations).toMatchObject([{ typeId: 'needs', from: 'b', to: 'a' }]);
});

test('the line to a card on the left leaves the left side and its arrow enters the right side', async ({
  page,
  request,
}) => {
  await open(page, request);
  const from = await dot(page, 'b', 'left');
  const to = await dot(page, 'a', 'right');
  const { start, end } = await relate(page, from, to);
  // Both ends sit at the dots the drag used, so the arrow points left and the line does not loop behind the cards.
  expect(Math.abs(start - from.x)).toBeLessThan(12);
  expect(Math.abs(end - to.x)).toBeLessThan(12);
});

test('selecting a card dims everything outside its dependency chain', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await page.getByTestId('card-a').click();
  await expect(cardNode(page, boardId, 'c')).toHaveClass(/dimmed/);
  await expect(cardNode(page, boardId, 'b')).not.toHaveClass(/dimmed/);
  await expect(cardNode(page, boardId, 'a')).not.toHaveClass(/dimmed/);
  await page.keyboard.press('Escape');
  await expect(cardNode(page, boardId, 'c')).not.toHaveClass(/dimmed/);
});

test('Backspace removes a selected edge', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await revealLines(page.getByTestId('card-a'));
  await page.locator('.react-flow__edge').first().click({ force: true });
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await getBoard(request, boardId)).relations.length).toBe(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
});

/** Every r1 below keeps an end on card a, so hovering a draws it (lineReveal) and its ends can be grabbed. */
const dragEnd = async (page: Page, end: 'source' | 'target', to: { x: number; y: number }) => {
  await revealLines(page.getByTestId('card-a'));
  const from = await box(page, page.locator(`.react-flow__edge[data-id$="/r1"] .relation-grab-${end}`));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
};
const relations = async (request: Parameters<typeof seedBoard>[0], boardId: string) =>
  (await getBoard(request, boardId)).relations;
const r1 = { id: 'r1', typeId: 'blocks', from: 'a', to: 'b' };
/** Resolves when the page's own write has returned: only then is it on the undo stack, ready for ⌘Z. */
const writtenBy = async (page: Page, gesture: Promise<void>) => {
  const written = page.waitForResponse((r) => r.url().endsWith('/commands') && r.request().method() === 'POST');
  await gesture;
  await written;
};

test('dragging the arrow end to another card moves the relation, one ⌘Z moves it back', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await writtenBy(page, dragEnd(page, 'target', await box(page, '[data-testid="card-c"]')));
  expect(await relations(request, boardId)).toEqual([{ ...r1, to: 'c' }]);
  await expect(page.getByTestId('relation-picker')).toHaveCount(0);
  await expect(relationEdge(page, boardId, 'r1')).toHaveAttribute('aria-label', 'Edge from a to c');
  await page.keyboard.press('Meta+z');
  await expect.poll(() => relations(request, boardId)).toEqual([r1]);
});

test('Reverse in the editor flips the arrow and ⌘Z flips it back', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await page.getByTestId('card-a').click({ modifiers: ['Meta'] });
  await expect(page.getByRole('group', { name: 'Blocks' })).toBeVisible();
  await writtenBy(page, page.getByRole('button', { name: 'Reverse relation' }).click());
  expect(await relations(request, boardId)).toEqual([{ ...r1, from: 'b', to: 'a' }]);
  await expect(relationEdge(page, boardId, 'r1')).toHaveAttribute('aria-label', 'Edge from b to a');
  await expect(page.getByRole('group', { name: 'Blocked by' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Meta+z');
  await expect.poll(() => relations(request, boardId)).toEqual([r1]);
});

test('dragging the start of a relation to another card moves it', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await dragEnd(page, 'source', await box(page, '[data-testid="card-c"]'));
  await expect.poll(() => relations(request, boardId)).toEqual([{ ...r1, from: 'c' }]);
  await expect(page.getByTestId('relation-picker')).toHaveCount(0);
});

test('dropping an end on empty board detaches the relation, ⌘Z brings it back', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  const card = await box(page, '[data-testid="card-b"]');
  await writtenBy(page, dragEnd(page, 'target', { x: card.x, y: card.y + 300 }));
  expect(await relations(request, boardId)).toEqual([]);
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await page.keyboard.press('Meta+z');
  await expect.poll(() => relations(request, boardId)).toEqual([r1]);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
});

test('dropping an end on its own card, its other card or a panel changes nothing', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await dragEnd(page, 'target', await box(page, '[data-testid="card-b"]'));
  await dragEnd(page, 'target', await box(page, '[data-testid="card-a"]'));
  await dragEnd(page, 'target', await box(page, '.toolbar'));
  await revealLines(page.getByTestId('card-a'));
  await expect(relationEdge(page, boardId, 'r1').locator('.react-flow__edge-path')).toHaveCount(1);
  expect(await relations(request, boardId)).toEqual([r1]);
});

test('a click on an end of a relation does not detach it', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await revealLines(page.getByTestId('card-a'));
  const end = await box(page, relationEdge(page, boardId, 'r1').locator('.relation-grab-target'));
  await page.mouse.click(end.x, end.y);
  await page.waitForTimeout(200);
  expect(await relations(request, boardId)).toEqual([r1]);
});

test('moving a relation onto a duplicate is refused and leaves it where it was', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  // Below b, not in the row: a line from a to c would run across b's end and take the grab.
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'd', laneId: 'lane-1', title: 'Card d', x: 420, y: 300 },
  });
  await command(request, boardId, {
    type: 'relation.add',
    relation: { id: 'r2', typeId: 'blocks', from: 'a', to: 'd' },
  });
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await dragEnd(page, 'target', await box(page, '[data-testid="card-d"]'));
  await expect(page.locator('.toolbar .error')).toContainText('already exists');
  expect((await relations(request, boardId)).find((r) => r.id === 'r1')).toEqual(r1);
  await revealLines(page.getByTestId('card-a'));
  await expect(relationEdge(page, boardId, 'r1').locator('.react-flow__edge-path')).toHaveCount(1);
});

test('a relation running right to left grabs where its line meets the cards, and both ends move', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await command(request, boardId, {
    type: 'relation.add',
    relation: { id: 'r1', typeId: 'blocks', from: 'b', to: 'a' },
  });
  await expect(relationEdge(page, boardId, 'r1')).toHaveCount(1);
  // The line joins a's right side and b's left side, so that is where the ends are, in the gap between the cards.
  await revealLines(page.getByTestId('card-a'));
  const aRight = await dot(page, 'a', 'right');
  const bLeft = await dot(page, 'b', 'left');
  const grabTo = await box(page, relationEdge(page, boardId, 'r1').locator('.relation-grab-target'));
  const grabFrom = await box(page, relationEdge(page, boardId, 'r1').locator('.relation-grab-source'));
  expect(Math.abs(grabTo.x - aRight.x)).toBeLessThan(30);
  expect(Math.abs(grabFrom.x - bLeft.x)).toBeLessThan(30);
  expect(grabTo.x).toBeLessThan(grabFrom.x);

  await writtenBy(page, dragEnd(page, 'target', await box(page, '[data-testid="card-c"]')));
  expect(await relations(request, boardId)).toEqual([{ id: 'r1', typeId: 'blocks', from: 'b', to: 'c' }]);
  await expect(page.getByTestId('relation-picker')).toHaveCount(0);
  await page.keyboard.press('Meta+z');
  await expect.poll(() => relations(request, boardId)).toEqual([{ id: 'r1', typeId: 'blocks', from: 'b', to: 'a' }]);
  await expect(relationEdge(page, boardId, 'r1')).toHaveAttribute('aria-label', 'Edge from b to a');
  // The source end is back on b's left: a press on its old spot, b's right, would start a new relation from b.
  await revealLines(page.getByTestId('card-a'));
  await expect
    .poll(async () => (await box(page, relationEdge(page, boardId, 'r1').locator('.relation-grab-source'))).x)
    .toBeLessThan(bLeft.x + 30);

  await dragEnd(page, 'source', await box(page, '[data-testid="card-c"]'));
  // A move, not a new connection: that would have opened the relation picker.
  await expect(page.getByTestId('relation-picker')).toHaveCount(0);
  await expect.poll(() => relations(request, boardId)).toEqual([{ id: 'r1', typeId: 'blocks', from: 'c', to: 'a' }]);
});

test('the ends of a relation only grab at Close', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await revealLines(page.getByTestId('card-a'));
  await expect(page.locator('.relation-grab-target')).toHaveCount(1);
  await expect(page.locator('.relation-end').first()).toBeHidden();
  await page.locator('.react-flow__edge').first().click({ force: true });
  await expect(page.locator('.relation-end')).toHaveCount(2);
  await expect(page.locator('.relation-end').first()).toBeVisible();
  // The selected line stays drawn at Mid, so its ends are missing for the zoom alone.
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await expect(page.locator('.relation-end').first()).toBeHidden();
  await expect(relationEdge(page, boardId, 'r1')).toHaveCount(1);
  await expect(page.locator('.relation-grab-target')).toHaveCount(0);
});

test('a relation to a card off screen is drawn, also after the board was seen at Far', async ({ page, request }) => {
  const boardId = uniqueBoardId('rel-far');
  await seedBoard(request, boardId);
  await command(request, boardId, { type: 'lane.update', laneId: 'lane-1', patch: { height: 3000 } });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'near', laneId: 'lane-1', title: 'On screen', x: 40, y: 60 },
  });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'away', laneId: 'lane-1', title: 'Far below', x: 40, y: 2800 },
  });
  await command(request, boardId, {
    type: 'relation.add',
    relation: { id: 'r-far', typeId: 'blocks', from: 'near', to: 'away' },
  });
  await page.goto(`/?board=${boardId}`);
  const edge = relationEdge(page, boardId, 'r-far').locator('.react-flow__edge-path');
  // Fit board lands at Far, where React Flow measures every card as an empty box (the far canvas draws them).
  await page.getByRole('button', { name: 'Fit board' }).click();
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await page.waitForTimeout(500); // the fit animates the viewport
  // Back in at Close over the near card: the far one stays culled, yet the line to it runs off the screen.
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('far-canvas')).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.mouse.move(900, 400); // over the board, not the zoom buttons
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -100); // up to the top, where the near card is
  await expect(page.getByTestId('card-near')).toBeVisible();
  await expect(page.getByTestId('card-away')).toHaveCount(0);
  await revealLines(page.getByTestId('card-near'));
  await expect(edge).toHaveCount(1);
});

test('a relation line says its verb at Close and Mid, and nothing is drawn at Far', async ({ page, request }) => {
  await open(page, request, true);
  const label = page.getByTestId('relation-label-r1');
  await revealLines(page.getByTestId('card-a'));
  await expect(label).toHaveText('blocks');
  await expect(label).toBeVisible();
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await revealLines(page.getByTestId('card-a'));
  await expect(label).toHaveText('blocks');
  await expect(label).toBeVisible();
  // The label is scaled against the zoom, so it stays readable on screen.
  await expect.poll(async () => (await label.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(9);
  // Selected, card a keeps its lines wherever the pointer goes: at Far none is drawn for the zoom alone.
  await page.getByTestId('card-a').click();
  await expect(label).toBeVisible();
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await expect(page.locator('[data-testid^="relation-label-"]')).toHaveCount(0);
});

test('each card reads a relation from its own side on its back', async ({ page, request }) => {
  await open(page, request, true);
  await page.getByTestId('card-a').click();
  await expect(page.getByTestId('card-back-a')).toContainText('Blocks Card b');
  await page.getByTestId('card-back-a').click();
  await page.getByTestId('card-b').click();
  await expect(page.getByTestId('card-back-b')).toContainText('Blocked by Card a');
  expect(await page.getByTestId('card-back-b').textContent()).not.toMatch(/[←→]/);
});

test('at Mid a relation line draws only while one of its cards is hovered or selected', async ({ page, request }) => {
  const boardId = await open(page, request, true);
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await page.waitForTimeout(800); // the preset animates the viewport
  const path = relationEdge(page, boardId, 'r1').locator('.react-flow__edge-path');
  const label = page.getByTestId('relation-label-r1');
  const drawn = () => path.count();
  // Nothing selected and the pointer off the cards: no line is mounted, only React Flow's empty wrapper.
  await page.mouse.move(1, 1);
  await expect(relationEdge(page, boardId, 'r1')).toBeAttached();
  await expect(path).toHaveCount(0);
  await expect(label).toHaveCount(0);
  await expect(page.locator('.relation-grab')).toHaveCount(0);

  // Hovering a card draws its lines, label included.
  await revealLines(page.getByTestId('card-a'));
  await expect(path).toHaveCount(1);
  await expect(label).toHaveText('blocks');

  // The pointer goes from the card onto the line, past the linger: the line stays.
  const mid = await relationEdge(page, boardId, 'r1')
    .locator('path.react-flow__edge-interaction')
    .evaluate((el) => {
      const p = el as unknown as SVGPathElement;
      const m = p.getPointAtLength(p.getTotalLength() / 2);
      const ctm = (p as unknown as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
      return { x: m.x * ctm.a + m.y * ctm.c + ctm.e, y: m.x * ctm.b + m.y * ctm.d + ctm.f };
    });
  await page.mouse.move(mid.x, mid.y);
  await stillFor(drawn, 1, 'the line stays while the pointer is on it');

  // Off the line and the cards: it goes once the linger is over.
  await page.mouse.move(1, 1);
  await expect(path).toHaveCount(0);

  // A selected card keeps its lines after the pointer leaves it.
  await page.getByTestId('card-a').click();
  await expect(path).toHaveCount(1);
  await page.mouse.move(1, 1);
  await stillFor(drawn, 1, 'a selected card keeps its lines');
  await expect(cardNode(page, boardId, 'a')).toHaveClass(/selected/);
});
