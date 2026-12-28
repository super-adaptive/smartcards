import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { API, cardNode, command, frame } from '../helpers';
import { caption, showCursor } from './captions';

const CANVAS = 'demo-canvas';
const OTHER = 'demo-other';
const STATUSES = ['not-started', 'in-progress', 'blocked', 'needs-decision', 'done'];
const LANES = ['Customer value', 'Delivery', 'Enablement'];

const BOARDS: { id: string; title: string; cards: string[] }[] = [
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
    id: 'demo-onboarding',
    title: 'Onboarding',
    cards: [
      'KYC document upload',
      'Welcome email sequence',
      'Identity check vendor',
      'First-login checklist',
      'Sandbox API keys',
      'Partner contract template',
      'Role-based invites',
      'Progress tracker for new clients',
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
  {
    id: 'demo-research',
    title: 'Discovery',
    cards: ['Interview 12 merchants', 'Competitor pricing scan', 'Prototype instant payouts'],
  },
];

async function seed(request: APIRequestContext) {
  await request.post(`${API}/api/canvases`, { data: { id: CANVAS, name: 'Delivery canvas' } });
  await request.post(`${API}/api/canvases`, { data: { id: OTHER, name: 'Research canvas' } });
  for (const b of BOARDS) {
    const canvasId = b.id === 'demo-research' ? OTHER : CANVAS;
    const res = await request.post(`${API}/api/boards`, { data: { id: b.id, title: b.title, canvasId } });
    if (!res.ok()) throw new Error(`creating ${b.id} failed: ${res.status()} ${await res.text()}`);
    for (const [i, title] of LANES.entries()) {
      await command(request, b.id, { type: 'lane.create', lane: { id: `lane-${i + 1}`, title } });
    }
    for (const [i, title] of b.cards.entries()) {
      await command(request, b.id, {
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
}

/** Moves the pointer in many small, timed steps so the video shows the motion. */
async function glide(page: Page, x: number, y: number, steps = 40, stepMs = 40) {
  const from = await page.evaluate(() => {
    const dot = document.getElementById('demo-cursor')?.style.transform.match(/-?[\d.]+/g);
    return dot ? { x: Number(dot[0]), y: Number(dot[1]) } : { x: 0, y: 0 };
  });
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
    await page.waitForTimeout(stepMs);
  }
}

async function titlePoint(page: Page, boardId: string) {
  const box = await frame(page, boardId).locator('.board-frame-title').boundingBox();
  if (!box) throw new Error(`no title bar for ${boardId}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Shows `text` first, runs `act` under it, then holds the caption so it stays readable for at least `minMs`. */
async function scene(page: Page, text: string, act: () => Promise<void>, minMs = 3000) {
  const start = Date.now();
  await caption(page, text, 0);
  await act();
  await page.waitForTimeout(Math.max(600, minMs - (Date.now() - start)));
}

test.setTimeout(180_000);

test('canvas of boards walkthrough', async ({ page, request }) => {
  await seed(request);
  await showCursor(page);

  await page.goto(`/?canvas=${CANVAS}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await page.waitForTimeout(1000);
  await scene(page, 'A canvas holds many boards', () => page.waitForTimeout(500), 4000);

  await scene(
    page,
    'Fit canvas: every board at once',
    async () => {
      await page.keyboard.press('Shift+0');
    },
    5500,
  );

  // Zoom into Onboarding: the board under the pointer.
  await scene(
    page,
    'Zoom into one board',
    async () => {
      const onb = await titlePoint(page, 'demo-onboarding');
      await glide(page, onb.x, onb.y + 200, 30);
      await page.keyboard.press('0');
      await expect(cardNode(page, 'demo-onboarding', 'c1')).toBeVisible();
      await page.waitForTimeout(1500);
    },
    5500,
  );

  await scene(
    page,
    'Meeting gestures work on any board',
    async () => {
      const card = cardNode(page, 'demo-onboarding', 'c3').locator('.card');
      const cb = await card.boundingBox();
      if (!cb) throw new Error('card not on screen');
      await glide(page, cb.x + cb.width / 2, cb.y + cb.height / 2, 30);
      await page.waitForTimeout(600);
      await card.click({ modifiers: ['Alt'] });
      await page.waitForTimeout(800);
    },
    5500,
  );

  // Back to the whole canvas, then move Platform by its title bar.
  await page.keyboard.press('Shift+0');
  await page.waitForTimeout(1200);
  const logged = async () =>
    ((await (await request.get(`${API}/api/canvases/${CANVAS}/changes`)).json()) as unknown[]).length;
  const before = await logged();
  await scene(
    page,
    'Drag a board: it moves as one object',
    async () => {
      const from = await titlePoint(page, 'demo-platform');
      await glide(page, from.x, from.y, 25);
      await page.mouse.down();
      await page.mouse.move(from.x + 4, from.y + 4); // React Flow drops a drag's first pointer move
      await page.waitForTimeout(200);
      await glide(page, from.x - 120, from.y + 230, 60, 50);
      await page.waitForTimeout(400);
      await page.mouse.up();
      await expect.poll(logged).toBe(before + 1);
    },
    7000,
  );

  await scene(
    page,
    'One undo step puts it back',
    async () => {
      await page.keyboard.press('Meta+z');
      await expect.poll(logged).toBe(before + 2);
    },
    6000,
  );

  await scene(
    page,
    'Switch canvas',
    async () => {
      await page.getByTestId('breadcrumb-canvas').click();
      await page.getByRole('menuitem', { name: 'Research canvas' }).click();
      await expect(frame(page, 'demo-research')).toBeVisible();
    },
    6000,
  );

  // A new page load drops the caption bar, so this caption goes up after the navigation.
  await page.goto('/?board=demo-payments');
  await expect(frame(page, 'demo-payments')).toBeVisible();
  await expect(cardNode(page, 'demo-payments', 'c1')).toBeVisible();
  await caption(page, '?board= still opens a board, on its canvas', 6000);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/canvas-boards.webm');
});
