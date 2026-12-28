import { availableParallelism } from 'node:os';
import { normalEmail } from '../../shared/accounts';
import { addressBucket, isLoopback } from './address';
import { createGate, type Gate } from './gate';

// Bun.password: these run on the server's runtime (and under `bun test`), never in Vitest on Node.

/** How long a password check may wait for a turn before it is refused with 503. */
export const PASSWORD_QUEUE_MS = 5_000;

/**
 * Each argon2id check takes 64 MiB and a core for a while, so only a few run at once: as many as there are cores, at
 * least two (SMARTCARDS_PASSWORD_CONCURRENCY changes it). More would only queue in Bun's thread pool and hold more
 * memory. The rest wait their turn, sixteen per slot at most, for up to five seconds.
 */
export const defaultPasswordConcurrency = () => Math.max(2, availableParallelism());

const gateFor = (cap: number) => createGate({ cap, queue: cap * 16, timeoutMs: PASSWORD_QUEUE_MS });

let gate: Gate = gateFor(defaultPasswordConcurrency());

/** Sets how many password checks run at once (at start, or in a test). */
export function setPasswordConcurrency(cap: number): void {
  gate = gateFor(cap);
}

/** The gate every hash and verification passes, so a test can see or hold its slots. */
export const passwordGate = (): Gate => gate;

/** An argon2id hash in PHC form, with Bun's default cost. Throws `GateBusy` when the server is too busy to make one. */
export function hashPassword(pw: string): Promise<string> {
  return gate.run(() => Bun.password.hash(pw, { algorithm: 'argon2id' }));
}

/**
 * Verified when an account has no password (or doesn't exist), so a refusal takes as long either way and the timing
 * doesn't say whether an e-mail has an account. Made once from a random password nobody knows, at the default cost.
 */
const DUMMY_HASH =
  '$argon2id$v=19$m=65536,t=2,p=1$OqFh6s7QiPf2tFYb8tVQ0K2oukpGYEPP7+R1qNbEJv4$j41bw7bvOvtPiok3z1fIPfryS01GSECip1CO3pPulQM';

/**
 * Whether the password matches; false without a hash (after verifying against the dummy) or for a malformed one.
 * Throws `GateBusy` when too many checks are running and waiting already.
 */
export function verifyPassword(pw: string, hash: string | undefined): Promise<boolean> {
  return gate.run(async () => {
    if (hash === undefined) {
      await Bun.password.verify(pw, DUMMY_HASH).catch(() => false);
      return false;
    }
    return Bun.password.verify(pw, hash).catch(() => false);
  });
}

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const SWEEP_MS = 60 * 1000;

/** Refused: `retryAfterS` is the seconds until the oldest failure that matters leaves the window, at least one. */
export type LimitCheck = { ok: true } | { ok: false; retryAfterS: number };

export interface SignInLimiter {
  /**
   * Called before a password is verified, with nothing awaited in between. Refused while the e-mail or the address has
   * ten failures in the last 15 minutes; otherwise the attempt is counted as a failure at once, so concurrent attempts
   * can't all pass before any of them is counted.
   */
  attempt(email: string, ip: string | undefined): LimitCheck;
  /** The password was right: clears the e-mail's count and takes this attempt back off the address. */
  succeed(email: string, ip: string | undefined): void;
  /** The password was never checked (the server was too busy): takes this attempt back off the e-mail and the address. */
  refund(email: string, ip: string | undefined): void;
}

/**
 * Password guessing limits (R7): in memory, for this process, which serves everything. Failures count against the
 * e-mail in lower case and against the client address (IPv6 per /64, see `addressBucket`); ten in a sliding 15 minutes
 * on either refuse the next attempt. A loopback address is a proxy in front of the server (or the dev proxy) that every
 * client shares, so only the e-mail counts then; behind a trusted proxy the address is the forwarded one.
 */
export function createSignInLimiter(now: () => number): SignInLimiter {
  const byEmail = new Map<string, number[]>();
  const byIp = new Map<string, number[]>();
  let swept = now();

  /** The failures still in the window; a key whose failures have all left it is dropped. */
  const recent = (map: Map<string, number[]>, key: string): number[] => {
    const since = now() - WINDOW_MS;
    const kept = (map.get(key) ?? []).filter((at) => at > since);
    if (kept.length) map.set(key, kept);
    else map.delete(key);
    return kept;
  };

  /** Keys are chosen by whoever posts, so expired ones are dropped now and then rather than kept forever. */
  const sweep = () => {
    if (now() - swept < SWEEP_MS) return;
    swept = now();
    for (const map of [byEmail, byIp]) for (const key of [...map.keys()]) recent(map, key);
  };

  /** Milliseconds until fewer than ten failures are left in the window, or 0 when that is already so. */
  const waitFor = (failures: number[]): number => {
    if (failures.length < MAX_FAILURES) return 0;
    const leaving = failures[failures.length - MAX_FAILURES] as number;
    return leaving + WINDOW_MS - now();
  };

  const counted = (ip: string | undefined) => (ip === undefined || isLoopback(ip) ? undefined : addressBucket(ip));

  /** Takes the latest failure off a key. */
  const drop = (map: Map<string, number[]>, key: string) => {
    const list = map.get(key);
    if (!list) return;
    list.pop();
    if (list.length === 0) map.delete(key);
  };

  return {
    attempt(email, rawIp) {
      sweep();
      const ip = counted(rawIp);
      const key = normalEmail(email);
      const lists = [recent(byEmail, key)];
      if (ip !== undefined) lists.push(recent(byIp, ip));
      const wait = Math.max(...lists.map(waitFor));
      if (wait > 0) return { ok: false, retryAfterS: Math.max(1, Math.ceil(wait / 1000)) };
      // Only the last ten decide when a refusal ends, so no more are kept.
      const add = (map: Map<string, number[]>, k: string, list: number[]) =>
        map.set(k, [...list, now()].slice(-MAX_FAILURES));
      add(byEmail, key, lists[0] as number[]);
      if (ip !== undefined) add(byIp, ip, lists[1] as number[]);
      return { ok: true };
    },
    succeed(email, rawIp) {
      byEmail.delete(normalEmail(email));
      const ip = counted(rawIp);
      if (ip !== undefined) drop(byIp, ip);
    },
    refund(email, rawIp) {
      drop(byEmail, normalEmail(email));
      const ip = counted(rawIp);
      if (ip !== undefined) drop(byIp, ip);
    },
  };
}
