// Areas on a canvas: tinted regions that group boards, move them as one and keep their titles readable at any zoom.
// Each test seeds its own canvas; the pages act as the org admin.

import { AREA_PADDING, AREA_TITLE_H, type Area } from '../src/shared/areas';
import type { CanvasChangeEntry } from '../src/shared/canvas';
import {
  boardFrameSize,
  CARD_H,
  CARD_W,
  DEFAULT_HEADER_WIDTH,
  DEFAULT_LANE_H,
  FRAME_MARGIN,
  FRAME_TITLE_H,
} from '../src/shared/layout';
import type { Command } from '../src/shared/types';
import { storageStateFor } from './auth';
import { type APIRequestContext, type Browser, expect, type Locator, type Page, test } from './fixtures';
import {
  API,
  admin,
  area,
  areaTitle,
  bot,
  cameraSettled,
  canvasChanges,
  canvasCommand,
  canvasToScreen,
  cardNode,
  command,
  frame,
  getBoard,
  getCanvas,
  screenToCanvas,
  seedArea,
  seedCanvas,
  stillFor,
  uniqueBoardId,
  viewport,
} from './helpers';

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

/** A canvas `<id>` with boards `<id>-a`, `<id>-b`, … in a row, each with an in-progress card `c1` in its first lane. */
async function boards(request: APIRequestContext, prefix: string, count: number) {
  const canvasId = uniqueBoardId(prefix);
  const ids = ['a', 'b', 'c', 'd'].slice(0, count).map((s) => `${canvasId}-${s}`);
  await seedCanvas(request, canvasId, ids);
  for (const id of ids) {
    await command(request, id, {
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-1', title: `c1 on ${id}`, statusId: 'in-progress', x: 40, y: 40 },
    });
  }
  return { canvasId, ids };
}

/** A board's frame size as the server checks it (no lane closed). */
async function frameSize(request: APIRequestContext, boardId: string) {
  return boardFrameSize(await getBoard(request, boardId), new Set());
}

const placeBoard = (request: APIRequestContext, canvasId: string, boardId: string, x: number, y: number) =>
  canvasCommand(request, canvasId, { type: 'canvas.placeBoard', boardId, x, y });

async function boxOf(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
}
const pane = (page: Page) => boxOf(page.locator('.react-flow'));
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 1 &&
  inner.y >= outer.y - 1 &&
  inner.x + inner.width <= outer.x + outer.width + 1 &&
  inner.y + inner.height <= outer.y + outer.height + 1;
const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;

/** Opens the canvas, fitted to everything on it, as the org admin. */
async function open(page: Page, canvasId: string) {
  await page.goto(`/?canvas=${canvasId}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
  await cameraSettled(page);
}

/** A second person's page (the org admin again, in a browser context of its own) on the same canvas. */
async function secondPage(browser: Browser, canvasId: string) {
  const context = await browser.newContext({ storageState: storageStateFor('admin') });
  const page = await context.newPage();
  await open(page, canvasId);
  return { context, page };
}

/**
 * Pans (wheel, never a write) until canvas point `at` is drawn at screen point `to`, within 2 px, and the camera is
 * still.
 */
async function panTo(page: Page, at: Point, to: Point) {
  const p = await pane(page);
  for (let i = 0; i < 12; i++) {
    const now = await canvasToScreen(page, at);
    const dx = now.x - to.x;
    const dy = now.y - to.y;
    if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) return;
    await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
    await page.mouse.wheel(dx, dy);
    await cameraSettled(page);
  }
  throw new Error(`could not pan ${JSON.stringify(at)} to ${JSON.stringify(to)}`);
}

/** Zooms to a preset level (keeping the centre) and waits for the camera. */
async function zoomTo(page: Page, level: 'far' | 'mid') {
  await page.keyboard.press(level === 'far' ? 'Shift+Digit1' : 'Shift+Digit2');
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(level === 'far' ? 0.2 : 0.5, 3);
  await cameraSettled(page);
}

/**
 * A point that a press really lands on (the toolbar or a neighbour may cover parts of it), well inside the pane: React
 * Flow pans the canvas along when a node is dragged near the pane's edge.
 */
async function pointOn(target: Locator, cls: string, what: string, from: 'middle' | 'left' = 'middle'): Promise<Point> {
  const point = await target.evaluate(
    (el, [cls, from]) => {
      const pane = document.querySelector('.react-flow')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const y = Math.round(r.top + r.height / 2);
      if (y < pane.top + 60 || y > pane.bottom - 60) return null;
      const left = Math.max(r.left + 10, pane.left + 80);
      const right = Math.min(r.right - 10, pane.right - 80);
      // Not on a control in it (a frame's owner chip): a press there never drags.
      const hits = (x: number) => {
        const at = document.elementFromPoint(x, y);
        return at?.closest(`.${cls}`) === el && !at.closest('.nodrag');
      };
      if (from === 'left') {
        for (let x = Math.ceil(left); x <= right; x += 10) if (hits(x)) return { x, y };
        return null;
      }
      const mid = Math.round((left + right) / 2);
      for (let x = mid, i = 0; x >= left && x <= right; i++, x += (i % 2 ? 1 : -1) * i * 10) {
        if (hits(x)) return { x, y };
      }
      return null;
    },
    [cls, from] as const,
  );
  if (!point) throw new Error(`${what} can't be reached`);
  return point;
}
const bandPoint = (page: Page, areaId: string) =>
  pointOn(areaTitle(page, areaId), 'area-title', `the band of ${areaId}`);
/** Near the left end of a frame's title bar: what is left of it stays on screen wherever the frame is dragged. */
const titleBarPoint = (page: Page, boardId: string) =>
  pointOn(
    frame(page, boardId).locator('.board-frame-title'),
    'board-frame-title',
    `the title bar of ${boardId}`,
    'left',
  );

/** Presses at `from` and starts a drag: React Flow takes a drag's start from the move that crosses its threshold. */
async function pressAndStart(page: Page, from: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 2);
}
/** Moves a started drag so the pressed point is at `to` (exactly, given `pressAndStart`). */
const dragOn = (page: Page, to: Point, steps = 12) => page.mouse.move(to.x, to.y + 2, { steps });

/** Drags from `from` to `to`: the dragged node moves by exactly `to - from`. `during` runs before letting go. */
async function drag(page: Page, from: Point, to: Point, during?: () => Promise<void>) {
  await pressAndStart(page, from);
  await dragOn(page, to);
  if (during) await during();
  await page.mouse.up();
}

/**
 * Drags a board by its title bar so its frame's top-left corner lands on canvas point `to`, as near as whole screen
 * pixels allow. Returns where the corner was let go, on the canvas.
 */
async function dragFrameTo(page: Page, boardId: string, to: Point, during?: () => Promise<void>): Promise<Point> {
  const from = await titleBarPoint(page, boardId);
  const grab = await screenToCanvas(page, from);
  const topLeft = await screenToCanvas(page, await boxOf(frame(page, boardId)));
  const exact = await canvasToScreen(page, { x: to.x + grab.x - topLeft.x, y: to.y + grab.y - topLeft.y });
  const end = { x: Math.round(exact.x), y: Math.round(exact.y) };
  const p = await pane(page);
  // React Flow pans along when a dragged node nears the pane's edge, which would move the drop.
  expect(
    inside({ ...end, width: 0, height: 0 }, { x: p.x + 60, y: p.y + 60, width: p.width - 120, height: p.height - 120 }),
    'the drop point is well inside the pane',
  ).toBe(true);
  await drag(page, from, end, during);
  const zoom = (await viewport(page)).zoom;
  return { x: topLeft.x + (end.x - from.x) / zoom, y: topLeft.y + (end.y - from.y) / zoom };
}

const rectOf = (a: Pick<Area, 'x' | 'y' | 'width' | 'height'>) => ({
  x: a.x,
  y: a.y,
  width: a.width,
  height: a.height,
});
const areaOf = async (request: APIRequestContext, canvasId: string, areaId: string) =>
  (await getCanvas(request, canvasId)).areas.find((a) => a.id === areaId);
const commandsSince = async (request: APIRequestContext, canvasId: string, seq: number) =>
  (await canvasChanges(request, canvasId)).filter((c) => c.seq > seq);
const lastSeq = async (request: APIRequestContext, canvasId: string) =>
  (await canvasChanges(request, canvasId)).at(-1)?.seq ?? 0;
const notice = (page: Page) => page.locator('.canvas-toast');

/** Where a card's node is drawn relative to its board's frame, in canvas px. */
async function cardInFrame(page: Page, boardId: string, cardId: string) {
  const [card, f, vp] = [
    await boxOf(cardNode(page, boardId, cardId)),
    await boxOf(frame(page, boardId)),
    await viewport(page),
  ];
  return { x: (card.x - f.x) / vp.zoom, y: (card.y - f.y) / vp.zoom };
}

test('an organisation admin creates an area, edits its title and description', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-create', 2);
  await open(page, canvasId);
  await expect(frame(page, ids[0]!)).toBeAttached();
  const before = await lastSeq(request, canvasId);

  await page.getByTestId('add-area').click();
  const editor = page.getByTestId('area-editor');
  await expect(editor).toBeVisible();
  const titleField = page.getByLabel('Area title');
  await expect(titleField).toBeFocused();
  // The title is selected: typing replaces it.
  expect(await titleField.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([
    0,
    'New area'.length,
  ]);
  const added = page.locator('[data-testid^="area-title-"]');
  await expect(added).toHaveText('New area');
  await cameraSettled(page);
  const areaNode = page.locator('.react-flow__node-area .area');
  expect(inside(await boxOf(areaNode.locator('.area-title')), await pane(page)), 'the new area is in view').toBe(true);

  await page.keyboard.type('Payments domain');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Area description')).toBeFocused();
  await page.keyboard.type('Everything that moves money');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();

  await expect
    .poll(async () => (await getCanvas(request, canvasId)).areas.map((a) => [a.title, a.description]))
    .toEqual([['Payments domain', 'Everything that moves money']]);
  await expect(added).toHaveText('Payments domain');
  const log = await commandsSince(request, canvasId, before);
  expect(log.map((c) => c.command.type)).toEqual(['area.add', 'area.update', 'area.update']);
  for (const c of log) expect(c.actor).toEqual(admin);
  expect(log[1]!.command).toMatchObject({ patch: { title: 'Payments domain' } });
  expect(log[2]!.command).toMatchObject({ patch: { description: 'Everything that moves money' } });
});

test('the editor sets an icon, a logo and a tint, and refuses SVG', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-look', 1);
  await seedArea(request, canvasId, { id: 'look', title: 'Look' }, [ids[0]!]);
  await open(page, canvasId);
  const band = areaTitle(page, 'look');
  await expect(band).toBeVisible();
  const at = await bandPoint(page, 'look');
  await page.mouse.click(at.x, at.y);
  const editor = page.getByTestId('area-editor');
  await expect(editor).toBeVisible();

  await editor.getByRole('button', { name: 'Icon Rocket' }).click();
  await expect(band.locator('svg[data-icon="Rocket"]')).toBeVisible();
  await editor.getByLabel('Upload logo').setInputFiles('e2e/fixtures/logo.png');
  await expect(band.locator('img')).toBeVisible();
  await expect(band.locator('svg[data-icon]')).toHaveCount(0);
  await editor.getByRole('button', { name: 'Teal' }).click();
  await expect(area(page, 'look')).toHaveClass(/tint-teal/);
  await expect.poll(async () => (await areaOf(request, canvasId, 'look'))?.color).toBe('teal');
  const stored = (await areaOf(request, canvasId, 'look'))!;
  expect(stored.icon).toBeUndefined();
  expect(stored.image).toMatch(/^data:image\/(webp|png);base64,/);

  const logged = await lastSeq(request, canvasId);
  await editor.getByLabel('Upload logo').setInputFiles('e2e/fixtures/logo.svg');
  await expect(editor.getByRole('status')).toHaveText('Use a PNG, JPEG or WebP image.');
  await stillFor(() => lastSeq(request, canvasId), logged, 'no change was logged');
  await expect(band.locator('img')).toBeVisible();
});

test('dragging a board into an area puts it there and the area grows', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-into', 2);
  const [a, b] = ids as [string, string];
  const size = await frameSize(request, a);
  // B goes below first, so there is room right of A for the area to reach into.
  await placeBoard(request, canvasId, b, 0, 1400);
  const seeded = await seedArea(request, canvasId, { id: 'in', title: 'Into', width: size.width + 600 }, [a]);
  const oldB = (await getCanvas(request, canvasId)).placements[b]!;
  await open(page, canvasId);
  await cameraSettled(page);
  const before = await lastSeq(request, canvasId);

  // B's top-left corner just inside the area's right edge, so most of B sticks out.
  const to = { x: seeded.x + seeded.width - 150, y: seeded.y + AREA_TITLE_H + AREA_PADDING };
  const dropped = await dragFrameTo(page, b, to, async () => {
    await expect(area(page, 'in')).toHaveClass(/drop-target/);
  });
  await expect(area(page, 'in')).not.toHaveClass(/drop-target/);
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[b]?.areaId).toBe('in');
  const doc = await getCanvas(request, canvasId);
  const placed = doc.placements[b]!;
  expect(
    near(placed.x, dropped.x, 1) && near(placed.y, dropped.y, 1),
    `B is where it was dropped: ${JSON.stringify(placed)}`,
  ).toBe(true);
  const grown = doc.areas.find((x) => x.id === 'in')!;
  const sizeB = await frameSize(request, b);
  expect(grown.x).toBeLessThanOrEqual(placed.x - AREA_PADDING);
  expect(grown.y).toBeLessThanOrEqual(placed.y - AREA_TITLE_H - AREA_PADDING);
  expect(grown.x + grown.width).toBe(placed.x + sizeB.width + AREA_PADDING);
  expect(grown.y + grown.height).toBeGreaterThanOrEqual(placed.y + sizeB.height + AREA_PADDING);
  const log = await commandsSince(request, canvasId, before);
  expect(log.map((c) => c.command.type)).toEqual(['canvas.placeBoard']);
  expect(log[0]!.command).toMatchObject({ boardId: b, areaId: 'in' });
  // The area is drawn grown, round B.
  await expect
    .poll(async () => inside(await boxOf(frame(page, b)), await boxOf(area(page, 'in'))), { message: 'B drawn inside' })
    .toBe(true);

  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await commandsSince(request, canvasId, before)).length).toBe(2);
  const undone = await getCanvas(request, canvasId);
  expect(undone.placements[b]).toEqual(oldB);
  expect(rectOf(undone.areas.find((x) => x.id === 'in')!)).toEqual(rectOf(seeded));
});

test('dragging a board out of an area takes it out, and the area keeps its size', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-out', 2);
  const [a, b] = ids as [string, string];
  const seeded = await seedArea(request, canvasId, { id: 'out', title: 'Out' }, [a, b]);
  expect((await getCanvas(request, canvasId)).placements[b]?.areaId).toBe('out');
  await open(page, canvasId);
  const before = await lastSeq(request, canvasId);

  const to = { x: seeded.x + seeded.width - 600, y: seeded.y + seeded.height + 200 };
  const dropped = await dragFrameTo(page, b, to, async () => {
    await expect(area(page, 'out')).not.toHaveClass(/drop-target/);
  });
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[b]?.areaId).toBeNull();
  const doc = await getCanvas(request, canvasId);
  expect(near(doc.placements[b]!.x, dropped.x, 1) && near(doc.placements[b]!.y, dropped.y, 1)).toBe(true);
  expect(rectOf(doc.areas[0]!)).toEqual(rectOf(seeded));
  expect(doc.placements[a]?.areaId).toBe('out');
  const log = await commandsSince(request, canvasId, before);
  expect(log.map((c) => c.command)).toEqual([
    expect.objectContaining({ type: 'canvas.placeBoard', boardId: b, areaId: null }),
  ]);
  // Drawn outside the area, which keeps its size on screen too.
  const [fb, ab] = [await boxOf(frame(page, b)), await boxOf(area(page, 'out'))];
  expect(fb.y).toBeGreaterThan(ab.y + ab.height);
});

test('a loose board dropped over an area with its top-left corner outside snaps back', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-half', 2);
  const [a, b] = ids as [string, string];
  const seeded = await seedArea(request, canvasId, { id: 'half', title: 'Half' }, [a]);
  const sizeB = await frameSize(request, b);
  await open(page, canvasId);
  const back = await boxOf(frame(page, b));
  const logged = await lastSeq(request, canvasId);

  // Above the area: B's bottom edge reaches into the area's title band, its top-left corner is outside, and it
  // meets no board.
  const to = { x: seeded.x + 100, y: seeded.y + 40 - sizeB.height };
  await dragFrameTo(page, b, to, async () => {
    await expect(area(page, 'half')).not.toHaveClass(/drop-target/);
  });
  await expect(notice(page)).toHaveText('Drop a board inside an area or clear of it');
  await expect.poll(async () => boxOf(frame(page, b))).toEqual(back);
  await stillFor(() => lastSeq(request, canvasId), logged, 'no change was logged');
  expect((await getCanvas(request, canvasId)).placements[b]?.areaId).toBeNull();
});

test('moving an area moves its boards in one change, and ⌘Z puts them back', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-move', 3);
  const [a, b, c] = ids as [string, string, string];
  const seeded = await seedArea(request, canvasId, { id: 'mv', title: 'Mover' }, [a, b]);
  const placed = (await getCanvas(request, canvasId)).placements;
  await open(page, canvasId);
  const vp = await viewport(page);
  const frames0 = await Promise.all(ids.map((id) => boxOf(frame(page, id))));
  const before = await lastSeq(request, canvasId);

  // 300 canvas px, in whole screen pixels.
  const from = await bandPoint(page, 'mv');
  const dx = Math.round(300 * vp.zoom);
  await drag(page, from, { x: from.x + dx, y: from.y });
  await expect.poll(async () => (await commandsSince(request, canvasId, before)).length).toBe(1);
  const [moved] = await commandsSince(request, canvasId, before);
  expect(moved!.command).toMatchObject({ type: 'area.move', areaId: 'mv', y: seeded.y });
  expect(moved!.actor).toEqual(admin);
  const d = (moved!.command as { x: number }).x - seeded.x;
  expect(Math.abs(d - dx / vp.zoom), `moved ${d} for ${dx} screen px`).toBeLessThanOrEqual(1);
  const doc = await getCanvas(request, canvasId);
  expect(doc.placements[a]).toEqual({ ...placed[a], x: placed[a]!.x + d });
  expect(doc.placements[b]).toEqual({ ...placed[b], x: placed[b]!.x + d });
  expect(doc.placements[c]).toEqual(placed[c]);
  const frames1 = await Promise.all(ids.map((id) => boxOf(frame(page, id))));
  expect(Math.abs(frames1[0]!.x - frames0[0]!.x - 300 * vp.zoom)).toBeLessThanOrEqual(1);
  expect(Math.abs(frames1[1]!.x - frames0[1]!.x - 300 * vp.zoom)).toBeLessThanOrEqual(1);
  expect(frames1[2]).toEqual(frames0[2]);

  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await commandsSince(request, canvasId, before)).length).toBe(2);
  const undone = await getCanvas(request, canvasId);
  expect(undone.placements).toEqual(placed);
  expect(rectOf(undone.areas[0]!)).toEqual(rectOf(seeded));
  await expect.poll(async () => (await boxOf(frame(page, a))).x).toBeCloseTo(frames0[0]!.x, 0);
});

test("the board's actions ride along while its frame or its area is dragged", async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-deco', 1);
  const a = ids[0]!;
  await seedArea(request, canvasId, { id: 'deco', title: 'Deco' }, [a]);
  await open(page, canvasId);
  await cameraSettled(page);
  const decorator = page.getByTestId('board-decorator');
  await expect(decorator).toHaveAttribute('data-board', a);
  await expect(decorator).toBeVisible();
  /** The bar sits on the frame's top-left corner: its left on the frame's left, its bottom on the frame's top. */
  const onFrame = async () => {
    const [bar, f] = [await boxOf(decorator), await boxOf(frame(page, a))];
    return Math.abs(bar.x - f.x) <= 1 && Math.abs(bar.y + bar.height - f.y) <= 1;
  };
  expect(await onFrame(), 'the bar starts on the frame').toBe(true);

  const during = (what: string) => async () => {
    await expect.poll(onFrame, { message: `the bar follows the ${what} mid-drag` }).toBe(true);
  };
  const title = await titleBarPoint(page, a);
  await drag(page, title, { x: title.x + 80, y: title.y + 60 }, during('frame'));
  const band = await bandPoint(page, 'deco');
  await drag(page, band, { x: band.x + 90, y: band.y + 50 }, during('area'));
  await expect.poll(onFrame, { message: 'the bar is on the frame after the drops' }).toBe(true);
});

test("the board's actions slide along its frame, and never past it, as the frame runs off the pane", async ({
  page,
  request,
}) => {
  const { canvasId, ids } = await boards(request, 'ar-deco-pan', 1);
  const a = ids[0]!;
  await open(page, canvasId);
  await cameraSettled(page);
  const decorator = page.getByTestId('board-decorator');
  await expect(decorator).toBeVisible();
  const p = await pane(page);
  await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
  /** Pans the canvas left until the frame's right edge is `reach` px into the pane. */
  const panUntil = async (reach: number) => {
    for (let i = 0; i < 200; i++) {
      const f = await boxOf(frame(page, a));
      const over = f.x + f.width - (p.x + reach);
      if (over <= 0) return;
      await page.mouse.wheel(Math.min(over, 100), 0);
    }
  };
  // The frame's left edge off the pane, much of it still on: the bar waits at the pane's edge, on the frame.
  const bar0 = await boxOf(decorator);
  await panUntil(bar0.width + 200);
  await expect.poll(async () => (await boxOf(decorator)).x - p.x).toBeLessThan(20);
  // Less of the frame on the pane than the bar is wide: the bar leaves with the frame, its right on the frame's right.
  await panUntil(bar0.width / 2);
  await expect
    .poll(async () => {
      const [bar, f] = [await boxOf(decorator), await boxOf(frame(page, a))];
      return Math.round(bar.x + bar.width - (f.x + f.width));
    })
    .toBeLessThanOrEqual(1);
});

test('an area drag at Far moves its boards, and the Far drawing follows the drag', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-far', 2);
  const [a, b] = ids as [string, string];
  // B out of the way below, so the area has room to move right.
  await placeBoard(request, canvasId, b, 0, 1400);
  await seedArea(request, canvasId, { id: 'far', title: 'Far away' }, [a]);
  const placed = (await getCanvas(request, canvasId)).placements[a]!;
  const board = await getBoard(request, a);
  const tileColour = board.statuses.find((s) => s.id === 'in-progress')!.color;
  await open(page, canvasId);
  await zoomTo(page, 'far');
  const area0 = await boxOf(area(page, 'far'));
  const p = await pane(page);
  await panTo(page, await screenToCanvas(page, area0), { x: p.x + 120, y: p.y + 160 });
  await expect(page.getByTestId('far-canvas')).toBeVisible();
  // The tile of c1 at Far: its centre, from the board's origin.
  const tile = {
    x: placed.x + FRAME_MARGIN + DEFAULT_HEADER_WIDTH + 40 + CARD_W / 2,
    y: placed.y + FRAME_TITLE_H + 40 + CARD_H / 2,
  };
  const before = await lastSeq(request, canvasId);
  const at0 = await canvasToScreen(page, tile);
  await expect.poll(() => farPixel(page, at0)).toBe(tileColour.toLowerCase());

  const from = await bandPoint(page, 'far');
  const zoom = (await viewport(page)).zoom;
  await drag(page, from, { x: from.x + 400 * zoom, y: from.y }, async () => {
    // Still held: the frame, and the Far drawing of its cards, are already where the area is being dragged.
    const at1 = { x: at0.x + 400 * zoom, y: at0.y };
    await expect
      .poll(() => farPixel(page, at1), { message: 'the tile follows the drag' })
      .toBe(tileColour.toLowerCase());
    expect(await farPixel(page, at0), 'the old place is empty').not.toBe(tileColour.toLowerCase());
  });
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[a]?.x).toBe(placed.x + 400);
  expect((await commandsSince(request, canvasId, before)).map((c) => c.command.type)).toEqual(['area.move']);
  await expect.poll(() => farPixel(page, { x: at0.x + 400 * zoom, y: at0.y })).toBe(tileColour.toLowerCase());
});

/** The Far canvas's colour at a screen point, as `#rrggbb`. */
async function farPixel(page: Page, at: Point) {
  return page.getByTestId('far-canvas').evaluate((el: HTMLCanvasElement, p) => {
    const r = el.getBoundingClientRect();
    const dpr = el.width / r.width;
    const [red, green, blue] = el
      .getContext('2d')!
      .getImageData(Math.round((p.x - r.left) * dpr), Math.round((p.y - r.top) * dpr), 1, 1).data;
    return `#${[red, green, blue].map((v) => (v ?? 0).toString(16).padStart(2, '0')).join('')}`;
  }, at);
}

test('a move between areas is one step: ⌘Z puts it back, ⇧⌘Z does it again', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-between', 2);
  const [a, b] = ids as [string, string];
  const size = await frameSize(request, a);
  await placeBoard(request, canvasId, b, 0, 1400);
  const left = await seedArea(request, canvasId, { id: 'y', title: 'Lower' }, [b]);
  const right = await seedArea(request, canvasId, { id: 'x', title: 'Upper', width: size.width + 600 }, [a]);
  const oldB = (await getCanvas(request, canvasId)).placements[b]!;
  await open(page, canvasId);
  const before = await lastSeq(request, canvasId);

  const to = { x: right.x + right.width - 150, y: right.y + AREA_TITLE_H + AREA_PADDING };
  await dragFrameTo(page, b, to);
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[b]?.areaId).toBe('x');
  const moved = await getCanvas(request, canvasId);
  const grown = rectOf(moved.areas.find((x) => x.id === 'x')!);
  expect(grown.width).toBeGreaterThan(right.width);
  expect(rectOf(moved.areas.find((x) => x.id === 'y')!), 'the area left keeps its size').toEqual(rectOf(left));

  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[b]).toEqual(oldB);
  const undone = await getCanvas(request, canvasId);
  expect(rectOf(undone.areas.find((x) => x.id === 'x')!)).toEqual(rectOf(right));
  expect(rectOf(undone.areas.find((x) => x.id === 'y')!)).toEqual(rectOf(left));
  await expect
    .poll(async () => inside(await boxOf(frame(page, b)), await boxOf(area(page, 'y'))), {
      message: 'B drawn in Lower',
    })
    .toBe(true);

  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[b]).toEqual(moved.placements[b]);
  const redone = await getCanvas(request, canvasId);
  expect(rectOf(redone.areas.find((x) => x.id === 'x')!)).toEqual(grown);
  expect(rectOf(redone.areas.find((x) => x.id === 'y')!)).toEqual(rectOf(left));
  expect((await commandsSince(request, canvasId, before)).map((c) => c.command.type)).toEqual([
    'canvas.placeBoard',
    'canvas.placeBoard',
    'canvas.placeBoard',
  ]);
  await expect
    .poll(async () => inside(await boxOf(frame(page, b)), await boxOf(area(page, 'x'))), {
      message: 'B drawn in Upper',
    })
    .toBe(true);
});

/**
 * Review Focus 1 set-up: board A in an area, board B out of the way below, both pages at Mid with the area's top-left
 * corner near the pane's top-left, so the area can move 400 px right on screen.
 */
async function focusOne(request: APIRequestContext, browser: Browser, page: Page, prefix: string) {
  const { canvasId, ids } = await boards(request, prefix, 2);
  const [a, b] = ids as [string, string];
  await placeBoard(request, canvasId, b, 0, 1400);
  const seeded = await seedArea(request, canvasId, { id: 'rf', title: 'Review focus' }, [a]);
  await open(page, canvasId);
  const second = await secondPage(browser, canvasId);
  for (const p of [page, second.page]) {
    await zoomTo(p, 'mid');
    const box = await pane(p);
    await panTo(p, { x: seeded.x, y: seeded.y }, { x: box.x + 40, y: box.y + 110 });
    await expect(cardNode(p, a, 'c1')).toBeVisible();
  }
  return { canvasId, a, seeded, page2: second.page, context2: second.context };
}

test('an area moved during a card drag: both land, the card where it was dropped on its board', async ({
  page,
  browser,
  request,
}) => {
  const { canvasId, a, seeded, page2, context2 } = await focusOne(request, browser, page, 'ar-rf1');
  const placed = (await getCanvas(request, canvasId)).placements[a]!;
  const version = (await getBoard(request, a)).version;
  const before = await lastSeq(request, canvasId);

  // Page 2 picks up c1 and moves it 40 px: the drag has started.
  const card0 = await boxOf(cardNode(page2, a, 'c1').locator('.card'));
  const press = { x: card0.x + card0.width / 2, y: card0.y + card0.height / 2 };
  await pressAndStart(page2, press);
  await dragOn(page2, { x: press.x + 40, y: press.y }, 4);
  const held = { x: press.x + 40, y: press.y + 2 };
  await expect
    .poll(async () => (await boxOf(cardNode(page2, a, 'c1'))).x, { message: 'the card follows the pointer' })
    .toBeGreaterThan(card0.x + 30);
  const dragged = await boxOf(cardNode(page2, a, 'c1'));
  const grab = { x: held.x - dragged.x, y: held.y - dragged.y };
  const frame0 = await boxOf(frame(page2, a));

  // Page 1 moves the area 400 px right and lets go.
  const zoom1 = (await viewport(page)).zoom;
  const from = await bandPoint(page, 'rf');
  await drag(page, from, { x: from.x + 400 * zoom1, y: from.y });
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[a]?.x).toBe(placed.x + 400);
  const zoom2 = (await viewport(page2)).zoom;
  await expect
    .poll(async () => (await boxOf(frame(page2, a))).x - frame0.x, { message: "page 2 draws A's move" })
    .toBeCloseTo(400 * zoom2, 0);

  // Page 2 lets go over the middle of A's lane 2, as drawn now.
  const lane = await boxOf(frame(page2, a).getByTestId('lane-lane-2'));
  const release = { x: lane.x + lane.width / 2, y: lane.y + lane.height / 2 };
  await page2.mouse.move(release.x, release.y, { steps: 8 });
  const frameNow = await boxOf(frame(page2, a));
  await page2.mouse.up();

  await expect.poll(async () => (await getBoard(request, a)).version).toBe(version + 1);
  const card = (await getBoard(request, a)).cards.find((c) => c.id === 'c1')!;
  expect(card.laneId).toBe('lane-2');
  // The board point under the pointer at release, less the grab offset, minus the lane header and lane 2's top.
  const laneTop = DEFAULT_LANE_H;
  const expected = {
    x: (release.x - grab.x - frameNow.x) / zoom2 - FRAME_MARGIN - DEFAULT_HEADER_WIDTH,
    y: (release.y - grab.y - frameNow.y) / zoom2 - FRAME_TITLE_H - laneTop,
  };
  expect(
    near(card.x, expected.x, 2) && near(card.y, expected.y, 2),
    `${JSON.stringify(card)} vs ${JSON.stringify(expected)}`,
  ).toBe(true);

  const doc = await getCanvas(request, canvasId);
  expect(doc.placements[a]).toEqual({ ...placed, x: placed.x + 400 });
  expect(doc.areas[0]!.x).toBe(seeded.x + 400);
  expect((await commandsSince(request, canvasId, before)).map((c) => c.command.type)).toEqual(['area.move']);
  for (const p of [page, page2]) {
    await expect(notice(p)).toHaveCount(0);
    await expect(p.getByRole('alert')).toHaveCount(0);
  }
  // Page 1 draws c1 where page 2 does, relative to frame A.
  const onBoard = { x: FRAME_MARGIN + DEFAULT_HEADER_WIDTH + card.x, y: FRAME_TITLE_H + laneTop + card.y };
  for (const p of [page2, page]) {
    await expect
      .poll(
        async () => {
          const at = await cardInFrame(p, a, 'c1');
          return near(at.x, onBoard.x, 2) && near(at.y, onBoard.y, 2);
        },
        { message: 'c1 drawn where it was dropped on A' },
      )
      .toBe(true);
  }
  await context2.close();
});

test('a card moved by someone else while I move the area stays on its board', async ({ page, browser, request }) => {
  const { canvasId, a, seeded, page2, context2 } = await focusOne(request, browser, page, 'ar-rf2');
  const placed = (await getCanvas(request, canvasId)).placements[a]!;
  const version = (await getBoard(request, a)).version;
  const before = await lastSeq(request, canvasId);

  // Page 1 takes the area by its band and starts moving it.
  const zoom1 = (await viewport(page)).zoom;
  const from = await bandPoint(page, 'rf');
  await pressAndStart(page, from);
  await dragOn(page, { x: from.x + 150 * zoom1, y: from.y }, 6);

  // Meanwhile page 2 drags c1 to lane 2 and drops it: one board change.
  const card0 = await boxOf(cardNode(page2, a, 'c1').locator('.card'));
  const press = { x: card0.x + card0.width / 2, y: card0.y + card0.height / 2 };
  const lane = await boxOf(frame(page2, a).getByTestId('lane-lane-2'));
  await drag(page2, press, { x: lane.x + lane.width / 2, y: lane.y + lane.height / 2 });
  await expect.poll(async () => (await getBoard(request, a)).version).toBe(version + 1);
  const card = (await getBoard(request, a)).cards.find((c) => c.id === 'c1')!;
  expect(card.laneId).toBe('lane-2');

  // Page 1 lets go, 400 px right of where it took the band.
  await dragOn(page, { x: from.x + 400 * zoom1, y: from.y }, 6);
  await page.mouse.up();
  await expect.poll(async () => (await getCanvas(request, canvasId)).placements[a]?.x).toBe(placed.x + 400);
  expect((await commandsSince(request, canvasId, before)).map((c) => c.command)).toEqual([
    { type: 'area.move', areaId: 'rf', x: seeded.x + 400, y: seeded.y },
  ]);
  // The drop is one board change (a batch holding the card's move), logged after the area was taken.
  const boardLog = (await (await request.get(`${API}/api/boards/${a}/changes`)).json()) as {
    command: Command;
  }[];
  const drop = boardLog.at(-1)!.command;
  const moves = drop.type === 'batch' ? drop.commands : [drop];
  expect(moves).toContainEqual(expect.objectContaining({ type: 'card.move', cardId: 'c1', laneId: 'lane-2' }));
  expect((await getBoard(request, a)).cards.find((c) => c.id === 'c1')).toEqual(card);

  // On both pages c1 is in lane 2 inside frame A, at the same offset from the frame's top-left.
  const onBoard = { x: FRAME_MARGIN + DEFAULT_HEADER_WIDTH + card.x, y: FRAME_TITLE_H + DEFAULT_LANE_H + card.y };
  for (const p of [page, page2]) {
    await expect
      .poll(
        async () => {
          const at = await cardInFrame(p, a, 'c1');
          return near(at.x, onBoard.x, 2) && near(at.y, onBoard.y, 2);
        },
        { message: 'c1 drawn in lane 2 of A' },
      )
      .toBe(true);
    const [c, l] = [await boxOf(cardNode(p, a, 'c1')), await boxOf(frame(p, a).getByTestId('lane-lane-2'))];
    expect(inside(c, l), 'c1 inside lane 2').toBe(true);
    await expect(notice(p)).toHaveCount(0);
  }
  await context2.close();
});

test('the area title is readable with the whole canvas in view', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-title', 4);
  await seedArea(request, canvasId, { id: 'big', title: 'Platform teams' }, ids.slice(0, 3));
  await open(page, canvasId);
  await page.keyboard.press('Shift+Digit0');
  await cameraSettled(page);
  const title = page.getByTestId('area-title-big');
  const readable = async () => {
    const box = await boxOf(title);
    expect(box.height, 'at least 14 px high').toBeGreaterThanOrEqual(14);
    expect(inside(box, await pane(page)), 'inside the pane').toBe(true);
    return box;
  };
  await readable();
  await expect(title).toHaveText('Platform teams');

  // Out to the lowest zoom with the zoom control: still readable, and it rises above the area.
  const zoomOut = page.locator('.react-flow__controls-zoomout');
  for (let i = 0; i < 20 && (await viewport(page)).zoom > 0.05 + 1e-6; i++) {
    if (await zoomOut.isDisabled()) break;
    await zoomOut.click();
    await cameraSettled(page);
  }
  expect((await viewport(page)).zoom).toBeCloseTo(0.05, 3);
  await cameraSettled(page);
  // At the lowest zoom the area level shows: the area's tile replaces the area and carries its title above it.
  await expect(area(page, 'big')).toBeHidden();
  const tileTitle = page.getByTestId('rollup-area-title-big');
  await expect(tileTitle).toHaveText('Platform teams');
  const box = await boxOf(tileTitle);
  expect(box.height, 'at least 14 px high').toBeGreaterThanOrEqual(14);
  expect(inside(box, await pane(page)), 'inside the pane').toBe(true);
  const tileBox = await boxOf(page.getByTestId('rollup-tile-big'));
  expect(box.y + box.height, 'the title stands on its tile').toBeLessThanOrEqual(tileBox.y + 1);
});

test('deleting an area leaves its boards where they are, and ⌘Z brings it back with them', async ({
  page,
  request,
}) => {
  const { canvasId, ids } = await boards(request, 'ar-delete', 2);
  const [a, b] = ids as [string, string];
  const seeded = await seedArea(request, canvasId, { id: 'del', title: 'Doomed' }, [a, b]);
  const placed = (await getCanvas(request, canvasId)).placements;
  await open(page, canvasId);
  const frames0 = await Promise.all(ids.map((id) => boxOf(frame(page, id))));
  const before = await lastSeq(request, canvasId);

  const at = await bandPoint(page, 'del');
  await page.mouse.click(at.x, at.y);
  const editor = page.getByTestId('area-editor');
  await expect(editor).toContainText('Its 2 boards stay where they are');
  await editor.getByTestId('delete-area').click();
  await expect(editor).toBeHidden();
  await expect(area(page, 'del')).toHaveCount(0);
  await expect.poll(async () => (await getCanvas(request, canvasId)).areas).toEqual([]);
  const doc = await getCanvas(request, canvasId);
  for (const id of ids) expect(doc.placements[id]).toEqual({ ...placed[id], areaId: null });
  for (const [i, id] of ids.entries()) expect(await boxOf(frame(page, id))).toEqual(frames0[i]);

  await page.keyboard.press('Meta+z');
  await expect(area(page, 'del')).toBeVisible();
  await expect.poll(async () => (await getCanvas(request, canvasId)).areas.map(rectOf)).toEqual([rectOf(seeded)]);
  expect((await getCanvas(request, canvasId)).placements).toEqual(placed);
  expect((await commandsSince(request, canvasId, before)).map((c) => c.command.type)).toEqual([
    'area.remove',
    'area.add',
  ]);
  await expect(page.getByTestId('area-title-del')).toHaveText('Doomed');
  for (const [i, id] of ids.entries()) expect(await boxOf(frame(page, id))).toEqual(frames0[i]);
});

test('areas follow remote edits', async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-remote', 2);
  const [a, b] = ids as [string, string];
  const seeded = await seedArea(request, canvasId, { id: 'rem', title: 'Before' }, [a]);
  await open(page, canvasId);
  await expect(page.getByTestId('area-title-rem')).toHaveText('Before');
  const vp = await viewport(page);
  const [area0, a0, b0] = [await boxOf(area(page, 'rem')), await boxOf(frame(page, a)), await boxOf(frame(page, b))];

  const updated: CanvasChangeEntry = await canvasCommand(
    request,
    canvasId,
    { type: 'area.update', areaId: 'rem', patch: { title: 'After', color: 'amber' } },
    bot,
  );
  expect(updated.actor).toEqual(bot);
  await expect(page.getByTestId('area-title-rem')).toHaveText('After');
  await expect(area(page, 'rem')).toHaveClass(/tint-amber/);

  await canvasCommand(request, canvasId, { type: 'area.move', areaId: 'rem', x: seeded.x, y: seeded.y + 800 }, bot);
  await expect
    .poll(async () => (await boxOf(area(page, 'rem'))).y - area0.y, { message: 'the area moved down' })
    .toBeCloseTo(800 * vp.zoom, 0);
  expect((await boxOf(frame(page, a))).y - a0.y).toBeCloseTo(800 * vp.zoom, 0);
  expect(await boxOf(frame(page, b))).toEqual(b0);
});

test("areas don't move during a check-in walk", async ({ page, request }) => {
  const { canvasId, ids } = await boards(request, 'ar-walk', 1);
  const [a] = ids as [string];
  await seedArea(request, canvasId, { id: 'walk', title: 'Walked' }, [a]);
  await open(page, canvasId);
  // An area entry on the undo stack: a tint chosen in the editor.
  const at = await bandPoint(page, 'walk');
  await page.mouse.click(at.x, at.y);
  const editor = page.getByTestId('area-editor');
  await editor.getByRole('button', { name: 'Teal' }).click();
  await expect.poll(async () => (await areaOf(request, canvasId, 'walk'))?.color).toBe('teal');
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(editor).toBeHidden();

  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  const bar = page.getByTestId('checkin-bar');
  await expect(bar).toBeVisible();
  await expect(page.getByTestId('add-area')).toBeDisabled();
  await cameraSettled(page);
  const logged = await lastSeq(request, canvasId);
  const stored = rectOf((await areaOf(request, canvasId, 'walk'))!);

  // A drag on the band pans the canvas: the area moves on screen with everything else, and nothing is written.
  const vp0 = await viewport(page);
  const from = await bandPoint(page, 'walk');
  await drag(page, from, { x: from.x + 150, y: from.y + 60 });
  await expect.poll(async () => (await viewport(page)).x - vp0.x, { message: 'the drag panned' }).toBeCloseTo(150, -1);
  await stillFor(() => lastSeq(request, canvasId), logged, 'nothing was written');
  expect(rectOf((await areaOf(request, canvasId, 'walk'))!)).toEqual(stored);

  await page.keyboard.press('Meta+z');
  await expect(notice(page)).toHaveText("Boards don't move during a check-in");
  await stillFor(() => lastSeq(request, canvasId), logged, 'the undo waits');
  expect((await areaOf(request, canvasId, 'walk'))?.color).toBe('teal');
});
