import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createGoogleIdentity,
  GoogleLoginError,
  type GoogleIdentity,
} from '../../../src/modules/auth/google-identity.js';
import { startGoogleStub, STUB_CLIENT, type GoogleStub } from '../../helpers/google-stub.js';

/** The reason a login was refused, or null if it was accepted. */
async function refusalOf(attempt: Promise<unknown>): Promise<string | null> {
  try {
    await attempt;
    return null;
  } catch (error) {
    if (error instanceof GoogleLoginError) return error.reason;
    throw error;
  }
}

describe('Google identity', () => {
  let stub: GoogleStub;
  let google: GoogleIdentity;

  beforeAll(async () => {
    stub = await startGoogleStub();
    google = createGoogleIdentity(STUB_CLIENT, { endpoints: stub.endpoints });
  });

  afterAll(async () => {
    await stub.close();
  });

  beforeEach(() => {
    stub.tokenRequests.length = 0;
    stub.setTokenEndpointDown(false);
  });

  describe('the authorization request', () => {
    it('goes to Google with every parameter the flow needs', async () => {
      const request = await google.createAuthorization();
      const url = new URL(request.url);
      const params = url.searchParams;

      expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      expect(params.get('client_id')).toBe(STUB_CLIENT.clientId);
      expect(params.get('redirect_uri')).toBe(STUB_CLIENT.callbackUrl);
      expect(params.get('response_type')).toBe('code');
      expect(params.get('scope')).toBe('openid email profile');
      expect(params.get('state')).toBe(request.state);
      expect(params.get('nonce')).toBe(request.nonce);
      expect(params.get('code_challenge_method')).toBe('S256');
      expect(params.get('access_type')).toBe('online');
    });

    it('sends the hash of the PKCE verifier, never the verifier itself', async () => {
      const request = await google.createAuthorization();
      const expected = createHash('sha256').update(request.codeVerifier).digest('base64url');

      expect(new URL(request.url).searchParams.get('code_challenge')).toBe(expected);
      expect(request.url).not.toContain(request.codeVerifier);
      expect(request.url).not.toContain(STUB_CLIENT.clientSecret);
    });

    it('uses fresh, unguessable values every time', async () => {
      const requests = await Promise.all(
        Array.from({ length: 20 }, () => google.createAuthorization()),
      );

      for (const field of ['state', 'nonce', 'codeVerifier'] as const) {
        const values = requests.map((request) => request[field]);
        expect(new Set(values).size).toBe(20);
        expect(values.every((value) => value.length >= 43)).toBe(true);
      }
    });
  });

  describe('exchanging the code', () => {
    const login = async (approve: (url: string) => string) => {
      const request = await google.createAuthorization();
      return google.exchangeCode({
        code: approve(request.url),
        codeVerifier: request.codeVerifier,
        expectedNonce: request.nonce,
      });
    };

    it('returns the verified profile, with the email lowercased', async () => {
      const profile = await login((url) => stub.approve(url));

      expect(profile).toEqual({
        subject: '109876543210987654321',
        email: 'ada.lovelace@example.com',
        name: 'Ada Lovelace',
        avatarUrl: 'https://lh3.googleusercontent.com/a/stub-avatar',
      });
    });

    it('redeems the code with the client credentials, redirect URI, and PKCE verifier', async () => {
      const request = await google.createAuthorization();
      const code = stub.approve(request.url);

      await google.exchangeCode({
        code,
        codeVerifier: request.codeVerifier,
        expectedNonce: request.nonce,
      });

      expect(stub.tokenRequests).toEqual([
        {
          code,
          clientId: STUB_CLIENT.clientId,
          redirectUri: STUB_CLIENT.callbackUrl,
          grantType: 'authorization_code',
          codeVerifier: request.codeVerifier,
        },
      ]);
    });

    it('falls back to the email when Google sends no name, and to null without a picture', async () => {
      const profile = await login((url) => stub.approve(url, { name: '', picture: undefined }));

      expect(profile.name).toBe('ada.lovelace@example.com');
      expect(profile.avatarUrl).toBeNull();
    });
  });

  describe('refuses', () => {
    const attempt = async (
      approve: (url: string) => string,
      tamper: { codeVerifier?: string; expectedNonce?: string } = {},
    ) => {
      const request = await google.createAuthorization();
      return refusalOf(
        google.exchangeCode({
          code: approve(request.url),
          codeVerifier: tamper.codeVerifier ?? request.codeVerifier,
          expectedNonce: tamper.expectedNonce ?? request.nonce,
        }),
      );
    };
    const now = () => Math.floor(Date.now() / 1000);

    it('a code redeemed with the wrong PKCE verifier (a stolen code)', async () => {
      expect(await attempt((url) => stub.approve(url), { codeVerifier: 'a'.repeat(64) })).toBe(
        'token_exchange_failed',
      );
    });

    it('a code that was already used', async () => {
      const request = await google.createAuthorization();
      const code = stub.approve(request.url);
      const input = { code, codeVerifier: request.codeVerifier, expectedNonce: request.nonce };
      await google.exchangeCode(input);

      expect(await refusalOf(google.exchangeCode(input))).toBe('token_exchange_failed');
    });

    it('a code Google never issued', async () => {
      expect(await attempt(() => 'made-up-code')).toBe('token_exchange_failed');
    });

    it('when the token endpoint is failing', async () => {
      stub.setTokenEndpointDown(true);

      expect(await attempt((url) => stub.approve(url))).toBe('token_exchange_failed');
    });

    it('a response with no ID token', async () => {
      expect(await attempt((url) => stub.approveWithoutIdToken(url))).toBe('id_token_missing');
    });

    it('an ID token signed with a key Google did not publish', async () => {
      expect(await attempt((url) => stub.approveWithForgedSignature(url))).toBe('id_token_invalid');
    });

    it('an ID token issued to a different application', async () => {
      expect(
        await attempt((url) =>
          stub.approve(url, { aud: 'someone-else.apps.googleusercontent.com' }),
        ),
      ).toBe('id_token_invalid');
    });

    it('an ID token from a different issuer', async () => {
      expect(
        await attempt((url) => stub.approve(url, { iss: 'https://accounts.evil.example' })),
      ).toBe('id_token_invalid');
    });

    it('an expired ID token', async () => {
      expect(
        await attempt((url) => stub.approve(url, { iat: now() - 7200, exp: now() - 3600 })),
      ).toBe('id_token_invalid');
    });

    it('an ID token whose nonce is not the one this login sent (a replayed token)', async () => {
      expect(await attempt((url) => stub.approve(url, { nonce: 'nonce-from-another-login' }))).toBe(
        'nonce_mismatch',
      );
      expect(await attempt((url) => stub.approve(url), { expectedNonce: 'something-else' })).toBe(
        'nonce_mismatch',
      );
    });

    it('an account whose email address Google has not verified', async () => {
      expect(await attempt((url) => stub.approve(url, { email_verified: false }))).toBe(
        'email_not_verified',
      );
      expect(await attempt((url) => stub.approve(url, { email_verified: undefined }))).toBe(
        'email_not_verified',
      );
    });

    it('a token with no email', async () => {
      expect(await attempt((url) => stub.approve(url, { email: undefined }))).toBe(
        'profile_incomplete',
      );
    });
  });

  it('never puts a token or the client secret in an error', async () => {
    const request = await google.createAuthorization();
    const code = stub.approveWithForgedSignature(request.url);

    const error: unknown = await google
      .exchangeCode({ code, codeVerifier: request.codeVerifier, expectedNonce: request.nonce })
      .catch((reason: unknown) => reason);

    const rendered = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`;
    expect(rendered).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./); // a JWT
    expect(rendered).not.toContain(STUB_CLIENT.clientSecret);
    expect(rendered).not.toContain(request.codeVerifier);
  });
});
