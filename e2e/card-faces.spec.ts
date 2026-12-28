// Card faces: nothing on the front of a card may show while its back does (a mirrored chip once did). Seeded over REST
// on a canvas of two boards. The guard, `expectNoFrontOnBack`, is in e2e/helpers.ts. Add a variant when a card gets a
// new look, in the spec whose world has it: VARIANTS and the tests below (the check-in New flag, the ⌥-drag mark, the
// chain marks), the story map's "Now in" mark in e2e/story-map.spec.ts, and a custom card type's face, with the proof
// that the guard fails on an overhanging mark, in e2e/card-types.spec.ts.

import { authHeaders } from './auth';
import { FAKE_GITHUB_TOKEN } from './fake-github-token';
import { expect, type Page, test } from './fixtures';
import {
  API,
  bot,
  cameraSettled,
  cardNode,
  command,
  expectNoFrontOnBack,
  frame,
  seedCanvas,
  uniqueBoardId,
  viewport,
} from './helpers';

interface Variant {
  name: string;
  board: 'owner' | 'host';
  /** The card's id on its board; the front is `card-<id>`, the back `card-back-<id>`. */
  card: string;
  /** False for a card that does not flip. */
  flips: boolean;
}

const VARIANTS: Variant[] = [
  { name: 'a plain card', board: 'owner', card: 'plain', flips: true },
  { name: 'a card linked to a value card', board: 'owner', card: 'valued', flips: true },
  { name: 'a card cloned onto another board (the source)', board: 'owner', card: 'src', flips: true },
  { name: 'the clone', board: 'host', card: 'k1', flips: true },
  { name: 'a clone whose source is deleted (placeholder)', board: 'host', card: 'k2', flips: false },
  { name: 'a card linked to a tracker issue', board: 'owner', card: 'tracked', flips: true },
  { name: 'a card a two-way sync flagged (sync mark)', board: 'owner', card: 'flagged', flips: true },
];

/** The brainstorm board's variants: the board is `owner` in `seedBrainstorm`'s world, Delivery (the send's target) `host`. */
const BRAINSTORM_VARIANTS: Variant[] = [
  { name: 'a sticky', board: 'owner', card: 'st', flips: true },
  { name: 'a theme', board: 'owner', card: 'theme1', flips: true },
  { name: 'a sent clone', board: 'owner', card: 'sent', flips: true },
  { name: 'a member of a pending proposal', board: 'owner', card: 'p1', flips: true },
];

/**
 * A brainstorm board with a sticky, a theme (an accepted proposal), a pending proposal of two stickies (an agent's) and a
 * sticky that was sent to Delivery, which leaves a clone with the "Sent" mark.
 */
async function seedBrainstorm(request: Parameters<typeof seedCanvas>[0]) {
  const canvasId = uniqueBoardId('faces-bs');
  const [owner, host] = [`${canvasId}-bs`, `${canvasId}-main`];
  await request.post(`${API}/api/canvases`, { data: { id: canvasId, name: canvasId }, headers: authHeaders('admin') });
  for (const [id, title, type] of [
    [owner, 'Ideas night', 'brainstorm'],
    [host, 'Delivery', undefined],
  ] as const) {
    const res = await request.post(`${API}/api/boards`, {
      data: { id, title, canvasId, ...(type && { type }) },
      headers: authHeaders('admin'),
    });
    if (!res.ok()) throw new Error(`creating ${id} failed: ${res.status()} ${await res.text()}`);
  }
  await command(request, host, { type: 'lane.create', lane: { id: 'lane-1', title: 'First lane' } });
  const stickies = ['st', 't1', 't2', 'p1', 'p2', 'sent'];
  for (const [n, id] of stickies.entries()) {
    await command(request, owner, {
      type: 'card.create',
      card: { id, laneId: 'ideas', title: `Sticky ${id}`, x: 1900 + (n % 3) * 300, y: 1000 + Math.floor(n / 3) * 260 },
    });
  }
  const { board } = await command(request, owner, {
    type: 'brainstorm.propose',
    title: 'A theme',
    description: 'why',
    cardIds: ['t1', 't2'],
  });
  const proposalId = board.brainstorm?.proposals[0]?.id ?? '';
  await command(request, owner, { type: 'brainstorm.accept', proposalId, themeId: 'theme1' });
  await command(
    request,
    owner,
    { type: 'brainstorm.propose', title: 'Pending', description: 'why', cardIds: ['p1', 'p2'] },
    bot,
  );
  await command(request, owner, {
    type: 'card.moveToBoard',
    to: host,
    places: [{ cardId: 'sent', laneId: 'lane-1', zoneId: null, x: 40, y: 60 }],
  });
  return { canvasId, boards: { owner, host } };
}

/** Links card `tracked` to an issue the way only a run can: the owner board exports it to e2e/fake-github.ts. */
async function linkToTracker(boardId: string) {
  const api = async (path: string, body: unknown, method = 'POST') => {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { ...authHeaders('admin'), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path} failed: ${res.status} ${await res.text()}`);
  };
  await api(
    `/api/boards/${boardId}/tracker`,
    { provider: 'github', target: `e2e/${boardId}`, secret: FAKE_GITHUB_TOKEN },
    'PUT',
  );
  await api(`/api/boards/${boardId}/tracker/export`, { cardIds: ['tracked'] });
}

async function seed(request: Parameters<typeof seedCanvas>[0], names: [string, string] = ['owner', 'host']) {
  const canvasId = uniqueBoardId('faces');
  const [owner, host] = [`${canvasId}-${names[0]}`, `${canvasId}-${names[1]}`];
  await seedCanvas(request, canvasId, [owner, host]);
  await command(request, owner, {
    type: 'valueCard.add',
    laneId: 'lane-1',
    valueCard: { id: 'v1', title: 'Ship it' },
  });
  const cards = [
    { id: 'plain', title: 'Plain card', x: 40 },
    { id: 'valued', title: 'Valued card', x: 300, valueCardIds: ['v1'] },
    { id: 'src', title: 'Cloned source', x: 560 },
    { id: 'gone', title: 'Soon deleted', x: 820 },
    { id: 'tracked', title: 'Tracked card', x: 1080 },
    { id: 'flagged', title: 'Flagged card', x: 1340 },
  ];
  for (const c of cards) {
    await command(request, owner, {
      type: 'card.create',
      card: { laneId: 'lane-1', y: 60, statusId: 'in-progress', ...c },
    });
  }
  for (const [id, cardId, x] of [
    ['k1', 'src', 40],
    ['k2', 'gone', 300],
  ] as const) {
    await command(request, host, {
      type: 'clone.add',
      clone: { id, of: { boardId: owner, cardId }, laneId: 'lane-1', x, y: 60 },
    });
  }
  await command(request, owner, { type: 'card.delete', cardId: 'gone' });
  await linkToTracker(owner);
  // The marks a two-way run leaves (a conflict); any editor may set marks without a note, which is all the face shows.
  await command(request, owner, {
    type: 'card.syncMarks',
    cardId: 'flagged',
    marks: [{ kind: 'conflict', field: 'title', at: '2026-11-14T09:00:00.000Z' }],
  });
  // A title of 3-4 lines at Close, on the source and on its clone: the chip must not run under it.
  await command(request, owner, {
    type: 'card.create',
    card: {
      id: 'long',
      title: 'A very long title that wraps over three or four lines of the card so the chip has to make room',
      laneId: 'lane-1',
      y: 60,
      x: 820,
      statusId: 'in-progress',
    },
  });
  await command(request, host, {
    type: 'clone.add',
    clone: { id: 'k3', of: { boardId: owner, cardId: 'long' }, laneId: 'lane-1', x: 560, y: 60 },
  });
  return { canvasId, boards: { owner, host } };
}

test('with reduced motion the front is hidden at once, with no delay', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { canvasId, boards } = await seed(request);
  await page.goto(`/?canvas=${canvasId}&board=${boards.owner}`);
  await page.getByTestId('card-plain').click();
  await expect(page.getByTestId('card-back-plain')).toBeVisible();
  // One read, no polling: the switch has already happened.
  const state = await page.getByTestId('card-plain').evaluate((el) => ({
    visibility: getComputedStyle(el).visibility,
    delay: getComputedStyle(el).transitionDelay,
    animations: el.closest('.card-inner')?.getAnimations({ subtree: true }).length,
  }));
  expect(state).toEqual({ visibility: 'hidden', delay: '0s', animations: 0 });
  await expectNoFrontOnBack(page, 'card-plain');
});

test.describe('nothing on the front shows on the back', () => {
  for (const variant of VARIANTS) {
    test(variant.name, async ({ page, request }) => {
      const { canvasId, boards } = await seed(request);
      await page.goto(`/?canvas=${canvasId}&board=${boards[variant.board]}`);
      const front = variant.flips ? `card-${variant.card}` : `clone-gone-${variant.card}`;
      await expect(page.getByTestId(front)).toBeVisible();
      const isClone = variant.card === 'k1';
      // The front chip may be icon-only at this zoom; its title always carries the location.
      const isSource = variant.card === 'src';
      const frontTitle = isClone ? await page.getByTestId(`clone-mark-${variant.card}`).getAttribute('title') : '';
      const sourceTitle = isSource ? await page.getByTestId('also-on-src').getAttribute('title') : '';
      const isTracked = variant.card === 'tracked';
      if (isTracked) await expect(page.getByTestId('ext-mark-tracked')).toHaveText(/^GH #\d+$/);
      const isFlagged = variant.card === 'flagged';
      if (isFlagged) await expect(page.getByTestId('sync-mark-flagged')).toBeVisible();
      await page.getByTestId(front).click();
      if (!variant.flips) {
        // The placeholder does not flip.
        await expect(page.locator('.card-inner.flipped')).toHaveCount(0);
        await expect(page.getByTestId(`card-back-${variant.card}`)).toHaveCount(0);
        return;
      }
      await expect(page.getByTestId(`card-back-${variant.card}`)).toBeVisible();
      if (isClone) {
        const backChip = page.getByTestId(`clone-mark-${variant.card}-back`);
        await expect(backChip).toBeVisible();
        // Icon only at Mid on both faces: the title carries the text.
        expect(frontTitle).toBeTruthy();
        expect(await backChip.getAttribute('title')).toBe(frontTitle);
      }
      if (isSource) {
        const backChip = page.getByTestId('also-on-src-back');
        await expect(backChip).toBeVisible();
        expect(sourceTitle).toMatch(/^Also on .+/);
        expect(await backChip.getAttribute('title')).toBe(sourceTitle);
      }
      if (isTracked) await expect(page.getByTestId('ext-back-tracked')).toContainText('GitHub e2e/');
      if (isFlagged) await expect(page.getByTestId('sync-back-flagged')).toHaveText('Sync conflict: title');
      await expectNoFrontOnBack(page, front);
    });
  }
});

// The brainstorm board's looks (a sticky, a theme, the "Sent" mark of a clone left by a send, a member of a proposal) are
// CSS and marks inside the front face, so the same rule holds.
test.describe('nothing on the front shows on the back of a brainstorm board', () => {
  for (const variant of BRAINSTORM_VARIANTS) {
    test(variant.name, async ({ page, request }) => {
      const { canvasId, boards } = await seedBrainstorm(request);
      await page.goto(`/?canvas=${canvasId}&board=${boards[variant.board as 'owner' | 'host']}`);
      const front = `card-${variant.card}`;
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await cameraSettled(page);
      await page.mouse.move(800, 450);
      // The board is 3,200 wide and Close opens on its right end: pan left until the card is drawn.
      for (let i = 0; i < 40 && (await page.getByTestId(front).count()) === 0; i++) {
        await page.mouse.wheel(-150, 0);
        await cameraSettled(page);
      }
      await expect(page.getByTestId(front)).toBeVisible();
      if (variant.card === 'sent') await expect(page.getByTestId('sent-sent')).toBeAttached();
      await page.getByTestId(front).click();
      await expect(page.getByTestId(`card-back-${variant.card}`)).toBeVisible();
      await expectNoFrontOnBack(page, front);
    });
  }
});

// The ⌥-drag mark (user-review phase 5) shows only mid-drag, when a card can't be flipped. So the variant checks the
// mark where it lives: inside the front face, with no visibility of its own, so the front's hiding rule covers it. The
// card is flipped by its class while the mark shows, and the same no-front-on-back check runs.
test('the ⌥-drag mark sits in the front face and is hidden with it', async ({ page, request }) => {
  const { canvasId, boards } = await seed(request);
  await page.goto(`/?canvas=${canvasId}&board=${boards.owner}`);
  await expect(page.getByTestId('card-plain')).toBeVisible();
  await page.keyboard.press('Shift+Digit0'); // fit the canvas: both boards on screen
  await cameraSettled(page);
  const host = await frame(page, boards.host).boundingBox();
  const card = await page.getByTestId('card-plain').boundingBox();
  if (!host || !card) throw new Error('not on screen');
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2, { steps: 15 });
  const mark = page.getByTestId('card-plain').locator('span.drag-clone-mark');
  await expect(mark).toBeVisible();
  expect(await mark.evaluate((el) => el.closest('.card.face')?.classList.contains('back'))).toBe(false);
  await page
    .locator('.card-inner', { has: page.getByTestId('card-plain') })
    .evaluate((el) => el.classList.add('flipped'));
  await expectNoFrontOnBack(page, 'card-plain');
  // Let go with ⌥ up over the card's own board: nothing crosses, and the mark goes.
  await page
    .locator('.card-inner', { has: page.getByTestId('card-plain') })
    .evaluate((el) => el.classList.remove('flipped'));
  await page.keyboard.up('Alt');
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(mark).toHaveCount(0);
});

// The check-in New flag hangs 9 px above the card: it must go with the front when a new card is flipped mid-meeting.
test('the check-in New flag hangs over the card and is hidden with the front', async ({ page, request }) => {
  // A board alone on its canvas: the walk moves the camera, and on a canvas of two the focus could follow it away.
  const boardId = uniqueBoardId('faces-new');
  await seedCanvas(request, boardId, [boardId]);
  await command(request, boardId, {
    type: 'card.create',
    card: { id: 'old', laneId: 'lane-1', title: 'Before the meeting', x: 40, y: 60, statusId: 'in-progress' },
  });
  await page.goto(`/?canvas=${boardId}&board=${boardId}`);
  await expect(page.getByTestId('card-old')).toBeVisible();
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  await cameraSettled(page);
  await command(
    request,
    boardId,
    { type: 'card.create', card: { id: 'fresh', laneId: 'lane-1', title: 'Arrived mid-meeting', x: 300, y: 60 } },
    bot,
  );
  const flag = page.getByTestId('new-fresh');
  await expect(flag).toBeVisible();
  // It overhangs: the guard's grid, grown by 12 px, reaches it.
  const [flagBox, cardBox] = [await flag.boundingBox(), await page.getByTestId('card-fresh').boundingBox()];
  expect(flagBox && cardBox && flagBox.y < cardBox.y).toBe(true);
  await page.getByTestId('card-fresh').click();
  await expect(page.getByTestId('card-back-fresh')).toBeVisible();
  await expect(flag).toBeHidden();
  await expectNoFrontOnBack(page, 'card-fresh');
});

test('at Close zoom the location chip stays inside the card and clear of its title, foot and badge', async ({
  page,
  request,
}) => {
  // Boards sit left to right by id, and Close zooms in on the gap between them, so the card may be off screen. In the
  // source's seed its board sorts first (on the left): pan left until the card is on screen. Its host board stays loaded
  // meanwhile (an unsubscribed board lingers 10 s), so the chip does not disappear.
  const clonePage = await seed(request, ['owner', 'host']);
  const sourcePage = await seed(request, ['a-owner', 'b-host']);
  for (const [seeded, board, card, chip] of [
    [clonePage, 'host', 'k1', 'clone-mark-k1'],
    [sourcePage, 'owner', 'src', 'also-on-src'],
    [clonePage, 'host', 'k3', 'clone-mark-k3'],
    [sourcePage, 'owner', 'long', 'also-on-long'],
  ] as const) {
    await page.goto(`/?canvas=${seeded.canvasId}&board=${seeded.boards[board]}`);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await cameraSettled(page);
    await page.mouse.move(600, 400);
    // Left first (the cards at the board's start), then back right past the start for the ones further along.
    for (let i = 0; i < 60 && (await page.getByTestId(`card-${card}`).count()) === 0; i++) {
      await page.mouse.wheel(i < 20 ? -150 : 150, 0);
      await cameraSettled(page);
    }
    const chipBox = page.getByTestId(chip);
    await expect(chipBox).toBeVisible();
    await expect(chipBox.locator('.clone-chip-text')).toBeVisible();
    const clash = await page.getByTestId(`card-${card}`).evaluate((face, id) => {
      const chipEl = face.querySelector(`[data-testid="${id}"]`) as HTMLElement;
      const c = chipEl.getBoundingClientRect();
      const f = face.getBoundingClientRect();
      const overlaps = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const hit = ['.title', '.foot', '.badge'].filter((sel) =>
        [...face.querySelectorAll(sel)].some((el) => overlaps(c, el.getBoundingClientRect())),
      );
      const inside = c.left >= f.left && c.right <= f.right && c.top >= f.top && c.bottom <= f.bottom;
      return { hit, inside };
    }, chip);
    expect(clash, `${chip} at Close`).toEqual({ hit: [], inside: true });
  }
});

/** Opens a seeded canvas on `board` at Close zoom and pans left until `card` is drawn (see the chip test above). */
async function closeOn(
  page: Page,
  seeded: { canvasId: string; boards: Record<string, string> },
  board: string,
  card: string,
) {
  await page.goto(`/?canvas=${seeded.canvasId}&board=${seeded.boards[board]}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await page.mouse.move(600, 400);
  for (let i = 0; i < 20 && (await page.getByTestId(`card-${card}`).count()) === 0; i++) {
    await page.mouse.wheel(-150, 0);
    await cameraSettled(page);
  }
  await expect(page.getByTestId(`card-${card}`)).toBeVisible();
}

test.describe('a location chip jumps to the other card', () => {
  test('a clone location centres the source card and selects it', async ({ page, request }) => {
    const seeded = await seed(request);
    await closeOn(page, seeded, 'host', 'k1');
    await page.getByTestId('clone-mark-k1').getByRole('button').click();
    await cameraSettled(page);
    await expect(cardNode(page, seeded.boards.owner, 'src')).toBeInViewport({ ratio: 1 });
    await expect(cardNode(page, seeded.boards.owner, 'src')).toHaveClass(/selected/);
  });

  test('the source chip centres its clone', async ({ page, request }) => {
    const seeded = await seed(request, ['a-owner', 'b-host']);
    await closeOn(page, seeded, 'owner', 'src');
    await page.getByTestId('also-on-src').getByRole('button').click();
    await cameraSettled(page);
    await expect(cardNode(page, seeded.boards.host, 'k1')).toBeInViewport({ ratio: 1 });
    await expect(cardNode(page, seeded.boards.host, 'k1')).toHaveClass(/selected/);
  });

  test('with reduced motion the jump is instant', async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const seeded = await seed(request);
    await closeOn(page, seeded, 'host', 'k1');
    await page.getByTestId('clone-mark-k1').getByRole('button').click();
    // Well under the 400 ms animation: no waiting for the camera to settle.
    await expect(cardNode(page, seeded.boards.owner, 'src')).toBeInViewport({ ratio: 1, timeout: 200 });
  });

  test('an alt-click on the location toggles Done and a ctrl-click opens the status pop-up, with no jump', async ({
    page,
    request,
  }) => {
    const seeded = await seed(request);
    await closeOn(page, seeded, 'host', 'k1');
    const before = await viewport(page);
    const location = page.getByTestId('clone-mark-k1').getByRole('button');
    await location.click({ modifiers: ['Alt'] });
    await expect(page.getByTestId('card-k1')).toHaveAttribute('data-status', 'done');
    await location.click({ modifiers: ['Alt'] });
    await expect(page.getByTestId('card-k1')).toHaveAttribute('data-status', 'in-progress');
    await location.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          clientX: r.x + r.width / 2,
          clientY: r.y + r.height / 2,
        }),
      );
    });
    await expect(page.getByTestId('status-popup')).toBeVisible();
    expect(await viewport(page)).toEqual(before);
  });
});

test('the list of several clones is not clipped by the card, on either face, and jumps on a pick', async ({
  page,
  request,
}) => {
  const canvasId = uniqueBoardId('faces');
  const ids = ['a-owner', 'b-h1', 'c-h2', 'd-h3', 'e-h4'].map((n) => `${canvasId}-${n}`);
  await seedCanvas(request, canvasId, ids);
  const [owner, ...hosts] = ids as [string, ...string[]];
  await command(request, owner, {
    type: 'card.create',
    card: { id: 'src', title: 'Cloned source', laneId: 'lane-1', x: 40, y: 60, statusId: 'in-progress' },
  });
  for (const [i, h] of hosts.entries())
    await command(request, h, {
      type: 'clone.add',
      clone: { id: `k${i}`, of: { boardId: owner, cardId: 'src' }, laneId: 'lane-1', x: 40, y: 60 },
    });
  await page.goto(`/?canvas=${canvasId}&board=${owner}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await page.mouse.move(600, 400);
  // Scrolled until the whole card is in view: mounted at the pane's edge, its chip may still be off screen.
  const inView = async () => {
    const card = page.getByTestId('card-src');
    if ((await card.count()) === 0) return false;
    const box = await card.boundingBox();
    const size = page.viewportSize();
    return !!box && !!size && box.x >= 0 && box.x + box.width <= size.width;
  };
  for (let i = 0; i < 40 && !(await inView()); i++) {
    await page.mouse.wheel(-400, 0);
    await cameraSettled(page);
  }
  await expect(page.getByTestId('card-src')).toBeVisible();
  const list = page.getByTestId('also-on-list-src');
  const open = async (back: boolean) => {
    const chip = page.getByTestId(back ? 'also-on-src-back' : 'also-on-src');
    await expect(chip.getByRole('button')).toContainText(/\+3$/);
    await chip.getByRole('button').click();
    await expect(list.getByRole('menuitem')).toHaveCount(4);
    const entries = await list.getByRole('menuitem').all();
    for (const entry of entries) {
      const hit = await entry.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return top === el || el.contains(top);
      });
      expect(hit, 'an entry is clipped or covered').toBe(true);
    }
  };
  await open(false);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  // Flip: the back has its own chip and list.
  await page.getByTestId('card-src').click({ position: { x: 20, y: 20 } });
  await expect(page.getByTestId('card-back-src')).toBeVisible();
  await open(true);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await page.getByTestId('also-on-src-back').getByRole('button').click();
  await list.getByRole('menuitem').nth(2).click();
  await cameraSettled(page);
  await expect(cardNode(page, hosts[2] as string, 'k2')).toBeInViewport({ ratio: 1 });
});

test('a chip jump during a check-in walk says jumps are off and keeps the camera still', async ({ page, request }) => {
  const seeded = await seed(request);
  await closeOn(page, seeded, 'host', 'k1');
  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  await cameraSettled(page); // the walk moves the camera to its first stop
  const before = await viewport(page);
  await page.getByTestId('clone-mark-k1').getByRole('button').click();
  await expect(page.getByText('Jumps are off during a check-in walk')).toBeVisible();
  expect(await viewport(page)).toEqual(before);
});

// The selected chain (highlighting phase 7): the root's ring and the impacted card's tint sit on the node box, so a
// flipped card carries them on its back while nothing of its front shows.
test.describe('a chain mark on a flipped card', () => {
  for (const [name, card, cls] of [
    ['a root block', 'chain-root-card', 'chain-root'],
    ['an impacted card', 'chain-hit-card', 'chain-impacted'],
  ] as const) {
    test(name, async ({ page, request }) => {
      const { canvasId, boards } = await seed(request);
      for (const [id, title, x, statusId] of [
        ['chain-root-card', 'Root block', 40, 'blocked'],
        ['chain-hit-card', 'Held up', 300, 'in-progress'],
      ] as const) {
        await command(request, boards.owner, {
          type: 'card.create',
          card: { id, title, laneId: 'lane-1', x, y: 260, statusId },
        });
      }
      await command(request, boards.owner, {
        type: 'relation.add',
        relation: { typeId: 'blocks', from: 'chain-root-card', to: 'chain-hit-card' },
      });
      await page.goto(`/?canvas=${canvasId}&board=${boards.owner}`);
      const node = page.locator(`.react-flow__node[data-id$="${card}"]`);
      await page.getByTestId(`card-${card}`).click();
      await expect(page.getByTestId(`card-back-${card}`)).toBeVisible();
      await expect(node).toHaveClass(new RegExp(cls));
      await expectNoFrontOnBack(page, `card-${card}`);
      const mark = await node.evaluate((el) => ({
        width: Number.parseFloat(getComputedStyle(el).outlineWidth),
        color: getComputedStyle(el).outlineColor,
        tint: getComputedStyle(el, '::after').backgroundColor,
      }));
      // The ring is red and thicker than the 2 px selection outline.
      if (cls === 'chain-root') {
        expect(mark.color).toBe('rgb(214, 69, 69)');
        expect(mark.width).toBe(4);
      } else expect(mark.tint).toBe('rgba(214, 69, 69, 0.22)');
    });
  }
});
