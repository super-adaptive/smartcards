// Sign-in is always on: the page, the password rules and what a signed-in role sees. None of this uses the saved
// states of the setup project (e2e/auth.setup.ts); each test signs in on its own, in a browser with no cookie.

import { ACCOUNTS, authHeaders, SEED_PASSWORD, SERVERS } from './auth';
import { expect, request as playwrightRequest, test } from './fixtures';
import { API, uniqueBoardId } from './helpers';

test.use({ storageState: { cookies: [], origins: [] } });

const WEB = `http://localhost:${SERVERS.main.web}`;

/** Fills the sign-in page and presses its button. */
async function signInPage(page: import('@playwright/test').Page, email: string, password: string) {
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('opening the app without a cookie shows the sign-in page', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/auth\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByLabel('E-mail')).toBeVisible();
});

test('a wrong password is refused with one plain line', async ({ page }) => {
  await page.goto('/auth/login');
  await signInPage(page, ACCOUNTS.ann.email, 'not the password');
  await expect(page.getByRole('alert')).toHaveText('E-mail or password is wrong.');
  await expect(page).toHaveURL(/\/auth\/password|\/auth\/login/);
});

test("Ann's password lands on the Overview, with her name on the account badge", async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/auth\/login/);
  await signInPage(page, ACCOUNTS.ann.email, SEED_PASSWORD);
  await expect(page.getByRole('heading', { name: 'Smartcards' })).toBeVisible();
  await expect(page.locator('.account .me')).toHaveText('Ann Visser');
});

test('a new account chooses its password, and can change it again from the badge', async ({ page }) => {
  // The admin makes the account over the API, signed in the same way (a token cannot: the admin API wants a session).
  const admin = await playwrightRequest.newContext();
  const origin = { origin: WEB };
  const signedIn = await admin.post(`${API}/auth/password`, {
    data: { email: ACCOUNTS.admin.email, password: SEED_PASSWORD, returnTo: '/' },
    headers: origin,
    maxRedirects: 0,
  });
  expect(signedIn.status()).toBe(303);
  const email = `${uniqueBoardId('pw')}@example.test`;
  const first = 'first-password-2027';
  const chosen = 'chosen-password-2027';
  const changed = 'changed-password-2027';
  const made = await admin.post(`${API}/api/admin/users`, {
    data: { email, name: 'Pat Password', password: first, kind: 'member' },
    headers: origin,
  });
  expect(made.status()).toBe(201);
  await admin.dispose();

  await page.goto('/auth/login');
  await signInPage(page, email, first);
  // The first sign-in of an account someone else gave a password goes to choosing its own.
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('Current password').fill(first);
  await page.getByLabel('New password', { exact: true }).fill(chosen);
  await page.getByLabel('New password again').fill(chosen);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.locator('.account .me')).toHaveText('Pat Password');

  await page.getByTestId('account-menu-button').click();
  await page.getByTestId('account-menu-password').click();
  const dialog = page.getByRole('dialog', { name: 'Change password' });
  await dialog.getByLabel('Current password').fill(chosen);
  await dialog.getByLabel('New password', { exact: true }).fill(changed);
  await dialog.getByLabel('Repeat new password').fill(changed);
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('status')).toContainText('Password changed');

  // Signing out and in again takes the new password only.
  await page.request.post(`${API}/auth/logout`, { headers: origin, failOnStatusCode: false });
  await page.context().clearCookies();
  await page.goto('/auth/login');
  await signInPage(page, email, chosen);
  await expect(page.getByRole('alert')).toHaveText('E-mail or password is wrong.');
  await signInPage(page, email, changed);
  await expect(page.locator('.account .me')).toHaveText('Pat Password');
});

test('the viewer sees a board without any write control', async ({ page }) => {
  // A canvas and board the viewer can read, found with the viewer's own token (the setup project made it).
  const api = await playwrightRequest.newContext({ extraHTTPHeaders: authHeaders('viewer') });
  const boards = (await (await api.get(`${API}/api/boards`)).json()) as {
    id: string;
    canvasId: string;
    type: string;
  }[];
  await api.dispose();
  const board = boards.find((b) => b.type === 'main');
  if (!board) throw new Error('the viewer sees no main board');
  await page.goto('/auth/login');
  await signInPage(page, ACCOUNTS.viewer.email, SEED_PASSWORD);
  await expect(page.locator('.account .me')).toHaveText('Hannah Bakker');
  await page.goto(`/?canvas=${encodeURIComponent(board.canvasId)}&board=${encodeURIComponent(board.id)}`);
  await expect(page.getByTestId(`board-frame-${board.id}`)).toBeVisible();
  await page.getByTestId('account-menu-button').click();
  await expect(page.getByRole('menuitem', { name: 'Users', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (const name of ['+ Lane', '+ Column', '+ Area', 'Settings', 'Groups']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
});

test('ten wrong passwords, and the eleventh attempt is refused with the 429 text', async ({ page }) => {
  // An e-mail of its own, so no other test is locked out; loopback peers are counted by e-mail only.
  const email = `${uniqueBoardId('guess')}@example.test`;
  await page.goto('/auth/login');
  for (let i = 0; i < 10; i++) {
    await signInPage(page, email, `wrong ${i}`);
    await expect(page.getByRole('alert')).toHaveText('E-mail or password is wrong.');
  }
  await signInPage(page, email, 'wrong again');
  await expect(page.getByRole('alert')).toHaveText(/^Too many failed sign-ins\. Try again in \d+ minutes?\.$/);
});
