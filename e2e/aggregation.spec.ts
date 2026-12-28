// Aggregation (#20) in a real browser, on the login server (e2e/access-server.ts, the seeded org admin as `--admin`): zooming
// out replaces each board's frame with its board tile (e2e/board-tiles.spec.ts covers those), then the boards of each area
// with one read-only area tile; a board outside every area keeps its board tile. Every test builds the world of
// e2e/aggregation-world.ts: six boards, four in Product's area, one in Platform's and Acme's in none.

import { MIN_W } from '../src/client/rollup/fit';
import type { CanvasChangeEntry, CanvasDoc } from '../src/shared/canvas';
import type { CanvasLink } from '../src/shared/links';
import type { Board } from '../src/shared/types';
import {
  ADMIN,
  addStory,
  addStoryColumn,
  boardOf,
  canvasCommand,
  changesOf,
  expectedFigures,
  figuresOf,
  type Identity,
  jump,
  makeStoryMap,
  myViews,
  openPicker,
  placeAt,
  post,
  seedAreaAs,
  sumFigures,
  userIdOf,
} from './access-helpers';
import {
  AREA_ZOOM,
  atLevel,
  BOARDS,
  boardTile,
  cardNodeFace,
  chip,
  chipLabel,
  ERIN,
  type Key,
  makeWorld,
  openAtClose,
  openFitted,
  PLATFORM,
  PRODUCT,
  paneInsetTo,
  paneOf,
  panTo,
  pinAndFit,
  send,
  signInWide,
  type TileFit,
  tile,
  tileFits,
  totals,
  VIC,
  type World,
  whole,
} from './aggregation-world';
import { expect, type Page, test } from './fixtures';
import { bot, cameraSettled, frame, stillFor, uniqueBoardId, viewport, zoomInTo, zoomOutTo, zoomStep } from './helpers';

// Each test signs people in and builds a world of six boards over REST before it starts.
test.setTimeout(90_000);

/** The boards of a canvas as the server holds them, and the canvas's links. */
async function docsOf(page: Page, w: World) {
  const boards = {} as Record<Key, Board>;
  for (const b of BOARDS) boards[b.key] = await boardOf(page, w.id[b.key]);
  const canvas = (await (await page.request.get(`/api/canvases/${w.canvasId}`)).json()) as CanvasDoc;
  return { boards, links: canvas.links as CanvasLink[] };
}

/** Each board's expected figures with the others and the links given (the oracle never reads the code under test). */
async function expectedOf(page: Page, w: World) {
  const { boards, links } = await docsOf(page, w);
  const all = Object.values(boards);
  return Object.fromEntries(
    BOARDS.map((b) => [
      b.key,
      expectedFigures(
        boards[b.key],
        all.filter((o) => o.id !== boards[b.key].id),
        links,
      ),
    ]),
  ) as Record<Key, ReturnType<typeof expectedFigures>>;
}

test('zooming out shows board tiles, then the area tiles, and a board outside every area keeps its board tile', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-levels');
  const framed = (...keys: Key[]) => keys.map((k) => frame(vic, w.id[k]));

  await openFitted(vic, w);
  await atLevel(vic, null);
  await expect(chipLabel(vic)).toHaveText('Boards');
  for (const f of framed('search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1', 'acme-0')) {
    await expect(f).toBeVisible();
  }
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);

  // The board-tile level: every board is a tile, no frame is drawn.
  await zoomOutTo(vic, 0.13);
  await atLevel(vic, 1, w.id['search-1']);
  await expect(chipLabel(vic)).toHaveText('Board tiles');
  for (const b of BOARDS) await expect(boardTile(vic, w.id[b.key])).toBeVisible();
  for (const f of framed('search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1', 'acme-0')) {
    await expect(f).toBeHidden();
  }
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);

  // The area level: one tile per area; Acme's board is in no area and keeps its board tile.
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  await expect(tile(vic, PRODUCT)).toBeVisible();
  await expect(tile(vic, PLATFORM)).toBeVisible();
  await expect(tile(vic, PLATFORM)).toHaveCSS('opacity', '1');
  await expect(chipLabel(vic)).toHaveText('Areas');
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(2);
  for (const f of framed('search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1', 'acme-0')) {
    await expect(f).toBeHidden();
  }
  await expect(boardTile(vic, w.id['acme-0'])).toBeVisible();
  for (const key of ['search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1'] as const) {
    await expect(boardTile(vic, w.id[key])).toHaveCount(0);
  }

  // Back in: the frames return and the tiles are gone once the fade ends.
  await zoomInTo(vic, 0.2);
  await atLevel(vic, null);
  await expect(chipLabel(vic)).toHaveText('Boards');
  for (const f of framed('search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1', 'acme-0')) {
    await expect(f).toBeVisible();
  }
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);
  await expect(vic.locator('.board-tile')).toHaveCount(0);
});

test('a link open and Fit canvas, from any level, fit the tiles of the level they land at, not the frames', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-fit');
  // Acme's board joins Platform far below Infra's: the frames span more than the pane holds even at MIN_ZOOM, so
  // fitting them centres on Platform's long column and leaves Product's tile (4:3 about its boards) off screen.
  const doc = (await (await admin.request.get(`/api/canvases/${w.canvasId}`)).json()) as CanvasDoc;
  const platform = doc.areas.find((a) => a.id === PLATFORM)!;
  const below = 25_000;
  await canvasCommand(admin, w.canvasId, {
    type: 'area.resize',
    areaId: PLATFORM,
    x: platform.x,
    y: platform.y,
    width: platform.width,
    height: below + 1000 - platform.y,
  });
  await canvasCommand(admin, w.canvasId, {
    type: 'canvas.placeBoard',
    boardId: w.id['acme-0'],
    x: 4400,
    y: below,
    areaId: PLATFORM,
  });

  // Every area's tile, and its title above it, lies inside the pane at the area level.
  const tilesInPane = async (how: string) => {
    await atLevel(vic, 2, PRODUCT);
    await atLevel(vic, 2, PLATFORM);
    await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(2);
    await expect(vic.locator('.board-tile'), 'every board is in an area').toHaveCount(0);
    const pane = await paneOf(vic);
    for (const areaId of [PRODUCT, PLATFORM]) {
      const box = (await tile(vic, areaId).boundingBox())!;
      const title = (await vic.getByTestId(`rollup-area-title-${areaId}`).boundingBox())!;
      const at = `${how}: ${areaId}'s tile inside the pane`;
      expect(box.x, `${at}, left`).toBeGreaterThanOrEqual(pane.x);
      expect(title.y, `${at}, its title at the top`).toBeGreaterThanOrEqual(pane.y);
      expect(box.x + box.width, `${at}, right`).toBeLessThanOrEqual(pane.x + pane.width);
      expect(box.y + box.height, `${at}, bottom`).toBeLessThanOrEqual(pane.y + pane.height);
    }
  };

  // Opened by link, the canvas fits the frames too wide for the board levels: it lands at the areas, their tiles fitted.
  await vic.goto(`/?canvas=${w.canvasId}`);
  await expect(chip(vic)).toBeVisible();
  await cameraSettled(vic);
  await tilesInPane('opened by link');

  // Fit canvas at the area level fits the tiles shown, and never zooms in so far that the level is left.
  await vic.getByRole('button', { name: 'Fit canvas' }).click();
  await cameraSettled(vic);
  await tilesInPane('Fit canvas at the areas');
  await stillFor(() => chip(vic).getAttribute('data-depth'), '2', 'the area level stays');

  // From the board tiles and from the boards, Fit canvas lands at the areas the same way.
  for (const [zoom, depth] of [
    [0.12, 1],
    [0.2, null],
  ] as const) {
    await zoomInTo(vic, zoom);
    await atLevel(vic, depth);
    await vic.getByRole('button', { name: 'Fit canvas' }).click();
    await cameraSettled(vic);
    await tilesInPane(`Fit canvas from ${depth === null ? 'the boards' : 'the board tiles'}`);
  }
  await stillFor(() => chip(vic).getAttribute('data-depth'), '2', 'the area level stays');
});

test('a roll-up’s numbers equal its boards’ and follow them live', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const w = await makeWorld(admin, 'agg-numbers');

  // The oracle first: the link counts for the card it blocks, and only through the link.
  const { boards, links } = await docsOf(admin, w);
  expect(links.map((l) => l.state)).toEqual(['active']);
  const withLink = expectedFigures(boards['search-1'], Object.values(boards), links);
  const without = expectedFigures(boards['search-1'], Object.values(boards), []);
  expect(withLink.blocked, 'the link blocks one more card of Search').toBe(without.blocked + 1);

  await openFitted(vic, w);
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  // At the level's own zooms a tile shows only what fits (Platform's a total); pinned and fitted, every row is drawn.
  await pinAndFit(vic);
  const expected = await expectedOf(admin, w);
  const row = (key: Key) => `rollup-row-board-${w.id[key]}`;
  for (const key of ['search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1'] as const) {
    expect(await figuresOf(vic, row(key)), `${key}'s row`).toEqual(expected[key]);
  }
  const product = sumFigures([
    expected['search-1'],
    expected['search-2'],
    expected['accounts-1'],
    expected['product-0'],
  ]);
  expect(await figuresOf(vic, totals(PRODUCT))).toEqual(product);
  expect(await figuresOf(vic, totals(PLATFORM))).toEqual(expected['infra-1']);

  // Erin, at Close on a Search board, marks a card Done with ⌥-click and another Blocked with ⌃-click and a key.
  await openAtClose(erin, w.id['search-1']);
  const card = (id: string) => cardNodeFace(erin, w.id['search-1'], id);
  await expect(card('c1')).toBeVisible();
  const before = await figuresOf(vic, row('search-1'));
  const beforeTotals = await figuresOf(vic, totals(PRODUCT));
  await card('c1').click({ modifiers: ['Alt'] });
  await expect(card('c1')).toHaveAttribute('data-status', 'done');
  await ctrlContextMenu(card('c4'));
  await expect(erin.getByTestId('status-popup')).toBeVisible();
  await erin.keyboard.press('3');
  await expect(card('c4')).toHaveAttribute('data-status', 'blocked');

  // The server has both changes before anything is worked out from it; Vic's page then follows without a reload.
  await expect
    .poll(async () => {
      const cards = (await boardOf(admin, w.id['search-1'])).cards;
      return [cards.find((c) => c.id === 'c1')?.statusId, cards.find((c) => c.id === 'c4')?.statusId];
    })
    .toEqual(['done', 'blocked']);
  const after = expectedFigures(
    await boardOf(admin, w.id['search-1']),
    Object.values((await docsOf(admin, w)).boards),
    links,
  );
  expect(after.done).toBe(expected['search-1'].done + 1);
  await expect.poll(() => figuresOf(vic, row('search-1'))).toEqual(after);
  const nowRow = await figuresOf(vic, row('search-1'));
  expect(nowRow.done).toBe(before.done + 1);
  expect(nowRow.attention).toBe(before.attention + after.attention - expected['search-1'].attention);
  await expect.poll(async () => (await figuresOf(vic, totals(PRODUCT))).done).toBe(beforeTotals.done + 1);

  // The link's blocker, set to Done over REST, takes one off the card it blocked on Search.
  const blockedBefore = (await figuresOf(vic, row('search-1'))).blocked;
  await send(admin, w.id['infra-1'], { type: 'card.setStatus', cardId: 'c1', statusId: 'done' });
  await expect.poll(async () => (await figuresOf(vic, row('search-1'))).blocked).toBe(blockedBefore - 1);
  const settled = await expectedOf(admin, w);
  expect(settled['search-1'].blocked).toBe(blockedBefore - 1);
  await expect.poll(() => figuresOf(vic, row('infra-1'))).toEqual(settled['infra-1']);

  // An agent achieves a goal over REST.
  const goalsBefore = await figuresOf(vic, row('search-2'));
  await send(
    admin,
    w.id['search-2'],
    { type: 'valueCard.setAchieved', laneId: 'lane-1', valueCardId: 'v2', achieved: true },
    bot,
  );
  await expect
    .poll(async () => (await figuresOf(vic, row('search-2'))).goalsAchieved)
    .toBe(goalsBefore.goalsAchieved + 1);
  expect((await figuresOf(vic, row('search-2'))).goalsOpen).toBe(goalsBefore.goalsOpen - 1);
});

test('a card cloned into another area and a released story card count once', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-once');
  await openFitted(vic, w);
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  await pinAndFit(vic);

  // A card of Infra cloned onto Search 2 is Infra's card, counted there and nowhere else.
  const [product, platform] = [await figuresOf(vic, totals(PRODUCT)), await figuresOf(vic, totals(PLATFORM))];
  await send(admin, w.id['search-2'], {
    type: 'clone.add',
    clone: { id: 'k1', of: { boardId: w.id['infra-1'], cardId: 'c4' }, laneId: 'lane-1', x: 40 + 220 * 4, y: 60 },
  });
  expect((await boardOf(admin, w.id['search-2'])).clones).toHaveLength(1);
  await stillFor(() => figuresOf(vic, totals(PRODUCT)), product, 'Product does not count the clone');
  await stillFor(() => figuresOf(vic, totals(PLATFORM)), platform, 'Platform still holds the card once');
  expect(platform.cards).toBe((await boardOf(admin, w.id['infra-1'])).cards.length);

  // A story map for a Product board: two stories released move to the main board and count there, once; the story
  // map's own row shows its stories and released items apart and adds nothing to the totals.
  const main = w.id['product-0'];
  const map = await makeStoryMap(admin, main);
  // The story map is a board of its own: it joins Platform's area (made taller first, as a board joins an area by its
  // top-left corner), so its row is in a tile.
  await canvasCommand(admin, w.canvasId, { type: 'canvas.placeBoard', boardId: map, x: 9000, y: 5000 }); // out of the way
  const canvas = (await (await admin.request.get(`/api/canvases/${w.canvasId}`)).json()) as CanvasDoc;
  const platformArea = canvas.areas.find((a) => a.id === PLATFORM) as CanvasDoc['areas'][number];
  await canvasCommand(admin, w.canvasId, {
    type: 'area.resize',
    areaId: PLATFORM,
    x: platformArea.x,
    y: platformArea.y,
    width: platformArea.width,
    height: platformArea.height + 1000,
  });
  await canvasCommand(admin, w.canvasId, {
    type: 'canvas.placeBoard',
    boardId: map,
    x: 4400,
    y: 800,
    areaId: PLATFORM,
  });
  await addStoryColumn(admin, map, { id: 'col-a', name: 'Column A', laneId: 'lane-1' });
  await addStoryColumn(admin, map, { id: 'col-b', name: 'Column B', laneId: 'lane-2' });
  await addStory(admin, map, { id: 's1', title: 'Story one', zoneId: 'col-a', slot: 0 });
  await addStory(admin, map, { id: 's2', title: 'Story two', zoneId: 'col-b', slot: 0 });
  await addStory(admin, map, { id: 's3', title: 'Story three', zoneId: 'col-a', slot: 2 });
  // Platform's tile grew with its area: fitted again, it has room for the story map's row (the two richest layouts).
  await vic.keyboard.press('Shift+Digit0');
  await cameraSettled(vic);
  await expect(vic.getByTestId(`rollup-row-board-${map}`)).toHaveAttribute('data-stories', '3');
  await expect(vic.getByTestId(`rollup-row-board-${map}`)).toHaveAttribute('data-released', '0');
  const mainBefore = await figuresOf(vic, `rollup-row-board-${main}`);
  const productBefore = await figuresOf(vic, totals(PRODUCT));
  expect(productBefore).toEqual(product);

  await send(admin, map, { type: 'storyMap.setSlice', slice: 1 });
  await send(admin, map, { type: 'storyMap.release' });
  await expect.poll(async () => (await boardOf(admin, main)).cards.length).toBe(mainBefore.cards + 2);
  await expect(vic.getByTestId(`rollup-row-board-${map}`)).toHaveAttribute('data-stories', '1');
  await expect(vic.getByTestId(`rollup-row-board-${map}`)).toHaveAttribute('data-released', '2');
  await expect.poll(async () => (await figuresOf(vic, `rollup-row-board-${main}`)).cards).toBe(mainBefore.cards + 2);
  expect(await figuresOf(vic, `rollup-row-board-${main}`)).toEqual(expectedFigures(await boardOf(admin, main)));
  const productAfter = await figuresOf(vic, totals(PRODUCT));
  expect(productAfter.cards).toBe(productBefore.cards + 2);
  expect(productAfter.open).toBe(productBefore.open + 2);
  expect(await figuresOf(vic, totals(PLATFORM))).toEqual(platform);
});

test('a click on a row jumps to its board, the header to the area’s boards', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-jump');
  const main = w.id['product-0'];
  await openFitted(vic, w);
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);

  // A board row lands on the board, drawn (zoom 0.2 or more), and focuses it.
  await vic.getByTestId(`rollup-row-board-${main}`).click();
  await cameraSettled(vic);
  expect((await viewport(vic)).zoom).toBeGreaterThanOrEqual(0.2);
  await atLevel(vic, null);
  await expect(frame(vic, main)).toBeInViewport();
  await expect(vic.locator(`strong[title="product-0"]`)).toBeVisible();
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);

  // An area tile lists no goals (a board tile's goal jumps to its lane: e2e/board-tiles.spec.ts).

  // The header lands one level in, on board tiles (inside their band, 0.099 to 0.135), with the area's boards in view.
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  await vic.getByTestId(totals(PRODUCT)).click();
  await cameraSettled(vic);
  const landed = (await viewport(vic)).zoom;
  expect(landed).toBeGreaterThan(0.099);
  expect(landed).toBeLessThan(0.135);
  await atLevel(vic, 1, w.id['search-1']);
  await expect(boardTile(vic, w.id['search-1'])).toBeInViewport();
  await expect(boardTile(vic, w.id['search-2'])).toBeInViewport();
});

test('a tile far off screen is not in the DOM, and a tile never stops the canvas moving', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-cull');
  await openFitted(vic, w);
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);

  // F19: a wheel, a drag and a ⌘-wheel over the tile (off its buttons) move the canvas.
  const head = (await vic.getByTestId(totals(PRODUCT)).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const pane = (await vic.locator('.react-flow').boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const empty = { x: head.x + head.width + 60, y: pane.y + pane.height - 120 };
  expect(
    await vic.evaluate(
      ([x, y]) => document.elementFromPoint(x as number, y as number)?.className ?? '',
      [empty.x, empty.y],
    ),
  ).toContain('react-flow__pane');
  const z0 = await viewport(vic);
  await vic.mouse.move(empty.x, empty.y);
  await vic.mouse.wheel(60, 40);
  await cameraSettled(vic);
  const z1 = await viewport(vic);
  expect(z1.x).not.toBe(z0.x);
  await vic.mouse.down();
  await vic.mouse.move(empty.x + 40, empty.y, { steps: 5 });
  await vic.mouse.up();
  expect((await viewport(vic)).x).not.toBe(z1.x);
  const zoomBefore = (await viewport(vic)).zoom;
  await zoomStep(vic, -40);
  await cameraSettled(vic);
  expect((await viewport(vic)).zoom).not.toBe(zoomBefore);
  await zoomOutTo(vic, AREA_ZOOM);

  // F18: pan until Product's tile is far off screen; it leaves the DOM, and mounts again on the way back.
  await vic.mouse.move(empty.x, empty.y);
  let pans = 0;
  while ((await tile(vic, PRODUCT).count()) > 0 && pans++ < 40) {
    await vic.mouse.wheel(1500, 0);
    await cameraSettled(vic);
  }
  await expect(tile(vic, PRODUCT)).toHaveCount(0);
  for (let i = 0; i < pans + 5 && (await tile(vic, PRODUCT).count()) === 0; i++) {
    await vic.mouse.wheel(-1500, 0);
    await cameraSettled(vic);
  }
  await expect(tile(vic, PRODUCT)).toHaveCount(1);
});

test('every role sees the same roll-up and none can change it', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const w = await makeWorld(admin, 'agg-roles');
  const ids = [
    totals(PRODUCT),
    totals(PLATFORM),
    `rollup-row-board-${w.id['search-1']}`,
    `rollup-row-board-${w.id['accounts-1']}`,
    `rollup-row-board-${w.id['infra-1']}`,
    `rollup-row-board-${w.id['product-0']}`,
  ];

  // Erin makes a change at Close first (⌘Z undoes it later, from the area level).
  await openAtClose(erin, w.id['search-1']);
  const c1 = cardNodeFace(erin, w.id['search-1'], 'c1');
  await expect(c1).toBeVisible();
  const c1Before = await c1.getAttribute('data-status');
  await c1.click({ modifiers: ['Alt'] });
  await expect(c1).toHaveAttribute('data-status', 'done');

  for (const page of [vic, erin, admin]) {
    if (page !== erin) await openFitted(page, w);
    else {
      await erin.getByRole('button', { name: 'Fit canvas' }).click();
      await cameraSettled(erin);
    }
    await zoomOutTo(page, AREA_ZOOM);
    await atLevel(page, 2, PRODUCT);
    await pinAndFit(page);
  }
  const seen = await Promise.all([vic, erin, admin].map(async (p) => Promise.all(ids.map((id) => figuresOf(p, id)))));
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[2]).toEqual(seen[0]);

  // Gestures over a tile do nothing: no change on any board, no dialog, no move.
  const all = Object.values(w.id);
  const lengths = async () => Promise.all(all.map(async (b) => (await changesOf(admin, b)).length));
  const logs = await lengths();
  const where = await viewport(erin);
  const row = erin.getByTestId(`rollup-row-board-${w.id['search-1']}`);
  await row.click({ modifiers: ['Alt'] });
  await row.click({ modifiers: ['Control'] });
  await row.click({ modifiers: ['Shift'] });
  await erin.getByTestId(totals(PRODUCT)).click({ modifiers: ['Alt'] });
  await ctrlContextMenu(row);
  await erin.getByTestId(totals(PRODUCT)).hover();
  await erin.keyboard.press('n');
  await stillFor(lengths, logs, 'no board changed');
  expect(await viewport(erin)).toEqual(where);
  await expect(erin.getByRole('dialog')).toHaveCount(0);
  await expect(erin.getByTestId('status-popup')).toHaveCount(0);
  await expect(erin.locator('.card-editor, [data-testid="card-editor"]')).toHaveCount(0);

  // ⌘Z undoes Erin's change from the area level, and every tile follows.
  const searchBefore = await figuresOf(erin, ids[2]!);
  await erin.keyboard.press('Control+KeyZ');
  await expect
    .poll(async () => (await boardOf(admin, w.id['search-1'])).cards.find((c) => c.id === 'c1')?.statusId)
    .toBe(c1Before);
  await expect.poll(async () => (await figuresOf(erin, ids[2]!)).done).toBe(searchBefore.done - 1);
  await expect.poll(async () => (await figuresOf(vic, ids[2]!)).done).toBe(searchBefore.done - 1);
});

test('a person whose account is disabled loses its roll-ups', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  // Every signed-in account reads every canvas (R16): what still takes a canvas away is the account being disabled.
  const who: Identity = { sub: 'agg-disabled', name: 'Dora Disabled' };
  const dora = await signInWide(browser, baseURL, request, who);
  const w = await makeWorld(admin, 'agg-lost');
  await openFitted(dora, w);
  await zoomOutTo(dora, AREA_ZOOM);
  await atLevel(dora, 2, PRODUCT);

  const id = await userIdOf(admin, who);
  const res = await admin.request.patch(`/api/admin/users/${id}`, { data: { disabled: true } });
  expect(res.ok()).toBe(true);
  // Her session is gone: the page asks her to sign in again, and no tile is left.
  await expect(dora.getByRole('link', { name: /^Sign in with/ })).toBeVisible({ timeout: 20_000 });
  await expect(dora.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);
});

test('moving a board into another area re-shapes the tiles live', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-move');
  await openFitted(vic, w);
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  const accounts = `rollup-row-board-${w.id['accounts-1']}`;
  const inProduct = tile(vic, PRODUCT).getByTestId(accounts);
  const inPlatform = tile(vic, PLATFORM).getByTestId(accounts);
  await expect(inProduct).toHaveCount(1);
  await expect(inPlatform).toHaveCount(0);
  const before = await expectedOf(admin, w);

  // Platform is made tall enough to hold a second board under Infra's (a board joins an area by its top-left corner),
  // then Accounts is dropped there.
  const canvas = (await (await admin.request.get(`/api/canvases/${w.canvasId}`)).json()) as CanvasDoc;
  const platform = canvas.areas.find((a) => a.id === PLATFORM) as CanvasDoc['areas'][number];
  await canvasCommand(admin, w.canvasId, {
    type: 'area.resize',
    areaId: PLATFORM,
    x: platform.x,
    y: platform.y,
    width: platform.width,
    height: platform.height + 1000,
  });
  await canvasCommand(admin, w.canvasId, {
    type: 'canvas.placeBoard',
    boardId: w.id['accounts-1'],
    x: 4400,
    y: 800,
    areaId: PLATFORM,
  });
  await expect(inPlatform).toHaveCount(1);
  await expect(inProduct).toHaveCount(0);
  const product = sumFigures([before['search-1'], before['search-2'], before['product-0']]);
  const platformSum = sumFigures([before['infra-1'], before['accounts-1']]);
  await expect.poll(() => figuresOf(vic, totals(PRODUCT))).toEqual(product);
  await expect.poll(() => figuresOf(vic, totals(PLATFORM))).toEqual(platformSum);
});

test('a view pins the area level at Close, and the pin is lifted by a board jump', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-pin');
  const main = w.id['product-0'];

  // The admin pins the area level, fits the canvas, and saves it as a shared canvas view.
  await openFitted(admin, w);
  await zoomOutTo(admin, AREA_ZOOM);
  await atLevel(admin, 2, PRODUCT);
  await admin.getByTestId('rollup-pin').click();
  await expect(chipLabel(admin)).toHaveText('Pinned: Areas');
  await admin.keyboard.press('Shift+Digit0');
  await cameraSettled(admin);
  expect((await viewport(admin)).zoom).toBeGreaterThan(0.17);
  await expect(tile(admin, PRODUCT)).toBeVisible();
  const picker = await openPicker(admin);
  await expect(picker.getByTestId('view-save-level')).toBeChecked();
  await picker.getByLabel('Share with', { exact: true }).selectOption({ label: 'Canvas' });
  await picker.getByLabel('View name').fill('Area check-in');
  await picker.getByLabel('View name').press('Enter');
  await expect(picker.getByText('Area check-in', { exact: true })).toBeVisible();
  const log = (await (await admin.request.get(`/api/canvases/${w.canvasId}/changes`)).json()) as CanvasChangeEntry[];
  const added = log.find((e) => e.command.type === 'view.add' && e.command.view.name === 'Area check-in');
  expect(added?.command.type === 'view.add' && added.command.view.level).toEqual({ kind: 'rollUp', depth: 1 });
  expect(added?.actor).toEqual({ kind: 'person', personId: expect.any(String) });
  expect(added?.principal).toBe(await userIdOf(admin, ADMIN));

  // Vic, at Close, jumps to it: tiles at once, pinned, and they stay at every zoom.
  await vic.goto(`/?board=${main}`);
  await vic.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(vic);
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);
  await openPicker(vic);
  await jump(vic, 'Area check-in');
  await expect(chipLabel(vic)).toHaveText('Pinned: Areas');
  await atLevel(vic, 2, PRODUCT);
  await vic.keyboard.press('Shift+Digit0');
  await cameraSettled(vic);
  await expect(tile(vic, PRODUCT)).toBeVisible();
  await zoomInTo(vic, 0.5);
  await expect(tile(vic, PRODUCT)).toBeVisible();
  await expect(chipLabel(vic)).toHaveText('Pinned: Areas');
  // No frame is drawn.
  await expect(vic.locator('[data-testid^="board-frame-"]')).toHaveCount(0);
  // The tile's panel sits at its top-left corner; fitted again, it is in view for the click, and so is Acme's board,
  // in no area, which keeps its board tile (4:3 about its frame, so off screen at 0.5).
  await vic.keyboard.press('Shift+Digit0');
  await cameraSettled(vic);
  await expect(boardTile(vic, w.id['acme-0'])).toBeVisible();

  // A click on a board row lifts the pin and shows the board.
  await vic.getByTestId(`rollup-row-board-${main}`).click();
  await cameraSettled(vic);
  await atLevel(vic, null);
  await expect(chipLabel(vic)).toHaveText('Boards');
  await expect(frame(vic, main)).toBeVisible();
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);

  // Vic's own view pins `boards`: far out, the frames stay and no tile appears.
  await vic.getByRole('button', { name: 'Fit canvas' }).click();
  await cameraSettled(vic);
  await vic.getByTestId('rollup-pin').click();
  await expect(chipLabel(vic)).toHaveText('Pinned: Boards');
  const own = await openPicker(vic);
  await expect(own.getByTestId('view-save-level')).toBeChecked();
  await own.getByLabel('View name').fill('Boards only');
  await own.getByLabel('View name').press('Enter');
  await expect(own.getByText('Boards only', { exact: true })).toBeVisible();
  await vic.keyboard.press('Escape');
  await zoomOutTo(vic, 0.075);
  await expect(frame(vic, main)).toBeVisible();
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);
  const mine = (await myViews(vic, w.canvasId)).find((v) => v.name === 'Boards only');
  expect(mine?.level).toEqual({ kind: 'boards' });

  // After a reload the stored level pins again when the view is jumped to.
  await vic.reload();
  await expect(frame(vic, main)).toBeVisible();
  await openPicker(vic);
  await jump(vic, 'Boards only');
  await expect(chipLabel(vic)).toHaveText('Pinned: Boards');
  await zoomOutTo(vic, 0.075);
  await expect(vic.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);
  await expect(frame(vic, main)).toBeVisible();
});

test('a view saved with a deeper level (depth 3) reads as the area level', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'agg-deep');
  await canvasCommand(admin, w.canvasId, {
    type: 'view.add',
    view: {
      name: 'Old depth',
      target: { kind: 'viewport', x: 0, y: 0, zoom: 0.5 },
      filter: null,
      level: { kind: 'rollUp', depth: 3 },
      scope: { kind: 'canvas' },
    },
  });
  await openFitted(admin, w);
  await openPicker(admin);
  await jump(admin, 'Old depth');
  await expect(chipLabel(admin)).toHaveText('Pinned: Areas');
  await atLevel(admin, 2, PRODUCT);
});

/**
 * Steps of about 3 % back and forth inside `(low, high)` (a band where either level may show): every step stays inside it,
 * and `testId`'s tile is never removed from the DOM.
 */
async function hoverInBand(page: Page, low: number, high: number, testId: string) {
  await page.evaluate((id) => {
    const w = window as unknown as { tileRemovals: number };
    w.tileRemovals = 0;
    const holds = (n: Node) =>
      n instanceof Element && (n.matches(`[data-testid="${id}"]`) || !!n.querySelector(`[data-testid="${id}"]`));
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.removedNodes) if (holds(n)) w.tileRemovals++;
    }).observe(document.body, { childList: true, subtree: true });
  }, testId);
  const span = high - low;
  let up = true;
  for (let i = 0; i < 20; i++) {
    const zoom = (await viewport(page)).zoom;
    if (zoom >= high - span * 0.25) up = false;
    if (zoom <= low + span * 0.2) up = true;
    await zoomStep(page, up ? -20 : 20);
    const now = (await viewport(page)).zoom;
    expect(now, `step ${i} stays inside the band`).toBeGreaterThan(low);
    expect(now, `step ${i} stays inside the band`).toBeLessThan(high);
  }
  expect(await page.evaluate(() => (window as unknown as { tileRemovals: number }).tileRemovals)).toBe(0);
  await expect(page.getByTestId(testId)).toHaveCount(1);
}

test('a zoom hovering at a threshold doesn’t flicker', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-flicker');
  await openFitted(vic, w);

  // The area threshold: entered below 0.081, left at 0.099; the area tile holds in between.
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  await zoomInTo(vic, 0.083);
  await hoverInBand(vic, 0.081, 0.099, `rollup-tile-${PRODUCT}`);
  await atLevel(vic, 2, PRODUCT);

  // Past it the board tiles come back; the board-tile threshold (0.135 to 0.165) holds them the same way.
  await zoomInTo(vic, 0.138);
  await atLevel(vic, 1, w.id['search-1']);
  await expect(tile(vic, PRODUCT)).toHaveCount(0);
  await hoverInBand(vic, 0.135, 0.165, `board-tile-${w.id['search-1']}`);
  await atLevel(vic, 1, w.id['search-1']);

  // Past the far side of the band the boards come back.
  await zoomInTo(vic, 0.17);
  await atLevel(vic, null);
  await expect(boardTile(vic, w.id['search-1'])).toHaveCount(0);
  await expect(frame(vic, w.id['search-1'])).toBeVisible();
});

test('a check-in walk shows boards, and the tiles come back when it ends', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'agg-walk');
  const board = w.id['search-1'];
  await openFitted(admin, w);
  await zoomOutTo(admin, AREA_ZOOM);
  await atLevel(admin, 2, PRODUCT);
  await admin.getByTestId('rollup-pin').click();
  await expect(chipLabel(admin)).toHaveText('Pinned: Areas');

  await send(admin, board, { type: 'checkIn.start', baseline: { kind: 'window', hours: 24 } });
  // Join is on the board's decorator, which Far does not show: the pin keeps the tiles at Mid, where it is.
  await admin.getByRole('button', { name: 'Mid', exact: true }).click();
  await expect(tile(admin, PRODUCT)).toBeVisible();
  await admin.getByRole('button', { name: 'Join check-in' }).click();
  await expect(admin.getByTestId('checkin-bar')).toBeVisible();
  await expect(admin.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);
  await expect(chip(admin)).toHaveCount(0);

  await send(admin, board, { type: 'checkIn.end' });
  await expect(admin.getByTestId('checkin-bar')).toHaveCount(0);
  await admin.getByTestId('checkin-summary').getByRole('button', { name: 'Close' }).click();
  await expect(tile(admin, PRODUCT)).toBeVisible();
  await expect(chipLabel(admin)).toHaveText('Pinned: Areas');
});

/** What macOS does for ⌃-click: a `contextmenu` event with ctrlKey, at the element's centre. */
function ctrlContextMenu(target: ReturnType<Page['locator']>) {
  return target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        button: 0,
        clientX: r.x + r.width / 2,
        clientY: r.y + r.height / 2,
      }),
    );
  });
}

test('boards past the socket’s 64-board cap say Not live in their tile, and a board tile goes live when near', async ({
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(150_000);
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const canvasId = uniqueBoardId('agg-live');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const ids = Array.from({ length: 65 }, (_, i) => `${canvasId}-b${String(i + 1).padStart(2, '0')}`);
  for (const [i, id] of ids.entries()) {
    await post(admin, '/api/boards', { id, title: `b${i + 1}`, canvasId });
    // Four lanes: a frame tall enough for the tile's head (and its Not live) at the board-tile level.
    await send(admin, id, {
      type: 'batch',
      commands: [1, 2, 3, 4].map((n) => ({
        type: 'lane.create' as const,
        lane: { id: `lane-${n}`, title: `Lane ${n}` },
      })),
    });
  }
  // One board near the middle, so it is live, with twelve cards each blocked by an open one: a two-digit count.
  const busy = ids[31] as string;
  await send(admin, busy, {
    type: 'batch',
    commands: [
      {
        type: 'card.create' as const,
        card: { id: 'c0', laneId: 'lane-1', title: 'Blocker', statusId: 'in-progress', x: 40, y: 60 },
      },
      ...Array.from({ length: 12 }, (_, k) => [
        {
          type: 'card.create' as const,
          // Two rows of six inside the content width: a card past it would widen the frame into the next one (#46).
          card: {
            id: `w${k}`,
            laneId: 'lane-2',
            title: `Waits ${k}`,
            statusId: 'not-started',
            x: 40 + 220 * (k % 6),
            y: 60 + 150 * Math.floor(k / 6),
          },
        },
        { type: 'relation.add' as const, relation: { typeId: 'blocks', from: 'c0', to: `w${k}` } },
      ]).flat(),
    ],
  });
  // In a grid of nine columns, so the whole tile fits a page (the server placed the frames in one long row).
  for (const [i, id] of ids.entries()) await placeAt(admin, canvasId, id, i * 2000, 100_000);
  for (const [i, id] of ids.entries()) await placeAt(admin, canvasId, id, (i % 9) * 2000, Math.floor(i / 9) * 1200);
  await seedAreaAs(admin, canvasId, { id: 'a-all', title: 'All' }, ids);
  const atAreas = async () => {
    await vic.getByRole('button', { name: 'Fit canvas' }).click();
    await cameraSettled(vic);
    await zoomOutTo(vic, AREA_ZOOM);
    await atLevel(vic, 2, 'a-all');
  };
  await vic.goto(`/?board=${ids[1]}`);
  await expect(frame(vic, ids[1] as string)).toBeVisible();
  await atAreas();
  // 65 boards are in view and the socket takes 64: exactly one is not live, and the tile says so.
  await expect(tile(vic, 'a-all').getByTestId(totals('a-all')).locator('.rollup-not-live')).toHaveText(
    '1 board not live',
  );

  // At its narrowest the one-line layout keeps its badges whole (the header's pill, a row's count and share); the
  // names and "board not live" give way.
  await vic.getByTestId('rollup-pin').click();
  await panTo(vic, tile(vic, 'a-all'), { fx: 0, fy: 0, px: -40, py: -40 });
  await paneInsetTo(vic, MIN_W.line, 192);
  await expect(tile(vic, 'a-all')).toHaveAttribute('data-layout', 'line');
  expect((await tileFits(vic)).find((f) => f.id === 'rollup-tile-a-all')?.spills).toEqual([]);
  const pill = tile(vic, 'a-all').getByTestId(totals('a-all')).locator('.rollup-pill');
  await expect(pill).toHaveText('12 blocked');
  expect(await whole(pill), 'the pill is whole').toBe(true);
  const busyRow = vic.getByTestId(`rollup-row-board-${busy}`);
  await expect(busyRow.locator('.rollup-blocked')).toHaveText('12 blocked');
  for (const badge of await busyRow.locator('.rollup-blocked, .rollup-muted').all()) {
    expect(await whole(badge), `${await badge.textContent()} is whole`).toBe(true);
  }
  // Tall enough for all 65 board tiles at 0.1: grown to their minimum and pushed apart, their rows are taller than the
  // frames' 1,200 pitch.
  await vic.setViewportSize({ width: 1920, height: 1440 });
  await vic.getByTestId('rollup-unpin').click();
  await atAreas();

  // One step in, at the board-tile level with all 65 still in view: exactly one board tile says Not live, not zeros.
  await zoomInTo(vic, 0.1);
  await atLevel(vic, 1);
  for (const f of await tileFits(vic)) expect(f.spills, `${f.id} fits`).toEqual([]);
  const notLive = vic.locator('[data-testid^="board-tile-not-live-"]');
  await expect(notLive).toHaveCount(1);
  await expect(notLive).toHaveText('Not live');
  const lost = ((await notLive.getAttribute('data-testid')) as string).replace('board-tile-not-live-', '');
  // Its tile says so beside the numbers it last synced, if any (PR 11 F2), so it never passes for a live zero.
  await expect(boardTile(vic, lost).locator('.board-tile-head-row')).toContainText('Not live');

  // Board tiles pinned, the view brought near that board: it is subscribed and its tile shows its figures.
  await vic.getByTestId('rollup-pin').click();
  await expect(chipLabel(vic)).toHaveText('Pinned: Board tiles');
  await panTo(vic, boardTile(vic, lost));
  await zoomInTo(vic, 0.3);
  await expect(chipLabel(vic)).toHaveText('Pinned: Board tiles');
  await expect(boardTile(vic, lost)).toBeInViewport();
  await expect(vic.getByTestId(`board-tile-not-live-${lost}`)).toHaveCount(0);
  await expect(vic.getByTestId(`board-tile-status-${lost}-not-started`)).toHaveAttribute('data-count', '0');
});

test('a pinned level zoomed in keeps the tile’s content in the viewport, and it stays there as the canvas pans', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'agg-panel');
  await openFitted(admin, w);
  await zoomOutTo(admin, AREA_ZOOM);
  await atLevel(admin, 2, PRODUCT);
  await admin.getByTestId('rollup-pin').click();
  // At 0.7 Product's tile is larger than the pane both ways, and centred it covers the pane. (The box is as large as
  // the pane and stops at the tile's edges, so where less of the tile is in view, part of the box is off screen.)
  await zoomInTo(admin, 0.7);
  await panTo(admin, tile(admin, PRODUCT));
  await expect(chip(admin)).toHaveAttribute('data-depth', '2');

  const pane = await paneOf(admin);
  const contentInView = async (areaId: string) => {
    const head = (await admin.getByTestId(totals(areaId)).boundingBox()) as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    expect(head, `${areaId}'s header is drawn`).not.toBeNull();
    expect(head.x).toBeGreaterThanOrEqual(pane.x - 1);
    expect(head.y).toBeGreaterThanOrEqual(pane.y - 1);
    expect(head.x + head.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    expect(head.y + head.height).toBeLessThanOrEqual(pane.y + pane.height + 1);
    // The box is the part of the tile in view, and what it holds fits it.
    expect((await tileFits(admin)).find((f) => f.id === `rollup-tile-${areaId}`)?.spills).toEqual([]);
  };
  // The tile is larger than the pane at this zoom; its content is not off screen.
  const tileBox = (await tile(admin, PRODUCT).boundingBox()) as { width: number; height: number };
  expect(tileBox.width > pane.width && tileBox.height > pane.height, 'the tile is larger than the pane').toBe(true);
  await contentInView(PRODUCT);

  // Panned (⇧-scroll and scroll), it follows.
  await admin.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await admin.mouse.wheel(160, 240);
  await cameraSettled(admin);
  await contentInView(PRODUCT);
});

test('wheel, drag and ⌘-wheel over a tile’s content box still move the canvas (F19)', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'agg-panel-move');
  await openFitted(admin, w);
  await zoomOutTo(admin, AREA_ZOOM);
  await atLevel(admin, 2, PRODUCT);
  await admin.getByTestId('rollup-pin').click();
  await zoomInTo(admin, 0.5);
  await cameraSettled(admin);

  // The box's own padding, below its last row: no button there.
  const content = tile(admin, PRODUCT).locator('.rollup-fit');
  const box = (await content.boundingBox()) as { x: number; y: number; width: number; height: number };
  const at = { x: box.x + box.width - 4, y: box.y + box.height - 4 };
  expect(
    await admin.evaluate(
      ([x, y]) => document.elementFromPoint(x as number, y as number)?.closest('button, .nopan, .nowheel') ?? null,
      [at.x, at.y],
    ),
  ).toBeNull();
  const v0 = await viewport(admin);
  await admin.mouse.move(at.x, at.y);
  await admin.mouse.wheel(60, 40);
  await cameraSettled(admin);
  const v1 = await viewport(admin);
  expect(v1.x).not.toBe(v0.x);
  // A drag from the same spot pans; the box follows the tile, so it is found again.
  const box2 = (await content.boundingBox()) as typeof box;
  const from = { x: box2.x + box2.width - 4, y: box2.y + box2.height - 4 };
  await admin.mouse.move(from.x, from.y);
  await admin.mouse.down();
  await admin.mouse.move(from.x + 120, from.y + 60, { steps: 6 });
  await admin.mouse.up();
  await cameraSettled(admin);
  const v2 = await viewport(admin);
  expect(v2.x).not.toBe(v1.x);
  // ⌘-wheel zooms.
  const box3 = (await content.boundingBox()) as typeof box;
  await admin.mouse.move(box3.x + box3.width - 4, box3.y + box3.height - 4);
  await admin.keyboard.down('Meta');
  await admin.mouse.wheel(0, 100);
  await admin.keyboard.up('Meta');
  await cameraSettled(admin);
  expect((await viewport(admin)).zoom).not.toBe(v2.zoom);
});

/** Each layout's place in its kind's list, richest first (design sections 3 and 4). */
const RICHNESS: Record<string, readonly string[]> = {
  area: ['full-links', 'full', 'line', 'short', 'bars', 'total', 'bar'],
  board: ['full', 'no-chart', 'no-internal', 'no-external', 'goals', 'summary', 'compact', 'bar'],
};
const richness = (f: TileFit) => {
  const order = RICHNESS[f.id.startsWith('rollup-tile-') ? 'area' : 'board'] as readonly string[];
  expect(order, `${f.id} has a known layout`).toContain(f.layout);
  return order.indexOf(f.layout);
};

test('every tile fits its box at every zoom of its level, and its layout only thins as the zoom goes out', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'agg-fit');
  // Acme's board gets a 60-character name with no space; a seventh board, with no lane, has a frame so low that its
  // tile is smaller than even the bar layout measures.
  const long = `Acme${'x'.repeat(56)}`;
  await send(admin, w.id['acme-0'], { type: 'config.update', patch: { title: long } });
  const low = `${w.canvasId}-low`;
  await post(admin, '/api/boards', { id: low, title: 'Low', canvasId: w.canvasId });
  await placeAt(admin, w.canvasId, low, 2400, 1800);
  await openFitted(admin, w);

  const seen = new Map<string, number>();
  // The board-tile level from 0.13, the area level below 0.081, down to the least zoom (0.05).
  for (const [zoom, depth, first] of [
    [0.13, 1, w.id['search-1']],
    [0.11, 1, w.id['search-1']],
    [0.09, 1, w.id['search-1']],
    [0.075, 2, PRODUCT],
    [0.065, 2, PRODUCT],
    [0.055, 2, PRODUCT],
    [0.0501, 2, PRODUCT],
  ] as const) {
    await zoomOutTo(admin, zoom);
    await atLevel(admin, depth, first);
    const fits = await tileFits(admin);
    expect(fits.length, `tiles at ${zoom}`).toBeGreaterThanOrEqual(depth === 1 ? 7 : 4);
    for (const f of fits) {
      expect(f.spills, `${f.id} (${f.layout}) at ${zoom}`).toEqual([]);
      const r = richness(f);
      const before = seen.get(f.id);
      if (before !== undefined) expect(r, `${f.id} at ${zoom} is no richer than before`).toBeGreaterThanOrEqual(before);
      seen.set(f.id, r);
    }
    // The long name is cut with an ellipsis where the tile shows it.
    const name = admin.getByTestId(`board-tile-head-${w.id['acme-0']}`).locator(':scope > span');
    if (await name.count()) expect(await whole(name), 'the long name is cut').toBe(false);
    if (depth === 2) {
      // The area's title is shown once, above its tile (the area itself is hidden under it).
      await expect(admin.getByText('Product', { exact: true })).toHaveCount(1);
      const title = (await admin.getByTestId(`rollup-area-title-${PRODUCT}`).boundingBox()) as {
        y: number;
        height: number;
      };
      const box = (await tile(admin, PRODUCT).boundingBox()) as { y: number };
      expect(title.y + title.height).toBeLessThanOrEqual(box.y + 1);
      await expect(admin.getByTestId(`area-${PRODUCT}`)).toBeHidden();
    }
  }
  // Every tile was seen at the bar's end of its list somewhere on the way, or richer: the sweep thinned them.
  expect(seen.get(`rollup-tile-${PLATFORM}`)).toBe(RICHNESS.area?.indexOf('bar'));
});

test('an area’s title above its tile stays clear of the tile stacked above it', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'agg-titles');
  // Acme's board, just under Product's boards, gets an area of its own: its 4:3 tile runs up into Product's.
  await seedAreaAs(admin, w.canvasId, { id: 'a-acme', title: 'Acme' }, [w.id['acme-0']]);
  await openFitted(admin, w);
  type Box = { x: number; y: number; width: number; height: number };
  const apart = (a: Box, b: Box) =>
    a.x + a.width <= b.x + 0.5 ||
    b.x + b.width <= a.x + 0.5 ||
    a.y + a.height <= b.y + 0.5 ||
    b.y + b.height <= a.y + 0.5;
  for (const zoom of [0.075, 0.06, 0.0501]) {
    await zoomOutTo(admin, zoom);
    await atLevel(admin, 2, PRODUCT);
    const tiles = new Map<string, Box>();
    for (const t of await admin.locator('[data-testid^="rollup-tile-"], .board-tile').all()) {
      tiles.set((await t.getAttribute('data-testid')) ?? '', (await t.boundingBox()) as Box);
    }
    expect(tiles.size, `tiles at ${zoom}`).toBe(3);
    for (const areaId of [PRODUCT, PLATFORM, 'a-acme']) {
      const own = `rollup-tile-${areaId}`;
      const title = (await admin.getByTestId(`rollup-area-title-${areaId}`).boundingBox()) as Box;
      expect(title.y + title.height, `${areaId}'s title sits above its tile at ${zoom}`).toBeLessThanOrEqual(
        (tiles.get(own) as Box).y + 1,
      );
      for (const [id, box] of tiles) {
        if (id !== own) expect(apart(title, box), `${areaId}'s title clear of ${id} at ${zoom}`).toBe(true);
      }
    }
  }
});

test('blocking between tiles is one red dotted line per pair of tiles at both levels, gone once its blocker is done', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'agg-lines');
  const link = (typeId: string, from: [Key, string], to: [Key, string]) =>
    canvasCommand(admin, w.canvasId, {
      type: 'link.add',
      link: {
        typeId,
        from: { boardId: w.id[from[0]], cardId: from[1] },
        to: { boardId: w.id[to[0]], cardId: to[1] },
      },
      via: 'from',
    });
  // Beside the world's link (Infra's c1 blocks Search 1's c3): Search 2 and Acme block each other, Search 1 blocks
  // Search 2 inside Product, and a relates-to link joins Infra and Product 0.
  await link('blocks', ['acme-0', 'c1'], ['search-2', 'c3']);
  await link('blocks', ['search-2', 'c1'], ['acme-0', 'c3']);
  await link('blocks', ['search-1', 'c1'], ['search-2', 'c1']);
  await link('relates-to', ['infra-1', 'c3'], ['product-0', 'c3']);
  const bt = (k: Key) => `board-tile:${w.id[k]}`;
  const area = (id: string) => `rollup:${id}`;
  const line = (a: string, b: string, waits: string[], count: number) => ({
    id: `rollup-line-${[a, b].sort().join('--')}`,
    waits: [...waits].sort().join(' '),
    count: String(count),
  });
  const lines = () =>
    vic.locator('g[data-testid^="rollup-line-"]').evaluateAll((els) =>
      els
        .map((e) => ({
          id: e.getAttribute('data-testid') as string,
          waits: e.getAttribute('data-waits') as string,
          count: e.getAttribute('data-count') as string,
        }))
        .sort((x, y) => (x.id < y.id ? -1 : 1)),
    );
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  const hitAt = (x: number, y: number) =>
    vic.evaluate(
      ([px, py]) => {
        const e = document.elementFromPoint(px as number, py as number);
        return {
          hit: e?.matches('path.rollup-line-hit') ?? false,
          tile:
            e
              ?.closest('.react-flow__node-boardTile')
              ?.querySelector('[data-testid^="board-tile-"]')
              ?.getAttribute('data-testid') ?? null,
        };
      },
      [x, y],
    );
  const middle = async (id: string) => {
    const b = (await vic.getByTestId(id).locator('path.rollup-line').boundingBox()) as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
  };

  // Board tiles: one line per pair of boards, an arrowhead at each that waits.
  await openFitted(vic, w);
  await zoomOutTo(vic, 0.125);
  await atLevel(vic, 1, w.id['search-1']);
  await expect
    .poll(lines)
    .toEqual(
      [
        line(bt('acme-0'), bt('search-2'), [bt('acme-0'), bt('search-2')], 2),
        line(bt('infra-1'), bt('search-1'), [bt('search-1')], 1),
        line(bt('search-1'), bt('search-2'), [bt('search-2')], 1),
      ].sort(byId),
    );

  // The level line between Search 1 and Search 2 (a box a few px high) takes the hover: who blocks whom.
  const level = line(bt('search-1'), bt('search-2'), [], 1).id;
  const mid = await middle(level);
  expect(mid.box.height, 'the line is level').toBeLessThan(12);
  expect((await hitAt(mid.x, mid.y)).hit, 'the line takes the pointer').toBe(true);
  await vic.mouse.move(mid.x, mid.y);
  await expect(vic.getByTestId('rollup-line-card')).toContainText('search-1 blocks search-2 (1)');
  await expect(vic.getByTestId('rollup-line-card')).toContainText('Card 1 → Card 1');
  await vic.mouse.move(mid.x, mid.y + 120);
  await expect(vic.getByTestId('rollup-line-card')).toHaveCount(0);

  // A drag that starts on a line pans the canvas, and does nothing else.
  const before = await viewport(vic);
  await vic.mouse.move(mid.x, mid.y);
  await vic.mouse.down();
  await vic.mouse.move(mid.x + 120, mid.y + 60, { steps: 6 });
  await vic.mouse.up();
  await cameraSettled(vic);
  const after = await viewport(vic);
  expect(after.x - before.x).toBeCloseTo(120, -1);
  expect(after.y - before.y).toBeCloseTo(60, -1);
  await expect(vic.getByRole('dialog')).toHaveCount(0);
  await expect(chip(vic)).toHaveAttribute('data-depth', '1');

  // Lines lie above an area still drawn and under the tiles: the Acme line crosses Product's area, and the Infra line
  // runs under Search 2's tile. The board tiles, 4:3 and grown to their minimum, cover the stretch where the Acme line
  // crosses the area, so they are hidden for that one look.
  const productArea = (await vic.getByTestId(`area-${PRODUCT}`).boundingBox()) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const inArea = (p: { x: number; y: number }) =>
    p.x > productArea.x &&
    p.x < productArea.x + productArea.width &&
    p.y > productArea.y &&
    p.y < productArea.y + productArea.height;
  // Points of the line itself, on screen.
  const points = await vic
    .getByTestId(line(bt('acme-0'), bt('search-2'), [], 2).id)
    .locator('path.rollup-line')
    .evaluate((path: SVGPathElement) => {
      const length = path.getTotalLength();
      const ctm = path.getScreenCTM() as DOMMatrix;
      return Array.from({ length: 91 }, (_, i) => {
        const p = path.getPointAtLength((length * (5 + i)) / 100);
        return { x: ctm.a * p.x + ctm.c * p.y + ctm.e, y: ctm.b * p.x + ctm.d * p.y + ctm.f };
      });
    });
  const over = points.filter(inArea);
  expect(over.length, 'the Acme line crosses the area').toBeGreaterThan(0);
  const at = over[Math.floor(over.length / 2)] as { x: number; y: number };
  await vic.addStyleTag({ content: '.react-flow__node-boardTile { display: none; }' });
  const hit = await hitAt(at.x, at.y);
  await vic.evaluate(() => {
    for (const s of document.querySelectorAll('style'))
      if (s.textContent?.includes('.react-flow__node-boardTile { display: none; }')) s.remove();
  });
  expect(hit.hit, 'over the area, the line is on top').toBe(true);
  const long = await middle(line(bt('infra-1'), bt('search-1'), [], 1).id);
  const search2 = (await boardTile(vic, w.id['search-2']).boundingBox()) as { x: number; width: number };
  expect(await hitAt(search2.x + search2.width / 2, long.y), 'over a tile, the tile is on top').toEqual({
    hit: false,
    tile: `board-tile-${w.id['search-2']}`,
  });

  // Areas: links inside Product and the relates-to link draw nothing; Acme's board, in no area, keeps its own end.
  await zoomOutTo(vic, AREA_ZOOM);
  await atLevel(vic, 2, PRODUCT);
  await expect
    .poll(lines)
    .toEqual(
      [
        line(bt('acme-0'), area(PRODUCT), [bt('acme-0'), area(PRODUCT)], 2),
        line(area(PLATFORM), area(PRODUCT), [area(PRODUCT)], 1),
      ].sort(byId),
    );

  // Infra's blocker set done: its line goes; the other stays.
  await send(admin, w.id['infra-1'], { type: 'card.setStatus', cardId: 'c1', statusId: 'done' });
  await expect.poll(lines).toEqual([line(bt('acme-0'), area(PRODUCT), [bt('acme-0'), area(PRODUCT)], 2)]);

  // Back at the boards, no line is left once the fade ends.
  await zoomInTo(vic, 0.2);
  await atLevel(vic, null);
  await expect(vic.locator('g[data-testid^="rollup-line-"]')).toHaveCount(0);
  await expect(vic.locator('.rollup-lines')).toHaveCount(0);
});
