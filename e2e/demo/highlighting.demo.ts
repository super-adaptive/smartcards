import { expect, type Locator, type Page, test } from '@playwright/test';
import { ADMIN, chooseNext, type Identity, jump, OFFSET, openPicker, signIn, viaProvider } from '../access-helpers';
import { cameraSettled, cardNode } from '../helpers';
import { CLONE, makeWorld, openChain } from '../highlighting-world';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-highlighting';
const DANA: Identity = { sub: 'demo-highlighting-dana', name: 'Dana Facilitator' };

/** Glides the cursor to a point of the locator (its centre unless `at` says where), pauses, then clicks there. */
async function glideClick(page: Page, target: Locator, at?: { x: number; y: number }, modifiers: 'Alt'[] = []) {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  const [x, y] = at ? [b.x + at.x, b.y + at.y] : [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y, { steps: 25 });
  await page.waitForTimeout(500);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(x, y);
  for (const key of modifiers) await page.keyboard.up(key);
}

/** Selects a card with a click on its title, then a second click turns it face up again (a click flips a card). */
async function selectFaceUp(page: Page, boardId: string, cardId: string) {
  const node = cardNode(page, boardId, cardId);
  await glideClick(page, node, { x: 60, y: 24 });
  await expect(node).toHaveClass(/selected/);
  await page.waitForTimeout(700);
  const b = await node.boundingBox();
  if (!b) throw new Error('not on screen');
  await page.mouse.click(b.x + 60, b.y + 24);
  await expect(page.getByTestId(`card-back-${cardId}`)).toBeHidden();
  await expect(node).toHaveClass(/selected/);
}

test('highlighting chains walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; Dana signs in once so she is an account.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  const w = await makeWorld(admin, CANVAS, 0.68); // the recording is 1,440 wide
  const chip = page.getByTestId('chain-chip');

  // 1. Dana, facilitating the check-in, opens the canvas: Payments, Invoicing and the Release train.
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?board=${w.a}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await openChain(page, w);
  await page.mouse.move(720, 900);
  await caption(page, 'Three boards: a link from Payments to Invoicing, and a clone on the Release train', 3400);

  // 2. She selects "API keys": its whole chain lights up, on all three boards.
  await selectFaceUp(page, w.a, 'r');
  await expect(cardNode(page, w.a, 'b0')).toHaveClass(/chain-root/);
  await expect(cardNode(page, w.h, CLONE)).toHaveClass(/chain-impacted/);
  await page.mouse.move(720, 900, { steps: 15 });
  await caption(page, 'Select a card: its whole chain lights up, across boards and clones', 3400);
  await caption(page, 'Red ring: a root block. Red tint: what it holds up', 3400);

  // 3. The chip counts the chain and walks the root blocks.
  await expect(chip).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
  await glideClick(page, chip);
  await cameraSettled(page);
  await caption(page, 'The chain chip counts it and jumps to each root block', 3000);
  await glideClick(page, chip);
  await cameraSettled(page);
  await caption(page, 'The selection stays while the view moves', 2800);

  // 4. Back to the three boards; the clone of "Billing service" on the Release train lights the same chain.
  await openPicker(page);
  await jump(page, 'Chain');
  await selectFaceUp(page, w.h, CLONE);
  await expect(cardNode(page, w.a, 'r')).toHaveClass(/chain-root/);
  await page.mouse.move(720, 900, { steps: 15 });
  await caption(page, 'A clone is its card: selecting it shows the same chain', 3200);

  // 5. The vendor contract is signed: ⌥-click marks it Done, and its ring goes.
  await glideClick(page, cardNode(page, w.a, 'b0'), { x: 60, y: 24 }, ['Alt']);
  await expect(cardNode(page, w.a, 'b0')).not.toHaveClass(/chain-root/);
  await expect(chip).toHaveText('Chain: 4 cards on 3 boards · 1 root block');
  await page.mouse.move(720, 900, { steps: 15 });
  await caption(page, 'Done with ⌥-click: the ring goes live, one root block left', 3400);

  // 6. Zoomed out to Far, the card shapes keep the marks.
  await page.getByRole('button', { name: 'Far', exact: true }).click();
  await cameraSettled(page);
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  await caption(page, 'Zoomed out, the card shapes keep the ring and the tint', 3400);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/highlighting.webm');
});
