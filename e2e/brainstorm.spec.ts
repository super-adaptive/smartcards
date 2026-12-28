// The brainstorm board (board type `brainstorm`) in a real browser, on the login server (access project), with the
// seeded Meridian Freight accounts: Ann (member) makes a brainstorm board and is its board admin, the facilitator; Bob is
// a named editor and the board's editing is `named`, so Carol (member, not listed) is a board viewer who may write her own
// stickies; Hannah (viewer-kind) may not; the agent works with Ann's personal token. Each test has a canvas of its own.

import type { CanvasDoc } from '../src/shared/canvas';
import { boardFrameSize, DEFAULT_HEADER_WIDTH } from '../src/shared/layout';
import {
  actor,
  addEditor,
  addSticky,
  addStoryColumn,
  addView,
  boardOf,
  changesOf,
  jump,
  makeBrainstorm,
  makeStoryMap,
  meridian,
  openPicker,
  placeAt,
  post,
  propose,
  setEditing,
  stickiesOf,
} from './access-helpers';
import { SERVERS, storageStateFor } from './auth';
import { boardCommand, boxOf, dragTo, notice } from './clone-world';
import { type Browser, expect, type Page, test } from './fixtures';
import { cameraSettled, uniqueBoardId } from './helpers';

test.setTimeout(90_000);

type Who = 'admin' | 'ann' | 'bob' | 'carol' | 'viewer';

/** A page signed in as `role` on the access server, 1,600 wide. */
async function as(browser: Browser, role: Who) {
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor(role, 'access'),
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1600, height: 900 });
  return page;
}

/** What a REST call answers, for the refusals (`post` throws on one). */
const statusOf = async (page: Page, boardId: string, command: unknown) =>
  (await page.request.post(`/api/boards/${boardId}/commands`, { data: { command, actor } })).status();

/**
 * A canvas of its own and, on it, a brainstorm board made by Ann (its board admin), for its named editors only: Bob.
 * Returns Ann's page too, on the empty canvas.
 */
async function world(browser: Browser, admin: Page) {
  const ann = await as(browser, 'ann');
  const canvasId = uniqueBoardId('bs');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const { id } = await makeBrainstorm(ann, { canvasId, id: `${canvasId}-bs`, title: 'Ideas night' });
  await setEditing(ann, id, 'named');
  await addEditor(ann, id, meridian('bob'));
  return { ann, canvasId, id };
}

/** Opens a brainstorm board at Close and pans until `cardId` is drawn. */
async function openClose(page: Page, boardId: string, cardId: string) {
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId(`board-frame-${boardId}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await page.mouse.move(800, 450);
  for (let i = 0; i < 30 && (await page.getByTestId(`card-${cardId}`).count()) === 0; i++) {
    await page.mouse.wheel(i < 15 ? -150 : 150, 0);
    await cameraSettled(page);
  }
  await expect(page.getByTestId(`card-${cardId}`)).toBeVisible();
}

const sticky = (page: Page, id: string) => page.getByTestId(`card-${id}`);
const position = async (page: Page, boardId: string, cardId: string) => {
  const c = (await boardOf(page, boardId)).cards.find((x) => x.id === cardId);
  return c && { x: c.x, y: c.y };
};

/** Three stickies near the left of the lane, where `openClose` finds them without panning far. */
async function threeStickies(ann: Page, id: string) {
  await addSticky(ann, id, { id: 'a', title: 'Alpha', x: 100, y: 120 });
  await addSticky(ann, id, { id: 'b', title: 'Beta', x: 500, y: 160 });
  await addSticky(ann, id, { id: 'c', title: 'Gamma', x: 900, y: 120 });
}

test('Ann creates a brainstorm board from + Board and is its facilitator', async ({ browser, page: admin }) => {
  const ann = await as(browser, 'ann');
  const canvasId = uniqueBoardId('bs-new');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  await ann.goto(`/?canvas=${canvasId}`);
  await ann.getByTestId('new-board').click();
  await ann.getByLabel('Brainstorm', { exact: true }).check();
  await ann.getByLabel('Brainstorm name').fill('Retro ideas');
  await ann.getByRole('button', { name: 'Create brainstorm' }).click();

  await expect(ann.getByTestId('board-frame-retro-ideas')).toBeVisible();
  const board = await boardOf(ann, 'retro-ideas');
  expect(board.type).toBe('brainstorm');
  expect(board.lanes.map((l) => l.id)).toEqual(['ideas']);
  expect(board.zones).toEqual([]);
  expect(board.access?.admins).toEqual(['u-ann']);
  const list = (await (await ann.request.get(`/api/boards`)).json()) as { id: string; type?: string }[];
  expect(list.find((b) => b.id === 'retro-ideas')?.type).toBe('brainstorm');
  // The facilitator's own buttons are on the board; a sticky carries no status, so ⌥-click on it does nothing.
  await expect(ann.getByTestId('close-session')).toBeVisible();
});

test("Carol adds a sticky and can't move Bob's; Hannah can't add one", async ({ browser, page: admin }) => {
  const { id } = await world(browser, admin);
  const [bob, carol, hannah] = [await as(browser, 'bob'), await as(browser, 'carol'), await as(browser, 'viewer')];
  await addSticky(bob, id, { id: 'bobs', title: 'Bobs idea', x: 100, y: 120 });

  await openClose(carol, id, 'bobs');
  // N makes a sticky in the lane under the pointer; Carol types its text.
  const lane = await boxOf(carol.getByTestId('lane-ideas'));
  await carol.mouse.move(lane.x + 700, lane.y + 300);
  await carol.keyboard.press('n');
  await expect(carol.locator('input.title-edit')).toBeFocused();
  await carol.keyboard.type('Carols idea');
  await carol.keyboard.press('Enter');
  await expect.poll(async () => (await stickiesOf(carol, id)).map((c) => c.title)).toContain('Carols idea');
  const own = (await stickiesOf(carol, id)).find((c) => c.title === 'Carols idea');
  expect(own?.createdBy.by).toMatchObject({ kind: 'person', personId: 'u-carol' });
  await expect(sticky(carol, own?.id ?? '')).toBeVisible();
  // Bob's sticky does not move under her hand, and the server refuses her move of it.
  const before = await position(admin, id, 'bobs');
  await dragTo(carol, sticky(carol, 'bobs'), { x: 900, y: 500 });
  expect(await position(admin, id, 'bobs')).toEqual(before);
  expect(
    await statusOf(carol, id, { type: 'card.move', cardId: 'bobs', laneId: 'ideas', zoneId: null, x: 900, y: 500 }),
  ).toBe(403);
  expect(await statusOf(carol, id, { type: 'card.delete', cardId: 'bobs' })).toBe(403);
  // Her own she moves.
  const mine = await position(admin, id, own?.id ?? '');
  await dragTo(carol, sticky(carol, own?.id ?? ''), { x: 700, y: 650 });
  await expect.poll(async () => await position(admin, id, own?.id ?? '')).not.toEqual(mine);

  // Hannah (viewer-kind) reads the board and adds nothing, by key or by REST.
  await openClose(hannah, id, 'bobs');
  await hannah.mouse.move(lane.x + 400, lane.y + 400);
  await hannah.keyboard.press('n');
  await expect(hannah.locator('input.title-edit')).toHaveCount(0);
  expect(
    await statusOf(hannah, id, { type: 'card.create', card: { laneId: 'ideas', title: 'Nope', x: 10, y: 10 } }),
  ).toBe(403);
  expect((await stickiesOf(admin, id)).map((c) => c.title).sort()).toEqual(['Bobs idea', 'Carols idea']);
});

test("the agent's proposal gathers its stickies under a dashed outline", async ({ browser, page: admin, request }) => {
  const { ann, id } = await world(browser, admin);
  await threeStickies(ann, id);
  await addSticky(ann, id, { id: 'd', title: 'Delta', x: 1300, y: 160 });
  const proposalId = await propose(request, id, { title: 'Onboarding', cardIds: ['a', 'b', 'c'] });
  const proposal = (await boardOf(ann, id)).brainstorm?.proposals.find((p) => p.id === proposalId);
  expect(proposal?.cardIds).toEqual(['a', 'b', 'c']);

  await openClose(ann, id, 'a');
  const outline = ann.getByTestId(`proposal-outline-${proposalId}`);
  await expect(outline).toBeVisible();
  const style = await outline.evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.borderTopStyle, s.outlineStyle];
  });
  expect(style).toContain('dashed');
  await expect(ann.getByTestId(`proposal-${proposalId}`)).toContainText('Onboarding');
  await expect(ann.getByTestId(`proposal-${proposalId}`)).toContainText('brainstorm-bot');
  // The members sit gathered under it (inside the outline); the fourth sticky stays where it was.
  const box = await boxOf(outline);
  for (const cardId of ['a', 'b', 'c']) {
    const c = await boxOf(sticky(ann, cardId));
    expect(c.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(c.x + c.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(c.y + c.height).toBeLessThanOrEqual(box.y + box.height + 1);
  }
  const board = await boardOf(ann, id);
  for (const cardId of ['a', 'b', 'c']) {
    expect({ x: board.cards.find((c) => c.id === cardId)?.x, y: board.cards.find((c) => c.id === cardId)?.y }).toEqual(
      proposal?.gathered[cardId],
    );
  }
  expect(await position(ann, id, 'd')).toEqual({ x: 1300, y: 160 });
});

test('accept, break open and undo', async ({ browser, page: admin, request }) => {
  const { ann, id } = await world(browser, admin);
  await threeStickies(ann, id);
  const homes = { a: await position(ann, id, 'a'), b: await position(ann, id, 'b'), c: await position(ann, id, 'c') };
  const proposalId = await propose(request, id, { title: 'Onboarding', cardIds: ['a', 'b', 'c'] });
  await openClose(ann, id, 'a');

  // Enter on the selected proposal accepts it: a theme holding the three stickies.
  await ann.getByTestId(`proposal-${proposalId}`).locator('.proposal-title').click();
  await ann.keyboard.press('Enter');
  await expect(ann.getByTestId(`proposal-outline-${proposalId}`)).toHaveCount(0);
  const theme = async () => (await boardOf(ann, id)).cards.find((c) => c.gathered?.length);
  await expect.poll(async () => (await theme())?.gathered?.length).toBe(3);
  const themeId = (await theme())?.id ?? '';
  expect((await boardOf(ann, id)).brainstorm?.proposals).toEqual([]);
  await expect(ann.getByTestId(`theme-count-${themeId}`)).toHaveText('3 stickies');

  // Break open spreads them again; the theme is gone.
  await sticky(ann, themeId).click({ button: 'right' });
  await ann.getByRole('menuitem', { name: 'Break open', exact: true }).click();
  await expect.poll(async () => await theme()).toBeUndefined();
  expect((await stickiesOf(ann, id)).map((c) => c.id)).toEqual(['a', 'b', 'c']);

  // ⌘Z puts the theme back, ⌘Z again turns the acceptance back into the pending proposal.
  await ann.keyboard.press('Meta+z');
  await expect.poll(async () => (await theme())?.gathered?.length).toBe(3);
  await ann.keyboard.press('Meta+z');
  await expect.poll(async () => await theme()).toBeUndefined();
  await expect(ann.getByTestId(`proposal-outline-${proposalId}`)).toBeVisible();
  expect((await boardOf(ann, id)).brainstorm?.proposals.map((p) => p.id)).toEqual([proposalId]);
  // The stickies are gathered under the proposal again, not at home.
  expect(await position(ann, id, 'a')).not.toEqual(homes.a);
});

test('Escape rejects the proposal and the stickies go home', async ({ browser, page: admin, request }) => {
  const { ann, id } = await world(browser, admin);
  await threeStickies(ann, id);
  const homes = { a: await position(ann, id, 'a'), b: await position(ann, id, 'b'), c: await position(ann, id, 'c') };
  const proposalId = await propose(request, id, { title: 'Onboarding', cardIds: ['a', 'b', 'c'] });
  await openClose(ann, id, 'a');
  expect(await position(ann, id, 'a')).not.toEqual(homes.a);

  await ann.getByTestId(`proposal-${proposalId}`).locator('.proposal-title').click();
  await ann.keyboard.press('Escape');
  await expect(ann.getByTestId(`proposal-outline-${proposalId}`)).toHaveCount(0);
  await expect.poll(async () => (await boardOf(ann, id)).brainstorm?.proposals.length).toBe(0);
  const board = await boardOf(ann, id);
  expect(board.cards.some((c) => c.gathered?.length)).toBe(false);
  for (const cardId of ['a', 'b', 'c'] as const) expect(await position(ann, id, cardId)).toEqual(homes[cardId]);
  // ⌘Z brings the proposal back.
  await ann.keyboard.press('Meta+z');
  await expect(ann.getByTestId(`proposal-outline-${proposalId}`)).toBeVisible();
});

test('with the Card tool armed, Escape disarms it and does not reject the selected proposal', async ({
  browser,
  page: admin,
  request,
}) => {
  const { ann, id } = await world(browser, admin);
  await threeStickies(ann, id);
  const proposalId = await propose(request, id, { title: 'Onboarding', cardIds: ['a', 'b', 'c'] });
  await openClose(ann, id, 'a');
  await ann.getByTestId(`proposal-${proposalId}`).locator('.proposal-title').click();
  await ann.getByTestId('tool-card').click();
  await expect(ann.getByTestId('tool-card')).toHaveAttribute('aria-pressed', 'true');
  await ann.keyboard.press('Escape');
  await expect(ann.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true');
  await expect(ann.getByTestId(`proposal-outline-${proposalId}`)).toBeVisible();
  expect((await boardOf(ann, id)).brainstorm?.proposals.map((p) => p.id)).toEqual([proposalId]);
});

interface Sent {
  canvasId: string;
  bs: string;
  main: string;
  map: string;
}

/**
 * A canvas of its own with the brainstorm board, Delivery (lane `l1`) and its story map (column "Ideas in" feeding `l1`),
 * side by side in that order, and a viewport view that shows the brainstorm board's right edge and both of the others. All
 * made by Ann (their board admin).
 */
async function sendWorld(browser: Browser, admin: Page) {
  const ann = await as(browser, 'ann');
  await ann.setViewportSize({ width: 2400, height: 1000 });
  const canvasId = uniqueBoardId('bs-send');
  const [bs, main] = [`${canvasId}-bs`, `${canvasId}-main`];
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  await makeBrainstorm(ann, { canvasId, id: bs, title: 'Ideas night' });
  await post(ann, '/api/boards', { id: main, title: 'Delivery', canvasId });
  await boardCommand(ann, main, { type: 'lane.create', lane: { id: 'l1', title: 'Search' } });
  await boardCommand(ann, main, {
    type: 'config.update',
    patch: { layout: { headerWidth: DEFAULT_HEADER_WIDTH, contentWidth: 800 } },
  });
  const map = await makeStoryMap(ann, main);
  await addStoryColumn(ann, map, { id: 'col-in', name: 'Ideas in', laneId: 'l1' });
  const world: Sent = { canvasId, bs, main, map };
  // Frames in a row from x = 0: brainstorm, then Delivery, then its story map.
  const bsW = boardFrameSize(await boardOf(ann, bs), new Set()).width;
  const mainW = boardFrameSize(await boardOf(ann, main), new Set()).width;
  await placeAt(admin, canvasId, bs, 0, 0);
  await placeAt(admin, canvasId, main, bsW + 60, 0);
  await placeAt(admin, canvasId, map, bsW + 60 + mainW + 60, 0);
  await addView(admin, canvasId, {
    name: 'Row',
    target: { kind: 'viewport', x: bsW + 614, y: 330, zoom: 0.7 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  return { ann, w: world, bsW, mainW };
}

/** Opens the canvas in the view "Row": the brainstorm board's right end, then Delivery and its story map, at Close. */
async function openRow(page: Page, w: Sent) {
  await page.goto(`/?canvas=${w.canvasId}&board=${w.bs}`);
  await expect(page.getByTestId(`board-frame-${w.bs}`)).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Row');
}

test('send to main and to a story map, then release', async ({ browser, page: admin }) => {
  const { ann, w, bsW } = await sendWorld(browser, admin);
  // Two stickies at the right end of the lane, next to Delivery.
  await addSticky(ann, w.bs, { id: 'x1', title: 'Saved searches', x: bsW - 900, y: 120 });
  await addSticky(ann, w.bs, { id: 'x2', title: 'Search history', x: bsW - 600, y: 120 });
  await openRow(ann, w);
  await expect(sticky(ann, 'x1')).toBeVisible();
  // Drop x1 on Delivery's lane: it is sent at once, with no Move/Clone pop-up.
  const lane = await boxOf(ann.getByTestId('lane-l1'));
  await dragTo(ann, sticky(ann, 'x1'), { x: lane.x + lane.width * 0.6, y: lane.y + lane.height / 2 });
  await expect(ann.getByTestId('drop-choice')).toHaveCount(0);
  await expect.poll(async () => (await boardOf(admin, w.main)).cards.map((c) => c.id)).toEqual(['x1']);
  expect((await boardOf(admin, w.bs)).clones?.map((k) => `${k.id}->${k.of.boardId}/${k.of.cardId}`)).toEqual([
    `x1->${w.main}/x1`,
  ]);
  await expect(ann.getByTestId('sent-x1')).toContainText('Sent · now on Delivery / Search');

  // x2 goes to the story map through the card menu (its column stands where a lane would).
  await sticky(ann, 'x2').click({ button: 'right' });
  await ann.getByTestId('menu-move-to-board').click();
  await ann.getByTestId(`menu-move-board-${w.map}`).click();
  await ann.getByTestId(`menu-move-lane-${w.map}-col-in`).click();
  await expect.poll(async () => (await boardOf(admin, w.map)).cards.map((c) => c.id)).toEqual(['x2']);
  const clone = (await boardOf(admin, w.bs)).clones?.find((k) => k.id === 'x2');
  expect(clone?.of).toEqual({ boardId: w.map, cardId: 'x2' });

  // Release the slice: the story is a card on Delivery, and the brainstorm clone now points at it.
  await boardCommand(ann, w.map, { type: 'storyMap.setSlice', slice: 1 });
  await openRow(ann, w);
  const button = ann.getByTestId(`story-release-${w.map}`);
  // The board decorator belongs to the focused board: focus the story map by its title bar.
  await ann.getByTestId(`board-frame-${w.map}`).locator('.board-frame-title').click();
  await expect(button).toHaveText('Release slice · 1');
  await expect(async () => {
    await button.click({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect.poll(async () => (await boardOf(admin, w.main)).cards.map((c) => c.id).sort()).toEqual(['x1', 'x2']);
  await expect
    .poll(async () => (await boardOf(admin, w.bs)).clones?.find((k) => k.id === 'x2')?.of)
    .toEqual({ boardId: w.main, cardId: 'x2' });
  const mapChanges = (await changesOf(admin, w.map)).length;

  // Undoing the release is refused, and says why.
  await ann.keyboard.press('Meta+z');
  await expect(notice(ann).first()).toContainText(
    `"Search history" was sent on from brainstorm Ideas night; its link now points at Delivery, so the release can't be undone`,
  );
  expect((await changesOf(admin, w.map)).length).toBe(mapChanges);
  expect((await boardOf(admin, w.main)).cards.map((c) => c.id).sort()).toEqual(['x1', 'x2']);
});

test("an editor who is no board admin can't send: the sticky snaps back and the notice says why", async ({
  browser,
  page: admin,
}) => {
  const { ann, w, bsW } = await sendWorld(browser, admin);
  expect(bsW).toBeGreaterThan(0);
  // Bob may edit the brainstorm board (its editing is open) but is not its board admin.
  const bob = await as(browser, 'bob');
  await bob.setViewportSize({ width: 2400, height: 1000 });
  await addSticky(bob, w.bs, { id: 'b1', title: 'Bobs idea', x: bsW - 900, y: 120 });
  await openRow(bob, w);
  await expect(sticky(bob, 'b1')).toBeVisible();
  const lane = await boxOf(bob.getByTestId('lane-l1'));
  await dragTo(bob, sticky(bob, 'b1'), { x: lane.x + lane.width * 0.6, y: lane.y + lane.height / 2 });
  await expect(notice(bob).first()).toContainText('Only a board admin of Ideas night can send its cards');
  await expect(bob.getByTestId('drop-choice')).toHaveCount(0);
  // The card is still on the brainstorm board, nothing arrived on Delivery and no clone was left.
  expect((await stickiesOf(admin, w.bs)).map((c) => c.id)).toEqual(['b1']);
  expect((await boardOf(admin, w.main)).cards).toEqual([]);
  expect((await boardOf(admin, w.bs)).clones ?? []).toEqual([]);
  // The menu offers no Send to board either; Ann, the facilitator, is offered it.
  await sticky(bob, 'b1').click({ button: 'right' });
  await expect(bob.getByTestId('menu-move-to-board')).toHaveCount(0);
  await bob.keyboard.press('Escape');
  await openRow(ann, w);
  await sticky(ann, 'b1').click({ button: 'right' });
  await expect(ann.getByTestId('menu-move-to-board')).toContainText('Send to board');
});

test('close the session with unsent stickies, then restore', async ({ browser, page: admin, request }) => {
  const { ann, canvasId, id } = await world(browser, admin);
  await threeStickies(ann, id);
  await addSticky(ann, id, { id: 'd', title: 'Delta', x: 1300, y: 160 });
  const proposalId = await propose(request, id, { title: 'Onboarding', cardIds: ['a', 'b'] });
  await boardCommand(ann, id, { type: 'brainstorm.accept', proposalId });
  await propose(request, id, { title: 'Later', cardIds: ['c', 'd'] });
  await openClose(ann, id, 'c');

  // One theme, two stickies in a pending proposal (it is withdrawn when the board closes): 2 stickies and 1 theme.
  await ann.getByTestId('close-session').click();
  await expect(ann.getByTestId('unsent-stickies')).toHaveText('2 stickies');
  await expect(ann.getByTestId('unsent-themes')).toHaveText('1 theme');
  await expect(ann.getByTestId('unsent-proposals')).toHaveText('1 pending proposal (withdrawn)');
  await ann.getByRole('button', { name: 'Archive with 3 unsent' }).click();
  await expect(ann.getByTestId(`board-frame-${id}`)).toHaveCount(0);
  const listed = async () =>
    ((await (await ann.request.get('/api/boards')).json()) as { id: string }[]).map((b) => b.id);
  expect(await listed()).not.toContain(id);

  // ⌘Z undoes the archive; archive again, then restore it from the canvas menu's list.
  await ann.keyboard.press('Meta+z');
  await expect(ann.getByTestId(`board-frame-${id}`)).toBeVisible();
  await ann.getByTestId('close-session').click();
  await ann.getByRole('button', { name: /^Archive with/ }).click();
  await expect(ann.getByTestId(`board-frame-${id}`)).toHaveCount(0);
  expect(await listed()).not.toContain(id);

  const pane = await boxOf(ann.locator('.react-flow__pane'));
  await ann.mouse.click(pane.x + pane.width - 20, pane.y + pane.height / 2, { button: 'right' });
  await ann.getByRole('menuitem', { name: 'Archived boards', exact: true }).click();
  const row = ann.getByTestId(`archived-board-${id}`);
  await expect(row).toContainText('Ideas night');
  await row.getByRole('button', { name: 'Restore' }).click();
  await expect(ann.getByTestId(`board-frame-${id}`)).toBeVisible();
  expect(await listed()).toContain(id);
  const doc = (await (await ann.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;
  expect(doc.placements[id]).toBeDefined();
  // Nothing of the session was lost.
  expect((await stickiesOf(ann, id)).length).toBeGreaterThanOrEqual(2);
});
