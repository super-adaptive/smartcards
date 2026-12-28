// The world of the highlighting tests and demo (e2e/highlighting.spec.ts, e2e/demo/highlighting.demo.ts), on the login
// server (access project): a canvas of its own with three boards, made over REST by the page's session (the org admin,
// so every board is theirs and the link between two of them is active at once).
import { expect, type Page } from '@playwright/test';
import type { CanvasDoc } from '../src/shared/canvas';
import { CARD_H, CARD_W, DEFAULT_HEADER_WIDTH, FRAME_MARGIN, FRAME_TITLE_H } from '../src/shared/layout';
import { actor, addView, canvasCommand, jump, openPicker, placeAt, post } from './access-helpers';
import { cameraSettled, cardNode } from './helpers';

/**
 * Board A (two lanes): R (lane 1) and B0 (lane 2) each block W (lane 1, right of both), and "Checkout redesign" is on A
 * outside the chain. Board B: X, which W blocks over an active link, and "Tax rules". Board H: a clone of W and "Release
 * notes". A sits left, B right of it and H under B, so every card fits one page at Close (the view "Chain"); the lines
 * run away from the cards, so none is drawn across one. A card's y is within its lane.
 */
const A_CARDS = [
  { id: 'r', title: 'API keys (R)', lane: 'a-1', x: 710, y: 60 },
  { id: 'b0', title: 'Vendor contract (B0)', lane: 'a-2', x: 710, y: 60 },
  { id: 'w', title: 'Billing service (W)', lane: 'a-1', x: 1150, y: 60 },
  { id: 'elsewhere', title: 'Checkout redesign', lane: 'a-1', x: 270, y: 60 },
] as const;
const B_CARDS = [
  { id: 'x', title: 'Invoice export (X)', lane: 'b-1', x: 40, y: 60 },
  { id: 'unrelated', title: 'Tax rules', lane: 'b-1', x: 260, y: 60 },
] as const;
const H_CARDS = [{ id: 'bystander', title: 'Release notes', lane: 'h-1', x: 260, y: 60 }] as const;
/** The id of W's clone on H. */
export const CLONE = 'w-on-h';
const LANE_TITLES = ['Customer value', 'Delivery'];
/** Frames are 1,756 wide; a one-lane frame is 344 tall. */
const FRAME_W = 2 * FRAME_MARGIN + DEFAULT_HEADER_WIDTH + 1400;
const ONE_LANE_H = 344;
const GAP = 100;

export interface World {
  canvasId: string;
  a: string;
  b: string;
  h: string;
}

const send = (page: Page, boardId: string, command: unknown) =>
  post(page, `/api/boards/${boardId}/commands`, { command, actor });
const canvasDoc = async (page: Page, canvasId: string) =>
  (await (await page.request.get(`/api/canvases/${canvasId}`)).json()) as CanvasDoc;

/** The world on a new canvas `canvasId`; the view "Chain" shows every card at `zoom` (Close needs at least 0.63). */
export async function makeWorld(page: Page, canvasId: string, zoom = 0.7): Promise<World> {
  const [a, b, h] = [`${canvasId}-a`, `${canvasId}-b`, `${canvasId}-h`];
  await post(page, '/api/canvases', { id: canvasId, name: canvasId });
  const boards = [
    { id: a, title: 'Payments (A)', lanes: ['a-1', 'a-2'], cards: A_CARDS },
    { id: b, title: 'Invoicing (B)', lanes: ['b-1'], cards: B_CARDS },
    { id: h, title: 'Release train (H)', lanes: ['h-1'], cards: H_CARDS },
  ] as const;
  for (const board of boards) {
    await post(page, '/api/boards', { id: board.id, title: board.title, canvasId });
    for (const [n, laneId] of board.lanes.entries()) {
      await send(page, board.id, { type: 'lane.create', lane: { id: laneId, title: LANE_TITLES[n] } });
    }
    for (const c of board.cards) {
      await send(page, board.id, {
        type: 'card.create',
        card: { id: c.id, laneId: c.lane, title: c.title, statusId: 'in-progress', x: c.x, y: c.y },
      });
    }
  }
  await send(page, a, { type: 'relation.add', relation: { typeId: 'blocks', from: 'r', to: 'w' } });
  await send(page, a, { type: 'relation.add', relation: { typeId: 'blocks', from: 'b0', to: 'w' } });
  await canvasCommand(page, canvasId, {
    type: 'link.add',
    link: { typeId: 'blocks', from: { boardId: a, cardId: 'w' }, to: { boardId: b, cardId: 'x' } },
    via: 'from',
  });
  await send(page, h, {
    type: 'clone.add',
    clone: { id: CLONE, of: { boardId: a, cardId: 'w' }, laneId: 'h-1', x: 40, y: 60 },
  });

  // B right of A, H under B; then the view "Chain" round every card.
  const pa = (await canvasDoc(page, canvasId)).placements[a];
  if (!pa) throw new Error('A is not placed');
  await placeAt(page, canvasId, b, pa.x + FRAME_W + GAP, pa.y);
  await placeAt(page, canvasId, h, pa.x + FRAME_W + GAP, pa.y + ONE_LANE_H + GAP);
  const doc = await canvasDoc(page, canvasId);
  expect(doc.links.map((l) => l.state)).toEqual(['active']);
  const [left, right] = [doc.placements[a], doc.placements[b]];
  if (!left || !right) throw new Error('the boards are not placed');
  const header = FRAME_MARGIN + DEFAULT_HEADER_WIDTH;
  // Across: from A's card at x 270 to the end of B's at x 260; down: from the top row to H's cards.
  const x0 = left.x + header + 270;
  const x1 = right.x + header + 260 + CARD_W;
  await addView(page, canvasId, {
    name: 'Chain',
    target: {
      kind: 'viewport',
      x: (x0 + x1) / 2,
      y: left.y + FRAME_TITLE_H + 60 + (ONE_LANE_H + GAP + CARD_H) / 2,
      zoom,
    },
    filter: null,
    scope: { kind: 'canvas' },
  });
  return { canvasId, a, b, h };
}

/** Opens the canvas on board A and jumps to the view "Chain", at Close. */
export async function openChain(page: Page, w: World) {
  await page.goto(`/?board=${w.a}`);
  await expect(page.getByTestId(`board-frame-${w.a}`)).toBeVisible();
  // A zoom under 0.77 that comes from Close stays at Close (Close is entered at 0.77).
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await cameraSettled(page);
  await openPicker(page);
  await jump(page, 'Chain');
  for (const [boardId, cardId] of [
    [w.a, 'elsewhere'],
    [w.b, 'unrelated'],
    [w.h, CLONE],
  ] as const) {
    await expect(cardNode(page, boardId, cardId)).toBeVisible();
  }
}
