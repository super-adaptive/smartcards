// Board access on the seeded Meridian Freight organisation (src/server/seed/meridian.ts), signed in as the person who
// holds each right (R23): Bob runs `network-fleet` with named editors only (Carol named), Ann runs
// `partner-ecosystem` and `customer-experience` (everyone may edit), Dana is the second canvas admin of `obeya`, Frank
// holds no role beyond member. Every test puts the seeded state back as it found it, since the main server's other
// specs share the organisation.

import { authHeaders, type E2eRole, storageStateFor } from './auth';
import { type Browser, expect, type Page, test } from './fixtures';
import { API, cardNode, stillFor } from './helpers';

/** A page signed in as `role`, on the main server. */
async function as(browser: Browser, role: E2eRole) {
  const context = await browser.newContext({ storageState: storageStateFor(role) });
  return context.newPage();
}

/** Opens a seeded board and zooms to Close, where its cards are drawn. */
async function openSeeded(page: Page, boardId: string, cardId: string) {
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId(`card-${cardId}`)).toBeVisible();
}

const boardOf = async (boardId: string) => {
  const res = await fetch(`${API}/api/boards/${boardId}`, { headers: authHeaders('admin') });
  return (await res.json()) as {
    cards: { id: string; statusId: string }[];
    access?: { admins: string[]; editors: string[]; editing: string };
  };
};
const statusOf = async (boardId: string, cardId: string) =>
  (await boardOf(boardId)).cards.find((c) => c.id === cardId)?.statusId;

/** Sends one board command with `role`'s token; throws when it is refused. */
async function send(role: E2eRole, boardId: string, command: unknown) {
  const res = await fetch(`${API}/api/boards/${boardId}/commands`, {
    method: 'POST',
    headers: { ...authHeaders(role), 'content-type': 'application/json' },
    body: JSON.stringify({ command, actor: { kind: 'person', personId: 'ignored' } }),
  });
  if (!res.ok) throw new Error(`${JSON.stringify(command)} failed: ${res.status} ${await res.text()}`);
}

async function openSettingsTab(page: Page, tab: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Board settings' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: tab }).click();
  return dialog;
}

test('a member who is not a named editor sees the board read-only; a named editor edits it', async ({ browser }) => {
  const frank = await as(browser, 'frank');
  await openSeeded(frank, 'network-fleet', 'nf-1');
  const before = await statusOf('network-fleet', 'nf-1');
  await expect(frank.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await expect(frank.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);

  const card = frank.getByTestId('card-nf-1');
  await card.click({ modifiers: ['Alt'] }); // would toggle Done
  await stillFor(() => statusOf('network-fleet', 'nf-1'), before, 'nothing was written');
  await expect(card).toHaveAttribute('data-status', before as string);
  await card.click({ modifiers: ['Meta'] });
  const modal = frank.getByRole('dialog');
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel('Title')).not.toBeEditable();
  await expect(modal.getByRole('button', { name: /^Status:/ })).toBeDisabled();
  await frank.keyboard.press('Escape');

  const carol = await as(browser, 'carol');
  try {
    await openSeeded(carol, 'network-fleet', 'nf-1');
    await carol.getByTestId('card-nf-1').click({ modifiers: ['Alt'] });
    await expect.poll(() => statusOf('network-fleet', 'nf-1')).not.toBe(before);
    await carol.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => statusOf('network-fleet', 'nf-1')).toBe(before);
    await carol.getByTestId('card-nf-1').click({ modifiers: ['Meta'] });
    await expect(carol.getByRole('dialog').getByLabel('Title')).toBeEditable();
  } finally {
    // The seed as it was, should the test have stopped before the undo.
    if ((await statusOf('network-fleet', 'nf-1')) !== before) {
      await send('carol', 'network-fleet', { type: 'card.setStatus', cardId: 'nf-1', statusId: before });
    }
  }
});

test('a board turned to named editors only goes read-only on an open page, without a reload', async ({ browser }) => {
  const frank = await as(browser, 'frank');
  await openSeeded(frank, 'partner-ecosystem', 'pe-1');
  await expect(frank.getByRole('button', { name: '+ Lane' })).toBeVisible();
  const handles = cardNode(frank, 'partner-ecosystem', 'pe-1').locator('.react-flow__handle');
  await expect(handles.and(frank.locator(':not(.handle-off)'))).toHaveCount(2);

  const ann = await as(browser, 'ann');
  await openSeeded(ann, 'partner-ecosystem', 'pe-1');
  try {
    const access = await openSettingsTab(ann, 'Access');
    // The radio is checked by the board's answer, not by the click (the change is sent at once).
    await access.getByRole('radio', { name: 'Named editors only' }).click();
    await expect(access.getByRole('radio', { name: 'Named editors only' })).toBeChecked();
    await expect.poll(async () => (await boardOf('partner-ecosystem')).access?.editing).toBe('named');

    await expect(frank.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
    // The dots a relation is dragged from are switched off for whoever may not write.
    await expect(handles.and(frank.locator('.handle-off'))).toHaveCount(2);
  } finally {
    await send('ann', 'partner-ecosystem', { type: 'board.setEditing', editing: 'everyone' });
  }
});

test("the only board admin can't remove herself", async ({ browser }) => {
  const ann = await as(browser, 'ann');
  await openSeeded(ann, 'customer-experience', 'ce-1');
  const access = await openSettingsTab(ann, 'Access');
  const row = access.getByTestId('admin-row-u-ann');
  await expect(row).toContainText('Ann Visser');
  await expect(row.getByRole('button', { name: 'Remove' })).toBeDisabled();
  await expect(row.getByRole('button', { name: 'Remove' })).toHaveAttribute(
    'title',
    'A board keeps at least one board admin',
  );
});

test("the organisation admin's override opens another's board settings until it is stopped", async ({ page }) => {
  await openSeeded(page, 'network-fleet', 'nf-1');
  // Without the override the organisation admin is a viewer here.
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
  try {
    await page.getByTestId('account-menu-button').click();
    await page.getByTestId('account-menu').getByRole('menuitem', { name: 'Emergency override…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Emergency override' });
    await expect(dialog.getByRole('button', { name: 'Switch on' })).toBeDisabled();
    await dialog.getByLabel('Reason').fill('Bob is away and the fleet board needs a new editor');
    await dialog.getByRole('button', { name: 'Switch on' }).click();
    await expect(dialog).toHaveCount(0);
    const banner = page.getByTestId('override-banner');
    await expect(banner).toContainText(/^Override on until \d\d:\d\d/);

    const access = await openSettingsTab(page, 'Access');
    await access.getByRole('group', { name: 'Named editors' }).getByLabel('Person to add').selectOption('u-frank');
    await access.getByRole('group', { name: 'Named editors' }).getByRole('button', { name: 'Add person' }).click();
    await expect(access.getByTestId('editor-row-u-frank')).toContainText('Frank Mulder');
    await expect.poll(async () => (await boardOf('network-fleet')).access?.editors).toContain('u-frank');
    await access.getByTestId('editor-row-u-frank').getByRole('button', { name: 'Remove' }).click();
    await expect.poll(async () => (await boardOf('network-fleet')).access?.editors).toEqual(['u-carol']);
    await page.getByRole('button', { name: 'Close settings' }).click();

    await banner.getByRole('button', { name: 'Stop' }).click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
  } finally {
    await fetch(`${API}/api/org/override`, { method: 'DELETE', headers: authHeaders('admin') });
    // The seed as it was, should the test have stopped before Frank came off: Bob, its board admin, takes him off.
    if ((await boardOf('network-fleet')).access?.editors.includes('u-frank')) {
      await send('bob', 'network-fleet', { type: 'board.removeEditor', userId: 'u-frank' });
    }
  }
});

test('a member makes canvases only under the createCanvas policy, boards under the createBoard policy', async ({
  page,
  browser,
}) => {
  // Under the default policies only an organisation admin makes canvases: Frank's Overview has no form.
  const frank = await as(browser, 'frank');
  await frank.goto('/');
  await expect(frank.getByTestId('canvas-card-obeya')).toBeVisible();
  await stillFor(() => frank.getByTestId('new-canvas').count(), 0, 'no New canvas for Frank');

  // Organisation settings take a session, not a token: the admin's page sends them.
  const setPolicy = (policy: 'createCanvas' | 'createBoard', value: string) =>
    page.request.put('/api/org/policies', { data: { policy, value } });
  const makeBoard = (role: E2eRole, canvasId: string) =>
    fetch(`${API}/api/boards`, {
      method: 'POST',
      headers: { ...authHeaders(role), 'content-type': 'application/json' },
      body: JSON.stringify({ id: `frank-${Date.now().toString(36)}`, title: 'Frank board', canvasId }),
    });
  let madeId: string | null = null;
  try {
    // The organisation admin lets members make canvases, on the Users tab.
    await page.goto('/?tab=users');
    const policy = page.getByTestId('policy-createCanvas');
    await policy.selectOption('members');
    await expect(policy).toHaveValue('members');
    await expect(policy).toBeEnabled();

    await frank.reload();
    await frank.getByLabel('Canvas name').fill(`Frank canvas ${Date.now().toString(36)}`);
    await frank.getByRole('button', { name: 'Create canvas' }).click();
    await frank.waitForURL(/\?canvas=/);
    madeId = new URL(frank.url()).searchParams.get('canvas');
    expect(madeId).toBeTruthy();

    // Board creation left to canvas admins: Frank is one on his own canvas and a member on `obeya`.
    expect((await setPolicy('createBoard', 'canvasAdmins')).ok()).toBe(true);
    expect((await makeBoard('frank', 'obeya')).status).toBe(403);
    expect((await makeBoard('frank', madeId as string)).status).toBe(201);
  } finally {
    await setPolicy('createBoard', 'members');
    await setPolicy('createCanvas', 'orgAdmins');
    if (madeId) {
      await fetch(`${API}/api/canvases/${encodeURIComponent(madeId)}/commands`, {
        method: 'POST',
        headers: { ...authHeaders('frank'), 'content-type': 'application/json' },
        body: JSON.stringify({ command: { type: 'canvas.delete' }, actor: { kind: 'person', personId: 'u-frank' } }),
      });
    }
  }
});
