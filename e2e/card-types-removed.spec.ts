// A card type that is gone: the board still opens, its cards say "type unavailable", keep their data and stay movable;
// with the type back the score is back. Runs against e2e/card-types-server.ts, which a test can restart.

import type { Board, Command } from '../src/shared/types';
import { authHeaders } from './auth';
import { expect, test } from './fixtures';
import { uniqueBoardId } from './helpers';

const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);
const API = `http://127.0.0.1:${4036 + OFFSET}`;
const CONTROL = `http://127.0.0.1:${4037 + OFFSET}`;
const WEB = `http://localhost:${5182 + OFFSET}`;
const headers = () => authHeaders('admin', 'types');
const actor = { kind: 'person', personId: 'u-admin' };

test.setTimeout(90_000);

test('a removed type degrades to "type unavailable", keeps its data and the card stays movable', async ({
  page,
  request,
}) => {
  const cmd = async (boardId: string, command: Command) => {
    const res = await request.post(`${API}/api/boards/${boardId}/commands`, {
      data: { command, actor },
      headers: headers(),
    });
    if (!res.ok()) throw new Error(`${command.type} failed: ${res.status()} ${await res.text()}`);
  };
  const boardId = uniqueBoardId('removed');
  // On a canvas of its own, as `seedBoard` does: opening it loads no other test's boards.
  await request.post(`${API}/api/canvases`, { data: { id: boardId, name: boardId }, headers: headers() });
  await request.post(`${API}/api/boards`, {
    data: { id: boardId, title: boardId, canvasId: boardId },
    headers: headers(),
  });
  await cmd(boardId, {
    type: 'config.update',
    patch: {
      types: (await (await request.get(`${API}/api/boards/${boardId}`, { headers: headers() })).json()).types.map(
        (t: { id: string }) => (t.id === 'risk' ? { ...t, codeType: 'risk' } : t),
      ),
    },
  });
  await cmd(boardId, { type: 'lane.create', lane: { id: 'lane-1', title: 'First lane' } });
  await cmd(boardId, {
    type: 'card.create',
    card: {
      id: 'r1',
      laneId: 'lane-1',
      title: 'Supplier goes bust',
      typeId: 'risk',
      x: 40,
      y: 60,
      typeData: { risk: { v: '1', data: { likelihood: 3, impact: 4 } } },
    },
  });

  await page.goto(`${WEB}/?board=${boardId}`);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-r1').getByTestId('risk-score').last()).toContainText('12');

  // The type goes away.
  await request.post(`${CONTROL}/stop`);
  await request.post(`${CONTROL}/start`, { data: { cardTypes: false } });
  await page.reload();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const card = page.getByTestId('card-r1');
  await expect(card.getByTestId('type-unavailable').last()).toBeVisible();
  await expect(card).toContainText('Supplier goes bust');
  await expect(card.getByTestId('risk-score')).toHaveCount(0);

  // Data is kept and read-only in the editor.
  await card.click({ modifiers: ['Meta'] });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('type-fields-unavailable')).toBeVisible();
  await expect(dialog.getByLabel('likelihood')).toHaveValue('3');
  await expect(dialog.getByLabel('likelihood')).toHaveJSProperty('readOnly', true);
  await page.keyboard.press('Escape');

  // Status changes and moves still work, without the type's reactions.
  await card.click({ modifiers: ['Alt'] });
  await expect
    .poll(
      async () =>
        ((await (await request.get(`${API}/api/boards/${boardId}`, { headers: headers() })).json()) as Board).cards[0]
          ?.statusId,
    )
    .toBe('done');
  const box = (await card.boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        ((await (await request.get(`${API}/api/boards/${boardId}`, { headers: headers() })).json()) as Board).cards[0]
          ?.x,
    )
    .toBeGreaterThan(40);
  const kept = ((await (await request.get(`${API}/api/boards/${boardId}`, { headers: headers() })).json()) as Board)
    .cards[0];
  expect(kept?.typeData?.risk?.data).toEqual({ likelihood: 3, impact: 4 });

  // The type comes back and so does the score.
  await request.post(`${CONTROL}/stop`);
  await request.post(`${CONTROL}/start`, { data: { cardTypes: true } });
  await page.reload();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByTestId('card-r1').getByTestId('risk-score').last()).toContainText('12');
  await expect(page.getByTestId('card-r1').getByTestId('type-unavailable')).toHaveCount(0);
});
