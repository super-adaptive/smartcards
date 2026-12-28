import type { QuickSignIn } from '../seed/quickSignIn';

/** Text for an HTML body or a quoted attribute. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const STYLE =
  'body{font-family:system-ui,sans-serif;max-width:22rem;margin:4rem auto;padding:0 1rem}' +
  'label{display:block;margin:.75rem 0}input{display:block;width:100%;box-sizing:border-box;padding:.4rem;margin-top:.25rem}' +
  'button{margin-top:.5rem;padding:.4rem 1rem}[role=alert]{color:#b00020}' +
  '.quick{margin-top:2rem;border-top:1px solid #ccc}.quick form{margin:.5rem 0}' +
  '.quick button{margin:0;width:100%;text-align:left}.quick small{display:block;color:#555}';

/** A page in the style of the other sign-in pages; `body` is HTML the caller has escaped. */
function formPage(title: string, alert: string | undefined, body: string): string {
  const shown = alert === undefined ? '' : `<p role="alert">${escapeHtml(alert)}</p>`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>` +
    `<style>${STYLE}</style></head><body><h1>${title}</h1>${shown}${body}</body></html>`
  );
}

/** The sign-in page (R5): e-mail and password, and the provider's link when OIDC is on. */
export function signInPage(opts: {
  returnTo: string;
  email?: string;
  alert?: string;
  oidcLabel: string | null;
  /** Development only (`bun run dev`): one-click sign-ins for the seeded accounts. */
  quickSignIns?: readonly QuickSignIn[];
}): string {
  const returnTo = escapeHtml(opts.returnTo);
  const provider =
    opts.oidcLabel === null
      ? ''
      : `<p><a href="/auth/oidc?returnTo=${escapeHtml(encodeURIComponent(opts.returnTo))}">Sign in with ${escapeHtml(opts.oidcLabel)}</a></p>`;
  const quick =
    opts.quickSignIns === undefined || opts.quickSignIns.length === 0
      ? ''
      : `<section class="quick" aria-labelledby="quick-sign-in"><h2 id="quick-sign-in">Quick sign-in (development)</h2>` +
        opts.quickSignIns
          .map(
            (q) =>
              `<form method="post" action="/auth/password">` +
              `<input type="hidden" name="returnTo" value="${returnTo}">` +
              `<input type="hidden" name="email" value="${escapeHtml(q.email)}">` +
              `<input type="hidden" name="password" value="${escapeHtml(q.password)}">` +
              `<button type="submit">${escapeHtml(q.name)}<small>${escapeHtml(q.role)}</small></button></form>`,
          )
          .join('') +
        `</section>`;
  return formPage(
    'Sign in',
    opts.alert,
    `<form method="post" action="/auth/password">` +
      `<input type="hidden" name="returnTo" value="${returnTo}">` +
      `<label>E-mail<input type="email" name="email" autocomplete="username" required value="${escapeHtml(opts.email ?? '')}"></label>` +
      `<label>Password<input type="password" name="password" autocomplete="current-password" required></label>` +
      `<button type="submit">Sign in</button></form>${provider}${quick}`,
  );
}

/** The forced (or chosen) password change: the current password, the new one twice. */
export function changePasswordPage(opts: { returnTo: string; alert?: string }): string {
  return formPage(
    'Choose a new password',
    opts.alert,
    `<form method="post" action="/auth/change-password">` +
      `<input type="hidden" name="returnTo" value="${escapeHtml(opts.returnTo)}">` +
      `<label>Current password<input type="password" name="current" autocomplete="current-password" required></label>` +
      `<label>New password<input type="password" name="next" autocomplete="new-password" minlength="10" maxlength="200" required></label>` +
      `<label>New password again<input type="password" name="confirm" autocomplete="new-password" minlength="10" maxlength="200" required></label>` +
      `<button type="submit">Change password</button></form>`,
  );
}
