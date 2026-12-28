// Cross-board links (#17) in a real browser. Who may link what depends on board access, so this runs on the login
// server (e2e/access-server.ts, the seeded org admin as `--admin`). Each test has a canvas of its own with two boards,
// `<canvas>-a` and `<canvas>-b`, that sit side by side. Card c1 of A is near A's right edge and the cards of B are near
// B's left edge, so both ends of a link are on screen at Close (a frame is 1,400 + 260 wide with a 400 gap, and Close
// needs a zoom of at least 0.63): the pages jump to the shared view "Both" (zoom 0.7, centred between the two).

import type { CanvasChangeEntry, CanvasCommand, CanvasDoc } from '../src/shared/canvas';
import { CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN } from '../src/shared/layout';
import type { CanvasLink, IncomingLinks } from '../src/shared/links';
import type { Board } from '../src/shared/types';
import {
  ADMIN,
  actor,
  addBoardAdmin,
  addEditor,
  addView,
  canvasCommand,
  type Identity,
  jump,
  openPicker,
  post,
  setEditing,
  signIn,
  userIdOf,
} from './access-helpers';
import { expect, type Locator, type Page, test } from './fixtures';
import { cameraSettled, cardNode, revealLines, uniqueBoardId } from './helpers';
import { emptyCanvasPoint } from './performance-helpers';

const ERIN: Identity = { sub: 'links-erin', name: 'Erin Editor' };
const DANA: Identity = { sub: 'links-dana', name: 'Dana Editor' };
const VIC: Identity = { sub: 'links-vic', name: 'Vic Viewer' };
const BEA: Identity = { sub: 'links-bea', name: 'Bea Boardadmin' };

/**
 * The cards of a board: A's on the right of A and B's on the left of B, each row running left to right like the lines
 * that join them (a line drawn over a card would take the clicks meant for it).
 */
const CARD_X = { a: { c1: 710, c2: 930, c3: 1150 }, b: { c1: 40, c2: 260, c3: 480 } } as const;
/** B's cards sit a little lower than A's, so no link is a flat line (an empty box, which Playwright calls hidden). */
const CARD_Y = { a: 40, b: 90 } as const;
type CardId = 'c1' | 'c2' | 'c3';

/**
 * The shared view "Both": zoom 0.7 (Close) centred between A's leftmost and B's rightmost card, which are 1,900 canvas
 * units apart; the pages are 1,600 wide, so both fit.
 */
const bothView = (pa: { x: number; y: number }, pb: { x: number; y: number }) => ({
  name: 'Both',
  target: {
    kind: 'viewport' as const,
    x: (pa.x + pb.x + 2 * (FRAME_MARGIN + DEFAULT_HEADER_WIDTH) + CARD_X.a.c1 + CARD_X.b.c3 + CARD_W) / 2,
    y: pa.y + 300,
    zoom: 0.7,
  },
  filter: null,
  scope: { kind: 'canvas' as const },
});

const boardCommand = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });
/** The canvas doc as the server holds it; a failed read says so with its status, instead of a JSON parse error. */
const canvasDoc = async (page: Page, canvasId: string) => {
  const res = await page.request.get(`/api/canvases/${canvasId}`);
  if (!res.ok()) throw new Error(`reading canvas ${canvasId}: ${res.status()} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as CanvasDoc;
};
const linksOf = async (page: Page, canvasId: string) => (await canvasDoc(page, canvasId)).links;
/**
 * Polls the canvas doc until `check` passes on the link. A timeout names the link as the server last held it, with the
 * doc's version and the canvas log's last steps, so a failure can be read rather than guessed (#40).
 */
async function expectLink(page: Page, canvasId: string, linkId: string, check: (got: CanvasLink | undefined) => void) {
  await expect(async () => {
    const doc = await canvasDoc(page, canvasId);
    const got = doc.links.find((l) => l.id === linkId);
    try {
      check(got);
    } catch (e) {
      const steps = (await changesOf(page, canvasId)).slice(-4).map((c) => `${c.seq} ${c.command.type}`);
      throw new Error(
        `link ${linkId} at canvas version ${doc.version}: ${JSON.stringify(got)}; last steps: ${steps.join(', ')}\n${(e as Error).message}`,
      );
    }
  }).toPass({ timeout: 5_000 });
}

const changesOf = async (page: Page, canvasId: string) =>
  (await (await page.request.get(`/api/canvases/${canvasId}/changes`)).json()) as CanvasChangeEntry[];

/** Every page error and console error of a page, from now on. */
function errorsOf(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

interface World {
  canvasId: string;
  a: string;
  b: string;
}

/**
 * A canvas of its own with two boards made by the admin (titled "A" and "B", two lanes, three cards c1..c3 titled A1..
 * and B1..) and the shared view "Both". Both boards are for their named editors only: Erin is named on both, Dana on A
 * alone, Bea is a board admin of B alone, and Vic holds nothing, so he reads both. The admin made both boards: their
 * board admin.
 */
async function makeWorld(admin: Page, prefix: string): Promise<World> {
  const canvasId = uniqueBoardId(prefix);
  const [a, b] = [`${canvasId}-a`, `${canvasId}-b`];
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  for (const [side, boardId] of [
    ['a', a],
    ['b', b],
  ] as const) {
    await post(admin, '/api/boards', { id: boardId, title: side.toUpperCase(), canvasId });
    await boardCommand(admin, boardId, { type: 'lane.create', lane: { id: 'lane-1', title: 'First lane' } });
    await boardCommand(admin, boardId, { type: 'lane.create', lane: { id: 'lane-2', title: 'Second lane' } });
    for (const id of ['c1', 'c2', 'c3'] as const) {
      await boardCommand(admin, boardId, {
        type: 'card.create',
        card: {
          id,
          laneId: 'lane-1',
          title: `${side.toUpperCase()}${id.slice(1)}`,
          statusId: 'in-progress',
          x: CARD_X[side][id],
          y: CARD_Y[side],
        },
      });
    }
  }
  const doc = await canvasDoc(admin, canvasId);
  const [pa, pb] = [doc.placements[a], doc.placements[b]];
  if (!pa || !pb) throw new Error('the boards are not placed');
  await addView(admin, canvasId, bothView(pa, pb));
  await setEditing(admin, a, 'named');
  await setEditing(admin, b, 'named');
  await addEditor(admin, a, ERIN);
  await addEditor(admin, b, ERIN);
  await addEditor(admin, a, DANA);
  await addBoardAdmin(admin, b, BEA);
  return { canvasId, a, b };
}

/** Opens a canvas on `boardId` (which then has the focus) and shows both boards at Close. */
async function openBoth(page: Page, boardId: string) {
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId(`board-frame-${boardId}`)).toBeVisible();
  // At 0.7 a zoom that comes from Mid stays at Mid (Close is entered at 0.77), one that comes from Close stays at Close.
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Both');
  await expect(page.getByTestId(`board-frame-${boardId}`)).toBeVisible();
}

/** Every card of both boards is drawn: the pages are at Close. */
async function bothAtClose(page: Page, w: World, cards: [string, CardId][]) {
  await openBoth(page, w.a);
  for (const [boardId, id] of cards) await expect(cardNode(page, boardId, id).getByTestId(`card-${id}`)).toBeVisible();
}

const requestPicker = (page: Page) => page.getByTestId('relation-picker');
const outcomeLine = (page: Page) => page.getByTestId('relation-picker-outcome');
const edge = (page: Page, linkId: string) => page.getByTestId(`link-edge-${linkId}`);

const centre = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not on screen');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** Drags from the source dot of one card to another card; the type picker opens. */
async function drawLink(page: Page, fromCard: Locator, toCard: Locator) {
  const from = await centre(fromCard.locator('.react-flow__handle.source'));
  const to = await centre(toCard);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(requestPicker(page)).toBeVisible();
}

/** The link added since `before` (a count), once the server has it. */
async function newestLink(page: Page, canvasId: string, before: number): Promise<CanvasLink> {
  await expect.poll(async () => (await linksOf(page, canvasId)).length).toBe(before + 1);
  return (await linksOf(page, canvasId)).at(-1) as CanvasLink;
}

/** One `link.add` over REST through the start end, as the page's session; returns the new link. */
async function addLink(page: Page, w: World, from: [string, CardId], to: [string, CardId], typeId = 'blocks') {
  const before = (await linksOf(page, w.canvasId)).length;
  await canvasCommand(page, w.canvasId, {
    type: 'link.add',
    link: { typeId, from: { boardId: from[0], cardId: from[1] }, to: { boardId: to[0], cardId: to[1] } },
    via: 'from',
  } satisfies CanvasCommand);
  return newestLink(page, w.canvasId, before);
}

const setIncoming = (admin: Page, boardId: string, incomingLinks: IncomingLinks) =>
  boardCommand(admin, boardId, { type: 'config.update', patch: { incomingLinks } });

/** A click on the middle of an edge's line (the middle of the bounding box can be off a curve). */
async function clickEdge(page: Page, edgeId: string) {
  const path = page.locator(`.react-flow__edge[data-id="${edgeId}"] path.react-flow__edge-interaction`);
  const at = await path.evaluate((el) => {
    const p = el as unknown as SVGPathElement;
    const m = p.getPointAtLength(p.getTotalLength() / 2);
    const ctm = (p as unknown as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
    return { x: m.x * ctm.a + m.y * ctm.c + ctm.e, y: m.x * ctm.b + m.y * ctm.d + ctm.f };
  });
  await page.mouse.click(at.x, at.y);
}

/** The dash array of a link's line, as the browser draws it. */
const dashes = (page: Page, linkId: string) =>
  edge(page, linkId)
    .locator('path.react-flow__edge-path')
    .evaluate((el) => getComputedStyle(el).strokeDasharray);

/** The stroke width of a link's line: 3.5 while it is selected, 2 otherwise. */
const strokeWidth = (page: Page, linkId: string) =>
  edge(page, linkId)
    .locator('.react-flow__edge-path')
    .evaluate((el) => getComputedStyle(el).strokeWidth);

const openRequests = async (page: Page) => {
  await page.getByTestId('link-requests-button').click();
  const pop = page.getByRole('dialog', { name: 'Link requests' });
  await expect(pop).toBeVisible();
  return pop;
};

/** Signs everyone in, each page 1,600 wide (a context made by `signIn` has the default size). */
async function signInAll(
  browser: Parameters<typeof signIn>[0],
  baseURL: string | undefined,
  request: Parameters<typeof signIn>[2],
) {
  const wide = async (who: Identity) => {
    const page = await signIn(browser, baseURL, request, who);
    await page.setViewportSize({ width: 1600, height: 900 });
    return page;
  };
  return {
    admin: await wide(ADMIN),
    erin: await wide(ERIN),
    dana: await wide(DANA),
    vic: await wide(VIC),
    bea: await wide(BEA),
  };
}

test('an editor of both boards links them at once and every reader sees it drawn', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, vic } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-both');
  const cards: [string, CardId][] = [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ];
  await bothAtClose(erin, w, cards);
  await bothAtClose(vic, w, cards);

  await drawLink(erin, cardNode(erin, w.a, 'c1'), cardNode(erin, w.b, 'c1'));
  await expect(outcomeLine(erin)).toHaveCount(0);
  await expect(requestPicker(erin)).toContainText('A1 blocks B1');
  await requestPicker(erin)
    .getByRole('button', { name: /blocks/ })
    .click();

  const link = await newestLink(erin, w.canvasId, 0);
  expect(link).toMatchObject({ state: 'active', approval: null, typeId: 'blocks' });
  for (const page of [erin, vic]) {
    await revealLines(cardNode(page, w.a, 'c1'));
    await expect(edge(page, link.id)).toBeVisible();
    await expect(edge(page, link.id)).toHaveAttribute('data-pending', 'false');
  }
  const last = (await changesOf(erin, w.canvasId)).at(-1);
  expect(last?.command.type).toBe('link.add');
  expect(last?.principal).toBe(await userIdOf(admin, ERIN));
});

test("the board admin of both boards links them at once, even when B asks for a board admin's approval", async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-super');
  await setIncoming(admin, w.b, 'admin');
  await bothAtClose(admin, w, [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ]);

  await drawLink(admin, cardNode(admin, w.a, 'c1'), cardNode(admin, w.b, 'c1'));
  await expect(outcomeLine(admin)).toHaveCount(0);
  await requestPicker(admin)
    .getByRole('button', { name: /blocks/ })
    .click();
  const link = await newestLink(admin, w.canvasId, 0);
  expect(link).toMatchObject({ state: 'active', approval: null, typeId: 'blocks' });
  await revealLines(cardNode(admin, w.a, 'c1'));
  await expect(edge(admin, link.id)).toHaveAttribute('data-pending', 'false');
});

test("towards another team's board the setting decides: open, editor approval, admin approval", async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, dana, vic } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-setting');
  await bothAtClose(dana, w, [
    [w.a, 'c1'],
    [w.b, 'c3'],
  ]);
  await bothAtClose(vic, w, [[w.a, 'c1']]);

  const links: CanvasLink[] = [];
  const steps = [
    { setting: 'open', line: null, to: 'c1' },
    { setting: 'editor', line: 'Waits for an EDITOR of B', to: 'c2' },
    { setting: 'admin', line: 'Waits for an ADMIN of B', to: 'c3' },
  ] as const;
  for (const step of steps) {
    // Dana's picker reads her page's copy of B, which arrives live: the line it shows tells when she has the new
    // setting (B starts at "editor", so for "open" the line is there until the change arrives).
    await setIncoming(admin, w.b, step.setting);
    await drawLink(dana, cardNode(dana, w.a, 'c1'), cardNode(dana, w.b, step.to));
    if (step.line) await expect(outcomeLine(dana)).toHaveText(step.line);
    else await expect(outcomeLine(dana)).toHaveCount(0);
    await requestPicker(dana)
      .getByRole('button', { name: /blocks/ })
      .click();
    links.push(await newestLink(dana, w.canvasId, links.length));
  }
  expect(links.map((l) => [l.state, l.approval])).toEqual([
    ['active', null],
    ['pending', 'editor'],
    ['pending', 'admin'],
  ]);
  const [open, editor, admin_] = links as [CanvasLink, CanvasLink, CanvasLink];
  // Every link starts on A's c1: hovering it draws them all.
  for (const page of [dana, vic]) await revealLines(cardNode(page, w.a, 'c1'));
  await expect(edge(dana, open.id)).toHaveAttribute('data-pending', 'false');
  for (const page of [dana, vic]) {
    await expect(edge(page, editor.id)).toHaveAttribute('data-pending', 'true');
    await expect(edge(page, admin_.id)).toHaveAttribute('data-pending', 'true');
    await expect(edge(page, editor.id)).toBeVisible();
    await expect(page.getByTestId(`link-label-${editor.id}`)).toHaveText('blocks (pending)');
  }
  await expect(dana.getByTestId(`link-label-${open.id}`)).toHaveText('blocks');
  // B's Requests button counts the two waiting for it (and Vic's page has no say in it).
  await admin.goto(`/?board=${w.b}`);
  await expect(admin.getByTestId('link-requests-button')).toHaveText('Requests (2)');
});

test('an EDITOR approves and an ADMIN rejects; both are logged and live on both boards', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, dana, vic, bea } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-decide');
  await setIncoming(admin, w.b, 'editor');
  const editorLevel = await addLink(dana, w, [w.a, 'c1'], [w.b, 'c1']);
  await setIncoming(admin, w.b, 'admin');
  const adminLevel = await addLink(dana, w, [w.a, 'c2'], [w.b, 'c2']);
  expect([editorLevel.approval, adminLevel.approval]).toEqual(['editor', 'admin']);

  const cards: [string, CardId][] = [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ];
  await bothAtClose(dana, w, cards);
  await bothAtClose(vic, w, cards);
  await erin.goto(`/?board=${w.b}`);
  const pop = await openRequests(erin);
  const mine = pop.getByTestId(`link-request-${editorLevel.id}`);
  const theirs = pop.getByTestId(`link-request-${adminLevel.id}`);
  await expect(mine.getByRole('button', { name: /^Approve/ })).toBeEnabled();
  await expect(theirs.getByRole('button', { name: /^Approve/ })).toBeDisabled();
  await expect(theirs).toContainText('Needs an ADMIN');

  await mine.getByRole('button', { name: /^Approve/ }).click();
  await revealLines(cardNode(dana, w.a, 'c1'));
  await revealLines(cardNode(vic, w.a, 'c1'));
  await expect(edge(dana, editorLevel.id)).toHaveAttribute('data-pending', 'false');
  await expect(edge(vic, editorLevel.id)).toHaveAttribute('data-pending', 'false');
  // The other link starts on A's c2: from now on both pages look at that card.
  await revealLines(cardNode(dana, w.a, 'c2'));
  await revealLines(cardNode(vic, w.a, 'c2'));
  await expect(edge(dana, adminLevel.id)).toHaveAttribute('data-pending', 'true');
  await expect(edge(vic, adminLevel.id)).toHaveAttribute('data-pending', 'true');

  // Bea, ADMIN of B, rejects the other one: its line goes from every page, and A's sender keeps it as a notice.
  await bea.goto(`/?board=${w.b}`);
  const beas = await openRequests(bea);
  await beas
    .getByTestId(`link-request-${adminLevel.id}`)
    .getByRole('button', { name: /^Reject/ })
    .click();
  await expect(edge(dana, adminLevel.id)).toHaveCount(0);
  await expect(edge(vic, adminLevel.id)).toHaveCount(0);
  await dana.goto(`/?board=${w.a}`);
  const sent = (await openRequests(dana)).getByTestId(`link-sent-${adminLevel.id}`);
  await expect(sent).toContainText('Rejected by Bea Boardadmin');
  await expect(sent.getByRole('button', { name: 'Dismiss' })).toBeVisible();

  const decisions = (await changesOf(erin, w.canvasId)).filter((c) => c.command.type === 'link.decide');
  expect(decisions.map((c) => c.command.type === 'link.decide' && [c.command.state, c.command.ends])).toEqual([
    ['active', { from: { boardId: w.a, cardId: 'c1' }, to: { boardId: w.b, cardId: 'c1' } }],
    ['rejected', { from: { boardId: w.a, cardId: 'c2' }, to: { boardId: w.b, cardId: 'c2' } }],
  ]);
});

test('a link whose card is deleted shows dangling, and undo draws it again', async ({ browser, baseURL, request }) => {
  const { admin, erin } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-dangling');
  const link = await addLink(erin, w, [w.a, 'c1'], [w.b, 'c1']);
  await openBoth(erin, w.a);
  const errors = errorsOf(erin);
  await revealLines(cardNode(erin, w.a, 'c1'));
  await expect(edge(erin, link.id)).toBeVisible();

  // The card goes with its modal's Delete: that is how a card is deleted in the browser.
  await cardNode(erin, w.b, 'c1')
    .getByTestId('card-c1')
    .click({ modifiers: ['Meta'] });
  const deleting = erin.getByRole('dialog');
  await deleting.getByRole('button', { name: 'Delete', exact: true }).click();
  await deleting.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(deleting).toHaveCount(0);
  await expect(cardNode(erin, w.b, 'c1')).toHaveCount(0);
  await revealLines(cardNode(erin, w.a, 'c1'));
  await expect(edge(erin, link.id)).toHaveCount(0);
  await expect(erin.getByTestId(`link-dangling-${w.a}/c1`)).toBeVisible();

  await cardNode(erin, w.a, 'c1')
    .getByTestId('card-c1')
    .click({ modifiers: ['Meta'] });
  const modal = erin.getByRole('dialog');
  await expect(modal.getByTestId(`card-link-${link.id}`)).toContainText('The other card was deleted');
  await erin.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);

  await erin.keyboard.press('Meta+z');
  await expect(cardNode(erin, w.b, 'c1')).toBeVisible();
  await revealLines(cardNode(erin, w.a, 'c1'));
  await expect(edge(erin, link.id)).toBeVisible();
  await expect(erin.getByTestId(`link-dangling-${w.a}/c1`)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('chain highlighting follows links across boards', async ({ browser, baseURL, request }) => {
  const { admin, dana } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-chain');
  await boardCommand(admin, w.a, {
    type: 'relation.add',
    relation: { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
  });
  await boardCommand(admin, w.b, {
    type: 'relation.add',
    relation: { id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' },
  });
  await addLink(admin, w, [w.a, 'c2'], [w.b, 'c1']);
  await setIncoming(admin, w.b, 'editor');
  const waiting = await addLink(dana, w, [w.a, 'c1'], [w.b, 'c3']);
  expect(waiting.state).toBe('pending');

  await openBoth(dana, w.a);
  for (const [boardId, id] of [
    [w.a, 'c1'],
    [w.a, 'c2'],
    [w.a, 'c3'],
    [w.b, 'c1'],
    [w.b, 'c2'],
    [w.b, 'c3'],
  ] as const)
    await expect(cardNode(dana, boardId, id)).toBeVisible();
  await cardNode(dana, w.a, 'c1').getByTestId('card-c1').click();
  // A pending link is no part of the chain: its far end and the card nobody relates to are the only ones dimmed.
  const dimmed = (boardId: string, id: CardId) => expect(cardNode(dana, boardId, id));
  await dimmed(w.a, 'c3').toHaveClass(/dimmed/);
  await dimmed(w.b, 'c3').toHaveClass(/dimmed/);
  for (const [boardId, id] of [
    [w.a, 'c1'],
    [w.a, 'c2'],
    [w.b, 'c1'],
    [w.b, 'c2'],
  ] as const)
    await dimmed(boardId, id).not.toHaveClass(/dimmed/);
});

test('an unselected link is drawn plain; a selected one is thick, goes with Delete and comes back with undo', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, vic } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-delete');
  await boardCommand(admin, w.b, {
    type: 'relation.add',
    relation: { id: 'r1', typeId: 'needs', from: 'c2', to: 'c3' },
  });
  const link = await addLink(erin, w, [w.a, 'c1'], [w.b, 'c1']);
  const cards: [string, CardId][] = [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ];
  await bothAtClose(erin, w, cards);
  await bothAtClose(vic, w, cards);
  // Lines draw for the cards one looks at (lineReveal): each page hovers A's c1, so the link draws while unselected.
  await revealLines(cardNode(erin, w.a, 'c1'));
  await revealLines(cardNode(vic, w.a, 'c1'));
  await expect(edge(erin, link.id)).toBeVisible();
  expect(await strokeWidth(erin, link.id)).toBe('2px');

  // Selecting a link draws it thick; selecting a card, or a relation, lets it go.
  await clickEdge(erin, `link:${link.id}`);
  await expect.poll(() => strokeWidth(erin, link.id)).toBe('3.5px');
  await cardNode(erin, w.b, 'c3').getByTestId('card-c3').click();
  await revealLines(cardNode(erin, w.a, 'c1'));
  await expect.poll(() => strokeWidth(erin, link.id)).toBe('2px');
  await clickEdge(erin, `link:${link.id}`);
  await expect.poll(() => strokeWidth(erin, link.id)).toBe('3.5px');
  await revealLines(cardNode(erin, w.b, 'c2'));
  await clickEdge(erin, `${w.b}/r1`);
  await revealLines(cardNode(erin, w.a, 'c1'));
  await expect.poll(() => strokeWidth(erin, link.id)).toBe('2px');

  // Delete on a selected relation goes to the relation: the link stays.
  await erin.keyboard.press('Backspace');
  await expect
    .poll(async () => ((await (await erin.request.get(`/api/boards/${w.b}`)).json()) as Board).relations.length)
    .toBe(0);
  expect(await linksOf(erin, w.canvasId)).toHaveLength(1);
  await expect(edge(erin, link.id)).toBeVisible();

  // Delete on a selected link removes it, and undo draws it again.
  await clickEdge(erin, `link:${link.id}`);
  await erin.keyboard.press('Backspace');
  await revealLines(cardNode(erin, w.a, 'c1'));
  await expect(edge(erin, link.id)).toHaveCount(0);
  await expect(edge(vic, link.id)).toHaveCount(0);
  expect(await linksOf(erin, w.canvasId)).toHaveLength(0);
  await erin.keyboard.press('Meta+z');
  await expect(edge(erin, link.id)).toBeVisible();
  await expect(edge(vic, link.id)).toBeVisible();
  expect(await linksOf(erin, w.canvasId)).toHaveLength(1);

  // A VIEWER selects it and presses Delete: nothing happens.
  await clickEdge(vic, `link:${link.id}`);
  await expect.poll(() => strokeWidth(vic, link.id)).toBe('3.5px');
  const before = (await changesOf(vic, w.canvasId)).length;
  await vic.keyboard.press('Backspace');
  await expect(edge(vic, link.id)).toBeVisible();
  await expect(edge(erin, link.id)).toBeVisible();
  expect(await linksOf(vic, w.canvasId)).toHaveLength(1);
  expect((await changesOf(vic, w.canvasId)).length).toBe(before);
});

test('undo and redo of a link and a decision', async ({ browser, baseURL, request }) => {
  const { admin, erin, dana } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-undo');
  await bothAtClose(erin, w, [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ]);

  await drawLink(erin, cardNode(erin, w.a, 'c1'), cardNode(erin, w.b, 'c1'));
  await erin.keyboard.press('r'); // "Relates to"
  const link = await newestLink(erin, w.canvasId, 0);
  await expect(edge(erin, link.id)).toBeVisible();
  await erin.keyboard.press('Meta+z');
  await expect(edge(erin, link.id)).toHaveCount(0);
  expect(await linksOf(erin, w.canvasId)).toHaveLength(0);
  await erin.keyboard.press('Meta+Shift+z');
  await expect(edge(erin, link.id)).toBeVisible();
  expect((await linksOf(erin, w.canvasId)).map((l) => l.id)).toEqual([link.id]);

  // A request from Dana waits for Erin; she approves it, ⌘Z makes it wait again.
  await setIncoming(admin, w.b, 'editor');
  const asked = await addLink(dana, w, [w.a, 'c2'], [w.b, 'c2']);
  await erin.goto(`/?board=${w.b}`);
  await erin.getByTestId('link-requests-button').click();
  await erin
    .getByTestId(`link-request-${asked.id}`)
    .getByRole('button', { name: /^Approve/ })
    .click();
  await expect.poll(async () => (await linksOf(erin, w.canvasId)).find((l) => l.id === asked.id)?.state).toBe('active');
  await erin.keyboard.press('Escape'); // the popover gives the keys back to the canvas
  await expect(erin.getByRole('dialog', { name: 'Link requests' })).toHaveCount(0);
  await erin.keyboard.press('Meta+z');
  await expect
    .poll(async () => (await linksOf(erin, w.canvasId)).find((l) => l.id === asked.id)?.state)
    .toBe('pending');
  await cameraSettled(erin);
});

test('reversing a link flips it on both boards, asks the other board again, and ⌘Z restores it until that board decides', async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, dana, bea } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-reverse');
  // Erin writes both boards: A1 blocks B1, active at once.
  const link = await addLink(erin, w, [w.a, 'c1'], [w.b, 'c1']);
  expect(link).toMatchObject({ state: 'active', approval: null });
  const cards: [string, CardId][] = [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ];
  await bothAtClose(bea, w, cards);
  await bothAtClose(dana, w, cards);
  const line = (page: Page) => page.locator(`.react-flow__edge[data-id="link:${link.id}"]`);
  const forwards = `Edge from ${w.a}/c1 to ${w.b}/c1`;
  const backwards = `Edge from ${w.b}/c1 to ${w.a}/c1`;
  for (const page of [bea, dana]) await expect(line(page)).toHaveAttribute('aria-label', forwards);

  // Bea, ADMIN of B only, reverses it from B1's editor: B1 blocks A1 now waits for an EDITOR of A.
  await cardNode(bea, w.b, 'c1')
    .getByTestId('card-c1')
    .click({ modifiers: ['Meta'] });
  const row = bea.getByTestId(`card-link-${link.id}`);
  await expect(row).toContainText('Blocked by A1 (A)');
  await row.getByRole('button', { name: 'Reverse link' }).click();
  await expect(row).toContainText('Blocks A1 (A)');
  await expectLink(bea, w.canvasId, link.id, (got) =>
    expect(got).toMatchObject({
      from: { boardId: w.b, cardId: 'c1' },
      to: { boardId: w.a, cardId: 'c1' },
      state: 'pending',
      approval: 'editor',
      askedFrom: 'from',
    }),
  );
  await bea.keyboard.press('Escape');
  await expect(row).toHaveCount(0);
  // From here on both pages look at A's c1, so the link draws (lineReveal).
  for (const page of [bea, dana]) await revealLines(cardNode(page, w.a, 'c1'));
  for (const page of [bea, dana]) {
    await expect(line(page)).toHaveAttribute('aria-label', backwards);
    await expect(edge(page, link.id)).toHaveAttribute('data-pending', 'true');
    await expect(page.getByTestId(`link-label-${link.id}`)).toHaveText('blocks (pending)');
  }
  const reversals = (await changesOf(bea, w.canvasId)).filter((c) => c.command.type === 'link.reverse');
  expect(reversals).toHaveLength(1);
  expect(reversals[0]?.principal).toBe(await userIdOf(admin, BEA));

  // ⌘Z puts the active link back exactly; ⌘⇧Z reverses it again.
  await bea.keyboard.press('Meta+z');
  await expectLink(bea, w.canvasId, link.id, (got) => expect(got).toEqual(link));
  await expect(line(dana)).toHaveAttribute('aria-label', forwards);
  await expect(edge(dana, link.id)).toHaveAttribute('data-pending', 'false');
  await bea.keyboard.press('Meta+Shift+z');
  await expect(line(dana)).toHaveAttribute('aria-label', backwards);
  await expect(edge(dana, link.id)).toHaveAttribute('data-pending', 'true');

  // Dana, EDITOR of A, sees the request and approves it: Bea's ⌘Z is then refused, said in the canvas notice.
  await dana.goto(`/?board=${w.a}`);
  const pop = await openRequests(dana);
  await pop
    .getByTestId(`link-request-${link.id}`)
    .getByRole('button', { name: /^Approve/ })
    .click();
  await revealLines(cardNode(bea, w.a, 'c1'));
  await expect(edge(bea, link.id)).toHaveAttribute('data-pending', 'false');
  await bea.keyboard.press('Meta+z');
  await expect(bea.locator('.canvas-toast')).toContainText(
    `Can't undo: link "${link.id}" changed since it was reversed`,
  );
  const after = (await linksOf(bea, w.canvasId)).find((l) => l.id === link.id);
  expect(after).toMatchObject({ from: { boardId: w.b, cardId: 'c1' }, state: 'active' });
});

test("another person's logged redo sent by an EDITOR of one end only waits for the other board (#37)", async ({
  browser,
  baseURL,
  request,
}) => {
  const { admin, erin, dana } = await signInAll(browser, baseURL, request);
  const w = await makeWorld(admin, 'lk-redo');
  // Erin writes both boards: she reverses A1 blocks B1 through A and undoes it.
  const link = await addLink(erin, w, [w.a, 'c1'], [w.b, 'c1']);
  const send = (page: Page, command: unknown) =>
    post(page, `/api/canvases/${w.canvasId}/commands`, { command, actor, undo: true });
  const reversed = (await (
    await canvasCommand(erin, w.canvasId, { type: 'link.reverse', linkId: link.id, via: 'to' })
  ).json()) as { change: CanvasChangeEntry };
  const undone = (await (await send(erin, reversed.change.inverse)).json()) as { change: CanvasChangeEntry };
  await bothAtClose(dana, w, [
    [w.a, 'c1'],
    [w.b, 'c1'],
  ]);
  // Lines draw for the cards one looks at (lineReveal): Dana hovers A's c1, so the link draws.
  await revealLines(cardNode(dana, w.a, 'c1'));
  await expect(edge(dana, link.id)).toHaveAttribute('data-pending', 'false');

  // Dana, EDITOR of A only, sends Erin's logged redo: B1 blocks A1 waits for an EDITOR of B, and is drawn dashed.
  await send(dana, undone.change.inverse);
  expect((await linksOf(dana, w.canvasId)).find((l) => l.id === link.id)).toMatchObject({
    from: { boardId: w.b, cardId: 'c1' },
    to: { boardId: w.a, cardId: 'c1' },
    state: 'pending',
    approval: 'editor',
    askedFrom: 'to',
  });
  await expect(dana.locator(`.react-flow__edge[data-id="link:${link.id}"]`)).toHaveAttribute(
    'aria-label',
    `Edge from ${w.b}/c1 to ${w.a}/c1`,
  );
  await expect(edge(dana, link.id)).toHaveAttribute('data-pending', 'true');
});

test.describe('a connection from a card the person may not write', () => {
  test('opens no picker and makes no link', async ({ browser, baseURL, request }) => {
    const { admin, dana } = await signInAll(browser, baseURL, request);
    const w = await makeWorld(admin, 'lk-refuse');
    await bothAtClose(dana, w, [
      [w.a, 'c1'],
      [w.b, 'c1'],
    ]);
    // From B's c1 back to A's c1: the dots of a board she may not write are switched off, so the press pans the canvas
    // and nothing is drawn. (isValidConnection, the second gate, only ever sees connections that started on a dot.)
    const dead = cardNode(dana, w.b, 'c1').locator('.react-flow__handle.source');
    const live = cardNode(dana, w.a, 'c1').locator('.react-flow__handle.source');
    // B's dot is inert: marked off, no pointer events, and nothing at its centre is a dot. A's is the control.
    const dotAt = async (dot: Locator) => {
      const at = await centre(dot);
      return dot.evaluate(
        (el, [x, y]) => ({
          off: el.classList.contains('handle-off'),
          events: getComputedStyle(el).pointerEvents,
          hit: !!document.elementFromPoint(x as number, y as number)?.closest('.react-flow__handle'),
        }),
        [at.x, at.y],
      );
    };
    expect(await dotAt(dead)).toEqual({ off: true, events: 'none', hit: false });
    expect(await dotAt(live)).toMatchObject({ off: false, events: 'all' });
    const from = await centre(dead);
    const to = await centre(cardNode(dana, w.a, 'c1'));
    await dana.mouse.move(from.x, from.y);
    await dana.mouse.down();
    await dana.mouse.move(to.x, to.y, { steps: 8 });
    await expect(dana.locator('.react-flow__connection')).toHaveCount(0);
    await dana.mouse.up();
    await expect(requestPicker(dana)).toHaveCount(0);
    expect(await linksOf(dana, w.canvasId)).toHaveLength(0);

    // The same two cards drawn from the board she may write do open the picker.
    await bothAtClose(dana, w, [
      [w.a, 'c1'],
      [w.b, 'c1'],
    ]); // the press panned the canvas: back to the view
    await drawLink(dana, cardNode(dana, w.a, 'c1'), cardNode(dana, w.b, 'c1'));
  });
});

test.describe('a pending link while the view moves', () => {
  test('is dashed at rest, drawn solid during a pan, and dashed again once the pan ends', async ({
    browser,
    baseURL,
    request,
  }) => {
    const { admin, dana } = await signInAll(browser, baseURL, request);
    const w = await makeWorld(admin, 'lk-move');
    await setIncoming(admin, w.b, 'editor');
    const link = await addLink(dana, w, [w.a, 'c1'], [w.b, 'c1']);
    expect(link.state).toBe('pending');
    await openBoth(dana, w.a);
    // A's c1 selected keeps its line drawn while the pointer pans the empty canvas (lineReveal).
    await cardNode(dana, w.a, 'c1').getByTestId('card-c1').click();
    await expect(edge(dana, link.id)).toHaveAttribute('data-pending', 'true');
    // The jump to "Both" has just ended: the dashes are back once the camera rests.
    await expect.poll(() => dashes(dana, link.id)).toBe('6px, 4px');

    // Dragging the empty canvas: the line goes solid while the view moves.
    const start = await emptyCanvasPoint(dana);
    await dana.mouse.move(start.x, start.y);
    await dana.mouse.down();
    for (let i = 1; i <= 5; i++) await dana.mouse.move(start.x + i * 8, start.y + i * 4);
    expect(await dashes(dana, link.id)).toBe('none');
    await dana.mouse.up();
    await expect.poll(() => dashes(dana, link.id)).toBe('6px, 4px');

    // A wheel pan has no end of its own: the dashes still come back once it stops.
    await dana.mouse.move(start.x, start.y);
    await dana.mouse.wheel(0, 40);
    await expect.poll(() => dashes(dana, link.id)).toBe('6px, 4px');
  });
});

test.describe('a link line drawn across a card', () => {
  test('gives the card its meeting gestures, and a plain click still selects the link', async ({
    browser,
    baseURL,
    request,
  }) => {
    const { admin, erin } = await signInAll(browser, baseURL, request);
    const w = await makeWorld(admin, 'lk-over');
    // A's c1 to B's c1 runs across A's c2 and c3, which sit on the way.
    const link = await addLink(erin, w, [w.a, 'c1'], [w.b, 'c1']);
    await bothAtClose(erin, w, [
      [w.a, 'c1'],
      [w.a, 'c2'],
      [w.b, 'c1'],
    ]);
    const card = cardNode(erin, w.a, 'c2').getByTestId('card-c2');
    // Hovering A's c1 draws the link; the pointer then goes straight onto the line, which keeps it.
    await revealLines(cardNode(erin, w.a, 'c1'));
    // The point of the line that lies inside the card.
    const box = await card.boundingBox();
    if (!box) throw new Error('not on screen');
    const at = await erin
      .locator(`.react-flow__edge[data-id="link:${link.id}"] path.react-flow__edge-interaction`)
      .evaluate((el, r) => {
        const p = el as unknown as SVGPathElement;
        const ctm = (p as unknown as SVGGraphicsElement).getScreenCTM() as DOMMatrix;
        for (let l = 0; l <= p.getTotalLength(); l += 2) {
          const m = p.getPointAtLength(l);
          const x = m.x * ctm.a + m.y * ctm.c + ctm.e;
          const y = m.x * ctm.b + m.y * ctm.d + ctm.f;
          if (x > r.x + 20 && x < r.x + r.width - 20 && y > r.y + 10 && y < r.y + r.height - 10) return { x, y };
        }
        return null;
      }, box);
    if (!at) throw new Error('the line does not cross the card');
    // The line is the topmost thing there: that is what makes the gesture worth testing.
    expect(
      await erin.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest('.react-flow__edge')?.getAttribute('data-id'),
        at,
      ),
    ).toBe(`link:${link.id}`);

    await expect(card).toHaveAttribute('data-status', 'in-progress');
    await erin.keyboard.down('Alt');
    await erin.mouse.click(at.x, at.y);
    await erin.keyboard.up('Alt');
    await expect(card).toHaveAttribute('data-status', 'done');
    expect(await strokeWidth(erin, link.id)).toBe('2px'); // the link was not selected

    // A plain click there selects the link, as before.
    await erin.mouse.click(at.x, at.y);
    await expect.poll(() => strokeWidth(erin, link.id)).toBe('3.5px');
    await expect(card).toHaveAttribute('data-status', 'done');
  });
});
