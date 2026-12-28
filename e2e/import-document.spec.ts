// Importing a document (#54) in a real browser, on the login server (access project): Ann (a member) pastes a roadmap
// into "Import document…" from the canvas menu, previews it, confirms, and the board appears with its lanes, goals and
// cards; importing it again into that board from the decorator previews as unchanged. Each test has a canvas of its own.

import { boardOf, changesOf, post } from './access-helpers';
import { SERVERS, storageStateFor } from './auth';
import { type Browser, expect, test } from './fixtures';
import { cameraSettled, uniqueBoardId } from './helpers';

test.setTimeout(60_000);

const ROADMAP = [
  '# Roadmap',
  '',
  '## Wave 1',
  '**Payments**',
  '| Ticket | Description | After | Status |',
  '|---|---|---|---|',
  '| R-1 | Card checkout | | Done |',
  '| R-2 | Refunds | R-1 | In progress |',
  '',
  '## Wave 2',
  '**Search**',
  '| Ticket | Description | After | Status |',
  '|---|---|---|---|',
  '| R-3 | Search by order | R-2 | Not started |',
  '| R-4 | Saved searches \\| filters | R-3 | Someday |',
].join('\n');

async function as(browser: Browser, role: 'ann') {
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor(role, 'access'),
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1600, height: 900 });
  return page;
}

test('paste, preview and confirm: the board appears, and importing it again changes nothing', async ({
  page: admin,
  browser,
}) => {
  const canvasId = uniqueBoardId('imp');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const ann = await as(browser, 'ann');
  await ann.goto(`/?canvas=${canvasId}`);
  await expect(ann.locator('.react-flow__pane')).toBeVisible();
  await cameraSettled(ann);

  // The canvas menu, on the empty canvas.
  const pane = await ann.locator('.react-flow__pane').boundingBox();
  if (!pane) throw new Error('no pane');
  await ann.mouse.click(pane.x + pane.width / 2, pane.y + pane.height / 2, { button: 'right' });
  await ann.getByRole('menuitem', { name: 'Import document…', exact: true }).click();
  const dialog = ann.getByTestId('import-document-dialog');
  await expect(dialog).toBeVisible();
  const title = `Roadmap ${canvasId}`;
  await dialog.getByLabel('Board title').fill(title);
  await dialog.getByLabel('Markdown').fill(ROADMAP);

  // The preview: two lanes, two goals, four cards, three relations, and the unknown status named; nothing written yet.
  await dialog.getByRole('button', { name: 'Preview' }).click();
  const summary = dialog.getByTestId('import-summary');
  await expect(summary).toContainText('2 lanes (2 new): Wave 1, Wave 2');
  await expect(summary).toContainText('2 goals (2 new)');
  await expect(summary).toContainText('Cards: 4 new, 0 updated, 0 unchanged');
  await expect(summary).toContainText('Relations: 3 new, 0 removed, 0 unchanged');
  await expect(dialog.getByTestId('import-warnings')).toContainText('unknown status "Someday"');
  await expect(dialog.getByLabel('Title column')).toHaveValue('Description');
  const boardId = `roadmap-${canvasId}`;
  expect((await ann.request.get(`/api/boards/${boardId}`)).status()).toBe(404);

  await dialog.getByRole('button', { name: 'Confirm import' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(ann.getByTestId(`board-frame-${boardId}`)).toBeVisible();
  const board = await boardOf(ann, boardId);
  expect(board.lanes.map((l) => l.title)).toEqual(['Wave 1', 'Wave 2']);
  expect(board.lanes.map((l) => l.valueCards.map((v) => v.title))).toEqual([['Payments'], ['Search']]);
  expect(board.cards.map((c) => [c.key, c.title]).sort()).toEqual([
    ['R-1', 'Card checkout'],
    ['R-2', 'Refunds'],
    ['R-3', 'Search by order'],
    ['R-4', 'Saved searches | filters'],
  ]);
  expect(board.relations.filter((r) => r.typeId === 'needs')).toHaveLength(3);
  expect((await changesOf(ann, boardId)).filter((e) => e.command.type === 'batch')).toHaveLength(1);

  // Again, into the board from its decorator: nothing to do, so nothing to confirm.
  await ann.getByTestId('board-decorator').getByTestId('import-document').click();
  const again = ann.getByTestId('import-document-dialog');
  await again.getByLabel('Markdown').fill(ROADMAP);
  await again.getByRole('button', { name: 'Preview' }).click();
  await expect(again.getByTestId('import-summary')).toContainText('Cards: 0 new, 0 updated, 4 unchanged');
  await expect(again.getByRole('button', { name: 'Confirm import' })).toBeDisabled();
  await ann.keyboard.press('Escape');
  await expect(again).toHaveCount(0);
  await ann.context().close();
});
