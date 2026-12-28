import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { FileBackend } from './file';
import { backendFromUrl, isMissingLocalStorage, storageUrl } from './open';
import { PostgresBackend } from './postgres';
import { SqliteBackend } from './sqlite';
import { SUPABASE_ROOT_CA } from './supabase-ca';

describe('backendFromUrl', () => {
  test('file: gives a FileBackend', () => {
    expect(backendFromUrl('file:./x')).toBeInstanceOf(FileBackend);
  });

  test('sqlite: gives a SqliteBackend', () => {
    expect(backendFromUrl('sqlite:./x.db')).toBeInstanceOf(SqliteBackend);
  });

  test('postgres:// and postgresql:// give a PostgresBackend', () => {
    expect(backendFromUrl('postgres://u:p@localhost/db')).toBeInstanceOf(PostgresBackend);
    expect(backendFromUrl('postgresql://u:p@localhost/db?sslmode=require')).toBeInstanceOf(PostgresBackend);
  });

  test('supabase:// always verifies the server against the pinned CA, whatever the URL says', () => {
    for (const url of [
      'supabase://u:p@host:5432/db',
      'supabase://u:p@host/db',
      'supabase://u:p@host/db?sslmode=disable',
      'supabase://u:p@host/db?sslmode=require&application_name=x',
    ]) {
      const backend = backendFromUrl(url) as unknown as { tls: { ca: string }; url: string };
      expect(backend).toBeInstanceOf(PostgresBackend);
      expect(backend.tls.ca).toBe(SUPABASE_ROOT_CA);
      expect(backend.url).toMatch(/^postgres:\/\/u:p@host/);
      // Bun verifies only when the URL says verify-full: `tls: { ca }` alone accepts any certificate.
      expect(backend.url.match(/sslmode=[a-z-]+/g)).toEqual(['sslmode=verify-full']);
    }
  });

  test('supabase:// keeps the other URL parameters', () => {
    const backend = backendFromUrl('supabase://u:p@host/db?sslmode=require&application_name=x') as unknown as {
      url: string;
    };
    expect(backend.url).toContain('application_name=x');
  });

  test('supabase:// on port 6543 is refused: transaction pooling breaks the single-writer lock', () => {
    for (const url of ['supabase://u:hunter2@host:6543/db', 'supabase://u:hunter2@host:6543']) {
      const refuse = () => backendFromUrl(url);
      expect(refuse).toThrow(/transaction pool.*single-writer lock.*direct or session-mode/);
      expect(refuse).not.toThrow('hunter2');
    }
  });

  test('a supabase:// password that merely contains :6543 is not mistaken for the port', () => {
    expect(backendFromUrl('supabase://u:a:6543@host:5432/db')).toBeInstanceOf(PostgresBackend);
  });

  test('file: and sqlite: without a path are refused', () => {
    expect(() => backendFromUrl('file:')).toThrow('file: needs a path');
    expect(() => backendFromUrl('sqlite:')).toThrow('sqlite: needs a path');
  });

  test('a bare path suggests file:, and file:// and sqlite:// show the right form', () => {
    expect(() => backendFromUrl('./x')).toThrow('did you mean file:./x?');
    expect(() => backendFromUrl('sqlite://./y.db')).toThrow('sqlite:./path or sqlite:/absolute/path');
    expect(() => backendFromUrl('file:///tmp/x')).toThrow('file:./path or file:/absolute/path');
  });

  test('a local storage that does not exist is reported as missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sab-open-'));
    expect(isMissingLocalStorage(`file:${dir}`)).toBe(false);
    expect(isMissingLocalStorage(`file:${dir}/nope`)).toBe(true);
    expect(isMissingLocalStorage(`sqlite:${dir}/nope.db`)).toBe(true);
    expect(isMissingLocalStorage('postgres://u:p@h/db')).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });

  test('an unknown scheme is refused, naming only the scheme so a password cannot leak', () => {
    expect(() => backendFromUrl('mysql://user:hunter2@host/db')).toThrow(
      'unknown storage "mysql:" (use file:, sqlite:, postgres:// or supabase://)',
    );
  });
});

describe('storageUrl', () => {
  test('--storage wins over the environment and --data', () => {
    const env = { SMARTCARDS_STORAGE: 'sqlite:./env.db' };
    expect(storageUrl({ storage: 'file:./a', data: './y', env })).toBe('file:./a');
  });

  test('the environment wins over --data', () => {
    expect(storageUrl({ data: './y', env: { SMARTCARDS_STORAGE: 'sqlite:./env.db' } })).toBe('sqlite:./env.db');
  });

  test('a variable from before the rename is refused by its new name, never showing its value', () => {
    const env = { SUPER_ADAPTIVE_STORAGE: 'postgres://u:hunter2@h/db', SUPER_ADAPTIVE_ADMIN: 'a@example.com' };
    const refused = () => storageUrl({ storage: 'file:./a', env });
    expect(refused).toThrow('SUPER_ADAPTIVE_STORAGE is now SMARTCARDS_STORAGE');
    expect(refused).toThrow('SUPER_ADAPTIVE_ADMIN is now SMARTCARDS_ADMIN');
    expect(refused).not.toThrow(/hunter2/);
  });

  test('variables Kubernetes sets beside a Service with the old name are let through', () => {
    const env = {
      SUPER_ADAPTIVE_PORT: 'tcp://10.0.0.1:4020',
      SUPER_ADAPTIVE_PORT_4020_TCP: 'tcp://10.0.0.1:4020',
      SUPER_ADAPTIVE_SERVICE_HOST: '10.0.0.1',
    };
    expect(storageUrl({ env })).toBe('file:./data');
  });

  test('--data gives a file: URL', () => {
    expect(storageUrl({ data: './y', env: {} })).toBe('file:./y');
  });

  test('nothing gives file:./data', () => {
    expect(storageUrl({ env: {} })).toBe('file:./data');
  });
});
