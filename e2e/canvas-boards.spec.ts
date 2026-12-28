import type { CanvasChangeEntry, CanvasDoc } from '../src/shared/canvas';
import { FRAME_MARGIN, FRAME_TITLE_H, statusRole } from '../src/shared/layout';
import { storageStateFor } from './auth';
import { type APIRequestContext, expect, type Locator, type Page, test, type WebSocketRoute } from './fixtures';
import {
  API,
  admin,
  cameraSettled,
  cardNode,
  command,
  frame,
  getBoard,
  seedCanvas,
  stillFor,
  uniqueBoardId,
  viewport,
} from './helpers';

type Box = { x: number; y: number; width: number; height: number };

/** A canvas `<id>` with boards `<id>-a`, `<id>-b`, … in a row, as the server places new boards. */
async function threeBoards(request: APIRequestContext, prefix: string, count = 3) {
  const canvasId = uniqueBoardId(prefix);
  const ids = ['a', 'b', 'c', 'd'].slice(0, count).map((s) => `${canvasId}-${s}`);
  await seedCanvas(request, canvasId, ids);
  return { canvasId, ids };
}

const canvasDoc = async (request: APIRequestContext, canvasId: string) =>
  (await (await request.get(`${API}/api/canvases/${canvasId}`)).json()) as CanvasDoc;
const canvasChanges = async (request: APIRequestContext, canvasId: string) =>
  (await (await request.get(`${API}/api/canvases/${canvasId}/changes`)).json()) as CanvasChangeEntry[];
const placeBoard = (request: APIRequestContext, canvasId: string, boardId: string, x: number, y: number) =>
  request.post(`${API}/api/canvases/${canvasId}/commands`, {
    data: { command: { type: 'canvas.placeBoard', boardId, x, y }, actor: admin },
  });

async function boxOf(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
}
const pane = (page: Page) => boxOf(page.locator('.react-flow'));
const meet = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** Whether a frame is wholly inside the pane. A frame out of view may not be in the DOM (React Flow culls it). */
async function inPane(page: Page, boardId: string) {
  const p = await pane(page);
  if ((await frame(page, boardId).count()) === 0) return false;
  const r = await frame(page, boardId).boundingBox();
  return (
    !!r &&
    r.x >= p.x - 1 &&
    r.y >= p.y - 1 &&
    r.x + r.width <= p.x + p.width + 1 &&
    r.y + r.height <= p.y + p.height + 1
  );
}

/** Where each frame is drawn, in canvas coordinates (rounded to whole units). */
async function drawnPlacements(page: Page, ids: string[]) {
  const p = await pane(page);
  const vp = await viewport(page);
  const out: Record<string, { x: number; y: number }> = {};
  for (const id of ids) {
    const r = await boxOf(frame(page, id));
    out[id] = { x: Math.round((r.x - p.x - vp.x) / vp.zoom) + 0, y: Math.round((r.y - p.y - vp.y) / vp.zoom) + 0 };
  }
  return out;
}

async function open(page: Page, query: string) {
  await page.goto(`/?${query}`);
  await expect(page.locator('.react-flow__pane')).toBeVisible();
}

/**
 * A point on a frame's title bar that a press really lands on (the toolbar may cover parts of it), well inside the
 * pane: React Flow pans the canvas along when a node is dragged near the pane's edge.
 */
async function titlePoint(page: Page, boardId: string) {
  const point = await frame(page, boardId)
    .locator('.board-frame-title')
    .evaluate((el) => {
      const pane = document.querySelector('.react-flow')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const y = r.top + r.height / 2;
      if (y < pane.top + 60 || y > pane.bottom - 60) return null;
      const left = Math.max(r.left + 10, pane.left + 80);
      const right = Math.min(r.right - 10, pane.right - 80);
      for (let x = (left + right) / 2, i = 0; x >= left && x <= right; i++, x += (i % 2 ? 1 : -1) * i * 10) {
        // Not on the owner chip: a press there never drags.
        const at = document.elementFromPoint(x, y);
        if (at?.closest('.board-frame-title') === el && !at.closest('.nodrag')) return { x, y };
      }
      return null;
    });
  if (!point) throw new Error(`the title bar of ${boardId} can't be reached`);
  return point;
}

/** Drags a frame by its title bar to `to` (a screen point for the grabbed point). */
async function dragTitle(
  page: Page,
  boardId: string,
  to: (from: { x: number; y: number }) => { x: number; y: number },
) {
  const from = await titlePoint(page, boardId);
  const end = to(from);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
}

test('a canvas shows every board in its frame', async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-frames');
  await open(page, `canvas=${canvasId}`);
  const boxes: Box[] = [];
  for (const id of ids) {
    await expect(frame(page, id)).toBeAttached();
    await expect(frame(page, id).locator('.board-frame-name')).toHaveText(id);
    await expect.poll(() => inPane(page, id), { message: `${id} is in the pane` }).toBe(true);
    boxes.push(await boxOf(frame(page, id)));
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      expect(meet(boxes[i]!, boxes[j]!), `${ids[i]} and ${ids[j]} overlap`).toBe(false);
    }
  }
});

test("?board= opens the board's canvas at that board", async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-link');
  const second = ids[1]!;
  const at = (await canvasDoc(request, canvasId)).placements[second]!;
  const loaded: string[] = [];
  page.on('response', (r) => {
    const id = new URL(r.url()).pathname.match(/^\/api\/boards\/([^/]+)$/)?.[1];
    if (id && r.ok()) loaded.push(decodeURIComponent(id));
  });
  await open(page, `board=${second}`);
  await expect(page.getByText('First lane').first()).toBeVisible();
  const originX = at.x + FRAME_MARGIN;
  const originY = at.y + FRAME_TITLE_H;
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(0.7, 3);
  const vp = await viewport(page);
  expect(Math.abs(vp.x - (16 - originX * 0.7))).toBeLessThanOrEqual(1);
  // Under the toolbar (56) and the decorator docked below it (28), so the bar covers no lane title.
  expect(Math.abs(vp.y - (56 + 28 - originY * 0.7))).toBeLessThanOrEqual(1);
  // The second board's lanes are where a board alone on its canvas opens: its top left under the toolbar and the decorator.
  const p = await pane(page);
  const lanes = await boxOf(frame(page, second));
  expect(Math.abs(lanes.x + FRAME_MARGIN * 0.7 - (p.x + 16))).toBeLessThanOrEqual(1);
  expect(Math.abs(lanes.y + FRAME_TITLE_H * 0.7 - (p.y + 56 + 28))).toBeLessThanOrEqual(1);
  // Every board of the canvas was loaded, the ones out of view too: Fit canvas shows them without a fetch.
  for (const id of ids) expect(loaded, `${id} loaded`).toContain(id);
  const fetched = loaded.length;
  await page.keyboard.press('Shift+Digit0');
  for (const id of ids) await expect.poll(() => inPane(page, id), { message: `${id} in the pane` }).toBe(true);
  expect(loaded, 'Fit canvas fetched no board').toHaveLength(fetched);
});

test("the minimap draws each board's cards, and a drag or a wheel on it moves the view", async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-minimap');
  for (const id of ids) {
    await command(request, id, {
      type: 'card.create',
      card: { id: `${id}-c`, laneId: 'lane-1', title: 'Card', x: 40, y: 40 },
    });
  }
  await open(page, `canvas=${canvasId}`);
  const minimap = page.getByRole('img', { name: 'Minimap' });
  await expect(minimap).toBeVisible();
  for (const id of ids) {
    await expect(minimap.locator(`g[data-board="${id}"] path.react-flow__minimap-node`), `${id}'s cards`).toHaveCount(
      1,
    );
  }
  const box = await boxOf(minimap);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await cameraSettled(page); // the opening fit
  const before = await viewport(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await viewport(page)).x, 'the drag panned the view').not.toBe(before.x);
  const panned = await viewport(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await viewport(page)).zoom, 'the wheel zoomed the view').not.toBe(panned.zoom);
});

test('dragging a title bar moves the board as one, logged, and ⌘Z puts it back', async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-drag');
  const b = ids[1]!;
  await command(request, b, {
    type: 'card.create',
    card: { id: 'b1', laneId: 'lane-1', title: 'B card', x: 40, y: 40 },
  });
  const before = (await canvasDoc(request, canvasId)).placements[b]!;
  const logged = (await canvasChanges(request, canvasId)).length;
  await open(page, `board=${b}`);
  const card = cardNode(page, b, 'b1');
  await expect(card).toBeVisible();
  // The title bar opens under the toolbar, at the pane's top edge: bring it down first (panning writes nothing).
  const y0 = (await viewport(page)).y;
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await viewport(page)).y).toBeGreaterThan(y0 + 50);
  await cameraSettled(page);
  const card0 = await boxOf(card);
  const frame0 = await boxOf(frame(page, b));

  await dragTitle(page, b, (p) => ({ x: p.x, y: p.y + 300 }));
  await expect.poll(async () => (await canvasChanges(request, canvasId)).length).toBe(logged + 1);
  const card1 = await boxOf(card);
  const frame1 = await boxOf(frame(page, b));
  const dy = frame1.y - frame0.y;
  expect(dy, 'the frame moved down').toBeGreaterThan(200);
  // The cards move with their board, by the frame's delta (React Flow drops a drag's first pointer move).
  expect(Math.abs(card1.y - card0.y - dy)).toBeLessThanOrEqual(1);
  expect(Math.abs(card1.x - card0.x - (frame1.x - frame0.x))).toBeLessThanOrEqual(1);

  const changes = await canvasChanges(request, canvasId);
  const last = changes.at(-1)!;
  expect(last.command).toMatchObject({ type: 'canvas.placeBoard', boardId: b });
  expect(last.actor).toEqual(admin);
  const after = (await canvasDoc(request, canvasId)).placements[b]!;
  expect(Math.abs(after.y - before.y - dy / 0.7)).toBeLessThanOrEqual(2);
  expect(after.x).toBe(before.x);

  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await canvasChanges(request, canvasId)).length).toBe(logged + 2);
  const undone = (await canvasChanges(request, canvasId)).at(-1)!;
  expect(undone.command).toEqual({ type: 'canvas.placeBoard', boardId: b, x: before.x, y: before.y, areaId: null });
  expect(undone.actor).toEqual(admin);
  expect((await canvasDoc(request, canvasId)).placements[b]).toEqual(before);
  await expect.poll(async () => Math.round((await boxOf(card)).y)).toBe(Math.round(card0.y));

  // Dropped onto board A (to its left): refused on the page, before any write. B goes back and the notice says why.
  const back = await boxOf(frame(page, b));
  // 450 px at 0.7 is more than the 400 between the boards.
  await dragTitle(page, b, (p) => ({ x: p.x - 450, y: p.y + 40 }));
  await expect(page.locator('.canvas-toast')).toHaveText("Boards can't overlap");
  await expect.poll(async () => boxOf(frame(page, b))).toEqual(back);
  expect(await canvasChanges(request, canvasId)).toHaveLength(logged + 2);
  await expect(page.locator('.canvas-toast')).toBeHidden({ timeout: 7000 }); // a 5 s notice
});

test('during a check-in walk ⌘Z leaves a board where it is, says why, and the step waits', async ({
  page,
  request,
}) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-walk-undo', 2);
  const b = ids[0]!;
  await command(request, b, {
    type: 'card.create',
    card: { id: 'w1', laneId: 'lane-1', title: 'Walk me', statusId: 'in-progress', x: 40, y: 40 },
  });
  const before = (await canvasDoc(request, canvasId)).placements[b]!;
  const logged = (await canvasChanges(request, canvasId)).length;
  await open(page, `board=${b}`);
  await expect(cardNode(page, b, 'w1')).toBeVisible();
  const y0 = (await viewport(page)).y;
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await viewport(page)).y).toBeGreaterThan(y0 + 50);
  await cameraSettled(page);
  await dragTitle(page, b, (p) => ({ x: p.x, y: p.y + 300 }));
  await expect.poll(async () => (await canvasChanges(request, canvasId)).length).toBe(logged + 1);
  const moved = (await canvasDoc(request, canvasId)).placements[b]!;

  await page.getByRole('button', { name: '▶ Start check-in' }).click();
  await page.getByRole('button', { name: '24 h' }).click();
  const bar = page.getByTestId('checkin-bar');
  await expect(bar).toBeVisible();
  await page.keyboard.press('Meta+z');
  await expect(page.locator('.canvas-toast')).toHaveText("Boards don't move during a check-in");
  await stillFor(async () => (await canvasChanges(request, canvasId)).length, logged + 1, 'nothing was written');
  expect((await canvasDoc(request, canvasId)).placements[b]).toEqual(moved);

  // After the walk, the same step undoes the move.
  await bar.getByRole('button', { name: 'End check-in' }).click();
  const summary = page.getByTestId('checkin-summary');
  await summary.getByRole('button', { name: 'Close' }).click();
  await expect(summary).toHaveCount(0);
  await expect(bar).toHaveCount(0);
  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await canvasDoc(request, canvasId)).placements[b]).toEqual(before);
});

/**
 * Holds back the canvas changes the server pushes to this page while `held` is on, as a slow network would: the page
 * still draws the canvas as it was. `release()` delivers them in order.
 */
async function holdCanvasChanges(page: Page) {
  const queue: { ws: WebSocketRoute; message: string | Buffer }[] = [];
  const state = { held: false };
  await page.routeWebSocket(/\/live$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => {
      if (state.held && typeof m === 'string' && m.includes('"canvas.change"')) queue.push({ ws, message: m });
      else ws.send(m);
    });
  });
  return {
    hold: () => {
      state.held = true;
    },
    release: () => {
      state.held = false;
      for (const { ws, message } of queue.splice(0)) ws.send(message);
    },
    held: () => queue.length,
  };
}

test('two clients moving boards into one spot: the second snaps back', async ({ page, browser, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-race');
  const [a, b, c] = ids as [string, string, string];
  await open(page, `canvas=${canvasId}`);
  const context2 = await browser.newContext({ storageState: storageStateFor('admin') });
  const page2 = await context2.newPage();
  const net = await holdCanvasChanges(page2);
  await open(page2, `canvas=${canvasId}`);
  for (const p of [page, page2]) {
    for (const id of ids) await expect.poll(() => inPane(p, id)).toBe(true);
  }
  for (const p of [page, page2]) await cameraSettled(p);
  const before = (await canvasDoc(request, canvasId)).placements;
  net.hold();

  // The empty spot: under board B, with room to spare above and on both sides.
  const bBox = await boxOf(frame(page, b));
  const spot = { x: bBox.x, y: bBox.y + bBox.height + 60 };
  const into = (boardId: string, p: Page) => async () => {
    const f = await boxOf(frame(p, boardId));
    await dragTitle(p, boardId, (from) => ({ x: spot.x + (from.x - f.x), y: spot.y + (from.y - f.y) }));
  };
  await into(a, page)();
  await expect.poll(async () => (await canvasDoc(request, canvasId)).placements[a]).not.toEqual(before[a]);
  const moved = (await canvasDoc(request, canvasId)).placements[a];
  await expect.poll(net.held, { message: "page 2 hasn't seen A move" }).toBeGreaterThan(0);

  // Page 2 still draws the spot empty, so it lets C go there; the server refuses and C goes back.
  const answered = page2.waitForResponse((r) => r.url().endsWith(`/api/canvases/${canvasId}/commands`));
  await into(c, page2)();
  expect((await answered).ok(), 'the server refuses the second move').toBe(false);
  await expect(page2.locator('.canvas-toast')).toHaveText("Boards can't overlap");
  await expect
    .poll(async () => (await drawnPlacements(page2, [c]))[c], { message: 'C is drawn back at its placement' })
    .toEqual({ x: before[c]!.x, y: before[c]!.y });
  expect((await canvasDoc(request, canvasId)).placements[c]).toEqual(before[c]);

  await expect(page2.locator('.canvas-toast')).toBeHidden({ timeout: 7000 }); // a 5 s notice
  net.release();
  const final = (await canvasDoc(request, canvasId)).placements;
  expect(final).toEqual({ ...before, [a]: moved });
  // Both pages draw the server's placements: A moved, C where it was.
  for (const p of [page, page2]) {
    await expect
      .poll(() => drawnPlacements(p, ids), { message: 'drawn as stored' })
      .toEqual(Object.fromEntries(ids.map((id) => [id, { x: final[id]!.x, y: final[id]!.y }])));
  }
  await context2.close();
});

test('same card id on two boards: a gesture touches only its own board', async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-ids', 2);
  const [a, b] = ids as [string, string];
  for (const id of ids) {
    await command(request, id, {
      type: 'card.create',
      card: { id: 'c1', laneId: 'lane-1', title: `c1 on ${id}`, statusId: 'in-progress', x: 40, y: 40 },
    });
  }
  // B under A, so both boards' c1 are on screen at once.
  expect((await placeBoard(request, canvasId, b, 0, 700)).ok()).toBe(true);
  await open(page, `board=${a}`);
  await expect(cardNode(page, a, 'c1')).toBeVisible();
  await expect(cardNode(page, b, 'c1')).toBeVisible();
  await cardNode(page, b, 'c1')
    .locator('.card')
    .click({ modifiers: ['Alt'] });
  const roleOf = async (boardId: string) => {
    const board = await getBoard(request, boardId);
    return statusRole(board, board.cards.find((x) => x.id === 'c1')!.statusId);
  };
  await expect.poll(() => roleOf(b)).toBe('done');
  expect(await roleOf(a)).not.toBe('done');
  await expect(cardNode(page, a, 'c1').locator('.card')).toHaveAttribute('data-status', 'in-progress');
});

/** Drags a1 of board A to `target` (a screen point), checks it really got there, lets go, and returns where it started. */
async function dragA1To(page: Page, a: string, target: (box0: Box) => { x: number; y: number }) {
  const card = cardNode(page, a, 'a1');
  await expect(card).toBeVisible();
  const box0 = await boxOf(card);
  const to = target(box0);
  await page.mouse.move(box0.x + box0.width / 2, box0.y + box0.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 15 });
  // The drag really happened: the card is where it was taken to before it is let go.
  await expect
    .poll(
      async () => {
        const r = await boxOf(card);
        // Close to the pointer (the view may pan a little near the pane's edge).
        return Math.abs(r.x + r.width / 2 - to.x) < 30 && Math.abs(r.y + r.height / 2 - to.y) < 60;
      },
      { message: 'the dragged card is under the pointer' },
    )
    .toBe(true);
  await page.mouse.up();
  return { card, box0 };
}

test("a card dropped on another board's lane and cloned places a linked clone there and snaps back", async ({
  page,
  request,
}) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-cross', 2);
  const [a, b] = ids as [string, string];
  await command(request, a, {
    type: 'card.create',
    card: { id: 'a1', laneId: 'lane-1', title: 'A card', x: 40, y: 40 },
  });
  expect((await placeBoard(request, canvasId, b, 0, 700)).ok()).toBe(true);
  const aBefore = await getBoard(request, a);
  const bVersion = (await getBoard(request, b)).version;
  await open(page, `board=${a}`);
  const bLane = await boxOf(frame(page, b));
  const { card, box0 } = await dragA1To(page, a, (box0) => ({
    x: box0.x + box0.width / 2,
    y: bLane.y + (FRAME_TITLE_H + 120) * 0.7,
  }));
  // The drop asks (M10): Move here, Clone here, Cancel; C picks the clone without a click.
  const choice = page.getByTestId('drop-choice');
  await expect(choice.getByRole('menuitem')).toHaveText(['Move here (M)', 'Clone here (C)', 'Cancel (Esc)']);
  await page.keyboard.press('c');
  await expect(choice).toHaveCount(0);
  // B gains exactly one linked clone of a1 and no card; A is as it was; the card is back home.
  await expect.poll(async () => (await getBoard(request, b)).version).toBeGreaterThan(bVersion);
  const bAfter = await getBoard(request, b);
  expect(bAfter.cards).toHaveLength(0);
  expect(bAfter.clones).toHaveLength(1);
  expect(bAfter.clones?.[0]?.of).toEqual({ boardId: a, cardId: 'a1' });
  expect(bAfter.clones?.[0]?.laneId).toBe('lane-1');
  const aAfter = await getBoard(request, a);
  expect(aAfter.version).toBe(aBefore.version);
  expect(aAfter.cards).toEqual(aBefore.cards);
  await expect.poll(async () => boxOf(card)).toEqual(box0);
  await expect(page.getByTestId(`clone-mark-${bAfter.clones?.[0]?.id}`)).toBeVisible();
});

test('a card dropped between boards snaps back', async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-between', 2);
  const [a, b] = ids as [string, string];
  await command(request, a, {
    type: 'card.create',
    card: { id: 'a1', laneId: 'lane-1', title: 'A card', x: 40, y: 40 },
  });
  expect((await placeBoard(request, canvasId, b, 0, 700)).ok()).toBe(true);
  const versions = [(await getBoard(request, a)).version, (await getBoard(request, b)).version];
  await open(page, `board=${a}`);
  await expect(frame(page, b)).toBeVisible();
  const aBox = await boxOf(frame(page, a));
  const bBox = await boxOf(frame(page, b));
  // The gap between the two frames: no board there.
  const { card, box0 } = await dragA1To(page, a, (box0) => ({
    x: box0.x + box0.width / 2,
    y: (aBox.y + aBox.height + bBox.y) / 2,
  }));
  await expect.poll(async () => boxOf(card)).toEqual(box0);
  const state = async () => [(await getBoard(request, a)).version, (await getBoard(request, b)).version];
  await stillFor(state, versions, 'no board was written');
  expect((await getBoard(request, b)).cards).toHaveLength(0);
  expect((await getBoard(request, b)).clones ?? []).toHaveLength(0);
});

/** A canvas of boards a and b whose b shows a card a1 of a, as the linked clone k1. */
async function cloneCanvas(request: APIRequestContext, prefix: string) {
  const { canvasId, ids } = await threeBoards(request, prefix, 2);
  const [a, b] = ids as [string, string];
  await command(request, a, {
    type: 'card.create',
    card: { id: 'a1', laneId: 'lane-1', title: 'A card', description: 'one two', x: 40, y: 40 },
  });
  expect((await placeBoard(request, canvasId, b, 0, 700)).ok()).toBe(true);
  await command(request, b, {
    type: 'clone.add',
    clone: { id: 'k1', of: { boardId: a, cardId: 'a1' }, laneId: 'lane-1', x: 40, y: 40 },
  });
  return { canvasId, a, b };
}

test('⌥-click on a clone toggles Done on the owner; ⌃-click sets its status there', async ({ page, request }) => {
  const { a, b } = await cloneCanvas(request, 'cb-clone-gest');
  await open(page, `board=${b}`);
  const clone = cardNode(page, b, 'k1').locator('.card');
  await expect(clone).toBeVisible();
  const roleA = async () => {
    const board = await getBoard(request, a);
    return statusRole(board, board.cards.find((c) => c.id === 'a1')!.statusId);
  };
  await clone.click({ modifiers: ['Alt'] });
  await expect.poll(roleA).toBe('done');
  expect((await getBoard(request, b)).cards).toHaveLength(0);
  await clone.click({ modifiers: ['Control'] });
  await expect(page.getByTestId('status-popup')).toBeVisible();
  await page.keyboard.press('1');
  await expect.poll(roleA).not.toBe('done');
});

test("typing through a clone and in the owner's card both survive", async ({ browser, page, request }) => {
  const { a, b } = await cloneCanvas(request, 'cb-clone-text');
  const welcomed = (p: Page, board: string) =>
    new Promise<void>((resolve) =>
      p.on('websocket', (ws) =>
        ws.on('framereceived', (f) => {
          if (typeof f.payload === 'string' && f.payload.includes('"welcome"') && f.payload.includes(board)) resolve();
        }),
      ),
    );
  const ready1 = welcomed(page, a);
  await open(page, `board=${b}`);
  const other = await (await browser.newContext({ storageState: storageStateFor('admin') })).newPage();
  const ready2 = welcomed(other, a);
  await open(other, `board=${a}`);
  await Promise.all([ready1, ready2]);

  await cardNode(page, b, 'k1')
    .locator('.card')
    .click({ modifiers: ['Meta'] });
  await cardNode(other, a, 'a1')
    .locator('.card')
    .click({ modifiers: ['Meta'] });
  const field = (p: Page) => p.getByRole('dialog').locator('.cm-content[aria-label="Description"]');
  await expect(field(page)).toBeVisible();
  await expect(field(other)).toBeVisible();
  // Typed through the clone, the room is the owner's: no solo label, and the other page sees it.
  await expect(page.getByText('Live editing unavailable')).toHaveCount(0);
  const TO_START = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
  const TO_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
  await field(page).click();
  await page.keyboard.press(TO_START);
  await field(other).click();
  await other.keyboard.press(TO_END);
  await page.keyboard.type('AAA ');
  await other.keyboard.type(' BBB');
  const textOf = (p: Page) =>
    field(p).evaluate((el) => {
      // The other person's caret name tag sits in the same line.
      const copy = el.cloneNode(true) as HTMLElement;
      for (const caret of copy.querySelectorAll('.cm-ySelectionCaret')) caret.remove();
      return [...copy.querySelectorAll('.cm-line')].map((l) => l.textContent?.replace(/\u2060/g, '')).join('\n');
    });
  await expect.poll(() => textOf(page)).toContain('AAA one two BBB');
  await expect.poll(() => textOf(other)).toContain('AAA one two BBB');
  await expect
    .poll(async () => (await getBoard(request, a)).cards.find((c) => c.id === 'a1')?.description, { timeout: 10_000 })
    .toBe('AAA one two BBB');
  await other.context().close();
});

test('N creates on the board under the pointer, and does nothing between boards', async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-n', 2);
  const [a, b] = ids as [string, string];
  expect((await placeBoard(request, canvasId, b, 0, 700)).ok()).toBe(true);
  await open(page, `board=${a}`);
  await expect(frame(page, b)).toBeVisible();
  const editor = page.locator('input.title-edit');
  const aBox = await boxOf(frame(page, a));
  const bBox = await boxOf(frame(page, b));
  const versions = async () => [(await getBoard(request, a)).version, (await getBoard(request, b)).version];
  const was = await versions();

  // Between the two frames: no board, so no card.
  await page.mouse.move(600, (aBox.y + aBox.height + bBox.y) / 2);
  await page.keyboard.press('n');
  await stillFor(async () => [await editor.count(), ...(await versions())], [0, ...was], 'no editor, no write');

  const create = async (y: number, title: string) => {
    await page.mouse.move(600, y);
    await page.keyboard.press('n');
    await expect(editor).toBeFocused();
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');
    await expect(editor).toHaveCount(0);
  };
  await create(bBox.y + (FRAME_TITLE_H + 120) * 0.7, 'Made on B');
  await expect.poll(async () => (await getBoard(request, b)).cards.map((c) => c.title)).toEqual(['Made on B']);
  expect((await getBoard(request, a)).cards).toHaveLength(0);
  await create(aBox.y + (FRAME_TITLE_H + 360) * 0.7, 'Made on A');
  await expect
    .poll(async () => (await getBoard(request, a)).cards.map((c) => [c.title, c.laneId]))
    .toEqual([['Made on A', 'lane-2']]);
  expect((await getBoard(request, b)).cards).toHaveLength(1);
});

test('a board changed while unsubscribed catches up when panned back', async ({ page, request }) => {
  test.setTimeout(60_000);
  const { ids } = await threeBoards(request, 'cb-catch');
  const [a, , c] = ids as [string, string, string];
  const sent: { t: string; boards?: string[] }[] = [];
  page.on('websocket', (ws) =>
    ws.on('framesent', (f) => {
      if (typeof f.payload === 'string') sent.push(JSON.parse(f.payload));
    }),
  );
  await open(page, `board=${c}`);
  await expect(page.getByText('First lane').first()).toBeVisible();
  const subscribed = (t: string) => sent.some((m) => m.t === t && m.boards?.includes(c));
  await expect.poll(() => subscribed('subscribe')).toBe(true);

  // Over to A, at Close: C is far more than half a viewport away.
  await page.keyboard.press('Shift+Digit0');
  await expect.poll(() => inPane(page, a)).toBe(true);
  const fa = await boxOf(frame(page, a));
  await page.mouse.move(fa.x + fa.width / 2, fa.y + fa.height / 2);
  await page.keyboard.press('Digit0');
  await cameraSettled(page);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(1, 2);
  const left = Date.now();
  await expect.poll(() => subscribed('unsubscribe'), { timeout: 15_000 }).toBe(true);
  // Deliberately time-based: the server keeps a released board for its 10 s linger before it stops sending.
  await page.waitForTimeout(Math.max(0, 11_000 - (Date.now() - left)));

  await command(request, c, {
    type: 'card.create',
    card: { id: 'late', laneId: 'lane-1', title: 'Added while away', x: 40, y: 40 },
  });
  // Back to C.
  await page.keyboard.press('Shift+Digit0');
  await expect.poll(() => inPane(page, c)).toBe(true);
  const fc = await boxOf(frame(page, c));
  await page.mouse.move(fc.x + fc.width / 2, fc.y + fc.height / 2);
  await page.keyboard.press('Digit0');
  await expect(cardNode(page, c, 'late')).toBeVisible();
  await expect(cardNode(page, c, 'late')).toContainText('Added while away');
});

test('Fit canvas shows every frame; Fit board fits the board under the pointer', async ({ page, request }) => {
  const { ids } = await threeBoards(request, 'cb-fit');
  const [a, b] = ids as [string, string];
  await open(page, `board=${a}`);
  await expect(page.getByText('First lane').first()).toBeVisible();
  expect(await inPane(page, ids[2]!)).toBe(false);
  await page.keyboard.press('Shift+Digit0');
  for (const id of ids) await expect.poll(() => inPane(page, id), { message: `${id} in the pane` }).toBe(true);

  // A has the focus; the pointer is over B, so 0 fits B.
  const fb = await boxOf(frame(page, b));
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.keyboard.press('Digit0');
  const p = await pane(page);
  await expect
    .poll(async () => {
      const r = await boxOf(frame(page, b));
      return Math.max(r.width / p.width, r.height / p.height);
    })
    .toBeGreaterThan(0.85);
  const r = await boxOf(frame(page, b));
  const centre = { x: p.x + p.width / 2, y: p.y + p.height / 2 };
  expect(centre.x > r.x && centre.x < r.x + r.width && centre.y > r.y && centre.y < r.y + r.height).toBe(true);
});

test("the breadcrumb's canvas menu opens another canvas", async ({ page, request }) => {
  const here = await threeBoards(request, 'cb-here', 1);
  const there = await threeBoards(request, 'cb-there', 1);
  await open(page, `canvas=${here.canvasId}`);
  // The seeded canvases are named by their ids.
  const canvas = page.getByTestId('breadcrumb-canvas');
  await expect(canvas).toHaveText(here.canvasId);
  await canvas.click();
  const menu = page.getByRole('menu', { name: 'Canvases' });
  await expect(menu.getByRole('menuitem', { name: here.canvasId, exact: true })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: there.canvasId, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`\\?canvas=${there.canvasId}$`));
  await expect(frame(page, there.ids[0]!)).toBeAttached();
  await expect(frame(page, here.ids[0]!)).toHaveCount(0);
  await expect(page.getByTestId('breadcrumb-canvas')).toHaveText(there.canvasId);
});

test('a board created by someone else appears', async ({ page, request }) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-new');
  await open(page, `canvas=${canvasId}`);
  for (const id of ids) await expect(frame(page, id)).toBeAttached();
  const added = `${canvasId}-d`;
  const res = await request.post(`${API}/api/boards`, { data: { id: added, title: 'Fourth board', canvasId } });
  expect(res.ok()).toBe(true);
  // It lands in the unplaced row, out of view until Fit canvas takes it in. The POST answers before the live socket
  // brings the board, so a fit may still fit only the first three: fit again until the new frame is in the pane.
  // Attached is not enough: React Flow mounts a new node once to measure it, even out of view, then culls it.
  await expect(async () => {
    await page.keyboard.press('Shift+Digit0');
    await expect.poll(() => inPane(page, added), { timeout: 500 }).toBe(true);
  }).toPass();
  await expect(frame(page, added).locator('.board-frame-name')).toHaveText('Fourth board');
  await expect(page.locator('[data-testid^="board-frame-"]')).toHaveCount(4);
});

test('+ Area adds an area with its title ready to type; Enter names it, ⌘Z takes the name back', async ({
  page,
  request,
}) => {
  const { canvasId, ids } = await threeBoards(request, 'cb-area', 1);
  await open(page, `canvas=${canvasId}`);
  await expect(frame(page, ids[0]!)).toBeAttached();
  await page.getByTestId('add-area').click();
  const editor = page.getByTestId('area-editor');
  await expect(editor).toBeVisible();
  await expect(page.getByLabel('Area title')).toBeFocused();
  // The view moved to the new area, and the editor is on screen under its band.
  await expect(page.locator('.area-title-text')).toHaveText('New area');
  const box = await editor.boundingBox();
  const win = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(win.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(win.height);
  await expect.poll(async () => (await canvasDoc(request, canvasId)).areas.length).toBe(1);
  await page.keyboard.type('Payments');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await canvasDoc(request, canvasId)).areas[0]?.title).toBe('Payments');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await page.keyboard.press('Meta+z');
  await expect.poll(async () => (await canvasDoc(request, canvasId)).areas[0]?.title).toBe('New area');
});
