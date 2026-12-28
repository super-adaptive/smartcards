import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { AREA_PADDING, AREA_TITLE_H } from '../../src/shared/areas';
import { boardFrameSize } from '../../src/shared/layout';
import { API, canvasCommand, command, frame, getBoard } from '../helpers';
import { caption, showCursor } from './captions';

const CANVAS = 'demo-areas';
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
    id: 'demo-checkout',
    title: 'Checkout',
    cards: [
      'One-page checkout',
      'Saved addresses',
      'Discount code stacking',
      'Guest checkout',
      'Basket recovery email',
      'Delivery slot picker',
      'Tax display per country',
      'Wallet payment buttons',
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
    id: 'demo-data',
    title: 'Data',
    cards: [
      'Warehouse cost review',
      'Customer 360 model',
      'Event schema registry',
      'Self-service dashboards',
      'Retention policy for PII',
      'Nightly quality checks',
      'Churn feature store',
      'Backfill 2024 orders',
    ],
  },
];

async function seed(request: APIRequestContext) {
  await request.post(`${API}/api/canvases`, { data: { id: CANVAS, name: 'Delivery canvas' } });
  for (const b of BOARDS) {
    const res = await request.post(`${API}/api/boards`, { data: { id: b.id, title: b.title, canvasId: CANVAS } });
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
  // Two boards above, two below, with a gap between the rows where the area is created (at the view's centre).
  const width = async (id: string) => boardFrameSize(await getBoard(request, id), new Set()).width;
  const place = (boardId: string, x: number, y: number) =>
    canvasCommand(request, CANVAS, { type: 'canvas.placeBoard', boardId, x, y });
  // The lower row first: the server placed all four in one row, and a board may not be moved onto another.
  await place('demo-payments', 0, 2700);
  await place('demo-checkout', (await width('demo-payments')) + 300, 2700);
  await place('demo-platform', 0, 0);
  await place('demo-data', (await width('demo-platform')) + 300, 0);
}

type Point = { x: number; y: number };

async function cursor(page: Page): Promise<Point> {
  return page.evaluate(() => {
    const dot = document.getElementById('demo-cursor')?.style.transform.match(/-?[\d.]+/g);
    return dot ? { x: Number(dot[0]), y: Number(dot[1]) } : { x: 0, y: 0 };
  });
}

/** Moves the pointer in many small, timed steps so the video shows the motion. */
async function glide(page: Page, x: number, y: number, steps = 40, stepMs = 40) {
  const from = await cursor(page);
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
    await page.waitForTimeout(stepMs);
  }
}

/** Presses at `from`, drags slowly to `to` and lets go. React Flow drops a drag's first pointer move, hence the nudge. */
async function dragSlowly(page: Page, from: Point, to: Point, steps = 50) {
  await glide(page, from.x, from.y, 25);
  await page.mouse.down();
  await page.mouse.move(from.x + 3, from.y + 3);
  await page.waitForTimeout(250);
  await glide(page, to.x, to.y, steps, 40);
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

async function box(selector: Locator) {
  const b = await selector.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
}

/** Near the left end of a board's title bar, so what is left of it stays visible wherever the frame goes. */
async function titleGrip(page: Page, boardId: string): Promise<Point> {
  const b = await box(frame(page, boardId).locator('.board-frame-title'));
  return { x: b.x + Math.min(60, b.width / 3), y: b.y + b.height / 2 };
}

/** Drags a board by its title bar so its frame's top-left corner lands at screen point `corner`. */
async function dragFrameCorner(page: Page, boardId: string, corner: Point) {
  const grip = await titleGrip(page, boardId);
  const f = await box(frame(page, boardId));
  await dragSlowly(page, grip, { x: corner.x + (grip.x - f.x), y: corner.y + (grip.y - f.y) });
}

/** Runs `act` and puts `text` up just after it starts, then keeps it readable for at least `minMs` in all. */
async function scene(page: Page, text: string, act: () => Promise<void>, minMs = 4000) {
  const start = Date.now();
  await Promise.all([act(), page.waitForTimeout(350).then(() => caption(page, text, 0))]);
  await page.waitForTimeout(Math.max(800, minMs - (Date.now() - start)));
}

test.setTimeout(180_000);

test('areas walkthrough', async ({ page, request }) => {
  await seed(request);
  await showCursor(page);

  await page.goto(`/?canvas=${CANVAS}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await expect(frame(page, 'demo-data')).toBeVisible();
  await page.waitForTimeout(1200);
  await scene(page, 'Four boards on one canvas', () => page.waitForTimeout(500), 4000);

  // An area with a title, a description, an icon and a tint.
  await scene(
    page,
    'An area: a title, a description and a look',
    async () => {
      const add = page.getByTestId('add-area');
      const b = await box(add);
      await glide(page, b.x + b.width / 2, b.y + b.height / 2, 25);
      await add.click();
      const editor = page.getByTestId('area-editor');
      await expect(editor).toBeVisible();
      await page.waitForTimeout(500);
      await page.keyboard.type('Commerce', { delay: 90 });
      await page.keyboard.press('Tab');
      await page.keyboard.type('Payments and checkout teams', { delay: 60 });
      await page.waitForTimeout(400);
      const icon = editor.getByRole('button', { name: 'Icon ShoppingCart' });
      await icon.scrollIntoViewIfNeeded();
      const ib = await box(icon);
      await glide(page, ib.x + ib.width / 2, ib.y + ib.height / 2, 25);
      await icon.click();
      const teal = editor.getByRole('button', { name: 'Teal' });
      const tb = await box(teal);
      await glide(page, tb.x + tb.width / 2, tb.y + tb.height / 2, 20);
      await teal.click();
      await page.waitForTimeout(900);
      await page.keyboard.press('Escape');
      await expect(editor).toBeHidden();
      await expect(page.locator('[data-testid^="area-title-"]')).toBeVisible();
    },
    8000,
  );

  const areaId = await page
    .locator('[data-testid^="area-"]:not([data-testid^="area-title-"])')
    .first()
    .getAttribute('data-testid');
  const areaNode = () => page.locator(`[data-testid="${areaId}"]`);
  const zoom = async () =>
    page.locator('.react-flow__viewport').evaluate((el) => {
      const m = (el as HTMLElement).style.transform.match(/scale\(([-\d.]+)\)/);
      return m ? Number(m[1]) : 1;
    });
  const logged = async () =>
    ((await (await request.get(`${API}/api/canvases/${CANVAS}/changes`)).json()) as unknown[]).length;

  // Drop Payments at the area's top-left, then Checkout beside it.
  await scene(
    page,
    'Drop boards in: the area grows to fit',
    async () => {
      // Checkout first, its top-left just inside the area's right edge: the area grows to reach its far side.
      const z = await zoom();
      const a = await box(areaNode());
      await dragFrameCorner(page, 'demo-checkout', {
        x: a.x + a.width - 60 * z,
        y: a.y + (AREA_TITLE_H + AREA_PADDING) * z,
      });
      await page.keyboard.press('Shift+0');
      await page.waitForTimeout(1800);
      // Payments at the area's top-left, beside it.
      const z2 = await zoom();
      const a2 = await box(areaNode());
      await dragFrameCorner(page, 'demo-payments', {
        x: a2.x + AREA_PADDING * z2,
        y: a2.y + (AREA_TITLE_H + AREA_PADDING) * z2,
      });
      await page.waitForTimeout(800);
    },
    4000,
  );

  // Move the area by its title band; its boards come along. Then undo.
  const before = await logged();
  await scene(
    page,
    'Move the area: its boards come along',
    async () => {
      const band = await box(areaNode().locator('.area-title'));
      const from = { x: band.x + 80, y: band.y + band.height / 2 };
      await dragSlowly(page, from, { x: from.x + 160, y: from.y + 60 }, 60);
      await expect.poll(logged).toBe(before + 1);
    },
    6000,
  );
  await scene(
    page,
    'One undo step puts it all back',
    async () => {
      await page.keyboard.press('Meta+z');
      await expect.poll(logged).toBe(before + 2);
    },
    5000,
  );

  // Far zoom: the title stays readable.
  await scene(
    page,
    'Titles stay readable with the whole canvas in view',
    async () => {
      await page.keyboard.press('Shift+0');
      await page.waitForTimeout(1500);
      const far = page.getByRole('button', { name: 'Far' });
      const fb = await box(far);
      await glide(page, fb.x + fb.width / 2, fb.y + fb.height / 2, 25);
      await far.click();
      await page.waitForTimeout(2500);
    },
    8000,
  );

  // Drag Checkout out onto open canvas.
  await scene(
    page,
    'Drag a board out again',
    async () => {
      // Below the area, clear of it.
      const a = await box(areaNode());
      await dragFrameCorner(page, 'demo-checkout', { x: a.x + 40, y: a.y + a.height + 70 });
      await page.waitForTimeout(600);
    },
    6000,
  );

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/areas.webm');
});
