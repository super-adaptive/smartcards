// Board tiles (user-review phase 6) in a real browser, on the login server (access project), in the aggregation world
// (e2e/aggregation-world.ts: six boards, four in Product's area, one in Platform's and Acme's in none). Zoomed out past a
// card width of 30 px (zoom below 0.135) every board's frame gives way to its read-only board tile; below 18 px (0.081)
// the boards of an area give way to the area tile and a board outside every area keeps its board tile.

import { MIN_W } from '../src/client/rollup/fit';
import type { CanvasDoc } from '../src/shared/canvas';
import type { CanvasLink } from '../src/shared/links';
import type { Board } from '../src/shared/types';
import { ADMIN, boardOf, canvasCommand, expectedFigures, jump, myViews, openPicker } from './access-helpers';
import {
  AREA_ZOOM,
  atLevel,
  BOARDS,
  boardTile,
  cardNodeFace,
  chipLabel,
  ERIN,
  type Key,
  makeWorld,
  openAtClose,
  openFitted,
  PLATFORM,
  PRODUCT,
  paneInsetTo,
  panTo,
  send,
  signInWide,
  type TileFit,
  tile,
  tileFits,
  VIC,
  type World,
  whole,
} from './aggregation-world';
import { expect, type Page, test } from './fixtures';
import { cameraSettled, frame, viewport, zoomInTo, zoomOutTo } from './helpers';

// Each test signs people in and builds a world of six boards over REST before it starts.
test.setTimeout(90_000);

type Box = { x: number; y: number; width: number; height: number };

/** Inside the board-tile band: below 0.135, above the area level's exit (0.099). */
const TILE_ZOOM = 0.125;

/** A tile row as the page shows it: its count and share. */
type Row = { count: number; pct: number };
/** What a board tile shows, by row test id; blocked and goals as counts. */
interface TileRows {
  rows: Record<string, Row>;
  blocked: number;
  goalsOpen: number;
  goalsAchieved: number;
}

/** Reads every figure row of a board's tile (statuses, internal, out, in) and its blocked and goal counts. */
async function tileRows(page: Page, boardId: string): Promise<TileRows> {
  return boardTile(page, boardId).evaluate((el, id) => {
    const rows: Record<string, { count: number; pct: number }> = {};
    for (const r of el.querySelectorAll<HTMLElement>('[data-pct]')) {
      rows[r.dataset.testid as string] = { count: Number(r.dataset.count), pct: Number(r.dataset.pct) };
    }
    const attr = (testId: string, name: string) =>
      Number(el.querySelector(`[data-testid="${testId}"]`)?.getAttribute(name));
    return {
      rows,
      blocked: attr(`board-tile-blocked-${id}`, 'data-count'),
      goalsOpen: attr(`board-tile-goals-${id}`, 'data-open'),
      goalsAchieved: attr(`board-tile-goals-${id}`, 'data-achieved'),
    };
  }, boardId);
}

const pct = (count: number, total: number) => (total === 0 ? 0 : Math.round((100 * count) / total));

/**
 * What a board's tile should show, worked out with plain loops from the board's own words and the canvas's links (the
 * oracle never reads the code under test): every status with its share of the cards, the relations per type that has
 * one, the active links out of and into a card it holds per type, and blocked and goals as the roll-up counts them.
 */
function expectedTile(board: Board, others: Board[], links: CanvasLink[]): TileRows {
  const rows: Record<string, Row> = {};
  for (const s of board.statuses) {
    const count = board.cards.filter((c) => c.statusId === s.id).length;
    rows[`board-tile-status-${board.id}-${s.id}`] = { count, pct: pct(count, board.cards.length) };
  }
  const internal = new Map<string, number>();
  for (const r of board.relations) {
    if (board.relationTypes.some((t) => t.id === r.typeId)) internal.set(r.typeId, (internal.get(r.typeId) ?? 0) + 1);
  }
  const internalTotal = [...internal.values()].reduce((a, b) => a + b, 0);
  for (const [typeId, count] of internal) {
    rows[`board-tile-internal-${board.id}-${typeId}`] = { count, pct: pct(count, internalTotal) };
  }
  const held = new Set(board.cards.map((c) => c.id));
  const out = new Map<string, number>();
  const inn = new Map<string, number>();
  for (const l of links) {
    if (l.state !== 'active') continue;
    if (l.from.boardId === board.id && held.has(l.from.cardId)) out.set(l.typeId, (out.get(l.typeId) ?? 0) + 1);
    else if (l.to.boardId === board.id && held.has(l.to.cardId)) inn.set(l.typeId, (inn.get(l.typeId) ?? 0) + 1);
  }
  const external = [...out.values(), ...inn.values()].reduce((a, b) => a + b, 0);
  for (const [typeId, count] of out)
    rows[`board-tile-out-${board.id}-${typeId}`] = { count, pct: pct(count, external) };
  for (const [typeId, count] of inn) rows[`board-tile-in-${board.id}-${typeId}`] = { count, pct: pct(count, external) };
  const f = expectedFigures(board, others, links);
  return { rows, blocked: f.blocked, goalsOpen: f.goalsOpen, goalsAchieved: f.goalsAchieved };
}

/** Every board's expected tile, from what the server holds now. */
async function expectedTiles(page: Page, w: World): Promise<Record<Key, TileRows>> {
  const boards = await Promise.all(BOARDS.map((b) => boardOf(page, w.id[b.key])));
  const canvas = (await (await page.request.get(`/api/canvases/${w.canvasId}`)).json()) as CanvasDoc;
  const links = canvas.links as CanvasLink[];
  return Object.fromEntries(
    BOARDS.map((b, i) => [
      b.key,
      expectedTile(
        boards[i] as Board,
        boards.filter((_, j) => j !== i),
        links,
      ),
    ]),
  ) as Record<Key, TileRows>;
}

/** Fits the canvas and zooms out into the board-tile band; waits for Search 1's tile to finish fading in. */
async function atBoardTiles(page: Page, w: World) {
  await openFitted(page, w);
  await zoomOutTo(page, TILE_ZOOM);
  await atLevel(page, 1, w.id['search-1']);
}

/**
 * Pins Board tiles (shown now, or pinned already) and brings `boardId`'s tile to the pane's centre at zoom 0.9. At the
 * level's own zooms a tile of this world has room for its title and bar only; this close its frame's footprint holds the
 * richest layout, so every figure row is drawn.
 */
async function closeUp(page: Page, boardId: string) {
  const pin = page.getByTestId('rollup-pin');
  if (await pin.count()) await pin.click();
  await expect(chipLabel(page)).toHaveText('Pinned: Board tiles');
  await page.keyboard.press('Shift+Digit0');
  await cameraSettled(page);
  await panTo(page, boardTile(page, boardId));
  await zoomInTo(page, 0.9);
  await expect(boardTile(page, boardId)).toHaveAttribute('data-layout', 'full');
}

test('past 30 px every board is a tile, and below 18 px an area tile takes its boards while Acme keeps its own', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'tiles-levels');
  await atBoardTiles(admin, w);
  expect((await viewport(admin)).zoom).toBeLessThan(0.135);
  await expect(chipLabel(admin)).toHaveText('Board tiles');
  for (const b of BOARDS) {
    await expect(boardTile(admin, w.id[b.key])).toBeVisible();
    await expect(frame(admin, w.id[b.key])).toBeHidden();
    await expect(admin.getByTestId(`board-tile-head-${w.id[b.key]}`)).toHaveText(b.key);
  }
  await expect(admin.locator('[data-testid^="rollup-tile-"]')).toHaveCount(0);

  // Close up, a tile has room for everything: the admin chip in its head and the (empty) chart slot.
  await closeUp(admin, w.id['search-1']);
  await expect(admin.getByTestId(`board-tile-admin-${w.id['search-1']}`)).toBeVisible();
  await expect(admin.getByTestId(`board-tile-chart-${w.id['search-1']}`)).toHaveAttribute('aria-hidden', 'true');
  await admin.getByTestId('rollup-unpin').click();

  await zoomOutTo(admin, AREA_ZOOM);
  await atLevel(admin, 2, PRODUCT);
  await expect(chipLabel(admin)).toHaveText('Areas');
  await expect(tile(admin, PRODUCT)).toBeVisible();
  await expect(tile(admin, PLATFORM)).toBeVisible();
  for (const key of ['search-1', 'search-2', 'accounts-1', 'product-0', 'infra-1'] as const) {
    await expect(boardTile(admin, w.id[key])).toHaveCount(0);
  }
  await expect(boardTile(admin, w.id['acme-0'])).toBeVisible();
  await expect(boardTile(admin, w.id['acme-0'])).toHaveCSS('opacity', '1');
  await expect(admin.locator('[data-testid^="board-frame-"]')).toHaveCount(0);
});

test('a board tile’s figures equal its board’s and follow cards and links live', async ({
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(150_000);
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const w = await makeWorld(admin, 'tiles-numbers');
  await atBoardTiles(vic, w);

  const expected = await expectedTiles(admin, w);
  // The oracle agrees with the world: one relation inside each board, the link out of Infra and into Search 1.
  expect(expected['infra-1'].rows[`board-tile-out-${w.id['infra-1']}-blocks`]).toEqual({ count: 1, pct: 100 });
  expect(expected['search-1'].rows[`board-tile-in-${w.id['search-1']}-blocks`]).toEqual({ count: 1, pct: 100 });
  for (const b of BOARDS) {
    expect(expected[b.key].rows[`board-tile-internal-${w.id[b.key]}-blocks`]).toEqual({ count: 1, pct: 100 });
    await closeUp(vic, w.id[b.key]);
    await expect.poll(() => tileRows(vic, w.id[b.key]), `${b.key}'s tile`).toEqual(expected[b.key]);
  }
  // The rows read the type's name out, its inverse in; a board with no link has no External section (an empty
  // section is left out).
  await closeUp(vic, w.id['infra-1']);
  await expect(vic.getByTestId(`board-tile-out-${w.id['infra-1']}-blocks`).locator('.share-name')).toHaveText('Blocks');
  await closeUp(vic, w.id['search-1']);
  await expect(vic.getByTestId(`board-tile-in-${w.id['search-1']}-blocks`).locator('.share-name')).toHaveText(
    'Blocked by',
  );
  await closeUp(vic, w.id['acme-0']);
  await expect(boardTile(vic, w.id['acme-0']).locator('.share-section', { hasText: 'Statuses' })).toHaveCount(1);
  await expect(boardTile(vic, w.id['acme-0']).locator('.share-section', { hasText: 'External' })).toHaveCount(0);

  // Erin, at Close on Search 1, marks c1 Done with ⌥-click; Vic's tile follows without a reload.
  await closeUp(vic, w.id['search-1']);
  await openAtClose(erin, w.id['search-1']);
  const c1 = cardNodeFace(erin, w.id['search-1'], 'c1');
  await expect(c1).toBeVisible();
  await c1.click({ modifiers: ['Alt'] });
  await expect(c1).toHaveAttribute('data-status', 'done');
  await expect
    .poll(async () => (await boardOf(admin, w.id['search-1'])).cards.find((c) => c.id === 'c1')?.statusId)
    .toBe('done');
  const afterDone = await expectedTiles(admin, w);
  const doneRow = `board-tile-status-${w.id['search-1']}-done`;
  expect(afterDone['search-1'].rows[doneRow]?.count).toBe((expected['search-1'].rows[doneRow]?.count ?? 0) + 1);
  await expect.poll(() => tileRows(vic, w.id['search-1'])).toEqual(afterDone['search-1']);
  await expect(vic.getByTestId(doneRow)).toHaveAttribute(
    'data-count',
    String(afterDone['search-1'].rows[doneRow]?.count),
  );

  // A new `needs` link from Search 2 to Acme: both boards' External follow, out on one and in on the other.
  await canvasCommand(admin, w.canvasId, {
    type: 'link.add',
    link: {
      typeId: 'needs',
      from: { boardId: w.id['search-2'], cardId: 'c1' },
      to: { boardId: w.id['acme-0'], cardId: 'c3' },
    },
    via: 'from',
  });
  const afterLink = await expectedTiles(admin, w);
  await closeUp(vic, w.id['search-2']);
  const out = vic.getByTestId(`board-tile-out-${w.id['search-2']}-needs`);
  await expect(out).toHaveAttribute('data-count', '1');
  await expect(out).toHaveAttribute('data-pct', '100');
  await expect(out.locator('.share-name')).toHaveText('Needs');
  await expect.poll(() => tileRows(vic, w.id['search-2'])).toEqual(afterLink['search-2']);
  await closeUp(vic, w.id['acme-0']);
  const inn = vic.getByTestId(`board-tile-in-${w.id['acme-0']}-needs`);
  await expect(inn).toHaveAttribute('data-count', '1');
  await expect(inn).toHaveAttribute('data-pct', '100');
  await expect(inn.locator('.share-name')).toHaveText('Needed by');
  await expect.poll(() => tileRows(vic, w.id['acme-0'])).toEqual(afterLink['acme-0']);
});

test('a status row lands on its board drawn, a goal on its lane, and the head on the board', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'tiles-jump');
  const main = w.id['product-0'];
  await atBoardTiles(vic, w);

  // A jump to a board lifts the pin the close-up set.
  await closeUp(vic, main);
  await vic.getByTestId(`board-tile-status-${main}-in-progress`).click();
  await cameraSettled(vic);
  expect((await viewport(vic)).zoom).toBeGreaterThanOrEqual(0.2);
  await atLevel(vic, null);
  await expect(frame(vic, main)).toBeInViewport();
  await expect(vic.locator('.board-tile')).toHaveCount(0);

  await zoomOutTo(vic, TILE_ZOOM);
  await atLevel(vic, 1, main);
  await closeUp(vic, main);
  await vic.getByTestId(`board-tile-goal-${main}-v3`).click();
  await cameraSettled(vic);
  expect((await viewport(vic)).zoom).toBeGreaterThanOrEqual(0.2);
  await atLevel(vic, null);
  await expect(frame(vic, main).getByTestId('lane-lane-2')).toBeInViewport();

  // The head jumps from the level's own zoom too, where the tile shows its title and bar.
  await zoomOutTo(vic, TILE_ZOOM);
  await atLevel(vic, 1, w.id['infra-1']);
  await vic.getByTestId(`board-tile-head-${w.id['infra-1']}`).click();
  await cameraSettled(vic);
  expect((await viewport(vic)).zoom).toBeGreaterThanOrEqual(0.2);
  await atLevel(vic, null);
  await expect(frame(vic, w.id['infra-1'])).toBeInViewport();
});

test('Board tiles pinned from the chip are saved in a view, and the view pins them again after a reload', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'tiles-pin');
  await atBoardTiles(vic, w);
  await vic.getByTestId('rollup-pin').click();
  await expect(chipLabel(vic)).toHaveText('Pinned: Board tiles');
  // Pinned, the tiles stay at 0.2, where frames would be drawn. (Fitted, the tiles land lower: 4:3 with their
  // minimum and pushed apart, they cover more canvas than the frames.)
  await zoomInTo(vic, 0.2);
  await expect(vic.locator('[data-testid^="board-tile-"][data-layout]').first()).toBeVisible();
  await expect(vic.locator('[data-testid^="board-frame-"]')).toHaveCount(0);
  await vic.keyboard.press('Shift+Digit0');
  await cameraSettled(vic);
  await expect(boardTile(vic, w.id['search-1'])).toBeVisible();
  await expect(vic.locator('[data-testid^="board-frame-"]')).toHaveCount(0);

  const picker = await openPicker(vic);
  await expect(picker.getByTestId('view-save-level')).toBeChecked();
  await picker.getByLabel('View name').fill('Tiles overview');
  await picker.getByLabel('View name').press('Enter');
  await expect(picker.getByText('Tiles overview', { exact: true })).toBeVisible();
  await vic.keyboard.press('Escape');
  const saved = (await myViews(vic, w.canvasId)).find((v) => v.name === 'Tiles overview');
  expect(saved?.level).toEqual({ kind: 'boardTiles' });

  // A reload forgets the pin; jumping to the view pins Board tiles again, at Close too.
  await vic.reload();
  await expect(frame(vic, w.id['search-1'])).toBeVisible();
  await vic.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(vic);
  await expect(chipLabel(vic)).toHaveText('Boards');
  await openPicker(vic);
  await jump(vic, 'Tiles overview');
  await expect(chipLabel(vic)).toHaveText('Pinned: Board tiles');
  await atLevel(vic, 1, w.id['search-1']);
  for (const b of BOARDS) await expect(boardTile(vic, w.id[b.key])).toBeVisible();
});

test('a viewer sees the same board tiles as the admin', async ({ browser, baseURL, request }) => {
  test.setTimeout(150_000);
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const w = await makeWorld(admin, 'tiles-roles');
  await atBoardTiles(admin, w);
  await atBoardTiles(vic, w);
  for (const b of BOARDS) {
    await closeUp(admin, w.id[b.key]);
    await closeUp(vic, w.id[b.key]);
    const seen = await tileRows(admin, w.id[b.key]);
    expect(Object.keys(seen.rows).length, `${b.key} has rows`).toBeGreaterThan(0);
    expect(await tileRows(vic, w.id[b.key]), `${b.key} reads the same for Vic`).toEqual(seen);
    await expect(vic.getByTestId(`board-tile-head-${w.id[b.key]}`)).toHaveText(b.key);
  }
});

test('at their narrowest, summary keeps % done and the blocked count whole, compact its two-digit dot, and the admin chip fits its row', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const w = await makeWorld(admin, 'tiles-narrow');
  const acme = w.id['acme-0'];
  // Twelve more cards, each blocked by the open c1: a two-digit count.
  await send(admin, acme, {
    type: 'batch',
    commands: Array.from({ length: 12 }, (_, k) => [
      {
        type: 'card.create' as const,
        card: { id: `x${k}`, laneId: 'lane-1', title: `Waits ${k}`, statusId: 'not-started', x: 40 + 220 * k, y: 300 },
      },
      { type: 'relation.add' as const, relation: { typeId: 'blocks', from: 'c1', to: `x${k}` } },
    ]).flat(),
  });
  await atBoardTiles(admin, w);
  await closeUp(admin, acme);
  const blocked = Number(await admin.getByTestId(`board-tile-blocked-${acme}`).getAttribute('data-count'));
  expect(blocked).toBeGreaterThanOrEqual(10);

  // The admin chip is no taller than its head row (22 px) and sits inside it.
  const chipBox = (await admin.getByTestId(`board-tile-admin-${acme}`).boundingBox()) as Box;
  const headBox = (await boardTile(admin, acme).locator('.board-tile-head-row').boundingBox()) as Box;
  expect(chipBox.height).toBeLessThanOrEqual(headBox.height);
  expect(chipBox.y).toBeGreaterThanOrEqual(headBox.y);
  expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(headBox.y + headBox.height);

  // The tile's top-left corner past the pane's, then the window narrowed: the tile lays out in the pane minus its
  // insets, exactly each layout's minimum width.
  await panTo(admin, boardTile(admin, acme), { fx: 0, fy: 0, px: -40, py: -40 });
  const fitOf = async () => (await tileFits(admin)).find((f) => f.id === `board-tile-${acme}`) as TileFit;

  await paneInsetTo(admin, MIN_W.summary, 80);
  await expect(boardTile(admin, acme)).toHaveAttribute('data-layout', 'summary');
  expect((await fitOf()).spills).toEqual([]);
  const summary = admin.getByTestId(`board-tile-summary-${acme}`);
  expect(await whole(summary.locator('span').first()), '% done is whole').toBe(true);
  await expect(summary.locator('span').first()).toHaveText(/^(\d+%|–) done$/);
  expect(await whole(admin.getByTestId(`board-tile-blocked-${acme}`)), 'the blocked count is whole').toBe(true);
  await expect(admin.getByTestId(`board-tile-blocked-${acme}`)).toContainText(`${blocked} blocked`);

  await paneInsetTo(admin, MIN_W.compact, 50);
  await expect(boardTile(admin, acme)).toHaveAttribute('data-layout', 'compact');
  expect((await fitOf()).spills).toEqual([]);
  const dot = boardTile(admin, acme).locator('.rollup-dot');
  await expect(dot).toHaveText(String(blocked));
  expect(await whole(dot), 'the dot holds its two digits').toBe(true);
});
