// Who the e2e suites are signed in as. The `setup` project (e2e/auth.setup.ts) signs in once per role on every e2e
// server and saves a browser state (both session cookies: the web origin's `localhost` and the API's `127.0.0.1`) and a
// personal token, under e2e/.auth/. Specs use `storageState` through the project config, and REST calls that must carry
// an agent actor use the token (`authHeaders`).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type E2eRole = 'admin' | 'ann' | 'bob' | 'carol' | 'dana' | 'frank' | 'viewer';
export const ROLES: readonly E2eRole[] = ['admin', 'ann', 'bob', 'carol', 'dana', 'frank', 'viewer'];

/**
 * The seeded accounts (src/server/seed/meridian.ts): the admin is the organisation admin; Ann is board admin of
 * `customer-experience` and `partner-ecosystem`, Bob of `network-fleet` (named editors only, Carol named), Dana of
 * `data-platform` and second canvas admin of `obeya`; Frank holds no role beyond member (R23).
 */
export const SEED_PASSWORD = 'meridian-2027!';
export const ACCOUNTS: Record<E2eRole, { email: string; name: string; id: string }> = {
  admin: { email: 'admin@example.test', name: 'Org Admin', id: 'u-admin' },
  ann: { email: 'ann@example.test', name: 'Ann Visser', id: 'u-ann' },
  bob: { email: 'bob@example.test', name: 'Bob Jansen', id: 'u-bob' },
  carol: { email: 'carol@example.test', name: 'Carol de Wit', id: 'u-carol' },
  dana: { email: 'dana@example.test', name: 'Dana Peters', id: 'u-dana' },
  frank: { email: 'frank@example.test', name: 'Frank Mulder', id: 'u-frank' },
  viewer: { email: 'viewer@example.test', name: 'Hannah Bakker', id: 'u-viewer' },
};

// E2E_PORT_OFFSET shifts every e2e port (playwright.config.ts), so a second checkout can run beside another.
const OFFSET = Number(process.env.E2E_PORT_OFFSET ?? 0);

/** The e2e servers, each with accounts of its own: a session of one is unknown to the others. */
export type E2eServer = 'main' | 'access' | 'recovery' | 'types';
export const SERVERS: Record<E2eServer, { api: number; web: number }> = {
  main: { api: 4021 + OFFSET, web: 5174 + OFFSET },
  access: { api: 4032 + OFFSET, web: 5180 + OFFSET },
  recovery: { api: 4034 + OFFSET, web: 5181 + OFFSET },
  types: { api: 4036 + OFFSET, web: 5182 + OFFSET },
};

export const AUTH_DIR = join(import.meta.dirname, '.auth');

// The main server's files are `<role>.json` and `<role>.token`; the others' carry the server's name.
const stem = (role: E2eRole, server: E2eServer) => join(AUTH_DIR, server === 'main' ? role : `${server}-${role}`);

/** The saved browser state of `role`, for `use.storageState`. */
export const storageStateFor = (role: E2eRole, server: E2eServer = 'main') => `${stem(role, server)}.json`;
export const tokenFile = (role: E2eRole, server: E2eServer = 'main') => `${stem(role, server)}.token`;

/** The personal token of `role`, read when called, since the setup project writes it before any spec runs. */
export const tokenFor = (role: E2eRole, server: E2eServer = 'main') =>
  readFileSync(tokenFile(role, server), 'utf8').trim();

/** Headers that make a REST call the token's owner's agent: a Bearer credential decides alone, the cookie is ignored. */
export const authHeaders = (role: E2eRole = 'admin', server: E2eServer = 'main') => ({
  authorization: `Bearer ${tokenFor(role, server)}`,
});

/** The `sab_session` value of `role` on the API origin (127.0.0.1), for a raw socket that must be signed in. */
export const sessionCookieFor = (role: E2eRole, server: E2eServer = 'main') => {
  const state = JSON.parse(readFileSync(storageStateFor(role, server), 'utf8')) as {
    cookies: { name: string; value: string; domain: string }[];
  };
  const cookie = state.cookies.find((c) => c.name === 'sab_session' && c.domain === '127.0.0.1');
  if (!cookie) throw new Error(`no API session saved for ${role} on ${server}`);
  return `sab_session=${cookie.value}`;
};
