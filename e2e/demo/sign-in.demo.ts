import { expect, test } from '@playwright/test';
import { ACCOUNTS, SEED_PASSWORD } from '../auth';
import { caption, showCursor } from './captions';

// Phase 3a: sign-in is always on. Records the sign-in page, the member's view of the Obeya canvas, the viewer who can
// change nothing, and the admin who creates a user whose initial password must be changed. Signed out at the start.
test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(240_000);

const NEW_USER = { email: 'demo.newcomer@example.test', name: 'Nina Newcomer', initial: 'first-day-password-1' };
const NEW_PASSWORD = 'my-own-password-2027';

async function signInAs(page: import('@playwright/test').Page, who: { email: string; name: string }, password: string) {
  await page.getByLabel('E-mail').fill(who.email);
  await page.waitForTimeout(500);
  await page.getByLabel('Password').fill(password);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('sign-in demo', async ({ page }) => {
  await showCursor(page);

  // The sign-in page: a canvas link no longer opens anything without a session.
  await page.goto('/?canvas=obeya');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await caption(page, 'Sign-in is always on: every visit starts here', 2600);

  // Ann, a member, lands on the Obeya canvas.
  await signInAs(page, ACCOUNTS.ann, SEED_PASSWORD);
  await expect(page.locator('.account .me')).toHaveText(ACCOUNTS.ann.name);
  await expect(page.getByTestId('rf__wrapper').or(page.locator('.react-flow')).first()).toBeVisible();
  await caption(page, 'Ann is a member: she works on the Obeya 2027 canvas', 3000);
  await page.getByTestId('account-menu-button').click();
  await caption(page, 'The account menu: My tokens, Change password, Sign out', 2600);
  await page.getByTestId('account-menu').getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/auth\/signed-out/);
  await caption(page, 'Signed out', 1500);

  // Hannah, a viewer, sees everything and can change nothing.
  await page.goto('/?canvas=obeya');
  await signInAs(page, ACCOUNTS.viewer, SEED_PASSWORD);
  await expect(page.locator('.account .me')).toHaveText(ACCOUNTS.viewer.name);
  await expect(page.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await caption(page, 'Hannah is a viewer: she sees the room but has no write controls', 3200);
  await page.getByTestId('account-menu-button').click();
  await page.getByTestId('account-menu').getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/auth\/signed-out/);

  // The organisation admin creates a user.
  await page.goto('/?canvas=obeya');
  await signInAs(page, ACCOUNTS.admin, SEED_PASSWORD);
  await expect(page.locator('.account .me')).toHaveText(ACCOUNTS.admin.name);
  await page.getByTestId('account-menu-button').click();
  await page.getByTestId('account-menu').getByRole('menuitem', { name: 'Users', exact: true }).click();
  const dialog = page.getByTestId('overview');
  await expect(page.getByRole('tab', { name: 'Users' })).toHaveAttribute('aria-selected', 'true');
  await caption(page, 'The organisation admin opens Users', 2000);
  await dialog.getByRole('button', { name: 'New user' }).click();
  const form = dialog.getByRole('form', { name: 'New user' });
  await form.getByLabel('E-mail').fill(NEW_USER.email);
  await form.getByLabel('Name').fill(NEW_USER.name);
  await form.getByLabel('Initial password').fill(NEW_USER.initial);
  await caption(page, 'E-mail, name and an initial password', 2200);
  await form.getByRole('button', { name: 'Create user' }).click();
  await expect(dialog.getByText(NEW_USER.name).first()).toBeVisible();
  await caption(page, 'The account exists', 1800);
  await page.keyboard.press('Escape');
  await page.getByTestId('account-menu-button').click();
  await page.getByTestId('account-menu').getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/auth\/signed-out/);

  // The new user must choose their own password before anything else.
  await page.goto('/auth/login');
  await signInAs(page, NEW_USER, NEW_USER.initial);
  await expect(page.getByRole('heading', { name: /password/i })).toBeVisible();
  await caption(page, 'The initial password works once: Nina must choose her own first', 3000);
  await page.getByLabel('Current password').fill(NEW_USER.initial);
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel('New password again').fill(NEW_PASSWORD);
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.locator('.account .me')).toHaveText(NEW_USER.name);
  await caption(page, 'Now she is in', 2500);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/sign-in.webm');
});
