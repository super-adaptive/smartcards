import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { localOnlyWarning, parseConfig, startupLine } from './config';

const OIDC_ENV: Record<string, string> = {
  SMARTCARDS_OIDC_ISSUER: 'https://login.example.com/tenant/v2.0',
  SMARTCARDS_OIDC_CLIENT_ID: 'client-id',
  SMARTCARDS_OIDC_CLIENT_SECRET: 'hunter2-secret',
};

describe('parseConfig', () => {
  test('defaults to loopback, port 4020, no OIDC and file storage', () => {
    expect(parseConfig([], {})).toEqual({
      host: '127.0.0.1',
      port: 4020,
      publicUrl: 'http://127.0.0.1:4020',
      storage: 'file:./data',
    });
  });

  test('--auth is gone, whatever its value (R11)', () => {
    const gone = '--auth is gone: sign-in is always on (OIDC turns on when SMARTCARDS_OIDC_* are set)';
    const lines = [
      ['--auth', 'none'],
      ['--auth', 'oidc'],
      ['--auth'],
      ['--auth=oidc'],
      ['--port', '5000', '--auth', 'x'],
    ];
    for (const argv of lines) expect(() => parseConfig(argv, OIDC_ENV), argv.join(' ')).toThrow(gone);
  });

  test('reads SMARTCARDS_ADMIN_PASSWORD for the bootstrapped admin', () => {
    expect(parseConfig([], {}).adminPassword).toBeUndefined();
    expect(parseConfig([], { SMARTCARDS_ADMIN_PASSWORD: 'long enough pw' }).adminPassword).toBe('long enough pw');
  });

  test('the public URL defaults to the chosen host and port', () => {
    expect(parseConfig(['--port', '5000'], {}).publicUrl).toBe('http://127.0.0.1:5000');
    expect(parseConfig(['--host', 'localhost'], {}).publicUrl).toBe('http://localhost:4020');
  });

  test('reads --card-types and SMARTCARDS_CARD_TYPES; the flag wins', () => {
    expect(parseConfig([], {}).cardTypes).toBeUndefined();
    expect(parseConfig([], { SMARTCARDS_CARD_TYPES: './envtypes' }).cardTypes).toBe('./envtypes');
    expect(parseConfig(['--card-types', './flagtypes'], { SMARTCARDS_CARD_TYPES: './envtypes' }).cardTypes).toBe(
      './flagtypes',
    );
  });

  test('reads --trusted-proxy and SMARTCARDS_TRUSTED_PROXIES; the flag wins', () => {
    expect(parseConfig([], {}).trustedProxies).toBeUndefined();
    expect(parseConfig([], { SMARTCARDS_TRUSTED_PROXIES: '10.0.0.0/8, fd00::/8' }).trustedProxies).toHaveLength(2);
    const flag = parseConfig(['--trusted-proxy', '127.0.0.1'], { SMARTCARDS_TRUSTED_PROXIES: '10.0.0.0/8' });
    expect(flag.trustedProxies).toEqual([{ bytes: [127, 0, 0, 1], prefix: 32 }]);
    expect(() => parseConfig(['--trusted-proxy', 'proxy.local'], {})).toThrow(/trusted-proxy.*proxy\.local/);
  });

  test('reads SMARTCARDS_PASSWORD_CONCURRENCY', () => {
    expect(parseConfig([], {}).passwordConcurrency).toBeUndefined();
    expect(parseConfig([], { SMARTCARDS_PASSWORD_CONCURRENCY: '3' }).passwordConcurrency).toBe(3);
    for (const bad of ['0', '2.5', 'many']) {
      expect(() => parseConfig([], { SMARTCARDS_PASSWORD_CONCURRENCY: bad })).toThrow(/PASSWORD_CONCURRENCY/);
    }
  });

  test('reads the tracker API URLs: GitHub and Linear, http(s) only', () => {
    expect(parseConfig([], {}).linearApiUrl).toBeUndefined();
    const env = {
      SMARTCARDS_GITHUB_API_URL: 'http://127.0.0.1:4038',
      SMARTCARDS_LINEAR_API_URL: 'http://127.0.0.1:4039/graphql',
    };
    expect(parseConfig([], env)).toMatchObject({
      githubApiUrl: 'http://127.0.0.1:4038',
      linearApiUrl: 'http://127.0.0.1:4039/graphql',
    });
    expect(() => parseConfig([], { SMARTCARDS_LINEAR_API_URL: 'file:///etc/passwd' })).toThrow(
      /SMARTCARDS_LINEAR_API_URL must be an http\(s\) URL/,
    );
    expect(() => parseConfig([], { SMARTCARDS_GITHUB_API_URL: 'nope' })).toThrow(/GITHUB_API_URL/);
  });

  test('uses the existing storage selection', () => {
    expect(parseConfig(['--data', './x'], {}).storage).toBe('file:./x');
    expect(parseConfig([], { SMARTCARDS_STORAGE: 'sqlite:./b.db' }).storage).toBe('sqlite:./b.db');
  });

  test('refuses a non-loopback host without an https public URL', () => {
    for (const host of ['0.0.0.0', '192.168.1.5', '::']) {
      expect(() => parseConfig(['--host', host], {})).toThrow(/--public-url/);
      expect(() => parseConfig(['--host', host, '--public-url', 'http://board.example.com'], {})).toThrow(/https/);
      expect(parseConfig(['--host', host, '--public-url', 'https://board.example.com'], {}).host).toBe(host);
    }
  });

  test('loopback hosts need no public URL', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1']) {
      expect(parseConfig(['--host', host], {}).host).toBe(host);
    }
  });

  test('reads the OIDC settings from the environment and the admin from a flag', () => {
    const config = parseConfig(
      ['--host', '0.0.0.0', '--public-url', 'https://board.example.com', '--admin', 'a@example.com'],
      OIDC_ENV,
    );
    expect(config).toMatchObject({
      host: '0.0.0.0',
      publicUrl: 'https://board.example.com',
      admin: 'a@example.com',
      oidc: { issuer: OIDC_ENV.SMARTCARDS_OIDC_ISSUER, clientId: 'client-id', clientSecret: 'hunter2-secret' },
    });
  });

  test('reads the admin from SMARTCARDS_ADMIN too; the flag wins', () => {
    const args: string[] = [];
    const env = { ...OIDC_ENV, SMARTCARDS_ADMIN: 'env@example.com' };
    expect(parseConfig(args, env).admin).toBe('env@example.com');
    expect(parseConfig([...args, '--admin', 'flag@example.com'], env).admin).toBe('flag@example.com');
    expect(parseConfig(args, OIDC_ENV).admin).toBeUndefined();
  });

  test('OIDC is off without its variables', () => {
    expect(parseConfig([], {}).oidc).toBeUndefined();
  });

  test('some but not all OIDC variables name each missing one and never a value', () => {
    for (const name of Object.keys(OIDC_ENV)) {
      const env = { ...OIDC_ENV };
      delete env[name];
      let message = '';
      try {
        parseConfig([], env);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain(name);
      expect(message).not.toContain('hunter2-secret');
      // One variable alone is refused too.
      expect(() => parseConfig([], { [name]: OIDC_ENV[name] })).toThrow(/OIDC sign-in needs/);
    }
  });

  test('accepts only single-tenant issuers', () => {
    const tenants = [
      'https://login.microsoftonline.com/common/v2.0',
      'https://login.microsoftonline.com/COMMON/v2.0',
      'https://login.microsoftonline.com/common',
      'https://login.microsoftonline.com/common/',
      'https://login.microsoftonline.com/organizations/v2.0/x',
      'https://login.microsoftonline.com/Consumers/v2.0',
      'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
      'https://login.microsoftonline.com/9188040D-6C67-4C5B-B112-36A304B66DAD/v2.0',
      'https://login.microsoftonline.com/x/common/v2.0',
    ];
    for (const issuer of tenants) {
      const env = { ...OIDC_ENV, SMARTCARDS_OIDC_ISSUER: issuer };
      expect(() => parseConfig([], env), issuer).toThrow(/single-tenant/);
    }
  });

  test('the issuer must be an https URL, or http on loopback', () => {
    const withIssuer = (issuer: string) => ({ ...OIDC_ENV, SMARTCARDS_OIDC_ISSUER: issuer });
    expect(() => parseConfig([], withIssuer('not a url'))).toThrow(/ISSUER/);
    expect(() => parseConfig([], withIssuer('http://login.example.com/t/v2.0'))).toThrow(/https/);
    expect(parseConfig([], withIssuer('http://127.0.0.1:9000/t')).oidc?.issuer).toBe('http://127.0.0.1:9000/t');
    expect(parseConfig([], withIssuer('http://localhost:9000/t')).oidc?.issuer).toBe('http://localhost:9000/t');
  });

  test('a public URL on a non-loopback host needs https', () => {
    expect(parseConfig(['--public-url', 'https://board.example.com'], {}).publicUrl).toBe('https://board.example.com');
    expect(() => parseConfig(['--public-url', 'http://board.example.com'], OIDC_ENV)).toThrow(/https/);
    expect(parseConfig(['--public-url', 'http://localhost:5173'], {}).publicUrl).toBe('http://localhost:5173');
    expect(parseConfig(['--public-url', 'https://board.example.com'], OIDC_ENV).publicUrl).toBe(
      'https://board.example.com',
    );
  });

  test('requires a public URL on a non-loopback host, with OIDC too', () => {
    expect(() => parseConfig(['--host', '0.0.0.0'], OIDC_ENV)).toThrow(/--public-url/);
  });

  test('validates the public URL', () => {
    expect(() => parseConfig(['--public-url', 'not a url'], {})).toThrow(/--public-url/);
    expect(() => parseConfig(['--public-url', 'ftp://board.example.com'], {})).toThrow(/--public-url/);
    expect(() => parseConfig(['--public-url', 'http://localhost/app'], {})).toThrow(/--public-url/);
    expect(parseConfig(['--public-url', 'http://localhost:80/'], {}).publicUrl).toBe('http://localhost');
  });

  test('rejects a bad port, port 0 included', () => {
    expect(() => parseConfig(['--port', 'x'], {})).toThrow(/--port/);
    expect(() => parseConfig(['--port', '0'], {})).toThrow(/--port/);
  });

  test('every flag the server has still works', () => {
    const config = parseConfig(
      [
        '--port',
        '5000',
        '--host',
        '0.0.0.0',
        '--public-url',
        'https://board.example.com',
        '--storage',
        'sqlite:./b.db',
        '--admin',
        'a@example.com',
      ],
      OIDC_ENV,
    );
    expect(config).toMatchObject({ port: 5000, host: '0.0.0.0', storage: 'sqlite:./b.db' });
    expect(config.oidc?.clientId).toBe('client-id');
    expect(parseConfig(['--data', './x'], {}).storage).toBe('file:./x');
  });

  describe('refuses a command line it cannot be sure of, rather than leaving a setting out', () => {
    test.each([
      ['--authh', ['--authh', 'oidc']],
      ['-auth', ['-auth', 'oidc']],
      ['--adminn', ['--adminn', 'a@example.com']],
      ['--help', ['--help']],
    ])('an unknown flag: %s', (name, argv) => {
      expect(() => parseConfig(argv, OIDC_ENV)).toThrow(`unknown flag ${name}`);
    });

    test.each([
      ['--public-url', '--public-url=https://board.example.com'],
      ['--public-url', '--public-url='],
      ['--port', '--port=5000'],
    ])('the = form: %s', (name, arg) => {
      expect(() => parseConfig([arg], OIDC_ENV)).toThrow(`write ${name} and its value with a space`);
    });

    test('never repeats what came after the =', () => {
      expect(() => parseConfig(['--client-secret=hunter2-secret'], {})).toThrow(/^(?!.*hunter2-secret)/);
    });

    test.each([
      ['at the end', ['--admin']],
      ['followed by a flag', ['--admin', '--host', 'localhost']],
      ['empty', ['--admin', '']],
    ])('a flag without a value: %s', (_, argv) => {
      expect(() => parseConfig(argv, {})).toThrow('--admin needs a value');
    });

    test('a value without a flag', () => {
      expect(() => parseConfig(['oidc'], {})).toThrow(/unexpected argument/);
      expect(() => parseConfig(['--port', '5000', 'oidc'], {})).toThrow(/unexpected argument/);
    });

    test('a flag given twice', () => {
      expect(() => parseConfig(['--admin', 'a@example.com', '--admin', 'b@example.com'], {})).toThrow(
        '--admin is given twice',
      );
    });

    test('the server itself ends with the message and no stack', () => {
      const run = spawnSync('bun', ['src/server/main.ts', '--port=5000'], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stderr.trim()).toBe('write --port and its value with a space, not --port=…');
    });
  });

  test('a network bind with a public URL elsewhere needs https, so cookies are Secure', () => {
    expect(() => parseConfig(['--host', '0.0.0.0', '--public-url', 'http://board.example.com'], OIDC_ENV)).toThrow(
      /https/,
    );
    // On loopback a proxy or a developer may use http.
    expect(parseConfig(['--public-url', 'http://localhost:5173'], OIDC_ENV).publicUrl).toBe('http://localhost:5173');
  });

  test('a network bind with a loopback public URL is allowed (a container on this machine) and warned about', () => {
    for (const url of ['http://127.0.0.1:4020', 'http://localhost:4020', 'http://[::1]:4020']) {
      const config = parseConfig(['--host', '0.0.0.0', '--public-url', url], {});
      expect(config).toMatchObject({ host: '0.0.0.0', publicUrl: url });
      expect(localOnlyWarning(config)).toMatch(/only this machine/);
    }
    expect(localOnlyWarning(parseConfig([], {}))).toBeUndefined();
    expect(
      localOnlyWarning(parseConfig(['--host', '0.0.0.0', '--public-url', 'https://board.example.com'], {})),
    ).toBeUndefined();
  });

  test('host, port and public URL can come from the environment; a flag wins', () => {
    const env = {
      SMARTCARDS_LISTEN_HOST: '0.0.0.0',
      SMARTCARDS_LISTEN_PORT: '8080',
      SMARTCARDS_PUBLIC_URL: 'https://board.example.com/',
    };
    expect(parseConfig([], env)).toMatchObject({ host: '0.0.0.0', port: 8080, publicUrl: 'https://board.example.com' });
    expect(parseConfig(['--port', '5000', '--public-url', 'https://other.example.com'], env)).toMatchObject({
      port: 5000,
      publicUrl: 'https://other.example.com',
    });
    // An empty variable (a blank line in an env file) is the same as none.
    expect(
      parseConfig([], {
        SMARTCARDS_LISTEN_HOST: '',
        SMARTCARDS_LISTEN_PORT: '',
        SMARTCARDS_PUBLIC_URL: '',
      }),
    ).toMatchObject({ host: '127.0.0.1', port: 4020 });
    expect(() => parseConfig([], { SMARTCARDS_LISTEN_PORT: 'x' })).toThrow(/SMARTCARDS_LISTEN_PORT/);
    expect(() => parseConfig([], { SMARTCARDS_LISTEN_HOST: '0.0.0.0' })).toThrow(/SMARTCARDS_PUBLIC_URL/);
  });

  test('an IPv6 host may come with or without brackets', () => {
    for (const host of ['::1', '[::1]']) {
      expect(parseConfig(['--host', host], {})).toMatchObject({ host: '::1', publicUrl: 'http://[::1]:4020' });
    }
  });

  test('the startup line says how to sign in', () => {
    expect(startupLine(parseConfig([], {}), true)).toBe('Smartcards on http://127.0.0.1:4020 (sign-in: password)');
    expect(startupLine(parseConfig([], OIDC_ENV), false)).toBe(
      'Smartcards on http://127.0.0.1:4020 (sign-in: password + OIDC login.example.com, API only, no dist/)',
    );
  });

  test('dev quick sign-in is on only with SMARTCARDS_DEV_QUICK_SIGN_IN=1 on loopback', () => {
    const on = { SMARTCARDS_DEV_QUICK_SIGN_IN: '1' };
    expect(parseConfig([], {}).devQuickSignIn).toBeUndefined();
    expect(parseConfig([], on).devQuickSignIn).toBe(true);
    expect(startupLine(parseConfig([], on), true)).toBe(
      'Smartcards on http://127.0.0.1:4020 (sign-in: password, dev quick sign-in)',
    );
    expect(() => parseConfig([], { SMARTCARDS_DEV_QUICK_SIGN_IN: 'yes' })).toThrow('must be 1 or unset');
    expect(() => parseConfig(['--host', '0.0.0.0', '--public-url', 'https://board.example.com'], on)).toThrow(
      'loopback host and public URL only',
    );
    expect(() => parseConfig(['--public-url', 'https://board.example.com'], on)).toThrow(
      'loopback host and public URL only',
    );
  });
});
