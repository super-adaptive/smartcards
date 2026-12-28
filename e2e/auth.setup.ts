// Signs in once per role on every e2e server (R16): through the sign-in page on the web origin, then
// `POST /auth/password` on the API origin, so the saved state holds both session cookies, and a personal token for the
// REST calls that must carry an agent actor. The files are e2e/.auth/<role>.json and <role>.token (<server>-<role>.*
// for the servers other than the main one); e2e/.auth/ is git-ignored.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { ACCOUNTS, AUTH_DIR, ROLES, SEED_PASSWORD, SERVERS, storageStateFor, tokenFile } from './auth';

mkdirSync(AUTH_DIR, { recursive: true });

for (const [server, ports] of Object.entries(SERVERS) as [keyof typeof SERVERS, { api: number; web: number }][]) {
  for (const role of ROLES) {
    test(`sign in as ${role} on ${server}`, async ({ browser }) => {
      const web = `http://localhost:${ports.web}`;
      const api = `http://127.0.0.1:${ports.api}`;
      const who = ACCOUNTS[role];
      const context = await browser.newContext({ baseURL: web });
      const page = await context.newPage();
      await page.goto('/auth/login');
      await page.getByLabel('E-mail').fill(who.email);
      await page.getByLabel('Password').fill(SEED_PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.locator('.account .me')).toHaveText(who.name);
      // The API origin is another host for cookies: its session is its own.
      const res = await context.request.post(`${api}/auth/password`, {
        data: { email: who.email, password: SEED_PASSWORD, returnTo: '/' },
        headers: { origin: web },
        maxRedirects: 0,
      });
      expect(res.status()).toBe(303);
      const made = await context.request.post(`${api}/api/tokens`, {
        data: { name: `e2e ${role}` },
        headers: { origin: web },
      });
      expect(made.status()).toBe(201);
      writeFileSync(tokenFile(role, server), ((await made.json()) as { secret: string }).secret);
      await context.storageState({ path: storageStateFor(role, server) });
      await context.close();
    });
  }
}
