import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { OidcConfig } from '../config';

/** The next sign-in: `claims` go over the ID token's own, `forged` signs it with a key the provider does not publish. */
export interface FakeSignIn {
  claims: Record<string, unknown>;
  forged?: boolean;
}

/** A failing endpoint: an error status, a JSON error body, or a dropped connection. */
export interface Outage {
  at: 'token' | 'jwks';
  how: 'status' | 'body' | 'socket';
}

export interface FakeProvider {
  oidc: OidcConfig;
  next: FakeSignIn;
  outage: Outage | null;
  close(): Promise<void>;
}

interface Grant {
  challenge: string;
  nonce: string | null;
  redirectUri: string;
  signIn: FakeSignIn;
}

/** A test helper, never imported by the server: an in-process OIDC issuer on a loopback port, signing with `jose`. */
export async function startFakeProvider(): Promise<FakeProvider> {
  const keys = await generateKeyPair('RS256');
  const otherKeys = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const grants = new Map<string, Grant>();
  const clientId = 'fake-client';
  const clientSecret = randomBytes(16).toString('hex');
  let issuer = '';

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  function authorize(url: URL, res: ServerResponse) {
    const q = url.searchParams;
    const code = randomBytes(16).toString('hex');
    grants.set(code, {
      challenge: q.get('code_challenge') ?? '',
      nonce: q.get('nonce'),
      redirectUri: q.get('redirect_uri') ?? '',
      signIn: provider.next,
    });
    const back = new URL(q.get('redirect_uri') ?? '');
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state') ?? '');
    res.writeHead(302, { location: back.href });
    res.end();
  }

  async function token(req: IncomingMessage, res: ServerResponse) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    const grant = grants.get(form.get('code') ?? '');
    grants.delete(form.get('code') ?? '');
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (
      !grant ||
      grant.challenge !== challenge ||
      grant.redirectUri !== form.get('redirect_uri') ||
      form.get('client_secret') !== clientSecret
    ) {
      json(res, 400, { error: 'invalid_grant' });
      return;
    }
    const at = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({
      iss: issuer,
      aud: clientId,
      iat: at,
      exp: at + 3600,
      nonce: grant.nonce,
      ...grant.signIn.claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .sign(grant.signIn.forged ? otherKeys.privateKey : keys.privateKey);
    json(res, 200, { access_token: 'fake-access', token_type: 'bearer', expires_in: 3600, id_token: idToken });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    if (provider.outage && url.pathname === `/${provider.outage.at}`) {
      if (provider.outage.how === 'socket') {
        req.socket.destroy();
      } else if (provider.outage.how === 'body') {
        json(res, 503, { error: 'temporarily_unavailable' });
      } else {
        res.writeHead(500);
        res.end('down');
      }
    } else if (url.pathname === '/.well-known/openid-configuration') {
      json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    } else if (url.pathname === '/jwks') {
      json(res, 200, { keys: [jwk] });
    } else if (url.pathname === '/authorize') {
      authorize(url, res);
    } else if (url.pathname === '/token') {
      void token(req, res);
    } else {
      json(res, 404, { error: 'not_found' });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const provider: FakeProvider = {
    oidc: { issuer, clientId, clientSecret },
    next: { claims: { sub: 'sub-1', email: 'ada@example.com', email_verified: true, name: 'Ada' } },
    outage: null,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return provider;
}
