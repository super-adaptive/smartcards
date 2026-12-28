// The aggregation world (e2e/aggregation.spec.ts, e2e/board-tiles.spec.ts), on the login server (access project): a canvas
// of its own with six boards, placed over REST by the admin: Product's four in a 2x2 block (the area `a-product`),
// Platform's to their right (`a-platform`) and a sixth, Acme's, below in no area. Each board has two lanes, 6-8 cards over
// the default statuses, three value cards (one achieved) and one `blocks` relation; one active `blocks` link runs from an
// open card of Infra to an open card of Search (F21).
//
// Zoom (CARD_W = 200): Fit canvas lands near 0.2 (boards); a zoom below 0.135 is the board-tile level (30 px of card
// width less 10 %), left again at 0.165 (10 % hysteresis); below 0.081 the area level (18 px less 10 %), left at 0.099.
import { expect, type Locator, type Page } from '@playwright/test';
import type { Command } from '../src/shared/types';
import { actor, canvasCommand, type Identity, placeAt, post, seedAreaAs, signIn } from './access-helpers';
import { cameraSettled, frame, uniqueBoardId, viewport } from './helpers';

export const ERIN: Identity = { sub: 'agg-erin', name: 'Erin Editor' }; // edits Search boards
export const VIC: Identity = { sub: 'agg-vic', name: 'Vic Viewer' }; // only looks

export const PRODUCT = 'a-product';
/** Inside the area level's band: below 0.081, above MIN_ZOOM (0.05). */
export const AREA_ZOOM = 0.075;
export const PLATFORM = 'a-platform';

/** Frames are about 1,756 px wide and 630 px tall; the block's boards sit 2,000 apart across and 800 down. */
export const BOARDS = [
  { key: 'search-1', at: [0, 0] },
  { key: 'search-2', at: [2000, 0] },
  { key: 'accounts-1', at: [0, 800] },
  { key: 'product-0', at: [2000, 800] },
  { key: 'infra-1', at: [4400, 0] },
  { key: 'acme-0', at: [0, 1800] },
] as const;
export type Key = (typeof BOARDS)[number]['key'];

const STATUSES = ['in-progress', 'not-started', 'blocked', 'needs-decision', 'done'];

export interface World {
  canvasId: string;
  /** Board ids by key. */
  id: Record<Key, string>;
}

export const send = (page: Page, boardId: string, command: Command, as: unknown = actor) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor: as });

/** Fills one board: two lanes, 6-8 cards (c1 in progress and c3 not started, so both are open), one relation, goals. */
async function fill(admin: Page, boardId: string, index: number) {
  await send(admin, boardId, { type: 'lane.create', lane: { id: 'lane-1', title: 'First lane' } });
  await send(admin, boardId, { type: 'lane.create', lane: { id: 'lane-2', title: 'Second lane' } });
  const count = 6 + (index % 3);
  for (let k = 0; k < count; k++) {
    const statusId =
      k === 0 ? 'in-progress' : k === 2 ? 'not-started' : (STATUSES[(k + index) % STATUSES.length] as string);
    await send(admin, boardId, {
      type: 'card.create',
      card: {
        id: `c${k + 1}`,
        laneId: k % 2 === 0 ? 'lane-1' : 'lane-2',
        title: `Card ${k + 1}`,
        statusId,
        x: 40 + 220 * Math.floor(k / 2),
        y: 60,
      },
    });
  }
  await send(admin, boardId, { type: 'relation.add', relation: { typeId: 'blocks', from: 'c1', to: 'c2' } });
  for (const [laneId, id] of [
    ['lane-1', 'v1'],
    ['lane-1', 'v2'],
    ['lane-2', 'v3'],
  ] as const) {
    await send(admin, boardId, { type: 'valueCard.add', laneId, valueCard: { id, title: `Goal ${id} of ${boardId}` } });
  }
  await send(admin, boardId, { type: 'valueCard.setAchieved', laneId: 'lane-1', valueCardId: 'v1', achieved: true });
}

/** A canvas of its own with six full boards, an area for Product's and one for Platform's, and the link. */
export async function makeWorld(admin: Page, prefix: string): Promise<World> {
  const canvasId = uniqueBoardId(prefix);
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const id = Object.fromEntries(BOARDS.map((b) => [b.key, `${canvasId}-${b.key}`])) as Record<Key, string>;
  for (const b of BOARDS) {
    await post(admin, '/api/boards', { id: id[b.key], title: b.key, canvasId });
  }
  await Promise.all(BOARDS.map((b, i) => fill(admin, id[b.key], i)));
  // The server placed the frames in a row; stage them far apart first so no final place is taken by one not yet moved.
  for (const [i, b] of BOARDS.entries()) await placeAt(admin, canvasId, id[b.key], i * 2000, 30_000);
  for (const b of BOARDS) await placeAt(admin, canvasId, id[b.key], b.at[0], b.at[1]);
  await seedAreaAs(admin, canvasId, { id: PRODUCT, title: 'Product' }, [
    id['search-1'],
    id['search-2'],
    id['accounts-1'],
    id['product-0'],
  ]);
  await seedAreaAs(admin, canvasId, { id: PLATFORM, title: 'Platform' }, [id['infra-1']]);
  await canvasCommand(admin, canvasId, {
    type: 'link.add',
    link: {
      typeId: 'blocks',
      from: { boardId: id['infra-1'], cardId: 'c1' },
      to: { boardId: id['search-1'], cardId: 'c3' },
    },
    via: 'from',
  });
  return { canvasId, id };
}

/** Signs `who` in on a wide page (a context made by `signIn` has the default size). */
export async function signInWide(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
  who: Identity,
) {
  const page = await signIn(browser, baseURL, request, who);
  await page.setViewportSize({ width: 1600, height: 900 });
  return page;
}

/** Opens the canvas fitted: every frame is drawn (boards, level 0). */
export async function openFitted(page: Page, w: World) {
  await page.goto(`/?board=${w.id['search-1']}`);
  await expect(frame(page, w.id['search-1'])).toBeVisible();
  await page.getByRole('button', { name: 'Fit canvas' }).click();
  await cameraSettled(page);
  expect((await viewport(page)).zoom, 'Fit canvas stays above the first level').toBeGreaterThan(0.17);
  await expect(page.getByTestId('rollup-level')).toBeVisible();
}

export const chip = (page: Page) => page.getByTestId('rollup-level');
export const chipLabel = (page: Page) => chip(page).locator('.rollup-level-label');
export const tile = (page: Page, areaId: string) => page.getByTestId(`rollup-tile-${areaId}`);
export const boardTile = (page: Page, boardId: string) => page.getByTestId(`board-tile-${boardId}`);
export const totals = (areaId: string) => `rollup-totals-${areaId}`;

/**
 * Waits for the level shown (1 board tiles, 2 areas; null: boards) and, for a tile (a board id at 1, an area id at 2),
 * for its fade-in to end.
 */
export async function atLevel(page: Page, depth: 1 | 2 | null, firstTile?: string) {
  if (depth === null) await expect(chip(page)).not.toHaveAttribute('data-depth', /.*/);
  else await expect(chip(page)).toHaveAttribute('data-depth', String(depth));
  if (firstTile) await expect((depth === 1 ? boardTile : tile)(page, firstTile)).toHaveCSS('opacity', '1');
}

/**
 * Pins the level shown and fits the canvas (near 0.2): every tile is then large enough for its richest layout, so its
 * rows and figures are drawn. At the level's own zooms a tile shows only what fits (a bar or a total at the smallest).
 */
export async function pinAndFit(page: Page) {
  const depth = await chip(page).getAttribute('data-depth');
  await page.getByTestId('rollup-pin').click();
  await expect(chipLabel(page)).toHaveText(/^Pinned: /);
  await page.keyboard.press('Shift+Digit0');
  await cameraSettled(page);
  await expect(chip(page)).toHaveAttribute('data-depth', depth as string);
}

/** Whether an element's own content is drawn whole: not cut by its box, and not squeezed to nothing. */
export const whole = (l: Locator) =>
  l.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width > 0);

/** The pane's box on screen. */
export async function paneOf(page: Page) {
  return (await page.locator('.react-flow').boundingBox()) as { x: number; y: number; width: number; height: number };
}

/**
 * Scrolls the canvas until `target`'s point at (`fx`, `fy`) of its box (fractions; the centre by default) is at the
 * pane's point (`px`, `py`) in px from its top-left (its centre by default). A wheel pans by a share of its delta, so the
 * share is measured on the way.
 */
export async function panTo(
  page: Page,
  target: Locator,
  at: { fx?: number; fy?: number; px?: number; py?: number } = {},
) {
  const pane = await paneOf(page);
  const goal = { x: pane.x + (at.px ?? pane.width / 2), y: pane.y + (at.py ?? pane.height / 2) };
  const offset = async () => {
    const box = (await target.boundingBox()) as { x: number; y: number; width: number; height: number };
    return { dx: box.x + box.width * (at.fx ?? 0.5) - goal.x, dy: box.y + box.height * (at.fy ?? 0.5) - goal.y };
  };
  let gain = 1;
  let d = await offset();
  for (let i = 0; i < 8; i++) {
    if (Math.abs(d.dx) < 4 && Math.abs(d.dy) < 4) return;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.mouse.wheel(d.dx * gain, d.dy * gain);
    await cameraSettled(page);
    const next = await offset();
    const [was, now] = Math.abs(d.dx) > Math.abs(d.dy) ? [d.dx, next.dx] : [d.dy, next.dy];
    if (Math.abs(was - now) > 1) gain *= was / (was - now);
    d = next;
  }
  throw new Error(`the canvas did not pan to the target: ${d.dx.toFixed(1)}, ${d.dy.toFixed(1)} px off`);
}

/**
 * Narrows the window so the pane minus its insets (12 px left and right, 56 above for the toolbar, 72 below for the
 * zoom controls) is `w` x `h` px: a tile larger than that lays out in exactly that box, at the pane's inset corner.
 */
export async function paneInsetTo(page: Page, w: number, h: number) {
  await page.setViewportSize({ width: w + 24, height: h + 128 });
  await expect.poll(async () => Math.round((await paneOf(page)).width)).toBe(w + 24);
}

/** One fitted tile as the page draws it: its layout, its box in screen px and whatever spills out of it. */
export interface TileFit {
  id: string;
  layout: string;
  w: number;
  h: number;
  spills: string[];
}

/**
 * Every fitted tile in the DOM (`[data-layout]`) and what spills: the box scrolling either way, and any element (other
 * than text inside an ellipsis) reaching past its nearest clipping ancestor within the box, or the box past its tile.
 */
export function tileFits(page: Page): Promise<TileFit[]> {
  return page.evaluate(() => {
    const EPS = 0.5;
    const out: TileFit[] = [];
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}.${[
        ...el.classList,
      ].join('.')} "${(el.textContent ?? '').slice(0, 30)}"`;
    const past = (r: DOMRect, c: DOMRect) =>
      r.left < c.left - EPS || r.right > c.right + EPS || r.top < c.top - EPS || r.bottom > c.bottom + EPS;
    for (const tile of document.querySelectorAll<HTMLElement>('[data-layout]')) {
      const box = tile.querySelector<HTMLElement>(':scope > .rollup-fit');
      if (!box) continue;
      const spills: string[] = [];
      if (box.scrollHeight > box.clientHeight)
        spills.push(`box scrolls down: ${box.scrollHeight} > ${box.clientHeight}`);
      if (box.scrollWidth > box.clientWidth) spills.push(`box scrolls across: ${box.scrollWidth} > ${box.clientWidth}`);
      const b = box.getBoundingClientRect();
      if (past(b, tile.getBoundingClientRect())) spills.push('box past its tile');
      for (const el of box.querySelectorAll<HTMLElement>('*')) {
        // Text cut with an ellipsis may run on inside its own box; that box is checked.
        const cut = el.parentElement?.closest('[style*="text-overflow"]');
        if (cut && box.contains(cut)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        let clip: HTMLElement = box;
        for (let p = el.parentElement; p && p !== box; p = p.parentElement) {
          if (getComputedStyle(p).overflow !== 'visible') {
            clip = p;
            break;
          }
        }
        if (past(r, clip.getBoundingClientRect())) {
          const c = clip.getBoundingClientRect();
          spills.push(
            `${name(el)} [${r.left.toFixed(1)},${r.top.toFixed(1)} ${r.width.toFixed(1)}x${r.height.toFixed(1)}] past ${name(clip)} [${c.left.toFixed(1)},${c.top.toFixed(1)} ${c.width.toFixed(1)}x${c.height.toFixed(1)}]`,
          );
        }
      }
      out.push({
        id: tile.dataset.testid as string,
        layout: tile.dataset.layout as string,
        w: Math.round(b.width),
        h: Math.round(b.height),
        spills,
      });
    }
    return out;
  });
}

/** Opens a canvas on `boardId` at Close; the top of the lanes opens under the toolbar, so a wheel brings them down. */
export async function openAtClose(page: Page, boardId: string) {
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, -200);
  await cameraSettled(page);
}

/** A card's face on a board of a canvas (test ids repeat across boards; node ids are namespaced). */
export function cardNodeFace(page: Page, boardId: string, cardId: string) {
  return page.locator(`.react-flow__node[data-id="${boardId}/${cardId}"]`).getByTestId(`card-${cardId}`);
}
