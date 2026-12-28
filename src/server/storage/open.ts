import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { StorageBackend } from './backend';
import { FileBackend } from './file';
import { PostgresBackend } from './postgres';
import { SqliteBackend } from './sqlite';
import { SUPABASE_ROOT_CA } from './supabase-ca';

export { storageUrl } from './url';

/** The path after `scheme`; an empty one would mean the current directory or a throwaway in-memory database. */
function pathOf(url: string, scheme: string): string {
  const path = url.slice(scheme.length);
  if (!path) throw new Error(`${scheme} needs a path (for example ${scheme}./data)`);
  return path;
}

/**
 * Supabase is Postgres over verified TLS, on a connection that can hold the session lock. Bun verifies only when the URL
 * says verify-full (`tls: { ca }` alone accepts any certificate), and then needs the CA, which no trust store holds.
 */
function supabaseBackend(url: string): StorageBackend {
  if (/@[^@/?]*:6543([/?]|$)/.test(url)) {
    throw new Error(
      'supabase:// port 6543 is the transaction pooler, which breaks the single-writer lock; ' +
        'use the direct or session-mode connection (port 5432)',
    );
  }
  const rest = url.replace(/^supabase:/, 'postgres:').replace(/([?&])sslmode=[^&]*(&|$)/, (_, before, after) => {
    return after ? before : '';
  });
  const postgresUrl = `${rest}${rest.includes('?') ? '&' : '?'}sslmode=verify-full`;
  return new PostgresBackend({ url: postgresUrl, tls: { ca: SUPABASE_ROOT_CA } });
}

/** Opens the backend a storage URL names. Errors name only the scheme: the rest of a URL may hold a password. */
export function backendFromUrl(url: string): StorageBackend {
  const slashes = /^(file|sqlite):\/\//.exec(url);
  if (slashes) {
    const scheme = slashes[1];
    throw new Error(`${scheme}:// is not a storage URL; write ${scheme}:./path or ${scheme}:/absolute/path`);
  }
  if (url.startsWith('file:')) return new FileBackend(resolve(pathOf(url, 'file:')));
  if (url.startsWith('sqlite:')) return new SqliteBackend(pathOf(url, 'sqlite:'));
  if (/^postgres(ql)?:\/\//.test(url)) {
    // The driver reads the URL's own parameters; TLS is also switched on here so a stricter sslmode is never silently dropped.
    return new PostgresBackend({ url, tls: /[?&]sslmode=(require|verify-ca|verify-full)(&|$)/.test(url) });
  }
  if (url.startsWith('supabase://')) return supabaseBackend(url);
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(url)?.[0] ?? '';
  // A bare path (no scheme, or a Windows-style drive) is most likely a data directory typed without `file:`.
  if (!scheme || /^[a-z]:[\\/]/i.test(url)) throw new Error(`"${url}" is not a storage URL; did you mean file:${url}?`);
  throw new Error(`unknown storage "${scheme}" (use file:, sqlite:, postgres:// or supabase://)`);
}

/** True for a `file:` or `sqlite:` URL whose path does not exist yet: opening it would create an empty storage. */
export function isMissingLocalStorage(url: string): boolean {
  const m = /^(file|sqlite):(.+)$/.exec(url);
  return m !== null && !existsSync(resolve(m[2]!));
}
