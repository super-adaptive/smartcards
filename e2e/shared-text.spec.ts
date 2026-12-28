import { type E2eRole, storageStateFor } from './auth';
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
  type WebSocketRoute,
} from './fixtures';
import { command, getBoard, seedBoard, uniqueBoardId } from './helpers';

const CARD = 'c1';

async function seedCard(request: APIRequestContext, description = '') {
  const id = uniqueBoardId('text');
  await seedBoard(request, id);
  await command(request, id, {
    type: 'card.create',
    card: { id: CARD, title: 'Shared card', description, laneId: 'lane-1', x: 40, y: 60 },
  });
  return id;
}

/** Opens the board, and waits for the live socket: a card opened before it is up opens in solo mode. */
async function openBoard(page: Page, id: string) {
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
}

const contexts: BrowserContext[] = [];
async function newPage(browser: Browser, role: E2eRole) {
  const context = await browser.newContext({ storageState: storageStateFor(role) });
  contexts.push(context);
  return context.newPage();
}
test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

async function person(browser: Browser, id: string, who: E2eRole) {
  const page = await newPage(browser, who);
  await openBoard(page, id);
  return page;
}

async function openCard(page: Page) {
  await page.getByTestId(`card-${CARD}`).click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal.locator('.cm-content[aria-label="Description"]')).toBeVisible();
  return modal;
}

const field = (page: Page, label: 'Title' | 'Description') =>
  page.getByRole('dialog').locator(`.cm-content[aria-label="${label}"]`);

/** The field's text, without the name tags of other people's carets, which sit in the same lines. */
const textOf = (page: Page, label: 'Title' | 'Description') =>
  field(page, label).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    for (const caret of copy.querySelectorAll('.cm-ySelectionCaret')) caret.remove();
    return [...copy.querySelectorAll('.cm-line')].map((line) => line.textContent?.replace(/\u2060/g, '')).join('\n');
  });

const TO_START = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
const TO_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

/** Puts the caret at the end of the field. */
async function caretAtEnd(page: Page, label: 'Title' | 'Description') {
  await field(page, label).click();
  await page.keyboard.press(TO_END);
}

test('two people in one description see each other typing live, carets included', async ({ browser, request }) => {
  const id = await seedCard(request, 'one two');
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await openCard(b);

  await field(a, 'Description').click();
  await a.keyboard.press(TO_START);
  await caretAtEnd(b, 'Description');
  await a.keyboard.type('AAA ');
  await b.keyboard.type(' BBB');

  await expect.poll(() => textOf(a, 'Description'), { timeout: 1000 }).toBe('AAA one two BBB');
  await expect.poll(() => textOf(b, 'Description'), { timeout: 1000 }).toBe('AAA one two BBB');
  const caret = (page: Page, label: 'Title' | 'Description', name: string) =>
    field(page, label).locator('.cm-ySelectionInfo', { hasText: name });
  await expect(caret(a, 'Description', 'Ann Visser')).toBeAttached({ timeout: 1000 });
  await expect(caret(b, 'Description', 'Org Admin')).toBeAttached({ timeout: 1000 });
  // Each had the title focused first, and left it: no caret stays behind.
  await expect(caret(a, 'Title', 'Ann Visser')).toHaveCount(0);
  await expect(caret(b, 'Title', 'Org Admin')).toHaveCount(0);
});

test('a third person outside the card sees the text after the pause, without a reload', async ({
  browser,
  request,
}) => {
  const id = await seedCard(request);
  const a = await person(browser, id, 'admin');
  const outside = await person(browser, id, 'viewer');
  await openCard(a);
  await caretAtEnd(a, 'Title');
  await a.keyboard.type(' edited');
  // Not per keystroke: nothing shows until just before the pause (2 s) can have ended.
  const typed = Date.now();
  while (Date.now() - typed < 1500) {
    expect(await outside.getByTestId(`card-${CARD}`).textContent()).not.toContain('edited');
    await outside.waitForTimeout(100);
  }
  await expect(outside.getByTestId(`card-${CARD}`)).toContainText('Shared card edited', { timeout: 5000 });
});

test('the same in the title: Enter leaves the field, and no newline is added', async ({ browser, request }) => {
  const id = await seedCard(request);
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await openCard(b);
  await caretAtEnd(a, 'Title');
  await a.keyboard.type('!');
  await expect.poll(() => textOf(b, 'Title'), { timeout: 1000 }).toBe('Shared card!');

  await a.keyboard.press('Enter');
  await expect(field(a, 'Title')).not.toBeFocused();
  await expect(field(a, 'Title').locator('.cm-line')).toHaveCount(1);
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.title).toBe('Shared card!');
});

test('an agent write merges into a description while someone types', async ({ browser, request }) => {
  const id = await seedCard(request, 'start');
  const a = await person(browser, id, 'admin');
  await openCard(a);
  await caretAtEnd(a, 'Description');
  await a.keyboard.type(' typed');
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('start typed');

  await a.keyboard.type(' more');
  await command(
    request,
    id,
    { type: 'card.update', cardId: CARD, patch: { description: 'agent start typed' } },
    { kind: 'agent', agentId: 'feeds-bot', initiative: 'self' },
  );
  await expect(field(a, 'Description')).toHaveText('agent start typed more');
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('agent start typed more');
});

test('pasting over the limit is refused inline, the socket stays up and earlier text is untouched', async ({
  page,
  request,
}) => {
  const id = await seedCard(request, 'keep me');
  let closed = false;
  page.on('websocket', (ws) => ws.on('close', () => (closed = true)));
  await openBoard(page, id);
  await openCard(page);
  const description = field(page, 'Description');
  await caretAtEnd(page, 'Description');

  await description.evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'x'.repeat(150_000));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });

  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('100,000');
  await expect(description).toHaveText('keep me');
  expect(closed).toBe(false);

  await page.keyboard.type(' still typing');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('keep me still typing');
  expect(closed).toBe(false);
});

test('a pasted newline in the title becomes a space', async ({ page, request }) => {
  const id = await seedCard(request);
  await openBoard(page, id);
  await openCard(page);
  const title = field(page, 'Title');
  await caretAtEnd(page, 'Title');
  await title.evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', ' one\ntwo');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(title).toHaveText('Shared card one two');
});

test('a blank title shows why it is not saved, and the hint goes when the text is valid again', async ({
  page,
  request,
}) => {
  const id = await seedCard(request);
  await openBoard(page, id);
  await openCard(page);
  await field(page, 'Title').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  const hint = page.getByRole('dialog').getByRole('alert');
  await expect(hint).toBeVisible({ timeout: 5000 });
  await page.keyboard.type('Named again');
  await expect(hint).toHaveCount(0);
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.title).toBe('Named again');
});

test('a long description selects and clears whole, not only the lines on screen', async ({ page, request }) => {
  const id = await seedCard(request, Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n'));
  await openBoard(page, id);
  await openCard(page);
  await field(page, 'Description').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('short now');
  await expect.poll(() => textOf(page, 'Description')).toBe('short now');
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('short now');
});

test('Enter adds a line in a description', async ({ page, request }) => {
  const id = await seedCard(request, 'first');
  await openBoard(page, id);
  await openCard(page);
  await caretAtEnd(page, 'Description');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second');
  await expect.poll(() => textOf(page, 'Description')).toBe('first\nsecond');
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('first\nsecond');
});

test('a dropped socket shows a small sign, typing goes on, and it all merges when it is back', async ({
  browser,
  request,
}) => {
  const id = await seedCard(request, 'start');
  const other = await person(browser, id, 'ann');
  await openCard(other);
  const page = await newPage(browser, 'admin');
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/live$/, (ws) => {
    sockets.push(ws);
    ws.connectToServer();
  });
  await openBoard(page, id);
  const modal = await openCard(page);
  await caretAtEnd(page, 'Description');
  await page.keyboard.type(' before');
  await expect.poll(() => textOf(other, 'Description')).toBe('start before');

  await sockets[0]?.close();
  await expect(modal.getByText('Reconnecting…')).toBeVisible();
  await page.keyboard.type(' during');
  await expect.poll(() => textOf(page, 'Description')).toBe('start before during');

  await expect(modal.getByText('Reconnecting…')).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => textOf(other, 'Description')).toBe('start before during');
  await page.keyboard.type(' after');
  await expect.poll(() => textOf(other, 'Description')).toBe('start before during after');
  await expect(field(other, 'Description').locator('.cm-ySelectionInfo', { hasText: 'Org Admin' })).toBeAttached();
});

test('with the socket blocked, the card edits and saves in solo mode', async ({ page, request }) => {
  const id = await seedCard(request);
  const errors: Error[] = [];
  page.on('pageerror', (e) => errors.push(e));
  await page.routeWebSocket(/\/live$/, (ws) => ws.close());
  await page.goto(`/?board=${id}`);
  await page.waitForSelector('.react-flow__viewport');
  await page.getByTestId(`card-${CARD}`).click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal.getByText('Live editing unavailable')).toBeVisible();
  await expect(modal.locator('.cm-content')).toHaveCount(0);

  await modal.getByLabel('Description').fill('Written alone');
  await modal.getByLabel('Description').blur();
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('Written alone');
  expect(errors).toEqual([]); // retrying the socket runs quietly in the background
});

test('the editor chunk is fetched while idle, before any card opens', async ({ page, request }) => {
  const id = await seedCard(request);
  const fetched = page.waitForRequest(/SharedField/);
  await page.goto(`/?board=${id}`);
  await page.waitForSelector('.react-flow__viewport');
  await fetched;
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a chunk that never arrives: the stand-in shows busy and takes nothing, then the card goes solo', async ({
  page,
  request,
}) => {
  const id = await seedCard(request);
  await page.route(/SharedField/, () => {}); // left hanging, as a stuck proxy does
  await openBoard(page, id);
  await page.getByTestId(`card-${CARD}`).click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');

  const standIn = modal.locator('[data-shared-fallback]').first();
  await expect(standIn).toHaveAttribute('aria-busy', 'true');
  const textarea = standIn.locator('textarea');
  await expect(textarea).toHaveCSS('pointer-events', 'none');
  await expect(standIn).toHaveCSS('cursor', 'progress');
  const box = await textarea.boundingBox();
  await page.mouse.click((box?.x ?? 0) + 40, (box?.y ?? 0) + 10);
  await page.keyboard.press('Tab');
  await expect(textarea).not.toBeFocused();

  await expect(modal.getByText('Live editing unavailable')).toBeVisible({ timeout: 7000 });
  await expect(modal.locator('[data-shared-fallback]')).toHaveCount(0);
  await modal.getByLabel('Description').fill('Written alone');
  await modal.getByLabel('Description').blur();
  await expect.poll(async () => (await getBoard(request, id)).cards[0]?.description).toBe('Written alone');
});

test('a chunk that fails to load: the card goes solo at once', async ({ page, request }) => {
  const id = await seedCard(request);
  await page.route(/SharedField/, (route) => route.abort());
  await openBoard(page, id);
  await page.getByTestId(`card-${CARD}`).click({ modifiers: ['Meta'] });
  const modal = page.getByRole('dialog');
  await expect(modal.getByText('Live editing unavailable')).toBeVisible({ timeout: 2000 });
  await expect(modal.getByLabel('Title')).toHaveJSProperty('readOnly', false);
});

test('deleting a card closes the modal for someone else in it, with a toast naming who', async ({
  browser,
  request,
}) => {
  const id = await seedCard(request);
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  const modalA = await openCard(a);
  const modalB = await openCard(b);

  await modalB.getByRole('button', { name: 'Delete' }).click();
  await modalB.getByRole('button', { name: 'Confirm delete' }).click();

  await expect(modalA).toHaveCount(0);
  await expect(a.getByRole('status').filter({ hasText: 'Deleted by Ann Visser' })).toBeVisible();
  await expect(modalB).toHaveCount(0);
  await expect(b.getByRole('status').filter({ hasText: 'Deleted by' })).toHaveCount(0);
});

const UNDO = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';

/** Closes the card with Esc, which saves, and waits for the modal to go. */
async function closeCard(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

const savedDescription = async (request: APIRequestContext, id: string) =>
  (await getBoard(request, id)).cards.find((c) => c.id === CARD)?.description;

test('⌘Z in a field undoes only my typing', async ({ browser, request }) => {
  const id = await seedCard(request, 'one two');
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await openCard(b);
  await field(a, 'Description').click();
  await a.keyboard.press(TO_START);
  await caretAtEnd(b, 'Description');
  await a.keyboard.type('AAA ');
  await b.keyboard.type(' BBB');
  await expect.poll(() => textOf(a, 'Description')).toBe('AAA one two BBB');
  await expect.poll(() => textOf(b, 'Description')).toBe('AAA one two BBB');

  await a.keyboard.press(UNDO);
  await expect.poll(() => textOf(a, 'Description')).toBe('one two BBB');
  await expect.poll(() => textOf(b, 'Description')).toBe('one two BBB');
});

test('after closing, board ⌘Z steps back a save I made alone', async ({ browser, request }) => {
  const id = await seedCard(request, 'start');
  const page = await person(browser, id, 'admin');
  await openCard(page);
  await caretAtEnd(page, 'Description');
  await page.keyboard.type(' typed');
  await closeCard(page);
  await expect.poll(() => savedDescription(request, id)).toBe('start typed');

  // The save's entry reaches this tab by the event stream, a moment after the board has it: press until it has.
  await expect(async () => {
    await page.keyboard.press(UNDO);
    await expect.poll(() => savedDescription(request, id), { timeout: 1500 }).toBe('start');
  }).toPass({ timeout: 15_000 });
});

test('a save with coEditors is not on my undo stack', async ({ browser, request }) => {
  const id = await seedCard(request, 'one two');
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await openCard(b);
  await field(a, 'Description').click();
  await a.keyboard.press(TO_START);
  await caretAtEnd(b, 'Description');
  await a.keyboard.type('AAA ');
  await b.keyboard.type(' BBB');
  await expect.poll(() => textOf(a, 'Description')).toBe('AAA one two BBB');
  await expect.poll(() => textOf(b, 'Description')).toBe('AAA one two BBB');
  await closeCard(a);
  await closeCard(b);
  await expect.poll(() => savedDescription(request, id)).toBe('AAA one two BBB');

  for (const page of [a, b]) await page.keyboard.press(UNDO);
  await a.waitForTimeout(1000);
  expect(await savedDescription(request, id)).toBe('AAA one two BBB');
});

test('undo arriving while someone else is in the card merges for them', async ({ browser, request }) => {
  const id = await seedCard(request, 'start');
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await caretAtEnd(a, 'Description');
  await a.keyboard.type(' typed');
  await closeCard(a);
  await expect.poll(() => savedDescription(request, id)).toBe('start typed');
  await openCard(b);
  await expect.poll(() => textOf(b, 'Description')).toBe('start typed');
  await caretAtEnd(b, 'Description');

  await expect(async () => {
    await a.keyboard.press(UNDO);
    await expect.poll(() => textOf(b, 'Description'), { timeout: 1500 }).toBe('start');
  }).toPass({ timeout: 15_000 });
  await b.keyboard.type(' more');
  await expect.poll(() => textOf(b, 'Description')).toBe('start more');
  await expect.poll(() => savedDescription(request, id), { timeout: 8000 }).toBe('start more');
});

const NOTICE = 'This text has changed since; undo it in the card';

test("a board ⌘Z does not take someone else's later text with it", async ({ browser, request }) => {
  const id = await seedCard(request, 'start');
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await caretAtEnd(a, 'Description');
  await a.keyboard.type(' typed');
  await closeCard(a);
  await expect.poll(() => savedDescription(request, id)).toBe('start typed');
  await openCard(b);
  await caretAtEnd(b, 'Description');
  await b.keyboard.type(' more');
  await closeCard(b);
  await expect.poll(() => savedDescription(request, id)).toBe('start typed more');

  await expect(async () => {
    await a.keyboard.press(UNDO);
    await expect(a.getByText(NOTICE)).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  expect(await savedDescription(request, id)).toBe('start typed more');
});

test("another tab's solo save is not on my undo stack", async ({ browser, request }) => {
  const id = await seedCard(request, 'start');
  const tab1 = await person(browser, id, 'admin');
  const tab2 = await person(browser, id, 'admin');
  await openCard(tab1);
  await caretAtEnd(tab1, 'Description');
  await tab1.keyboard.type(' one');
  await closeCard(tab1);
  await expect.poll(() => savedDescription(request, id)).toBe('start one');
  await openCard(tab2);
  await caretAtEnd(tab2, 'Description');
  await tab2.keyboard.type(' two');
  await closeCard(tab2);
  await expect.poll(() => savedDescription(request, id)).toBe('start one two');

  // Tab 1's only step is its own save, which tab 2's text has since changed: nothing is undone, and it says why.
  // Had tab 2's save been on tab 1's stack, this would have removed ' two'.
  await expect(async () => {
    await tab1.keyboard.press(UNDO);
    await expect(tab1.getByText(NOTICE)).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  expect(await savedDescription(request, id)).toBe('start one two');
});

const REDO = process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z';

/** A saves ' typed' alone and Org Admin's tab has it on its stack. */
async function aSavesAlone(browser: Browser, request: APIRequestContext) {
  const id = await seedCard(request, 'start');
  const a = await person(browser, id, 'admin');
  const b = await person(browser, id, 'ann');
  await openCard(a);
  await caretAtEnd(a, 'Description');
  await a.keyboard.type(' typed');
  await closeCard(a);
  await expect.poll(() => savedDescription(request, id)).toBe('start typed');
  return { id, a, b };
}

async function bAdds(request: APIRequestContext, id: string, b: Page, expected: string) {
  await openCard(b);
  await caretAtEnd(b, 'Description');
  await b.keyboard.type(' more');
  await closeCard(b);
  await expect.poll(() => savedDescription(request, id)).toBe(expected);
}

async function aUndoes(a: Page, request: APIRequestContext, id: string) {
  await expect(async () => {
    await a.keyboard.press(UNDO);
    await expect.poll(() => savedDescription(request, id), { timeout: 1500 }).toBe('start');
  }).toPass({ timeout: 15_000 });
}

test("a board redo does not bring back text over someone else's later text", async ({ browser, request }) => {
  const { id, a, b } = await aSavesAlone(browser, request);
  await aUndoes(a, request, id);
  await bAdds(request, id, b, 'start more');

  await a.keyboard.press(REDO);
  await expect(a.getByText(NOTICE)).toBeVisible();
  expect(await savedDescription(request, id)).toBe('start more');
});

test("a board undo after a redo does not take someone else's later text either", async ({ browser, request }) => {
  const { id, a, b } = await aSavesAlone(browser, request);
  await aUndoes(a, request, id);
  // The undo's answer may not have reached the page yet, and a redo before it finds nothing to redo: press again.
  await expect(async () => {
    await a.keyboard.press(REDO);
    await expect.poll(() => savedDescription(request, id), { timeout: 1500 }).toBe('start typed');
  }).toPass({ timeout: 15_000 });
  await bAdds(request, id, b, 'start typed more');

  await a.keyboard.press(UNDO);
  await expect(a.getByText(NOTICE)).toBeVisible();
  expect(await savedDescription(request, id)).toBe('start typed more');
});
