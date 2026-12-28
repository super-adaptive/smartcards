import { expect, test } from './fixtures';
import { cardNode, command, getBoard, seedBoard, uniqueBoardId } from './helpers';

async function seed(request: Parameters<typeof seedBoard>[0], boardId: string) {
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'valueCard.add',
    laneId: 'lane-1',
    valueCard: { id: 'v1', title: 'Ship it' },
  });
  for (const [i, id] of ['a', 'b', 'c'].entries()) {
    await command(request, boardId, {
      type: 'card.create',
      card: { id, laneId: 'lane-1', title: id.toUpperCase(), x: 40 + i * 260, y: 40, valueCardIds: ['v1'] },
    });
  }
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'loose', laneId: 'lane-1', title: 'Loose', x: 40, y: 200 },
  });
}

test('done one by one achieves the goal automatically, and undo takes it back', async ({ page, request }) => {
  const boardId = uniqueBoardId('vclinks');
  await seed(request, boardId);
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-a')).toBeVisible();
  await expect(page.getByTestId('vc-linked-v1')).toHaveText('0/3 cards');

  for (const id of ['a', 'b']) await page.getByTestId(`card-${id}`).click({ modifiers: ['Alt'] });
  await expect(page.getByTestId('vc-linked-v1')).toHaveText('2/3 cards');
  expect((await getBoard(request, boardId)).lanes[0]?.valueCards[0]?.achieved).toBeNull();

  await page.getByTestId('card-c').click({ modifiers: ['Alt'] });
  await expect
    .poll(async () => (await getBoard(request, boardId)).lanes[0]?.valueCards[0]?.achieved !== null)
    .toBe(true);
  expect((await getBoard(request, boardId)).lanes[0]?.valueCards[0]?.auto).toBe(true);
  await expect(page.getByTestId('vc-v1')).toHaveClass(/achieved|vcard-compact/);

  // One undo step takes the card and the goal back together.
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => {
      const b = await getBoard(request, boardId);
      return [b.lanes[0]?.valueCards[0]?.achieved, b.cards.find((c) => c.id === 'c')?.statusId];
    })
    .toEqual([null, 'not-started']);
});

test('hovering a value card dims the unlinked cards', async ({ page, request }) => {
  const boardId = uniqueBoardId('vchover');
  await seed(request, boardId);
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-a')).toBeVisible();
  await page.getByTestId('vc-v1').hover();
  await expect(cardNode(page, boardId, 'loose')).toHaveClass(/dimmed/);
  await expect(cardNode(page, boardId, 'a')).not.toHaveClass(/dimmed/);
  await page.mouse.move(900, 600);
  await expect(cardNode(page, boardId, 'loose')).not.toHaveClass(/dimmed/);
});
