import { afterEach, describe, expect, test, vi } from 'vitest';
import { createGate, GateBusy } from './gate';

/** A task that runs until its release is called. */
function held() {
  let release = () => {};
  const done = new Promise<void>((r) => {
    release = r;
  });
  return { task: () => done, release };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the gate', () => {
  test('concurrent tasks never exceed the cap, and every one runs', async () => {
    const gate = createGate({ cap: 3, queue: 100, timeoutMs: 10_000 });
    let running = 0;
    let peak = 0;
    const task = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, Math.random() * 5));
      running--;
      return 'done';
    };
    const results = await Promise.all(Array.from({ length: 40 }, () => gate.run(task)));
    expect(results.every((r) => r === 'done')).toBe(true);
    expect(peak).toBe(3);
    expect(gate.active).toBe(0);
  });

  test('past the cap a task waits, and starts when a slot frees', async () => {
    const gate = createGate({ cap: 1, queue: 1, timeoutMs: 10_000 });
    const first = held();
    const a = gate.run(first.task);
    let started = false;
    const b = gate.run(async () => {
      started = true;
    });
    await Promise.resolve();
    expect(started).toBe(false);
    expect(gate.waiting).toBe(1);
    first.release();
    await Promise.all([a, b]);
    expect(started).toBe(true);
  });

  test('a full queue refuses at once with a Retry-After', async () => {
    const gate = createGate({ cap: 1, queue: 1, timeoutMs: 4_500 });
    const first = held();
    const a = gate.run(first.task);
    const b = gate.run(async () => 'b');
    const refused = await gate.run(async () => 'c').catch((e) => e);
    expect(refused).toBeInstanceOf(GateBusy);
    expect((refused as GateBusy).retryAfterS).toBe(5);
    first.release();
    expect(await b).toBe('b');
    await a;
  });

  test('a wait past the timeout is refused and leaves the queue', async () => {
    vi.useFakeTimers();
    const gate = createGate({ cap: 1, queue: 5, timeoutMs: 1_000 });
    const first = held();
    const a = gate.run(first.task);
    const b = gate.run(async () => 'b').catch((e) => e);
    vi.advanceTimersByTime(1_000);
    expect(await b).toBeInstanceOf(GateBusy);
    expect(gate.waiting).toBe(0);
    first.release();
    await a;
    expect(gate.active).toBe(0);
  });

  test('a failing task frees its slot', async () => {
    const gate = createGate({ cap: 1, queue: 0, timeoutMs: 1_000 });
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await gate.run(async () => 'next')).toBe('next');
  });
});
