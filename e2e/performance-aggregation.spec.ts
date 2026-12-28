import { MIN_ZOOM } from '../src/client/canvas/zoom';
import { ROLLUP_FADE_MS } from '../src/client/rollup/levels';
import { boardTileLevelLayout, boardTileMin } from '../src/client/rollup/tiles';
import { AREA_PADDING } from '../src/shared/areas';
import { UNPLACED_GAP } from '../src/shared/framePlacement';
import { boardFrameSize } from '../src/shared/layout';
import type { Board } from '../src/shared/types';
import { storageStateFor } from './auth';
import { expect, type Page, test } from './fixtures';
import { bot, cameraSettled, canvasCommand, command, getBoard, getCanvas, viewport, zoomStep } from './helpers';
import {
  dragPan,
  expectWithinBudget,
  frameTimes,
  nextFrame,
  pointerToCentre,
  scroll,
  shiftScroll,
} from './performance-helpers';

// Aggregation is for canvases of many boards. `perfa` is seeded before the API server starts (playwright.config.ts):
// `perfa-01` ... `perfa-19` of 250 cards each (one process, seed-demo's --boards, with --areas 4 putting board i in
// `perfa-area-<((i - 1) mod 4) + 1>`, each area a column of its boards) and `perfa-20` of 1,000, so the canvas holds 20
// boards and 5,750 cards (19 x 250 + 1,000; asserted once in beforeAll). The 1,000-card rule is per board and a board's
// figures are worked out again on each of its changes, so one full-size board is what makes the writer test honest.
// beforeAll (once: a rerun on the same storage finds it all there) puts perfa-20 at the foot of the fourth area's column
// and adds `blocks` links between the areas (BLOCKING), so every area-level measurement draws the red dotted lines
// between tiles. There are two roll-up levels: board tiles below a zoom of 0.135 (left at 0.165) and the areas below 0.081
// (left at 0.099).
const CANVAS = 'perfa';
const AREA_COUNT = 4;
const BOARD_COUNT = 20;
const BIG = 'perfa-20';
const MIN_LANDED = 8;
const WRITE_EVERY_MS = 250;
/** The boards the writer changes cards on: one in each area, a second in the first and the fourth, and the big one. */
const WRITTEN = ['perfa-01', 'perfa-02', 'perfa-03', 'perfa-04', 'perfa-05', BIG];
/** A zoom inside the area level's band: below 0.081. */
const AREA_ZOOM = 0.07;
/** A zoom inside the board-tile level's band: below 0.135, above 0.099. */
const TILE_ZOOM = 0.12;
/** The tiles the canvas has at the area level: one per area. */
const TILES = AREA_COUNT;
/**
 * Blocking links between areas, `[blocker, waiting]` board numbers: on boards the writer never changes (so no line goes
 * while a gesture is measured), between four pairs of areas, and both ways between the first two.
 */
const BLOCKING: [number, number][] = [
  [9, 10], // area 1 blocks area 2
  [14, 13], // area 2 blocks area 1
  [10, 11], // area 2 blocks area 3
  [11, 12], // area 3 blocks area 4
  [16, 9], // area 4 blocks area 1
  [15, 16], // area 3 blocks area 4, a second link on that line
];
/** The lines those links draw at the area level, by tile id (`rollup:<areaId>`), with the tiles that wait. */
const AREA_LINES = [
  { a: 1, b: 2, waits: [1, 2] },
  { a: 1, b: 4, waits: [1] },
  { a: 2, b: 3, waits: [3] },
  { a: 3, b: 4, waits: [4] },
].map(({ a, b, waits }) => ({
  id: `rollup-line-rollup:perfa-area-${a}--rollup:perfa-area-${b}`,
  waits: waits.map((n) => `rollup:perfa-area-${n}`).join(' '),
}));

// Same rule as the other performance specs: no retries, a first-attempt budget failure fails the run.
test.describe.configure({ retries: 0 });

const boardId = (n: number) => `perfa-${String(n).padStart(2, '0')}`;
const areaOfBoard = (n: number) => `perfa-area-${((n - 1) % AREA_COUNT) + 1}`;
const area = (n: number) => `perfa-area-${n}`;

test.describe(`on a canvas of ${BOARD_COUNT} boards in ${AREA_COUNT} areas, one of them with 1,000 cards`, () => {
  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    const request = await playwright.request.newContext({ storageState: storageStateFor('admin') });
    try {
      const boards: Board[] = await Promise.all(
        Array.from({ length: BOARD_COUNT }, (_, i) => getBoard(request, boardId(i + 1))),
      );
      expect(boards, `${BOARD_COUNT} boards`).toHaveLength(BOARD_COUNT);
      expect(
        boards.reduce((sum, b) => sum + b.cards.length, 0),
        '19 boards of 250 cards and one of 1,000',
      ).toBe(5750);
      expect(boards[BOARD_COUNT - 1]!.cards).toHaveLength(1000);

      // perfa-20 below the last board of its area's column; the area grows to fit it.
      let canvas = await getCanvas(request, CANVAS);
      expect(canvas.areas.map((a) => a.id).sort(), 'the seed made the areas').toEqual(
        Array.from({ length: AREA_COUNT }, (_, k) => area(k + 1)).sort(),
      );
      if (canvas.placements[BIG]?.areaId !== areaOfBoard(BOARD_COUNT)) {
        const inColumn = boards.filter(
          (b, i) => i < BOARD_COUNT - 1 && canvas.placements[b.id]?.areaId === areaOfBoard(BOARD_COUNT),
        );
        const bottom = Math.max(
          ...inColumn.map((b) => (canvas.placements[b.id]?.y ?? 0) + boardFrameSize(b, new Set()).height),
        );
        const x = canvas.placements[inColumn[0]!.id]!.x;
        const y = bottom + UNPLACED_GAP;
        // A board joins an area by its top-left corner, so the area is made tall enough to hold the new place first.
        const column = canvas.areas.find((a) => a.id === areaOfBoard(BOARD_COUNT))!;
        const height = y + boardFrameSize(boards[BOARD_COUNT - 1]!, new Set()).height + AREA_PADDING - column.y;
        await canvasCommand(request, CANVAS, {
          type: 'area.resize',
          areaId: column.id,
          x: column.x,
          y: column.y,
          width: column.width,
          height: Math.max(column.height, height),
        });
        await canvasCommand(request, CANVAS, {
          type: 'canvas.placeBoard',
          boardId: BIG,
          x,
          y,
          areaId: areaOfBoard(BOARD_COUNT),
        });
        canvas = await getCanvas(request, CANVAS);
      }
      for (const [i, b] of boards.entries())
        expect(canvas.placements[b.id]?.areaId, `${b.id} is in its area`).toBe(areaOfBoard(i + 1));

      // A `blocks` link between two areas, then the BLOCKING ones between open cards (neither done nor dropped).
      if (canvas.links.length === 0)
        await canvasCommand(request, CANVAS, {
          type: 'link.add',
          link: {
            typeId: 'blocks',
            from: { boardId: boardId(1), cardId: boards[0]!.cards[0]!.id },
            to: { boardId: boardId(2), cardId: boards[1]!.cards[0]!.id },
          },
          via: 'from',
        });
      const openCard = (n: number) => {
        const board = boards[n - 1]!;
        const closed = new Set(
          board.statuses.filter((s) => s.role === 'done' || s.role === 'dropped').map((s) => s.id),
        );
        return board.cards.find((c) => c.statusId !== null && !closed.has(c.statusId))!.id;
      };
      for (const [blocker, waiting] of BLOCKING) {
        const from = boardId(blocker);
        const to = boardId(waiting);
        if (canvas.links.some((l) => l.from.boardId === from && l.to.boardId === to)) continue;
        await canvasCommand(request, CANVAS, {
          type: 'link.add',
          link: {
            typeId: 'blocks',
            from: { boardId: from, cardId: openCard(blocker) },
            to: { boardId: to, cardId: openCard(waiting) },
          },
          via: 'from',
        });
      }
      const links = (await getCanvas(request, CANVAS)).links;
      for (const [blocker, waiting] of BLOCKING)
        expect(
          links.find((l) => l.from.boardId === boardId(blocker) && l.to.boardId === boardId(waiting))?.state,
          `${boardId(blocker)} blocks ${boardId(waiting)}`,
        ).toBe('active');
    } finally {
      await request.dispose();
    }
  });

  const chip = (page: Page) => page.getByTestId('rollup-level');
  const tile = (page: Page, areaId: string) => page.getByTestId(`rollup-tile-${areaId}`);
  const boardTilesIn = (page: Page) => page.locator('.board-tile');
  const depthOf = (page: Page) => chip(page).getAttribute('data-depth');
  const tilesIn = (page: Page) => page.locator('[data-testid^="rollup-tile-"]');
  const linesIn = (page: Page) => page.locator('g[data-testid^="rollup-line-"]');
  const zoomOf = async (page: Page) => (await viewport(page)).zoom;

  /**
   * Opens the canvas and fits it. Fit canvas lands at the area level (the frames don't fit the pane even at MIN_ZOOM), so
   * it fits the area tiles: the fourth area's tile (its column holds the 1,000-card board) lies far below the other
   * three, and every tile must still be in view. Every later zoom keeps the centre.
   */
  async function open(page: Page) {
    await page.goto(`/?canvas=${CANVAS}`);
    await expect(chip(page)).toBeVisible();
    await page.getByTestId('fit-canvas').click();
    await cameraSettled(page);
    await expect(chip(page)).toHaveAttribute('data-depth', '2');
    for (let n = 1; n <= AREA_COUNT; n++)
      await expect(tile(page, area(n)), `${area(n)}'s tile is in view after Fit canvas`).toBeInViewport();
  }

  /** ⌘-wheel steps of about 3 % (deltaY 20) until the zoom is within 4 % of `target`, then waits for the fade to end. */
  async function zoomTo(page: Page, target: number) {
    for (let i = 0; i < 200; i++) {
      const z = await zoomOf(page);
      if (Math.abs(z - target) / target < 0.04) break;
      await zoomStep(page, z > target ? 20 : -20);
    }
    await cameraSettled(page);
    expect(Math.abs((await zoomOf(page)) - target) / target, `zoomed to ${target}`).toBeLessThan(0.05);
    await page.waitForTimeout(ROLLUP_FADE_MS + 100);
  }

  /** The area level is shown: tiles in view and the fade done. */
  async function atAreas(page: Page) {
    await expect(chip(page)).toHaveAttribute('data-depth', '2');
    await expect(chip(page)).toContainText('Areas');
    await expect(tilesIn(page).first()).toHaveCSS('opacity', '1');
    // Scrolling's warm-up steps leave the view lower than it began: any tile will do, not the first area's.
    await expect
      .poll(
        () =>
          tilesIn(page).evaluateAll(
            (els) =>
              els.filter((e) => {
                const r = e.getBoundingClientRect();
                return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
              }).length,
          ),
        { message: 'a tile is in the viewport' },
      )
      .toBeGreaterThan(0);
    const mounted = await tilesIn(page).count();
    expect(mounted, 'tiles in the DOM').toBeGreaterThan(0);
    // Tiles off screen are culled, and no area has more than one: one per area at most.
    expect(mounted, 'one tile per area').toBeLessThanOrEqual(TILES);
    await expect(boardTilesIn(page), 'every board is in an area: no board tile').toHaveCount(0);
    await expectAreaLines(page);
  }

  /** The blocking lines are drawn between the area tiles: one per pair of areas, each with its waiting tiles. */
  async function expectAreaLines(page: Page) {
    await expect
      .poll(() =>
        linesIn(page).evaluateAll((els) =>
          els
            .map((e) => ({ id: e.getAttribute('data-testid'), waits: e.getAttribute('data-waits') }))
            .sort((x, y) => (x.id! < y.id! ? -1 : 1)),
        ),
      )
      .toEqual(AREA_LINES);
  }

  /** The board-tile level is shown: board tiles in view, the fade done, no area tile and no more than one per board. */
  async function atBoardTiles(page: Page) {
    await expect(chip(page)).toHaveAttribute('data-depth', '1');
    await expect(chip(page)).toContainText('Board tiles');
    // Tiles off screen are culled: every mounted one is in view.
    await expect(boardTilesIn(page).first()).toHaveCSS('opacity', '1');
    await expect(boardTilesIn(page).first(), 'a board tile is in the viewport').toBeInViewport({ ratio: 0.05 });
    const mounted = await boardTilesIn(page).count();
    expect(mounted, 'board tiles in the DOM').toBeGreaterThan(0);
    expect(mounted, 'one per board at most').toBeLessThanOrEqual(BOARD_COUNT);
    await expect(tilesIn(page)).toHaveCount(0);
  }

  test('a ⌘-wheel sweep from Mid through Far, board tiles and the area level, and back', async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await page.getByRole('button', { name: 'Mid', exact: true }).click();
    await expect.poll(() => zoomOf(page)).toBeCloseTo(0.5, 2);
    await cameraSettled(page);
    await pointerToCentre(page);
    const seen: (string | null)[] = [];
    const times = await frameTimes(page, async () => {
      await page.keyboard.down('Meta');
      try {
        // Out: about 15 % a step, 17 steps from 0.5 reach MIN_ZOOM.
        for (let i = 0; i < 17; i++) {
          await page.mouse.wheel(0, 100);
          await nextFrame(page);
          const depth = await depthOf(page);
          if (seen.at(-1) !== depth) {
            seen.push(depth);
            if (depth === '1') await expect(boardTilesIn(page).first()).toBeAttached();
            if (depth === '2') await expect(tile(page, area(1))).toBeAttached();
          }
        }
        expect(await zoomOf(page), 'the sweep reaches MIN_ZOOM').toBeCloseTo(MIN_ZOOM, 3);
        await atAreas(page);
        // Back in, to Mid.
        for (let i = 0; i < 17; i++) {
          await page.mouse.wheel(0, -100);
          await nextFrame(page);
        }
        expect(await zoomOf(page), 'and comes back to Mid').toBeGreaterThan(0.4);
      } finally {
        await page.keyboard.up('Meta');
      }
    });
    expect(seen, 'boards, board tiles, then the areas on the way out').toEqual([null, '1', '2']);
    await expect(chip(page)).not.toHaveAttribute('data-depth', /.*/);
    await expect(tilesIn(page)).toHaveCount(0);
    await expect(boardTilesIn(page)).toHaveCount(0);
    expectWithinBudget({ 'aggregation zoom mid-far-board-tiles-areas-and back': times });
  });

  test('scroll, ⇧-scroll and drag pan at the board-tile level', async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await zoomTo(page, TILE_ZOOM);
    await atBoardTiles(page);
    const times: Record<string, number[]> = {};
    times['board-tile level scroll'] = await scroll(page);
    times['board-tile level shift-scroll'] = await shiftScroll(page);
    times['board-tile level drag'] = await dragPan(page);
    await atBoardTiles(page);
    expectWithinBudget(times);
  });

  test('scroll, ⇧-scroll and drag pan at the area level', async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await zoomTo(page, AREA_ZOOM);
    await atAreas(page);
    const times: Record<string, number[]> = {};
    times['area level scroll'] = await scroll(page);
    times['area level shift-scroll'] = await shiftScroll(page);
    times['area level drag'] = await dragPan(page);
    await atAreas(page);
    expectWithinBudget(times);
  });

  test('drag pan at the area level while an agent changes cards on six boards', async ({ page, request }) => {
    test.setTimeout(180_000);
    await open(page);
    await zoomTo(page, AREA_ZOOM);
    await atAreas(page);
    const row = page.getByTestId(`rollup-row-board-${BIG}`);
    await expect(row, "the big board's row is in its area's tile in view").toBeAttached();
    const doneBefore = Number(await row.getAttribute('data-done'));
    // Cards that are not done yet, per written board, so every write adds one to the board's done count.
    const picks = await Promise.all(
      WRITTEN.map(async (id) => {
        const board = await getBoard(request, id);
        const done = new Set(board.statuses.filter((s) => s.role === 'done').map((s) => s.id));
        return { id, cards: board.cards.filter((c) => c.statusId !== null && !done.has(c.statusId)).map((c) => c.id) };
      }),
    );
    const landed: Record<string, number> = {};
    let stop = false;
    let writerError: unknown;
    const writer = (async () => {
      try {
        for (let i = 0; !stop; i++) {
          const { id, cards } = picks[i % picks.length]!;
          const cardId = cards[Math.floor(i / picks.length)]!;
          await command(request, id, { type: 'card.toggleDone', cardId }, bot);
          landed[id] = (landed[id] ?? 0) + 1;
          await new Promise((r) => setTimeout(r, WRITE_EVERY_MS));
        }
      } catch (e) {
        writerError = e; // reported after the pan's own assertions: a failed write must not hide a failed pan
        stop = true;
      }
    })();
    // One drag pan lasts about 1.2 s, too short for eight writes 250 ms apart: three back to back (there and back each,
    // so the view stays over the tiles) make one measured span of about 4 s.
    const times: number[] = [];
    try {
      for (let pass = 0; pass < 3; pass++) times.push(...(await dragPan(page)));
    } finally {
      stop = true;
      await writer;
    }
    expect(writerError, 'the writer ran without an error').toBeUndefined();
    const total = Object.values(landed).reduce((a, b) => a + b, 0);
    expect(total, 'writes that landed during the measured span').toBeGreaterThanOrEqual(MIN_LANDED);
    expect(Object.keys(landed).length, 'boards written').toBe(WRITTEN.length);
    expect(landed[BIG], `writes that landed on ${BIG}`).toBeGreaterThanOrEqual(1);
    await atAreas(page);
    await expect.poll(async () => Number(await row.getAttribute('data-done'))).toBe(doneBefore + landed[BIG]!);
    expectWithinBudget({ 'area level drag, agent changing cards on six boards': times });
  });

  test('drag pan at zoom 0.1 with boards pinned, all 20 drawn on the Far layer', async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await zoomTo(page, 0.2); // boards are shown: pin that
    await expect(chip(page)).not.toHaveAttribute('data-depth', /.*/);
    await page.getByTestId('rollup-pin').click();
    await expect(page.getByTestId('rollup-unpin')).toBeVisible();
    await zoomTo(page, 0.1);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    await expect(tilesIn(page), 'no tile while boards are pinned').toHaveCount(0);
    await expect(chip(page)).not.toHaveAttribute('data-depth', /.*/);
    const times = await dragPan(page);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    await expect(tilesIn(page)).toHaveCount(0);
    expectWithinBudget({ 'far layer drag, 20 boards pinned': times });
  });

  /**
   * Crosses one threshold five times: out from `above` (a level of its own) through the band `(low, high)` to below it,
   * then back. Fine steps inside the band never change the level shown. Every mount of an element whose test id is in
   * `watched` (a new element, not the same one moved in the DOM) is recorded with the zoom it mounted at, per test id.
   * `atInner`, when given, checks the inner level once per pass after its fade, inside the measured span.
   */
  async function crossFiveTimes(
    page: Page,
    band: { low: number; high: number; middle: number; below: number; above: number },
    levels: { outer: string | null; inner: string },
    watched: string[],
    atInner?: (page: Page) => Promise<void>,
  ) {
    const PASSES = 5;
    await zoomTo(page, band.above + 0.01);
    expect(await depthOf(page)).toBe(levels.outer);
    await page.evaluate((ids) => {
      const w = window as unknown as { mounts_: Record<string, number[]>; present_: string[] };
      w.mounts_ = {};
      const seen = new WeakSet<Element>();
      const selector = ids.map((id) => `[data-testid="${id}"]`).join(',');
      w.present_ = [...document.querySelectorAll(selector)].map((el) => el.getAttribute('data-testid') as string);
      new MutationObserver((records) => {
        for (const r of records)
          for (const n of r.addedNodes) {
            if (!(n instanceof Element)) continue;
            const found = [...(n.matches(selector) ? [n] : []), ...n.querySelectorAll(selector)];
            for (const el of found) {
              if (seen.has(el)) continue;
              seen.add(el);
              const transform = getComputedStyle(document.querySelector('.react-flow__viewport')!).transform;
              const id = el.getAttribute('data-testid') as string;
              w.mounts_[id] = [...(w.mounts_[id] ?? []), new DOMMatrix(transform).a];
            }
          }
      }).observe(document.body, { subtree: true, childList: true });
    }, watched);
    const depths: (string | null)[] = [];
    const record = async () => {
      const depth = await depthOf(page);
      if (depths.at(-1) !== depth) depths.push(depth);
      return depth;
    };
    /** Fine steps inside the band: the level shown must not change. First to its middle, so the hover stays inside it. */
    const hover = async (level: string | null) => {
      while (Math.abs((await zoomOf(page)) - band.middle) / band.middle > 0.03) {
        await zoomStep(page, (await zoomOf(page)) > band.middle ? 20 : -20);
        expect(await record(), 'the level holds on the way to the middle').toBe(level);
      }
      for (const delta of [20, 20, -20, -20, -20, -20, 20, 20]) {
        await zoomStep(page, delta);
        const z = await zoomOf(page);
        expect(z, 'still inside the band').toBeGreaterThan(band.low);
        expect(z, 'still inside the band').toBeLessThan(band.high);
        expect(await record(), `the level holds at ${z}`).toBe(level);
      }
    };
    const times = await frameTimes(page, async () => {
      for (let pass = 0; pass < PASSES; pass++) {
        // Out: the outer level through the band, then the inner one.
        while ((await zoomOf(page)) >= band.high) {
          await zoomStep(page, 100);
          await record();
        }
        await hover(levels.outer);
        while ((await zoomOf(page)) >= band.below) {
          await zoomStep(page, 100);
          await record();
        }
        expect(await zoomOf(page), 'out below the threshold').toBeLessThan(band.low);
        expect(await record(), 'the inner level below it').toBe(levels.inner);
        await page.waitForTimeout(ROLLUP_FADE_MS + 100);
        await atInner?.(page);
        // Back: the inner level stays through the band, then the outer one, and the tiles fade out.
        while ((await zoomOf(page)) <= band.low) {
          await zoomStep(page, -100);
          await record();
        }
        expect(await zoomOf(page), 'back into the band').toBeLessThan(band.high);
        await hover(levels.inner);
        while ((await zoomOf(page)) < band.above) {
          await zoomStep(page, -100);
          await record();
        }
        expect(await record(), 'the outer level above the band').toBe(levels.outer);
        await page.waitForTimeout(ROLLUP_FADE_MS + 100); // a tile still fading out is reused when the level comes back
      }
    });
    expect(
      depths.filter((d) => d === levels.inner),
      'the inner level was entered once per pass',
    ).toHaveLength(PASSES);
    const { mounts, present } = await page.evaluate(() => {
      const w = window as unknown as { mounts_: Record<string, number[]>; present_: string[] };
      return { mounts: w.mounts_, present: w.present_ };
    });
    return { times, mounts, present, PASSES };
  }

  test('crossing the board-tile threshold back and forth', async ({ page, request }) => {
    test.setTimeout(240_000);
    await open(page);
    // Enter below 30 px of card width less 10 %, leave at 30 plus 10 %.
    const band = { low: 0.135, high: 0.165, middle: 0.15, below: 0.12, above: 0.17 };
    const ids = Array.from({ length: BOARD_COUNT }, (_, i) => boardId(i + 1));
    const watched = [...ids.map((id) => `board-tile-${id}`), ...ids.map((id) => `board-frame-${id}`)];
    const { times, mounts, present, PASSES } = await crossFiveTimes(page, band, { outer: null, inner: '1' }, watched);
    await expect(boardTilesIn(page)).toHaveCount(0);
    // Where each board tile is on screen at a zoom of the crossings, which all keep the pane's centre. A tile is 4:3
    // about its frame, grown to its minimum and pushed apart: the client's own layout gives its rect.
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    const vp = await viewport(page);
    const canvas = await getCanvas(request, CANVAS);
    const boards = await Promise.all(ids.map((id) => getBoard(request, id)));
    const frames = new Map(
      ids.map((id, i) => {
        const p = canvas.placements[id]!;
        const size = boardFrameSize(boards[i]!, new Set());
        return [id, { x: p.x, y: p.y, w: size.width, h: size.height }];
      }),
    );
    const mins = new Map(ids.map((id, i) => [id, boardTileMin(boards[i]!)]));
    const rects = boardTileLevelLayout(frames, mins).tileRects;
    const onScreen = (i: number, zoom: number) => {
      const r = rects.get(`board-tile:${ids[i]}`)!;
      const k = zoom / vp.zoom;
      const [cx, cy] = [pane.width / 2, pane.height / 2];
      const x = cx + (vp.x + r.x * vp.zoom - cx) * k;
      const y = cy + (vp.y + r.y * vp.zoom - cy) * k;
      const [w, h] = [r.w * zoom, r.h * zoom];
      /** By how many px the box reaches into the pane (negative: how far it is from it). */
      return Math.min(x + w, pane.width - x, y + h, pane.height - y, w, h);
    };
    // Zooming about the centre, a box reaching into the pane at the highest zoom its tile shows at (the band's top) does at
    // every lower one too: that tile mounts once per pass, never inside the band. One clear of the pane at a zoom below
    // the lowest the crossings reach never mounts. A tile that the zoom moves across the pane's edge is mounted and
    // culled as it goes in and out of view, so it is not counted. (20 px either way keeps clear of the edge.)
    const EDGE = 20;
    const tileMounts = ids.map((id) => mounts[`board-tile-${id}`] ?? []);
    const steady = ids.flatMap((_, i) => (onScreen(i, band.high) > EDGE ? [i] : []));
    expect(steady.length, 'some board tiles stayed in view').toBeGreaterThan(0);
    for (const i of steady) {
      expect(tileMounts[i], `${ids[i]}'s tile mounted once per pass`).toHaveLength(PASSES);
      for (const z of tileMounts[i]!) expect(z, 'and never inside the band').toBeLessThan(band.low);
    }
    for (const [i, m] of tileMounts.entries())
      if (onScreen(i, band.below * 0.8) < -EDGE)
        expect(m, `${ids[i]}'s tile, out of view, never mounted`).toHaveLength(0);
    // A frame under its tile leaves the DOM once its tile has faded in and comes back once per pass, above the band: never
    // twice, never while the tile shows. (Its Far-layer drawing is kept meanwhile: `deriveDrawn`'s `keep`, FarLayer.test.)
    const drawnFrames = present.filter((id) => id.startsWith('board-frame-'));
    expect(drawnFrames.length, 'frames drawn when the crossings began').toBeGreaterThan(0);
    for (const id of drawnFrames) {
      expect(mounts[id] ?? [], `${id} came back once per pass`).toHaveLength(PASSES);
      for (const z of mounts[id] ?? []) expect(z, 'above the band').toBeGreaterThanOrEqual(band.high);
    }
    expectWithinBudget({ 'five crossings of the board-tile threshold': times });
  });

  test('crossing the area threshold back and forth', async ({ page }) => {
    test.setTimeout(240_000);
    await open(page);
    // Enter below 18 px of card width less 10 %, leave at 18 plus 10 %; board tiles on either side's outer edge.
    const band = { low: 0.081, high: 0.099, middle: 0.09, below: 0.075, above: 0.104 };
    const ids = Array.from({ length: AREA_COUNT }, (_, i) => `rollup-tile-${area(i + 1)}`);
    const { times, mounts, PASSES } = await crossFiveTimes(
      page,
      band,
      { outer: '1', inner: '2' },
      ids,
      expectAreaLines,
    );
    await expect(tilesIn(page)).toHaveCount(0);
    // Where each area tile is on screen at a zoom of the crossings, which all keep the pane's centre: measured at the
    // inner level below the band, then scaled about the centre.
    await zoomTo(page, band.below);
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    const measuredAt = await zoomOf(page);
    const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const id of ids) {
      const box = await page.getByTestId(id).boundingBox();
      if (box) boxes.set(id, box);
    }
    const reach = (id: string, zoom: number) => {
      const b = boxes.get(id)!;
      const k = zoom / measuredAt;
      const [cx, cy] = [pane.x + pane.width / 2, pane.y + pane.height / 2];
      const x = cx + (b.x - cx) * k - pane.x;
      const y = cy + (b.y - cy) * k - pane.y;
      const [w, h] = [b.width * k, b.height * k];
      /** By how many px the box reaches into the pane (negative: how far it is from it). */
      return Math.min(x + w, pane.width - x, y + h, pane.height - y, w, h);
    };
    // Zooming about the centre, a tile reaching into the pane at the band's top does at every lower zoom too: it mounts
    // once per pass, never inside the band. A tile that the zoom moves across the pane's edge is mounted and culled as it
    // goes in and out of view, so it is not counted (20 px either way keeps clear of the edge), as for board tiles.
    const EDGE = 20;
    const steady = [...boxes.keys()].filter((id) => reach(id, band.high) > EDGE);
    expect(steady.length, 'some area tiles stayed in view').toBeGreaterThan(0);
    for (const id of steady) {
      const m = mounts[id] ?? [];
      expect(m, `${id} mounted once per pass`).toHaveLength(PASSES);
      for (const z of m) expect(z, 'and never inside the band').toBeLessThan(band.low);
    }
    expectWithinBudget({ 'five crossings of the area threshold': times });
  });
});
