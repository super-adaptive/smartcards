import { expect, test } from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

test('renaming a status and changing its colour updates cards live', async ({ page, request }) => {
  const boardId = uniqueBoardId('set');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a', laneId: 'lane-1', title: 'Card a', x: 120, y: 100 },
  });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-a')).toContainText('Not started');

  await page.getByRole('button', { name: 'Settings' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Statuses' });
  const row = panel.getByTestId('status-row-not-started');
  await row.getByLabel('Name').fill('Fresh');
  await row.getByLabel('Colour').fill('#112233');
  await panel.getByRole('button', { name: /^Save/ }).click();

  await expect(page.getByTestId('card-a')).toContainText('Fresh');
  await expect(page.getByTestId('card-a')).not.toContainText('Not started');
  await expect
    .poll(async () => (await getBoard(request, boardId)).statuses.find((s) => s.id === 'not-started'))
    .toMatchObject({ name: 'Fresh', color: '#112233' });

  // Typing N inside the panel types text; it does not create a card.
  await row.getByLabel('Name').fill('');
  await row.getByLabel('Name').pressSequentially('nnn');
  expect((await getBoard(request, boardId)).cards).toHaveLength(1);
});

test('removing a status that cards use is refused inline and the edit stays', async ({ page, request }) => {
  const boardId = uniqueBoardId('set');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a', laneId: 'lane-1', title: 'Card a', x: 120, y: 100 },
  });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Settings' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Statuses' });
  await panel.getByTestId('status-row-not-started').getByRole('button', { name: 'Remove' }).click();
  await panel.getByRole('button', { name: /^Save/ }).click();
  await expect(panel.getByRole('alert')).toContainText('status "not-started" is used by 1 card');
  await expect(panel.getByTestId('status-row-not-started')).toHaveCount(0);
});

test('⌘, opens the settings dialog; Esc closes it and focus returns to the Settings button', async ({
  page,
  request,
}) => {
  const boardId = uniqueBoardId('set');
  await seedBoard(request, boardId);
  await page.goto(`/?board=${boardId}`);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();

  await page.keyboard.press('ControlOrMeta+Comma');
  const dialog = page.getByRole('dialog', { name: 'Board settings' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'Statuses' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await settings.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings).toBeFocused();
});

test('board shortcuts stay inert while the dialog is open', async ({ page, request }) => {
  const boardId = uniqueBoardId('set');
  await seedBoard(request, boardId);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'a', laneId: 'lane-1', title: 'Card a', x: 120, y: 100 },
  });
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  // Something of our own to undo: ⌥-click marks the card done.
  await page.getByTestId('card-a').click({ modifiers: ['Alt'] });
  await expect.poll(async () => (await getBoard(request, boardId)).cards[0]?.statusId).toBe('done');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Board settings' });
  await expect(dialog).toBeVisible();

  // With focus inside the dialog and with focus lost to <body> (after a field blurs).
  await page.mouse.move(400, 300);
  await page.keyboard.press('n');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('Shift+Digit1');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('n');
  await page.keyboard.press('f');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(dialog).toBeVisible();
  const after = await getBoard(request, boardId);
  expect(after.cards.map((c) => [c.id, c.statusId])).toEqual([['a', 'done']]);
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toHaveClass(/active/);
});

test('closing with unsaved edits shows an inline bar instead of a confirm', async ({ page, request }) => {
  const boardId = uniqueBoardId('set');
  await seedBoard(request, boardId);
  await page.goto(`/?board=${boardId}`);
  let dialogs = 0;
  page.on('dialog', (d) => {
    dialogs++;
    void d.dismiss();
  });
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Board settings' });
  const row = dialog.getByTestId('status-row-blocked');
  await row.getByLabel('Name').fill('Stuck');
  await expect(dialog.getByRole('tab', { name: 'Statuses' })).toHaveAttribute('data-dirty', '');

  // A backdrop click asks; Keep editing keeps the edit.
  await page.mouse.click(5, 5);
  const bar = dialog.getByRole('alert');
  await expect(bar).toContainText('Unsaved changes in Statuses');
  await bar.getByRole('button', { name: 'Keep editing' }).click();
  await expect(bar).toHaveCount(0);
  await expect(row.getByLabel('Name')).toHaveValue('Stuck');

  // Esc asks too; Discard closes and drops the edit.
  await row.getByLabel('Name').focus();
  await page.keyboard.press('Escape');
  await dialog.getByRole('alert').getByRole('button', { name: 'Discard' }).click();
  await expect(dialog).toHaveCount(0);
  expect(dialogs).toBe(0);
  expect((await getBoard(request, boardId)).statuses.find((s) => s.id === 'blocked')?.name).toBe('Blocked');
});
