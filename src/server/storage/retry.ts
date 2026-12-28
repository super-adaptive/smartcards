const FIRST_WAIT_MS = 1000;
const MAX_WAIT_MS = 30_000;

/**
 * Opens something that may not be reachable yet (a database during an outage or restart). Retryable errors wait
 * 1 s, doubling to a 30 s ceiling, and are logged each time; any other error is thrown at once. The log line carries
 * the error's message only, so `open` must throw errors that are safe to print (no URL, no password).
 */
export async function openWithRetry<T>(
  open: () => Promise<T>,
  {
    isRetryable,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: { isRetryable: (e: unknown) => boolean; sleep?: (ms: number) => Promise<void> } = { isRetryable: () => false },
): Promise<T> {
  for (let wait = FIRST_WAIT_MS; ; wait = Math.min(wait * 2, MAX_WAIT_MS)) {
    try {
      return await open();
    } catch (e) {
      if (!isRetryable(e)) throw e;
      console.error(`Storage not reachable (${(e as Error).message}); retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}
