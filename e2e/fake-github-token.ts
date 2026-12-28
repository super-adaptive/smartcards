/** The only token e2e/fake-github.ts accepts; specs save it as a board's tracker secret. */
export const FAKE_GITHUB_TOKEN = 'e2e-fake-github-token';

/** Where e2e/fake-github.ts listens (playwright.config.ts starts it there). */
export const FAKE_GITHUB_PORT = 4038 + Number(process.env.E2E_PORT_OFFSET ?? 0);
