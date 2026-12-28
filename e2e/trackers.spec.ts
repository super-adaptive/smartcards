// Issue trackers T1 on the login server (access project): a board admin connects a board to GitHub in the Tracker tab
// of Board settings, imports and exports twice without duplicates, and the card shows its issue on both faces. The
// server's real GitHub adapter talks to e2e/fake-github.ts (SMARTCARDS_GITHUB_API_URL), never to GitHub.

import { ACCOUNTS, authHeaders, SERVERS, storageStateFor } from './auth';
import { FAKE_GITHUB_PORT, FAKE_GITHUB_TOKEN } from './fake-github-token';
import { FAKE_LINEAR_KEY, FAKE_LINEAR_PORT } from './fake-linear-token';
import { expect, type Page, test } from './fixtures';

test.setTimeout(90_000);

const API = `http://127.0.0.1:${SERVERS.access.api}`;
const FAKE = `http://127.0.0.1:${FAKE_GITHUB_PORT}`;
const LINEAR = `http://127.0.0.1:${FAKE_LINEAR_PORT}`;

async function rest(method: string, path: string, body?: unknown, role: 'admin' | 'ann' = 'admin') {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...authHeaders(role, 'access'), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}
const fake = async (path: string, body?: unknown) =>
  (
    await fetch(`${FAKE}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
  ).json();

/** A board of its own on a canvas of its own, with two lanes, made by the organisation admin (its board admin). */
async function seedBoard(): Promise<string> {
  const id = `trk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  expect((await rest('POST', '/api/canvases', { id, name: id })).status).toBe(201);
  expect((await rest('POST', '/api/boards', { id, title: 'Tracked board', canvasId: id })).status).toBe(201);
  for (const [laneId, title] of [
    ['lane-1', 'Imported'],
    ['lane-2', 'Outgoing'],
  ]) {
    const r = await rest('POST', `/api/boards/${id}/commands`, {
      command: { type: 'lane.create', lane: { id: laneId, title } },
    });
    expect(r.status).toBe(200);
  }
  return id;
}

async function openTracker(page: Page, boardId: string) {
  await page.goto(`/?board=${boardId}`);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Board settings' });
  await dialog.getByRole('tab', { name: 'Tracker' }).click();
  return dialog.getByRole('tabpanel', { name: 'Tracker' });
}

test('a board admin connects, imports and exports twice with no duplicates, and the token is never shown', async ({
  browser,
}) => {
  const boardId = await seedBoard();
  const repo = `e2e/${boardId}`;
  await fake('/_seed', { target: repo, issue: { title: 'Login breaks', body: 'Steps to reproduce' } });
  await fake('/_seed', { target: repo, issue: { title: 'Old bug', state: 'closed' } });

  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor('admin', 'access'),
  });
  const page = await context.newPage();
  const tab = await openTracker(page, boardId);
  await tab.getByLabel('Repository').fill(repo);
  await tab.getByLabel('Token').fill(FAKE_GITHUB_TOKEN);
  await tab.getByLabel('Done state').selectOption('closed');
  await tab.getByRole('button', { name: 'Save connection' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Connection saved');
  await expect(tab.getByLabel('Token')).toHaveValue('');
  await expect(tab.getByLabel('Token')).toHaveAttribute('placeholder', /Saved/);

  // Import all issues, twice: the second run changes nothing.
  await tab.getByLabel('Issues to import').selectOption('all');
  await tab.getByRole('button', { name: 'Import issues' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Imported: 2 new, 0 updated, 0 unchanged');
  await tab.getByRole('button', { name: 'Import issues' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Imported: 0 new, 0 updated, 2 unchanged');

  // An edit on the tracker comes in on the same card.
  await fake('/_edit', { key: `${repo}#1`, patch: { title: 'Login breaks on Safari' } });
  await tab.getByRole('button', { name: 'Import issues' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Imported: 0 new, 1 updated, 1 unchanged');

  // Export a lane twice: one issue is created, then updated.
  const created = await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.create', card: { id: 'out-1', laneId: 'lane-2', title: 'Ship the fix' } },
  });
  expect(created.status).toBe(200);
  await tab.getByLabel('Lane to export').selectOption('lane-2');
  await tab.getByRole('button', { name: 'Export lane' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Exported: 1 new, 0 updated');
  await tab.getByRole('button', { name: 'Export lane' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Exported: 0 new, 1 updated');
  const issues = (await fake(`/_issues?target=${encodeURIComponent(repo)}`)) as { title: string; state: string }[];
  expect(issues.map((i) => [i.title, i.state])).toEqual([
    ['Login breaks on Safari', 'open'],
    ['Old bug', 'closed'],
    ['Ship the fix', 'open'],
  ]);
  await page.keyboard.press('Escape');

  // The board's documents and change log never hold the token; the connection says only that it has one.
  const board = await rest('GET', `/api/boards/${boardId}`);
  const changes = await rest('GET', `/api/boards/${boardId}/changes`);
  const connection = await rest('GET', `/api/boards/${boardId}/tracker`, undefined, 'ann');
  for (const r of [board, changes, connection]) expect(r.text).not.toContain(FAKE_GITHUB_TOKEN);
  expect(connection.json.connection).toMatchObject({ target: repo, hasSecret: true });
  const cards = board.json.cards as { id: string; title: string; statusId: string; external?: { key: string } }[];
  expect(cards).toHaveLength(3);
  expect(cards.find((c) => c.external?.key === `${repo}#2`)?.statusId).toBe('done');
  expect(changes.json.at(-1).actor).toMatchObject({ kind: 'agent', agentId: 'tracker-github' });
  await context.close();
});

test('the card shows its issue on the front and the back; a member may run an import but not connect', async ({
  browser,
}) => {
  const boardId = await seedBoard();
  const repo = `e2e/${boardId}`;
  await fake('/_seed', { target: repo, issue: { title: 'Linked card' } });
  expect(
    (
      await rest('PUT', `/api/boards/${boardId}/tracker`, {
        provider: 'github',
        target: repo,
        secret: FAKE_GITHUB_TOKEN,
      })
    ).status,
  ).toBe(200);

  // Ann may edit (everyone may edit a new board) but is no board admin.
  const refused = await rest(
    'PUT',
    `/api/boards/${boardId}/tracker`,
    { provider: 'github', target: repo, secret: 'x' },
    'ann',
  );
  expect(refused.status).toBe(403);
  const imported = await rest('POST', `/api/boards/${boardId}/tracker/import`, {}, 'ann');
  expect(imported.json).toMatchObject({ created: 1 });
  const changes = await rest('GET', `/api/boards/${boardId}/changes`);
  expect(changes.json.at(-1).actor).toEqual({
    kind: 'agent',
    agentId: 'tracker-github',
    initiative: 'request',
    onBehalfOf: ACCOUNTS.ann.id,
  });
  // A link can't be planted by hand to aim an export (security review).
  const cardId = (await rest('GET', `/api/boards/${boardId}`)).json.cards[0].id as string;
  const planted = await rest(
    'POST',
    `/api/boards/${boardId}/commands`,
    {
      command: {
        type: 'card.setExternal',
        cardId,
        external: {
          provider: 'github',
          key: `${repo}#99`,
          url: 'https://github.example/x',
          importedVersion: 'v',
          exportedVersion: null,
          syncedAt: 'now',
        },
      },
    },
    'ann',
  );
  expect(planted.status).toBe(403);

  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor('admin', 'access'),
  });
  const page = await context.newPage();
  // At the board's fit (Mid), where the card can be clicked to flip; the mark is there too.
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId(`card-${cardId}`)).toBeVisible();
  const mark = page.getByTestId(`ext-mark-${cardId}`);
  await expect(mark).toHaveText('GH #1');
  await expect(mark).toHaveAttribute('title', `Linked to GitHub ${repo}#1`);
  await page.getByTestId(`card-${cardId}`).click();
  await expect(page.getByTestId(`ext-back-${cardId}`)).toContainText(`GitHub ${repo}#1`);
  await context.close();
});

test('a sync from GitHub brings changes in without a click, and the synced fields are read-only on the card', async ({
  browser,
}) => {
  const boardId = await seedBoard();
  const repo = `e2e/${boardId}`;
  const saved = await rest('PUT', `/api/boards/${boardId}/tracker`, {
    provider: 'github',
    target: repo,
    secret: FAKE_GITHUB_TOKEN,
    sync: { direction: 'in', everyMinutes: 2 },
  });
  expect(saved.status).toBe(200);
  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor('admin', 'access'),
  });
  const page = await context.newPage();
  await page.goto(`/?board=${boardId}`);
  // Seeded after the page is open: the next run (about a second here) puts it on the board.
  await fake('/_seed', { target: repo, issue: { title: 'From the tracker' } });
  const card = page.locator('[data-testid^="card-"]', { hasText: 'From the tracker' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await fake('/_edit', { key: `${repo}#1`, patch: { title: 'Renamed on the tracker' } });
  await expect(page.locator('[data-testid^="card-"]', { hasText: 'Renamed on the tracker' })).toBeVisible({
    timeout: 15_000,
  });
  const changes = await rest('GET', `/api/boards/${boardId}/changes`);
  expect(changes.json.at(-1).actor).toEqual({ kind: 'agent', agentId: 'tracker-github', initiative: 'self' });

  // The card editor shows the synced fields read-only, and the server refuses them anyway.
  const cardId = (await rest('GET', `/api/boards/${boardId}`)).json.cards[0].id as string;
  await page.getByTestId(`card-${cardId}`).click({ modifiers: ['Meta'] });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('cm-synced')).toHaveText(
    'Title, Description, Status synced from GitHub: change them there.',
  );
  await expect(dialog.getByLabel('Title')).toHaveAttribute('readonly', '');
  const refused = await rest(
    'POST',
    `/api/boards/${boardId}/commands`,
    { command: { type: 'card.update', cardId, patch: { title: 'Mine' } } },
    'ann',
  );
  expect(refused.status).toBe(403);
  expect(refused.json.error).toBe('"title" is synced from GitHub');
  await page.keyboard.press('Escape');

  // Health in the Tracker tab.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const tab = page.getByRole('dialog', { name: 'Board settings' });
  await tab.getByRole('tab', { name: 'Tracker' }).click();
  await expect(tab.getByTestId('tracker-health')).toContainText('Last sync');
  await expect(tab.getByLabel('Sync', { exact: true })).toHaveValue('in');
  // Turned off, the runner stops and the fields are free again.
  await rest('PUT', `/api/boards/${boardId}/tracker`, { provider: 'github', target: repo, sync: null });
  const free = await rest(
    'POST',
    `/api/boards/${boardId}/commands`,
    { command: { type: 'card.update', cardId, patch: { title: 'Mine' } } },
    'ann',
  );
  expect(free.status).toBe(200);
  await context.close();
});

test('a two-way sync carries an edit on either side once, without loops, and a conflict shows in the history', async ({
  browser,
}) => {
  const boardId = await seedBoard();
  const repo = `e2e/${boardId}`;
  const board = (await rest('GET', `/api/boards/${boardId}`)).json as {
    statuses: { id: string; role: string }[];
  };
  // Every status on its own state and label: the reversible mapping two-way needs.
  const mapping = {
    laneId: 'lane-2',
    statuses: board.statuses.map((s, i) => ({
      statusId: s.id,
      state: s.role === 'done' || s.role === 'dropped' ? 'closed' : 'open',
      label: i === 0 || s.role === 'done' ? null : `status:${s.id}`,
    })),
  };
  const connect = (everyMinutes: number) =>
    rest('PUT', `/api/boards/${boardId}/tracker`, {
      provider: 'github',
      target: repo,
      secret: FAKE_GITHUB_TOKEN,
      mapping,
      sync: { direction: 'both', everyMinutes },
    });
  expect((await connect(2)).status).toBe(200);
  await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.create', card: { id: 'two-1', laneId: 'lane-2', title: 'Both ways' } },
  });
  const issues = async () =>
    (await fake(`/_issues?target=${encodeURIComponent(repo)}`)) as { key: string; title: string; version: string }[];
  await expect.poll(async () => (await issues()).map((i) => i.title), { timeout: 15_000 }).toEqual(['Both ways']);
  const key = (await issues())[0]!.key;
  const card = async () =>
    ((await rest('GET', `/api/boards/${boardId}`)).json.cards as { id: string; title: string }[]).find(
      (c) => c.id === 'two-1',
    );

  // Tracker → board, then board → tracker.
  await fake('/_edit', { key, patch: { title: 'Renamed on GitHub' } });
  await expect.poll(async () => (await card())?.title, { timeout: 15_000 }).toBe('Renamed on GitHub');
  await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.update', cardId: 'two-1', patch: { title: 'Renamed on the board' } },
  });
  await expect.poll(async () => (await issues())[0]!.title, { timeout: 15_000 }).toBe('Renamed on the board');
  // No loop: several runs later neither side has moved.
  const version = (await issues())[0]!.version;
  const seq = (await rest('GET', `/api/boards/${boardId}`)).json.version;
  await new Promise((r) => setTimeout(r, 4_000));
  expect((await issues())[0]!.version).toBe(version);
  expect((await rest('GET', `/api/boards/${boardId}`)).json.version).toBe(seq);

  // A conflict: both sides change the title before the next run. The board's change is the later one and wins.
  expect((await connect(120)).status).toBe(200);
  await new Promise((r) => setTimeout(r, 1_000));
  await fake('/_edit', { key, patch: { title: 'Their title' } });
  await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.update', cardId: 'two-1', patch: { title: 'Our title' } },
  });
  expect((await rest('POST', `/api/boards/${boardId}/tracker/sync`, {})).status).toBe(200);
  expect((await issues())[0]!.title).toBe('Our title');

  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor('admin', 'access'),
  });
  const page = await context.newPage();
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('sync-mark-two-1')).toBeVisible();
  await page.getByTestId('card-two-1').click({ modifiers: ['Meta'] });
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'History' }).click();
  await expect(dialog.locator('li.cm-history-item').filter({ hasText: 'Sync conflict' })).toContainText(
    "Sync conflict on title: the board's later change was kept; GitHub's “Their title” was overwritten",
  );
  // Reading the history clears the mark.
  await expect(page.getByTestId('sync-mark-two-1')).toHaveCount(0);
  await context.close();
});

test('a sync to GitHub pushes board changes without a click', async () => {
  const boardId = await seedBoard();
  const repo = `e2e/${boardId}`;
  const saved = await rest('PUT', `/api/boards/${boardId}/tracker`, {
    provider: 'github',
    target: repo,
    secret: FAKE_GITHUB_TOKEN,
    mapping: { laneId: 'lane-2' },
    sync: { direction: 'out', everyMinutes: 2 },
  });
  expect(saved.status).toBe(200);
  const made = await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.create', card: { id: 'out-1', laneId: 'lane-2', title: 'Pushed by itself' } },
  });
  expect(made.status).toBe(200);
  const titles = async () =>
    ((await fake(`/_issues?target=${encodeURIComponent(repo)}`)) as { title: string }[]).map((i) => i.title);
  await expect.poll(titles, { timeout: 15_000 }).toEqual(['Pushed by itself']);
  await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.update', cardId: 'out-1', patch: { title: 'Renamed on the board' } },
  });
  await expect.poll(titles, { timeout: 15_000 }).toEqual(['Renamed on the board']);
});

const linear = async (path: string, body?: unknown) =>
  (
    await fetch(`${LINEAR}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
  ).json();

test('Linear: a board admin connects a team and project with its workflow states, imports and exports without duplicates', async ({
  browser,
}) => {
  const boardId = await seedBoard();
  // A team of its own per run: Linear team keys are short letters and digits.
  const team = `E${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  await linear('/_team', { key: team, projects: ['Roadmap'] });
  await linear('/_seed', { team, issue: { title: 'Plan the launch', state: 'In Progress' }, project: 'Roadmap' });
  await linear('/_seed', { team, issue: { title: 'Shipped', state: 'Done' }, project: 'Roadmap' });
  await linear('/_seed', { team, issue: { title: 'Elsewhere in the team' } });

  const context = await browser.newContext({
    baseURL: `http://localhost:${SERVERS.access.web}`,
    storageState: storageStateFor('admin', 'access'),
  });
  const page = await context.newPage();
  const tab = await openTracker(page, boardId);
  await tab.getByLabel('Provider').selectOption('linear');
  await expect(tab.getByLabel('Repository')).toHaveCount(0);
  await tab.getByLabel('Team').fill(team);
  await tab.getByLabel('Project').fill('Roadmap');
  await tab.getByLabel('API key').fill(FAKE_LINEAR_KEY);
  await tab.getByRole('button', { name: 'Load workflow states' }).click();
  await expect(tab.getByLabel('Done state').locator('option')).toHaveText([
    'Not mapped',
    'Backlog',
    'Todo',
    'In Progress',
    'In Review',
    'Done',
    'Canceled',
    'Duplicate',
  ]);
  await expect(tab.getByLabel('Done label')).toHaveCount(0);
  await tab.getByLabel('Not started state').selectOption('Todo');
  await tab.getByLabel('In progress state').selectOption('In Progress');
  await tab.getByLabel('Done state').selectOption('Done');
  await tab.getByRole('button', { name: 'Save connection' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Connection saved');
  await expect(tab.getByLabel('API key')).toHaveValue('');

  // Import the project's issues twice: the second run changes nothing.
  await tab.getByLabel('Issues to import').selectOption('all');
  await tab.getByRole('button', { name: 'Import issues' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Imported: 2 new, 0 updated, 0 unchanged');
  await tab.getByRole('button', { name: 'Import issues' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Imported: 0 new, 0 updated, 2 unchanged');

  // Export a lane twice: one issue is created in the team and project, then updated.
  const created = await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.create', card: { id: 'lin-1', laneId: 'lane-2', title: 'Write the notes' } },
  });
  expect(created.status).toBe(200);
  await tab.getByLabel('Lane to export').selectOption('lane-2');
  await tab.getByRole('button', { name: 'Export lane' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Exported: 1 new, 0 updated');
  await tab.getByRole('button', { name: 'Export lane' }).click();
  await expect(tab.getByTestId('tracker-result')).toHaveText('Exported: 0 new, 1 updated');
  const issues = (await linear(`/_issues?team=${team}`)) as {
    key: string;
    title: string;
    state: string;
    project: string | null;
  }[];
  expect(issues.map((i) => [i.key, i.title, i.state, i.project])).toEqual([
    [`${team}-1`, 'Plan the launch', 'In Progress', 'Roadmap'],
    [`${team}-2`, 'Shipped', 'Done', 'Roadmap'],
    [`${team}-3`, 'Elsewhere in the team', 'Backlog', null],
    [`${team}-4`, 'Write the notes', 'Todo', 'Roadmap'],
  ]);
  await page.keyboard.press('Escape');

  const board = await rest('GET', `/api/boards/${boardId}`);
  const cards = board.json.cards as { id: string; statusId: string; external?: { key: string; url: string } }[];
  expect(cards).toHaveLength(3);
  expect(cards.find((c) => c.external?.key === `${team}-1`)).toMatchObject({
    statusId: 'in-progress',
    external: { url: `https://linear.example/issue/${team}-1` },
  });
  expect(cards.find((c) => c.external?.key === `${team}-2`)?.statusId).toBe('done');
  // The card names its issue by Linear's identifier, on the front and the back.
  await page.goto(`/?board=${boardId}`);
  await expect(page.getByTestId('card-lin-1')).toBeVisible();
  await expect(page.getByTestId('ext-mark-lin-1')).toHaveText(`${team}-4`);
  await expect(page.getByTestId('ext-mark-lin-1')).toHaveAttribute('title', `Linked to Linear ${team}-4`);
  await page.getByTestId('card-lin-1').click();
  await expect(page.getByTestId('ext-back-lin-1')).toContainText(`Linear ${team}-4`);
  for (const r of [board, await rest('GET', `/api/boards/${boardId}/tracker`, undefined, 'ann')]) {
    expect(r.text).not.toContain(FAKE_LINEAR_KEY);
  }
  await context.close();
});

test('Linear: a two-way sync needs a reversible state mapping and then moves both sides', async () => {
  const boardId = await seedBoard();
  const team = `F${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  await linear('/_team', { key: team });
  const statuses = [
    { statusId: 'not-started', state: 'Todo' },
    { statusId: 'in-progress', state: 'In Progress' },
    { statusId: 'blocked', state: 'Backlog' },
    { statusId: 'needs-decision', state: 'In Review' },
    { statusId: 'done', state: 'Done' },
  ];
  const connect = (mapped: typeof statuses) =>
    rest('PUT', `/api/boards/${boardId}/tracker`, {
      provider: 'linear',
      target: team,
      secret: FAKE_LINEAR_KEY,
      mapping: { laneId: 'lane-2', statuses: mapped },
      sync: { direction: 'both', everyMinutes: 2 },
    });
  const irreversible = await connect(statuses.map((r) => (r.statusId === 'blocked' ? { ...r, state: 'Todo' } : r)));
  expect(irreversible.status).toBe(400);
  expect(irreversible.json.error).toMatch(/both read as Todo/);
  expect((await connect(statuses)).status).toBe(200);
  await linear('/_seed', { team, issue: { title: 'From Linear', state: 'In Review' } });
  const byKey = async () =>
    (
      (await rest('GET', `/api/boards/${boardId}`)).json.cards as {
        id: string;
        statusId: string;
        external?: { key: string };
      }[]
    ).find((c) => c.external?.key === `${team}-1`);
  await expect.poll(async () => (await byKey())?.statusId, { timeout: 15_000 }).toBe('needs-decision');
  const card = (await byKey())!;
  await rest('POST', `/api/boards/${boardId}/commands`, {
    command: { type: 'card.setStatus', cardId: card.id, statusId: 'done' },
  });
  const stateOf = async () => ((await linear(`/_issues?team=${team}`)) as { state: string }[])[0]!.state;
  await expect.poll(stateOf, { timeout: 15_000 }).toBe('Done');
});
