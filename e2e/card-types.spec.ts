// Card types end to end: enable the shipped `risk` type on a board, score a card, see the number and the heat, get a
// bad value refused (editor and REST) and undo a score. The API runs with `--card-types ./card-types` (playwright.config.ts).
import { expect, type Page, test } from './fixtures';
import {
  API,
  admin,
  BOARD_ORIGIN,
  cameraSettled,
  command,
  expectNoFrontOnBack,
  getBoard,
  seedBoard,
  uniqueBoardId,
  viewport,
} from './helpers';

async function enableRisk(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Types', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'Types', exact: true });
  await panel.getByLabel('Code type').selectOption('risk');
  await panel.getByRole('button', { name: 'Add code type' }).click();
  await panel.getByRole('button', { name: /^Save/ }).click();
  await expect(panel.getByTestId('code-type-risk')).toBeVisible();
}

async function open(page: Page, request: Parameters<typeof seedBoard>[0]) {
  const boardId = uniqueBoardId('types');
  await seedBoard(request, boardId);
  await page.goto(`/?board=${boardId}`);
  await enableRisk(page);
  await expect
    .poll(async () => (await getBoard(request, boardId)).types.find((t) => t.id === 'risk')?.codeType)
    .toBe('risk');
  // And this page has drawn it: until then the Types tab still holds an unsaved draft, and closing asks about it.
  await expect(
    page.getByRole('tabpanel', { name: 'Types', exact: true }).getByRole('button', { name: /^Save/ }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'r1', laneId: 'lane-1', title: 'Supplier goes bust', typeId: 'risk', x: 40, y: 60 },
  });
  await expect(page.getByTestId('card-r1')).toBeVisible();
  return boardId;
}

async function score(page: Page, field: 'Likelihood' | 'Impact', value: string) {
  const modal = page.getByRole('dialog');
  await modal.getByLabel(field).fill(value);
  await modal.getByLabel(field).press('Enter');
}

test('enable risk, score a card 3 x 4: 12 large with the Medium heat, and the marker at Far', async ({
  page,
  request,
}) => {
  const boardId = await open(page, request);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-r1').getByTestId('risk-score').last()).toHaveText('–');

  await page.getByTestId('card-r1').click({ modifiers: ['Meta'] });
  await score(page, 'Likelihood', '3');
  await score(page, 'Impact', '4');
  await expect
    .poll(async () => (await getBoard(request, boardId)).cards[0]?.typeData?.risk?.data)
    .toEqual({ likelihood: 3, impact: 4 });
  await page.keyboard.press('Escape');

  const front = page.getByTestId('card-r1').getByTestId('risk-score').last();
  await expect(front).toContainText('12');
  await expect(front).toHaveAttribute('data-band', 'Medium');
  const size = await front.locator('.ct-score').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(size).toBeGreaterThanOrEqual(30);
  await page.screenshot({ path: 'test-results/risk-close.png' });

  // Mid shows the number too.
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await expect(page.getByTestId('card-r1').getByTestId('risk-score').first()).toContainText('12');

  // Far: a marker in the Medium colour on the tile (the card has no DOM at Far).
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.2, 2);
  const canvas = page.getByTestId('far-canvas');
  await expect(canvas).toBeVisible();
  const vp = await viewport(page);
  await expect
    .poll(() =>
      canvas.evaluate(
        (el, { o, ...v }) => {
          const c = el as HTMLCanvasElement;
          const ratio = c.width / c.getBoundingClientRect().width;
          const sx = (o.x + 260 + 40 + 200 - 36) * v.zoom + v.x;
          const sy = (o.y + 60 + 130 - 36) * v.zoom + v.y;
          return Array.from(c.getContext('2d')?.getImageData(sx * ratio, sy * ratio, 1, 1).data ?? []).slice(0, 3);
        },
        { ...vp, o: BOARD_ORIGIN },
      ),
    )
    .toEqual([0xf2, 0xa3, 0x3a]);
});

test('an invalid score is refused with a clear message, from the editor and from REST', async ({ page, request }) => {
  const boardId = await open(page, request);
  await page.getByTestId('card-r1').click({ modifiers: ['Meta'] });
  await score(page, 'Impact', '7');
  await expect(page.getByTestId('type-field-error')).toHaveText('Impact must be a whole number from 1 to 5');
  await score(page, 'Impact', '2.5');
  await expect(page.getByTestId('type-field-error')).toContainText('whole number');
  expect((await getBoard(request, boardId)).cards[0]?.typeData).toBeUndefined();

  for (const bad of [0, 6, 2.5]) {
    const res = await request.post(`${API}/api/boards/${boardId}/commands`, {
      data: {
        command: {
          type: 'card.update',
          cardId: 'r1',
          patch: { typeData: { risk: { v: '1', data: { likelihood: bad } } } },
        },
        actor: admin,
      },
    });
    expect(res.status()).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('Likelihood must be a whole number from 1 to 5');
  }
  // The undo flag only skips reactions: it is no way around the check.
  const flagged = await request.post(`${API}/api/boards/${boardId}/commands`, {
    data: {
      command: { type: 'card.update', cardId: 'r1', patch: { typeData: { risk: { v: '1', data: { impact: 99 } } } } },
      actor: admin,
      undo: true,
    },
  });
  expect(flagged.status()).toBe(400);
  expect((await getBoard(request, boardId)).cards[0]?.typeData).toBeUndefined();
});

// The mirror guard (e2e/helpers.ts) over a custom card type's own face: risk draws its front at Mid and Close.
test.describe('nothing on a custom face shows on its back', () => {
  for (const zoom of ['Mid', 'Close'] as const) {
    test(`the risk face at ${zoom}`, async ({ page, request }) => {
      await open(page, request);
      await page.getByRole('button', { name: zoom, exact: true }).click();
      await cameraSettled(page);
      await expect(page.getByTestId('card-r1').getByTestId('risk-score')).toHaveCount(2); // the Mid and the Close look
      await page.getByTestId('card-r1').click();
      await expect(page.getByTestId('card-back-r1').getByTestId('risk-score')).toBeVisible();
      await expectNoFrontOnBack(page, 'card-r1');
    });
  }

  // Proof that the guard bites: a mark on the test face that hangs over the card's edge and keeps itself visible (as a
  // face's own CSS could) must fail it.
  test('an overhanging mark that stays visible fails the guard', async ({ page, request }) => {
    await open(page, request);
    await page.getByTestId('card-r1').click();
    await expect(page.getByTestId('card-back-r1')).toBeVisible();
    await expectNoFrontOnBack(page, 'card-r1');
    await page
      .getByTestId('card-r1')
      .getByTestId('risk-score')
      .first()
      .evaluate((el) => {
        const mark = document.createElement('span');
        mark.className = 'overhang-mark';
        mark.textContent = 'Overhang';
        // Placed like the New flag (9 px above the card's top edge), but with a visibility of its own.
        Object.assign(mark.style, {
          position: 'absolute',
          top: '-9px',
          left: '10px',
          zIndex: '2',
          visibility: 'visible',
          background: '#d64545',
        });
        el.closest('.card')?.append(mark);
      });
    await expect(expectNoFrontOnBack(page, 'card-r1')).rejects.toThrow(/overhang-mark/);
  });
});

test('undo restores the previous score', async ({ page, request }) => {
  const boardId = await open(page, request);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('card-r1').click({ modifiers: ['Meta'] });
  await score(page, 'Likelihood', '3');
  await score(page, 'Impact', '4');
  await expect
    .poll(async () => (await getBoard(request, boardId)).cards[0]?.typeData?.risk?.data)
    .toEqual({ likelihood: 3, impact: 4 });
  // And this page has drawn it: the Impact field remounts with the value the card holds, so a 5 typed before the 4
  // arrives here is replaced by the 4 (the server has the change a moment before the page renders it).
  await expect(page.getByTestId('card-r1').getByTestId('risk-score').last()).toContainText('12');
  await score(page, 'Impact', '5');
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.typeData?.risk?.data.impact).toBe(5);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('card-r1').getByTestId('risk-score').last()).toHaveAttribute('data-band', 'High');

  await page.keyboard.press('Meta+z');
  await expect
    .poll(async () => (await getBoard(request, boardId)).cards[0]?.typeData?.risk?.data)
    .toEqual({ likelihood: 3, impact: 4 });
  const front = page.getByTestId('card-r1').getByTestId('risk-score').last();
  await expect(front).toContainText('12');
  await expect(front).toHaveAttribute('data-band', 'Medium');
});
