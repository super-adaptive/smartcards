import { expect, type Locator, type Page, test } from '@playwright/test';
import type { CanvasDoc } from '../../src/shared/canvas';
import { CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN } from '../../src/shared/layout';
import {
  ADMIN,
  actor,
  addBoardAdmin,
  addEditor,
  addView,
  chooseNext,
  type Identity,
  jump,
  OFFSET,
  openPicker,
  post,
  setEditing,
  signIn,
  viaProvider,
} from '../access-helpers';
import { cameraSettled, cardNode } from '../helpers';
import { caption, showCursor } from './captions';

// The login server of the access project (e2e/access-server.ts), as the access suite uses it.
test.use({ baseURL: `http://localhost:${5180 + OFFSET}` });
test.setTimeout(240_000);

const CANVAS = 'demo-meaning';
const PAY = 'demo-meaning-pay';
const PLAT = 'demo-meaning-plat';
const DANA: Identity = { sub: 'demo-meaning-dana', name: 'Dana Dev' };
const PAT: Identity = { sub: 'demo-meaning-pat', name: 'Pat Platform' };
const LANES = ['Customer value', 'Delivery', 'Enablement'];

interface DemoCard {
  id: string;
  title: string;
  lane: number;
  x: number;
  y: number;
  status: string;
}
// "Refund API" sits at Payments' right edge and "Idempotency keys" at Platform's left, so both share the Close view;
// the rest of each board runs away from the gap, so no line is drawn across a card.
const PAYMENTS: DemoCard[] = [
  { id: 'c1', title: 'Refund API', lane: 1, x: 1150, y: 40, status: 'in-progress' },
  { id: 'c2', title: 'Card tokenisation', lane: 1, x: 930, y: 40, status: 'done' },
  { id: 'c3', title: 'Checkout redesign', lane: 1, x: 710, y: 40, status: 'in-progress' },
  { id: 'c4', title: 'Ledger export', lane: 2, x: 1150, y: 40, status: 'not-started' },
  { id: 'c5', title: 'Fraud rules v2', lane: 2, x: 930, y: 40, status: 'blocked' },
  { id: 'c6', title: 'Payout schedule', lane: 3, x: 1150, y: 40, status: 'needs-decision' },
  { id: 'c7', title: 'Dispute handling', lane: 3, x: 930, y: 40, status: 'in-progress' },
];
const PLATFORM: DemoCard[] = [
  { id: 'c1', title: 'Idempotency keys', lane: 1, x: 40, y: 100, status: 'in-progress' },
  { id: 'c2', title: 'Rate limits', lane: 1, x: 260, y: 100, status: 'not-started' },
  { id: 'c3', title: 'Audit log', lane: 1, x: 480, y: 100, status: 'in-progress' },
  { id: 'c4', title: 'Service mesh', lane: 2, x: 40, y: 100, status: 'done' },
  { id: 'c5', title: 'Secrets rotation', lane: 2, x: 260, y: 100, status: 'blocked' },
  { id: 'c6', title: 'Runbook library', lane: 3, x: 40, y: 100, status: 'in-progress' },
  { id: 'c7', title: 'Error budgets', lane: 3, x: 260, y: 100, status: 'needs-decision' },
];

const send = (page: Page, boardId: string, command: unknown, extra: object = {}) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor, ...extra });

/** A board made by the admin (its board admin); with `editors`, for those named editors only. */
async function seedBoard(admin: Page, boardId: string, title: string, editors: Identity[] | null, cards: DemoCard[]) {
  await post(admin, '/api/boards', { id: boardId, title, canvasId: CANVAS });
  if (editors) {
    await setEditing(admin, boardId, 'named');
    for (const who of editors) await addEditor(admin, boardId, who);
  }
  for (const [i, laneTitle] of LANES.entries()) {
    await send(admin, boardId, { type: 'lane.create', lane: { id: `lane-${i + 1}`, title: laneTitle } });
  }
  for (const c of cards) {
    await send(admin, boardId, {
      type: 'card.create',
      card: { id: c.id, laneId: `lane-${c.lane}`, title: c.title, statusId: c.status, x: c.x, y: c.y },
    });
  }
}

/** The mouse to the centre of a locator, in steps so the cursor dot is seen travelling. */
async function glideTo(page: Page, target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on screen');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 25 });
}

test('link meaning walkthrough', async ({ page, browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  await signIn(browser, baseURL, request, DANA);
  await signIn(browser, baseURL, request, PAT);
  await post(admin, '/api/canvases', { id: CANVAS, name: 'Delivery canvas' });
  await seedBoard(admin, PAY, 'Payments', [DANA], PAYMENTS);
  await seedBoard(admin, PLAT, 'Platform', [], PLATFORM);
  await addBoardAdmin(admin, PLAT, PAT);
  await send(admin, PLAT, { type: 'config.update', patch: { incomingLinks: 'editor' } });
  // An active cross-board link, made by the orgAdmin (an editor of both boards): Refund API blocks Idempotency keys.
  await post(admin, `/api/canvases/${CANVAS}/commands`, {
    command: {
      type: 'link.add',
      link: { typeId: 'blocks', from: { boardId: PAY, cardId: 'c1' }, to: { boardId: PLAT, cardId: 'c1' } },
      via: 'from',
    },
    actor,
  });
  const doc = (await (await admin.request.get(`/api/canvases/${CANVAS}`)).json()) as CanvasDoc;
  const [pp, pl] = [doc.placements[PAY], doc.placements[PLAT]];
  if (!pp || !pl) throw new Error('the boards are not placed');
  await addView(admin, CANVAS, {
    name: 'Facing edges',
    target: {
      kind: 'viewport',
      x: (pp.x + pl.x + 2 * (FRAME_MARGIN + DEFAULT_HEADER_WIDTH) + 1150 + CARD_W + 40) / 2,
      y: pp.y + 330,
      zoom: 0.8,
    },
    filter: null,
    scope: { kind: 'canvas' },
  });

  const refund = () => cardNode(page, PAY, 'c1');
  const token = () => cardNode(page, PAY, 'c2');
  const ledger = () => cardNode(page, PAY, 'c4');
  const idem = () => cardNode(page, PLAT, 'c1');
  const idle = () => page.mouse.move(720, 980, { steps: 15 });
  const facing = async () => {
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await cameraSettled(page);
    await openPicker(page);
    await jump(page, 'Facing edges');
    await expect(refund()).toBeVisible();
    await expect(idem()).toBeVisible();
  };
  const signInAs = async (who: Identity) => {
    await chooseNext(request, who);
    await page.getByTestId('account-menu-button').click();
    await page.getByTestId('account-menu-sign-out').click();
    await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
    await page.getByRole('link', { name: 'Sign in' }).click();
    await viaProvider(page);
    await expect(page.locator('.account .me')).toHaveText(who.name);
  };
  const cmdClick = async (target: Locator) => {
    await glideTo(page, target);
    await page.waitForTimeout(500);
    await target.click({ modifiers: ['Meta'] });
  };

  // 1. Dana drags from "Card tokenisation" to "Ledger export": the picker offers sentences.
  await chooseNext(request, DANA);
  await showCursor(page);
  await page.goto(`/?board=${PAY}`);
  await viaProvider(page); // the stale main-server session meets the sign-in page first
  await expect(page.getByTestId(`board-frame-${PAY}`)).toBeVisible();
  await facing();
  await glideTo(page, token());
  const dot = await token().locator('.react-flow__handle.source').boundingBox();
  if (!dot) throw new Error('no source dot');
  await page.mouse.move(dot.x + dot.width - 3, dot.y + dot.height / 2, { steps: 10 });
  await page.waitForTimeout(500);
  await page.mouse.down();
  const to = await ledger().boundingBox();
  if (!to) throw new Error('no target card');
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 40 });
  await page.waitForTimeout(400);
  await page.mouse.up();
  const picker = page.getByTestId('relation-picker');
  await expect(picker).toBeVisible();
  await expect(picker).toContainText('Card tokenisation blocks Ledger export');
  await caption(page, 'The drag runs from subject to object: the menu says the whole sentence', 3600);
  await picker.getByRole('button', { name: /blocks/ }).hover();
  await page.waitForTimeout(500);
  await picker.getByRole('button', { name: /blocks/ }).click();
  // Lines draw only for the cards one looks at: rest the pointer on one end.
  await glideTo(page, ledger());
  await expect(page.getByTestId(/^relation-label-/)).toHaveText('blocks');
  await idle();
  await caption(page, 'The line names itself: "blocks", in the type colour', 3400);

  // 2. Each card reads the line from its own side.
  await glideTo(page, token().getByTestId('card-c2'));
  await page.waitForTimeout(400);
  await token().getByTestId('card-c2').click();
  await expect(page.getByTestId('card-back-c2')).toContainText('Blocks Ledger export');
  await idle();
  await caption(page, 'The source card says: Blocks Ledger export', 3400);
  await page.getByTestId('card-back-c2').click();
  await glideTo(page, ledger().getByTestId('card-c4'));
  await page.waitForTimeout(400);
  await ledger().getByTestId('card-c4').click();
  await expect(page.getByTestId('card-back-c4')).toContainText('Blocked by Card tokenisation');
  await idle();
  await caption(page, 'The target card says: Blocked by Card tokenisation', 3400);
  await page.getByTestId('card-back-c4').click();

  // 3. Mid zoom: the labels stay on the lines.
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await cameraSettled(page);
  await idle();
  await caption(page, 'Mid zoom keeps the words on the lines, in both places', 5200);
  await facing();

  // 4. Reverse the relation in one step.
  await cmdClick(token().getByTestId('card-c2'));
  await expect(page.getByRole('button', { name: 'Reverse relation' })).toBeVisible();
  await caption(page, 'Drew it the wrong way round? One click reverses it', 2600);
  await glideTo(page, page.getByRole('button', { name: 'Reverse relation' }));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Reverse relation' }).click();
  await expect(page.getByRole('group', { name: 'Blocked by' })).toBeVisible();
  await caption(page, 'Now the card reads: Blocked by Ledger export', 3000);
  await page.keyboard.press('Escape');
  await idle();
  await caption(page, 'The arrow turned too: the same line, the other way round', 3200);
  await page.keyboard.press('Meta+z');
  await page.waitForTimeout(800);
  await caption(page, '⌘Z puts it back', 2400);

  // 5. Pat, a board admin of Platform only, reverses the cross-board link: Payments is asked again.
  await signInAs(PAT);
  await page.goto(`/?board=${PLAT}`);
  await expect(page.getByTestId(`board-frame-${PLAT}`)).toBeVisible();
  await facing();
  await idle();
  await caption(page, 'A link between boards: Refund API blocks Idempotency keys', 3200);
  await cmdClick(idem().getByTestId('card-c1'));
  const row = page.locator('[data-testid^="card-link-"]').first();
  await expect(row).toContainText('Blocked by Refund API (Payments)');
  await glideTo(page, row.getByRole('button', { name: 'Reverse link' }));
  await page.waitForTimeout(600);
  await row.getByRole('button', { name: 'Reverse link' }).click();
  await expect(row).toContainText('Blocks Refund API (Payments)');
  await caption(page, 'Reversed from Platform: Payments must agree to be blocked', 3600);
  await page.keyboard.press('Escape');
  await glideTo(page, idem());
  await expect(page.getByTestId(/^link-label-/)).toHaveText('blocks (pending)');
  await idle();
  await caption(page, 'The reversed link waits, dashed and labelled, until Payments answers', 4200);
  await page.getByRole('button', { name: 'Mid', exact: true }).click();
  await cameraSettled(page);
  await caption(page, 'Mid zoom: "blocks (pending)" on the line', 4200);

  const video = page.video();
  await page.close();
  await video?.saveAs('demo-output/link-meaning.webm');
});
