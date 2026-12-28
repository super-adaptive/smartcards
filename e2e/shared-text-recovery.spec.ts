// Typed text survives whatever happens to the socket or the server, and appears exactly once. Runs in its own Playwright
// project against e2e/recovery-server.ts, which a test can stop and start.

import type { Board, Command } from '../src/shared/types';
import { authHeaders, type E2eRole, storageStateFor } from './auth';
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
  type WebSocketRoute,
} from './fixtures';
import { uniqueBoardId } from './helpers';

// E2E_PORT_OFFSET shifts every e2e port (playwright.config.ts), so a second checkout can run beside another.
const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);
const API = `http://127.0.0.1:${4034 + OFFSET}`;
const CONTROL = `http://127.0.0.1:${4035 + OFFSET}`;
const CARD = 'c1';
const headers = () => authHeaders('admin', 'recovery');
const seeder = { kind: 'agent', agentId: 'seed', initiative: 'self' };

test.setTimeout(60_000);

async function command(request: APIRequestContext, boardId: string, command: Command) {
  const res = await request.post(`${API}/api/boards/${boardId}/commands`, {
    data: { command, actor: seeder },
    headers: headers(),
  });
  if (!res.ok()) throw new Error(`${command.type} failed: ${res.status()} ${await res.text()}`);
}

async function seedCard(request: APIRequestContext, description: string) {
  const id = uniqueBoardId('recovery');
  // On a canvas of its own, as `seedBoard` does: opening it loads no other test's boards.
  await request.post(`${API}/api/canvases`, { data: { id, name: id }, headers: headers() });
  await request.post(`${API}/api/boards`, { data: { id, title: id, canvasId: id }, headers: headers() });
  await command(request, id, { type: 'lane.create', lane: { id: 'lane-1', title: 'First lane' } });
  await command(request, id, {
    type: 'card.create',
    card: { id: CARD, title: 'Shared card', description, laneId: 'lane-1', x: 40, y: 60 },
  });
  return id;
}

const savedText = async (request: APIRequestContext, id: string) => {
  const board = (await (await request.get(`${API}/api/boards/${id}`, { headers: headers() })).json()) as Board;
  return board.cards.find((c) => c.id === CARD)?.description ?? '';
};

const stopServer = (request: APIRequestContext, signal: 'SIGTERM' | 'SIGKILL') =>
  request.post(`${CONTROL}/stop`, { data: { signal } });
const startServer = (request: APIRequestContext) => request.post(`${CONTROL}/start`);

const contexts: BrowserContext[] = [];
test.afterEach(async ({ request }) => {
  for (const context of contexts.splice(0)) await context.close();
  await startServer(request); // whatever a failed test left stopped
});

/** Opens the board as someone, with the card open, ready to type at the end of the description. */
async function inCard(browser: Browser, id: string, who: E2eRole, routed?: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ storageState: storageStateFor(who, 'recovery') });
  contexts.push(context);
  const page = await context.newPage();
  await routed?.(page);
  const welcomed = new Promise<void>((resolve) => {
    page.on('websocket', (ws) => {
      ws.on('framereceived', (f) => {
        if (typeof f.payload === 'string' && f.payload.includes('"welcome"')) resolve();
      });
    });
  });
  await page.goto(`/?board=${id}`);
  await page.waitForSelector('.react-flow__viewport');
  await welcomed;
  await page.getByTestId(`card-${CARD}`).click({ modifiers: ['Meta'] });
  await description(page).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  return page;
}

const description = (page: Page) => page.getByRole('dialog').locator('.cm-content[aria-label="Description"]');
const reconnecting = (page: Page) => page.getByRole('dialog').getByText('Reconnecting…');

/** The field's text, without the name tags of other people's carets, which sit in the same lines. */
const textOf = (page: Page) =>
  description(page).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    for (const caret of copy.querySelectorAll('.cm-ySelectionCaret')) caret.remove();
    return [...copy.querySelectorAll('.cm-line')].map((line) => line.textContent?.replace(/⁠/g, '')).join('\n');
  });

const times = (text: string, word: string) => text.split(word).length - 1;

/** Each word exactly once in the text, as both people see it and as the board has it. */
async function expectEachOnce(request: APIRequestContext, id: string, pages: Page[], words: string[]) {
  const wanted = Object.fromEntries(words.map((w) => [w, 1]));
  const counted = (text: string) => Object.fromEntries(words.map((w) => [w, times(text, w)]));
  for (const page of pages) {
    await expect.poll(async () => counted(await textOf(page)), { timeout: 30_000 }).toEqual(wanted);
  }
  await expect.poll(async () => counted(await savedText(request, id)), { timeout: 30_000 }).toEqual(wanted);
  expect(await textOf(pages[0] as Page)).toBe(await textOf(pages[1] as Page));
}

test('survives a dropped socket', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const sockets: WebSocketRoute[] = [];
  const a = await inCard(browser, id, 'admin', (page) =>
    page.routeWebSocket(/\/live$/, (ws) => {
      sockets.push(ws);
      ws.connectToServer();
    }),
  );
  const b = await inCard(browser, id, 'ann');

  await a.keyboard.type(' alpha');
  await b.keyboard.type(' bravo');
  await expect.poll(() => textOf(b)).toContain('alpha');
  await expect.poll(() => textOf(a)).toContain('bravo');

  // Both go on typing through the drop and the return.
  const typing = Promise.all([
    a.keyboard.type(' charlie delta echo', { delay: 60 }),
    b.keyboard.type(' foxtrot golf hotel', { delay: 60 }),
  ]);
  await sockets[0]?.close();
  await typing;
  await expect(reconnecting(a)).toHaveCount(0, { timeout: 10_000 });
  expect(sockets).toHaveLength(2); // it really did drop and come back
  await a.keyboard.type(' india');
  await b.keyboard.type(' juliet');

  await expectEachOnce(
    request,
    id,
    [a, b],
    ['seed', 'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'],
  );
});

test('survives a clean server restart (SIGTERM)', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const a = await inCard(browser, id, 'admin');
  const b = await inCard(browser, id, 'ann');

  await a.keyboard.type(' alpha');
  await b.keyboard.type(' bravo');
  await expect.poll(() => textOf(b)).toContain('alpha');
  await expect.poll(() => textOf(a)).toContain('bravo');

  // Both type right through the shutdown: some of it merges and is saved, the rest has to be replayed.
  const typing = Promise.all([
    a.keyboard.type(' charlie delta echo', { delay: 60 }),
    b.keyboard.type(' foxtrot golf hotel', { delay: 60 }),
  ]);
  await stopServer(request, 'SIGTERM');
  await typing;
  await expect(reconnecting(a)).toBeVisible();
  await a.keyboard.type(' india');
  await b.keyboard.type(' juliet');

  await startServer(request);
  await expect(reconnecting(a)).toHaveCount(0, { timeout: 30_000 });
  await expect(reconnecting(b)).toHaveCount(0, { timeout: 30_000 });
  // The focus came through the new document: no click before this.
  await a.keyboard.type(' kilo');
  await b.keyboard.type(' lima');

  await expectEachOnce(
    request,
    id,
    [a, b],
    [
      'seed',
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
      'golf',
      'hotel',
      'india',
      'juliet',
      'kilo',
      'lima',
    ],
  );
});

test('survives kill -9', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const a = await inCard(browser, id, 'admin');
  const b = await inCard(browser, id, 'ann');

  await a.keyboard.type(' alpha');
  await b.keyboard.type(' bravo');
  await expect.poll(() => textOf(b), { intervals: [50] }).toContain('alpha');
  await expect.poll(() => textOf(a), { intervals: [50] }).toContain('bravo');
  await a.waitForTimeout(150); // it reached the session, and each other: what the crash then takes is still in both
  // The crash takes it from the server: only the clients hold it now.
  expect(await savedText(request, id)).toBe('seed');
  await stopServer(request, 'SIGKILL');

  await expect(reconnecting(a)).toBeVisible();
  await a.keyboard.type(' charlie');
  await b.keyboard.type(' delta');

  await startServer(request);
  await expect(reconnecting(a)).toHaveCount(0, { timeout: 30_000 });
  await expect(reconnecting(b)).toHaveCount(0, { timeout: 30_000 });
  await a.keyboard.type(' echo');
  await b.keyboard.type(' foxtrot');

  await expectEachOnce(request, id, [a, b], ['seed', 'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']);
});

test('survives kill -9 with both typing right through it', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const a = await inCard(browser, id, 'admin');
  const b = await inCard(browser, id, 'ann');

  await a.keyboard.type(' alpha');
  await b.keyboard.type(' bravo');
  const typing = Promise.all([
    a.keyboard.type(' charlie delta echo', { delay: 60 }),
    b.keyboard.type(' foxtrot golf hotel', { delay: 60 }),
  ]);
  await a.waitForTimeout(500 + Math.random() * 400);
  await stopServer(request, 'SIGKILL');
  await typing;
  await startServer(request);
  await expect(reconnecting(a)).toHaveCount(0, { timeout: 30_000 });
  await expect(reconnecting(b)).toHaveCount(0, { timeout: 30_000 });
  await a.keyboard.type(' india');
  await b.keyboard.type(' juliet');

  // What's mid-word at the crash can come back as two words, which is accepted (spec 6.4). None may be missing.
  const words = ['seed', 'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
  const missing = (text: string) => words.filter((word) => times(text, word) === 0);
  await expect.poll(async () => missing(await savedText(request, id)), { timeout: 30_000 }).toEqual([]);
  await expect.poll(async () => (await textOf(a)) === (await textOf(b))).toBe(true);
  expect(times(await textOf(a), 'seed')).toBe(1);
});

/** A person whose socket can be held down while everything else keeps working. */
function holdableSocket() {
  const state = { blocked: false, sockets: [] as WebSocketRoute[] };
  const routed = (page: Page) =>
    page.routeWebSocket(/\/live$/, (ws) => {
      if (state.blocked) return void ws.close();
      state.sockets.push(ws);
      ws.connectToServer();
    });
  return { state, routed };
}

for (const [typed, expected] of [
  ['', 'seed plus work'],
  [' mine', 'seed mine plus work'],
] as const) {
  test(`a save seen over SSE with the socket down is not taken back after a restart (typed: "${typed}")`, async ({
    browser,
    request,
  }) => {
    const id = await seedCard(request, 'seed');
    const { state, routed } = holdableSocket();
    const a = await inCard(browser, id, 'admin', routed);
    const b = await inCard(browser, id, 'ann');

    state.blocked = true;
    await state.sockets[0]?.close();
    await expect(reconnecting(a)).toBeVisible();
    if (typed) await a.keyboard.type(typed);
    await b.keyboard.type(' plus work');
    await expect.poll(() => savedText(request, id), { timeout: 15_000 }).toBe('seed plus work');
    await a.waitForTimeout(1000); // SSE has told A about the save, and its document doesn't hold those words
    expect(await textOf(a)).not.toContain('plus work');

    await stopServer(request, 'SIGTERM');
    await startServer(request);
    await expect(reconnecting(b)).toHaveCount(0, { timeout: 30_000 });
    state.blocked = false;
    await expect(reconnecting(a)).toHaveCount(0, { timeout: 40_000 });
    await expect.poll(() => textOf(a), { timeout: 15_000 }).toBe(expected);
    await expect.poll(() => savedText(request, id), { timeout: 15_000 }).toBe(expected);
    await expect.poll(() => textOf(b)).toBe(expected);
  });
}

test('closing while disconnected adds my edit to what others saved, and overwrites none of it', async ({
  browser,
  request,
}) => {
  const id = await seedCard(request, 'S');
  const { state, routed } = holdableSocket();
  const a = await inCard(browser, id, 'admin', routed);
  const b = await inCard(browser, id, 'ann');

  state.blocked = true;
  await state.sockets[0]?.close();
  await expect(reconnecting(a)).toBeVisible();
  await a.keyboard.type(' Aoffline');
  await b.keyboard.type(' Bwork');
  await expect.poll(() => savedText(request, id), { timeout: 15_000 }).toBe('S Bwork');

  await a.keyboard.press('Escape');
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => savedText(request, id), { timeout: 15_000 }).toBe('S Aoffline Bwork');
  await expect.poll(() => textOf(b)).toBe('S Aoffline Bwork');
});

test('closing with nothing new to save sends nothing, after the socket went', async ({ browser, request }) => {
  const id = await seedCard(request, 'S');
  const { state, routed } = holdableSocket();
  const a = await inCard(browser, id, 'admin', routed);
  const commands: string[] = [];
  a.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/commands')) commands.push(r.url());
  });
  state.blocked = true;
  await state.sockets[0]?.close();
  await expect(reconnecting(a)).toBeVisible();
  await a.keyboard.press('Escape');
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await a.waitForTimeout(500);
  expect(commands).toEqual([]);
});

test('the board goes on being live after a restart behind a proxy', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const context = await browser.newContext({ storageState: storageStateFor('admin', 'recovery') });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(`/?board=${id}`);
  const card = page.getByTestId(`card-${CARD}`);
  await expect(card).toContainText('Shared card');

  // Changes come over the canvas socket: it closes with the server, and the next one catches the board up.
  await stopServer(request, 'SIGTERM');
  await startServer(request);

  await command(request, id, { type: 'card.update', cardId: CARD, patch: { title: 'Changed over REST' } });
  await expect(card).toContainText('Changed over REST', { timeout: 40_000 });
  // The socket itself, not only the catching up after it opened.
  await page.waitForTimeout(500);
  await command(request, id, { type: 'card.update', cardId: CARD, patch: { title: 'Changed again' } });
  await expect(card).toContainText('Changed again', { timeout: 3000 });
});

/** A socket that stays open with nothing getting through, once `state.silent`; only the first one, as a new one works. */
function silentSocket() {
  const state = { silent: false, sockets: 0 };
  const routed = (page: Page) =>
    page.routeWebSocket(/\/live$/, (ws) => {
      const first = ++state.sockets === 1;
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (!(first && state.silent)) server.send(m);
      });
      server.onMessage((m) => {
        if (!(first && state.silent)) ws.send(m);
      });
    });
  return { state, routed };
}

test('closing on a socket that went silent: what was typed reaches the board', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const { state, routed } = silentSocket();
  const a = await inCard(browser, id, 'admin', routed);
  await a.keyboard.type(' before');
  await expect.poll(() => savedText(request, id), { timeout: 15_000 }).toBe('seed before');

  state.silent = true;
  await a.keyboard.type(' into the void');
  await expect(reconnecting(a)).toHaveCount(0); // nothing tells yet
  await a.keyboard.press('Escape');
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => savedText(request, id), { timeout: 10_000 }).toBe('seed before into the void');
});

test('a normal close saves by leaving the session, with one change and nothing over REST', async ({
  browser,
  request,
}) => {
  const id = await seedCard(request, 'seed');
  const a = await inCard(browser, id, 'admin');
  const posts: string[] = [];
  a.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/commands')) posts.push(r.url());
  });
  await a.keyboard.type(' typed');
  await a.keyboard.press('Escape');
  await expect.poll(() => savedText(request, id)).toBe('seed typed');
  await a.waitForTimeout(2000); // past the wait for Acks
  expect(posts).toEqual([]);
});

test('a silent socket times out: the indicator shows, and typing resumes when frames flow', async ({
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const id = await seedCard(request, 'seed');
  const { state, routed } = silentSocket();
  const a = await inCard(browser, id, 'admin', routed);
  state.silent = true;
  await a.keyboard.type(' during');
  await expect(reconnecting(a)).toBeVisible({ timeout: 60_000 });
  await expect(reconnecting(a)).toHaveCount(0, { timeout: 15_000 });
  await a.keyboard.type(' after');
  await expect.poll(() => savedText(request, id), { timeout: 15_000 }).toBe('seed during after');
});

test('closing the modal while disconnected sends the text over REST', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const sockets: WebSocketRoute[] = [];
  let blocked = false;
  const a = await inCard(browser, id, 'admin', (page) =>
    page.routeWebSocket(/\/live$/, (ws) => {
      if (blocked) return void ws.close();
      sockets.push(ws);
      ws.connectToServer();
    }),
  );
  await a.keyboard.type(' alpha');
  blocked = true;
  await sockets[0]?.close();
  await expect(reconnecting(a)).toBeVisible();
  await a.keyboard.type(' bravo');
  await a.keyboard.press('Escape');
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => savedText(request, id)).toBe('seed alpha bravo');
});

test('closing the modal after a crash keeps trying until it is back, with all it had', async ({ browser, request }) => {
  const id = await seedCard(request, 'seed');
  const a = await inCard(browser, id, 'admin');
  await a.keyboard.type(' alpha'); // the crash takes this from the server
  await a.waitForTimeout(150);
  expect(await savedText(request, id)).toBe('seed');
  await stopServer(request, 'SIGKILL');
  await expect(reconnecting(a)).toBeVisible();
  await a.keyboard.type(' bravo');
  await a.keyboard.press('Escape');
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await a.waitForTimeout(1500); // at least one try fails
  await startServer(request);
  await expect.poll(() => savedText(request, id), { timeout: 40_000 }).toBe('seed alpha bravo');
});

test('reconnecting shows only the small indicator: no dialog, and typing never blocks', async ({
  browser,
  request,
}) => {
  const id = await seedCard(request, 'seed');
  const a = await inCard(browser, id, 'admin');
  await stopServer(request, 'SIGTERM');

  await expect(reconnecting(a)).toBeVisible();
  await expect(reconnecting(a)).toHaveAttribute('role', 'status');
  await expect(a.getByRole('dialog')).toHaveCount(1); // the card itself
  await expect(a.getByRole('alertdialog')).toHaveCount(0);

  await a.keyboard.type(' typed while away');
  await expect.poll(() => textOf(a), { timeout: 1000 }).toBe('seed typed while away');

  await startServer(request);
  await expect(reconnecting(a)).toHaveCount(0, { timeout: 30_000 });
  await a.keyboard.type(' and back');
  await expect.poll(() => savedText(request, id), { timeout: 30_000 }).toBe('seed typed while away and back');
  await expect(a.getByRole('dialog')).toHaveCount(1);
});
