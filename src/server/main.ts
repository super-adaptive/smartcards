import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApp } from './app';
import { createAuthorize } from './auth/authorize';
import { bootstrapAdmin } from './auth/bootstrap';
import { createAuth } from './auth/oidc';
import { setPasswordConcurrency } from './auth/passwords';
import { loadCardTypes } from './cardTypes/load';
import { localOnlyWarning, parseConfig, type ServerConfig, startupLine } from './config';
import { createGuards } from './guards';
import { LiveHub, UPGRADED } from './live/hub';
import { createMcpHandler } from './mcp';
import { createOrgState } from './org';
import { backendFromUrl } from './storage/open';
import { isConnectionError } from './storage/postgres';
import { openWithRetry } from './storage/retry';
import { BoardStore } from './store';
import { TemplateService } from './templates/service';
import type { TrackerAdapter } from './trackers/api';
import { GitHubAdapter } from './trackers/github';
import { LinearAdapter } from './trackers/linear';
import { TrackerService } from './trackers/service';
import { TrackerSync } from './trackers/sync';

function readConfig(): ServerConfig {
  try {
    return parseConfig(process.argv.slice(2), process.env);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}

const config = readConfig();
// Types are compiled before the board opens, so every write sees the same registry. A broken one is logged and skipped.
const cardTypes = config.cardTypes ? await loadCardTypes(resolve(config.cardTypes)) : undefined;
for (const t of cardTypes?.list() ?? []) console.log(`card type ${t.manifest.id} v${t.manifest.version} loaded`);
for (const u of cardTypes?.unavailable ?? []) console.error(`card type ${u.id} unavailable: ${u.reason}`);
// A database that is not reachable yet (an outage, a restart) is waited for; a refused lock or a bad URL ends the start.
const store = await openWithRetry(() => BoardStore.open(backendFromUrl(config.storage), { cardTypes }), {
  isRetryable: isConnectionError,
});
const dist = resolve(import.meta.dir, '../../dist');
const hasClient = existsSync(join(dist, 'index.html'));
// Sign-in is always on: a store nobody could sign in to stops here, before anything listens.
try {
  await bootstrapAdmin(store, {
    admin: config.admin,
    password: config.adminPassword,
    oidc: config.oidc !== undefined,
    print: (line) => console.log(line),
  });
} catch (e) {
  console.error((e as Error).message);
  await store.close();
  process.exit(1);
}
if (config.passwordConcurrency) setPasswordConcurrency(config.passwordConcurrency);
const auth = createAuth({ config, store });
const guards = createGuards({ port: config.port, publicUrl: config.publicUrl });
// One guard for the server: REST, MCP and the live socket all ask it.
const authorize = createAuthorize(store);
// Policies and overrides in memory; an override that ran out while the server was off is ended here. Nothing is
// served before `attachOrg` below, so no request is checked without them.
const org = await createOrgState(store.accounts, () => store.now());
// The guard reads the policies and overrides through the store, which marks each write made under an override.
store.attachOrg(org);
const live = new LiveHub(store, { auth, guards, authorize, org });
// Tracker adapters: GitHub, then Linear (design D2). Their API bases are configuration, never a connection's.
const github = new GitHubAdapter(config.githubApiUrl ? { apiUrl: config.githubApiUrl } : {});
const linear = new LinearAdapter(config.linearApiUrl ? { apiUrl: config.linearApiUrl } : {});
const trackers = new TrackerService(
  store,
  authorize,
  new Map<string, TrackerAdapter>([
    [github.provider, github],
    [linear.provider, linear],
  ]),
);
// The sync runner (T2): polls synced connections and pushes board changes; started before anything is served, so the
// fields a sync from a tracker owns are locked from the first request.
const trackerSync = new TrackerSync(
  store,
  trackers,
  config.trackerMinuteMs ? { minuteMs: config.trackerMinuteMs } : {},
);
trackers.attachSync(trackerSync);
await trackerSync.start();
const templates = new TemplateService(store.accounts, store, authorize, () => store.now());
const mcp = createMcpHandler(store, {
  baseUrl: config.publicUrl,
  auth,
  live,
  cardTypes,
  authorize,
  trackers,
  templates,
});
const app = createApp(store, {
  authorize,
  org,
  port: config.port,
  publicUrl: config.publicUrl,
  guards,
  live,
  mcp,
  auth,
  cardTypes,
  trackers,
  templates,
  clientDir: hasClient ? dist : undefined,
});

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  idleTimeout: 0, // SSE streams are long-lived; Bun would otherwise cut them after its idle timeout
  async fetch(req, srv) {
    const res = await live.upgrade(req, srv);
    if (res === UPGRADED) return undefined; // Bun answers an upgraded request itself
    return res ?? app.fetch(req, srv);
  },
  websocket: live.websocket,
});

// Release the data directory lock on Ctrl-C / kill (signals skip the process 'exit' handler that would otherwise).
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // Rooms first, so their 1001 close reaches clients (and later saves run) before connections are cut.
    void live
      .close()
      .then(() => trackerSync.close())
      .then(() => org.close())
      .then(() => server.stop(true))
      .then(() => store.close())
      .finally(() => process.exit(0));
  });
}

console.log(startupLine(config, hasClient));
const warning = localOnlyWarning(config);
if (warning) console.warn(warning);
