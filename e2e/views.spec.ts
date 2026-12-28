// Views (#14) in a real browser. Personal views and scopes need accounts, so this runs on the login server
// (e2e/access-server.ts, the seeded org admin as `--admin`), which also seeds a stage-1 board with saved views on canvas
// `legacy-views` before it opens its store.

import type { CanvasChangeEntry, CanvasDoc } from '../src/shared/canvas';
import { FRAME_MARGIN, FRAME_TITLE_H } from '../src/shared/layout';
import type { Board } from '../src/shared/types';
import type { View } from '../src/shared/views';
import {
  ADMIN,
  actor,
  addBoard,
  addBoardAdmin,
  addView,
  type Identity,
  jump,
  myViews,
  openBoard,
  openPicker,
  post,
  seedAreaAs,
  signIn,
  viewportCentre,
} from './access-helpers';
import { type Browser, expect, type Locator, type Page, test } from './fixtures';
import { area, areaTitle, cameraSettled, uniqueBoardId, viewport } from './helpers';

const VIC: Identity = { sub: 'views-vic', name: 'Vic Viewer' };
const ERIN: Identity = { sub: 'views-erin', name: 'Erin Editor' };
const DANA: Identity = { sub: 'views-dana', name: 'Dana Admin' };

const boardCommand = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });
const canvasDoc = async (page: Page, canvasId: string) =>
  (await (await page.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;
const viewNamed = async (page: Page, canvasId: string, name: string) => {
  const view = (await canvasDoc(page, canvasId)).views.find((v) => v.name === name);
  if (!view) throw new Error(`no view ${name}`);
  return view;
};

/** A canvas of its own with `boardIds` on it (each with lane-1 and card c1, in progress), made by the admin. */
async function canvasWith(admin: Page, prefix: string, boardIds: string[] = ['a']) {
  const canvasId = uniqueBoardId(prefix);
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const ids = boardIds.map((b) => `${canvasId}-${b}`);
  for (const boardId of ids) await addBoard(admin, { canvasId, boardId });
  return { canvasId, ids };
}

const openFilters = (page: Page) => page.getByRole('button', { name: /^Filters/ }).click();
const filtersButton = (page: Page) => page.getByRole('button', { name: /^Filters/ });
const chip = (page: Page, name: RegExp) =>
  page.getByRole('group', { name: 'Filters', exact: true }).getByRole('button', { name });

/** The text of every option of a select in the picker's save form. */
const optionsOf = (picker: Locator, label: 'Share with' | 'Frame') =>
  picker.getByLabel(label, { exact: true }).locator('option').allTextContents();

/** Saves the current view from the open picker: a name, then the Frame and Share with options by their text. */
async function saveView(picker: Locator, name: string, choose: { frame?: string; share?: string } = {}) {
  if (choose.frame) await picker.getByLabel('Frame', { exact: true }).selectOption({ label: choose.frame });
  if (choose.share) await picker.getByLabel('Share with', { exact: true }).selectOption({ label: choose.share });
  await picker.getByLabel('View name').fill(name);
  await picker.getByLabel('View name').press('Enter');
  await expect(picker.getByText(name, { exact: true })).toBeVisible();
}

/** Moves the mouse over the pane's centre (wheel events go where the mouse is). */
async function overPane(page: Page) {
  const pane = await page.locator('.react-flow').boundingBox();
  if (!pane) throw new Error('no canvas pane');
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  return pane;
}

/** ⌘-wheel zooms (by 2^(-dy·0.002)), a plain wheel pans; then the camera settles. */
async function zoomAndPan(page: Page, zoomDy: number, pan: { x: number; y: number }) {
  await overPane(page);
  await page.keyboard.down('Meta');
  await page.mouse.wheel(0, zoomDy);
  await page.keyboard.up('Meta');
  await page.mouse.wheel(pan.x, pan.y);
  await cameraSettled(page);
}

/** Records the viewport on every animation frame, and the frame count at the next click, in the page. */
async function recordFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { frames_: { x: number; y: number; zoom: number }[]; clickAt: number };
    w.frames_ = [];
    w.clickAt = -1;
    const el = document.querySelector('.react-flow__viewport') as HTMLElement;
    window.addEventListener('click', () => (w.clickAt = w.frames_.length), { capture: true, once: true });
    const tick = () => {
      const m = new DOMMatrix(getComputedStyle(el).transform);
      w.frames_.push({ x: m.e, y: m.f, zoom: m.a });
      if (w.frames_.length < 600) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const recorded = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { frames_: { x: number; y: number; zoom: number }[]; clickAt: number };
    return { frames: w.frames_, clickAt: w.clickAt };
  });

/** Every page error and console error of a page, from now on. */
function errorsOf(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

async function signInAll(browser: Browser, baseURL: string | undefined, request: Parameters<typeof signIn>[2]) {
  return {
    admin: await signIn(browser, baseURL, request, ADMIN),
    vic: await signIn(browser, baseURL, request, VIC),
    erin: await signIn(browser, baseURL, request, ERIN),
    dana: await signIn(browser, baseURL, request, DANA),
  };
}

test('a personal view saves position, zoom and filter, jumps back, and nobody else sees it', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, vic, erin } = await signInAll(browser, baseURL, request);
  const { canvasId, ids } = await canvasWith(admin, 'vw-mine');
  const boardId = ids[0] as string;
  await boardCommand(admin, boardId, {
    type: 'card.create',
    card: { id: 'c2', laneId: 'lane-1', title: 'Finished', statusId: 'done', x: 340, y: 60 },
  });

  await openBoard(vic, boardId);
  await expect(vic.getByTestId('card-c2')).toBeVisible();
  await zoomAndPan(vic, 400, { x: 120, y: 80 }); // about half, and no preset
  await openFilters(vic);
  await chip(vic, /Done/).click();
  await expect(vic.getByTestId('card-c2')).toHaveCount(0);
  await expect(filtersButton(vic)).toHaveText('Filters (1)');
  const saved = await viewportCentre(vic);
  expect(saved.zoom).toBeGreaterThan(0.4);
  expect(saved.zoom).toBeLessThan(0.6);

  const picker = await openPicker(vic);
  await expect(picker.getByLabel('Share with', { exact: true }).locator('option:checked')).toHaveText('Just me');
  await expect(picker.getByLabel('Frame', { exact: true }).locator('option:checked')).toHaveText('Exact position');
  await expect(picker.getByLabel('Include filters')).toBeChecked();
  await saveView(picker, 'My corner');
  await expect(vic.getByTestId('view-section-mine')).toContainText('My corner');
  await vic.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);

  // Somewhere else, unfiltered; then V and 1.
  await vic.keyboard.press('Shift+Digit0');
  await cameraSettled(vic);
  await chip(vic, /Done/).click();
  await expect(filtersButton(vic)).toHaveText('Filters');
  expect(Math.abs((await viewportCentre(vic)).x - saved.x)).toBeGreaterThan(20);
  await openPicker(vic);
  await vic.keyboard.press('1');
  await expect(vic.getByTestId('view-picker')).toHaveCount(0);
  await cameraSettled(vic);
  const back = await viewportCentre(vic);
  expect(Math.abs(back.x - saved.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(back.y - saved.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(back.zoom - saved.zoom)).toBeLessThanOrEqual(0.001);
  await expect(filtersButton(vic)).toHaveText('Filters (1)');
  await expect(vic.getByTestId('card-c2')).toHaveCount(0);

  await vic.reload();
  await expect(vic.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await expect(await openPicker(vic)).toContainText('My corner');
  expect((await myViews(vic, canvasId)).map((v) => v.name)).toEqual(['My corner']);

  // Erin, on the same canvas, has none of it.
  await openBoard(erin, boardId);
  const hers = await openPicker(erin);
  await expect(hers).toContainText('No views yet');
  await expect(hers.getByText('My corner')).toHaveCount(0);
  expect(await myViews(erin, canvasId)).toEqual([]);
});

test('a board admin shares a board view and every reader sees it live', async ({ browser, baseURL, request }) => {
  const { admin, vic, erin, dana } = await signInAll(browser, baseURL, request);
  const canvasId = uniqueBoardId('vw-team');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const [a, b] = [`${canvasId}-a`, `${canvasId}-b`];
  await addBoard(admin, { canvasId, boardId: a });
  await addBoard(admin, { canvasId, boardId: b });
  // Dana is a board admin of a, not of b.
  await addBoardAdmin(admin, a, DANA);

  // Vic's picker is open on a before Dana saves.
  await openBoard(vic, a);
  const vics = await openPicker(vic);
  await expect(vics).toContainText('No views yet');

  await openBoard(dana, a);
  const picker = await openPicker(dana);
  expect(await optionsOf(picker, 'Share with')).toEqual(['Just me', `Board "${a}"`]);
  await saveView(picker, 'A standup', { frame: `Board "${a}"`, share: `Board "${a}"` });
  await expect(dana.getByTestId('view-section-board')).toContainText('A standup');
  const view = await viewNamed(admin, canvasId, 'A standup');
  expect(view.scope).toEqual({ kind: 'board', boardId: a });
  expect(view.target).toEqual({ kind: 'board', id: a });
  expect(view.createdBy.by).toMatchObject({ kind: 'person' });

  // Vic sees it without a reload, and may only jump to it.
  const row = vic.getByTestId(`view-row-${view.id}`);
  await expect(vic.getByTestId('view-section-board')).toContainText('A standup');
  await expect(row).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);

  // Erin, who edits a (everyone may), sees it and can't change it.
  await openBoard(erin, a);
  await openPicker(erin);
  await expect(erin.getByTestId('view-section-board')).toContainText('A standup');
  await expect(erin.getByTestId(`view-row-${view.id}`)).toBeVisible();
  await expect(erin.getByTestId(`view-row-${view.id}`).getByRole('button')).toHaveCount(0);
  const refused = await erin.request.post(`/api/canvases/${canvasId}/commands`, {
    data: { command: { type: 'view.update', viewId: view.id, scope: view.scope, patch: { name: 'Mine' } }, actor },
  });
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain('your role does not allow this');

  // On b, which she does not run, Dana may only keep views for herself.
  await dana.keyboard.press('Escape');
  await openBoard(dana, b);
  expect(await optionsOf(await openPicker(dana), 'Share with')).toEqual(['Just me']);
});

test("area and canvas views are a canvas admin's", async ({ browser, baseURL, request }) => {
  const { admin, vic, dana } = await signInAll(browser, baseURL, request);
  const { canvasId, ids } = await canvasWith(admin, 'vw-wide');
  const boardId = ids[0] as string;
  await addBoardAdmin(admin, boardId, DANA);
  await seedAreaAs(admin, canvasId, { id: 'north', title: 'North' }, [boardId]);

  await openBoard(admin, boardId);
  let picker = await openPicker(admin);
  expect(await optionsOf(picker, 'Share with')).toEqual(['Just me', `Board "${boardId}"`, 'Area "North"', 'Canvas']);
  await saveView(picker, 'North look', { frame: 'Area "North"', share: 'Area "North"' });
  await admin.keyboard.press('Escape');
  picker = await openPicker(admin);
  await saveView(picker, 'Everything', { share: 'Canvas' });
  expect((await canvasDoc(admin, canvasId)).views.map((v) => [v.name, v.scope])).toEqual([
    ['North look', { kind: 'area', areaId: 'north' }],
    ['Everything', { kind: 'canvas' }],
  ]);

  for (const reader of [vic, dana]) {
    await openBoard(reader, boardId);
    await openPicker(reader);
    await expect(reader.getByTestId('view-section-area')).toContainText('North look');
    await expect(reader.getByTestId('view-section-canvas')).toContainText('Everything');
  }
  // Dana is a board admin of the board, not a canvas admin: no Area or Canvas to share with, and the server agrees.
  expect(await optionsOf(dana.getByTestId('view-picker'), 'Share with')).toEqual(['Just me', `Board "${boardId}"`]);
  const res = await dana.request.post(`/api/canvases/${canvasId}/commands`, {
    data: {
      command: {
        type: 'view.add',
        view: { name: 'Mine now', target: { kind: 'board', id: boardId }, filter: null, scope: { kind: 'canvas' } },
      },
      actor,
    },
  });
  expect(res.status()).toBe(403);
  expect(await res.text()).toContain('your role does not allow this');
});

test('a view whose area was removed is hidden rather than broken, and undo brings it back', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, vic } = await signInAll(browser, baseURL, request);
  const { canvasId, ids } = await canvasWith(admin, 'vw-gone');
  const boardId = ids[0] as string;
  await seedAreaAs(admin, canvasId, { id: 'north', title: 'North' }, [boardId]);
  await boardCommand(admin, boardId, { type: 'lane.create', lane: { id: 'lane-2', title: 'Empty lane' } });
  const vicErrors = errorsOf(vic);

  await openBoard(admin, boardId);
  const picker = await openPicker(admin);
  await saveView(picker, 'North', { frame: 'Area "North"', share: 'Canvas' });
  await admin.keyboard.press('Escape');
  const north = await viewNamed(admin, canvasId, 'North');
  const lane = await addView(admin, canvasId, {
    name: 'Empty lane',
    target: { kind: 'lane', boardId, laneId: 'lane-2' },
    filter: null,
    scope: { kind: 'canvas' },
  });
  // Nowhere near the board: where the camera goes before each jump that has to prove itself.
  await addView(admin, canvasId, {
    name: 'Away',
    target: { kind: 'viewport', x: 6000, y: 6000, zoom: 1 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  /** Jumps to "Away" and checks `there` is out of view, then jumps to `name`. */
  const jumpFromAway = async (name: string, there: Locator) => {
    await openPicker(admin);
    await jump(admin, 'Away');
    await expect(there).not.toBeInViewport();
    await openPicker(admin);
    await jump(admin, name);
  };

  await openBoard(vic, boardId);
  await openPicker(vic);
  await expect(vic.getByTestId(`view-row-${north.id}`)).toBeVisible();
  await expect(vic.getByTestId(`view-row-${lane.id}`)).toBeVisible();

  // The admin removes the area: Vic's open picker drops the view, without an error, and his camera stays put.
  await cameraSettled(vic); // Close, pressed by openBoard, animates
  const vicCamera = await viewport(vic);
  await admin.keyboard.press('Shift+Digit0'); // the area's band is above the board, out of view at Close
  await cameraSettled(admin);
  await areaTitle(admin, 'north').click();
  await admin.getByTestId('area-editor').getByTestId('delete-area').click();
  await expect(area(admin, 'north')).toHaveCount(0);
  await expect(vic.getByTestId(`view-row-${north.id}`)).toHaveCount(0);
  await expect(vic.getByTestId('view-unavailable')).toHaveCount(0);
  expect(await viewport(vic)).toEqual(vicCamera);
  const unavailable = async () => {
    await openPicker(admin);
    await expect(admin.getByTestId('view-unavailable')).toBeVisible();
  };
  await unavailable();
  await expect(admin.getByTestId(`view-reason-${north.id}`)).toHaveText('area removed');
  await expect(admin.getByTestId('view-unavailable')).toContainText('Unavailable (1)');
  await admin.keyboard.press('Escape');

  // Undo brings the area back, and the view jumps again.
  await admin.keyboard.press('Meta+z');
  await expect(area(admin, 'north')).toBeVisible();
  await expect(vic.getByTestId(`view-row-${north.id}`)).toBeVisible();
  await jumpFromAway('North', area(admin, 'north'));
  await expect(area(admin, 'north')).toBeInViewport({ ratio: 1 });
  const fitted = await admin.locator('.react-flow').boundingBox();
  const box = await area(admin, 'north').boundingBox();
  if (!fitted || !box) throw new Error('no pane or area');
  expect(Math.max(box.width / fitted.width, box.height / fitted.height)).toBeGreaterThan(0.8);

  // The same for a lane view after its lane is deleted.
  await openPicker(admin);
  await jump(admin, 'Empty lane'); // the lane, fitted, with its Delete lane in view
  const laneHeader = admin.getByTestId('lane-lane-2');
  await laneHeader.getByRole('button', { name: 'Delete lane' }).click();
  await laneHeader.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(admin.getByTestId('lane-lane-2')).toHaveCount(0);
  await expect(vic.getByTestId(`view-row-${lane.id}`)).toHaveCount(0);
  await unavailable();
  await expect(admin.getByTestId(`view-reason-${lane.id}`)).toHaveText('lane removed');
  await admin.keyboard.press('Escape');
  await admin.keyboard.press('Meta+z');
  await expect(admin.getByTestId('lane-lane-2')).toBeVisible();
  await expect(vic.getByTestId(`view-row-${lane.id}`)).toBeVisible();
  await openPicker(admin);
  await expect(admin.getByTestId(`view-row-${lane.id}`)).toBeVisible();
  await expect(admin.getByTestId('view-unavailable')).toHaveCount(0);
  await admin.keyboard.press('Escape');
  await jumpFromAway('Empty lane', admin.getByTestId('lane-lane-2'));
  await expect(admin.getByTestId('lane-lane-2').getByRole('button', { name: 'Delete lane' })).toBeInViewport();
  const lanePane = await admin.locator('.react-flow').boundingBox();
  const laneBox = await admin.getByTestId('lane-lane-2').boundingBox();
  if (!lanePane || !laneBox) throw new Error('no pane or lane');
  expect(Math.max(laneBox.width / lanePane.width, laneBox.height / lanePane.height)).toBeGreaterThan(0.8);
  expect(vicErrors).toEqual([]);
});

test('saved views from before PR 6 still jump and filter after the migration', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const canvasId = 'legacy-views';
  const boardId = 'legacy-views-board';
  await admin.goto(`/?canvas=${canvasId}`);
  await expect(admin.getByTestId('card-done-1')).toBeAttached();
  await openPicker(admin);
  const section = admin.getByTestId('view-section-board');
  await expect(section).toContainText('No done');
  await expect(section).toContainText('Overview');

  await jump(admin, 'No done');
  await expect(admin.getByTestId('card-done-1')).toHaveCount(0);
  await expect(admin.getByTestId('card-done-2')).toHaveCount(0);
  await expect(admin.getByTestId('card-open-1')).toBeVisible();
  await expect(filtersButton(admin)).toHaveText('Filters (1)');
  const vp = await viewport(admin);
  expect(vp.zoom).toBeCloseTo(0.5, 3);
  // The board is the canvas's only one, at (0, 0): its lanes start at the frame's margin, under its title bar.
  expect(Math.abs(vp.x + FRAME_MARGIN * vp.zoom)).toBeLessThanOrEqual(1);
  expect(Math.abs(vp.y + FRAME_TITLE_H * vp.zoom)).toBeLessThanOrEqual(1);

  // "Overview" fits the board as Fit board does.
  await openPicker(admin);
  await jump(admin, 'Overview');
  const overview = await viewport(admin);
  await admin.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(admin);
  await admin.getByRole('button', { name: 'Fit board' }).click();
  await cameraSettled(admin);
  const fit = await viewport(admin);
  expect(Math.abs(overview.x - fit.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(overview.y - fit.y)).toBeLessThanOrEqual(1);
  expect(overview.zoom).toBeCloseTo(fit.zoom, 3);

  const board = (await (await admin.request.get(`/api/boards/${boardId}`)).json()) as Board;
  expect(board.views).toEqual([]);
  const log = (await (await admin.request.get(`/api/canvases/${canvasId}/changes`)).json()) as CanvasChangeEntry[];
  const adds = log.filter((e) => e.command.type === 'view.add');
  expect(adds.map((e) => e.actor)).toEqual([
    { kind: 'agent', agentId: 'migration', initiative: 'self' },
    { kind: 'agent', agentId: 'migration', initiative: 'self' },
  ]);
  expect(adds.map((e) => (e.command as { view: View }).view.id)).toEqual([`${boardId}.no-done`, `${boardId}.overview`]);
});

test('two admins edit at once and both edits land', async ({ browser, baseURL, request }) => {
  const one = await signIn(browser, baseURL, request, ADMIN);
  const two = await signIn(browser, baseURL, request, ADMIN);
  const { canvasId, ids } = await canvasWith(one, 'vw-race');
  const boardId = ids[0] as string;
  await openBoard(one, boardId);
  await openBoard(two, boardId);

  // Both save at the same moment; both views are there.
  const [p1, p2] = [await openPicker(one), await openPicker(two)];
  await p1.getByLabel('Share with', { exact: true }).selectOption({ label: 'Canvas' });
  await p2.getByLabel('Share with', { exact: true }).selectOption({ label: 'Canvas' });
  await p1.getByLabel('View name').fill('Shared');
  await p2.getByLabel('View name').fill('Other');
  await Promise.all([p1.getByLabel('View name').press('Enter'), p2.getByLabel('View name').press('Enter')]);
  await expect
    .poll(async () => (await canvasDoc(one, canvasId)).views.map((v) => v.name).sort())
    .toEqual(['Other', 'Shared']);
  const shared = await viewNamed(one, canvasId, 'Shared');
  await one.keyboard.press('Escape');
  await two.keyboard.press('Escape');

  // Two moves elsewhere; then one renames "Shared" while two updates it to where two is.
  await zoomAndPan(two, 200, { x: 300, y: 150 });
  const there = await viewportCentre(two);
  await openPicker(one);
  await openPicker(two);
  await expect(one.getByTestId(`view-row-${shared.id}`)).toBeVisible();
  await expect(two.getByTestId(`view-row-${shared.id}`)).toBeVisible();
  await one.getByTestId(`view-row-${shared.id}`).getByRole('button', { name: 'Rename' }).click();
  await one.getByLabel('Rename view').fill('Shared standup');
  await Promise.all([
    one.getByLabel('Rename view').press('Enter'),
    two.getByTestId(`view-row-${shared.id}`).getByRole('button', { name: 'Update to current' }).click(),
  ]);
  await expect
    .poll(async () => {
      const v = (await canvasDoc(one, canvasId)).views.find((x) => x.id === shared.id);
      return v && v.target.kind === 'viewport' ? [v.name, Math.round(v.target.x), Math.round(v.target.y)] : null;
    })
    .toEqual(['Shared standup', Math.round(there.x), Math.round(there.y)]);
  await expect(two.getByTestId(`view-row-${shared.id}`)).toContainText('Shared standup');
});

test('V, 1–9 and Escape, and reduced motion jumps at once', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const { canvasId, ids } = await canvasWith(admin, 'vw-keys');
  const boardId = ids[0] as string;
  await openBoard(admin, boardId);

  // V in a card's title field is a v.
  const lane = await admin.getByTestId('lane-lane-1').boundingBox();
  if (!lane) throw new Error('no lane');
  await admin.mouse.move(lane.x + 700, lane.y + lane.height / 2);
  await admin.keyboard.press('n');
  const title = admin.locator('input.title-edit');
  await expect(title).toBeFocused();
  await admin.keyboard.type('v');
  await expect(title).toHaveValue('v');
  await expect(admin.getByTestId('view-picker')).toHaveCount(0);
  await admin.keyboard.press('Escape');
  await expect(title).toHaveCount(0);

  // A view to jump to: "Far corner", far from where the camera starts.
  await addView(admin, canvasId, {
    name: 'Far corner',
    target: { kind: 'viewport', x: 1600, y: 900, zoom: 0.5 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  // The toggle keeps the focus it had: Escape gives it back.
  await admin.getByTestId('views-button').click();
  const picker = admin.getByTestId('view-picker');
  await expect(picker.getByTestId('view-search')).toBeFocused();
  await admin.keyboard.type('Far');
  await admin.keyboard.press('1');
  await expect(picker.getByTestId('view-search')).toHaveValue('Far1');
  await expect(picker).toBeVisible();
  await admin.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(admin.getByTestId('views-button')).toBeFocused();

  const start = await viewport(admin);
  const target = { x: 0, y: 0, zoom: 0.5 };
  const pane = await admin.locator('.react-flow').boundingBox();
  if (!pane) throw new Error('no pane');
  target.x = pane.width / 2 - 1600 * 0.5;
  target.y = pane.height / 2 - 900 * 0.5;
  const near = (a: { x: number; y: number; zoom: number }, b: typeof a) =>
    Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.zoom - b.zoom) <= 0.001;

  // Animated: at least one frame lies strictly between where it started and the target.
  await openPicker(admin);
  await recordFrames(admin);
  await admin.getByTestId('view-picker').getByText('Far corner', { exact: true }).click();
  await cameraSettled(admin);
  expect(near(await viewport(admin), target)).toBe(true);
  const animated = await recorded(admin);
  expect(animated.clickAt).toBeGreaterThanOrEqual(0);
  const between = animated.frames
    .slice(animated.clickAt)
    .filter((f) => f.zoom < start.zoom - 0.001 && f.zoom > target.zoom + 0.001);
  expect(between.length).toBeGreaterThan(0);

  // Reduced motion: the first frame after the click is the target.
  await admin.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(admin);
  await admin.emulateMedia({ reducedMotion: 'reduce' });
  await openPicker(admin);
  await recordFrames(admin);
  await admin.getByTestId('view-picker').getByText('Far corner', { exact: true }).click();
  await cameraSettled(admin);
  const instant = await recorded(admin);
  expect(instant.clickAt).toBeGreaterThanOrEqual(0);
  const first = instant.frames[instant.clickAt];
  expect(first, 'a frame was drawn after the click').toBeDefined();
  expect(near(first as typeof target, target), JSON.stringify({ first, target })).toBe(true);
});
