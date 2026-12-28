// Highlighting chains (user-review phase 7) in a real browser: selecting a card lights its chain across boards, links and
// clones; root blocks get a red ring, impacted cards a red tint, at Close and on the Far card shapes, and the chain chip
// counts the chain and jumps to its roots. Runs on the login server (access project) as the org admin; the world (R and
// B0 block W on A, W blocks X on B over a link, W is cloned on H) is e2e/highlighting-world.ts.

import { ADMIN, actor, jump, openPicker, post } from './access-helpers';
import { signInWide } from './clone-world';
import { expect, type Page, test } from './fixtures';
import { cameraSettled, cardNode, uniqueBoardId, viewport } from './helpers';
import { CLONE, makeWorld, openChain, type World } from './highlighting-world';

/** Selects a card with a plain click on its face (the click flips it too; the marks are on the node, both faces). */
async function select(page: Page, boardId: string, cardId: string) {
  await cardNode(page, boardId, cardId).getByTestId(`card-${cardId}`).click();
  await expect(cardNode(page, boardId, cardId)).toHaveClass(/selected/);
}

const chip = (page: Page) => page.getByTestId('chain-chip');

/** The whole chain of the world lit: R and B0 ringed, W, X and W's clone tinted, the rest of A and B dimmed. */
async function expectChainLit(page: Page, w: World) {
  for (const id of ['r', 'b0']) await expect(cardNode(page, w.a, id)).toHaveClass(/\bchain-root\b/);
  for (const [boardId, cardId] of [
    [w.a, 'w'],
    [w.b, 'x'],
    [w.h, CLONE],
  ] as const) {
    await expect(cardNode(page, boardId, cardId)).toHaveClass(/\bchain-impacted\b/);
  }
  for (const [boardId, cardId] of [
    [w.a, 'elsewhere'],
    [w.b, 'unrelated'],
  ] as const) {
    await expect(cardNode(page, boardId, cardId)).toHaveClass(/\bdimmed\b/);
    await expect(cardNode(page, boardId, cardId)).not.toHaveClass(/\bchain-(root|impacted)\b/);
  }
}

/** Whether a card is centred in the pane (a jump's target), within a few pixels. */
async function centred(page: Page, boardId: string, cardId: string) {
  const pane = await page.locator('.react-flow').boundingBox();
  const card = await cardNode(page, boardId, cardId).boundingBox();
  if (!pane || !card) return false;
  const dx = card.x + card.width / 2 - (pane.x + pane.width / 2);
  const dy = card.y + card.height / 2 - (pane.y + pane.height / 2);
  return Math.abs(dx) < 4 && Math.abs(dy) < 4;
}

test('selecting R rings R and B0, tints W and X and W’s clone on H, dims the rest of A and B', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-lit'));
  await openChain(page, w);
  for (const id of ['r', 'b0', 'w', 'elsewhere']) {
    await expect(cardNode(page, w.a, id)).not.toHaveClass(/\b(chain-root|chain-impacted|dimmed)\b/);
  }
  await expect(chip(page)).toHaveCount(0);
  await select(page, w.a, 'r');
  await expectChainLit(page, w);
  // H's other card is outside the chain on a board the chain reaches (through the clone).
  await expect(cardNode(page, w.h, 'bystander')).toHaveClass(/\bdimmed\b/);
  // Esc clears the selection, and with it every mark and the chip.
  await page.keyboard.press('Escape');
  await expect(page.locator('.react-flow__node.chain-root, .react-flow__node.chain-impacted')).toHaveCount(0);
  await expect(chip(page)).toHaveCount(0);
});

test('the chip reads "Chain: 4 cards on 3 boards · 2 root blocks" and jumps to R, then B0, keeping the selection', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-chip'));
  await openChain(page, w);
  await select(page, w.a, 'r');
  await expect(chip(page)).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
  // The roots in the chip's order: both on A (one board, so by their place in A's cards: R was made first).
  for (const root of ['r', 'b0', 'r']) {
    await chip(page).click();
    await cameraSettled(page);
    await expect.poll(() => centred(page, w.a, root), `the view is centred on ${root}`).toBe(true);
    expect((await viewport(page)).zoom).toBeCloseTo(1, 2); // a card jump lands at Close
    // The selection and the focused board stay: R is still selected, the chain still lit, the chip still there.
    await expect(cardNode(page, w.a, 'r')).toHaveClass(/selected/);
    await expect(cardNode(page, w.a, root)).toHaveClass(/\bchain-root\b/);
    await expect(cardNode(page, w.a, 'w')).toHaveClass(/\bchain-impacted\b/);
    await expect(chip(page)).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
  }
});

test('selecting the clone on H lights the same chain', async ({ browser, baseURL, request }) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-clone'));
  await openChain(page, w);
  await select(page, w.h, CLONE);
  await expectChainLit(page, w);
  await expect(chip(page)).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
});

test('B0 turning Done drops it from R’s chain live, R stays selected and the chip says 1 root block', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-done'));
  await openChain(page, w);
  await select(page, w.a, 'r');
  await expect(chip(page)).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
  // Marked Done through the API, so nothing in this page touches the selection: the change arrives live.
  await post(page, `/api/boards/${w.a}/commands`, { command: { type: 'card.toggleDone', cardId: 'b0' }, actor });
  // A Done card blocks nothing (a blocking edge needs both ends open), so B0 is no longer pulled into R's chain.
  await expect(cardNode(page, w.a, 'b0')).not.toHaveClass(/\bchain-root\b/);
  await expect(cardNode(page, w.a, 'b0')).toHaveClass(/\bdimmed\b/);
  await expect(chip(page)).toHaveText('Chain: 3 cards on 3 boards · 1 root block');
  await expect(cardNode(page, w.a, 'r')).toHaveClass(/selected/);
  await expect(cardNode(page, w.a, 'r')).toHaveClass(/\bchain-root\b/);
  for (const [boardId, cardId] of [
    [w.a, 'w'],
    [w.b, 'x'],
    [w.h, CLONE],
  ] as const) {
    await expect(cardNode(page, boardId, cardId)).toHaveClass(/\bchain-impacted\b/);
  }
});

// --- S1: chain modes and the "Impacted by a block" filter (chain-modes design) ---------------------------------------

/** A modified click on a card's face: ⇧ for upstream, ⇧⌘ for downstream. */
async function clickWith(page: Page, boardId: string, cardId: string, modifiers: ('Shift' | 'Meta' | 'Control')[]) {
  await cardNode(page, boardId, cardId).getByTestId(`card-${cardId}`).click({ modifiers });
}

test('⇧-click shows W’s upstream chain: R and B0 ringed, W tinted, X off the chain, no flip', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-up'));
  await openChain(page, w);
  await clickWith(page, w.a, 'w', ['Shift']);
  await expect(cardNode(page, w.a, 'w')).toHaveClass(/selected/);
  await expect(chip(page)).toHaveText('Upstream: 3 cards on 2 boards · 2 root blocks');
  for (const id of ['r', 'b0']) await expect(cardNode(page, w.a, id)).toHaveClass(/\bchain-root\b/);
  await expect(cardNode(page, w.a, 'w')).toHaveClass(/\bchain-impacted\b/);
  await expect(cardNode(page, w.h, CLONE)).toHaveClass(/\bchain-impacted\b/);
  await expect(cardNode(page, w.a, 'elsewhere')).toHaveClass(/\bdimmed\b/);
  // B is not reached upstream: X carries no mark, and B is not dimmed.
  await expect(cardNode(page, w.b, 'x')).not.toHaveClass(/\b(chain-root|chain-impacted|dimmed)\b/);
  // ⇧-click selects without flipping the card.
  await expect(cardNode(page, w.a, 'w').locator('.flipped')).toHaveCount(0);
});

test('⇧⌘-click shows W’s downstream chain and opens nothing; a plain click on another card is full again', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-down'));
  await openChain(page, w);
  await clickWith(page, w.a, 'w', ['Shift', 'Meta']);
  await expect(cardNode(page, w.a, 'w')).toHaveClass(/selected/);
  await expect(chip(page)).toHaveText('Downstream: 2 cards on 3 boards');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // W is held up from upstream (not shown), so it stays impacted, as X is; R and B0 are off this chain.
  for (const [boardId, cardId] of [
    [w.a, 'w'],
    [w.b, 'x'],
    [w.h, CLONE],
  ] as const) {
    await expect(cardNode(page, boardId, cardId)).toHaveClass(/\bchain-impacted\b/);
  }
  for (const id of ['r', 'b0']) {
    await expect(cardNode(page, w.a, id)).toHaveClass(/\bdimmed\b/);
    await expect(cardNode(page, w.a, id)).not.toHaveClass(/\bchain-root\b/);
  }
  await select(page, w.a, 'r');
  await expect(chip(page)).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
});

test('the meeting gestures keep their meaning and the mode: ⌃-click pops the status, ⌘-click opens the card', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-gest'));
  await openChain(page, w);
  await clickWith(page, w.a, 'w', ['Shift']);
  await expect(chip(page)).toHaveText('Upstream: 3 cards on 2 boards · 2 root blocks');
  await clickWith(page, w.a, 'w', ['Control']);
  await expect(page.getByTestId('status-popup')).toBeVisible();
  await expect(chip(page)).toHaveText('Upstream: 3 cards on 2 boards · 2 root blocks');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('status-popup')).toHaveCount(0);
  await clickWith(page, w.a, 'w', ['Meta']);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // ⌥-click on W marks it Done: a Done card holds nothing up and waits on nothing.
  await cardNode(page, w.a, 'w')
    .getByTestId('card-w')
    .click({ modifiers: ['Alt'] });
  await expect(cardNode(page, w.b, 'x')).not.toHaveClass(/\bchain-impacted\b/);
  await expect(cardNode(page, w.a, 'r')).not.toHaveClass(/\bchain-root\b/);
});

test('"Impacted by a block" keeps R, B0 and W on A, X on B, and hides the rest', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(page, uniqueBoardId('hl-filter'));
  await openChain(page, w);
  const turnOn = async (boardId: string, cardId: string) => {
    await select(page, boardId, cardId); // focuses its board: Filters belong to the focused board
    await page.keyboard.press('Escape');
    // The bar stays open when the focus moves to another board, and then shows that board's filter.
    if ((await page.locator('#filterbar').count()) === 0) await page.getByRole('button', { name: /^Filters/ }).click();
    await expect(page.locator('#filterbar')).toBeVisible();
    await page
      .getByRole('group', { name: 'Filters', exact: true })
      .getByRole('button', { name: 'Impacted by a block', exact: true })
      .click();
  };
  await turnOn(w.a, 'w');
  await expect(page.getByTestId('card-elsewhere')).toHaveCount(0);
  for (const id of ['r', 'b0', 'w']) await expect(page.getByTestId(`card-${id}`)).toBeVisible();
  await turnOn(w.b, 'x');
  await expect(page.getByTestId('card-unrelated')).toHaveCount(0);
  await expect(page.getByTestId('card-x')).toBeVisible();
  // Live: W turning Done frees X (a Done card holds nothing up); the filter follows.
  await post(page, `/api/boards/${w.a}/commands`, { command: { type: 'card.toggleDone', cardId: 'w' }, actor });
  await expect(page.getByTestId('card-x')).toHaveCount(0);
});

test('zooming out to Far keeps the marks', async ({ browser, baseURL, request }) => {
  const page = await signInWide(browser, baseURL, request, ADMIN);
  // Counts the Far layer's chain marks as they are drawn: the root ring (a #d64545 stroke 12 units wide; the blocks link
  // line shares the colour but not the width), the impact tint (a fill) and every fill (the shapes themselves). Installed
  // before the page loads.
  await page.addInitScript(() => {
    const w = window as unknown as { __rings: number; __tints: number; __fills: number };
    w.__rings = 0;
    w.__tints = 0;
    w.__fills = 0;
    const proto = CanvasRenderingContext2D.prototype;
    const { stroke, fill } = proto;
    proto.stroke = function (...args: [Path2D?]) {
      if (String(this.strokeStyle).toLowerCase() === '#d64545' && this.lineWidth === 12) w.__rings++;
      return stroke.apply(this, args as [Path2D]);
    };
    proto.fill = function (...args: unknown[]) {
      w.__fills++;
      if (String(this.fillStyle).replace(/\s/g, '') === 'rgba(214,69,69,0.45)') w.__tints++;
      return (fill as (...a: unknown[]) => void).apply(this, args);
    };
  });
  const marks = () =>
    page.evaluate(() => {
      const w = window as unknown as { __rings: number; __tints: number; __fills: number };
      return { rings: w.__rings, tints: w.__tints, fills: w.__fills };
    });
  const resetMarks = () =>
    page.evaluate(() => {
      const w = window as unknown as { __rings: number; __tints: number; __fills: number };
      w.__rings = 0;
      w.__tints = 0;
      w.__fills = 0;
    });
  const toFar = async () => {
    await page.getByRole('button', { name: 'Far', exact: true }).click();
    await cameraSettled(page);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    await expect(page.locator('.react-flow__node-card')).toHaveCount(0);
  };
  const w = await makeWorld(page, uniqueBoardId('hl-far'));
  await openChain(page, w);

  // Before a selection: the Far shapes are drawn without a mark.
  await resetMarks();
  await toFar();
  await expect.poll(async () => (await marks()).fills, 'card shapes drawn at Far').toBeGreaterThan(0);
  expect(await marks()).toMatchObject({ rings: 0, tints: 0 });

  await openPicker(page);
  await jump(page, 'Chain');
  await expect(cardNode(page, w.a, 'r')).toBeVisible();
  await select(page, w.a, 'r');
  await expectChainLit(page, w);
  await resetMarks();
  await toFar();
  // The selection carries over: R and B0 ringed, W, X and the clone tinted, on the card shapes.
  await expect.poll(async () => (await marks()).rings, 'root rings drawn at Far').toBe(2);
  await expect.poll(async () => (await marks()).tints, 'impact tints drawn at Far').toBe(3);
  await expect(chip(page)).toHaveText('Chain: 4 cards on 3 boards · 2 root blocks');
});
