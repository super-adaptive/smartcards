import { expect, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

const alphaOf = (css: string) => {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = (m[1] as string).split(/[ ,/]+/).filter(Boolean);
    return parts.length > 3 ? Number(parts[3]) : 1;
  }
  return css.includes('/') ? Number(css.split('/')[1]?.replace(/[^\d.]/g, '')) : 1;
};

async function open(page: Parameters<Parameters<typeof test>[2]>[0]['page'], request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('vis');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a', laneId: 'lane-1', title: 'Under card', x: 40, y: 60 },
  });
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'b', laneId: 'lane-1', title: 'Top card', statusId: 'in-progress', x: 120, y: 90 },
  });
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-b')).toBeVisible();
  return boardId;
}

test('cards are opaque and an overlapping card fully covers the one below', async ({ page, request }) => {
  await open(page, request);
  for (const id of ['a', 'b']) {
    const bg = await page.getByTestId(`card-${id}`).evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(alphaOf(bg), bg).toBe(1);
  }
  const box = (await page.getByTestId('card-b').boundingBox()) as { x: number; y: number };
  const hit = await page.evaluate(
    ([x, y]) =>
      document
        .elementFromPoint(x as number, y as number)
        ?.closest('[data-testid^="card-"]')
        ?.getAttribute('data-testid'),
    [box.x + 40, box.y + 40],
  );
  expect(hit).toBe('card-b');
  // The lane bands (a ViewportPortal, painted after the nodes) must sit behind the cards, not wash over them.
  const laneZ = await page.locator('.lane-layer').evaluate((el) => getComputedStyle(el).zIndex);
  expect(Number(laneZ)).toBeLessThan(0);
  // Only the active look is visible on a static card.
  const looks = await page
    .getByTestId('card-b')
    .evaluate((el) => [...el.querySelectorAll('.look')].map((l) => getComputedStyle(l).opacity));
  expect(looks.sort()).toEqual(['0', '1']);
});

test('a flipped card shows an opaque back and hides the front face', async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId('card-b').click();
  const back = page.getByTestId('card-back-b');
  await expect(back).toBeVisible();
  await page.waitForTimeout(600);
  const front = page.getByTestId('card-b');
  const css = (l: typeof front, p: string) => l.evaluate((el, prop) => getComputedStyle(el).getPropertyValue(prop), p);
  expect(await css(front, 'backface-visibility')).toBe('hidden');
  expect(await css(back, 'backface-visibility')).toBe('hidden');
  expect(await css(page.locator('.card-inner.flipped'), 'transform-style')).toBe('preserve-3d');
  expect(alphaOf(await css(back, 'background-color'))).toBe(1);
  // The point at the card centre belongs to the back, not the mirrored front.
  const box = (await back.boundingBox()) as { x: number; y: number; width: number; height: number };
  const hit = await page.evaluate(
    ([x, y]) =>
      document
        .elementFromPoint(x as number, y as number)
        ?.closest('[data-testid^="card-"]')
        ?.getAttribute('data-testid'),
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(hit).toBe('card-back-b');
  await page.screenshot({ path: 'test-results/visuals-flipped.png' });
});

test('a quick-created card is fully opaque while its title editor is open', async ({ page, request }) => {
  const boardId = await open(page, request);
  const lane = (await page.getByTestId('lane-lane-2').boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  const editor = page.locator('input.title-edit');
  await expect(editor).toBeFocused();
  const made = (await getBoard(request, boardId)).cards.find((c) => c.title === 'New card');
  const card = page.getByTestId(`card-${made?.id}`);
  await page.waitForTimeout(500);
  const chain = await card.evaluate((el) => {
    let n: Element | null = el;
    const out: number[] = [];
    while (n) {
      out.push(Number(getComputedStyle(n).opacity));
      n = n.parentElement;
    }
    return out;
  });
  expect(
    chain.every((o) => o === 1),
    chain.join(','),
  ).toBe(true);
  const root = await card.evaluate((el) => getComputedStyle(el.closest('.react-flow__node') as Element).opacity);
  expect(root).toBe('1');
  await page.screenshot({ path: 'test-results/visuals-newcard.png' });
});
