import { describe, expect, test } from 'bun:test';
import { GateBusy } from './gate';
import {
  createSignInLimiter,
  defaultPasswordConcurrency,
  hashPassword,
  passwordGate,
  setPasswordConcurrency,
  verifyPassword,
} from './passwords';

const MIN_MS = 60 * 1000;

describe('password hashes', () => {
  test('a hash is argon2id and verifies only the right password', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('correct horse batterz', hash)).toBe(false);
  });

  test('no hash is a wrong password, and still costs a verification', async () => {
    const hash = await hashPassword('correct horse battery');
    const timed = async (fn: () => Promise<unknown>) => {
      const start = performance.now();
      await fn();
      return performance.now() - start;
    };
    expect(await verifyPassword('correct horse battery', undefined)).toBe(false);
    const real = await timed(() => verifyPassword('wrong password!', hash));
    const dummy = await timed(() => verifyPassword('wrong password!', undefined));
    // Same order of cost: the dummy runs argon2 too, rather than answering at once.
    expect(dummy).toBeGreaterThan(real / 4);
  });

  test('a stored value that is not a hash is a wrong password, not an error', async () => {
    expect(await verifyPassword('anything at all', 'not-a-hash')).toBe(false);
  });
});

describe('the password gate', () => {
  test('concurrent verifications never exceed the cap; the rest wait their turn', async () => {
    setPasswordConcurrency(2);
    try {
      const hash = await hashPassword('correct horse battery');
      const gate = passwordGate();
      let peak = 0;
      const watch = setInterval(() => {
        peak = Math.max(peak, gate.active);
      }, 1);
      const checks = Array.from({ length: 8 }, (_, i) => verifyPassword(`guess ${i}`, hash));
      expect(gate.active).toBe(2);
      expect(gate.waiting).toBe(6);
      expect(await Promise.all(checks)).toEqual(Array(8).fill(false));
      clearInterval(watch);
      expect(peak).toBeLessThanOrEqual(2);
      expect(gate.active).toBe(0);
    } finally {
      setPasswordConcurrency(defaultPasswordConcurrency());
    }
  });

  test('a full queue refuses a verification with GateBusy', async () => {
    setPasswordConcurrency(1);
    try {
      let release = () => {};
      const holding = passwordGate().run(() => new Promise<void>((r) => (release = r)));
      const queued = Array.from({ length: 16 }, () => verifyPassword('x', undefined));
      expect(await verifyPassword('x', undefined).catch((e) => e)).toBeInstanceOf(GateBusy);
      release();
      await holding;
      await Promise.all(queued);
    } finally {
      setPasswordConcurrency(defaultPasswordConcurrency());
    }
  });
});

describe('the sign-in limiter', () => {
  const make = () => {
    let t = Date.parse('2026-11-10T08:00:00Z');
    const limiter = createSignInLimiter(() => t);
    return { limiter, advance: (ms: number) => (t += ms) };
  };

  test('ten attempts in 15 minutes are let through, the eleventh is refused', () => {
    const { limiter, advance } = make();
    for (let i = 0; i < 10; i++) {
      expect(limiter.attempt('ada@example.test', '10.0.0.1')).toEqual({ ok: true });
      advance(MIN_MS);
    }
    const refused = limiter.attempt('Ada@Example.test', '10.0.0.2');
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    // The first attempt, ten minutes ago, leaves the window in five.
    expect(refused.retryAfterS).toBe(5 * 60);
  });

  test('an attempt counts at once, before its password is known', () => {
    const { limiter } = make();
    const results = Array.from({ length: 20 }, () => limiter.attempt('ada@example.test', '10.0.0.1'));
    expect(results.filter((r) => r.ok)).toHaveLength(10);
  });

  test('ten attempts from one address refuse another e-mail from it too', () => {
    const { limiter } = make();
    for (let i = 0; i < 10; i++) limiter.attempt(`user${i}@example.test`, '10.0.0.1');
    expect(limiter.attempt('someone@example.test', '10.0.0.1').ok).toBe(false);
    expect(limiter.attempt('someone@example.test', '10.0.0.2')).toEqual({ ok: true });
  });

  test.each(['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1'])(
    'a loopback peer (%s, a proxy) counts only by e-mail',
    (ip) => {
      const { limiter } = make();
      for (let i = 0; i < 10; i++) limiter.attempt(`user${i}@example.test`, ip);
      expect(limiter.attempt('someone@example.test', ip)).toEqual({ ok: true });
      for (let i = 0; i < 9; i++) limiter.attempt('someone@example.test', ip);
      expect(limiter.attempt('someone@example.test', ip).ok).toBe(false);
    },
  );

  test('two IPv6 addresses in one /64 share a count; another /64 does not', () => {
    const { limiter } = make();
    for (let i = 0; i < 10; i++) limiter.attempt(`user${i}@example.test`, `2001:db8:1:2::${i + 1}`);
    expect(limiter.attempt('someone@example.test', '2001:db8:1:2:abcd::9').ok).toBe(false);
    expect(limiter.attempt('someone@example.test', '2001:db8:1:3::1')).toEqual({ ok: true });
  });

  test('an IPv4-mapped address counts with its IPv4 form', () => {
    const { limiter } = make();
    for (let i = 0; i < 10; i++) limiter.attempt(`user${i}@example.test`, '::ffff:10.0.0.1');
    expect(limiter.attempt('someone@example.test', '10.0.0.1').ok).toBe(false);
  });

  test('a refund takes the attempt back off the e-mail and the address', () => {
    const { limiter } = make();
    for (let i = 0; i < 10; i++) limiter.attempt('ada@example.test', '10.0.0.1');
    limiter.refund('ada@example.test', '10.0.0.1');
    expect(limiter.attempt('ada@example.test', '10.0.0.1')).toEqual({ ok: true });
    expect(limiter.attempt('ada@example.test', '10.0.0.1').ok).toBe(false);
  });

  test('a success clears the e-mail, and takes only its own attempt off the address', () => {
    const { limiter } = make();
    for (let i = 0; i < 9; i++) limiter.attempt('ada@example.test', '10.0.0.1');
    expect(limiter.attempt('ada@example.test', '10.0.0.1')).toEqual({ ok: true });
    limiter.succeed('ADA@example.test', '10.0.0.1');
    // The address is back at nine: one more attempt, then refused.
    expect(limiter.attempt('grace@example.test', '10.0.0.1')).toEqual({ ok: true });
    expect(limiter.attempt('ada@example.test', '10.0.0.2')).toEqual({ ok: true });
    expect(limiter.attempt('ada@example.test', '10.0.0.1').ok).toBe(false);
  });

  test('the window slides: attempts older than 15 minutes stop counting', () => {
    const { limiter, advance } = make();
    for (let i = 0; i < 10; i++) limiter.attempt('ada@example.test', '10.0.0.1');
    expect(limiter.attempt('ada@example.test', '10.0.0.1')).toEqual({ ok: false, retryAfterS: 15 * 60 });
    advance(15 * MIN_MS);
    expect(limiter.attempt('ada@example.test', '10.0.0.1')).toEqual({ ok: true });
  });

  test('the wait is until enough attempts have left the window', () => {
    const { limiter, advance } = make();
    limiter.attempt('ada@example.test', undefined);
    advance(10 * MIN_MS);
    for (let i = 0; i < 9; i++) limiter.attempt('ada@example.test', undefined);
    // The oldest leaves the window in 5 minutes, which takes the count below ten.
    expect(limiter.attempt('ada@example.test', undefined)).toEqual({ ok: false, retryAfterS: 5 * 60 });
  });
});
