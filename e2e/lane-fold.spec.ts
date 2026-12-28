import { expect, type Page, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

/** lane-1 closed before the page loads (one achieved goal, one card), lane-2 open with one card. */
async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('fold');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'valueCard.add',
    laneId: 'lane-1',
    valueCard: { id: 'v1', title: 'Ship it' },
  });
  const card = (id: string, laneId: string, title: string) =>
    command(request, boardId, {
      type: 'card.create',
      card: { id, laneId, title, statusId: 'in-progress', x: 40, y: 40 },
    });
  await card('c1', 'lane-1', 'Work in the closed lane');
  await card('c2', 'lane-2', 'Work in the open lane');
  await command(request, boardId, {
    type: 'valueCard.setAchieved',
    laneId: 'lane-1',
    valueCardId: 'v1',
    achieved: true,
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c2')).toBeVisible();
  return boardId;
}

const title = (page: Page) => page.getByTestId('lane-lane-1').getByTestId('lane-title');

async function expectFolded(page: Page) {
  await expect(title(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('card-c1')).toHaveCount(0);
  await expect(page.getByTestId('vc-v1')).toHaveClass(/vcard-compact/);
}

async function expectUnfolded(page: Page) {
  await expect(title(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('card-c1')).toBeVisible();
  const vc = page.getByTestId('vc-v1');
  await expect(vc).not.toHaveClass(/vcard-compact/);
  await expect(vc).toContainText('✓ Achieved by Org Admin');
  await expect(vc.getByRole('button', { name: 'Undo achieved' })).toBeVisible();
  await expect(page.getByTestId('lane-lane-1').getByRole('button', { name: '+ value card' })).toHaveCount(0);
}

test('a click on a closed lane title unfolds it, another folds it, and it survives a reload', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await expectFolded(page);
  const lane = page.getByTestId('lane-lane-1');
  const folded = (await lane.boundingBox())?.height ?? 0;

  await title(page).click();
  await expectUnfolded(page);
  expect((await lane.boundingBox())?.height ?? 0).toBeGreaterThan(folded * 2);
  // The cards below moved down with it: lane 2 starts where lane 1 now ends.
  const l1 = (await lane.boundingBox())!;
  const l2 = (await page.getByTestId('lane-lane-2').boundingBox())!;
  expect(Math.abs(l1.y + l1.height - l2.y)).toBeLessThan(2);
  // The lane is still closed on the board: unfolding is the viewer's view, not a command.
  expect((await getBoard(request, boardId)).lanes[0]?.valueCards[0]?.achieved).not.toBeNull();

  await page.reload();
  await expectUnfolded(page);

  await title(page).click();
  await expectFolded(page);
  await page.reload();
  await expect(page.getByTestId('card-c2')).toBeVisible();
  await expectFolded(page);

  // Keyboard: Enter on the focused title toggles it too.
  await title(page).focus();
  await page.keyboard.press('Enter');
  await expectUnfolded(page);
});

test('a double-click on a closed lane title renames it and leaves it folded', async ({ page, request }) => {
  const boardId = await open(page, request);
  await title(page).dblclick();
  const input = page.getByTestId('lane-lane-1').getByRole('textbox', { name: 'Lane title' });
  await input.fill('Renamed lane');
  await input.press('Enter');
  await expect(title(page)).toContainText('Renamed lane');
  await expectFolded(page);
  await expect.poll(async () => (await getBoard(request, boardId)).lanes[0]?.title).toBe('Renamed lane');
});

test('a check-in walk skips a closed lane even while it is unfolded', async ({ page, request }) => {
  await open(page, request);
  await title(page).click();
  await expectUnfolded(page);
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  const bar = page.getByTestId('checkin-bar');
  await expect(bar).toContainText('Second lane');
  await expect(bar).toContainText('lane 1 of 1');
  await expect(page.getByTestId('lane-lane-2')).toHaveClass(/checkin-lane/);
  // The walk leaves the unfold alone.
  await expect(title(page)).toHaveAttribute('aria-expanded', 'true');
});

test('un-achieving and re-achieving an unfolded lane closes it folded again', async ({ page, request }) => {
  await open(page, request);
  await title(page).click();
  await expectUnfolded(page);
  await page.getByTestId('vc-v1').getByRole('button', { name: 'Undo achieved' }).click();
  // Open again: a plain title that edits on a click.
  await expect(title(page)).not.toHaveAttribute('aria-expanded');
  await expect(page.getByTestId('card-c1')).toBeVisible();
  await page.getByTestId('vc-v1').getByRole('button', { name: 'Mark achieved' }).click();
  // After the 2.5 s closing hold (LANE_CLOSED_MS) the lane collapses: folded, whatever was unfolded before.
  await expect(title(page)).toHaveAttribute('aria-expanded', 'false', { timeout: 8000 });
  await expectFolded(page);
});

test('a slow double-click (about 400 ms between the clicks) renames and leaves the lane folded', async ({
  page,
  request,
}) => {
  await open(page, request);
  const b = (await title(page).boundingBox())!;
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.click(at.x, at.y);
  // The first click unfolds at once: no waiting for a possible second click.
  await expect(title(page)).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(400);
  // The second click of the same double-click (clickCount 2 fires dblclick): the unfold is undone, the editor opens.
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  const input = page.getByTestId('lane-lane-1').getByRole('textbox', { name: 'Lane title' });
  await expect(input).toBeVisible();
  await input.press('Escape');
  await expectFolded(page);
});

test('Enter on one closed lane right after a click on another unfolds both', async ({ page, request }) => {
  const boardId = uniqueBoardId('fold-two');
  await seedBoard(request, boardId);
  for (const laneId of ['lane-1', 'lane-2']) {
    await command(request, boardId, { type: 'valueCard.add', laneId, valueCard: { id: `v-${laneId}`, title: 'Goal' } });
    await command(request, boardId, {
      type: 'valueCard.setAchieved',
      laneId,
      valueCardId: `v-${laneId}`,
      achieved: true,
    });
  }
  await page.goto(`/?board=${boardId}`);
  const titleOf = (laneId: string) => page.getByTestId(`lane-${laneId}`).getByTestId('lane-title');
  await titleOf('lane-1').click();
  await titleOf('lane-2').focus();
  await page.keyboard.press('Enter');
  await expect(titleOf('lane-1')).toHaveAttribute('aria-expanded', 'true');
  await expect(titleOf('lane-2')).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(400);
  await expect(titleOf('lane-1')).toHaveAttribute('aria-expanded', 'true');
  await page.reload();
  await expect(titleOf('lane-1')).toHaveAttribute('aria-expanded', 'true');
  await expect(titleOf('lane-2')).toHaveAttribute('aria-expanded', 'true');
});

test('a slow double-click on the 2nd line of an unfolded lane’s wrapped title renames and never un-achieves', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  const long = 'Self-service onboarding for every new customer team';
  await command(request, boardId, { type: 'lane.update', laneId: 'lane-1', patch: { title: long } });
  await expect(title(page)).toContainText(long);
  await title(page).click();
  await expectUnfolded(page);
  const commands: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/commands')) commands.push(r.postData() ?? '');
  });
  const box = (await title(page).boundingBox())!;
  const lineHeight = await title(page).evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight) || 22);
  expect(box.height).toBeGreaterThan(lineHeight * 1.5); // it wraps
  const at = { x: box.x + box.width / 2, y: box.y + lineHeight * 1.5 };
  await page.mouse.click(at.x, at.y);
  await expect(title(page)).toHaveAttribute('aria-expanded', 'false');
  // Folded, the pointer is no longer over the title (the head shrank under it).
  expect(
    await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-testid="lane-title"]'), at),
  ).toBe(false);
  await page.waitForTimeout(400);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  const input = page.getByTestId('lane-lane-1').getByRole('textbox', { name: 'Lane title' });
  await expect(input).toBeVisible();
  await expect(title(page)).toHaveCount(0); // editing
  expect(commands.filter((c) => c.includes('valueCard.setAchieved'))).toEqual([]);
  expect((await getBoard(request, boardId)).lanes[0]?.valueCards[0]?.achieved).not.toBeNull();
  await input.fill('Renamed');
  await input.press('Enter');
  await expectUnfolded(page);
  await expect(title(page)).toContainText('Renamed');
});
