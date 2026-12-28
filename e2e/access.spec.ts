// Login, board and canvas access, and tokens in a real browser. The board runs with `--auth oidc` against a fake provider (see
// e2e/access-server.ts); a test chooses who the next sign-in is by telling the provider before it opens a page.

import * as Y from 'yjs';
import { encodeTextFrame, TextFrame } from '../src/shared/live';
import { ROLE_DENIED } from '../src/shared/permissions';
import {
  ADMIN,
  addBoard,
  addBoardAdmin,
  addCanvasAdmin,
  addEditor,
  chooseAccount,
  chooseNext,
  emailOf,
  OFFSET,
  openAccount,
  openBoard,
  openUsers,
  post,
  removeBoardAdmin,
  removeCanvasAdmin,
  SIGNED_OUT,
  seedBoard,
  setEditing,
  signIn,
  userIdOf,
  viaProvider,
} from './access-helpers';
import { storageStateFor } from './auth';
import { type APIRequestContext, expect, type Page, type Route, test } from './fixtures';
import { area, areaTitle, cameraSettled, cardNode, stillFor, uniqueBoardId, viewport } from './helpers';

/** The dots to drag a relation from; they sit beside the card's face, on its React Flow node. */
const handlesOf = (page: Page, boardId: string, cardId: string) =>
  cardNode(page, boardId, cardId).locator('.react-flow__handle');

/**
 * Holds back the page's re-reads of its roles (`/api/me?canvas=`) until `release`, as a slow connection would: the page
 * keeps the controls of the role it last heard of.
 */
async function holdRoleReads(page: Page) {
  const held: Route[] = [];
  let holding = true;
  const roleRead = (url: URL) => url.pathname === '/api/me' && url.searchParams.has('canvas');
  const handler = (route: Route) => {
    if (holding) held.push(route);
    else void route.continue();
  };
  await page.route(roleRead, handler);
  return {
    release: async () => {
      holding = false;
      for (const route of held) await route.continue();
      await page.unroute(roleRead, handler);
    },
  };
}

/**
 * A refused sign-in must stop at its error page. The dev server's StrictMode starts the redirect twice, so a few
 * requests to the login are normal; a loop would keep adding them.
 */
async function expectNoLoop(page: Page, loginRequests: () => number) {
  await page.waitForTimeout(1000);
  const settled = loginRequests();
  await page.waitForTimeout(1500);
  expect(loginRequests()).toBe(settled);
  expect(settled).toBeLessThanOrEqual(2);
}

const readBoard = async (page: Page, boardId: string) =>
  (await (await page.request.get(`/api/boards/${boardId}`)).json()) as {
    lanes: { id: string; height?: number }[];
    cards: { id: string; title: string; statusId: string; x: number; y: number }[];
    people: { id: string; name: string }[];
  };

/** Puts the pointer over a lane, presses N and types a title: what a facilitator does. */
async function newCardAtPointer(page: Page, title: string, laneId = 'lane-1') {
  const lane = (await page.getByTestId(`lane-${laneId}`).boundingBox()) as { x: number; y: number; height: number };
  await page.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await page.keyboard.press('n');
  const editor = page.locator('input.title-edit');
  await expect(editor).toBeFocused();
  await editor.fill(title);
  await page.keyboard.press('Enter');
}

test('a viewer sees the board without write controls, and the meeting gestures do nothing', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  // Only named editors may edit, and Vera is not one: she is a viewer here.
  await setEditing(admin, boardId, 'named');
  const who = { sub: 'viewer-gestures', name: 'Vera Viewer' };
  const viewer = await signIn(browser, baseURL, request, who);
  await openBoard(viewer, boardId);

  await expect(viewer.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await viewer.getByTestId('account-menu-button').click();
  await expect(viewer.getByRole('menuitem', { name: 'My tokens' })).toBeVisible();
  await expect(viewer.getByRole('menuitem', { name: 'Users', exact: true })).toHaveCount(0);
  await viewer.keyboard.press('Escape');

  const card = viewer.getByTestId('card-c1');
  await card.click({ modifiers: ['Alt'] }); // would mark it done
  const popupOpened = await card.evaluate((el) => {
    // What macOS does for ⌃-click: a contextmenu event with ctrlKey.
    const r = el.getBoundingClientRect();
    el.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        button: 0,
        clientX: r.x + r.width / 2,
        clientY: r.y + r.height / 2,
      }),
    );
    return document.querySelector('[data-testid="status-popup"]') !== null;
  });
  expect(popupOpened).toBe(false);
  const lane = (await viewer.getByTestId('lane-lane-1').boundingBox()) as { x: number; y: number; height: number };
  await viewer.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await viewer.keyboard.press('n');
  // Only for "nothing happens": a viewer's undo stack is always empty, because only their own accepted writes fill it and
  // the canvas refuses every write first. What guards undo for someone with a stack is the next test.
  await viewer.keyboard.press('ControlOrMeta+z');
  // Dragging from these makes a relation, so a viewer doesn't get them.
  await expect(handlesOf(viewer, boardId, 'c1')).toHaveCount(2);
  await expect(handlesOf(viewer, boardId, 'c1').and(viewer.locator(':not(.handle-off)'))).toHaveCount(0);

  await viewer.waitForTimeout(500); // nothing is sent, so there is nothing to wait for: give a stray write time to land
  await expect(viewer.getByTestId('status-popup')).toHaveCount(0);
  await expect(viewer.locator('input.title-edit')).toHaveCount(0);
  await expect(viewer.locator('.error, [role="alert"]')).toHaveCount(0);
  await expect(card).toHaveAttribute('data-status', 'in-progress');
  const board = await readBoard(viewer, boardId);
  expect(board.cards.map((c) => [c.id, c.statusId])).toEqual([['c1', 'in-progress']]);
});

test('undo by someone demoted before their page heard of it is refused, and changes nothing', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'editor-demoted', name: 'Dee Demoted' };
  const person = await signIn(browser, baseURL, request, who);
  await openBoard(person, boardId);
  await expect(handlesOf(person, boardId, 'c1').and(person.locator(':not(.handle-off)'))).toHaveCount(2);

  // Something real on the undo stack, then the role goes while the page still thinks it may write: its re-read of the
  // roles is held back, as on a slow connection.
  await person.getByTestId('card-c1').click({ modifiers: ['Alt'] });
  await expect.poll(async () => (await readBoard(admin, boardId)).cards[0]?.statusId).toBe('done');
  const held = await holdRoleReads(person);
  await setEditing(admin, boardId, 'named');

  await person.keyboard.press('ControlOrMeta+z');
  await expect(person.locator('.error')).toContainText('Your role has changed: this was not saved.');
  expect((await readBoard(admin, boardId)).cards[0]?.statusId).toBe('done');
  // Once the page hears, the controls follow.
  await held.release();
  await expect(handlesOf(person, boardId, 'c1').and(person.locator('.handle-off'))).toHaveCount(2);
});

test('an editor creates a card that a viewer sees live', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const viewerIdentity = { sub: 'viewer-live', name: 'Livia Viewer' };
  const viewer = await signIn(browser, baseURL, request, viewerIdentity);
  await openBoard(viewer, boardId);
  const editorIdentity = { sub: 'editor-live', name: 'Eddie Editor' };
  const editor = await signIn(browser, baseURL, request, editorIdentity);
  await openBoard(editor, boardId);
  await newCardAtPointer(editor, 'Made by an editor');

  await expect
    .poll(async () => (await readBoard(editor, boardId)).cards.find((c) => c.title === 'Made by an editor')?.id)
    .toBeTruthy();
  const created = (await readBoard(editor, boardId)).cards.find((c) => c.title === 'Made by an editor');
  await expect(viewer.getByTestId(`card-${created?.id}`)).toContainText('Made by an editor');
});

test('a board admin names a viewer of the board an editor, and they can edit without a refresh', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  await setEditing(admin, boardId, 'named');
  const who = { sub: 'viewer-promoted', name: 'Pia Promoted' };
  const viewer = await signIn(browser, baseURL, request, who);
  await openBoard(viewer, boardId);
  await expect(viewer.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await addEditor(admin, boardId, who);

  // The open page follows the new role; an editor runs the meeting but has no board settings.
  await viewer.getByRole('button', { name: '+ Lane' }).click();
  await expect.poll(async () => (await readBoard(viewer, boardId)).lanes.length).toBe(2);
  await expect(viewer.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
});

test('a token made in the account dialog writes over /mcp until it is revoked', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'editor-token', name: 'Tess Tokens' };
  const editor = await signIn(browser, baseURL, request, who);
  // A token writes with its owner's roles: an EDITOR of the board's group, or it could only read.

  const dialog = await openAccount(editor, 'My tokens');
  await dialog.getByLabel('New token name').fill('feeds-bot');
  await dialog.getByRole('button', { name: 'Create token' }).click();
  const shown = dialog.getByTestId('token-secret');
  const secret = (await shown.locator('.ac-secret-value code').textContent()) ?? '';
  // The Claude Code setup comes first, with this token in it; Other clients starts with the bare URL and header.
  await expect(shown.locator('pre').first()).toContainText(`--header "Authorization: Bearer ${secret}"`);
  await shown.getByRole('button', { name: 'Other clients' }).click();
  const [mcpUrl, header] = ((await shown.locator('pre').first().textContent()) ?? '').split('\n') as [string, string];
  expect(mcpUrl).toMatch(/\/mcp$/);
  expect(header).toBe(`Authorization: Bearer ${secret}`);

  const createCard = (title: string, token: string) =>
    request.post(mcpUrl, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'create_card',
          arguments: { agent_id: 'feeds-bot', initiative: 'self', board: boardId, lane: 'lane-1', title },
        },
      },
    });
  const written = await createCard('Written by an agent', secret);
  expect(written.status()).toBe(200);
  expect(((await written.json()) as { result?: { isError?: boolean } }).result?.isError).toBeFalsy();
  expect((await readBoard(admin, boardId)).cards.map((c) => c.title)).toContain('Written by an agent');

  // The wrong scheme does not authenticate, however good the secret.
  const basic = await request.post(mcpUrl, {
    headers: { Authorization: `Basic ${Buffer.from(`x:${secret}`).toString('base64')}` },
    data: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  });
  expect(basic.status()).toBe(401);

  await dialog.getByRole('button', { name: 'Done' }).click();
  await dialog.getByRole('button', { name: 'Revoke feeds-bot' }).click();
  await dialog.getByRole('button', { name: 'Confirm revoking feeds-bot' }).click();
  await expect(dialog.getByText(/^Revoked /)).toBeVisible();
  const after = await createCard('Written after revoking', secret);
  expect(after.status()).toBe(401);
  expect((await readBoard(admin, boardId)).cards.map((c) => c.title)).not.toContain('Written after revoking');
});

test('a sign-in the provider cannot vouch for ends on an error page, without a redirect loop', async ({
  browser,
  baseURL,
  request,
}) => {
  await chooseNext(request, { sub: 'forger', name: 'Fay Forged' }, true);
  const context = await browser.newContext({ baseURL, storageState: SIGNED_OUT });
  const page = await context.newPage();
  let logins = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/auth/oidc') logins++;
  });
  await page.goto('/');
  await viaProvider(page);
  await expect(page.getByRole('heading', { name: 'Sign-in did not complete' })).toBeVisible();
  await expectNoLoop(page, () => logins);
  expect(new URL(page.url()).pathname).toBe('/auth/callback');
});

test('disabling a user ends their live page, and a new sign-in is refused without a loop', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'viewer-disabled', name: 'Dora Disabled' };
  const doomed = await signIn(browser, baseURL, request, who);
  await openBoard(doomed, boardId);

  // Once her session ends her page signs in again, so the provider must have her ready.
  await chooseNext(request, who);
  let logins = 0;
  doomed.on('request', (r) => {
    if (new URL(r.url()).pathname === '/auth/oidc') logins++;
  });
  const dialog = await openUsers(admin);
  await dialog.getByRole('button', { name: `Disable ${who.name}` }).click();
  await dialog.getByRole('button', { name: `Confirm disabling ${who.name}` }).click();
  await expect(dialog.getByRole('button', { name: `Enable ${who.name}` })).toBeVisible();

  // Her session is gone: the page asks her to sign in again, and the provider's answer is the refusal.
  await viaProvider(doomed);
  await expect(doomed.getByRole('heading', { name: 'Your access is turned off' })).toBeVisible({ timeout: 20_000 });
  await expectNoLoop(doomed, () => logins);

  // A fresh browser meets the same page.
  await chooseNext(request, who);
  const again = await (await browser.newContext({ baseURL, storageState: SIGNED_OUT })).newPage();
  await again.goto('/');
  await viaProvider(again);
  await expect(again.getByRole('heading', { name: 'Your access is turned off' })).toBeVisible();
});

test("the last organisation admin's flag is refused inline and stays", async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const dialog = await openUsers(admin);
  const flag = dialog.getByTestId(`superadmin-${await userIdOf(admin, ADMIN)}`);
  await expect(flag).toBeChecked();
  await flag.click();
  await expect(dialog.getByRole('alert')).toContainText('the last organisation admin cannot be removed or disabled');
  await expect(flag).toBeChecked();
  const me = await (await admin.request.get('/api/me')).json();
  expect(me.user.orgAdmin).toBe(true);
});

test('signing out lands on a signed-out page that stays, even with a provider that approves anyone', async ({
  browser,
  baseURL,
  request,
}) => {
  const who = { sub: 'viewer-out', name: 'Otto Out' };
  const page = await signIn(browser, baseURL, request, who);
  // The provider has someone ready, as a provider that remembers the browser would.
  await chooseNext(request, who);
  let logins = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/auth/oidc') logins++;
  });

  await chooseAccount(page, 'Sign out');
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/auth/signed-out');
  expect((await page.request.get('/api/me')).status()).toBe(401);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  expect(logins).toBe(0);

  await page.getByRole('link', { name: 'Sign in' }).click();
  await viaProvider(page);
  await expect(page.locator('.account .me')).toHaveText(who.name);
});

test('undoing the removal of a signed-in user from the roster says why, in plain words', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const editorIdentity = { sub: 'editor-roster', name: 'Rhea Roster' };
  const neighbourIdentity = { sub: 'editor-neighbour', name: 'Ned Neighbour' };
  const editor = await signIn(browser, baseURL, request, editorIdentity);
  const neighbour = await signIn(browser, baseURL, request, neighbourIdentity);
  // The people of a board are its settings: a board admin edits them.
  await addBoardAdmin(admin, boardId, editorIdentity);
  // Opening a board as someone who may write there puts you on its roster.
  await openBoard(neighbour, boardId);
  await openBoard(editor, boardId);
  await expect
    .poll(async () => (await readBoard(admin, boardId)).people.map((p) => p.name))
    .toContain(neighbourIdentity.name);

  await editor.getByRole('button', { name: 'Settings', exact: true }).click();
  await editor.getByRole('tab', { name: 'People & agents' }).click();
  const panel = editor.getByRole('tabpanel', { name: 'People & agents' });
  const row = panel
    .getByTestId(/^person-row-u-/)
    .filter({ has: editor.locator(`input[value="${neighbourIdentity.name}"]`) });
  await row.getByRole('button', { name: 'Remove' }).click();
  await panel.getByRole('button', { name: /^Save/ }).click();
  await expect
    .poll(async () => (await readBoard(admin, boardId)).people.map((p) => p.name))
    .not.toContain(neighbourIdentity.name);

  // Undo would add them back, but a user joins a board only by opening it themselves.
  await editor.getByRole('button', { name: 'Close settings' }).click();
  await editor.keyboard.press('ControlOrMeta+z');
  await expect(editor.locator('.error')).toContainText("Can't undo: a signed-in user joins a board by opening it");
  expect((await readBoard(admin, boardId)).people.map((p) => p.name)).not.toContain(neighbourIdentity.name);
});

// ---- Live: pointers, presence and shared text under a login (stage 3) ----

const API = `http://127.0.0.1:${4032 + OFFSET}`;
const SITE = `http://localhost:${5180 + OFFSET}`;

/** The saved description of a card, read over REST. */
const descriptionOf = async (page: Page, boardId: string, cardId = 'c1') =>
  (
    (await (await page.request.get(`/api/boards/${boardId}`)).json()) as {
      cards: { id: string; description?: string }[];
    }
  ).cards.find((c) => c.id === cardId)?.description ?? '';

const pointerNamed = (page: Page, name: string) =>
  page.getByTestId('pointer-layer').locator('.live-pointer-name', { hasText: name });
const presenceNamed = (page: Page, name: string) => page.getByTestId('presence-bar').locator(`[title*="${name}"]`);

/** Sweeps the mouse across the first lane: pointers are sent only while one moves, and fade after a few seconds. */
async function sweep(page: Page) {
  const lane = (await page.getByTestId('lane-lane-1').boundingBox()) as { x: number; y: number; height: number };
  for (let i = 0; i < 6; i++) await page.mouse.move(lane.x + 500 + i * 40, lane.y + lane.height / 2, { steps: 3 });
}

async function openCardModal(page: Page, cardId = 'c1') {
  await page.getByTestId(`card-${cardId}`).click({ modifiers: ['Meta'] });
  const field = page.getByRole('dialog').locator('.cm-content[aria-label="Description"]');
  await expect(field).toBeVisible();
  return field;
}

/**
 * A raw socket inside a signed-in page, so it carries that page's cookie and Origin: subscribes to the board on its
 * canvas (the board's id), joins the card's text and sends `frames` once welcomed, then reports every text message it was sent.
 */
function rawSocket(page: Page, boardId: string, script: { hello?: unknown; frames?: number[][]; pointer?: boolean }) {
  return page.evaluate(
    ({ boardId, script }) =>
      new Promise<string[]>((resolve) => {
        const ws = new WebSocket(`ws://${location.host}/api/canvases/${boardId}/live`);
        ws.binaryType = 'arraybuffer';
        const seen: string[] = [];
        ws.onopen = () => ws.send(JSON.stringify({ t: 'subscribe', boards: [boardId] }));
        ws.onmessage = (e) => {
          if (typeof e.data !== 'string') return;
          seen.push(e.data);
          if (!e.data.includes('"welcome"')) return;
          if (script.hello) ws.send(JSON.stringify(script.hello));
          ws.send(JSON.stringify({ t: 'text.join', b: boardId, cardId: 'c1' }));
          for (const f of script.frames ?? []) ws.send(new Uint8Array(f));
          if (script.pointer) {
            const send = () =>
              ws.send(JSON.stringify({ t: 'pointer', b: boardId, a: { laneId: 'lane-1', x: 700, dy: 120 } }));
            send();
            setInterval(send, 200);
          }
          setTimeout(() => resolve(seen), 1500);
        };
      }),
    { boardId, script },
  );
}

test('a signed-in viewer shows up with a pointer and in presence, sees typing live, cannot type, and the server refuses too', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  await setEditing(admin, boardId, 'named');
  const viewerWho = { sub: 'viewer-live-text', name: 'Vera Viewer' };
  const viewer = await signIn(browser, baseURL, request, viewerWho);
  await openBoard(admin, boardId);
  await openBoard(viewer, boardId);

  // Presence and a pointer, from a viewer.
  await expect(presenceNamed(admin, viewerWho.name)).toBeVisible();
  await expect
    .poll(async () => {
      await sweep(viewer);
      return pointerNamed(admin, viewerWho.name).count();
    })
    .toBe(1);

  // The editor types; the viewer watches it arrive, in a field it cannot change.
  const adminField = await openCardModal(admin);
  await adminField.click();
  await admin.keyboard.type('Typed by the admin');
  const viewerField = await openCardModal(viewer);
  await expect(viewerField).toContainText('Typed by the admin');
  await expect(viewerField).toHaveAttribute('aria-readonly', 'true');
  await expect(viewerField).toHaveAttribute('contenteditable', 'false');
  await viewerField.focus();
  await viewer.keyboard.type('nope');
  await expect(viewerField).not.toContainText('nope');

  // Past the page: the server turns an edit from a viewer's socket away, and nobody else sees it.
  const doc = new Y.Doc();
  let update: Uint8Array = new Uint8Array();
  doc.on('update', (u: Uint8Array) => {
    update = u;
  });
  doc.getText('text').insert(0, 'forged');
  const frame = Array.from(
    encodeTextFrame({ kind: TextFrame.Update, field: 'description', boardId, cardId: 'c1', payload: update }),
  );
  const seen = await rawSocket(viewer, boardId, { frames: [frame] });
  expect(seen.some((m) => m.includes('"text.error"') && m.includes('You can view this board but not edit it'))).toBe(
    true,
  );
  await expect(adminField).not.toContainText('forged');
  await expect.poll(() => descriptionOf(admin, boardId), { timeout: 15_000 }).toBe('Typed by the admin');
});

test('disabling a user removes their pointer and presence from everyone', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'viewer-vanishing', name: 'Vince Vanish' };
  const doomed = await signIn(browser, baseURL, request, who);
  const watcherWho = { sub: 'viewer-watcher', name: 'Wes Watcher' };
  const watcher = await signIn(browser, baseURL, request, watcherWho);
  await openBoard(admin, boardId);
  await openBoard(doomed, boardId);
  await openBoard(watcher, boardId);

  await expect(presenceNamed(watcher, who.name)).toBeVisible();
  await expect
    .poll(async () => {
      await sweep(doomed);
      return pointerNamed(watcher, who.name).count();
    })
    .toBe(1);

  await chooseNext(request, who); // the page of a disabled user signs in again, and gets its answer
  const dialog = await openUsers(admin);
  await dialog.getByRole('button', { name: `Disable ${who.name}` }).click();
  await dialog.getByRole('button', { name: `Confirm disabling ${who.name}` }).click();
  await expect(dialog.getByRole('button', { name: `Enable ${who.name}` })).toBeVisible();

  await expect(presenceNamed(watcher, who.name)).toHaveCount(0, { timeout: 20_000 });
  await expect(pointerNamed(watcher, who.name)).toHaveCount(0);
  await expect(presenceNamed(admin, who.name)).toHaveCount(0);
  await expect(pointerNamed(admin, who.name)).toHaveCount(0);
});

test('the live URL refuses no session, a foreign Origin and no Origin', async ({
  browser,
  baseURL,
  playwright,
  request: signedInRequest,
}) => {
  const admin = await signIn(browser, baseURL, signedInRequest, ADMIN);
  // The project's own request context carries the saved admin session: this one carries nothing.
  const request = await playwright.request.newContext({ storageState: SIGNED_OUT });
  const boardId = await seedBoard(admin);
  const cookie = (await admin.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const upgrade = {
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  };
  const url = `${API}/api/canvases/${boardId}/live`;
  const status = async (headers: Record<string, string>) =>
    (
      await request.get(url, { headers: { ...upgrade, ...headers }, maxRedirects: 0, failOnStatusCode: false })
    ).status();

  expect(await status({ Origin: SITE })).toBe(401); // right Origin, no session
  expect(await status({ Origin: 'http://evil.example', Cookie: cookie })).toBe(403); // a session, from another site
  expect(await status({ Cookie: cookie })).toBe(403); // a session, with no Origin at all
  await request.dispose();
});

test('names come from the signed-in user, never from the client', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'viewer-honest', name: 'Hana Honest' };
  const page = await signIn(browser, baseURL, request, who);
  await openBoard(admin, boardId);

  // A socket claiming to be somebody else, then pointing.
  const claim = { t: 'hello', actor: { kind: 'person', personId: 'u-admin' }, name: 'Mallory' };
  const socket = rawSocket(page, boardId, { hello: claim, pointer: true });
  await expect(pointerNamed(admin, who.name).first()).toBeVisible();
  await expect(pointerNamed(admin, 'Mallory')).toHaveCount(0);
  await expect(presenceNamed(admin, 'Mallory')).toHaveCount(0);
  await socket;
});

/** A window too narrow for the canvas toolbar at full width, wide enough for it on one line once the title gives way. */
const TOOLBAR_SQUEEZE_W = 800;

test("an admin's toolbar stays one line with someone present: the board title gives way", async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'viewer-toolbar', name: 'Tess Toolbar' };
  const viewer = await signIn(browser, baseURL, request, who);
  await openBoard(admin, boardId);
  await openBoard(viewer, boardId);
  await expect(presenceNamed(admin, who.name)).toBeVisible();

  // Every control of a board and canvas admin (+ Area, Canvas admins, the account) and a presence avatar: no label
  // breaks, no second line.
  const toolbar = admin.locator('.react-flow__panel.toolbar');
  const oneLine = async () => {
    const heights = await toolbar.evaluate((el) =>
      [...el.querySelectorAll('button')].map((b) => [b.textContent, b.getBoundingClientRect().height] as const),
    );
    for (const [label, height] of heights) expect(height, `"${label}" is on one line`).toBeLessThan(28);
    expect((await toolbar.boundingBox())!.height, 'one line').toBeLessThan(40);
  };
  // At 1280 px, the width the account menu was made for: the badge is one button and the toolbar stays one line.
  await admin.setViewportSize({ width: 1280, height: 720 });
  await oneLine();
  // In a window too narrow for every control at full width the breadcrumb's board title ends in an ellipsis instead.
  // (The board's own controls are on its frame since phase 4, so the canvas toolbar is narrower than the old one.)
  await admin.setViewportSize({ width: TOOLBAR_SQUEEZE_W, height: 720 });
  await oneLine();
  const title = toolbar.locator('strong');
  expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(title, 'the full title is still readable').toHaveAttribute('title', (await title.textContent()) ?? '');
  // The card under the toolbar takes a click.
  await admin.getByTestId('card-c1').click({ modifiers: ['Meta'] });
  await expect(admin.getByRole('dialog')).toBeVisible();
});

test("an editor sees areas but can't change them", async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const actor = { kind: 'person', personId: 'ignored' };
  const canvasUrl = `/api/canvases/${boardId}`;
  const at = (
    (await (await admin.request.get(canvasUrl)).json()) as { placements: Record<string, { x: number; y: number }> }
  ).placements[boardId]!;
  const add = (id: string) => ({
    command: {
      type: 'area.add',
      area: {
        id,
        title: 'Payments domain',
        description: 'Money',
        x: at.x - 48,
        y: at.y - 112,
        width: 480,
        height: 320,
      },
      boardIds: [boardId],
    },
    actor,
  });
  expect((await admin.request.post(`${canvasUrl}/commands`, { data: add('pay') })).ok()).toBe(true);
  const stored = async () =>
    (await (await admin.request.get(canvasUrl)).json()) as { version: number; areas: unknown[] };

  const who = { sub: 'editor-areas', name: 'Erin Editor' };
  const editor = await signIn(browser, baseURL, request, who);
  const before = await stored();

  await editor.goto(`/?canvas=${boardId}`);
  await expect(editor.getByTestId('card-c1')).toBeVisible();
  await cameraSettled(editor);
  // The editor writes on the board, but the canvas is its canvas admin's to arrange.
  await expect(editor.getByRole('button', { name: '+ Lane' })).toBeVisible();
  await expect(area(editor, 'pay')).toBeVisible();
  await expect(editor.getByTestId('area-title-pay')).toHaveText('Payments domain');
  await expect(editor.getByTestId('add-area')).toHaveCount(0);

  // A drag on the band pans the canvas, and a click on it opens no editor.
  const band = (await areaTitle(editor, 'pay').boundingBox())!;
  const from = { x: Math.round(band.x + 120), y: Math.round(band.y + band.height / 2) };
  const vp0 = await viewport(editor);
  await editor.mouse.move(from.x, from.y);
  await editor.mouse.down();
  await editor.mouse.move(from.x + 120, from.y + 80, { steps: 10 });
  await editor.mouse.up();
  await expect
    .poll(async () => (await viewport(editor)).x - vp0.x, { message: 'the drag panned' })
    .toBeCloseTo(120, -1);
  await cameraSettled(editor);
  const moved = (await areaTitle(editor, 'pay').boundingBox())!;
  await editor.mouse.click(moved.x + 120, moved.y + moved.height / 2);
  await expect(editor.getByTestId('area-editor')).toHaveCount(0);
  expect(await stored()).toEqual(before);

  // The server refuses too.
  const refused = await editor.request.post(`${canvasUrl}/commands`, { data: add('mine') });
  expect(refused.status()).toBe(403);
  expect(await stored()).toEqual(before);
});

// ---- Board admins, named editors and canvas admins under a login (phase 3b) ----

/** Sends a canvas command with the page's session; returns the answer, refused or not. */
const canvasPost = (page: Page, canvasId: string, command: unknown) =>
  page.request.post(`/api/canvases/${canvasId}/commands`, {
    data: { command, actor: { kind: 'person', personId: 'ignored' } },
  });

/** Sends a board command with the page's session; returns the answer, refused or not. */
const boardPost = (page: Page, boardId: string, command: unknown) =>
  page.request.post(`/api/boards/${boardId}/commands`, {
    data: { command, actor: { kind: 'person', personId: 'ignored' } },
  });

const accessOf = async (page: Page, boardId: string) =>
  (
    (await (await page.request.get(`/api/boards/${boardId}`)).json()) as {
      access?: { admins: string[]; editors: string[]; editing: string };
    }
  ).access;

const canvasAdminsOf = async (page: Page, canvasId: string) =>
  ((await (await page.request.get(`/api/canvases/${canvasId}`)).json()) as { admins: string[] }).admins;

/** A personal token of the page's user, made over REST, and a call of one MCP tool with it. */
async function mcpWith(page: Page, request: APIRequestContext) {
  const res = await page.request.post('/api/tokens', { data: { name: 'access-bot' } });
  expect(res.status()).toBe(201);
  const { secret, mcpUrl } = (await res.json()) as { secret: string; mcpUrl: string };
  return async (name: string, args: Record<string, unknown>) => {
    const answer = await request.post(mcpUrl, {
      headers: { Authorization: `Bearer ${secret}` },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: { agent_id: 'access-bot', initiative: 'self', ...args } },
      },
    });
    expect(answer.status()).toBe(200);
    return ((await answer.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
}

test('a canvas admin adds a second canvas admin in the dialog, whose open page gains the canvas tools, and the last one stays', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin); // its canvas has the same id, and the admin made it: its only canvas admin
  const who = { sub: 'canvas-admin-mona', name: 'Mona Member', email: 'mona@example.com' };
  const mona = await signIn(browser, baseURL, request, who);
  const monaId = await userIdOf(admin, who);
  const adminId = await userIdOf(admin, ADMIN);
  await openBoard(mona, boardId);
  await expect(mona.getByTestId('add-area')).toHaveCount(0);
  await expect(mona.getByTestId('open-canvas-admins')).toHaveCount(0);

  await openBoard(admin, boardId);
  await admin.getByTestId('open-canvas-admins').click();
  const dialog = admin.getByTestId('canvas-admins-dialog');
  await expect(dialog).toBeVisible();
  const own = dialog.getByTestId(`canvas-admin-${adminId}`);
  await expect(own.getByRole('button', { name: 'Remove' })).toBeDisabled();
  await expect(own.getByRole('button', { name: 'Remove' })).toHaveAttribute(
    'title',
    'A canvas keeps at least one canvas admin',
  );
  await dialog.getByLabel('Person to add').selectOption({ label: who.name });
  await dialog.getByRole('button', { name: 'Add person' }).click();
  await expect(dialog.getByTestId(`canvas-admin-${monaId}`)).toContainText(who.name);
  // The list's order is the server's, not the order of adding: compare as a set.
  await expect.poll(async () => (await canvasAdminsOf(admin, boardId)).sort()).toEqual([adminId, monaId].sort());
  // Her open page hears of it: the canvas tools come, without a refresh.
  await expect(mona.getByTestId('add-area')).toBeVisible();
  await expect(mona.getByTestId('open-canvas-admins')).toBeVisible();

  await dialog.getByTestId(`canvas-admin-${monaId}`).getByRole('button', { name: 'Remove' }).click();
  await expect(dialog.getByTestId(`canvas-admin-${monaId}`)).toHaveCount(0);
  await expect.poll(() => canvasAdminsOf(admin, boardId)).toEqual([adminId]);
  await expect(mona.getByTestId('add-area')).toHaveCount(0);
  await expect(dialog.getByRole('alert')).toHaveCount(0);

  const log = (
    (await (await admin.request.get(`/api/canvases/${boardId}/changes`)).json()) as {
      actor: unknown;
      command: { type: string };
    }[]
  ).slice(-2);
  expect(log.map((e) => e.command.type)).toEqual(['canvas.addAdmin', 'canvas.removeAdmin']);
  for (const e of log) expect(e.actor).toEqual({ kind: 'person', personId: adminId });
});

test("a member sees the board admin on the frame but can't change board access or canvas admins", async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  const who = { sub: 'member-access', name: 'Gus Member' };
  const member = await signIn(browser, baseURL, request, who);
  const memberId = await userIdOf(admin, who);
  const accessBefore = await accessOf(admin, boardId);
  const canvasBefore = await (await admin.request.get(`/api/canvases/${boardId}`)).json();

  await openBoard(member, boardId);
  // Everyone may edit this board, so he runs the meeting; its settings and the canvas are not his.
  await expect(member.getByRole('button', { name: '+ Lane' })).toBeVisible();
  await expect(member.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
  await expect(member.getByTestId('open-canvas-admins')).toHaveCount(0);
  // The frame names its board admin, as text: nothing to open.
  const chip = member.getByTestId(`frame-owner-${boardId}`);
  await expect(chip).toHaveText(ADMIN.name);
  expect(await chip.evaluate((el) => el.tagName)).toBe('SPAN');

  // The server refuses his access changes (REST says only that the role does not allow it; MCP names the role: the
  // last test).
  for (const command of [
    { type: 'board.addAdmin', userId: memberId },
    { type: 'board.addEditor', userId: memberId },
    { type: 'board.setEditing', editing: 'named' },
  ]) {
    const res = await boardPost(member, boardId, command);
    expect(res.status(), command.type).toBe(403);
    expect(await res.text(), command.type).toContain(ROLE_DENIED);
  }
  const refused = await canvasPost(member, boardId, { type: 'canvas.addAdmin', userId: memberId });
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain(ROLE_DENIED);
  expect(await accessOf(admin, boardId)).toEqual(accessBefore);
  expect(await (await admin.request.get(`/api/canvases/${boardId}`)).json()).toEqual(canvasBefore);
});

/**
 * A canvas of its own with two boards, both made by the admin (their only board admin): `a` that everyone may edit
 * (lane `la`, card `ca`) and `b` that only its named editors may edit, none named yet (lane `lb`, card `cb`).
 */
async function seedPair(admin: Page) {
  const canvasId = uniqueBoardId('pair');
  const [a, b] = [`${canvasId}-a`, `${canvasId}-b`];
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  await addBoard(admin, { canvasId, boardId: a, laneId: 'la', cardId: 'ca' });
  await addBoard(admin, { canvasId, boardId: b, laneId: 'lb', cardId: 'cb' });
  await setEditing(admin, b, 'named');
  return { canvasId, a, b };
}

/** The frame's title bar opens under the toolbar, at the pane's top edge: a wheel brings it down (panning writes nothing). */
async function revealTitles(page: Page) {
  await cameraSettled(page);
  const y0 = (await viewport(page)).y;
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await viewport(page)).y).toBeGreaterThan(y0 + 50);
  await cameraSettled(page);
}

/** A point on a frame's title bar that a press really lands on: not under the toolbar, not on the owner chip. */
async function titlePoint(page: Page, boardId: string) {
  const point = await page
    .getByTestId(`board-frame-${boardId}`)
    .locator('.board-frame-title')
    .evaluate((el) => {
      const pane = document.querySelector('.react-flow')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const y = r.top + r.height / 2;
      if (y < pane.top + 60 || y > pane.bottom - 60) return null;
      const left = Math.max(r.left + 10, pane.left + 80);
      const right = Math.min(r.right - 10, pane.right - 80);
      for (let x = (left + right) / 2, i = 0; x >= left && x <= right; i++, x += (i % 2 ? 1 : -1) * i * 10) {
        const at = document.elementFromPoint(x, y);
        if (at?.closest('.board-frame-title') === el && !at.closest('.nodrag')) return { x, y };
      }
      return null;
    });
  if (!point) throw new Error(`the title bar of ${boardId} can't be reached`);
  return point;
}

/** Presses on a box's centre and drags by (dx, dy). */
async function dragBy(
  page: Page,
  box: { x: number; y: number; width: number; height: number },
  dx: number,
  dy: number,
) {
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}

const placementOf = async (page: Page, canvasId: string, boardId: string) =>
  (
    (await (await page.request.get(`/api/canvases/${canvasId}`)).json()) as {
      placements: Record<string, { x: number; y: number }>;
    }
  ).placements[boardId];

const settingsButton = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true });

test('board roles on two boards of one canvas', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const { canvasId, a, b } = await seedPair(admin);
  const erinWho = { sub: 'erin-boards', name: 'Erin Boards' };
  const danaWho = { sub: 'dana-boards', name: 'Dana Boards' };
  const erin = await signIn(browser, baseURL, request, erinWho);
  const dana = await signIn(browser, baseURL, request, danaWho);
  await addBoardAdmin(admin, a, danaWho);
  await addBoardAdmin(admin, b, danaWho);

  // Everyone may edit board a: for Erin the meeting runs as it always has.
  await openBoard(erin, a, 'ca');
  await expect(erin.getByRole('button', { name: '+ Lane' })).toBeVisible();
  await expect(settingsButton(erin)).toHaveCount(0);
  await newCardAtPointer(erin, 'Made in the meeting', 'la');
  await expect.poll(async () => (await readBoard(admin, a)).cards.map((c) => c.title)).toContain('Made in the meeting');
  await erin.getByTestId('card-ca').click({ modifiers: ['Alt'] });
  await expect.poll(async () => (await readBoard(admin, a)).cards.find((c) => c.id === 'ca')?.statusId).toBe('done');
  const laneHeight = async () => (await readBoard(admin, a)).lanes.find((l) => l.id === 'la')?.height ?? 0;
  const height0 = await laneHeight();
  const resize = erin.getByTestId('lane-la').getByTestId('lane-resize');
  // Close zoom centres the card, which leaves the lane header left of the pane: a wheel pans it in.
  const x0 = (await viewport(erin)).x;
  await erin.mouse.move(600, 400);
  await erin.mouse.wheel(-400, 0);
  await expect.poll(async () => (await viewport(erin)).x).toBeGreaterThan(x0 + 200);
  await cameraSettled(erin);
  await dragBy(erin, (await resize.boundingBox())!, 0, 100);
  await expect.poll(laneHeight).toBeGreaterThan(height0);

  // Board b is for its named editors only, and she is not one: she reads it, and the gestures and a drag do nothing.
  await openBoard(erin, b, 'cb');
  await expect(settingsButton(erin)).toHaveCount(0);
  await expect(erin.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await expect(erin.getByTestId('column-add')).toHaveCount(0);
  await expect(erin.getByTestId('lane-lb').getByTestId('lane-resize')).toHaveCount(0);
  await expect(handlesOf(erin, b, 'cb').and(erin.locator(':not(.handle-off)'))).toHaveCount(0);
  const before = await readBoard(admin, b);
  const card = erin.getByTestId('card-cb');
  await card.click({ modifiers: ['Alt'] });
  const lane = (await erin.getByTestId('lane-lb').boundingBox())!;
  await erin.mouse.move(lane.x + 600, lane.y + lane.height / 2);
  await erin.keyboard.press('n');
  await dragBy(erin, (await card.boundingBox())!, 150, 60);
  await expect(erin.locator('input.title-edit')).toHaveCount(0);
  await stillFor(async () => (await readBoard(admin, b)).cards, before.cards, 'nothing changes on board b');
  await expect(card).toHaveAttribute('data-status', 'in-progress');

  // Dana is a board admin of both: board settings on both, and she places board a (a board admin arranges its own).
  await openBoard(dana, b, 'cb');
  await expect(settingsButton(dana)).toBeVisible();
  await openBoard(dana, a, 'ca');
  await expect(settingsButton(dana)).toBeVisible();
  await dana.goto(`/?board=${a}`); // the zoom it opens at, where the whole title bar fits
  await expect(dana.getByTestId(`board-frame-${a}`)).toBeVisible();
  await revealTitles(dana);
  const placed = await placementOf(admin, canvasId, a);
  const from = await titlePoint(dana, a);
  await dana.mouse.move(from.x, from.y);
  await dana.mouse.down();
  await dana.mouse.move(from.x + 40, from.y + 160, { steps: 12 });
  await dana.mouse.up();
  await expect.poll(async () => (await placementOf(admin, canvasId, a))?.y).not.toBe(placed?.y);
});

test('a viewer account reads every canvas and changes nothing', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const c2 = await seedBoard(admin); // a canvas of its own, holding one board with its id, that everyone may edit
  // Everyone signed in reads every canvas (R16); a viewer account is a viewer on all of them.
  const hannah = await (
    await browser.newContext({ baseURL, storageState: storageStateFor('viewer', 'access') })
  ).newPage();
  await hannah.goto('/');
  await expect(hannah.locator('a[href="?canvas=default"]')).toBeVisible();
  await expect(hannah.locator(`a[href="?canvas=${c2}"]`)).toBeVisible();
  await expect(hannah.getByTestId('new-canvas')).toHaveCount(0);
  await openBoard(hannah, c2);
  await expect(hannah.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await expect(handlesOf(hannah, c2, 'c1').and(hannah.locator(':not(.handle-off)'))).toHaveCount(0);
  const refused = await boardPost(hannah, c2, { type: 'lane.create', lane: { id: 'mine', title: 'Mine' } });
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain(ROLE_DENIED);
});

test('organisation admin: the flag alone gives no board rights, the override does until it is stopped', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const boardId = await seedBoard(admin);
  await setEditing(admin, boardId, 'named');
  const samWho = { sub: 'sam-org-admin', name: 'Sam Orgadmin' };
  const sam = await signIn(browser, baseURL, request, samWho);
  const users = await openUsers(admin);
  const samFlag = users.getByTestId(`superadmin-${await userIdOf(admin, samWho)}`);
  await samFlag.click();
  await expect(samFlag).toBeChecked();

  // An organisation admin without the override is a viewer on boards and canvases they hold no role on (R14).
  await openBoard(sam, boardId);
  await expect(sam.getByTestId('add-area')).toHaveCount(0);
  await expect(settingsButton(sam)).toHaveCount(0);
  await expect(sam.getByRole('button', { name: '+ Lane' })).toHaveCount(0);

  // The override, with its reason, makes him board admin and canvas admin everywhere, until Stop.
  await sam.getByTestId('account-menu-button').click();
  await sam.getByTestId('account-menu-override').click();
  const dialog = sam.getByRole('dialog', { name: 'Emergency override' });
  await dialog.getByLabel('Reason').fill('The board admin left the company');
  await dialog.getByRole('button', { name: 'Switch on' }).click();
  const banner = sam.getByTestId('override-banner');
  await expect(banner).toContainText(/^Override on until \d\d:\d\d/);
  await expect(sam.getByTestId('add-area')).toBeVisible();
  await expect(settingsButton(sam)).toBeVisible();
  // What he writes meanwhile carries the override.
  await sam.getByRole('button', { name: '+ Lane' }).click();
  await expect
    .poll(async () => {
      const log = (await (await admin.request.get(`/api/boards/${boardId}/changes`)).json()) as {
        command: { type: string };
        override?: string;
      }[];
      return log.at(-1)?.command.type === 'lane.create' && typeof log.at(-1)?.override === 'string';
    })
    .toBe(true);
  await banner.getByRole('button', { name: 'Stop' }).click();
  await expect(banner).toHaveCount(0);
  await expect(sam.getByTestId('add-area')).toHaveCount(0);
  await expect(settingsButton(sam)).toHaveCount(0);

  // Taken back; then the admin's own flag is the last, and is refused inline.
  await samFlag.click();
  await expect(samFlag).not.toBeChecked();
  const ownFlag = users.getByTestId(`superadmin-${await userIdOf(admin, ADMIN)}`);
  await ownFlag.click();
  await expect(users.getByRole('alert')).toContainText('the last organisation admin cannot be removed or disabled');
  await expect(ownFlag).toBeChecked();
});

test('a board admin names editors in the Access section, and has nothing on the canvas', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const { canvasId, a } = await seedPair(admin);
  const erinWho = { sub: 'erin-named', name: 'Erin Named' };
  const erin = await signIn(browser, baseURL, request, erinWho);
  const tessWho = { sub: 'tess-board-admin', name: 'Tess Boardadmin' };
  const tess = await signIn(browser, baseURL, request, tessWho);
  await addBoardAdmin(admin, a, tessWho);
  const erinId = await userIdOf(admin, erinWho);
  await openBoard(erin, a, 'ca');
  await openBoard(tess, a, 'ca');

  await settingsButton(tess).click();
  const settings = tess.getByRole('dialog', { name: 'Board settings' });
  await settings.getByRole('tab', { name: 'Access' }).click();
  const editors = settings.getByRole('group', { name: 'Named editors' });
  await editors.getByLabel('Person to add').selectOption({ label: erinWho.name });
  await editors.getByRole('button', { name: 'Add person' }).click();
  await expect(settings.getByTestId(`editor-row-${erinId}`)).toContainText(erinWho.name);
  await settings.getByRole('radio', { name: 'Named editors only' }).click();
  await expect(settings.getByRole('radio', { name: 'Named editors only' })).toBeChecked();
  await expect.poll(() => accessOf(admin, a)).toMatchObject({ editors: [erinId], editing: 'named' });
  await expect(settings.getByRole('alert')).toHaveCount(0);
  // Erin is named, so her page keeps its write controls.
  await expect(erin.getByRole('button', { name: '+ Lane' })).toBeVisible();

  // The canvas is its canvas admin's: Tess gets no canvas tools, and the server refuses her an area.
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await expect(tess.getByTestId('add-area')).toHaveCount(0);
  await expect(tess.getByTestId('open-canvas-admins')).toHaveCount(0);
  const refused = await canvasPost(tess, canvasId, {
    type: 'area.add',
    area: { id: 'tess', title: 'Mine', x: 0, y: 0, width: 480, height: 320 },
    boardIds: [],
  });
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain(ROLE_DENIED);
});

test('turned to named editors while typing: the next update is refused, controls hide, nothing partial remains', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const { a } = await seedPair(admin);
  const who = { sub: 'erin-demoted', name: 'Erin Demoted' };
  const erin = await signIn(browser, baseURL, request, who);
  // Everyone may edit board a, so she writes there.
  await openBoard(erin, a, 'ca');

  const field = await openCardModal(erin, 'ca');
  await field.click();
  await erin.keyboard.type('Before');
  await expect.poll(() => descriptionOf(admin, a, 'ca'), { timeout: 15_000 }).toBe('Before');

  // Her next keystrokes race the page hearing of the change; held back, they reach the server first, as they may.
  const held = await holdRoleReads(erin);
  await setEditing(admin, a, 'named');
  await erin.keyboard.type(' and after');
  await expect(erin.getByRole('dialog').getByRole('alert')).toContainText('You can view this board but not edit it');

  // Then the page hears, and the board shows her what a viewer has, without a refresh.
  await held.release();
  await expect(field).toHaveAttribute('aria-readonly', 'true');
  await erin.keyboard.press('Escape');
  await expect(erin.getByRole('button', { name: '+ Lane' })).toHaveCount(0);
  await expect(erin.getByTestId('lane-la').getByTestId('lane-resize')).toHaveCount(0);
  await expect(handlesOf(erin, a, 'ca').and(erin.locator(':not(.handle-off)'))).toHaveCount(0);
  await erin.waitForTimeout(3000); // longer than a pause before a save
  expect(await descriptionOf(admin, a, 'ca')).toBe('Before');
});

test('a canvas deleted while someone has it open: the socket closes, the page says why and does not reconnect', async ({
  browser,
  baseURL,
  request,
}) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  // Only a canvas without boards can be deleted, and no board can be deleted or moved off one, so the canvas is a
  // throwaway empty one, made by the admin (its canvas admin, who may delete it). The deletion is the cleanup too.
  const canvasId = uniqueBoardId('gone');
  await post(admin, '/api/canvases', { id: canvasId, name: canvasId });
  const who = { sub: 'rob-deleted', name: 'Rob Deleted' };
  const rob = await signIn(browser, baseURL, request, who);
  let sockets = 0;
  // The canvas's live sockets only: the dev server keeps a socket of its own.
  rob.on('websocket', (ws) => {
    if (ws.url().includes(`/api/canvases/${canvasId}/live`)) sockets++;
  });
  await rob.goto(`/?canvas=${canvasId}`);
  await expect(rob.locator('.react-flow__pane')).toBeVisible();
  await expect.poll(() => sockets, { message: 'the canvas socket is open' }).toBe(1);
  await expect(rob.getByTestId('canvas-lost')).toHaveCount(0);

  const res = await canvasPost(admin, canvasId, { type: 'canvas.delete' });
  expect(res.ok(), await res.text()).toBe(true);
  await expect(rob.getByTestId('canvas-lost')).toHaveText('You no longer have access to this canvas.');
  await expect(rob.getByRole('link', { name: 'Other canvases' })).toBeVisible();
  // Three seconds, longer than a reconnect's first wait.
  for (let i = 0; i < 3; i++) await stillFor(async () => sockets, 1, 'the page does not reconnect');
  expect((await rob.request.get(`/api/canvases/${canvasId}`)).status()).toBe(404);
});

test('losing the role that opened an editor closes it', async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);

  // The area editor of a canvas admin taken off the canvas admins.
  const boardId = await seedBoard(admin);
  const sidWho = { sub: 'sid-canvas-admin', name: 'Sid Canvasadmin' };
  const sid = await signIn(browser, baseURL, request, sidWho);
  await addCanvasAdmin(admin, boardId, sidWho);
  await openBoard(sid, boardId);
  await sid.getByTestId('add-area').click();
  await expect(sid.getByTestId('area-editor')).toBeVisible();
  await removeCanvasAdmin(admin, boardId, sidWho);
  await expect(sid.getByTestId('area-editor')).toHaveCount(0);
  await expect(sid.getByTestId('add-area')).toHaveCount(0);

  // The board settings of a board admin taken off the board admins.
  const { a } = await seedPair(admin);
  const tessWho = { sub: 'tess-settings', name: 'Tess Settings' };
  const tess = await signIn(browser, baseURL, request, tessWho);
  await addBoardAdmin(admin, a, tessWho);
  await openBoard(tess, a, 'ca');
  await settingsButton(tess).click();
  const settings = tess.getByRole('dialog', { name: 'Board settings' });
  await expect(settings).toBeVisible();
  await removeBoardAdmin(admin, a, tessWho);
  await expect(settings).toHaveCount(0);
  await expect(settingsButton(tess)).toHaveCount(0);
});

test("a member's token can't change board access or canvas admins over MCP", async ({ browser, baseURL, request }) => {
  const admin = await signIn(browser, baseURL, request, ADMIN);
  const { canvasId, a } = await seedPair(admin);
  const who = { sub: 'erin-mcp', name: 'Erin Mcp' };
  const erin = await signIn(browser, baseURL, request, who);
  const before = { access: await accessOf(admin, a), admins: await canvasAdminsOf(admin, canvasId) };
  const mcp = await mcpWith(erin, request);

  const refusals: [string, Record<string, unknown>, string][] = [
    ['set_board_access', { board: a, change: { add_admin: emailOf(who) } }, `that needs a board admin of "${a}"`],
    ['set_board_access', { board: a, change: { editing: 'named' } }, `that needs a board admin of "${a}"`],
    [
      'set_canvas_admin',
      { canvas: canvasId, user: emailOf(who), admin: true },
      `that needs a canvas admin of "${canvasId}"`,
    ],
  ];
  for (const [tool, args, message] of refusals) {
    const answer = await mcp(tool, args);
    expect(answer.isError, tool).toBe(true);
    expect(answer.content[0]?.text, tool).toContain(message);
  }
  expect({ access: await accessOf(admin, a), admins: await canvasAdminsOf(admin, canvasId) }).toEqual(before);
});
