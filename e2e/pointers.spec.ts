import { startCrowd } from '../scripts/simulate-lib';
import { ACCOUNTS, type E2eRole, storageStateFor } from './auth';
import { type Browser, expect, type Page, test } from './fixtures';
import { API, command, seedBoard, uniqueBoardId, viewport } from './helpers';

test("another person's pointer is visible on the board and goes when they leave", async ({
  page,
  browser,
  request,
}) => {
  const id = uniqueBoardId('pointers');
  await seedBoard(request, id);
  await page.goto(`/?board=${id}`);
  await page.waitForSelector('.react-flow__viewport');

  const bot = await connectBot(browser, id, 'ann');
  let x = 400;
  const timer = setInterval(() => {
    x += 6;
    bot.move(x);
  }, 66);
  try {
    const layer = page.getByTestId('pointer-layer');
    await expect(layer).toHaveAttribute('data-pointer-count', '1');
    const pointer = layer.locator('[data-testid^="pointer-"]');
    await expect(pointer).toBeVisible();
    await expect(pointer).toHaveCSS('opacity', '1');
    const box = await pointer.boundingBox();
    const size = page.viewportSize();
    expect(box && box.width > 0 && box.height > 0).toBe(true);
    expect(box && size && box.x >= 0 && box.y >= 0 && box.x < size.width && box.y < size.height).toBe(true);
    await expect(pointer).toContainText(ACCOUNTS.ann.name);

    clearInterval(timer);
    await bot.gone();
    await expect(layer).toHaveAttribute('data-pointer-count', '0');
  } finally {
    clearInterval(timer);
    await bot.close();
  }
});

test('who has a card open shows on the card, in the bar and at Far as a mark in the canvas', async ({
  browser,
  request,
}) => {
  const id = await seedFoldedBoard(request);
  const mine = await (await browser.newContext({ storageState: storageStateFor('admin') })).newPage();
  const theirs = await (await browser.newContext({ storageState: storageStateFor('ann') })).newPage();
  try {
    await openBoard(mine, id);
    await openBoard(theirs, id);
    // Everyone sees the other in the bar; nobody sees themselves.
    await expect(theirs.getByTestId('presence-bar').getByTestId('presence-person:u-admin')).toBeVisible();
    await expect(theirs.getByTestId('presence-person:u-ann')).toHaveCount(0);
    await expect(theirs.getByTestId('card-presence-c2')).toHaveCount(0);

    await mine.getByTestId('card-c2').click({ modifiers: ['Meta'] });
    await expect(mine.getByRole('dialog')).toBeVisible();
    const onCard = theirs.getByTestId('card-presence-c2');
    await expect(onCard).toBeVisible();
    await expect(onCard.getByTestId('presence-person:u-admin')).toHaveAttribute('title', ACCOUNTS.admin.name);
    await expect(mine.getByTestId('card-presence-c2')).toHaveCount(0);

    // Far: no card DOM, and the canvas carries the mark.
    await theirs.getByRole('button', { name: 'Far', exact: true }).click();
    const far = theirs.getByTestId('far-canvas');
    await expect(far).toBeVisible();
    await expect(theirs.locator('[data-testid^="card-"], .react-flow__node .card')).toHaveCount(0);
    const snapshot = () => far.evaluate((el) => (el as HTMLCanvasElement).toDataURL());
    await expect.poll(snapshot).not.toBe('');
    const marked = await snapshot();

    await mine.keyboard.press('Escape');
    await expect(mine.getByRole('dialog')).toHaveCount(0);
    await expect.poll(snapshot).not.toBe(marked);
  } finally {
    await mine.context().close();
    await theirs.context().close();
  }
});

// --- helpers ----------------------------------------------------------------------------------------------------------

/**
 * One socket of a signed-in person, for the tests that need to kill and reopen a connection. It lives in a page of a
 * browser context of its own (on a JSON URL, so the app does not open a socket of its own), since a socket needs the
 * session cookie and the Origin of a browser. Each test board has a canvas of its own id.
 */
async function connectBot(browser: Browser, board: string, role: E2eRole) {
  const { id: personId, name } = ACCOUNTS[role];
  const context = await browser.newContext({ storageState: storageStateFor(role) });
  const page = await context.newPage();
  await page.goto('/api/me');
  await page.evaluate(
    async ([board, personId, name]) => {
      const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/api/canvases/${board}/live`);
      (window as unknown as { bot: WebSocket }).bot = ws;
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
      });
      const welcomed = new Promise<void>((resolve) => {
        ws.onmessage = (e) => {
          if (typeof e.data === 'string' && e.data.includes('"welcome"')) resolve();
        };
      });
      ws.send(JSON.stringify({ t: 'hello', actor: { kind: 'person', personId }, name }));
      ws.send(JSON.stringify({ t: 'subscribe', boards: [board] }));
      await welcomed;
    },
    [board, personId, name] as const,
  );
  const send = (message: unknown) =>
    page
      .evaluate((m) => (window as unknown as { bot: WebSocket }).bot.send(JSON.stringify(m)), message)
      .catch(() => {}); // the test may have closed the bot already
  return {
    move: (x: number, dy = 40) => send({ t: 'pointer', b: board, a: { laneId: 'lane-1', x, dy } }),
    gone: () => send({ t: 'pointerGone', b: board }),
    close: () => context.close(),
  };
}

/** Moves a bot along a straight line at 15 messages a second. */
async function sweep(bot: Awaited<ReturnType<typeof connectBot>>, from: number, to: number, ms: number) {
  const n = Math.max(1, Math.round(ms / 66));
  for (let i = 0; i <= n; i++) {
    await bot.move(from + ((to - from) * i) / n);
    await new Promise((r) => setTimeout(r, 66));
  }
}

interface Frame {
  x: number;
  y: number;
  opacity: number; // 0 while no pointer is drawn
}

/** One entry per write to any pointer element's style or per pointer appearing, for `ms`. */
function recordPointer(page: Page, ms: number): Promise<Frame[]> {
  return page.evaluate(
    (duration) =>
      new Promise<Frame[]>((resolve) => {
        const layer = document.querySelector('[data-testid="pointer-layer"]') as HTMLElement;
        const frames: Frame[] = [];
        const read = () => {
          const el = layer.querySelector('[data-testid^="pointer-"]') as HTMLElement | null;
          const m = el?.style.transform.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/);
          const hidden = !el || el.style.display === 'none' || !m;
          frames.push({
            x: Number(m?.[1] ?? Number.NaN),
            y: Number(m?.[2] ?? Number.NaN),
            opacity: hidden ? 0 : Number(el?.style.opacity || 1),
          });
        };
        const observer = new MutationObserver(read);
        observer.observe(layer, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
        read();
        setTimeout(() => {
          observer.disconnect();
          resolve(frames);
        }, duration);
      }),
    ms,
  );
}

const drawn = (frames: Frame[]) => frames.filter((f) => f.opacity > 0 && Number.isFinite(f.x));
const stepOf = (a: Frame, b: Frame) => Math.hypot(b.x - a.x, b.y - a.y);

interface RawFrame {
  t: number;
  x: number;
  y: number;
  opacity: number;
}

/** The pointer's drawn position on every animation frame, with the frame's time. */
function recordFrames(page: Page, ms: number): Promise<RawFrame[]> {
  return page.evaluate(
    (duration) =>
      new Promise<RawFrame[]>((resolve) => {
        const frames: RawFrame[] = [];
        const end = performance.now() + duration;
        const tick = (now: number) => {
          const el = document.querySelector(
            '[data-testid="pointer-layer"] [data-testid^="pointer-"]',
          ) as HTMLElement | null;
          const m = el?.style.transform.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/);
          if (el && m && el.style.display !== 'none')
            frames.push({ t: now, x: Number(m[1]), y: Number(m[2]), opacity: Number(el.style.opacity || 1) });
          if (now < end) requestAnimationFrame(tick);
          else resolve(frames);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

// Limits for the glide test (300 px/s path, 150 ms delivery jitter, per-frame speed over expected speed).
// Measured on three runs: fastest frame 2.32x, 2.35x, 2.22x the expected speed; longest stall 0 ms. Since #43 the
// sender's own time travels with each sample and a hold is caught up over time: fastest 1.37x to 1.52x over 30 runs
// on one worker under eight busy CPU loops, and over 30 runs on four workers (before: up to 3.7x and 6.7x).
// Mutations: snapping to the newest sample (delay 0, smooth 0) gives 12.2x and a 183 ms stall; delay 100 without
// smoothing gives 6.5x. Both fail. The limit sits just above the worst glide.
const MAX_SPEED_RATIO = 2.75;
const MAX_STALL_MS = 120;

async function openBoard(page: Page, id: string) {
  await page.goto(`/?board=${id}`);
  await page.waitForSelector('.react-flow__viewport');
}

// --- tests ------------------------------------------------------------------------------------------------------------

/** Lane 1 is closed (folded by default); lane 2 has card c2. The admin and Ann are signed in. */
async function seedFoldedBoard(request: Parameters<typeof seedBoard>[0]) {
  const id = uniqueBoardId('pointer-folds');
  await seedBoard(request, id);
  await command(request, id, { type: 'valueCard.add', laneId: 'lane-1', valueCard: { id: 'v1', title: 'Ship it' } });
  await command(request, id, {
    type: 'card.create',
    card: { id: 'c1', laneId: 'lane-1', title: 'Hidden when folded', statusId: 'in-progress', x: 40, y: 40 },
  });
  await command(request, id, {
    type: 'card.create',
    card: { id: 'c2', laneId: 'lane-2', title: 'Under the pointer', statusId: 'in-progress', x: 60, y: 40 },
  });
  await command(request, id, { type: 'valueCard.setAchieved', laneId: 'lane-1', valueCardId: 'v1', achieved: true });
  return id;
}

async function hover(page: Page, testId: string) {
  const box = await page.getByTestId(testId).boundingBox();
  if (!box) throw new Error(`${testId} has no box`);
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(cx - 30, cy - 10);
  await page.mouse.move(cx, cy, { steps: 6 });
}

test('another browser sees my pointer on the same card with different folds', async ({ browser, request }) => {
  const id = await seedFoldedBoard(request);
  const mine = await (await browser.newContext({ storageState: storageStateFor('admin') })).newPage();
  const theirs = await (await browser.newContext({ storageState: storageStateFor('ann') })).newPage();
  try {
    await openBoard(mine, id);
    await openBoard(theirs, id);
    // I unfold lane 1; they keep it folded, so lane 2 sits at different heights for the two of us.
    await mine.getByTestId('lane-lane-1').getByTestId('lane-title').click();
    await expect(mine.getByTestId('card-c1')).toBeVisible();
    await expect(theirs.getByTestId('card-c1')).toHaveCount(0);
    const [mineBox, theirsBox] = await Promise.all([
      mine.getByTestId('card-c2').boundingBox(),
      theirs.getByTestId('card-c2').boundingBox(),
    ]);
    expect(Math.abs((mineBox?.y ?? 0) - (theirsBox?.y ?? 0))).toBeGreaterThan(50);

    await hover(mine, 'card-c2');
    const pointer = theirs.getByTestId('pointer-layer').locator('[data-testid^="pointer-"]');
    await expect(pointer).toContainText(ACCOUNTS.admin.name);
    await expect(pointer).toHaveCSS('opacity', '1');
    // Wait for the glide to arrive, then compare against the card in their own layout.
    await expect
      .poll(async () => {
        const [p, card] = await Promise.all([pointer.boundingBox(), theirs.getByTestId('card-c2').boundingBox()]);
        if (!p || !card) return false;
        return p.x >= card.x && p.x <= card.x + card.width && p.y >= card.y && p.y <= card.y + card.height;
      })
      .toBe(true);
  } finally {
    await mine.context().close();
    await theirs.context().close();
  }
});

test('pointers glide: a constant-speed pointer with jittery delivery never jumps', async ({ page, request }) => {
  const id = uniqueBoardId('glide');
  await seedBoard(request, id);
  await openBoard(page, id);
  const crowd = await startCrowd({
    baseUrl: API,
    board: id,
    roamers: 0,
    draggers: 0,
    fixedPath: { speed: 300 },
    jitterMs: 150,
  });
  try {
    const layer = page.getByTestId('pointer-layer');
    await expect(layer).toHaveAttribute('data-pointer-count', '1');
    await expect(layer.locator('[data-testid^="pointer-"]')).toHaveCSS('opacity', '1');
    const { zoom } = await viewport(page);
    const trace = await recordFrames(page, 4000);
    // The expected speed is the path's board speed at the viewer's zoom, in screen px per ms.
    const expected = (300 / 1000) * zoom;
    const frames = trace.slice(
      Math.max(
        0,
        trace.findIndex((f) => f.opacity >= 1),
      ),
    );
    expect(frames.length).toBeGreaterThan(150);
    const speeds = frames.slice(1).map((f, i) => {
      const prev = frames[i] as RawFrame;
      return Math.hypot(f.x - prev.x, f.y - prev.y) / (f.t - prev.t);
    });
    let stalled = 0;
    let longestStall = 0;
    let stallStart = frames[0]?.t ?? 0;
    for (const [i, f] of frames.slice(1).entries()) {
      const prev = frames[i] as RawFrame;
      if (Math.hypot(f.x - prev.x, f.y - prev.y) > 0.01) stallStart = f.t;
      longestStall = Math.max(longestStall, f.t - stallStart);
      stalled += f.opacity < 1 ? 1 : 0;
    }
    const worst = Math.max(...speeds) / expected;
    console.log(
      `glide: ${frames.length} frames, expected ${expected.toFixed(3)} px/ms, fastest ${worst.toFixed(2)}x, slowest ${(Math.min(...speeds) / expected).toFixed(2)}x, longest stall ${longestStall.toFixed(0)} ms`,
    );
    expect(worst).toBeLessThanOrEqual(MAX_SPEED_RATIO);
    expect(longestStall).toBeLessThanOrEqual(MAX_STALL_MS);
    expect(stalled).toBe(0);
    expect(frames.slice(1).filter((f, i) => f.x < (frames[i] as RawFrame).x - 0.01).length).toBe(0);
    expect(crowd.stats().errors).toEqual([]);
  } finally {
    await crowd.stop();
  }
});

test('a reconnect fades the pointer back in instead of flying across the board', async ({ page, browser, request }) => {
  const id = uniqueBoardId('reconnect');
  await seedBoard(request, id);
  await openBoard(page, id);
  const layer = page.getByTestId('pointer-layer');

  let bot = await connectBot(browser, id, 'ann');
  await sweep(bot, 300, 380, 800);
  await expect(layer).toHaveAttribute('data-pointer-count', '1');
  const { zoom } = await viewport(page);
  const flight = 100 * zoom; // a flight is over 100 board px; a normal frame moves a few screen px
  const recording = recordPointer(page, 7000);
  await sweep(bot, 380, 400, 300);
  // The socket dies, and the person comes back far away (more than JUMP_DISTANCE board px).
  await bot.close();
  await expect(layer).toHaveAttribute('data-pointer-count', '0');
  await page.waitForTimeout(500);
  bot = await connectBot(browser, id, 'ann');
  await sweep(bot, 1100, 1180, 800);
  // Then a pause of over POINTER_GAP_MS on the same socket and a move to the other end.
  await page.waitForTimeout(1500);
  await sweep(bot, 300, 380, 800);
  const trace = await recording;
  await bot.close();

  const seen = trace.filter((f) => Number.isFinite(f.x));
  expect(drawn(trace).length).toBeGreaterThan(20);
  // A frame pair that moved the pointer a long way (a normal frame moves it a few px) must have had it faded out.
  const flights = seen.slice(1).filter((f, i) => stepOf(seen[i] as Frame, f) > flight);
  expect(flights.length).toBeGreaterThan(0);
  for (const [i, f] of seen.slice(1).entries()) {
    // The fade out ends where the fade in starts, so the frames either side of a hop can each be up to a frame's
    // worth (0.16) opaque; a hop without a fade is fully opaque (1).
    if (stepOf(seen[i] as Frame, f) > flight)
      expect(Math.min((seen[i] as Frame).opacity, f.opacity)).toBeLessThanOrEqual(0.2);
  }
});

test('a pointer stops showing 5 s after it stops moving, and a modal hides it', async ({ browser, request }) => {
  const id = await seedFoldedBoard(request);
  const mine = await (await browser.newContext({ storageState: storageStateFor('admin') })).newPage();
  const theirs = await (await browser.newContext({ storageState: storageStateFor('ann') })).newPage();
  try {
    await openBoard(mine, id);
    await openBoard(theirs, id);
    const layer = theirs.getByTestId('pointer-layer');
    const pointer = layer.locator('[data-testid^="pointer-"]');

    await hover(mine, 'card-c2');
    await expect(pointer).toBeVisible();
    // Still, it stays for a while and then goes; it stays listed as a connection.
    await theirs.waitForTimeout(4300);
    await expect(pointer).toBeVisible();
    await expect(pointer).toBeHidden({ timeout: 5000 });
    await hover(mine, 'card-c2'); // moves again: back
    await expect(pointer).toBeVisible();

    // A card open: the pointer leaves the board at once.
    await mine.getByTestId('card-c2').click({ modifiers: ['Meta'] });
    await expect(mine.getByRole('dialog')).toBeVisible();
    await expect(layer).toHaveAttribute('data-pointer-count', '0');
    await mine.keyboard.press('Escape');
    await expect(mine.getByRole('dialog')).toHaveCount(0);
    await hover(mine, 'card-c2');
    await expect(layer).toHaveAttribute('data-pointer-count', '1');
    await expect(pointer).toBeVisible();
  } finally {
    await mine.context().close();
    await theirs.context().close();
  }
});
