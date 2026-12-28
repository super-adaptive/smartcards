import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  ADMIN,
  addBoardAdmin,
  addEditor,
  chooseNext,
  emailOf,
  OFFSET,
  post,
  removeBoardAdmin,
  setEditing,
  signIn,
  userIdOf,
  viaProvider,
} from '../access-helpers';
import { SEED_PASSWORD } from '../auth';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-access';
const STATUSES = ['not-started', 'in-progress', 'blocked', 'needs-decision', 'done'];
const LANES = ['Customer value', 'Delivery', 'Enablement'];
const BOARDS = [
  {
    id: 'demo-payments',
    title: 'Payments',
    cards: [
      'Refund flow for SEPA',
      'Card 3-D Secure retry',
      'Settlement report export',
      'Chargeback webhook',
      'Apple Pay onboarding',
      'Fraud rule tuning',
      'Ledger reconciliation',
      'Payout schedule per merchant',
      'Currency rounding fix',
    ],
  },
  {
    id: 'demo-platform',
    title: 'Platform',
    cards: [
      'Move queues to managed Kafka',
      'Rotate signing keys',
      'Per-tenant rate limits',
      'Audit log retention',
      'Blue/green deploys',
      'Postgres 17 upgrade',
      'Observability dashboards',
      'Cost report per team',
      'Disaster recovery drill',
      'Dependency scan in CI',
    ],
  },
];
const ERIN = { sub: 'demo-erin', name: 'Erin Edwards' };
const DANA = { sub: 'demo-dana', name: 'Dana Dev' };
const actor = { kind: 'person', personId: 'ignored' };

/** The canvas and its two boards, made by the admin: their canvas admin and board admin. Platform is for its named editors only, and has none. */
async function seed(admin: Page) {
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Delivery canvas' });
  for (const b of BOARDS) {
    await post(admin, '/api/boards', { id: b.id, title: b.title, canvasId: CANVAS });
    const send = (command: unknown) => post(admin, `/api/boards/${b.id}/commands`, { command, actor });
    for (const [i, title] of LANES.entries()) await send({ type: 'lane.create', lane: { id: `lane-${i + 1}`, title } });
    for (const [i, title] of b.cards.entries()) {
      await send({
        type: 'card.create',
        card: {
          id: `c${i + 1}`,
          laneId: `lane-${(i % 3) + 1}`,
          title,
          statusId: STATUSES[(i * 2 + (i % 3)) % STATUSES.length],
          x: 40 + Math.floor(i / 3) * 240,
          y: 30 + ((i * 7) % 3) * 8,
        },
      });
    }
  }
  await setEditing(admin, 'demo-platform', 'named');
}

type Point = { x: number; y: number };
async function cursor(page: Page): Promise<Point> {
  return page.evaluate(() => {
    const dot = document.getElementById('demo-cursor')?.style.transform.match(/-?[\d.]+/g);
    return dot ? { x: Number(dot[0]), y: Number(dot[1]) } : { x: 0, y: 0 };
  });
}
async function glide(page: Page, x: number, y: number, steps = 25, stepMs = 30) {
  const from = await cursor(page);
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
    await page.waitForTimeout(stepMs);
  }
}
async function glideTo(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  await glide(page, b.x + b.width / 2, b.y + b.height / 2);
}
async function press(page: Page, target: Locator, modifiers: ('Alt' | 'Meta')[] = []) {
  await glideTo(page, target);
  await target.click({ modifiers });
}

/** Opens a board of the canvas and fits it to the window, so every lane and card is in view. */
async function openBoard(page: Page, boardId: string) {
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Fit board', exact: true }).click();
  await expect(page.getByTestId('card-c1')).toBeVisible();
}

/** Puts the pointer over lane 1, presses N and types a title: what a facilitator does. */
async function newCardAtPointer(page: Page, title: string) {
  const lane = (await page.getByTestId('lane-lane-1').boundingBox()) as { x: number; y: number; height: number };
  await glide(page, lane.x + 700, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  await page.waitForTimeout(600);
  await page.keyboard.type(title, { delay: 70 });
  await page.keyboard.press('Enter');
}

/** Picks a person in a people list's select and adds them. */
async function addPerson(page: Page, list: Locator, name: string) {
  const picker = list.getByLabel('Person to add');
  await glideTo(page, picker);
  await picker.selectOption({ label: name });
  await page.waitForTimeout(500);
  await press(page, list.getByRole('button', { name: 'Add person' }));
  await expect(list.getByText(name, { exact: true })).toBeVisible();
}

test('access walkthrough', async ({ page, browser, baseURL, request }) => {
  // Seeded by the admin over REST, in a window that is not recorded; Erin and Dana sign in once so they are accounts.
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await seed(admin);
  await signIn(browser, baseURL, request, ERIN);
  await signIn(browser, baseURL, request, DANA);

  // 1. The admin made the canvas and its boards, so runs them. Payments goes to named editors only, with Erin named.
  await showCursor(page);
  await page.goto(`/auth/login?returnTo=${encodeURIComponent(`/?board=demo-payments`)}`);
  await page.getByLabel('E-mail').fill(emailOf(ADMIN));
  await page.getByLabel('Password').fill(SEED_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await openBoard(page, 'demo-payments');
  await page.waitForTimeout(1200);
  await press(page, page.getByRole('button', { name: 'Settings', exact: true }));
  const settings = page.getByRole('dialog', { name: 'Board settings' });
  await press(page, settings.getByRole('tab', { name: 'Access' }));
  await press(page, settings.getByRole('radio', { name: 'Named editors only' }));
  await expect(settings.getByRole('radio', { name: 'Named editors only' })).toBeChecked();
  await addPerson(page, settings.getByRole('group', { name: 'Named editors' }), ERIN.name);
  await caption(page, 'Each board says who may edit it: here, named editors only', 3000);
  await press(page, page.getByRole('button', { name: 'Close settings' }));

  // 2. Dana becomes a second canvas admin.
  await press(page, page.getByTestId('open-canvas-admins'));
  const admins = page.getByTestId('canvas-admins-dialog');
  await expect(admins).toBeVisible();
  await addPerson(page, admins, DANA.name);
  await caption(page, 'Canvas admins arrange the canvas: areas, layout and its views', 3000);
  await press(page, page.getByRole('button', { name: 'Close canvas admins' }));

  // 3. Erin signs in.
  await chooseNext(request, ERIN);
  await press(page, page.getByTestId('account-menu-button'));
  await press(page, page.getByTestId('account-menu-sign-out'));
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await page.waitForTimeout(1200);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await viaProvider(page);
  await expect(page.locator('.account .me')).toHaveText(ERIN.name);
  await openBoard(page, 'demo-payments');
  await page.waitForTimeout(800);
  await newCardAtPointer(page, 'Retry failed payouts');
  await page.waitForTimeout(600);
  await press(page, page.getByTestId('card-c1'), ['Alt']);
  await expect(page.getByTestId('card-c1')).toHaveAttribute('data-status', 'done');
  await caption(page, 'Erin is a named editor of Payments: she runs the meeting', 2500);

  await openBoard(page, 'demo-platform');
  await page.waitForTimeout(800);
  const before = await page.locator('[data-testid^="card-"]').count();
  await press(page, page.getByTestId('card-c2'), ['Alt']);
  const lane = (await page.getByTestId('lane-lane-1').boundingBox()) as { x: number; y: number; height: number };
  await glide(page, lane.x + 700, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  await page.waitForTimeout(800);
  expect(await page.locator('[data-testid^="card-"]').count()).toBe(before);
  await caption(page, 'Platform is for its named editors only: she can only look', 2800);

  // 4. Made a board admin of Payments, live.
  await openBoard(page, 'demo-payments');
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
  await expect(settingsButton).toHaveCount(0);
  await page.waitForTimeout(1200);
  await addBoardAdmin(admin, 'demo-payments', ERIN);
  await expect(settingsButton).toBeVisible();
  await caption(page, 'Made a board admin live: the board settings come', 3000);

  // 5. Taken off the board while typing.
  await page.getByTestId('card-c3').click({ modifiers: ['Meta'] });
  const field = page.getByRole('dialog').locator('.cm-content[aria-label="Description"]');
  await expect(field).toBeVisible();
  await press(page, field);
  await page.keyboard.type('Waiting on the acquirer', { delay: 90 });
  await page.waitForTimeout(800);
  await caption(page, 'No longer an editor while typing: the next keystroke is refused, and she is told why', 0);
  await removeBoardAdmin(admin, 'demo-payments', ERIN);
  await post(admin, `/api/boards/demo-payments/commands`, {
    command: { type: 'board.removeEditor', userId: await userIdOf(admin, ERIN) },
    actor,
  });
  await page.keyboard.type(' and then more', { delay: 140 });
  await page.waitForTimeout(3500);
  await page.keyboard.press('Escape');
  await expect(settingsButton).toHaveCount(0);

  // 6. The organisation admin's override: board admin and canvas admin everywhere for an hour, with a reason.
  await addEditor(admin, 'demo-payments', ERIN); // she is named again, so the end state is tidy
  await press(page, page.getByTestId('account-menu-button'));
  await press(page, page.getByTestId('account-menu-sign-out'));
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await page.goto(`/auth/login?returnTo=${encodeURIComponent(`/?board=demo-platform`)}`);
  await page.getByLabel('E-mail').fill(emailOf(ADMIN));
  await page.getByLabel('Password').fill(SEED_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await openBoard(page, 'demo-platform');
  await page.waitForTimeout(800);
  await press(page, page.getByTestId('account-menu-button'));
  await press(page, page.getByTestId('account-menu-override'));
  const override = page.getByRole('dialog', { name: 'Emergency override' });
  await press(page, override.getByLabel('Reason'));
  await page.keyboard.type('Platform needs an editor while its admin is away', { delay: 40 });
  await press(page, override.getByRole('button', { name: 'Switch on' }));
  const banner = page.getByTestId('override-banner');
  await expect(banner).toBeVisible();
  await caption(page, 'The override: an hour as admin everywhere, logged with its reason', 3200);
  await press(page, banner.getByRole('button', { name: 'Stop' }));
  await expect(banner).toHaveCount(0);
  await page.waitForTimeout(1200);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/access.webm');
});
