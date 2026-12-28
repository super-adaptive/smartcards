// Card history and the audit export on the seeded Meridian Freight organisation, on the login server (access project):
// a released story-map card and a linked clone show where they came from, a viewer reads the same tab, and the audit
// export is for the organisation admin alone.

import { SERVERS, storageStateFor } from './auth';
import { type Browser, expect, type Page, test } from './fixtures';

test.setTimeout(90_000);

const API = `http://127.0.0.1:${SERVERS.access.api}`;

/** A page signed in as `role` on the access server. */
async function as(browser: Browser, role: 'ann' | 'viewer') {
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor(role, 'access'),
  });
  return context.newPage();
}

/** Opens a seeded board at Close, then the card's editor on its History tab. */
async function openHistory(page: Page, boardId: string, cardId: string) {
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const card = page.getByTestId(`card-${cardId}`);
  await expect(card).toBeVisible();
  await card.click({ modifiers: ['Meta'] });
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.locator('li.cm-history-item').first()).toBeVisible();
  return page.locator('li.cm-history-item');
}

test('a released story-map card says it moved here and keeps its older history from the map', async ({ browser }) => {
  const ann = await as(browser, 'ann');
  const items = await openHistory(ann, 'customer-experience', 'sm-1');
  await expect(items.filter({ hasText: 'Moved here from Customer Experience 2027: story map' })).toHaveCount(1);
  await expect(items.filter({ hasText: 'on Customer Experience 2027: story map' }).first()).toBeVisible();
  await expect(ann.getByText('No history yet.')).toHaveCount(0);
});

test('a clone shows where it was cloned and the history of the card it shows', async ({ browser }) => {
  const ann = await as(browser, 'ann');
  const items = await openHistory(ann, 'customer-experience', 'k-identity-ce');
  await expect(items.filter({ hasText: 'Cloned onto Customer Experience 2027' })).toHaveCount(1);
  await expect(
    items.filter({ hasText: 'Dana Peters' }).filter({ hasText: 'Created in Identity & access' }),
  ).toBeVisible();
});

test('a viewer reads the History tab', async ({ browser }) => {
  const hannah = await as(browser, 'viewer');
  const items = await openHistory(hannah, 'customer-experience', 'k-identity-ce');
  expect(await items.count()).toBeGreaterThan(1);
});

test('the audit export is ndjson for the organisation admin and refused for a member', async ({ browser }) => {
  const adminContext = await browser.newContext({ storageState: storageStateFor('admin', 'access') });
  const ok = await adminContext.request.get(`${API}/api/audit`);
  expect(ok.status()).toBe(200);
  expect(ok.headers()['content-type']).toContain('application/x-ndjson');
  const lines = (await ok.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { log: string });
  expect(lines.map((l) => l.log)).toEqual(expect.arrayContaining(['org', 'board', 'canvas']));

  const annContext = await browser.newContext({ storageState: storageStateFor('ann', 'access') });
  const refused = await annContext.request.get(`${API}/api/audit`);
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain('your role does not allow this');
});
