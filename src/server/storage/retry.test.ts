import { describe, expect, test, vi } from 'vitest';
import { openWithRetry } from './retry';

const retryable = (e: unknown) => (e as Error).message === 'unreachable';

describe('openWithRetry', () => {
  test('retries retryable errors with 1, 2, 4, … seconds, capped at 30', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sleeps: number[] = [];
    let calls = 0;
    const result = await openWithRetry(
      async () => {
        if (++calls <= 8) throw new Error('unreachable');
        return 'open';
      },
      { isRetryable: retryable, sleep: async (ms) => void sleeps.push(ms) },
    );
    expect(result).toBe('open');
    expect(sleeps).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    vi.restoreAllMocks();
  });

  test('rethrows a non-retryable error at once, such as a refused lock', async () => {
    const sleep = vi.fn(async () => {});
    const open = vi.fn(async () => {
      throw new Error('storage is in use by another process');
    });
    await expect(openWithRetry(open, { isRetryable: retryable, sleep })).rejects.toThrow('in use by another process');
    expect(open).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('logs each attempt with the error message and the wait', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    await openWithRetry(
      async () => {
        if (++calls === 1) throw new Error('unreachable');
      },
      { isRetryable: retryable, sleep: async () => {} },
    );
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).toMatch(/unreachable.*retrying in 1s/);
    vi.restoreAllMocks();
  });
});
