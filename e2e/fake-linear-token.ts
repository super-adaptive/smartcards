/** The only API key e2e/fake-linear.ts accepts; specs save it as a board's tracker secret. */
export const FAKE_LINEAR_KEY = 'lin_api_e2e_fake_linear_key';

/** Where e2e/fake-linear.ts listens (playwright.config.ts starts it there). */
export const FAKE_LINEAR_PORT = 4039 + Number(process.env.E2E_PORT_OFFSET ?? 0);
