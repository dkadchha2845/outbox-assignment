import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { GoogleEndpoints } from '../../src/modules/auth/google-identity.js';

/**
 * A local stand-in for the two Google endpoints the backend talks to during
 * login: the token endpoint and the published signing keys.
 *
 * It is strict in the ways Google is strict, so the real client code is
 * exercised end to end:
 *   - a code can be redeemed once, with the right client credentials and
 *     redirect URI;
 *   - the PKCE verifier must hash to the challenge sent in the authorization
 *     request (S256);
 *   - ID tokens are real RS256 JWTs, verified by the library against the key
 *     this server publishes.
 *
 * It proves our side of the protocol. It does not prove Google accepts our
 * client ID and redirect URI; only a live login does that.
 */

export const STUB_CLIENT = {
  clientId: 'stub-client-id.apps.googleusercontent.com',
  clientSecret: 'stub-client-secret',
  callbackUrl: 'http://localhost:4000/auth/google/callback',
};

/** Claims of an ID token. A field set to `undefined` is left out of the token. */
export interface IdTokenClaims {
  iss?: string | undefined;
  aud?: string | undefined;
  sub?: string | undefined;
  email?: string | undefined;
  email_verified?: boolean | undefined;
  name?: string | undefined;
  picture?: string | undefined;
  nonce?: string | undefined;
  iat?: number | undefined;
  exp?: number | undefined;
}

interface Grant {
  codeChallenge: string;
  idToken: string | null;
  redeemed: boolean;
}

export interface TokenRequest {
  code: string | null;
  clientId: string | null;
  redirectUri: string | null;
  grantType: string | null;
  codeVerifier: string | null;
}

export interface GoogleStub {
  endpoints: GoogleEndpoints;
  /**
   * Plays the part of the user approving the consent screen: given the
   * authorization URL the backend produced, returns the code Google would
   * redirect back with. `claims` override what the ID token will say.
   */
  approve: (authorizationUrl: string, claims?: IdTokenClaims) => string;
  /** Like `approve`, but the ID token is signed with a key Google never published. */
  approveWithForgedSignature: (authorizationUrl: string) => string;
  /** Like `approve`, but the token response contains no ID token. */
  approveWithoutIdToken: (authorizationUrl: string) => string;
  /** Requests received by the token endpoint, in order. */
  tokenRequests: TokenRequest[];
  /** Makes the token endpoint fail with a 500 until cleared. */
  setTokenEndpointDown: (down: boolean) => void;
  close: () => Promise<void>;
}

const KEY_ID = 'stub-key-1';
const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

function signJwt(claims: IdTokenClaims, privateKeyPem: string): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', kid: KEY_ID, typ: 'JWT' }));
  const payload = base64url(JSON.stringify(claims));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(privateKeyPem).toString('base64url')}`;
}

export async function startGoogleStub(): Promise<GoogleStub> {
  const published = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const unpublished = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const grants = new Map<string, Grant>();
  const tokenRequests: TokenRequest[] = [];
  let tokenEndpointDown = false;

  const server: Server = createServer((req, res) => {
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'GET' && req.url === '/certs') {
      json(200, { [KEY_ID]: published.publicKey });
      return;
    }

    if (req.method === 'POST' && req.url === '/token') {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        const request: TokenRequest = {
          code: form.get('code'),
          clientId: form.get('client_id'),
          redirectUri: form.get('redirect_uri'),
          grantType: form.get('grant_type'),
          codeVerifier: form.get('code_verifier'),
        };
        tokenRequests.push(request);

        if (tokenEndpointDown) return json(500, { error: 'server_error' });

        const grant = request.code ? grants.get(request.code) : undefined;
        const credentialsOk =
          request.clientId === STUB_CLIENT.clientId &&
          form.get('client_secret') === STUB_CLIENT.clientSecret &&
          request.redirectUri === STUB_CLIENT.callbackUrl &&
          request.grantType === 'authorization_code';
        if (!credentialsOk) return json(401, { error: 'invalid_client' });
        if (!grant || grant.redeemed) return json(400, { error: 'invalid_grant' });

        const challenge = createHash('sha256')
          .update(request.codeVerifier ?? '')
          .digest('base64url');
        if (challenge !== grant.codeChallenge) {
          return json(400, { error: 'invalid_grant', error_description: 'PKCE check failed' });
        }

        grant.redeemed = true;
        return json(200, {
          access_token: `stub-access-${randomBytes(8).toString('hex')}`,
          token_type: 'Bearer',
          expires_in: 3599,
          scope: 'openid email profile',
          ...(grant.idToken ? { id_token: grant.idToken } : {}),
        });
      });
      return;
    }

    json(404, { error: 'not_found' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const issue = (
    authorizationUrl: string,
    makeToken: (defaults: IdTokenClaims) => string | null,
  ): string => {
    const params = new URL(authorizationUrl).searchParams;
    const codeChallenge = params.get('code_challenge');
    if (params.get('code_challenge_method') !== 'S256' || !codeChallenge) {
      throw new Error('The authorization request did not use PKCE with S256.');
    }
    const now = Math.floor(Date.now() / 1000);
    const defaults: IdTokenClaims = {
      iss: 'https://accounts.google.com',
      aud: params.get('client_id') ?? '',
      sub: '109876543210987654321',
      email: 'Ada.Lovelace@Example.com',
      email_verified: true,
      name: 'Ada Lovelace',
      picture: 'https://lh3.googleusercontent.com/a/stub-avatar',
      nonce: params.get('nonce') ?? '',
      iat: now,
      exp: now + 3600,
    };
    const code = `stub-code-${randomBytes(12).toString('hex')}`;
    grants.set(code, { codeChallenge, idToken: makeToken(defaults), redeemed: false });
    return code;
  };

  return {
    endpoints: {
      oauth2TokenUrl: `${base}/token`,
      oauth2FederatedSignonPemCertsUrl: `${base}/certs`,
    },
    approve: (url, claims = {}) =>
      issue(url, (defaults) => signJwt({ ...defaults, ...claims }, published.privateKey)),
    approveWithForgedSignature: (url) =>
      issue(url, (defaults) => signJwt(defaults, unpublished.privateKey)),
    approveWithoutIdToken: (url) => issue(url, () => null),
    tokenRequests,
    setTokenEndpointDown: (down) => {
      tokenEndpointDown = down;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
