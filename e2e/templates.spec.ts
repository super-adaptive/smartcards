// Board templates: "+ Board" with a template, the Created-from line, Save as template…, the Templates tab. The
// organisation admin (the access project's default state) manages them; member Ann sees none of it.

import { post } from './access-helpers';
import { SERVERS, storageStateFor } from './auth';
import { type Browser, expect, type Page, test } from './fixtures';
import { cameraSettled, frame, uniqueBoardId } from './helpers';

async function open(page: Page, canvasId: string) {
  await page.goto(`/?canvas=${canvasId}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await cameraSettled(page);
}

async function as(browser: Browser, role: 'ann' | 'admin') {
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor(role, 'access'),
  });
  return context.newPage();
}

/** A canvas with one board, made by the page's session. */
async function seed(page: Page, canvasId: string) {
  await post(page, '/api/canvases', { id: canvasId, name: canvasId });
  await post(page, '/api/boards', { id: `${canvasId}-a`, title: `${canvasId}-a`, canvasId });
}

const drop = (page: Page, path: string) => page.request.delete(path, { timeout: 5000 });

test('+ Board from the Act & Respond template, then Save as template and manage it', async ({ page }) => {
  const canvasId = uniqueBoardId('tpl');
  await seed(page, canvasId);
  const title = `Respond ${canvasId}`;
  const boardId = `respond-${canvasId}`;
  const templateName = `MT ${canvasId}`;
  let templateId: string | undefined;
  try {
    await open(page, canvasId);
    await page.getByTestId('new-board').click();
    await page.getByLabel('Template').selectOption({ label: 'Act & Respond' });
    await page.getByLabel('Board name').fill(title);
    await page.keyboard.press('Enter');
    await expect(frame(page, boardId)).toBeVisible();
    const board = (await (await page.request.get(`/api/boards/${boardId}`)).json()) as { lanes: { title: string }[] };
    expect(board.lanes.map((l) => l.title)).toEqual(['Inbox', 'Actions', 'Decisions', 'Context', 'Retro']);

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Board settings' });
    await expect(dialog.getByText('Created from template "Act & Respond" (v1)')).toBeVisible();

    await dialog.getByRole('button', { name: 'Save as template…' }).click();
    const save = page.getByRole('dialog', { name: 'Save as template' });
    await save.getByLabel('Name').fill(templateName);
    await save.getByLabel('Description').fill('Made in e2e');
    await save.getByRole('button', { name: 'Save template' }).click();
    await expect(save).toBeHidden();
    const list = (await (await page.request.get('/api/templates')).json()) as {
      id: string;
      name: string;
    }[];
    templateId = list.find((t) => t.name === templateName)?.id;
    expect(templateId).toBeDefined();

    // It shows in the Templates tab and in the "+ Board" select.
    await page.goto('/?tab=templates');
    await expect(page.getByRole('tab', { name: 'Templates' })).toHaveAttribute('aria-selected', 'true');
    const row = page.getByRole('listitem').filter({ hasText: templateName });
    await expect(row).toBeVisible();
    await expect(page.getByRole('listitem').first()).toContainText('Built in');
    await row.getByRole('button', { name: `Edit ${templateName}` }).click();
    // The row no longer reads as the template while its form is open, so the form is found on the page.
    await page.getByLabel('Name').fill(`${templateName} 2`);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('listitem').filter({ hasText: `${templateName} 2` })).toBeVisible();

    await open(page, canvasId);
    await page.getByTestId('new-board').click();
    await expect(page.getByLabel('Template').getByRole('option', { name: `${templateName} 2` })).toBeAttached();

    await page.goto('/?tab=templates');
    const again = page.getByRole('listitem').filter({ hasText: `${templateName} 2` });
    await again.getByRole('button', { name: `Delete ${templateName} 2` }).click();
    await expect(again.getByText(`Boards made from it keep their setup.`)).toBeVisible();
    await again.getByRole('button', { name: `Confirm deleting ${templateName} 2` }).click();
    await expect(again).toHaveCount(0);
    templateId = undefined;
  } finally {
    await drop(page, `/api/boards/${boardId}`);
    if (templateId) await drop(page, `/api/templates/${templateId}`);
  }
});

test('a member sees no Templates tab and no Save as template', async ({ browser, page }) => {
  const canvasId = uniqueBoardId('tpl-ann');
  await seed(page, canvasId);
  const ann = await as(browser, 'ann');
  const boardId = `anns-${canvasId}`;
  try {
    await ann.goto('/?tab=templates');
    await expect(ann.getByTestId('overview')).toBeVisible();
    await expect(ann.getByRole('tab', { name: 'Templates' })).toHaveCount(0);

    await open(ann, canvasId);
    await ann.getByTestId('new-board').click();
    await ann.getByLabel('Template').selectOption({ label: 'Act & Respond' });
    await ann.getByLabel('Board name').fill(`Anns ${canvasId}`);
    await ann.keyboard.press('Enter');
    await expect(frame(ann, boardId)).toBeVisible();
    await ann.getByRole('button', { name: 'Settings', exact: true }).click();
    const dialog = ann.getByRole('dialog', { name: 'Board settings' });
    await expect(dialog.getByText('Created from template "Act & Respond" (v1)')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save as template…' })).toHaveCount(0);
  } finally {
    await ann.context().close();
    await drop(page, `/api/boards/${boardId}`);
  }
});
