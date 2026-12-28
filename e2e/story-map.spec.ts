// Story maps (#7) in a real browser, on the login server (e2e/access-server.ts, the seeded org admin as `--admin`): a release
// needs edit rights on two boards. Each test has a canvas of its own with a main board "Delivery" (lanes "Search",
// "Accounts", "Reports"), for its named editors only, and its story map beside it (columns "Saved searches" feeding
// Search and "Profile" feeding Accounts), which copies Delivery's access when it is made. Erin is a named editor of
// Delivery, Vic may only view; the story map is made by the admin over REST except in the first test.

import type { CanvasDoc } from '../src/shared/canvas';
import { UNPLACED_GAP } from '../src/shared/framePlacement';
import {
  boardFrameSize,
  boardLayout,
  boardTop,
  CARD_H,
  CARD_W,
  DEFAULT_HEADER_WIDTH,
  FRAME_MARGIN,
  FRAME_TITLE_H,
  GAP,
} from '../src/shared/layout';
import { SLOT_PITCH, slotX, slotY } from '../src/shared/storyMap';
import type { ChangeEntry, Command } from '../src/shared/types';
import {
  ADMIN,
  actor,
  addEditor,
  addStory,
  addStoryColumn,
  addView,
  boardOf,
  changesOf,
  type Identity,
  jump,
  makeStoryMap,
  openPicker,
  post,
  setEditing,
  signIn,
  slotsOf,
  userIdOf,
} from './access-helpers';
import { expect, type Locator, type Page, test } from './fixtures';
import { cameraSettled, cardNode, expectNoFrontOnBack, stillFor, uniqueBoardId, viewport } from './helpers';

test.setTimeout(90_000);

const boardCommand = (page: Page, boardId: string, command: Command) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });

const ERIN: Identity = { sub: 'story-erin', name: 'Erin Editor' }; // named editor of Delivery (and so of its story map)
const VIC: Identity = { sub: 'story-vic', name: 'Vic Viewer' }; // may only view
const HAL: Identity = { sub: 'story-hal', name: 'Hal Host' }; // named editor of the story map only

interface World {
  canvasId: string;
  main: string;
  map: string;
}

const LANES = [
  { id: 'search', title: 'Search' },
  { id: 'accounts', title: 'Accounts' },
  { id: 'reports', title: 'Reports' },
];

/** The main board's content width: narrow, so the main board and its story map fit one page of 2,400 px at Close. */
const MAIN_CONTENT_W = 800;

/** Delivery, made by the admin (its board admin), for its named editors only: Erin, who must have signed in. */
async function makeMain(admin: Page, prefix: string) {
  const canvasId = uniqueBoardId(prefix);
  const main = `${canvasId}-del`;
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  await post(admin, '/api/boards', { id: main, title: 'Delivery', canvasId });
  await setEditing(admin, main, 'named');
  await addEditor(admin, main, ERIN);
  for (const lane of LANES) {
    await boardCommand(admin, main, { type: 'lane.create', lane });
  }
  await boardCommand(admin, main, {
    type: 'config.update',
    patch: { layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: MAIN_CONTENT_W } },
  });
  return { canvasId, main };
}

/**
 * A canvas of its own with Delivery, its story map (columns "Saved searches" → Search and "Profile" → Accounts) and
 * the shared view "Side by side": both boards on one page at zoom 0.7 (the page is 2,400 px wide).
 */
async function makeWorld(admin: Page, prefix: string): Promise<World> {
  const { canvasId, main } = await makeMain(admin, prefix);
  const map = await makeStoryMap(admin, main);
  await addStoryColumn(admin, map, { id: 'col-saved', name: 'Saved searches', laneId: 'search' });
  await addStoryColumn(admin, map, { id: 'col-profile', name: 'Profile', laneId: 'accounts' });
  const doc = (await (await admin.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;
  const [at, mainAt] = [doc.placements[map], doc.placements[main]];
  if (!at || !mainAt) throw new Error('the boards are not placed');
  const mainWidth = boardFrameSize(await boardOf(admin, main), new Set()).width;
  await addView(admin, canvasId, {
    name: 'Side by side',
    target: { kind: 'viewport', x: (at.x + mainAt.x + mainWidth) / 2, y: mainAt.y + 330, zoom: 0.7 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  return { canvasId, main, map };
}

/** Everyone who can edit both boards, signed in on wide pages. */
async function erinWorld(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
  prefix: string,
) {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const w = await makeWorld(admin, prefix);
  return { admin, erin, w };
}

async function signInWide(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
  who: Identity,
) {
  const page = await signIn(browser, baseURL, request, who);
  await page.setViewportSize({ width: 2400, height: 1000 });
  return page;
}

/** Opens a canvas on `boardId`, at Close, in the view "Side by side". */
async function openBoth(page: Page, boardId: string) {
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId(`board-frame-${boardId}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Side by side');
}

const face = (page: Page, boardId: string, cardId: string) =>
  cardNode(page, boardId, cardId).locator('.card:not(.back)');
const notice = (page: Page) => page.locator('span.error');

const frameOf = (page: Page, boardId: string) => page.getByTestId(`board-frame-${boardId}`);
const boxOf = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return b;
};
const centreOf = async (locator: Locator) => {
  const b = await boxOf(locator);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** The screen box of slot `slot` of column `zoneId` of a story map: where a card in it is drawn. */
async function slotBox(page: Page, mapId: string, zoneId: string, slot: number) {
  const [board, frame, { zoom }] = [
    await boardOf(page, mapId),
    await boxOf(frameOf(page, mapId)),
    await viewport(page),
  ];
  const x = frame.x + (FRAME_MARGIN + boardLayout(board).headerWidth + slotX(board, zoneId)) * zoom;
  const y = frame.y + (FRAME_TITLE_H - boardTop(board) + slotY(slot)) * zoom;
  return { x, y, width: CARD_W * zoom, height: CARD_H * zoom };
}
const slotCentre = async (page: Page, mapId: string, zoneId: string, slot: number) => {
  const b = await slotBox(page, mapId, zoneId, slot);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Drags `from` (grabbed `grab` pixels off its centre) so the pointer ends at `to`, in steps. */
async function dragTo(page: Page, from: Locator, to: { x: number; y: number }, grab = { x: 0, y: 0 }) {
  const start = await centreOf(from);
  await page.mouse.move(start.x + grab.x, start.y + grab.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 15 });
  await page.mouse.up();
}

/** ⌥-click at a screen point (marks take no pointer events, so the click lands on the card beneath). */
async function altClickAt(page: Page, at: { x: number; y: number }) {
  await page.keyboard.down('Alt');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Alt');
}

/** Drags the slice line's handle to slot boundary `slice`, pausing on the way; waits for the server's board. */
async function dragSlice(page: Page, mapId: string, slice: number) {
  const board = await boardOf(page, mapId);
  const from = board.storyMap?.slice ?? 0;
  const { zoom } = await viewport(page);
  const grip = await centreOf(page.getByTestId(`story-slice-${mapId}`).locator('span[aria-hidden]'));
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x, grip.y + ((slice - from) * SLOT_PITCH * zoom) / 2, { steps: 6 });
  await page.mouse.move(grip.x, grip.y + (slice - from) * SLOT_PITCH * zoom, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await boardOf(page, mapId)).storyMap?.slice).toBe(slice);
}

/** One `storyMap.release` over REST (setup: a release by the session's person). */
const releaseOver = (page: Page, mapId: string) => boardCommand(page, mapId, { type: 'storyMap.release' });

const logLengths = async (page: Page, w: World): Promise<[number, number]> => [
  (await changesOf(page, w.map)).length,
  (await changesOf(page, w.main)).length,
];

/**
 * A board with its version blanked (a release and its undo change it by two, not by what the board holds). The undo of
 * a release is compared like this and nothing else is masked, so both boards must equal before. Only a redo also needs
 * `restamped`, which blanks the clones' `createdBy.at`: it makes them again and stamps them with the time it ran.
 */
const withoutVersion = (b: Awaited<ReturnType<typeof boardOf>>) => ({ ...b, version: 0 });
const restamped = (b: ReturnType<typeof withoutVersion>) => ({
  ...b,
  ...(b.clones && { clones: b.clones.map((c) => ({ ...c, createdBy: { ...c.createdBy, at: '' } })) }),
});

/** Every page error of a page, from now on. */
function pageErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test('a story map is made for a main board and its columns feed that board’s lanes', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const { main } = await makeMain(admin, 'sm-make');
  const map = `${main}-map`;
  // Creating a story map needs the right to create boards on the canvas (every member, by default) and write on main.
  await vic.goto(`/?board=${main}`);
  await expect(frameOf(vic, main)).toBeVisible();
  await erin.goto(`/?board=${main}`);
  await expect(frameOf(erin, main)).toBeVisible();
  await expect(erin.getByTestId(`story-map-open-${main}`)).toBeEnabled();

  await erin.getByTestId(`story-map-open-${main}`).click();
  await expect(erin.getByTestId(`story-map-frame-${map}`)).toBeVisible();
  const made = await boardOf(erin, map);
  expect(made.type).toBe('story-map');
  expect(made.storyMap?.mainBoardId).toBe(main);

  // She adds a column through the popover, choosing the lane it feeds.
  await erin.getByTestId('story-column-add').click();
  const adder = erin.getByTestId('story-column-adder');
  await adder.getByLabel('Column name').fill('Saved searches');
  await adder.getByTestId('story-column-lane-select').selectOption({ label: 'Search' });
  await adder.getByRole('button', { name: 'Add column' }).click();
  await expect(adder).toHaveCount(0);
  await expect.poll(async () => (await boardOf(erin, map)).zones.length).toBe(1);
  const zoneId = (await boardOf(erin, map)).zones[0]?.id as string;
  expect((await boardOf(erin, map)).storyMap?.columns).toEqual({ [zoneId]: 'search' });
  await expect(erin.getByTestId(`story-column-lane-${zoneId}`)).toHaveText('→ Search');

  // Vic sees the story map and the column without a reload.
  // Fit canvas shows every board the page knows: until its canvas has the story map, fitting leaves it out.
  await expect(async () => {
    await vic.getByRole('button', { name: 'Fit canvas' }).click();
    await cameraSettled(vic);
    await expect(vic.getByTestId(`story-map-frame-${map}`)).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(vic.getByTestId(`story-column-lane-${zoneId}`)).toHaveText('→ Search');
});

test('the Story map action is disabled with its reason for a reader of the main board, and jumps once there is a story map', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  await signInWide(browser, baseURL, request, ERIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const { main } = await makeMain(admin, 'sm-act');
  await vic.goto(`/?board=${main}`);
  const action = vic.getByTestId(`story-map-open-${main}`);
  await expect(action).toBeDisabled();
  await expect(action).toHaveAttribute(
    'title',
    'Making a story map needs the right to create boards and to edit this one',
  );
  const map = await makeStoryMap(admin, main);
  await expect(action).toBeEnabled();
  await action.click();
  await expect(vic.getByTestId(`story-map-frame-${map}`)).toBeVisible();
  expect((await boardOf(admin, main)).type).not.toBe('story-map');
});

test('the story map sits next to its main board', async ({ browser, baseURL, request }) => {
  const { erin, w } = await erinWorld(browser, baseURL, request, 'sm-beside');
  await openBoth(erin, w.map);
  const [map, main, { zoom }] = [
    await boxOf(frameOf(erin, w.map)),
    await boxOf(frameOf(erin, w.main)),
    await viewport(erin),
  ];
  // Its right edge is UNPLACED_GAP left of the main board's left edge; the tops are aligned.
  expect((main.x - (map.x + map.width)) / zoom).toBeCloseTo(UNPLACED_GAP, 0);
  expect(map.y).toBeCloseTo(main.y, 0);
  expect(map.x + map.width).toBeLessThan(main.x);
});

test('a drop on a taken slot inserts the card and pushes the rest down', async ({ browser, baseURL, request }) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'sm-push');
  for (const [id, slot] of [
    ['a0', 0],
    ['a1', 1],
    ['a2', 2],
    ['a4', 4],
  ] as const) {
    await addStory(admin, w.map, { id, title: id, zoneId: 'col-saved', slot });
  }
  await addStory(admin, w.map, { id: 'p0', title: 'p0', zoneId: 'col-profile', slot: 0 });
  await openBoth(erin, w.map);
  const at = async () => (await slotsOf(admin, w.map)).map((i) => `${i.id}@${i.zoneId}:${i.slot}`);
  const before = await at();
  const outline = erin.getByTestId('story-slot-target');

  // The slot a drop takes is the one under the dragged card's centre: not the pointer's, not the card's top edge, not
  // its bottom edge. A card is 130 units tall and a slot's row 150, so the three can't all differ at once; the card is
  // carried over slot 1 in two positions, grabbed near its bottom edge, and the outline must mark slot 1 in both:
  //  - centre just inside slot 1's top: the top edge is in slot 0;
  //  - centre just inside slot 1's bottom: the bottom edge and the pointer (on the bottom edge) are in slot 2.
  const [{ zoom }, p0, slot1] = [
    await viewport(erin),
    face(erin, w.map, 'p0'),
    await slotBox(erin, w.map, 'col-saved', 1),
  ];
  const start = await centreOf(p0);
  const grab = { x: 0, y: 0.45 * CARD_H * zoom };
  const rowTop = slot1.y - (GAP / 2) * zoom; // a slot's row reaches half a gap above its card
  const centreAt = (offset: number) => ({ x: slot1.x + slot1.width / 2, y: rowTop + offset * zoom });
  const carry = async (centre: { x: number; y: number }) => {
    await erin.mouse.move(centre.x + grab.x, centre.y + grab.y, { steps: 15 });
    // The outline reads the card's position as of the drag event before; two more events at the spot settle it.
    await erin.mouse.move(centre.x + grab.x, centre.y + grab.y + 0.5);
    await erin.mouse.move(centre.x + grab.x, centre.y + grab.y);
    await expect(outline).toBeVisible();
    // The outline follows the drag a frame behind: it settles on the slot, which is what is asserted.
    await expect
      .poll(async () => {
        const shown = await boxOf(outline);
        return Math.max(Math.abs(shown.x - slot1.x), Math.abs(shown.y - slot1.y)) < 2;
      })
      .toBe(true);
  };
  await erin.mouse.move(start.x + grab.x, start.y + grab.y);
  await erin.mouse.down();
  const topIn = centreAt(10);
  expect(topIn.y - (CARD_H / 2) * zoom).toBeLessThan(rowTop); // the top edge is in slot 0
  await carry(topIn);
  const bottomIn = centreAt(SLOT_PITCH - 10);
  expect(bottomIn.y + grab.y).toBeGreaterThan(rowTop + SLOT_PITCH * zoom); // the pointer is in slot 2
  await carry(bottomIn);
  await erin.mouse.up();
  await expect(outline).toHaveCount(0);

  // p0 takes slot 1; a1 and a2 are pushed to 2 and 3; a4 (below the empty slot 3) has not moved.
  await expect
    .poll(at)
    .toEqual(['a0@col-saved:0', 'p0@col-saved:1', 'a1@col-saved:2', 'a2@col-saved:3', 'a4@col-saved:4']);
  await expect(face(erin, w.map, 'a2')).toBeVisible();
  // One undo step puts all of them back.
  await erin.keyboard.press('ControlOrMeta+z');
  await expect.poll(at).toEqual(before);
});

test('releasing the slice moves the cards above the line to their lanes as one change', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'sm-release');
  const vic = await signInWide(browser, baseURL, request, VIC);
  await addStory(admin, w.map, { id: 's1', title: 'Save a query', zoneId: 'col-saved', slot: 0 });
  await addStory(admin, w.map, { id: 's2', title: 'Name a search', zoneId: 'col-saved', slot: 1 });
  await addStory(admin, w.map, { id: 's3', title: 'Edit profile', zoneId: 'col-profile', slot: 0 });
  await addStory(admin, w.map, { id: 's4', title: 'Share a search', zoneId: 'col-saved', slot: 2 });
  await openBoth(erin, w.map);
  await openBoth(vic, w.map);
  const erinId = await userIdOf(admin, ERIN);

  await dragSlice(erin, w.map, 2);
  const button = erin.getByTestId(`story-release-${w.map}`);
  await expect(button).toHaveText('Release slice · 3');
  const before = await logLengths(admin, w);
  await button.click();
  await expect(erin.getByRole('dialog')).toHaveCount(0);

  await expect.poll(async () => (await boardOf(admin, w.main)).cards.length).toBe(3);
  const [mapLog, mainLog] = [await changesOf(admin, w.map), await changesOf(admin, w.main)];
  expect([mapLog.length, mainLog.length]).toEqual([before[0] + 1, before[1] + 1]);
  const [release, arrive] = [mapLog.at(-1) as ChangeEntry, mainLog.at(-1) as ChangeEntry];
  expect(release.command.type).toBe('storyMap.release');
  expect(arrive.command.type).toBe('card.arrive');
  expect([release.principal, arrive.principal]).toEqual([erinId, erinId]);
  expect(arrive.at).toBe(release.at);

  // The cards are on Delivery in the lanes their columns feed, on free rows, never on top of each other.
  const cards = (await boardOf(admin, w.main)).cards;
  expect(cards.map((c) => `${c.id}:${c.laneId}`).sort()).toEqual(['s1:search', 's2:search', 's3:accounts']);
  expect(new Set(cards.map((c) => `${c.laneId}/${c.x}/${c.y}`)).size).toBe(3);
  expect(cards.every((c) => c.y >= GAP)).toBe(true);
  // The slots hold released items; the card below the line is still the story map's own.
  expect((await slotsOf(admin, w.map)).map((i) => `${i.id}:${i.released}`)).toEqual([
    's3:true',
    's1:true',
    's2:true',
    's4:false',
  ]);
  for (const page of [erin, vic]) {
    for (const id of ['s1', 's2', 's3']) {
      await expect(page.getByTestId(`story-released-${id}`)).toBeVisible();
      await expect(face(page, w.main, id)).toBeVisible();
    }
    await expect(page.getByTestId('story-released-s4')).toHaveCount(0);
    await expect(page.getByTestId(`story-release-${w.map}`)).toHaveText('Release slice · 0');
  }
});

/** A world with two released cards, s1 (Saved searches → Search) and s2 (Profile → Accounts), and s3 below the line. */
async function releasedWorld(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
  prefix: string,
) {
  const world = await erinWorld(browser, baseURL, request, prefix);
  const { admin, w } = world;
  await addStory(admin, w.map, { id: 's1', title: 'Save a query', zoneId: 'col-saved', slot: 0 });
  await addStory(admin, w.map, { id: 's2', title: 'Edit profile', zoneId: 'col-profile', slot: 0 });
  await addStory(admin, w.map, { id: 's3', title: 'Share a search', zoneId: 'col-saved', slot: 2 });
  await boardCommand(admin, w.map, { type: 'storyMap.setSlice', slice: 1 });
  await releaseOver(admin, w.map);
  await expect.poll(async () => (await boardOf(admin, w.main)).cards.length).toBe(2);
  return world;
}

test('a released card edited on the story map is the main card, on both boards', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await releasedWorld(browser, baseURL, request, 'sm-edit');
  const vic = await signInWide(browser, baseURL, request, VIC);
  await openBoth(erin, w.map);
  await openBoth(vic, w.map);
  const before = await logLengths(admin, w);

  await altClickAt(erin, await centreOf(face(erin, w.map, 's1')));
  for (const page of [erin, vic]) {
    await expect(face(page, w.map, 's1')).toHaveAttribute('data-status', 'done');
    await expect(face(page, w.main, 's1')).toHaveAttribute('data-status', 'done');
  }
  await face(erin, w.map, 's1').click({ modifiers: ['Meta'] });
  const modal = erin.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.getByLabel('Title').fill('Save a query, renamed');
  await expect
    .poll(async () => (await boardOf(admin, w.main)).cards.find((c) => c.id === 's1')?.title, { timeout: 20_000 })
    .toBe('Save a query, renamed');
  await erin.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  for (const page of [erin, vic]) {
    await expect(face(page, w.map, 's1')).toContainText('Save a query, renamed');
    await expect(face(page, w.main, 's1')).toContainText('Save a query, renamed');
  }
  // Delivery's log grew by the two changes; the story map's by two notes of them, not by an edit of its own.
  const [mapLog, mainLog] = [await changesOf(admin, w.map), await changesOf(admin, w.main)];
  expect(mainLog).toHaveLength(before[1] + 2);
  expect(mapLog).toHaveLength(before[0] + 2);
  expect(mapLog.slice(-2).map((e) => e.command.type)).toEqual(['clone.noted', 'clone.noted']);
});

test('a released card moved on the main board says where it is now, and a deleted one is a placeholder until undo', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await releasedWorld(browser, baseURL, request, 'sm-diverge');
  const errors = pageErrors(erin);
  await openBoth(erin, w.map);
  await expect(erin.getByTestId('story-moved-s1')).toHaveCount(0);

  // Moved: s1 leaves Search for Reports, so its released item on the story map says where the card is now.
  const reports = await boxOf(erin.getByTestId('lane-reports'));
  await dragTo(erin, face(erin, w.main, 's1'), {
    x: reports.x + reports.width * 0.5,
    y: reports.y + reports.height / 2,
  });
  await expect
    .poll(async () => (await boardOf(admin, w.main)).cards.find((c) => c.id === 's1')?.laneId)
    .toBe('reports');
  await expect(erin.getByTestId('story-moved-s1')).toHaveText('Now in Reports');
  await expect(erin.getByTestId('story-moved-s2')).toHaveCount(0);

  // Deleted: s2 goes from its modal on Delivery; its slot shows the placeholder, and ⌘Z brings it back on both boards.
  await face(erin, w.main, 's2').click({ modifiers: ['Meta'] });
  const modal = erin.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'Delete', exact: true }).click();
  await modal.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(modal).toHaveCount(0);
  const gone = erin.getByTestId('clone-gone-s2');
  await expect(gone).toBeVisible();
  await expect(gone).toContainText('Deleted on Delivery');
  await erin.keyboard.press('ControlOrMeta+z');
  await expect(gone).toHaveCount(0);
  await expect(face(erin, w.main, 's2')).toBeVisible();
  await expect(face(erin, w.map, 's2')).toContainText('Edit profile');
  expect(errors).toEqual([]);
});

// The mirror guard (e2e/helpers.ts): the "Now in …" mark hangs 9 px below the released item, and must go with the front
// when the item is flipped. `card-s1` is on both boards, so the guard gets the story map's face as a locator.
test('the “Now in” mark on a released item is hidden with its front', async ({ browser, baseURL, request }) => {
  const { admin, erin, w } = await releasedWorld(browser, baseURL, request, 'sm-mirror');
  const s1 = (await boardOf(admin, w.main)).cards.find((c) => c.id === 's1');
  if (!s1) throw new Error('s1 was not released');
  await boardCommand(admin, w.main, {
    type: 'card.move',
    cardId: 's1',
    laneId: 'reports',
    zoneId: null,
    x: s1.x,
    y: s1.y,
  });
  await openBoth(erin, w.map);
  const mark = erin.getByTestId('story-moved-s1');
  await expect(mark).toHaveText('Now in Reports');
  const [markBox, cardBox] = [await boxOf(mark), await boxOf(face(erin, w.map, 's1'))];
  expect(markBox.y + markBox.height, 'the mark overhangs the card').toBeGreaterThan(cardBox.y + cardBox.height);
  await face(erin, w.map, 's1').click();
  await expect(cardNode(erin, w.map, 's1').getByTestId('card-back-s1')).toBeVisible();
  await expect(mark).toBeHidden();
  await expectNoFrontOnBack(erin, face(erin, w.map, 's1'));
});

test('⌘Z after a release returns both boards to before, and is refused once a released card was edited', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'sm-undo');
  await boardCommand(admin, w.main, {
    type: 'card.create',
    card: { id: 'd1', laneId: 'search', title: 'Already on Delivery', statusId: 'in-progress', x: 40, y: 60 },
  });
  await addStory(admin, w.map, { id: 's1', title: 'Save a query', zoneId: 'col-saved', slot: 0 });
  await addStory(admin, w.map, { id: 's2', title: 'Edit profile', zoneId: 'col-profile', slot: 0 });
  await addStory(admin, w.map, { id: 's3', title: 'Share a search', zoneId: 'col-saved', slot: 2 });
  await openBoth(erin, w.map);
  const errors = pageErrors(erin);
  await dragSlice(erin, w.map, 1);
  const state = async () => [withoutVersion(await boardOf(admin, w.map)), withoutVersion(await boardOf(admin, w.main))];
  const redone = async () => (await state()).map(restamped);
  const before = await state();

  await erin.getByTestId(`story-release-${w.map}`).click();
  await expect.poll(async () => (await boardOf(admin, w.main)).cards.length).toBe(3);
  await expect(erin.getByRole('dialog')).toHaveCount(0);
  const released = (await state()).map(restamped);
  await erin.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await boardOf(admin, w.main)).cards.map((c) => c.id)).toEqual(['d1']);
  expect((await slotsOf(admin, w.map)).every((i) => !i.released)).toBe(true);
  expect(await state()).toEqual(before);
  await expect(face(erin, w.map, 's1')).toBeVisible();
  await expect(erin.getByTestId('story-released-s1')).toHaveCount(0);

  // ⇧⌘Z releases the same cards again, under the same ids.
  await erin.keyboard.press('ControlOrMeta+Shift+z');
  await expect
    .poll(async () => (await boardOf(admin, w.main)).cards.map((c) => c.id).sort())
    .toEqual(['d1', 's1', 's2']);
  expect(await redone()).toEqual(released);
  await expect(erin.getByTestId('story-released-s1')).toBeVisible();

  // A released card renamed on Delivery: the first ⌘Z undoes the rename; the second, the release's undo, is refused,
  // because the rename and its undo are both main board changes after the release. Neither board changes.
  await face(erin, w.main, 's1').click({ modifiers: ['Meta'] });
  const modal = erin.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.getByLabel('Title').fill('Renamed on Delivery');
  await expect
    .poll(async () => (await boardOf(admin, w.main)).cards.find((c) => c.id === 's1')?.title, { timeout: 20_000 })
    .toBe('Renamed on Delivery');
  await erin.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await erin.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => (await boardOf(admin, w.main)).cards.find((c) => c.id === 's1')?.title)
    .toBe('Save a query');
  const settled = await logLengths(admin, w);
  const versions = async () => [(await boardOf(admin, w.map)).version, (await boardOf(admin, w.main)).version];
  const settledVersions = await versions();
  await erin.keyboard.press('ControlOrMeta+z');
  await expect(notice(erin)).toContainText('changed on Delivery since the release');
  await stillFor(() => logLengths(admin, w), settled, 'the refused undo wrote nothing');
  expect(await versions()).toEqual(settledVersions);
  expect((await boardOf(admin, w.main)).cards.map((c) => c.id).sort()).toEqual(['d1', 's1', 's2']);
  await expect(erin.getByRole('dialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('deleting a lane a column feeds is refused with a clear message', async ({ browser, baseURL, request }) => {
  const { erin, w } = await erinWorld(browser, baseURL, request, 'sm-lane');
  await openBoth(erin, w.map);
  const main = frameOf(erin, w.main);
  const lanes = async () => (await boardOf(erin, w.main)).lanes.map((l) => l.id);

  // Search is fed by "Saved searches": the server refuses, the notice line says why, the lane stays.
  await main.getByRole('button', { name: 'Delete lane' }).first().click();
  await main.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(notice(erin)).toHaveText(
    'lane "Search" feeds column "Saved searches" of story map "Delivery story map": remove that column first',
  );
  expect(await lanes()).toEqual(['search', 'accounts', 'reports']);
  await expect(erin.getByTestId('lane-search')).toBeVisible();

  // Reports feeds nothing and is empty: it goes.
  await main.getByRole('button', { name: 'Cancel' }).click();
  await main.getByRole('button', { name: 'Delete lane' }).last().click();
  await main.getByRole('button', { name: 'Yes, delete' }).click();
  await expect.poll(lanes).toEqual(['search', 'accounts']);
  await expect(erin.getByTestId('lane-reports')).toHaveCount(0);
});

test('a release needs edit rights on both boards, and the server-only commands are refused for everyone', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'sm-roles');
  const [vic, hal] = [
    await signInWide(browser, baseURL, request, VIC),
    await signInWide(browser, baseURL, request, HAL),
  ];
  await addStory(admin, w.map, { id: 's1', title: 'Save a query', zoneId: 'col-saved', slot: 0 });
  await boardCommand(admin, w.map, { type: 'storyMap.setSlice', slice: 1 });
  await addEditor(admin, w.map, HAL);
  // Hal may edit the story map, but not Delivery, which his release would write.
  await openBoth(hal, w.map);
  const release = hal.getByTestId(`story-release-${w.map}`);
  await expect(release).toHaveText('Release slice · 1');
  await expect(release).toBeDisabled();
  await expect(release).toHaveAttribute('title', /needs EDITOR/);
  const logs = await logLengths(admin, w);
  const send = async (page: Page, boardId: string, command: Command) =>
    (await page.request.post(`/api/boards/${boardId}/commands`, { data: { command, actor } })).status();
  expect(await send(hal, w.map, { type: 'storyMap.release' })).toBe(403);
  // ... nor may he link a column to Delivery's lanes (write on the main board).
  expect(await send(hal, w.map, { type: 'storyMap.addColumn', column: { name: 'Nope' }, laneId: 'reports' })).toBe(403);
  // Making a story map for Delivery is refused too: he has no write on Delivery (he may create boards, as every member
  // may by default, so this is the main board's write again, through creation).
  const create = await hal.request.post('/api/boards', {
    data: { id: `${w.main}-map-hal`, title: 'Hal’s map', canvasId: w.canvasId, type: 'story-map', mainBoardId: w.main },
  });
  expect(create.status()).toBe(403);
  expect(await logLengths(admin, w)).toEqual(logs);
  // Vic may only look: no release button to press.
  await openBoth(vic, w.map);
  await expect(vic.getByTestId(`story-release-${w.map}`)).toBeDisabled();
  expect(await send(vic, w.map, { type: 'storyMap.release' })).toBe(403);
  // A forged card.arrive (a release's main side) is the server's only: 403 for every role, an organisation admin too.
  const arrive = {
    type: 'card.arrive',
    from: { boardId: w.map, seq: 1 },
    cards: [{ id: 'forged', laneId: 'search', title: 'Forged', statusId: 'in-progress', x: 0, y: 0 }],
    heights: [],
  } as unknown as Command;
  for (const page of [admin, erin, hal, vic]) expect(await send(page, w.main, arrive)).toBe(403);
  // An agent of a token that signs a release with a person's name is refused: main's log would show that person.
  const token = await admin.request.post('/api/tokens', { data: { name: 'story-bot' } });
  expect(token.status()).toBe(201);
  const { secret } = (await token.json()) as { secret: string };
  const logsBefore = await logLengths(admin, w);
  const impostor = await request.post(`/api/boards/${w.map}/commands`, {
    headers: { Authorization: `Bearer ${secret}` },
    data: {
      command: { type: 'storyMap.release' },
      actor: { kind: 'agent', agentId: 'Org Admin', initiative: 'self' },
    },
  });
  expect(impostor.ok()).toBe(false);
  expect(await impostor.text()).toContain('reads as a person');
  expect(await logLengths(admin, w)).toEqual(logsBefore);
  expect((await boardOf(admin, w.main)).cards).toHaveLength(0);
});

test('meeting gestures on a story map, its slice line and released items', async ({ browser, baseURL, request }) => {
  const { admin, erin, w } = await releasedWorld(browser, baseURL, request, 'sm-gest');
  await openBoth(erin, w.map);
  const noDialog = () => expect(erin.getByRole('dialog')).toHaveCount(0);
  const cardOf = async (id: string) => (await boardOf(admin, w.map)).cards.find((c) => c.id === id);
  const mainStatus = async (id: string) => (await boardOf(admin, w.main)).cards.find((c) => c.id === id)?.statusId;

  // ⌥-click on a story map card (s3, unreleased) toggles Done; ⌃-click opens the status pop-up and one key sets it.
  await face(erin, w.map, 's3').click({ modifiers: ['Alt'] });
  await expect.poll(async () => (await cardOf('s3'))?.statusId).toBe('done');
  await face(erin, w.map, 's3').click({ modifiers: ['Control'] });
  await expect(erin.getByTestId('status-popup')).toBeVisible();
  await erin.keyboard.press('3');
  await expect.poll(async () => (await cardOf('s3'))?.statusId).toBe('blocked');
  await expect(erin.getByTestId('status-popup')).toHaveCount(0);
  await noDialog();

  // On a released item the same gestures act on the main card, even on the "Released" mark.
  await altClickAt(erin, await centreOf(erin.getByTestId('story-released-s1')));
  await expect.poll(() => mainStatus('s1')).toBe('done');
  await face(erin, w.map, 's1').click({ modifiers: ['Control'] });
  await erin.keyboard.press('3');
  await expect.poll(() => mainStatus('s1')).toBe('blocked');
  await noDialog();

  // The slice line takes no pointer events but its handle: a click on the line itself reaches what lies beneath it.
  const line = erin.getByTestId(`story-slice-line-${w.map}`);
  const onLine = await centreOf(line);
  const top = await erin.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? '', onLine);
  expect(String(top)).not.toContain('story-slice-line');
  // ... and ⌥-click just under it, on the card there, still toggles that card.
  const s3 = await boxOf(face(erin, w.map, 's3'));
  await altClickAt(erin, { x: s3.x + s3.width / 2, y: s3.y + 3 });
  await expect.poll(async () => (await cardOf('s3'))?.statusId).toBe('done');

  // N over a taken slot (slot 2 of "Saved searches", where s3 is) inserts a card there and pushes s3 down.
  const over = await slotCentre(erin, w.map, 'col-saved', 2);
  await erin.mouse.move(over.x, over.y);
  await erin.keyboard.press('n');
  await erin.getByLabel('Card title').fill('Raised over a slot');
  await erin.keyboard.press('Enter');
  await expect
    .poll(async () => {
      const items = await slotsOf(admin, w.map);
      const raised = (await cardOf(items.find((i) => i.zoneId === 'col-saved' && i.slot === 2)?.id ?? ''))?.title;
      return [raised, items.find((i) => i.id === 's3')?.slot];
    })
    .toEqual(['Raised over a slot', 3]);
  await noDialog();
});
