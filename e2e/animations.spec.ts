import { expect, type Page, test } from './fixtures';
import { admin, bot, command, seedBoard, uniqueBoardId } from './helpers';

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('anim');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Celebrate me', statusId: 'in-progress', x: 40, y: 60 },
  });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'c2', laneId: 'lane-1', title: 'And me', statusId: 'in-progress', x: 300, y: 60 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  return boardId;
}

const popping = (page: Page, cardId: string) =>
  page.locator('.flip.sab-done-pop').filter({ has: page.getByTestId(`card-${cardId}`) });

test('alt-click done pops the card for a moment and then settles', async ({ page, request }) => {
  await open(page, request);
  // Watch the class from inside the page: polling for a 500 ms window would be a flake under load.
  await page.evaluate(() => {
    (window as unknown as { popSeen: boolean }).popSeen = false;
    new MutationObserver(() => {
      if (document.querySelector('.flip.sab-done-pop')) (window as unknown as { popSeen: boolean }).popSeen = true;
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  await page.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  await expect.poll(() => page.evaluate(() => (window as unknown as { popSeen: boolean }).popSeen)).toBe(true);
  await expect(popping(page, 'c1')).toHaveCount(0);
  // The burst itself: confetti draws on its own canvas, which is not there before.
  await expect(page.locator('canvas')).toHaveCount(1, { timeout: 5000 });
});

test('reduced motion: the state changes at once and nothing animates', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, request);
  await page.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  await expect(popping(page, 'c1')).toHaveCount(0);
});

test('the Animations toggle turns the pop off and is remembered', async ({ page, request }) => {
  await open(page, request);
  const toggle = page.getByRole('button', { name: /Animations/ });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  await expect(popping(page, 'c1')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: /Animations/ })).toHaveAttribute('aria-pressed', 'false');
});

test('a person closing a lane shows the banner; an agent doing it does not', async ({ page, request }) => {
  const boardId = await open(page, request);
  const add = (laneId: string, id: string, title: string) =>
    command(request, boardId, { type: 'valueCard.add', laneId, valueCard: { id, title } });
  await add('lane-1', 'g1', 'Feeds are reliable');
  await add('lane-2', 'g2', 'Quiet goal');
  const achieve = (laneId: string, valueCardId: string, actor = admin) =>
    command(request, boardId, { type: 'valueCard.setAchieved', laneId, valueCardId, achieved: true }, actor);

  await achieve('lane-2', 'g2', bot);
  await expect(page.getByTestId('vc-g2')).toHaveClass(/achieved/);
  await expect(page.getByTestId('celebration-banner')).toHaveCount(0);

  await achieve('lane-1', 'g1');
  const banner = page.getByTestId('celebration-banner');
  await expect(banner).toHaveText('🎉 Feeds are reliable — achieved by Org Admin');
  // Mid-celebration the lane is still open on screen (the board itself is already closed): cards visible.
  const lane = page.getByTestId('lane-lane-1');
  await page.waitForTimeout(450);
  await expect(lane).not.toHaveClass(/closed/);
  await expect(page.getByTestId('card-c1')).toBeVisible();
  await expect(page.getByTestId('vc-g1')).toHaveClass(/sab-glow/);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/task-17-lane-closed.png` });
  await expect(banner).toHaveCount(0, { timeout: 5000 });
  await expect(lane).toHaveClass(/closed/); // then it collapses
  await expect(page.getByTestId('card-c1')).toBeHidden();
});

test('far zoom: a done card flashes its tile without errors and without confetti', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const boardId = await open(page, request);
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await command(request, boardId, { type: 'card.setStatus', cardId: 'c1', statusId: 'done' });
  await page.waitForTimeout(700);
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(1); // only the far layer: confetti would add its own
  expect(errors).toEqual([]);
});
