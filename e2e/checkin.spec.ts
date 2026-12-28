import { expect, type Page, test } from './fixtures';
import { API, bot, cardNode, command, getBoard, seedBoard, uniqueBoardId, viewport } from './helpers';

const focused = (page: Page) => page.locator('.react-flow__node.checkin-focus');
const bar = (page: Page) => page.getByTestId('checkin-bar');

test('full check-in: start, walk, alt-click done, N new card, end → summary and snapshot exists', async ({
  page,
  request,
}) => {
  const boardId = uniqueBoardId('checkin');
  await seedBoard(request, boardId);
  const card = (id: string, laneId: string, title: string, statusId: string, x: number, priority: 2 | null = null) =>
    command(request, boardId, { type: 'card.create', card: { id, laneId, title, statusId, x, y: 40, priority } });
  await card('c1', 'lane-1', 'Ship the importer', 'in-progress', 40, 2);
  await card('c2', 'lane-1', 'Waiting on legal', 'blocked', 260);
  await card('c3', 'lane-2', 'Draft the rollout', 'not-started', 40);
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();

  // Start: the inline baseline choice ("Last check-in" is unavailable before the first one).
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await expect(page.getByRole('button', { name: 'Last check-in' })).toBeDisabled();
  await page.getByRole('button', { name: '24 h' }).click();
  await expect(bar(page)).toContainText('First lane');
  await expect(bar(page)).toContainText('lane 1 of 2');
  await expect(page.getByTestId('lane-lane-1')).toHaveClass(/checkin-lane/);

  // Walk: blocked first, then by priority; the focused card is outlined.
  await page.keyboard.press('ArrowRight');
  await expect(focused(page)).toHaveAttribute('data-id', `${boardId}/c2`);
  await expect(bar(page)).toContainText('card 1 of 2');
  await page.keyboard.press('Space');
  await expect(focused(page)).toHaveAttribute('data-id', `${boardId}/c1`);
  await page.keyboard.press('ArrowLeft');
  await expect(focused(page)).toHaveAttribute('data-id', `${boardId}/c2`);
  await page.keyboard.press('ArrowRight');

  // F flips the focused card; ⌥-click marks it done and the walk moves on to the next lane.
  await page.keyboard.press('f');
  await expect(page.getByTestId('card-back-c1')).toBeVisible();
  await page.keyboard.press('f');
  await page.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  await expect(bar(page)).toContainText('Second lane');
  await expect(bar(page)).toContainText('lane 2 of 2');
  await expect(focused(page)).toHaveCount(0);

  // The ⌥-click left no selection behind: no focus mode dimming the lane under discussion, and F flips the walk's card.
  await expect(cardNode(page, boardId, 'c3')).not.toHaveClass(/dimmed/);
  await page.keyboard.press('ArrowRight');
  await expect(focused(page)).toHaveAttribute('data-id', `${boardId}/c3`);
  await page.keyboard.press('f');
  await expect(cardNode(page, boardId, 'c3').locator('.card-inner')).toHaveClass(/flipped/);
  await expect(page.locator('.card-inner.flipped')).toHaveCount(1);
  await page.keyboard.press('f');
  await page.keyboard.press('ArrowLeft');
  await expect(focused(page)).toHaveCount(0);

  // N adds a card in the lane under the pointer; an agent's card arriving meanwhile is flagged new.
  const lane2 = (await page.getByTestId('lane-lane-2').boundingBox())!;
  await page.mouse.move(lane2.x + lane2.width * 0.6, lane2.y + lane2.height / 2);
  await page.keyboard.press('n');
  await page.getByLabel('Card title').fill('Raised in the meeting');
  await page.keyboard.press('Enter');
  await command(
    request,
    boardId,
    { type: 'card.create', card: { id: 'c4', laneId: 'lane-2', title: 'Agent found a bug', x: 600, y: 40 } },
    bot,
  );
  await expect(page.getByTestId('new-c4')).toBeVisible();
  // The arrival did not move the focus off the lane header.
  await expect(focused(page)).toHaveCount(0);
  await expect(bar(page)).toContainText('Second lane');
  await expect(bar(page)).toContainText('3 open cards'); // c3, the meeting's card, the agent's
  await expect(bar(page)).toContainText('lane 2 of 2');

  // End: the summary lists what changed during the meeting, and the snapshot is stored.
  await bar(page).getByRole('button', { name: 'End check-in' }).click();
  const summary = page.getByTestId('checkin-summary');
  await expect(summary).toContainText('Ship the importer');
  await expect(summary.getByTestId('summary-status-c1')).toContainText('In progress');
  await expect(summary.getByTestId('summary-status-c1')).toContainText('Done');
  await expect(summary).toContainText('Raised in the meeting');
  await expect(summary).toContainText('Agent found a bug');
  await expect(summary).toContainText('Waiting on legal'); // still blocked
  await expect(summary).toContainText('3 changes by people · 1 by agents');
  const { lastCheckIn } = await getBoard(request, boardId);
  expect(lastCheckIn).not.toBeNull();
  expect((await request.get(`${API}/api/boards/${boardId}/snapshots/${lastCheckIn!.id}`)).status()).toBe(200);
  await summary.getByRole('button', { name: 'Close' }).click();
  await expect(summary).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);

  // The next check-in compares with the end of this one: only what changed after it is marked.
  await command(request, boardId, { type: 'card.update', cardId: 'c3', patch: { title: 'Draft the rollout v2' } }, bot);
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: 'Last check-in' }).click();
  await expect(bar(page)).toBeVisible();
  await expect(page.getByTestId('changed-c3')).toBeVisible();
  await expect(page.getByTestId('changed-c1')).toHaveCount(0);
  await expect(page.getByTestId('changed-c4')).toHaveCount(0);
});

test('a running check-in started elsewhere can be joined', async ({ page, request }) => {
  const boardId = uniqueBoardId('checkin-join');
  await seedBoard(request, boardId);
  await command(request, boardId, { type: 'lane.update', laneId: 'lane-1', patch: { height: 900 } });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-2', title: 'Only card', x: 40, y: 40 },
  });
  await command(request, boardId, { type: 'checkIn.start', baseline: { kind: 'window', hours: 24 } });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Join check-in' }).click();
  await expect(bar(page)).toContainText('First lane');
  // A tall lane is framed above the bar, never under it.
  const barTop = (await bar(page).boundingBox())!.y;
  await expect
    .poll(async () => {
      const lane = (await page.getByTestId('lane-lane-1').boundingBox())!;
      return lane.y + lane.height <= barTop && lane.y >= 0;
    })
    .toBe(true);

  // Space steps the walk even with a toolbar button focused, and does not press it.
  const filters = page.getByRole('button', { name: 'Filters' });
  await filters.focus();
  await page.keyboard.press('Space'); // lane 1 has no open cards: straight to lane 2
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await expect(bar(page)).toContainText('Second lane');
  await page.keyboard.press('ArrowRight');
  await expect(focused(page)).toHaveAttribute('data-id', `${boardId}/c1`);

  // Ending it elsewhere ends the walk here too, with the summary rebuilt from the change log.
  await page.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await command(request, boardId, { type: 'checkIn.end' });
  await expect(bar(page)).toHaveCount(0);
  const summary = page.getByTestId('checkin-summary');
  await expect(summary.getByTestId('summary-status-c1')).toContainText('Done');
  await expect(summary).toContainText('1 change by people · 0 by agents');
  await summary.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: '▶ Start check-in' })).toBeVisible();
});

test('the summary reports goals by their net change, including one un-achieved after closing its lane', async ({
  page,
  request,
}) => {
  const boardId = uniqueBoardId('checkin-goals');
  await seedBoard(request, boardId);
  const goal = (id: string, title: string) =>
    command(request, boardId, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id, title } });
  await goal('g1', 'Earlier goal');
  await goal('g2', 'Last goal');
  await command(request, boardId, {
    type: 'valueCard.setAchieved',
    laneId: 'lane-1',
    valueCardId: 'g1',
    achieved: true,
  });
  await command(request, boardId, { type: 'checkIn.start', baseline: { kind: 'window', hours: 24 } });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Join check-in' }).click();
  await expect(bar(page)).toBeVisible();

  // Achieving the last open goal closes the lane; then the goal achieved before the meeting is undone.
  await page.getByTestId('vc-g2').getByRole('button', { name: 'Mark achieved' }).click();
  await expect(page.getByTestId('vc-g2')).toHaveClass(/achieved/);
  await page.getByTestId('vc-g1').getByRole('button', { name: 'Undo achieved' }).click();
  await expect(page.getByTestId('vc-g1')).not.toHaveClass(/achieved/);

  await bar(page).getByRole('button', { name: 'End check-in' }).click();
  const summary = page.getByTestId('checkin-summary');
  const achieved = summary.locator('section', { has: page.getByRole('heading', { name: 'Goals achieved' }) });
  const undone = summary.locator('section', { has: page.getByRole('heading', { name: 'Goals no longer achieved' }) });
  await expect(achieved.getByTestId('summary-goal-g2')).toContainText('Last goal');
  await expect(achieved.getByTestId('summary-goal-g1')).toHaveCount(0);
  await expect(undone.getByTestId('summary-goal-g1')).toContainText('Earlier goal');
});

test('marking the focused card done in a walk pops it at full strength before the camera moves on', async ({
  page,
  request,
}) => {
  const boardId = uniqueBoardId('checkin-pop');
  await seedBoard(request, boardId);
  // The walk goes blocked first, then by priority: c0, then c1, then on to lane 2.
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c0', laneId: 'lane-1', title: 'Blocked first', statusId: 'blocked', x: 40, y: 40 },
  });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Celebrate me', statusId: 'in-progress', priority: 2, x: 260, y: 40 },
  });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c3', laneId: 'lane-2', title: 'Next lane', statusId: 'not-started', x: 40, y: 40 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  await expect(bar(page)).toContainText('First lane');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(focused(page)).toHaveAttribute('data-id', `${boardId}/c1`);
  await page.waitForTimeout(600); // the camera has settled on c1
  const settled = await viewport(page);

  await page.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  await expect(bar(page)).toContainText('Second lane'); // the walk is already on the next stop
  // Early in the 500 ms pop: the card is popping, at full opacity, and the camera has not moved.
  await page.waitForTimeout(100);
  const node = cardNode(page, boardId, 'c1');
  await expect(node.locator('.flip.sab-done-pop')).toHaveCount(1);
  expect(await node.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  expect(await viewport(page)).toEqual(settled);
  // Then the camera moves on to the next card, and the done card dims.
  await expect.poll(async () => await viewport(page), { timeout: 3000 }).not.toEqual(settled);
  await expect(node).toHaveClass(/dimmed/);
});

test("during a walk on one board, a ⌃-click or ⌘-click on another board's card opens nothing, then or later", async ({
  page,
  request,
}) => {
  const boardId = uniqueBoardId('walk-a');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a1', laneId: 'lane-1', title: 'Walk me', statusId: 'in-progress', x: 40, y: 40 },
  });
  // A second board on the same canvas, laid out to the right of the first.
  const other = `${boardId}-b`;
  await request.post(`${API}/api/boards`, { data: { id: other, title: 'Other board', canvasId: boardId } });
  await command(request, other, { type: 'lane.create', lane: { id: 'lane-b', title: 'B lane' } });
  await command(request, other, {
    type: 'card.create',
    card: { id: 'b1', laneId: 'lane-b', title: 'Not in the walk', statusId: 'in-progress', x: 40, y: 40 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-a1')).toBeVisible();
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  await expect(bar(page)).toBeVisible();

  // Pan right until the other board's card is on screen.
  const b1 = page.getByTestId('card-b1');
  await page.mouse.move(400, 400);
  for (let i = 0; i < 40 && !(await b1.isVisible()); i++) await page.mouse.wheel(600, 0);
  await expect(b1).toBeVisible();
  const opened = await b1.evaluate((el) => {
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
  expect(opened).toBe(true); // no browser menu either
  await b1.click({ modifiers: ['Meta'] });
  await expect(page.getByTestId('status-popup')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.toolbar strong')).toHaveText(boardId); // the walk keeps the focus

  // The walk ends; focusing the other board shows no pop-up or modal left over.
  await bar(page).getByRole('button', { name: 'End check-in' }).click();
  const summary = page.getByTestId('checkin-summary');
  await summary.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId(`board-frame-${other}`).locator('.board-frame-title').click();
  await expect(page.locator('.toolbar strong')).toHaveText('Other board');
  await page.waitForTimeout(300);
  await expect(page.getByTestId('status-popup')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('during a walk no board moves, and 0, ⇧0 and the Fit buttons leave the camera on the walk', async ({
  page,
  request,
}) => {
  const boardId = uniqueBoardId('walk-still');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a1', laneId: 'lane-1', title: 'Walk me', statusId: 'in-progress', x: 40, y: 40 },
  });
  const other = `${boardId}-b`;
  await request.post(`${API}/api/boards`, { data: { id: other, title: 'Other board', canvasId: boardId } });
  await page.goto(`/?board=${boardId}`);
  const frame = page.locator(`.react-flow__node[data-id="frame:${boardId}"]`);
  await expect(frame).toHaveClass(/draggable/);
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  await expect(bar(page)).toBeVisible();
  await expect(frame).not.toHaveClass(/draggable/);
  await page.waitForTimeout(600); // the camera reaches the first stop
  const settled = await viewport(page);
  await page.mouse.move(300, 300);
  await page.keyboard.press('Digit0');
  await page.keyboard.press('Shift+Digit0');
  // The buttons rest too.
  await expect(page.getByRole('button', { name: 'Fit board' })).toBeDisabled();
  await expect(page.getByTestId('fit-canvas')).toBeDisabled();
  await page.waitForTimeout(500);
  expect(await viewport(page)).toEqual(settled);
});
