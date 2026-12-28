// First: `localhost` is answered without the OS resolver in the runner and every worker (e2e/loopback.ts, #40).
import './e2e/loopback';
import { defineConfig, devices } from '@playwright/test';
import { storageStateFor } from './e2e/auth';

// E2E_PORT_OFFSET shifts the ports of the main suite (and the card types suite) so a second checkout can run beside
// one that already holds the default ports.
const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);
const API_PORT = 4021 + OFFSET;
const WEB_PORT = 5174 + OFFSET;
// The login suite (e2e/access.spec.ts) runs against its own server with OIDC on (a fake provider).
const ACCESS_API_PORT = 4032 + OFFSET;
const ACCESS_CONTROL_PORT = 4033 + OFFSET;
const ACCESS_WEB_PORT = 5180 + OFFSET;
// The recovery suite (e2e/shared-text-recovery.spec.ts) stops and starts its server, so it has one of its own.
const RECOVERY_API_PORT = 4034 + OFFSET;
const RECOVERY_CONTROL_PORT = 4035 + OFFSET;
const RECOVERY_WEB_PORT = 5181 + OFFSET;
// The card types suite (e2e/card-types-removed.spec.ts) restarts its server without the types, so it has one of its own.
const TYPES_API_PORT = 4036 + OFFSET;
const TYPES_CONTROL_PORT = 4037 + OFFSET;
const TYPES_WEB_PORT = 5182 + OFFSET;
// A fake GitHub (e2e/fake-github.ts) that the main and access servers' GitHub adapter calls instead of api.github.com.
const FAKE_GITHUB_PORT = 4038 + OFFSET;
// A fake Linear (e2e/fake-linear.ts), a GraphQL endpoint the same servers' Linear adapter calls instead of Linear's.
const FAKE_LINEAR_PORT = 4039 + OFFSET;
// A tracker sync's "minute" lasts 500 ms here, so a sync every 2 minutes runs every second (trackers.spec.ts).
const TRACKER_ENV = {
  SMARTCARDS_GITHUB_API_URL: `http://127.0.0.1:${FAKE_GITHUB_PORT}`,
  SMARTCARDS_LINEAR_API_URL: `http://127.0.0.1:${FAKE_LINEAR_PORT}/graphql`,
  SMARTCARDS_TRACKER_MINUTE_MS: '500',
};
// E2E_STORAGE (e.g. sqlite:/tmp/e2e.db) runs the suite on another backend; the default is a fresh temp data dir.
const STORAGE = process.env.E2E_STORAGE;
// A shifted web port is not one of the proxy hosts the server knows, so the server is told where it is reached.
const PUBLIC_URL = OFFSET ? ` --public-url http://localhost:${WEB_PORT}` : '';

export default defineConfig({
  testDir: 'e2e',
  // A GitHub runner takes about three times as long as a workstation: tests that finish in 10 s here run into 30 s there.
  timeout: process.env.CI ? 60_000 : 30_000,
  // The first page of a cold Vite server alone takes 4 to 5.5 s there.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  // E2E_BASE_URL points the browser tests elsewhere, e.g. at the API server serving `bun run build` (a production client).
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${WEB_PORT}`, trace: 'retain-on-failure' },
  projects: [
    // The feature demo videos (`bun run demo <name>`) are recorded, not asserted: they only exist with DEMO=1.
    ...(process.env.DEMO === '1'
      ? [
          {
            name: 'demo',
            // Signed in as the org admin on the main server, like the main suite; demos of the access server sign in themselves.
            dependencies: ['setup'],
            testDir: 'e2e/demo',
            testMatch: '*.demo.ts',
            use: {
              ...devices['Desktop Chrome'],
              storageState: storageStateFor('admin'),
              viewport: { width: 1440, height: 1080 },
              video: { mode: 'on' as const, size: { width: 1440, height: 1080 } },
            },
          },
        ]
      : []),
    // Signs in once per role on every server below and saves the states and tokens the other projects use (e2e/auth.ts).
    { name: 'setup', testMatch: 'auth.setup.ts', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'chromium',
      dependencies: ['setup'],
      testIgnore: [
        'auth.setup.ts',
        'access.spec.ts',
        'views.spec.ts',
        'links.spec.ts',
        'clones.spec.ts',
        'move-card.spec.ts',
        'story-map.spec.ts',
        'brainstorm.spec.ts',
        'aggregation.spec.ts',
        'board-tiles.spec.ts',
        'card-history.spec.ts',
        'highlighting.spec.ts',
        'widgets.spec.ts',
        'trackers.spec.ts',
        'import-document.spec.ts',
        'templates.spec.ts',
        'creation-tool.spec.ts',
        'shared-text-recovery.spec.ts',
        'card-types-removed.spec.ts',
        'performance*.spec.ts',
      ],
      use: { ...devices['Desktop Chrome'], storageState: storageStateFor('admin') },
    },
    // The frame-time budget is measured on the production client: the main API serves `bun run build` (made before it
    // starts) on its own origin. React's development build costs several times more per mounted card, which no user
    // ever runs, so measuring it would fail the budget for work production never does.
    {
      name: 'performance',
      dependencies: ['setup'],
      testMatch: 'performance*.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${API_PORT}`,
        storageState: storageStateFor('admin'),
      },
    },
    // views.spec.ts, links.spec.ts, clones.spec.ts, story-map.spec.ts and aggregation.spec.ts need accounts (personal views, roles), so they run on the access server too (each
    // server has accounts and storage states of its own: e2e/auth.ts).
    {
      name: 'access',
      dependencies: ['setup'],
      testMatch: [
        'access.spec.ts',
        'views.spec.ts',
        'links.spec.ts',
        'clones.spec.ts',
        'move-card.spec.ts',
        'story-map.spec.ts',
        'brainstorm.spec.ts',
        'aggregation.spec.ts',
        'board-tiles.spec.ts',
        'card-history.spec.ts',
        'highlighting.spec.ts',
        'widgets.spec.ts',
        'trackers.spec.ts',
        'import-document.spec.ts',
        'templates.spec.ts',
        'creation-tool.spec.ts',
      ],
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${ACCESS_WEB_PORT}`,
        storageState: storageStateFor('admin', 'access'),
      },
    },
    {
      name: 'recovery',
      dependencies: ['setup'],
      testMatch: 'shared-text-recovery.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${RECOVERY_WEB_PORT}`,
        storageState: storageStateFor('admin', 'recovery'),
      },
    },
    {
      name: 'card-types-removed',
      dependencies: ['setup'],
      testMatch: 'card-types-removed.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${TYPES_WEB_PORT}`,
        storageState: storageStateFor('admin', 'types'),
      },
    },
  ],
  webServer: [
    {
      // webServer starts before globalSetup would run, so the fresh data dir is made and seeded inline, before the
      // server opens it: the 1,000-card boards of e2e/performance.spec.ts and performance-crowd.spec.ts, and the three
      // of performance-canvas.spec.ts on canvas perf3 (placed in a row as they are created), the two of its link
      // describe on canvas perfl, the two of performance-clones.spec.ts on canvas perfc, and the main board of
      // performance-story-map.spec.ts on canvas perfs (its story map is made by that spec), and the 20 boards of
      // performance-aggregation.spec.ts on canvas perfa (19 of 250 cards from one process, and perfa-20 of 1,000), and
      // the brainstorm of 1,000 stickies of performance-brainstorm.spec.ts on canvas perfb. The organisation goes first,
      // so each seeded canvas has its organisation admins as canvas admins (Ruling F-e).
      command: STORAGE
        ? `bash -c 'bun run build && bun scripts/seed-demo.ts --org --storage "$E2E_STORAGE" && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perf --canvas perf --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board crowd --canvas crowd --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perf3-a --canvas perf3 --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perf3-b --canvas perf3 --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perf3-c --canvas perf3 --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfl-a --canvas perfl --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfl-b --canvas perfl --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfc-a --canvas perfc --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfc-b --canvas perfc --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfs-main --canvas perfs --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfa --boards 19 --areas 4 --canvas perfa --cards 250 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfa-20 --canvas perfa --cards 1000 && bun scripts/seed-demo.ts --storage "$E2E_STORAGE" --board perfb-bs --canvas perfb --cards 1000 --type brainstorm && bun src/server/main.ts --port ${API_PORT} --storage "$E2E_STORAGE" --card-types ./card-types${PUBLIC_URL}'`
        : `bash -c 'bun run build && d="$(mktemp -d)" && bun scripts/seed-demo.ts --org --storage "file:$d" && bun scripts/seed-demo.ts --storage "file:$d" --board perf --canvas perf --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board crowd --canvas crowd --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perf3-a --canvas perf3 --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perf3-b --canvas perf3 --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perf3-c --canvas perf3 --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfl-a --canvas perfl --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfl-b --canvas perfl --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfc-a --canvas perfc --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfc-b --canvas perfc --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfs-main --canvas perfs --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfa --boards 19 --areas 4 --canvas perfa --cards 250 && bun scripts/seed-demo.ts --storage "file:$d" --board perfa-20 --canvas perfa --cards 1000 && bun scripts/seed-demo.ts --storage "file:$d" --board perfb-bs --canvas perfb --cards 1000 --type brainstorm && bun src/server/main.ts --port ${API_PORT} --storage "file:$d" --card-types ./card-types${PUBLIC_URL}'`,
      url: `http://127.0.0.1:${API_PORT}/api/boards`,
      // Eleven 1,000-card boards, a brainstorm of 1,000 stickies and nineteen boards of 250 are seeded before the server
      // opens (two for the links of performance-canvas.spec.ts, two for the clones of performance-clones.spec.ts, one
      // for the story map of performance-story-map.spec.ts, the canvas of 20 boards of performance-aggregation.spec.ts
      // and the brainstorm of performance-brainstorm.spec.ts), more than the default 60 s on a remote backend.
      timeout: 180_000,
      reuseExistingServer: false,
      env: TRACKER_ENV,
    },
    {
      command: `bun e2e/fake-github.ts ${FAKE_GITHUB_PORT}`,
      url: `http://127.0.0.1:${FAKE_GITHUB_PORT}/_issues`,
      reuseExistingServer: false,
    },
    {
      command: `bun e2e/fake-linear.ts ${FAKE_LINEAR_PORT}`,
      url: `http://127.0.0.1:${FAKE_LINEAR_PORT}/_issues`,
      reuseExistingServer: false,
    },
    // Four Vite dev servers run from this one project at once, so each passes --bypass-lock (Vite 8.4 refuses a second).
    {
      command: `SAB_API_PORT=${API_PORT} bunx vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
    },
    {
      command: `bun e2e/access-server.ts ${ACCESS_API_PORT} ${ACCESS_CONTROL_PORT} ${ACCESS_WEB_PORT}`,
      url: `http://127.0.0.1:${ACCESS_CONTROL_PORT}`,
      reuseExistingServer: false,
      env: TRACKER_ENV,
    },
    {
      command: `SAB_API_PORT=${ACCESS_API_PORT} bunx vite --port ${ACCESS_WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${ACCESS_WEB_PORT}`,
      reuseExistingServer: false,
    },
    {
      command: `bun e2e/recovery-server.ts ${RECOVERY_API_PORT} ${RECOVERY_CONTROL_PORT} ${RECOVERY_WEB_PORT}`,
      url: `http://127.0.0.1:${RECOVERY_CONTROL_PORT}`,
      reuseExistingServer: false,
    },
    {
      command: `SAB_API_PORT=${RECOVERY_API_PORT} bunx vite --port ${RECOVERY_WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${RECOVERY_WEB_PORT}`,
      reuseExistingServer: false,
    },
    {
      command: `bun e2e/card-types-server.ts ${TYPES_API_PORT} ${TYPES_CONTROL_PORT} ${TYPES_WEB_PORT}`,
      url: `http://127.0.0.1:${TYPES_CONTROL_PORT}`,
      reuseExistingServer: false,
    },
    {
      command: `SAB_API_PORT=${TYPES_API_PORT} bunx vite --port ${TYPES_WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${TYPES_WEB_PORT}`,
      reuseExistingServer: false,
    },
  ],
});
