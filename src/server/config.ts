import { type AddressRange, parseRanges } from './auth/address';
import { storageUrl } from './storage/url';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
}

export interface ServerConfig {
  /**
   * `--host` and `--port`, or SMARTCARDS_LISTEN_HOST and _LISTEN_PORT. Never SMARTCARDS_PORT: Kubernetes sets that
   * itself (to `tcp://…`) in every pod beside a Service named smartcards.
   */
  host: string;
  port: number;
  /** Where people reach the server, without a path or trailing slash; also the base of the MCP and login URLs. */
  publicUrl: string;
  /** On when all three SMARTCARDS_OIDC_* variables are set; sign-in with a password is always on. */
  oidc?: OidcConfig;
  /**
   * The first admin: `--admin` or SMARTCARDS_ADMIN, an e-mail (or an OIDC username). While no admin exists it is
   * bootstrapped at start (`bootstrapAdmin`) and matched at an OIDC sign-in.
   */
  admin?: string;
  /** SMARTCARDS_ADMIN_PASSWORD: the password of a bootstrapped admin; without it a one-time one is printed. */
  adminPassword?: string;
  storage: string;
  /** Directory of card type folders (`--card-types` or SMARTCARDS_CARD_TYPES); without it only the simple types exist. */
  cardTypes?: string;
  /**
   * `--trusted-proxy` or SMARTCARDS_TRUSTED_PROXIES: the reverse proxies whose `X-Forwarded-For` names the client.
   * Absent, the header is ignored and the peer is the client.
   */
  trustedProxies?: AddressRange[];
  /** SMARTCARDS_PASSWORD_CONCURRENCY: how many password checks run at once; absent, as many as the cores (≥ 2). */
  passwordConcurrency?: number;
  /** SMARTCARDS_GITHUB_API_URL: the GitHub API the tracker adapter calls (GitHub Enterprise, or a test fake). */
  githubApiUrl?: string;
  /** SMARTCARDS_LINEAR_API_URL: the Linear GraphQL endpoint the tracker adapter calls (a test fake). */
  linearApiUrl?: string;
  /**
   * SMARTCARDS_TRACKER_MINUTE_MS: how long a minute of a tracker sync interval lasts (default 60,000). For the e2e
   * suites only, so a sync runs within seconds.
   */
  trackerMinuteMs?: number;
  /**
   * SMARTCARDS_DEV_QUICK_SIGN_IN=1, set by `bun run dev`: the sign-in page offers one-click sign-ins for the seeded
   * Meridian Freight accounts. Only on a loopback host and public URL, since the buttons carry the seed password.
   */
  devQuickSignIn?: true;
}

const FLAGS = ['port', 'host', 'public-url', 'storage', 'data', 'admin', 'card-types', 'trusted-proxy'];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
/** Multi-tenant Microsoft authorities sign in people from any organisation, so their tokens say nothing about who may enter. */
const MULTI_TENANT_SEGMENTS = new Set(['common', 'organizations', 'consumers', '9188040d-6c67-4c5b-b112-36a304b66dad']);
const OIDC_VARS = {
  issuer: 'SMARTCARDS_OIDC_ISSUER',
  clientId: 'SMARTCARDS_OIDC_CLIENT_ID',
  clientSecret: 'SMARTCARDS_OIDC_CLIENT_SECRET',
} as const;

/** R11: refused with any value, so an old command line can't be read as something it isn't. */
export const AUTH_GONE = '--auth is gone: sign-in is always on (OIDC turns on when SMARTCARDS_OIDC_* are set)';

const isLoopback = (host: string) => LOOPBACK_HOSTS.has(host.replace(/^\[|\]$/g, '').toLowerCase());

/**
 * The command line as flag name and value. Anything else is refused, because a flag read wrongly can mean a setting
 * silently left out: `--public-url=…` or `--adminn …`. Errors name flags, never what follows an `=`.
 */
function readFlags(argv: string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const arg = argv[i] as string;
    if (!arg.startsWith('-')) {
      throw new Error(`unexpected argument: every value needs a flag (${FLAGS.map((f) => `--${f}`).join(', ')})`);
    }
    const [written = arg, afterEquals] = arg.split('=', 2);
    const name = written.replace(/^--/, '');
    if (written === '--auth') throw new Error(AUTH_GONE);
    if (!written.startsWith('--') || !FLAGS.includes(name)) {
      throw new Error(`unknown flag ${written}; the flags are ${FLAGS.map((f) => `--${f}`).join(', ')}`);
    }
    if (afterEquals !== undefined) throw new Error(`write ${written} and its value with a space, not ${written}=…`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`${written} needs a value`);
    if (flags.has(name)) throw new Error(`${written} is given twice`);
    flags.set(name, value);
  }
  return flags;
}

/** The origin of an http(s) URL without a path; `URL` drops a default port, as browsers do in `Host` and `Origin`. */
function normalizePublicUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('--public-url must be a URL such as https://board.example.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('--public-url must start with http:// or https://');
  if (url.pathname !== '/' || url.search || url.hash)
    throw new Error('--public-url must not have a path, query or fragment');
  return url.origin;
}

/** OIDC is on when all three variables are set, off when none is; only some of them is refused, naming the rest. */
function oidcFrom(env: Record<string, string | undefined>): OidcConfig | undefined {
  const missing = Object.values(OIDC_VARS).filter((name) => !env[name]);
  if (missing.length === Object.keys(OIDC_VARS).length) return undefined;
  if (missing.length > 0) throw new Error(`OIDC sign-in needs ${missing.join(', ')} in the environment as well`);
  const issuer = env[OIDC_VARS.issuer] as string;
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new Error(`${OIDC_VARS.issuer} must be a URL such as https://login.microsoftonline.com/<tenant-id>/v2.0`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new Error(`${OIDC_VARS.issuer} must use https (http is only allowed for a loopback issuer)`);
  }
  const segments = url.pathname.split('/').map((segment) => segment.toLowerCase());
  if (segments.some((segment) => MULTI_TENANT_SEGMENTS.has(segment))) {
    throw new Error(
      `${OIDC_VARS.issuer} must name one tenant: the common, organizations and consumers authorities are not allowed (single-tenant only)`,
    );
  }
  return { issuer, clientId: env[OIDC_VARS.clientId] as string, clientSecret: env[OIDC_VARS.clientSecret] as string };
}

/** Reads the server settings from flags and environment. Throws, naming flags and variables but never secret values. */
export function parseConfig(argv: string[], env: Record<string, string | undefined>): ServerConfig {
  const flags = readFlags(argv);
  const port = Number(flags.get('port') ?? (env.SMARTCARDS_LISTEN_PORT || '4020'));
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('--port (SMARTCARDS_LISTEN_PORT) must be a port number from 1 to 65535');
  const host = (flags.get('host') ?? (env.SMARTCARDS_LISTEN_HOST || '127.0.0.1')).replace(/^\[(.*)\]$/, '$1');
  const publicSetting = flags.get('public-url') ?? env.SMARTCARDS_PUBLIC_URL;
  if (!isLoopback(host) && !publicSetting) throw new Error(`--host ${host} needs --public-url (SMARTCARDS_PUBLIC_URL)`);
  const publicUrl = publicSetting ? normalizePublicUrl(publicSetting) : undefined;
  // The cookies' Secure flag follows the public URL. A loopback one is fine on any bind (a container always listens on
  // every interface): the Host guard then refuses browsers that reach the server under another name.
  if (publicUrl && !isLoopback(new URL(publicUrl).hostname) && !publicUrl.startsWith('https:'))
    throw new Error('--public-url must use https on a non-loopback host (cookies and redirects need it)');
  const config: ServerConfig = {
    host,
    port,
    publicUrl: publicUrl ?? `http://${host.includes(':') ? `[${host}]` : host}:${port}`,
    storage: storageUrl({ storage: flags.get('storage'), data: flags.get('data'), env }),
  };
  const oidc = oidcFrom(env);
  if (oidc) config.oidc = oidc;
  const admin = flags.get('admin') ?? env.SMARTCARDS_ADMIN;
  if (admin) config.admin = admin;
  const adminPassword = env.SMARTCARDS_ADMIN_PASSWORD;
  if (adminPassword) config.adminPassword = adminPassword;
  const cardTypes = flags.get('card-types') ?? env.SMARTCARDS_CARD_TYPES;
  if (cardTypes) config.cardTypes = cardTypes;
  const proxies = flags.get('trusted-proxy') ?? env.SMARTCARDS_TRUSTED_PROXIES;
  if (proxies) config.trustedProxies = parseRanges(proxies);
  const concurrency = env.SMARTCARDS_PASSWORD_CONCURRENCY;
  if (concurrency !== undefined && concurrency !== '') {
    const cap = Number(concurrency);
    if (!Number.isInteger(cap) || cap < 1 || cap > 1024)
      throw new Error('SMARTCARDS_PASSWORD_CONCURRENCY must be a whole number from 1 to 1024');
    config.passwordConcurrency = cap;
  }
  const githubApiUrl = httpUrl(env.SMARTCARDS_GITHUB_API_URL, 'SMARTCARDS_GITHUB_API_URL');
  if (githubApiUrl) config.githubApiUrl = githubApiUrl;
  const linearApiUrl = httpUrl(env.SMARTCARDS_LINEAR_API_URL, 'SMARTCARDS_LINEAR_API_URL');
  if (linearApiUrl) config.linearApiUrl = linearApiUrl;
  const minuteMs = env.SMARTCARDS_TRACKER_MINUTE_MS;
  if (minuteMs !== undefined && minuteMs !== '') {
    const n = Number(minuteMs);
    if (!Number.isInteger(n) || n < 100 || n > 60_000) {
      throw new Error('SMARTCARDS_TRACKER_MINUTE_MS must be a whole number from 100 to 60000');
    }
    config.trackerMinuteMs = n;
  }
  const quick = env.SMARTCARDS_DEV_QUICK_SIGN_IN;
  if (quick !== undefined && quick !== '') {
    if (quick !== '1') throw new Error('SMARTCARDS_DEV_QUICK_SIGN_IN must be 1 or unset');
    if (!isLoopback(host) || !isLoopback(new URL(config.publicUrl).hostname)) {
      throw new Error('SMARTCARDS_DEV_QUICK_SIGN_IN is for development on a loopback host and public URL only');
    }
    config.devQuickSignIn = true;
  }
  return config;
}

/** Said at start when the server listens on the network but its public URL is loopback, as a container tried locally does. */
export function localOnlyWarning(config: ServerConfig): string | undefined {
  if (isLoopback(config.host) || !isLoopback(new URL(config.publicUrl).hostname)) return undefined;
  return (
    `warning: listening on ${config.host} with public URL ${config.publicUrl}: only this machine's browsers can use it. ` +
    'For anyone else, set SMARTCARDS_PUBLIC_URL to an https URL and put a TLS proxy in front'
  );
}

/** What the server says on start, with the ways to sign in. */
export function startupLine(config: ServerConfig, hasClient: boolean): string {
  const signIn = config.oidc ? `password + OIDC ${new URL(config.oidc.issuer).host}` : 'password';
  const quick = config.devQuickSignIn ? ', dev quick sign-in' : '';
  return `Smartcards on ${config.publicUrl} (sign-in: ${signIn}${quick}${hasClient ? '' : ', API only, no dist/'})`;
}

/** A tracker API base from the environment: absent or empty is none, anything but an http(s) URL stops the server. */
function httpUrl(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  let protocol = '';
  try {
    protocol = new URL(value).protocol;
  } catch {}
  if (protocol !== 'https:' && protocol !== 'http:') throw new Error(`${name} must be an http(s) URL`);
  return value;
}
