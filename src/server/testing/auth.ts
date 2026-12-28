// Test fixtures only: the app as the server builds it, with sign-in on (as it always is) and one signed-in user.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import type { User } from '../../shared/accounts';
import type { Id } from '../../shared/types';
import { type AppOptions, createApp } from '../app';
import { type Authorize, createAuthorize } from '../auth/authorize';
import { type Auth, createAuth } from '../auth/oidc';
import { createSessions } from '../auth/sessions';
import { giveRole, makeOrgAdmin, signIn } from '../auth/testing';
import { createToken } from '../auth/tokens';
import type { ServerConfig } from '../config';
import { createGuards } from '../guards';
import { LiveHub } from '../live/hub';
import { createMcpHandler } from '../mcp';
import { createOrgState, type OrgState } from '../org';
import { FileBackend } from '../storage/file';
import { BoardStore } from '../store';
import { TemplateService } from '../templates/service';
import type { TrackerRegistry } from '../trackers/api';
import { TrackerService } from '../trackers/service';
import { type SyncOptions, TrackerSync } from '../trackers/sync';

export const TEST_USER_ID = 'u-tester';
const T = '2026-11-10T09:00:00.000Z';

/** A stored account as a sign-in would leave it; `orgAdmin` is false unless given. */
export function testUser(id: Id, over: Partial<User> = {}): User {
  return {
    id,
    issuer: 'local',
    subject: `${id}@example.com`,
    email: `${id}@example.com`,
    name: id.replace(/^u-/, ''),
    role: 'viewer',
    disabled: false,
    createdAt: T,
    lastLoginAt: T,
    orgAdmin: false,
    kind: 'member',
    ...over,
  };
}

/** Sign-in as the server sets it up on loopback without OIDC: for a hub or handler built by hand. */
export function testAuth(
  store: BoardStore,
  opts: { port?: number; publicUrl?: string; now?: () => string } = {},
): Auth {
  const port = opts.port ?? 4020;
  const publicUrl = opts.publicUrl ?? `http://127.0.0.1:${port}`;
  const config: ServerConfig = { host: '127.0.0.1', port, publicUrl, storage: 'file:./unused' };
  return createAuth({ config, store, now: opts.now ?? (() => store.now()) });
}

export interface SignedInApp {
  app: Hono;
  store: BoardStore;
  auth: Auth;
  authorize: Authorize;
  org: OrgState;
  live: LiveHub;
  /** The signed-in user, as stored. */
  user: User;
  /** The Cookie header of the user's session. */
  cookie: string;
  /** A personal token of the user, for `Authorization: Bearer …`: the way an agent acts. */
  token: string;
  /** Signs another user in (stored first); the value is their Cookie header. No role until one is given. */
  signIn(user: User): Promise<string>;
  /** A personal token of a stored user. */
  tokenFor(userId: Id): Promise<string>;
  /** The tracker sync runner, when tracker adapters were given. */
  trackerSync?: TrackerSync;
  /** Closes the store, and removes its directory when this made it. */
  close(): Promise<void>;
}

export interface SignedInAppOptions {
  /** The store to serve; a fresh one in a temporary directory when not given. */
  store?: BoardStore;
  port?: number;
  publicUrl?: string;
  /** The signed-in user (`TEST_USER_ID` by default). */
  user?: Partial<User>;
  /**
   * Their role (`giveRole`); by default an organisation admin with the emergency override on, so a suite about something
   * else may do anything. `none` leaves a plain member.
   */
  role?: 'override' | 'superadmin' | 'admin' | 'editor' | 'viewer' | 'none';
  /** The rest of `createApp`'s options; `auth`, `authorize` and `live` are this helper's unless given. */
  app?: Partial<AppOptions>;
  /** Mount the MCP handler at /mcp. */
  mcp?: boolean;
  /** Tracker adapters: builds the tracker service for REST and MCP. */
  trackers?: TrackerRegistry;
  /** The sync runner's clock and timings (a hand-driven clock in tests); it runs with real timers otherwise. */
  trackerSync?: SyncOptions;
  now?: () => string;
}

/** The app with sign-in on and a user signed in, both by session (`cookie`) and by token (`token`). */
export async function signedInApp(opts: SignedInAppOptions = {}): Promise<SignedInApp> {
  const port = opts.port ?? 4020;
  const publicUrl = opts.publicUrl ?? `http://127.0.0.1:${port}`;
  const dir = opts.store ? undefined : await mkdtemp(join(tmpdir(), 'sab-signed-in-'));
  const store = opts.store ?? (await BoardStore.open(new FileBackend(dir as string)));
  const now = opts.now ?? (() => store.now());
  const auth = opts.app?.auth ?? testAuth(store, { port, publicUrl, now });
  const authorize = opts.app?.authorize ?? createAuthorize(store);
  const guards = opts.app?.guards ?? createGuards({ port, publicUrl });
  const org = opts.app?.org ?? (await createOrgState(store.accounts, now));
  store.attachOrg(org);
  const live = new LiveHub(store, { auth, guards, authorize, org });
  const trackers = opts.trackers ? new TrackerService(store, authorize, opts.trackers) : undefined;
  const trackerSync = trackers ? new TrackerSync(store, trackers, opts.trackerSync) : undefined;
  if (trackers && trackerSync) {
    trackers.attachSync(trackerSync);
    await trackerSync.start();
  }
  const templates = new TemplateService(store.accounts, store, authorize, now);
  const mcp = opts.mcp
    ? createMcpHandler(store, {
        baseUrl: publicUrl,
        auth,
        authorize,
        live,
        cardTypes: opts.app?.cardTypes,
        ...(trackers && { trackers }),
        templates,
      })
    : undefined;
  const app = createApp(store, {
    port,
    publicUrl,
    guards,
    live,
    ...(mcp && { mcp }),
    ...(trackers && { trackers }),
    templates,
    ...opts.app,
    auth,
    authorize,
    org,
  });
  const sessions = createSessions(store.accounts, now);
  const user = testUser(opts.user?.id ?? TEST_USER_ID, opts.user);
  const cookie = await signIn(store, sessions, user);
  const role = opts.role ?? 'override';
  if (role === 'override') {
    await makeOrgAdmin(store, user.id);
    // A second app on the same store signs the same user in again: one override per admin (Ruling T2-a).
    if (!org.overrideOf(user.id)) await org.startOverride(user, 'test fixture');
  } else if (role !== 'none') {
    await giveRole(store, user.id, role);
  }
  const tokenFor = async (userId: Id) => (await createToken(store.accounts, userId, 'test', now)).secret;
  return {
    app,
    store,
    auth,
    authorize,
    org,
    live,
    user: (await store.accounts.getUser(user.id)) as User,
    cookie,
    token: await tokenFor(user.id),
    trackerSync,
    signIn: (other) => signIn(store, sessions, other),
    tokenFor,
    async close() {
      await trackerSync?.close();
      org.close();
      await live.close();
      await store.close();
      if (dir) await rm(dir, { recursive: true, force: true });
    },
  };
}
