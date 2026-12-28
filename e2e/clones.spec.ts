// Linked clones (#16) in a real browser, on the login server (e2e/access-server.ts, the seeded org admin as `--admin`): who may
// change a clone's card depends on board access. The world (two boards, Preparation and Implementation) is
// e2e/clone-world.ts's.

import type { CanvasDoc } from '../src/shared/canvas';
import type { ChangeEntry, Command } from '../src/shared/types';
import { ADMIN, actor, canvasCommand, type Identity, post, userIdOf } from './access-helpers';
import {
  altClickAt,
  boardCommand,
  boardOf,
  boardPoint,
  boxOf,
  CLONE_X,
  cardOn,
  centreOf,
  changesOf,
  cloneTo,
  dragTo,
  ERIN,
  erinWorld,
  face,
  frameOf,
  makeWorld,
  notice,
  openAt,
  pageErrors,
  ROW_Y,
  signInWide,
  statusOf,
  stepsOf,
  type World,
} from './clone-world';
import { expect, type Locator, type Page, test } from './fixtures';
import { cameraSettled, cardNode, stillFor } from './helpers';

// Each test signs several people in and builds a world over REST before it starts.
test.setTimeout(90_000);

const VIC: Identity = { sub: 'clones-vic', name: 'Vic Viewer' }; // may only view
const HAL: Identity = { sub: 'clones-hal', name: 'Hal Host' }; // named editor of the host only
const OLGA: Identity = { sub: 'clones-olga', name: 'Olga Owner' }; // named editor of the owner only, viewer of the host

/** `clone.add` of an owner card on the host over REST, as the admin; the clone is `k1` unless said otherwise. */
const seedClone = (admin: Page, w: World, over: { id?: string; x?: number } = {}) =>
  boardCommand(admin, w.impl, {
    type: 'clone.add',
    clone: {
      id: over.id ?? 'k1',
      of: { boardId: w.prep, cardId: 'p1' },
      laneId: 'impl-1',
      x: over.x ?? CLONE_X,
      y: ROW_Y,
    },
  });

test('a clone shows its card’s title, status and fields on both boards', async ({ browser, baseURL, request }) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'cl-show');
  const vic = await signInWide(browser, baseURL, request, VIC);
  await openAt(erin, w.impl);
  await openAt(vic, w.impl);
  const p1Before = await cardOn(admin, w.prep, 'p1');

  // Erin takes p1 by its middle and lets go on the host's first lane, right of i2.
  await cloneTo(erin, face(erin, w.prep, 'p1'), await boardPoint(erin, w.impl, CLONE_X));
  await expect.poll(async () => (await boardOf(admin, w.impl)).clones?.length ?? 0).toBe(1);
  const impl = await boardOf(admin, w.impl);
  const clone = impl.clones?.[0];
  if (!clone) throw new Error('no clone');
  expect(clone).toMatchObject({ of: { boardId: w.prep, cardId: 'p1' }, laneId: 'impl-1' });
  expect(impl.cards.map((c) => c.id).sort()).toEqual(['i1', 'i2']);

  for (const page of [erin, vic]) {
    // The clone is the same card: title, status colour and a custom field, on both boards.
    const shown = face(page, w.impl, clone.id);
    await expect(shown).toBeVisible();
    await expect(shown).toContainText('Refine the importer');
    await expect(shown).toHaveAttribute('data-status', 'in-progress');
    await expect(page.getByTestId(`clone-mark-${clone.id}`)).toBeVisible();
    await expect(face(page, w.prep, 'p1')).toHaveAttribute('data-status', 'in-progress');
    // The owner's card is back where it was and says where else it is shown.
    await expect(page.getByTestId('also-on-p1')).toHaveText('Implementation');
    expect(await cardOn(admin, w.prep, 'p1')).toEqual(p1Before);
    const colour = (l: Locator) => l.evaluate((el) => getComputedStyle(el).borderTopColor);
    expect(await colour(shown)).toBe(await colour(face(page, w.prep, 'p1')));
    // Its back shows the field, on the clone and on the owner's card.
    await shown.click();
    await expect(page.getByTestId(`card-back-${clone.id}`)).toContainText('13 points');
    await page.getByTestId(`card-back-${clone.id}`).click();
    await expect(page.getByTestId(`card-back-${clone.id}`)).toBeHidden();
    await face(page, w.prep, 'p1').click();
    await expect(page.getByTestId('card-back-p1')).toContainText('13 points');
    await page.getByTestId('card-back-p1').click();
    await expect(page.getByTestId('card-back-p1')).toBeHidden();
  }
});

test('an edit through the clone is one change on the owner, live on both boards and noted on the host', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'cl-edit');
  const vic = await signInWide(browser, baseURL, request, VIC);
  await seedClone(admin, w);
  // A finished meeting on the host, then a running one that compares with it: only what changes now is marked.
  await boardCommand(admin, w.impl, { type: 'checkIn.start', baseline: { kind: 'window', hours: 24 } });
  await boardCommand(admin, w.impl, { type: 'checkIn.end' });
  await boardCommand(admin, w.impl, { type: 'checkIn.start', baseline: { kind: 'lastCheckIn' } });
  await openAt(erin, w.impl);
  await openAt(vic, w.impl);
  await erin.getByRole('button', { name: 'Join check-in' }).click();
  await expect(erin.getByTestId('checkin-bar')).toBeVisible();
  // Joining starts the walk, whose camera glides to Erin's lane: measure k1 only once it has stopped, or a loaded
  // machine clicks where the card was mid-glide (the empty lane).
  await cameraSettled(erin);
  await expect(erin.getByTestId('changed-k1')).toHaveCount(0);
  const erinId = await userIdOf(admin, ERIN);
  const [prepBefore, implBefore] = [(await changesOf(admin, w.prep)).length, (await changesOf(admin, w.impl)).length];

  await altClickAt(erin, await centreOf(face(erin, w.impl, 'k1')));

  // Done on both boards, live on both pages (the walk frames Erin's lane, so the owner is on Vic's page only).
  await expect(face(erin, w.impl, 'k1')).toHaveAttribute('data-status', 'done');
  await expect(face(vic, w.impl, 'k1')).toHaveAttribute('data-status', 'done');
  await expect(face(vic, w.prep, 'p1')).toHaveAttribute('data-status', 'done');
  // One change on the owner, with Erin as principal; one reference entry on the host naming its seq.
  const prepLog = await changesOf(admin, w.prep);
  expect(prepLog).toHaveLength(prepBefore + 1);
  const edit = prepLog.at(-1) as ChangeEntry;
  expect(edit.command.type).toBe('card.toggleDone');
  expect(edit.principal).toBe(erinId);
  const implLog = await changesOf(admin, w.impl);
  expect(implLog).toHaveLength(implBefore + 1);
  const noted = implLog.at(-1) as ChangeEntry;
  expect(noted.command).toMatchObject({
    type: 'clone.noted',
    owner: { boardId: w.prep, seq: edit.seq },
    cloneIds: ['k1'],
  });
  expect(noted.principal).toBe(erinId);
  // The host marks the clone as changed since the last check-in.
  await expect(erin.getByTestId('changed-k1')).toBeVisible();

  // The meeting is over; Erin's page shows both boards again and Done on the owner as well.
  await boardCommand(admin, w.impl, { type: 'checkIn.end' });
  await openAt(erin, w.impl);
  await expect(face(erin, w.prep, 'p1')).toHaveAttribute('data-status', 'done');
  await expect(face(erin, w.impl, 'k1')).toHaveAttribute('data-status', 'done');
});

test('a clone follows an owner that is far outside the host’s region, live', async ({ browser, baseURL, request }) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const vic = await signInWide(browser, baseURL, request, VIC);
  const erin = await signInWide(browser, baseURL, request, ERIN);
  const w = await makeWorld(admin, 'cl-far');
  // The host is moved 8,000 units from the owner: far past the half pane of padding the live region has on each side.
  const doc = (await (await admin.request.get(`/api/canvases/${w.canvasId}`)).json()) as CanvasDoc;
  const at = doc.placements[w.prep];
  if (!at) throw new Error('the owner is not placed');
  await canvasCommand(admin, w.canvasId, { type: 'canvas.placeBoard', boardId: w.impl, x: at.x + 8000, y: at.y });
  await seedClone(admin, w, { x: 40 });
  // Vic opens on the host alone: the owner is in no region of his, only the owner of a clone he sees.
  await vic.goto(`/?board=${w.impl}`);
  await vic.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(cardNode(vic, w.prep, 'p1')).toHaveCount(0);
  await expect(face(vic, w.impl, 'k1')).toContainText('Refine the importer');
  // Erin edits the owner's card (a person with a right to, over REST); Vic's clone follows without a reload.
  await post(erin, `/api/boards/${w.prep}/commands`, {
    command: { type: 'card.update', cardId: 'p1', patch: { title: 'Refine the importer, twice' } },
    actor,
  });
  await expect(face(vic, w.impl, 'k1')).toContainText('Refine the importer, twice');
  await post(erin, `/api/boards/${w.prep}/commands`, { command: { type: 'card.toggleDone', cardId: 'p1' }, actor });
  await expect(face(vic, w.impl, 'k1')).toHaveAttribute('data-status', 'done');
});

test('deleting the card on its owner leaves a placeholder on the host, and undo restores the clone', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'cl-gone');
  await seedClone(admin, w);
  const errors = pageErrors(erin);
  await openAt(erin, w.impl);
  await expect(face(erin, w.impl, 'k1')).toBeVisible();

  const before = (await boardOf(admin, w.impl)).clones?.[0];
  const deleteP1 = async () => {
    await face(erin, w.prep, 'p1').click({ modifiers: ['Meta'] });
    const modal = erin.getByRole('dialog');
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: 'Delete', exact: true }).click();
    await modal.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(modal).toHaveCount(0);
  };
  const placeholder = erin.getByTestId('clone-gone-k1');

  // PR9-RF2: the deletion draws a placeholder on the host and throws nothing.
  await deleteP1();
  await expect(placeholder).toBeVisible();
  await expect(placeholder).toContainText('Deleted on Preparation');
  expect(await cardOn(admin, w.prep, 'p1')).toBeUndefined();
  expect((await boardOf(admin, w.impl)).clones?.map((c) => c.id)).toEqual(['k1']);

  // ⌘Z brings the card back on its board and the clone whole on the host, under the same id.
  await erin.keyboard.press('ControlOrMeta+z');
  await expect(face(erin, w.prep, 'p1')).toBeVisible();
  await expect(face(erin, w.impl, 'k1')).toContainText('Refine the importer');
  await expect(placeholder).toHaveCount(0);
  expect((await boardOf(admin, w.impl)).clones?.[0]).toEqual(before); // whole: same id, lane and place

  // Delete again; the placeholder's Remove takes the clone off, and ⌘Z puts the placeholder back.
  await deleteP1();
  await expect(placeholder).toBeVisible();
  await erin.getByTestId('clone-remove-k1').click();
  await expect.poll(async () => (await boardOf(admin, w.impl)).clones?.length ?? 0).toBe(0);
  await expect(placeholder).toHaveCount(0);
  await erin.keyboard.press('ControlOrMeta+z');
  await expect(placeholder).toBeVisible();
  expect((await boardOf(admin, w.impl)).clones?.map((c) => c.id)).toEqual(['k1']);
  expect(errors).toEqual([]);
});

test('changing a clone’s card needs edit rights on its owner, wherever it is shown', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signInWide(browser, baseURL, request, ADMIN);
  const [vic, hal, olga] = [
    await signInWide(browser, baseURL, request, VIC),
    await signInWide(browser, baseURL, request, HAL),
    await signInWide(browser, baseURL, request, OLGA),
  ];
  const w = await makeWorld(admin, 'cl-roles', { prep: [OLGA], impl: [HAL] });
  await seedClone(admin, w);
  const logLengths = async (): Promise<[number, number]> => [
    (await changesOf(admin, w.prep)).length,
    (await changesOf(admin, w.impl)).length,
  ];
  const clones = async () => (await boardOf(admin, w.impl)).clones ?? [];
  for (const page of [vic, hal, olga]) {
    await openAt(page, w.impl);
    await expect(face(page, w.impl, 'k1')).toBeVisible();
  }
  const readOnly = 'Read-only: you may not edit Preparation';

  // Hal (named on the host only): the card is read-only to him, with the line saying why.
  const before = await logLengths();
  await face(hal, w.impl, 'k1').click({ modifiers: ['Alt'] });
  await expect(notice(hal)).toHaveText(readOnly);
  await stillFor(logLengths, before, 'nothing was written');
  expect(await statusOf(admin, w.prep, 'p1')).toBe('in-progress');
  // The server says the same: his write on the owner's card is refused.
  const refused = await hal.request.post(`/api/boards/${w.prep}/commands`, {
    data: { command: { type: 'card.toggleDone', cardId: 'p1' }, actor },
  });
  expect(refused.status()).toBe(403);
  // ... but the clone is the host's: he moves it to the host's second lane (one clone.move, none on the owner).
  const lane2 = await boxOf(hal.getByTestId('lane-impl-2'));
  await dragTo(hal, face(hal, w.impl, 'k1'), { x: lane2.x + lane2.width * 0.6, y: lane2.y + lane2.height / 2 });
  await expect.poll(async () => (await clones())[0]?.laneId).toBe('impl-2');
  const afterMove = await changesOf(admin, w.impl);
  expect(afterMove).toHaveLength(before[1] + 1);
  expect(stepsOf(afterMove.at(-1) as ChangeEntry)).toEqual(['clone.move']);
  const movedByHal = (await clones())[0];
  expect(await changesOf(admin, w.prep)).toHaveLength(before[0]);

  // A pure viewer gets neither: the line, no change, and the clone does not move.
  const settled = await logLengths();
  await face(vic, w.impl, 'k1').click({ modifiers: ['Alt'] });
  await expect(notice(vic)).toHaveText(readOnly);
  const vicAt = await boxOf(face(vic, w.impl, 'k1'));
  await dragTo(vic, face(vic, w.impl, 'k1'), { x: vicAt.x + vicAt.width / 2 - 120, y: vicAt.y + vicAt.height / 2 });
  await stillFor(logLengths, settled, 'the viewer wrote nothing');

  // Olga (named on the owner only, a viewer of the host): ⌥-click turns the owner's card Done, shown on both ...
  await face(olga, w.impl, 'k1').click({ modifiers: ['Alt'] });
  await expect(face(olga, w.impl, 'k1')).toHaveAttribute('data-status', 'done');
  await expect(face(olga, w.prep, 'p1')).toHaveAttribute('data-status', 'done');
  expect(await statusOf(admin, w.prep, 'p1')).toBe('done');
  // ... and so does a title typed in the clone's modal.
  await face(olga, w.impl, 'k1').click({ modifiers: ['Meta'] });
  const olgaModal = olga.getByRole('dialog');
  await expect(olgaModal).toBeVisible();
  await olgaModal.getByLabel('Title').fill('Typed by Olga through the clone');
  await expect
    .poll(async () => (await cardOn(admin, w.prep, 'p1'))?.title, { timeout: 20_000 })
    .toBe('Typed by Olga through the clone');
  await olga.keyboard.press('Escape');
  await expect(olgaModal).toHaveCount(0);
  // ... but she may not move the host's clone: her drag snaps back.
  const olgaClone = face(olga, w.impl, 'k1');
  // (Her page has Hal's move once the clone is where his page has it; the pages share a camera.)
  await expect.poll(async () => boxOf(olgaClone)).toEqual(await boxOf(face(hal, w.impl, 'k1')));
  // Relative to the host's frame: a drag that moves nothing may still pan the pane.
  const inFrame = async () => {
    const [c, f] = [await boxOf(olgaClone), await boxOf(frameOf(olga, w.impl))];
    return { x: c.x - f.x, y: c.y - f.y };
  };
  const olgaAt = await inFrame();
  const lane1 = await boxOf(olga.getByTestId('lane-impl-1'));
  const written = await logLengths();
  await dragTo(olga, olgaClone, { x: lane1.x + lane1.width * 0.5, y: lane1.y + lane1.height / 2 });
  await stillFor(logLengths, written, 'the viewer of the host moved nothing');
  expect(await inFrame()).toEqual(olgaAt);
  expect((await clones())[0]).toEqual(movedByHal);

  // The owner's card opened through the clone is read-only to someone who may not write the owner: Vic can't type.
  await face(vic, w.impl, 'k1').click({ modifiers: ['Meta'] });
  const modal = vic.getByRole('dialog');
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel('Title')).not.toBeEditable();
  await vic.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
});

test('meeting gestures on a clone and its mark', async ({ browser, baseURL, request }) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'cl-gest');
  await seedClone(admin, w);
  await openAt(erin, w.impl);
  const clone = face(erin, w.impl, 'k1');
  await expect(clone).toBeVisible();
  const noDialog = () => expect(erin.getByRole('dialog')).toHaveCount(0);

  // ⌥-click on the mark itself toggles Done on the owner, and again toggles back.
  const mark = erin.getByTestId('clone-mark-k1');
  await expect(mark).toBeVisible();
  await altClickAt(erin, await centreOf(mark));
  await expect.poll(() => statusOf(admin, w.prep, 'p1')).toBe('done');
  await altClickAt(erin, await centreOf(mark));
  await expect.poll(() => statusOf(admin, w.prep, 'p1')).toBe('in-progress');
  await noDialog();

  // ⌃-click on the clone opens the status pop-up; one key sets the owner's status (3 is Blocked).
  await clone.click({ modifiers: ['Control'] });
  await expect(erin.getByTestId('status-popup')).toBeVisible();
  await erin.keyboard.press('3');
  await expect.poll(() => statusOf(admin, w.prep, 'p1')).toBe('blocked');
  await expect(erin.getByTestId('status-popup')).toHaveCount(0);
  await expect(clone).toHaveAttribute('data-status', 'blocked');
  await noDialog();

  // N with the pointer over the clone makes a card on the host, not on the owner.
  const prepCards = (await boardOf(admin, w.prep)).cards.length;
  const implCards = (await boardOf(admin, w.impl)).cards.length;
  const over = await centreOf(clone);
  await erin.mouse.move(over.x, over.y);
  await erin.keyboard.press('n');
  await erin.getByLabel('Card title').fill('Raised over a clone');
  await erin.keyboard.press('Enter');
  await expect.poll(async () => (await boardOf(admin, w.impl)).cards.length).toBe(implCards + 1);
  expect((await boardOf(admin, w.prep)).cards).toHaveLength(prepCards);
  expect((await boardOf(admin, w.impl)).cards.some((c) => c.title === 'Raised over a clone')).toBe(true);
  await noDialog();
});

test('undo and redo of clones and of edits through them, during a check-in walk', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'cl-walk');
  await openAt(erin, w.impl);
  const clones = async () => (await boardOf(admin, w.impl)).clones ?? [];
  // A clone made by a drop (the walk frames the host's lane, so the owner can't be dragged from once it runs).
  await cloneTo(erin, face(erin, w.prep, 'p1'), await boardPoint(erin, w.impl, CLONE_X));
  await expect.poll(async () => (await clones()).length).toBe(1);
  const id = (await clones())[0]?.id as string;
  await expect(face(erin, w.impl, id)).toBeVisible();
  // The drag focused the owner; the meeting is the host's.
  await frameOf(erin, w.impl).locator('.board-frame-title').click();
  await expect(erin.getByTestId('checkin-bar')).toHaveCount(0);
  await erin.getByRole('button', { name: '▶ Start check-in' }).click();
  await erin.getByRole('button', { name: '24 h' }).click();
  await expect(erin.getByTestId('checkin-bar')).toBeVisible();
  await cameraSettled(erin);

  // During the walk: ⌘Z removes the clone made before it, ⇧⌘Z brings it back under the same id.
  await erin.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await clones()).length).toBe(0);
  await expect(cardNode(erin, w.impl, id)).toHaveCount(0);
  await erin.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await clones()).map((c) => c.id)).toEqual([id]);
  await expect(cardNode(erin, w.impl, id)).toHaveCount(1);
  await expect(face(erin, w.impl, id)).toBeVisible();

  // ⌃-click sets the clone's status on its owner; ⌘Z restores the previous one on both boards.
  await face(erin, w.impl, id).click({ modifiers: ['Control'] });
  await expect(erin.getByTestId('status-popup')).toBeVisible();
  await erin.keyboard.press('3');
  await expect(face(erin, w.impl, id)).toHaveAttribute('data-status', 'blocked');
  expect(await statusOf(admin, w.prep, 'p1')).toBe('blocked');
  await erin.keyboard.press('ControlOrMeta+z');
  await expect(face(erin, w.impl, id)).toHaveAttribute('data-status', 'in-progress');
  await expect.poll(() => statusOf(admin, w.prep, 'p1')).toBe('in-progress');
  // One more edit through the clone, so the summary has something to count.
  await face(erin, w.impl, id).click({ modifiers: ['Alt'] });
  await expect.poll(() => statusOf(admin, w.prep, 'p1')).toBe('done');

  // The summary counts every change of the meeting, the edit through the clone among them (F10: no line for a clone).
  await erin.getByTestId('checkin-bar').getByRole('button', { name: 'End check-in' }).click();
  const summary = erin.getByTestId('checkin-summary');
  await expect(summary).toBeVisible();
  const log = await changesOf(admin, w.impl);
  const runId = log.find((e) => e.command.type === 'checkIn.start')?.checkInId;
  const counted = log.filter((e) => e.checkInId === runId && !e.command.type.startsWith('checkIn.'));
  expect(counted.some((e) => e.command.type === 'clone.noted')).toBe(true);
  await expect(summary.locator('.summary-counts')).toHaveText(`${counted.length} changes by people · 0 by agents`);
  await expect(summary.getByTestId(`summary-status-${id}`)).toHaveCount(0);
});

test('a forged clone.restore and a client-sent clone.noted are refused through REST', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, w } = await erinWorld(browser, baseURL, request, 'cl-forge');
  await seedClone(admin, w);
  const noted: Command = {
    type: 'clone.noted',
    owner: { boardId: w.prep, seq: 1, command: 'card.toggleDone' },
    cloneIds: ['k1'],
  };
  const restore = {
    type: 'clone.restore',
    clone: { id: 'ghost', of: { boardId: w.prep, cardId: 'p2' }, laneId: 'impl-1', x: 40, y: 40 },
  } as Command;
  const send = async (page: Page, command: Command) =>
    (await page.request.post(`/api/boards/${w.impl}/commands`, { data: { command, actor } })).status();
  expect([await send(erin, noted), await send(admin, noted)]).toEqual([403, 403]);
  // The guard lets a writer of the host send a restore; the host's log then refuses one it never logged (409).
  expect([await send(erin, restore), await send(admin, restore)]).toEqual([409, 409]);
  // Nothing of either was written (a first write by a person adds them to the board's people, which is no clone entry).
  const written = (await changesOf(admin, w.impl))
    .flatMap(stepsOf)
    .filter((t) => t === 'clone.noted' || t === 'clone.restore');
  expect(written).toEqual([]);
  expect((await boardOf(admin, w.impl)).clones?.map((c) => c.id)).toEqual(['k1']);
});
