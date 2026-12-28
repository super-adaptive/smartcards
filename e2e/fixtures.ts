import { test as base } from '@playwright/test';

export * from '@playwright/test';

/**
 * The specs' `test`: Playwright's, plus closing every browser context a test opened itself with `browser.newContext()`.
 * The browser lives as long as the worker, and with one worker that is the whole run, so a context left open stays
 * open, with its page and live socket, until the end. Each test's trace recording then starts a chunk on every one of
 * them, which after a few hundred tests outlasts its 30 s setup ("trace recording" timeout) and slows everything else.
 */
export const test = base.extend<{ _closeOpenedContexts: undefined }>({
  _closeOpenedContexts: [
    async ({ browser }, use) => {
      const before = new Set(browser.contexts());
      await use(undefined);
      await Promise.all(
        browser
          .contexts()
          .filter((c) => !before.has(c))
          .map((c) => c.close()),
      );
    },
    { auto: true },
  ],
});
