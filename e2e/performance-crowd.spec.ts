import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserSessions, startCrowd } from '../scripts/simulate-lib';
import type { Id } from '../src/shared/types';
import { tokenFor } from './auth';
import { type Browser, chromium, expect, type Page, test } from './fixtures';
import { API, command, getBoard, joinRoster } from './helpers';
import {
  CARDS,
  dragCard,
  dragPan,
  dragRelationEnd,
  expectWithinBudget,
  frameTimes,
  p95,
  preset,
  scroll,
  shiftScroll,
  zoomMidClose,
  zoomSweep,
} from './performance-helpers';

// Seeded before the API server starts (playwright.config.ts): `bun scripts/seed-demo.ts --board crowd --cards 1000`.
const BOARD = 'crowd';
const TO_START = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
const TO_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
const BROWSERS = 20;
const ROUNDS = 3;
/** People look at the board between gestures; without a pause twenty browsers keep a ten-core machine at 100%. */
const THINK_MS = 1000;
/** The crowd's draggers drop about every 2 s each, 5 of them: 2.5 writes a second. Anything under 1.5 means it left. */
const MIN_WRITES_PER_SECOND = 1.5;
const ROUND_TRIP_BUDGET_MS = 500;

const log = (message: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
const think = (page: Page) => page.waitForTimeout(THINK_MS + Math.random() * THINK_MS);

// Same rule as performance.spec.ts: no retries, a first-attempt budget failure fails the run.
test.describe.configure({ retries: 0 });

const pointerCount = (page: Page) => page.getByTestId('pointer-layer').getAttribute('data-pointer-count').then(Number);

interface Probe {
  stop(): Promise<{ times: number[]; failures: string[] }>;
}

/** e2e/probe-round-trips.ts in a process of its own, so a busy test runner cannot make the server look slow. */
function startProbe(cardId: Id): Probe {
  const child = spawn('bun', ['e2e/probe-round-trips.ts', API, BOARD, cardId], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PROBE_TOKEN: tokenFor('admin') },
  });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  const done = new Promise<void>((resolve) => child.on('close', () => resolve()));
  return {
    async stop() {
      child.kill('SIGTERM');
      await done;
      return JSON.parse(out) as { times: number[]; failures: string[] };
    },
  };
}

test('one measured user among 19 others stays within the budget while everyone pans, zooms and drags', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const seeded = await getBoard(request, BOARD);
  const probeCard = seeded.cards.at(-1)!.id; // nobody drags this one; the probe writes notes on it
  // Two of the 14 roamers type, five characters a second each, into the description of the first dragger's card.
  const crowd = await startCrowd({
    baseUrl: API,
    board: BOARD,
    roamers: 14,
    draggers: 5,
    typists: { field: 'description', count: 2 },
  });
  const typedCard = crowd.draggerCardIds[0]!;
  const descriptionBefore = seeded.cards.find((c) => c.id === typedCard)!.description;
  const theirs = new Set([...crowd.draggerCardIds, probeCard]);
  let probe: Probe | null = null;
  try {
    await page.goto(`/?board=${BOARD}`);
    await expect(page.locator(CARDS).first()).toBeVisible();
    await expect.poll(() => pointerCount(page)).toBe(19);
    const before = (await getBoard(request, BOARD)).version;
    const writesBefore = crowd.stats().writes;
    const startedAt = Date.now();
    probe = startProbe(probeCard);
    const times: Record<string, number[]> = {};
    const drag = async (name: string) => {
      times[name] = (await dragCard(page, (id) => !theirs.has(id))).times;
    };
    const draggerCardsInView = async () => {
      let n = 0;
      for (const id of crowd.draggerCardIds) n += await page.getByTestId(`card-${id}`).count();
      return n;
    };

    await preset(page, 'Far', 0.2);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    times['zoom far-mid-close-mid-far'] = await zoomSweep(page);
    await preset(page, 'Far', 0.2);
    times['far scroll'] = await scroll(page);
    times['far shift-scroll'] = await shiftScroll(page);
    times['far drag'] = await dragPan(page);

    await preset(page, 'Mid', 0.5);
    await expect(page.locator(CARDS).first()).toBeVisible();
    times['mid scroll'] = await scroll(page);
    times['mid shift-scroll'] = await shiftScroll(page);
    times['mid drag'] = await dragPan(page);
    await drag('mid card drag');

    await preset(page, 'Close', 1);
    await expect(page.locator(CARDS).first()).toBeVisible();
    const closeWritesBefore = crowd.stats().writes;
    const inViewAtClose = await draggerCardsInView();
    times['close scroll'] = await scroll(page);
    times['close shift-scroll'] = await shiftScroll(page);
    times['close drag'] = await dragPan(page);
    await drag('close card drag');
    await preset(page, 'Close', 1); // the gestures may have moved the view off the crowd's cards
    times['close relation end drag'] = await dragRelationEnd(page, request, (id) => !theirs.has(id));
    const closeDrops = crowd.stats().writes - closeWritesBefore;

    // An open modal with the typists running: this user types into the same field, and their text arrives too.
    const description = page.getByRole('dialog').locator('.cm-content[aria-label="Description"]');
    await preset(page, 'Close', 1); // the gestures may have moved the view off the card
    await page.getByTestId(`card-${typedCard}`).click({ modifiers: ['Meta'] });
    await expect(description).toBeVisible();
    await description.click();
    times['modal with typists'] = await frameTimes(page, async () => {
      await page.keyboard.type('hello from the measured user', { delay: 60 });
      await page.waitForTimeout(1500);
    });
    // Stop the typists and let the last tokens arrive: each typist's letter then appears exactly as often as it was typed.
    // The letter, not the whole token. Tokens arrive whole, each one Yjs insert, and neither the merge nor the caret's
    // mapping splits them: the click above puts the caret wherever the middle of the field happens to be, which can be
    // inside a token, and that is where this user's words go. Seen with the caret just inside a `~B~`: `~A~~hello from
    // the measured userB~`, and with it between tokens every token stays whole. Every character is still there.
    crowd.stopTyping();
    const occurrences = (text: string, token: string) => text.split(token.replaceAll('~', '')).length - 1;
    for (const { token, count } of crowd.typed()) {
      const added = async () =>
        occurrences((await description.textContent()) ?? '', token) - occurrences(descriptionBefore, token);
      await expect.poll(added, { message: `typist ${token} typed ${count}` }).toBe(count);
    }
    const tildes = (text: string) => text.split('~').length - 1;
    const tokensTyped = crowd.typed().reduce((sum, { count }) => sum + count, 0);
    expect(tildes((await description.textContent()) ?? '') - tildes(descriptionBefore)).toBe(2 * tokensTyped);
    expect(await description.textContent()).toContain('hello from the measured user');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The crowd was there for the whole measurement, not only at the start.
    const seconds = (Date.now() - startedAt) / 1000;
    const { writes, errors, connected } = crowd.stats();
    const { times: roundTrips, failures } = await probe.stop();
    probe = null;
    log(
      `${Math.round(seconds)} s measured, ${writes - writesBefore} crowd writes, ${connected} bots connected, ` +
        `${inViewAtClose} dragger cards in view at Close, ${closeDrops} crowd drops during the Close gestures, ` +
        `round trip p95 ${Math.round(p95(roundTrips))} ms`,
    );
    expectWithinBudget(times);
    expect(errors, 'the crowd reported errors, an unexpected close among them').toEqual([]);
    expect(failures).toEqual([]);
    expect(connected, 'bots still connected after the gestures').toBe(19);
    expect(await pointerCount(page), 'pointers still drawn after the gestures').toBe(19);
    expect(writes - writesBefore, `the drags kept running through ${Math.round(seconds)} s`).toBeGreaterThanOrEqual(
      MIN_WRITES_PER_SECOND * seconds,
    );
    // The draggers' cards sit around the board's centre, which the presets frame: a remote drop is on screen at Close.
    expect(inViewAtClose, 'a dragger card in view at Close').toBeGreaterThan(0);
    expect(closeDrops, 'a remote drop during the Close gestures').toBeGreaterThan(0);
    expect(
      p95(roundTrips),
      `round trips with 19 bots moving pointers at 15 Hz (ms): ${JSON.stringify(roundTrips.map(Math.round))}`,
    ).toBeLessThan(ROUND_TRIP_BUDGET_MS);
    // The crowd's drops, this user's two drags and the probe's notes all landed.
    expect((await getBoard(request, BOARD)).version).toBeGreaterThanOrEqual(
      before + (writes - writesBefore) + 2 + roundTrips.length,
    );
  } finally {
    await probe?.stop();
    await crowd.stop();
  }
});

/**
 * Chromium at a lower priority. Twenty busy renderers take every core of the machine, and then the server and the
 * round-trip probe wait for a core like everyone else: the measured round trip (and the server's event loop, which
 * stalled for up to 700 ms at the same time without using any CPU) would be the laptop's, not the server's. A real
 * deployment has the server elsewhere; this keeps the server ahead of the browsers here. macOS ignores `nice` for
 * this, but honours a QoS clamp.
 */
async function launchBelowServer(): Promise<{ browser: Browser; remove: () => void }> {
  const lower = process.platform === 'darwin' ? 'taskpolicy -c utility' : 'nice -n 15';
  const dir = mkdtempSync(join(tmpdir(), 'sa-chromium-'));
  const wrapper = join(dir, 'chromium-low-priority.sh');
  writeFileSync(wrapper, `#!/bin/sh\nexec ${lower} "${chromium.executablePath()}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return {
    browser: await chromium.launch({ executablePath: wrapper }),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('twenty real browsers pan, zoom and drag at once, and all end up agreeing', async ({ request }) => {
  test.setTimeout(600_000);
  const started = Date.now();
  const { browser, remove } = await launchBelowServer();
  const sessions = await browserSessions(API, BROWSERS, { canvas: BOARD });
  // Opening the board puts each person on its roster, a change each: all twenty join before the version is read.
  for (const session of sessions) await joinRoster(BOARD, `sab_session=${session.value}`);
  const board = await getBoard(request, BOARD);
  const probeCard = board.cards.at(-1)!.id; // nobody drags this one; the probe writes notes on it
  const baseline = board.version; // after the people were added

  const errors: string[] = [];
  const pages: Page[] = [];
  const contexts = [] as Awaited<ReturnType<Browser['newContext']>>[];
  let pointerMessages = 0; // sent by the browsers, counted on their sockets
  let probe: Probe | null = null;

  try {
    for (const [i, session] of sessions.entries()) {
      const context = await browser.newContext();
      // The session is valid on both hosts the app is reached by: the web origin and the API's.
      await context.addCookies(
        ['localhost', '127.0.0.1'].map((domain) => ({ name: 'sab_session', value: session.value, domain, path: '/' })),
      );
      contexts.push(context);
      const page = await context.newPage();
      page.on('console', (m) => {
        // The app has no favicon, so every first page load logs one 404 for it: not an error of the board.
        if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico'))
          errors.push(`user ${i + 1}: ${m.text()} (${m.location().url})`);
      });
      page.on('pageerror', (e) => errors.push(`user ${i + 1}: ${e.message}`));
      page.on('websocket', (ws) =>
        ws.on('framesent', (frame) => {
          if (String(frame.payload).includes('"t":"pointer"')) pointerMessages++;
        }),
      );
      await page.goto(`/?board=${BOARD}`);
      pages.push(page);
    }
    for (const page of pages) {
      await expect(page.locator('.react-flow__viewport')).toBeVisible();
      await preset(page, 'Mid', 0.5);
      await expect(page.locator(CARDS).first()).toBeVisible();
    }
    log('pages open');
    for (const page of pages) await expect.poll(() => pointerCount(page), { timeout: 30_000 }).toBe(BROWSERS - 1);

    // A card belongs to the first browser to drag it, so no two browsers ever drop on one card (about 40 are in view).
    // Two of the browsers also type into one shared description, one token a round each, and no one drags that card.
    // A card whose centre is on screen and not covered: the nearest to the middle of the view, so every browser can click it.
    const sharedCard = await pages[0]!.locator(CARDS).evaluateAll((els, probe) => {
      const pane = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
      const [cx, cy] = [pane.x + pane.width / 2, pane.y + pane.height / 2];
      const visible = els
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ el, r }) => {
          const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
          const top = document.elementFromPoint(x, y);
          return (
            el.getAttribute('data-testid') !== `card-${probe}` &&
            r.x > pane.x &&
            r.y > pane.y &&
            r.right < pane.right &&
            r.bottom < pane.bottom &&
            !!top &&
            el.contains(top)
          );
        })
        .sort((a, b) => Math.hypot(a.r.x - cx, a.r.y - cy) - Math.hypot(b.r.x - cx, b.r.y - cy));
      return visible[0]?.el.getAttribute('data-testid')?.replace(/^card-/, '') ?? '';
    }, probeCard);
    expect(sharedCard, 'a card on screen to share').not.toBe('');
    // What the card holds keeps the typists' two ends apart, so it gets a description of its own (one more version).
    const descriptionBefore = 'Shared notes';
    await command(request, BOARD, {
      type: 'card.update',
      cardId: sharedCard,
      patch: { description: descriptionBefore },
    });
    const seeded = 1;
    const typedTokens: string[] = [];
    const typeShared = async (page: Page, user: number, round: number) => {
      const token = `u${user}r${round}`;
      log(`typing ${token}`);
      typedTokens.push(token);
      await preset(page, 'Mid', 0.5);
      await page.getByTestId(`card-${sharedCard}`).dispatchEvent('click', { metaKey: true });
      const description = page.getByRole('dialog').locator('.cm-content[aria-label="Description"]');
      await expect(description).toBeVisible({ timeout: 20_000 });
      await description.click();
      // The two typists write at different ends. Two people typing at the same spot at once can interleave (Yjs keeps
      // each one's own text in order, not each word whole), and then "every token once" would not hold.
      if (user === 0) {
        await page.keyboard.press(TO_START);
        await page.keyboard.type(`${token} `, { delay: 40 });
      } else {
        await page.keyboard.press(TO_END);
        await page.keyboard.type(` ${token} `, { delay: 40 });
      }
      await expect(description).toContainText(token);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    };
    const owners = new Map<Id, number>([
      [probeCard, -1],
      [sharedCard, -1],
    ]);
    const claimFor = (user: number) => (id: Id) => (owners.get(id) ?? owners.set(id, user).get(id)) === user;
    log('all 20 pages see 19 pointers; gestures start');
    probe = startProbe(probeCard);
    const frames: { user: number; pan: number[]; zoom: number[]; cardDrag: number[] }[] = [];
    const dropped = new Map<Id, { x: number; y: number }>();
    let dragged = 0;
    await Promise.all(
      pages.map(async (page, i) => {
        const mine = { user: i + 1, pan: [] as number[], zoom: [] as number[], cardDrag: [] as number[] };
        frames.push(mine);
        await page.waitForTimeout(Math.random() * 3000); // people do not start in step
        for (let round = 0; round < ROUNDS; round++) {
          if (i < 2) await typeShared(page, i, round);
          mine.pan.push(p95(await dragPan(page)));
          await think(page);
          mine.zoom.push(p95(await zoomMidClose(page)));
          await think(page);
          const drag = await dragCard(page, claimFor(i));
          mine.cardDrag.push(p95(drag.times));
          dropped.set(drag.cardId, drag.to); // a later drop of the same card by its owner replaces the earlier one
          dragged++;
          await think(page);
        }
      }),
    );
    const { times: roundTrips, failures } = await probe.stop();
    probe = null;
    const probes = roundTrips.length;
    errors.push(...failures);

    // Frame times per user, logged first so a failing run still shows them. Not asserted: twenty renderers share this
    // machine's CPU, so a budget here would measure the laptop.
    const round = (n: number) => Math.round(n * 10) / 10;
    for (const f of frames.sort((a, b) => a.user - b.user)) {
      console.log(
        `user ${f.user} frame p95 (ms) per round: pan ${f.pan.map(round)}, zoom ${f.zoom.map(round)}, card drag ${f.cardDrag.map(round)}`,
      );
    }
    console.log(
      `20 browsers: ${Math.round((Date.now() - started) / 1000)} s, ${dragged} drags + ${probes} probes, ` +
        `${pointerMessages} pointer messages sent by the browsers, round trip p95 ${Math.round(p95(roundTrips))} ms`,
    );

    // Everything landed: the version grew by the drags plus the probes, and every card sits where it was dropped.
    const drags = BROWSERS * ROUNDS;
    expect(dragged).toBe(drags);
    const final = await getBoard(request, BOARD);
    // Each save of the shared description is a version of its own, and is not one of the drags or probes (the seeded
    // description is the one other card.update, not by shared text).
    const changesRes = await request.get(`${API}/api/boards/${BOARD}/changes?afterSeq=${baseline}`);
    const saves = ((await changesRes.json()) as { via?: string }[]).filter((c) => c.via === 'shared-text').length;
    expect(saves, 'the shared description was saved').toBeGreaterThan(0);
    expect(final.version).toBe(baseline + seeded + drags + probes + saves);
    for (const [cardId, at] of dropped) {
      const card = final.cards.find((c) => c.id === cardId)!;
      expect({ x: card.x, y: card.y }, `card ${cardId} is where it was dropped`).toEqual({ x: at.x, y: at.y });
    }
    // Every browser sees the same board, within 5 s of the last change (all pages checked at once).
    await Promise.all(
      pages.map((page, i) =>
        expect(page.locator('.canvas'), `user ${i + 1} caught up`).toHaveAttribute(
          'data-board-version',
          String(final.version),
          { timeout: 5000 },
        ),
      ),
    );
    // The text is exact: what the card held before, intact, with every token once around it, and nothing else.
    const shared = final.cards.find((c) => c.id === sharedCard)!.description;
    const kept = descriptionBefore.trim();
    const at = shared.indexOf(kept);
    expect(at, 'earlier text kept').toBeGreaterThanOrEqual(0);
    const added = `${shared.slice(0, at)} ${shared.slice(at + kept.length)}`;
    expect(added.split(/\s+/).filter(Boolean).sort()).toEqual([...typedTokens].sort());
    expect(errors, 'console and page errors').toEqual([]);
    expect(p95(roundTrips), `round trips (ms): ${JSON.stringify(roundTrips.map(Math.round))}`).toBeLessThan(
      ROUND_TRIP_BUDGET_MS,
    );
  } finally {
    await probe?.stop();
    await Promise.all(contexts.map((c) => c.close()));
    await browser.close();
    remove();
  }
});
