// `localhost` is answered here, never by the OS resolver, in every Node process of a Playwright run (the runner and
// each worker load playwright.config.ts, which imports this first) (#40).
//
// Why: Node-side requests (`page.request`, the `request` fixture, `fetch`) go to the web origins at `localhost`, which
// must stay `localhost` so their session cookies stay apart from the API's at `127.0.0.1` (cookies ignore ports).
// Playwright resolves a host with two family-specific lookups, getaddrinfo(AF_INET) and getaddrinfo(AF_INET6), and
// waits for both. On macOS, on a busy machine, a lookup of `localhost` now and then stalls for exactly one resolver
// timeout, 5 s, before /etc/hosts answers: during one full e2e run a probe saw 164 such stalls in ~60,000 lookups, and
// the Playwright worker had 6 of its own. A stall on a request inside a 5 s poll fails the test. Chromium never asks
// the OS for `localhost` (it answers loopback itself), which is why only Node-side requests ever stalled.
//
// RFC 6761 fixes the answer: `localhost` is the loopback address. So it is given here, in the order the OS gives it on
// macOS and that the dev servers bind to (Vite listens on ::1, the APIs on 127.0.0.1); connections use every address
// with happy eyeballs, and a refused loopback dial fails at once. Any other name goes to the OS as before.
import dns, { type LookupAddress } from 'node:dns';

const LOOPBACK: readonly LookupAddress[] = [
  { address: '::1', family: 6 },
  { address: '127.0.0.1', family: 4 },
];

const isLocalhost = (hostname: unknown) => typeof hostname === 'string' && /^localhost\.?$/i.test(hostname);

interface Options {
  family?: number | string;
  all?: boolean;
  order?: 'ipv4first' | 'ipv6first' | 'verbatim';
  verbatim?: boolean;
}

function answer(options: Options): LookupAddress[] {
  const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : Number(options.family ?? 0);
  const order = options.order ?? (options.verbatim === false ? 'ipv4first' : dns.getDefaultResultOrder());
  const list = LOOPBACK.filter((a) => family === 0 || a.family === family);
  return order === 'ipv4first' ? [...list].sort((a, b) => a.family - b.family) : list;
}

type Callback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
const originalLookup = dns.lookup as (...args: unknown[]) => void;
const originalPromises = dns.promises.lookup as (...args: unknown[]) => Promise<unknown>;

/** Node's lookup takes its options as an object, a family number, or nothing (then the callback comes second). */
const optionsOf = (options: unknown): Options =>
  typeof options === 'object' && options ? options : { family: typeof options === 'number' ? options : 0 };

function lookup(hostname: string, options: unknown, callback?: unknown) {
  if (!isLocalhost(hostname)) return originalLookup(hostname, options, callback);
  const cb = (typeof options === 'function' ? options : callback) as Callback;
  const opts = optionsOf(options);
  const list = answer(opts);
  const [first] = list as [LookupAddress];
  process.nextTick(() => (opts.all ? cb(null, list) : cb(null, first.address, first.family)));
}

async function lookupPromise(hostname: string, options?: unknown) {
  if (!isLocalhost(hostname)) return originalPromises(hostname, options);
  const opts = optionsOf(options);
  const list = answer(opts);
  return opts.all ? list : list[0];
}

dns.lookup = lookup as typeof dns.lookup;
dns.promises.lookup = lookupPromise as typeof dns.promises.lookup;
