// Moving a card to another board of its canvas (user-review phase 5), in a real browser on the login server (access
// project). The world is e2e/clone-world.ts's: Preparation (p1 "Refine the importer", p2) and Implementation (i1, i2), each
// for its named editors only. A plain drop on another board asks Move here (M) / Clone here (C) / Cancel (Esc); ⌥-drag
// clones at once; the card menu has Move to board ▸ and Clone to board ▸.

import type { CanvasDoc } from '../src/shared/canvas';
import type { HistoryItem } from '../src/shared/history';
import { DEFAULT_HEADER_WIDTH, FRAME_MARGIN } from '../src/shared/layout';
import { ADMIN, addView, type Identity, makeStoryMap, placeAt } from './access-helpers';
import {
  boardCommand,
  boardOf,
  boardPoint,
  CLONE_X,
  cardOn,
  centreOf,
  changesOf,
  dragTo,
  ERIN,
  erinWorld,
  face,
  frameOf,
  makeWorld,
  notice,
  OWNER_X,
  openAt,
  pageErrors,
  ROW_Y,
  signInWide,
  statusOf,
  type World,
} from './clone-world';
import { expect, type Page, test } from './fixtures';
import { cardNode, revealLines, stillFor } from './helpers';

// Each test signs several people in and builds a world over REST before it starts.
test.setTimeout(90_000);

const HAL: Identity = { sub: 'move-hal', name: 'Hal Host' }; // named editor of the host only
const ANN: Identity = { sub: 'move-ann', name: 'Ann Home' }; // named editor of the owner (home) only

const choice = (page: Page) => page.getByTestId('drop-choice');
/** The toolbar's notice line, where a refused write is said. */
const toolbarNotice = (page: Page) => page.locator('.toolbar span.error');

const logLengths = async (admin: Page, w: World): Promise<[number, number, number]> => [
  (await changesOf(admin, w.prep)).length,
  (await changesOf(admin, w.impl)).length,
  ((await (await admin.request.get(`/api/canvases/${w.canvasId}/changes`)).json()) as unknown[]).length,
];
const canvasOf = async (page: Page, canvasId: string) =>
  (await (await page.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;
const historyOf = async (page: Page, boardId: string, cardId: string) =>
  (await (await page.request.get(`/api/boards/${boardId}/cards/${cardId}/history`)).json()) as HistoryItem[];

/** Mouse down on `from`, then a move to `to` in steps, with the button still held. */
async function holdOver(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 15 });
}

test('Move here moves the card to the other board, its history says so, and ⌘Z brings it back in one step', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'mv-move');
  const errors = pageErrors(erin);
  await openAt(erin, w.impl);
  const before = await cardOn(admin, w.prep, 'p1');
  const [prepBefore] = await logLengths(admin, w);

  await dragTo(erin, face(erin, w.prep, 'p1'), await boardPoint(erin, w.impl, CLONE_X));
  await expect(choice(erin).getByRole('menuitem')).toHaveText(['Move here (M)', 'Clone here (C)', 'Cancel (Esc)']);
  await erin.keyboard.press('m');
  await expect(choice(erin)).toHaveCount(0);

  // Gone from home, on the host under the same id, in the lane it was let go on; no clone.
  await expect.poll(async () => (await cardOn(admin, w.impl, 'p1'))?.laneId).toBe('impl-1');
  expect(await cardOn(admin, w.prep, 'p1')).toBeUndefined();
  expect((await boardOf(admin, w.impl)).clones ?? []).toEqual([]);
  await expect(face(erin, w.impl, 'p1')).toContainText('Refine the importer');
  await expect(cardNode(erin, w.prep, 'p1')).toHaveCount(0);
  // One change on the home board, the move itself.
  const prepLog = await changesOf(admin, w.prep);
  expect(prepLog).toHaveLength(prepBefore + 1);
  expect(prepLog.at(-1)?.command.type).toBe('card.moveToBoard');

  // Its history on the host reads where it came from, in the editor's History tab too.
  expect((await historyOf(admin, w.impl, 'p1')).flatMap((i) => i.lines)).toContain('Moved here from Preparation');
  await face(erin, w.impl, 'p1').click({ modifiers: ['Meta'] });
  await erin.getByRole('tab', { name: 'History' }).click();
  await expect(erin.locator('li.cm-history-item').filter({ hasText: 'Moved here from Preparation' })).toHaveCount(1);
  await erin.keyboard.press('Escape');
  await expect(erin.getByRole('dialog')).toHaveCount(0);

  // ⌘Z: back home where it was, gone from the host, as one step (one card.moveBack on the home board).
  await erin.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => cardOn(admin, w.prep, 'p1')).toEqual(before);
  expect(await cardOn(admin, w.impl, 'p1')).toBeUndefined();
  await expect(face(erin, w.prep, 'p1')).toBeVisible();
  await expect(cardNode(erin, w.impl, 'p1')).toHaveCount(0);
  const undone = await changesOf(admin, w.prep);
  expect(undone).toHaveLength(prepBefore + 2);
  expect(undone.at(-1)?.command.type).toBe('card.moveBack');
  expect(errors).toEqual([]);
});

test('Clone here clones as before, and Cancel or Esc sends nothing', async ({ browser, baseURL, request }) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'mv-choice');
  await openAt(erin, w.impl);
  const to = await boardPoint(erin, w.impl, CLONE_X);

  // Esc: the pop-up closes, the card is home, and no board or the canvas logged anything.
  const before = await logLengths(admin, w);
  await dragTo(erin, face(erin, w.prep, 'p1'), to);
  await expect(choice(erin)).toBeVisible();
  await erin.keyboard.press('Escape');
  await expect(choice(erin)).toHaveCount(0);
  await stillFor(() => logLengths(admin, w), before, 'Esc sent nothing');
  // Cancel, clicked: the same.
  await dragTo(erin, face(erin, w.prep, 'p1'), to);
  await erin.getByTestId('drop-choice-cancel').click();
  await expect(choice(erin)).toHaveCount(0);
  await stillFor(() => logLengths(admin, w), before, 'Cancel sent nothing');
  await expect(face(erin, w.prep, 'p1')).toBeVisible();

  // C: a linked clone on the host, the card stays home.
  await dragTo(erin, face(erin, w.prep, 'p1'), to);
  await erin.keyboard.press('c');
  await expect(choice(erin)).toHaveCount(0);
  await expect.poll(async () => (await boardOf(admin, w.impl)).clones?.length ?? 0).toBe(1);
  expect((await boardOf(admin, w.impl)).clones?.[0]?.of).toEqual({ boardId: w.prep, cardId: 'p1' });
  expect(await cardOn(admin, w.prep, 'p1')).toBeDefined();
  expect(await cardOn(admin, w.impl, 'p1')).toBeUndefined();
});

test('⌥-drag marks the card, clones at once with no pop-up, and does not toggle Done', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'mv-alt');
  await openAt(erin, w.impl);
  const front = erin.getByTestId('card-p1');
  const mark = front.locator('span.drag-clone-mark');
  const start = await centreOf(face(erin, w.prep, 'p1'));
  const over = await boardPoint(erin, w.impl, CLONE_X);

  // Review Focus 5: over the host without ⌥ there is no mark; ⌥ pressed and released without a pointer move flips it.
  await holdOver(erin, start, over);
  await expect(mark).toHaveCount(0);
  await erin.keyboard.down('Alt');
  await expect(front).toHaveClass(/drag-clone/);
  await expect(mark).toBeVisible();
  await erin.keyboard.up('Alt');
  await expect(mark).toHaveCount(0);
  await expect(front).not.toHaveClass(/drag-clone/);
  // Back over its own board, ⌥ changes nothing.
  await erin.keyboard.down('Alt');
  await expect(mark).toBeVisible();
  await erin.mouse.move(start.x, start.y, { steps: 10 });
  await expect(mark).toHaveCount(0);
  // Over the host again with ⌥ held, and let go: a clone at once.
  const [prepBefore] = await logLengths(admin, w);
  await erin.mouse.move(over.x, over.y, { steps: 10 });
  await expect(mark).toBeVisible();
  await erin.mouse.up();
  await erin.keyboard.up('Alt');
  await expect(mark).toHaveCount(0);
  await expect(choice(erin)).toHaveCount(0);
  await expect.poll(async () => (await boardOf(admin, w.impl)).clones?.length ?? 0).toBe(1);
  // The ⌥ of the drop is no ⌥-click: the card is not Done, and nothing was written on its own board.
  await stillFor(() => statusOf(admin, w.prep, 'p1'), 'in-progress', 'the ⌥-drop left the status alone');
  expect(await changesOf(admin, w.prep)).toHaveLength(prepBefore);
  await expect(face(erin, w.prep, 'p1')).toHaveAttribute('data-status', 'in-progress');
});

test('a relation to a card that stays becomes a link line with its verb, and back on undo', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'mv-rel');
  await boardCommand(admin, w.prep, { type: 'relation.add', relation: { typeId: 'blocks', from: 'p1', to: 'p2' } });
  await openAt(erin, w.impl);

  await dragTo(erin, face(erin, w.prep, 'p1'), await boardPoint(erin, w.impl, CLONE_X));
  await erin.getByTestId('drop-choice-move').click();
  await expect.poll(async () => (await canvasOf(admin, w.canvasId)).links?.length ?? 0).toBe(1);
  const link = (await canvasOf(admin, w.canvasId)).links?.[0];
  if (!link) throw new Error('no link');
  // Same type and direction, active at once (Erin edits both boards); the relation left the home board.
  expect(link).toMatchObject({
    typeId: 'blocks',
    from: { boardId: w.impl, cardId: 'p1' },
    to: { boardId: w.prep, cardId: 'p2' },
    state: 'active',
  });
  expect((await boardOf(admin, w.prep)).relations).toEqual([]);
  await revealLines(face(erin, w.impl, 'p1'));
  await expect(erin.getByTestId(`link-edge-${link.id}`)).toHaveCount(1);
  await expect(erin.getByTestId(`link-label-${link.id}`)).toHaveText('blocks');

  // ⌘Z: the link goes and the relation is back on the home board.
  await erin.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await canvasOf(admin, w.canvasId)).links?.length ?? 0).toBe(0);
  expect((await boardOf(admin, w.prep)).relations).toMatchObject([{ typeId: 'blocks', from: 'p1', to: 'p2' }]);
  await revealLines(face(erin, w.prep, 'p1'));
  await expect(erin.getByTestId(`link-edge-${link.id}`)).toHaveCount(0);
});

test('the card menu moves a card to a lane of another board, into the column the lane starts with', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'mv-menu');
  // Two columns on the host: the lane's default point sits in the first one.
  await boardCommand(admin, w.impl, { type: 'zone.add', zone: { name: 'Team A' } });
  await boardCommand(admin, w.impl, { type: 'zone.add', zone: { name: 'Team B' } });
  const zones = (await boardOf(admin, w.impl)).zones;
  expect(zones.map((z) => z.name)).toEqual(['Team A', 'Team B']);
  await openAt(erin, w.impl);

  await face(erin, w.prep, 'p1').click({ button: 'right' });
  await erin.getByTestId('menu-move-to-board').click();
  await erin.getByTestId(`menu-move-board-${w.impl}`).click();
  // Its open lanes, by name; Lane 2 is picked.
  await expect(erin.getByTestId(`menu-move-lane-${w.impl}-impl-1`)).toHaveText('Lane 1');
  await erin.getByTestId(`menu-move-lane-${w.impl}-impl-2`).click();

  await expect.poll(async () => (await cardOn(admin, w.impl, 'p1'))?.laneId).toBe('impl-2');
  expect((await cardOn(admin, w.impl, 'p1'))?.zoneId).toBe(zones[0]?.id);
  expect(await cardOn(admin, w.prep, 'p1')).toBeUndefined();
  await expect(cardNode(erin, w.impl, 'p1')).toHaveCount(1);
  // Clone to board is there too, beside it.
  await face(erin, w.prep, 'p2').click({ button: 'right' });
  await expect(erin.getByTestId('menu-clone-to-board')).toBeVisible();
  await erin.keyboard.press('Escape');
});

test('an editor of the home board only is offered no move, by drop or by menu', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const ann = await signInWide(browser, baseURL, request, ANN);
  const w = await makeWorld(admin, 'mv-ann', { prep: [ANN], impl: [] });
  await openAt(ann, w.impl);
  const before = await logLengths(admin, w);

  // She may not write the host: no pop-up, the words say why, the card is home and nothing was written.
  await dragTo(ann, face(ann, w.prep, 'p1'), await boardPoint(ann, w.impl, CLONE_X));
  await expect(notice(ann)).toHaveText("You can't place cards on Implementation: you may not edit it");
  await expect(choice(ann)).toHaveCount(0);
  await stillFor(() => logLengths(admin, w), before, 'nothing was written');
  await expect(face(ann, w.prep, 'p1')).toBeVisible();
  // Her card menu has neither entry.
  await face(ann, w.prep, 'p1').click({ button: 'right' });
  await expect(ann.getByTestId('menu-open-card')).toBeVisible();
  await expect(ann.getByTestId('menu-move-to-board')).toHaveCount(0);
  await expect(ann.getByTestId('menu-clone-to-board')).toHaveCount(0);
  await ann.keyboard.press('Escape');
});

test('a story map keeps its refusals: no drop onto it, and a card released from it stays on its main board', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'mv-map');
  // A story map of Preparation below Implementation, a story released onto Preparation's first lane.
  const map = await makeStoryMap(admin, w.prep, { title: 'Preparation map' });
  const doc = await canvasOf(admin, w.canvasId);
  const [pa, pb] = [doc.placements[w.prep], doc.placements[w.impl]];
  if (!pa || !pb) throw new Error('the boards are not placed');
  await placeAt(admin, w.canvasId, map, pb.x, pb.y + 900);
  await boardCommand(admin, map, {
    type: 'storyMap.addColumn',
    column: { id: 'col-1', name: 'Import' },
    laneId: 'prep-1',
  });
  await boardCommand(admin, map, {
    type: 'storyMap.add',
    card: { id: 's1', title: 'Released story' },
    zoneId: 'col-1',
    slot: 0,
  });
  await boardCommand(admin, map, { type: 'storyMap.setSlice', slice: 1 });
  await boardCommand(admin, map, { type: 'storyMap.release' });
  await expect.poll(async () => (await cardOn(admin, w.prep, 's1'))?.laneId).toBe('prep-1');
  // Left of p1, where the view shows it.
  await boardCommand(admin, w.prep, {
    type: 'card.move',
    cardId: 's1',
    laneId: 'prep-1',
    zoneId: null,
    x: OWNER_X.p1 - 240,
    y: ROW_Y,
  });
  const header = FRAME_MARGIN + DEFAULT_HEADER_WIDTH;
  await addView(admin, w.canvasId, {
    name: 'With map',
    target: { kind: 'viewport', x: (pa.x + pb.x + 2 * header + OWNER_X.p1 + CLONE_X) / 2, y: pa.y + 650, zoom: 0.45 },
    filter: null,
    scope: { kind: 'canvas' },
  });
  await openAt(erin, w.impl, 'With map');
  await expect(frameOf(erin, map)).toBeVisible();
  const before = await logLengths(admin, w);

  // A drop on the story map: no pop-up, its refusal as before.
  await dragTo(erin, face(erin, w.prep, 'p1'), await centreOf(frameOf(erin, map)));
  await expect(choice(erin)).toHaveCount(0);
  await expect(notice(erin)).toHaveText('A story map takes no cards from other boards');
  await stillFor(() => logLengths(admin, w), before, 'a drop on the story map wrote nothing');

  // The released card is offered a move (the client can't tell), and the server refuses it in the toolbar's words.
  await dragTo(erin, face(erin, w.prep, 's1'), await boardPoint(erin, w.impl, CLONE_X));
  await erin.keyboard.press('m');
  await expect(toolbarNotice(erin)).toHaveText(
    '"Released story" was released from Preparation map: it stays on Preparation',
  );
  await stillFor(() => logLengths(admin, w), before, 'the refused move wrote nothing');
  expect(await cardOn(admin, w.prep, 's1')).toBeDefined();
  await expect(face(erin, w.prep, 's1')).toBeVisible();
});

test('Review Focus 4: an edit on the new board refuses the undo of the move and keeps the edit', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const hal = await signInWide(browser, baseURL, request, HAL);
  const w = await makeWorld(admin, 'mv-focus4', { prep: [ERIN], impl: [ERIN, HAL] });
  await openAt(erin, w.impl);
  await openAt(hal, w.impl);
  // An older step of Erin's own: p2 Done.
  await face(erin, w.prep, 'p2').click({ modifiers: ['Alt'] });
  await expect.poll(() => statusOf(admin, w.prep, 'p2')).toBe('done');

  // Erin moves p1 to Implementation; Hal, in his own browser, sees it arrive and ⌥-clicks it Done there.
  await dragTo(erin, face(erin, w.prep, 'p1'), await boardPoint(erin, w.impl, CLONE_X));
  await erin.keyboard.press('m');
  await expect(face(hal, w.impl, 'p1')).toBeVisible();
  await face(hal, w.impl, 'p1').click({ modifiers: ['Alt'] });
  await expect.poll(() => statusOf(admin, w.impl, 'p1')).toBe('done');
  await expect(face(erin, w.impl, 'p1')).toHaveAttribute('data-status', 'done');

  // Erin's ⌘Z is refused with the reason; Hal's edit stays and the card stays on Implementation.
  const refusal = `Can't undo the move: "Refine the importer" changed on Implementation since`;
  const before = await logLengths(admin, w);
  await erin.keyboard.press('ControlOrMeta+z');
  await expect(toolbarNotice(erin)).toHaveText(refusal);
  await stillFor(() => logLengths(admin, w), before, 'the refused undo wrote nothing');
  expect(await statusOf(admin, w.impl, 'p1')).toBe('done');
  expect(await cardOn(admin, w.prep, 'p1')).toBeUndefined();
  // As every refused step is (undo.ts), the move's step is dropped: the next ⌘Z carries on to Erin's older step.
  await erin.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => statusOf(admin, w.prep, 'p2')).toBe('in-progress');
  expect(await statusOf(admin, w.impl, 'p1')).toBe('done');
  expect(await cardOn(admin, w.prep, 'p1')).toBeUndefined();
});
