import { type APIRequestContext, expect, type Locator, type Page } from '@playwright/test';
import { type CanvasCommand, canvasOf } from '../src/shared/canvas';
import { loggedSteps } from '../src/shared/commands';
import type { ChangeEntry, Id } from '../src/shared/types';
import {
  API,
  canvasChanges,
  cardNode,
  command,
  getBoard,
  getCanvas,
  relationEdge,
  revealLines,
  viewport,
} from './helpers';

export const CARDS = '[data-testid^="card-"]';
const STEPS = 20;
/** ⌘-wheel steps from Far (0.2): each multiplies the zoom by about 1.15, so 12 end past Close (1.0). */
const ZOOM_STEPS = 12;

/** Fits the board, then zooms to the preset around the board's centre (where there are cards to pan over). */
export async function preset(page: Page, name: 'Far' | 'Mid' | 'Close', zoom: number) {
  await page.getByRole('button', { name: 'Fit board' }).click();
  await page.waitForTimeout(400); // the fit animates (300 ms)
  await page.getByRole('button', { name, exact: true }).click();
  await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(zoom, 2);
}

/** Whole frames until the next paint. */
export const nextFrame = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

export async function pointerToCentre(page: Page) {
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
}

/** Runs `gesture` and returns the frame times (ms between animation frames) seen meanwhile. */
export async function frameTimes(page: Page, gesture: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; stop_: boolean };
    w.frames_ = [];
    w.stop_ = false;
    let last = performance.now();
    const tick = (t: number) => {
      w.frames_.push(t - last);
      last = t;
      if (!w.stop_) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await gesture();
  return page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; stop_: boolean };
    w.stop_ = true;
    return w.frames_.slice(1); // the first entry spans the set-up, not a frame
  });
}

/** Forward for half the steps, then back, so the view stays over the cards. Checks at the far end that it moved. */
export async function thereAndBack(page: Page, step: (sign: number) => Promise<void>, axis: 'x' | 'y') {
  const before = await viewport(page);
  for (let i = 0; i < STEPS; i++) {
    await step(i < STEPS / 2 ? 1 : -1);
    await nextFrame(page);
    if (i === STEPS / 2 - 1) expect((await viewport(page))[axis], `${axis} did not move`).not.toBe(before[axis]);
  }
}

/** The wheel: vertical scrolling. A few steps first warm up (React Flow mounts nodes entering view for the first time). */
export async function scroll(page: Page): Promise<number[]> {
  await pointerToCentre(page);
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, 100);
    await nextFrame(page);
  }
  return frameTimes(page, () => thereAndBack(page, (sign) => page.mouse.wheel(0, sign * 120), 'y'));
}

/** ⇧ + wheel: horizontal scrolling. */
export async function shiftScroll(page: Page): Promise<number[]> {
  await pointerToCentre(page);
  await page.keyboard.down('Shift');
  try {
    return await frameTimes(page, () => thereAndBack(page, (sign) => page.mouse.wheel(0, sign * 120), 'x'));
  } finally {
    await page.keyboard.up('Shift');
  }
}

/** A spot where a press lands on the empty canvas: on a card or a lane it would move that instead of panning. */
export async function emptyCanvasPoint(page: Page): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(() => {
    const pane = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
    for (let fy = 0.1; fy < 1; fy += 0.05) {
      for (let fx = 0.1; fx < 1; fx += 0.05) {
        const x = pane.left + pane.width * fx;
        const y = pane.top + pane.height * fy;
        if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
      }
    }
    return null;
  });
  expect(point, 'no empty canvas in view to start a drag from').not.toBeNull();
  return point!;
}

/** Mouse drag on the empty canvas: panning by hand. */
export async function dragPan(page: Page): Promise<number[]> {
  const start = await emptyCanvasPoint(page);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  let { x, y } = start;
  try {
    return await frameTimes(page, () =>
      thereAndBack(
        page,
        async (sign) => {
          x += sign * 15;
          y += sign * 15;
          await page.mouse.move(x, y);
        },
        'x',
      ),
    );
  } finally {
    await page.mouse.up();
  }
}

/** ⌘ + wheel from Far through Mid to Close and back: every rendering swap, in both directions. */
export async function zoomSweep(page: Page): Promise<number[]> {
  await pointerToCentre(page);
  await page.keyboard.down('Meta');
  try {
    return await frameTimes(page, async () => {
      for (let i = 0; i < ZOOM_STEPS; i++) {
        await page.mouse.wheel(0, -100);
        await nextFrame(page);
      }
      expect((await viewport(page)).zoom, 'the sweep must reach Close').toBeGreaterThan(1);
      await expect(page.getByTestId('far-canvas')).toHaveCount(0);
      await expect(page.locator(CARDS).first()).toBeVisible();
      for (let i = 0; i < ZOOM_STEPS; i++) {
        await page.mouse.wheel(0, 100);
        await nextFrame(page);
      }
      await expect(page.getByTestId('far-canvas')).toBeVisible();
    });
  } finally {
    await page.keyboard.up('Meta');
  }
}

export function p95(times: number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] as number;
}

/** Logs p95 and worst frame time per gesture, and fails any gesture whose p95 is 50 ms or more. */
export function expectWithinBudget(times: Record<string, number[]>) {
  const report = Object.entries(times).map(([gesture, ms]) => ({
    gesture,
    frames: ms.length,
    p95: Math.round(p95(ms) * 10) / 10,
    worst: Math.round(Math.max(...ms) * 10) / 10,
  }));
  console.log(`frame times (ms):\n${report.map((r) => JSON.stringify(r)).join('\n')}`);
  for (const { gesture, p95: ms } of report) {
    const all = times[gesture]!.map((t) => Math.round(t * 10) / 10);
    expect(ms, `${gesture} p95 over 50 ms; all frame times (ms): ${JSON.stringify(all)}`).toBeLessThan(50);
  }
}

/** ⌘ + wheel from Mid up past Close and back down: the swap between the two card renderings, in both directions. */
export async function zoomMidClose(page: Page): Promise<number[]> {
  await pointerToCentre(page);
  await page.keyboard.down('Meta');
  try {
    return await frameTimes(page, async () => {
      for (let i = 0; i < 6; i++) {
        await page.mouse.wheel(0, -100);
        await nextFrame(page);
      }
      expect((await viewport(page)).zoom, 'the sweep must reach Close').toBeGreaterThan(1);
      for (let i = 0; i < 6; i++) {
        await page.mouse.wheel(0, 100);
        await nextFrame(page);
      }
      expect((await viewport(page)).zoom, 'the sweep must come back to Mid').toBeLessThan(0.6);
    });
  } finally {
    await page.keyboard.up('Meta');
  }
}

const DRAG_STEPS = 10;
const DRAG_STEP_PX = 5;

export interface CardDrag {
  times: number[];
  cardId: Id;
  /** Where the server has the card after the drop (board coordinates). */
  to: { x: number; y: number };
}

/** The cards fully in view, on top at their centre, with room to their right. */
function cardsInView(page: Page): Promise<Id[]> {
  return page.evaluate(() => {
    const pane = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid^="card-"]')) {
      const r = el.getBoundingClientRect();
      const inView = r.left > pane.left + 20 && r.top > pane.top + 20 && r.bottom < pane.bottom - 20;
      const roomToTheRight = r.right + 80 < pane.right; // 50 px of drag, and the card stays in view
      const onTop =
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-testid^="card-"]') === el;
      if (inView && roomToTheRight && onTop) out.push(el.dataset.testid!.slice('card-'.length));
    }
    return out;
  });
}

/**
 * Draws a new relation between two cards in view (not ones `claim` refuses) and drags its arrow end onto a third, at
 * Close. The drop waits until someone else's change has reached this page, so the drag has to outlive a board render.
 * Then checks that the relation moved, keeping its id and type, and that one ⌘Z moves it back. Returns the frame times
 * from the press until the page's own write has returned.
 */
export async function dragRelationEnd(page: Page, request: APIRequestContext, claim: (cardId: Id) => boolean) {
  const boardId = new URL(page.url()).searchParams.get('board') as string;
  const board = await getBoard(request, boardId);
  const related = (a: Id, b: Id) => board.relations.some((r) => r.from === a && r.to === b);
  const ids = (await cardsInView(page)).filter(claim);
  const from = ids.find((a) => ids.filter((b) => b !== a && !related(a, b)).length >= 2);
  expect(from, `no three cards in view to relate (${ids.length} candidates)`).toBeDefined();
  const [was, to] = ids.filter((b) => b !== from && !related(from as Id, b)) as [Id, Id];
  const relation = {
    id: `r-crowd-${Date.now()}`,
    typeId: board.relationTypes[0]!.id,
    from: from as Id,
    to: was,
  };
  await command(request, boardId, { type: 'relation.add', relation });
  const edge = relationEdge(page, boardId, relation.id);
  const grab = edge.locator('.relation-grab-target');
  // A line draws only while one of its cards is looked at (lineReveal): hover the end that is about to move.
  await revealLines(cardNode(page, boardId, was));
  await expect(grab).toHaveCount(1);
  const pageVersion = async () => Number(await page.locator('.canvas').getAttribute('data-board-version'));
  // The grab area can reach under the dot of the card next door: press where it is on top, as a person would.
  const a = await grab.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const y = r.top + r.height / 2;
    for (let x = r.left + 1; x < r.right; x++) if (document.elementFromPoint(x, y) === el) return { x, y };
    return null;
  });
  if (!a) throw new Error(`the arrow end of ${from} -> ${was} can't be reached: something covers all of it`);
  const target = (await page.getByTestId(`card-${to}`).boundingBox())!;
  const b = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  await page.mouse.move(a.x, a.y);
  const steps = 20;
  const along = async (first: number, last: number) => {
    for (let i = first; i <= last; i++) {
      await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
      await nextFrame(page);
    }
  };
  const times = await frameTimes(page, async () => {
    await page.mouse.down();
    await along(1, steps / 2);
    await expect(grab, 'the line gives way to the connection line during the drag').toHaveCount(0);
    const known = await pageVersion();
    await expect.poll(pageVersion, { message: "someone else's change during the drag" }).toBeGreaterThan(known);
    await expect(grab, 'a board render leaves the drag alone').toHaveCount(0);
    await along(steps / 2 + 1, steps);
    const written = page.waitForResponse((r) => r.url().endsWith('/commands') && r.request().method() === 'POST');
    await page.mouse.up();
    expect((await written).ok(), 'the move was accepted').toBe(true);
  });
  const stored = async () => (await getBoard(request, boardId)).relations.find((r) => r.id === relation.id);
  expect(await stored(), 'moved, same id and type').toEqual({ ...relation, to });
  await expect(page.getByTestId('relation-picker'), 'moving a line is not drawing one').toHaveCount(0);
  await page.keyboard.press('Meta+z');
  await expect.poll(stored, { message: 'one undo moves it back' }).toEqual(relation);
  await command(request, boardId, { type: 'relation.remove', relationId: relation.id });
  return times;
}

/**
 * Presses a card that is fully in view (and not one `claim` refuses), moves it 10 steps of 5 px to the right, drops
 * it, and waits until the change log has a `card.move` of that card that went to the right and this page has caught up
 * with it: a drag that never wrote would otherwise measure nothing. Returns the frame times from the press until
 * this page has rendered the drop. It reads the change log, not the whole board: twenty browsers polling 1,000 cards would be the load.
 */
export async function dragCard(page: Page, claim: (cardId: Id) => boolean = () => true): Promise<CardDrag> {
  const boardId = new URL(page.url()).searchParams.get('board') as string;
  const ids = await cardsInView(page);
  const cardId = ids.find(claim);
  expect(cardId, `no card fully in view to drag (${ids.length} candidates, all claimed or none)`).toBeDefined();
  const id = cardId as Id;
  const pageVersion = async () => Number(await page.locator('.canvas').getAttribute('data-board-version'));
  const known = await pageVersion(); // everything this page has seen is older than the drop
  const box = (await page.getByTestId(`card-${id}`).boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let drop: { seq: number; x: number; y: number } | undefined;
  // The frames run until this page has rendered the drop's own change: the press, the move, the POST, its answer and
  // the render that follows it. Polling every 20 ms keeps idle frames from thinning out the slow ones.
  const times = await frameTimes(page, async () => {
    await page.mouse.down();
    for (let i = 1; i <= DRAG_STEPS; i++) {
      await page.mouse.move(cx + i * DRAG_STEP_PX, cy);
      await nextFrame(page);
    }
    await page.mouse.up();
    for (let waited = 0; !drop; waited += 20) {
      if (waited > 10_000) throw new Error(`the drop of ${id} did not reach the server`);
      const res = await page.request.get(`${API}/api/boards/${boardId}/changes?afterSeq=${known}`);
      for (const entry of (await res.json()) as ChangeEntry[]) {
        for (const { command, inverse } of loggedSteps(entry)) {
          if (command.type !== 'card.move' || command.cardId !== id) continue;
          // It went to the right: the inverse puts the card back where it was.
          if (inverse?.type === 'card.move' && command.x > inverse.x)
            drop = { seq: entry.seq, x: command.x, y: command.y };
        }
      }
      if (!drop) await sleep(20);
    }
    for (let waited = 0; (await pageVersion()) < drop.seq; waited += 20) {
      if (waited > 30_000) throw new Error(`this page never caught up with change ${drop.seq}`);
      await sleep(20);
    }
  });
  const { x, y } = drop as { seq: number; x: number; y: number };
  return { times, cardId: id, to: { x, y } };
}

/**
 * Pans with the wheel (React Flow moves the view by half the wheel's delta) until canvas point `at` is at the pane's
 * centre, give or take a pixel. The zoom stays.
 */
export async function centreOn(page: Page, at: { x: number; y: number }) {
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  const off = async () => {
    const vp = await viewport(page);
    return { x: pane.width / 2 - (at.x * vp.zoom + vp.x), y: pane.height / 2 - (at.y * vp.zoom + vp.y) };
  };
  for (let i = 0; i < 6; i++) {
    const d = await off();
    if (Math.abs(d.x) <= 1 && Math.abs(d.y) <= 1) return;
    await page.mouse.wheel(-2 * d.x, -2 * d.y);
    await nextFrame(page);
  }
  const d = await off();
  expect(Math.max(Math.abs(d.x), Math.abs(d.y)), 'the view did not reach the point').toBeLessThanOrEqual(1);
}

const canvasVersion = async (page: Page, canvasId: string) =>
  ((await (await page.request.get(`${API}/api/canvases/${canvasId}`)).json()) as { version: number }).version;

/**
 * Drags a board's frame by its title bar 200 px to the right, lets go, and drags it back. Each drag is one real
 * `canvas.placeBoard`: it waits for the write before the next. Returns the frame times of both drags, measured like
 * `dragPan` (the press, the moves and the release). Grabs the title bar well inside the pane, where React Flow does
 * not pan along with the drag.
 */
export async function dragFrame(page: Page, boardId: Id): Promise<number[]> {
  // The board's own canvas, whichever way the page was opened (?canvas= or ?board=).
  const canvasId = canvasOf(await getBoard(page.request, boardId));
  const title = page.getByTestId(`board-frame-${boardId}`).locator('.board-frame-title');
  return dragThereAndBack(page, canvasId, title, '.board-frame-title', `the title bar of ${boardId}`);
}

/**
 * Drags an area by its title band 200 px to the right (or `towards` the left, where a board to its right would be in
 * the way: the server refuses an area over a loose board), lets go, and drags it back, like `dragFrame`. Each drag must
 * be one real `area.move` of that area by the screen drag ÷ zoom (±1 canvas unit), the last entry of the canvas change
 * log. After the first drag the area and each of its boards are displaced by that delta, in the server's doc and on
 * screen; after the second they are back. Returns the frame times of both drags.
 */
export async function dragArea(
  page: Page,
  canvasId: Id,
  areaId: Id,
  towards: 'right' | 'left' = 'right',
): Promise<number[]> {
  const title = page.getByTestId(`area-${areaId}`).locator('.area-title');
  const zoom = (await viewport(page)).zoom;
  const start = await getCanvas(page.request, canvasId);
  const area = start.areas.find((a) => a.id === areaId)!;
  const members = Object.keys(start.placements).filter((id) => start.placements[id]!.areaId === areaId);
  expect(members.length, `area ${areaId} has boards`).toBeGreaterThan(0);
  const onScreen = async () => {
    const out: Record<string, { x: number; y: number }> = {};
    for (const id of [areaId, ...members]) {
      const box = (await page.getByTestId(id === areaId ? `area-${id}` : `board-frame-${id}`).boundingBox())!;
      out[id] = { x: box.x, y: box.y };
    }
    return out;
  };
  const screenAt = await onScreen();
  /** Where the area and its boards are, in the doc and on screen, `dx` canvas units right of where they started. */
  const expectDisplaced = async (dx: number, label: string) => {
    const doc = await getCanvas(page.request, canvasId);
    const now = doc.areas.find((a) => a.id === areaId)!;
    expect({ x: now.x, y: now.y }, `${label}: area ${areaId} in the doc`).toEqual({ x: area.x + dx, y: area.y });
    for (const id of members) {
      const was = start.placements[id]!;
      expect({ x: doc.placements[id]!.x, y: doc.placements[id]!.y }, `${label}: board ${id} in the doc`).toEqual({
        x: was.x + dx,
        y: was.y,
      });
    }
    // On screen it settles after the write's round trip: poll until every box is where the doc says.
    await expect
      .poll(
        async () => {
          const now = await onScreen();
          return Object.keys(now).every(
            (id) =>
              Math.abs(now[id]!.x - (screenAt[id]!.x + dx * zoom)) <= 1.5 &&
              Math.abs(now[id]!.y - screenAt[id]!.y) <= 1.5,
          );
        },
        { message: `${label}: the area and its frames on screen` },
      )
      .toBe(true);
  };
  let moved = 0;
  return dragThereAndBack(
    page,
    canvasId,
    title,
    '.area-title',
    `the band of area ${areaId}`,
    towards === 'right' ? 1 : -1,
    async (sign) => {
      const last = (await canvasChanges(page.request, canvasId)).at(-1)!;
      expect(last.command.type, 'the drop was an area.move').toBe('area.move');
      const cmd = last.command as Extract<CanvasCommand, { type: 'area.move' }>;
      const inv = last.inverse as Extract<CanvasCommand, { type: 'area.move' }>;
      expect(cmd.areaId).toBe(areaId);
      expect(Math.abs(cmd.x - inv.x - (sign * 200) / zoom), `moved ${cmd.x - inv.x} units`).toBeLessThanOrEqual(1);
      expect(cmd.y, 'not up or down').toBe(inv.y);
      moved += cmd.x - inv.x;
      await expectDisplaced(moved, moved === 0 ? 'back' : 'there');
    },
  );
}

const DRAG_START_PX = 2;

/**
 * Presses a free point of `handle` well inside the pane, 200 px `first` way, lets go, and back; `afterLeg` checks
 * each written drop. `selector` matches `handle`'s element in the page: the free point is found inside `evaluate`,
 * where the Locator does not exist.
 */
async function dragThereAndBack(
  page: Page,
  canvasId: Id,
  handle: Locator,
  selector: string,
  what: string,
  first: 1 | -1 = 1,
  afterLeg?: (sign: number) => Promise<void>,
): Promise<number[]> {
  const times: number[] = [];
  for (const sign of [first, -first]) {
    const grab = await handle.evaluate(
      (el, { sign, selector }) => {
        const pane = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const y = r.top + r.height / 2;
        if (y < pane.top + 60 || y > pane.bottom - 60) return null;
        // Room for the 200 px either way, 80 px clear of the pane's edges.
        const left = Math.max(r.left + 10, pane.left + 80 + (sign < 0 ? 200 : 0));
        const right = Math.min(r.right - 10, pane.right - 80 - (sign > 0 ? 200 : 0));
        for (let x = left; x <= right; x += 10) {
          // Not on a control in it (a frame's owner chip): a press there never drags.
          const at = document.elementFromPoint(x, y);
          if (at?.closest(selector) === el && !at.closest('.nodrag')) return { x, y };
        }
        return null;
      },
      { sign, selector },
    );
    expect(grab, `no free spot on ${what} to drag from`).not.toBeNull();
    const { x, y } = grab!;
    const known = await canvasVersion(page, canvasId);
    await page.mouse.move(x, y);
    times.push(
      ...(await frameTimes(page, async () => {
        await page.mouse.down();
        // React Flow starts a node drag once the pointer is past its 1 px threshold, from where the pointer is then:
        // the move that crosses it does not count. A short first move starts it, so the node goes the full 200 px.
        await page.mouse.move(x + sign * DRAG_START_PX, y);
        await nextFrame(page);
        for (let i = 1; i <= STEPS; i++) {
          await page.mouse.move(x + sign * DRAG_START_PX + (sign * 200 * i) / STEPS, y);
          await nextFrame(page);
        }
        await page.mouse.up();
        await nextFrame(page);
      })),
    );
    await expect.poll(() => canvasVersion(page, canvasId), { message: 'the drop was written' }).toBe(known + 1);
    await afterLeg?.(sign);
  }
  return times;
}
