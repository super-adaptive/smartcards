import { FRAME_TITLE_H } from '../src/shared/layout';
import { SLOT_PITCH } from '../src/shared/storyMap';
import type { Command } from '../src/shared/types';
import { storageStateFor } from './auth';
import { type APIRequestContext, expect, type Page, test } from './fixtures';
import { API, boardChanges, bot, cardNode, command, frame, getBoard, getCanvas, viewport } from './helpers';
import {
  centreOn,
  dragPan,
  expectWithinBudget,
  frameTimes,
  nextFrame,
  scroll,
  shiftScroll,
  zoomSweep,
} from './performance-helpers';

// The story map is a new board with no people, so its setup commands come from an agent (agents register themselves).
// `perfs-main` (1,000 cards) is seeded before the API server starts (playwright.config.ts) on canvas `perfs`. The story
// map beside it is made in beforeAll (once: a rerun on the same storage finds it there): six columns, each feeding one
// lane of the main board, 50 items each (300), and a release of the 20 slots above the slice line, which moves 120
// cards to the main board and leaves 120 linked clones on the story map. `perfs-main` then holds 1,120 cards.
const CANVAS = 'perfs';
const MAIN = 'perfs-main';
const MAP = 'perfs-map';
const COLUMNS = 6;
const SLOTS = 50;
const ITEMS = COLUMNS * SLOTS;
const SLICE = 20;
const RELEASED = COLUMNS * SLICE;
const MIN_MOUNTED = 20;
const MIN_LANDED = 8;
const WRITE_EVERY_MS = 250;
const SLICE_SLOTS = 10;
/** Slots a dragged card is carried down before it comes back, and how often: twelve slot changes, each a new outline. */
const CARD_DRAG_SLOTS = 3;
const CARD_DRAG_PASSES = 2;

// Same rule as the other performance specs: no retries, a first-attempt budget failure fails the run.
test.describe.configure({ retries: 0 });

const columnId = (i: number) => `perfs-c${i}`;
const itemId = (column: number, slot: number) => `perfs-s${column}-${slot}`;

test.describe(`with a story map of ${ITEMS} items (${RELEASED} released) beside a 1,000-card main board`, () => {
  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    const request = await playwright.request.newContext({ storageState: storageStateFor('admin') });
    try {
      const main = await getBoard(request, MAIN);
      const listed = (await (await request.get(`${API}/api/boards`)).json()) as { id: string }[];
      // 1,000 seeded cards, plus the ones an earlier run of this spec released onto the main board.
      const releasedBefore = listed.some((b) => b.id === MAP)
        ? ((await getBoard(request, MAP)).clones ?? []).length
        : 0;
      expect(main.cards.length, 'the seeded main board is full-size').toBe(1000 + releasedBefore);
      expect(
        main.lanes.length,
        `the seeded main board needs ${COLUMNS} lanes, one per story map column`,
      ).toBeGreaterThanOrEqual(COLUMNS);
      if (!listed.some((b) => b.id === MAP)) {
        const res = await request.post(`${API}/api/boards`, {
          data: { id: MAP, title: 'Perf story map', canvasId: CANVAS, type: 'story-map', mainBoardId: MAIN },
        });
        expect(res.ok(), `creating the story map: ${res.status()} ${await res.text()}`).toBe(true);
      }
      let map = await getBoard(request, MAP);
      const have = map.zones.length;
      for (let i = have; i < COLUMNS; i++)
        await command(
          request,
          MAP,
          {
            type: 'storyMap.addColumn',
            column: { id: columnId(i), name: `Initiative ${i + 1}` },
            laneId: main.lanes[i]!.id,
          },
          bot,
        );
      map = await getBoard(request, MAP);
      const present = new Set([...map.cards, ...(map.clones ?? [])].map((c) => c.id));
      for (let i = 0; i < COLUMNS; i++) {
        const adds: Command[] = [];
        for (let slot = 0; slot < SLOTS; slot++)
          if (!present.has(itemId(i, slot)))
            adds.push({
              type: 'storyMap.add',
              card: { id: itemId(i, slot), title: `Story ${i + 1}.${slot + 1}` },
              zoneId: columnId(i),
              slot,
            });
        for (let at = 0; at < adds.length; at += 50)
          await command(request, MAP, { type: 'batch', commands: adds.slice(at, at + 50) }, bot);
      }
      map = await getBoard(request, MAP);
      expect(map.cards.length + (map.clones ?? []).length, 'items on the story map').toBe(ITEMS);
      if ((map.clones ?? []).length === 0) {
        await command(request, MAP, { type: 'storyMap.setSlice', slice: SLICE }, bot);
        await command(request, MAP, { type: 'storyMap.release' }, bot);
      }
      map = await getBoard(request, MAP);
      expect(map.clones ?? [], 'released items').toHaveLength(RELEASED);
      expect(map.storyMap?.slice).toBe(SLICE);
      expect((await getBoard(request, MAIN)).cards, 'cards on the main board after the release').toHaveLength(
        1000 + RELEASED,
      );
    } finally {
      await request.dispose();
    }
  });

  const released = (page: Page) => page.locator('[data-testid^="story-released-"]');
  const handle = (page: Page) => page.getByTestId(`story-slice-${MAP}`);
  const expectMounted = async (page: Page) => {
    await expect
      .poll(() => released(page).count(), `at least ${MIN_MOUNTED} released story map nodes mounted`)
      .toBeGreaterThanOrEqual(MIN_MOUNTED);
    expect(await released(page).count(), 'released nodes outside the view are culled').toBeLessThan(RELEASED);
    await expect(handle(page), 'the slice handle').toBeVisible();
  };

  /**
   * Opens the canvas and returns two points over the story map's released slots just above the slice line (canvas
   * coordinates; a view's size in canvas units is the pane's over the zoom): `mid` for Mid and Far, a view wide enough
   * for the whole story map and a strip of the main board beside it; `close` for Close, with the map's left edge (where
   * the slice handle is) at the view's left. (The canvas is too tall for Fit canvas to show either: it stops at the
   * lowest zoom.)
   */
  async function open(page: Page) {
    const map = (await getCanvas(page.request, CANVAS)).placements[MAP]!;
    await page.goto(`/?canvas=${CANVAS}`);
    await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    const slotY = (slot: number) => map.y + FRAME_TITLE_H + slot * SLOT_PITCH;
    return {
      mid: { x: map.x + 1180, y: slotY(SLICE - 4) },
      close: { x: map.x + 600, y: slotY(SLICE - 2) },
    };
  }

  async function zoomTo(page: Page, name: 'Far' | 'Mid' | 'Close', zoom: number, at: { x: number; y: number }) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(zoom, 2);
    await page.waitForTimeout(400);
    await centreOn(page, at);
    // The main board's frame is beside the story map's, in a Mid or Far view but out of a Close one (1,280 px wide).
    for (const id of name === 'Close' ? [MAP] : [MAIN, MAP])
      await expect(frame(page, id), `${id} in view`).toBeAttached();
  }

  test('scroll, ⇧-scroll and drag pan at Close and Mid over the story map', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    const times: Record<string, number[]> = {};
    await zoomTo(page, 'Mid', 0.5, at.mid);
    await expectMounted(page);
    times['story map mid scroll'] = await scroll(page);
    times['story map mid shift-scroll'] = await shiftScroll(page);
    times['story map mid drag'] = await dragPan(page);
    await zoomTo(page, 'Close', 1, at.close);
    await expectMounted(page);
    times['story map close scroll'] = await scroll(page);
    times['story map close shift-scroll'] = await shiftScroll(page);
    times['story map close drag'] = await dragPan(page);
    expectWithinBudget(times);
  });

  test('a ⌘-wheel sweep through Far with the story map and its main board', async ({ page }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Far', 0.2, at.mid);
    await expect(page.getByTestId('far-canvas')).toBeVisible();
    await expect(released(page)).toHaveCount(0);
    const times = await zoomSweep(page);
    // The sweep ends at Far, where there is no card DOM: look at Mid afterwards to prove the story map's nodes mount.
    await zoomTo(page, 'Mid', 0.5, at.mid);
    await expectMounted(page);
    expectWithinBudget({ 'story map zoom far-mid-close-mid-far': times });
  });

  test('drag pan while an agent changes released cards', async ({ page, request }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Close', 1, at.close);
    await expectMounted(page);
    // The main cards the released items show: every one of the 120 is a card of `perfs-main`.
    const clones = ((await getBoard(request, MAP)).clones ?? []).map((k) => k.of.cardId);
    expect(clones).toHaveLength(RELEASED);
    const before = (await boardChanges(request, MAP)).length;
    let landed = 0;
    let stop = false;
    const writer = (async () => {
      for (let i = 0; !stop; i++) {
        await toggleDone(request, clones[i % RELEASED]!);
        landed++;
        await new Promise((r) => setTimeout(r, WRITE_EVERY_MS));
      }
    })();
    // One drag pan lasts about 1.2 s, too short for eight writes 250 ms apart: three back to back (there and back each,
    // so the view stays over the story map) make one measured span of about 4 s.
    const times: number[] = [];
    try {
      for (let pass = 0; pass < 3; pass++) times.push(...(await dragPan(page)));
    } finally {
      stop = true;
      await writer;
    }
    expect(landed, 'writes that landed during the measured span').toBeGreaterThanOrEqual(MIN_LANDED);
    // Each landed with its reference entry on the story map.
    await expect
      .poll(
        async () =>
          (await boardChanges(request, MAP)).slice(before).filter((e) => e.command.type === 'clone.noted').length,
      )
      .toBeGreaterThanOrEqual(MIN_LANDED);
    expectWithinBudget({ 'story map close drag, agent changing released cards': times });
  });

  test('dragging the slice line across ten slots', async ({ page, request }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Close', 1, at.close);
    await expectMounted(page);
    const grip = (await handle(page).locator('span[aria-hidden]').boundingBox())!;
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    const reach = SLICE_SLOTS * SLOT_PITCH * (await viewport(page)).zoom;
    const steps = 20;
    const changes = (await boardChanges(request, MAP)).length;
    await page.mouse.move(x, y);
    await page.mouse.down();
    let times: number[];
    try {
      // Down ten slots and back to where it started, the button held all the way.
      times = await frameTimes(page, async () => {
        for (let i = 1; i <= steps; i++) {
          await page.mouse.move(x, y + (reach * (i <= steps / 2 ? i : steps - i)) / (steps / 2));
          await nextFrame(page);
          if (i === steps / 2) {
            const moved = (await handle(page).boundingBox())!.y - grip.y;
            expect(moved, 'the line followed the pointer down ten slots').toBeGreaterThan(reach * 0.9);
          }
        }
      });
    } finally {
      await page.mouse.up();
    }
    // Let go where it started: the line is where it was and the board saw no write.
    await page.waitForTimeout(300);
    expect((await getBoard(request, MAP)).storyMap?.slice).toBe(SLICE);
    expect((await boardChanges(request, MAP)).length, 'no write for a drag that ended where it started').toBe(changes);
    expectWithinBudget({ 'story map close, slice line dragged across ten slots': times });
  });

  test('dragging a card down a column and back, twice: twelve slots crossed', async ({ page, request }) => {
    test.setTimeout(180_000);
    const at = await open(page);
    await zoomTo(page, 'Close', 1, at.close);
    await expectMounted(page);
    // The first story below the slice line in the second column, at the top of the view. Three slots down is as far as
    // it goes in the 720 px pane: further and the pointer nears the pane's edge, where React Flow pans the view under it.
    await centreOn(page, { x: at.close.x, y: at.close.y + 4.5 * SLOT_PITCH });
    const card = cardNode(page, MAP, itemId(1, SLICE));
    await expect(card, 'the dragged story').toBeVisible();
    const box = (await card.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const reach = CARD_DRAG_SLOTS * SLOT_PITCH * (await viewport(page)).zoom;
    const steps = 24;
    const outline = page.getByTestId('story-slot-target');
    const changes = (await boardChanges(request, MAP)).length;
    await page.mouse.move(x, y);
    await page.mouse.down();
    let times: number[];
    try {
      // Down three slots and back to its own, twice, the button held all the way: each slot crossed moves the outline.
      times = await frameTimes(page, async () => {
        for (let pass = 0; pass < CARD_DRAG_PASSES; pass++)
          for (let i = 1; i <= steps; i++) {
            await page.mouse.move(x, y + (reach * (i <= steps / 2 ? i : steps - i)) / (steps / 2));
            await nextFrame(page);
            if (pass === 0 && i === steps / 2) {
              // The outline reads the card as of the drag event before (as built): two more events settle it.
              await page.mouse.move(x, y + reach + 0.5);
              await page.mouse.move(x, y + reach);
              await expect
                .poll(async () => Math.abs((await outline.boundingBox({ timeout: 1000 }))!.y - box.y - reach))
                .toBeLessThan(5);
            }
          }
      });
    } finally {
      await page.mouse.up();
    }
    // Let go on its own slot: it snaps back and the board saw no write (so a rerun finds the same story map).
    await expect(outline).toHaveCount(0);
    await page.waitForTimeout(300);
    expect((await boardChanges(request, MAP)).length, 'no write for a drop on its own slot').toBe(changes);
    expectWithinBudget({ 'story map close, card dragged across twelve slots': times });
  });
});

const toggleDone = (request: APIRequestContext, cardId: string) =>
  command(
    request,
    MAIN,
    { type: 'card.toggleDone', cardId },
    { kind: 'agent', agentId: 'perf-bot', initiative: 'self' },
  );
