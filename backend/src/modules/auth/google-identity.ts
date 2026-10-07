import { randomBytes } from 'node:crypto';
import {
  CodeChallengeMethod,
  OAuth2Client,
  type OAuth2ClientOptions,
  type TokenPayload,
} from 'google-auth-library';
import type { Config } from '../../config/index.js';

/**
 * Google login: OAuth 2.0 authorization code flow with PKCE, finishing with an
 * OpenID Connect ID token. This module is the protocol only. It knows nothing
 * about HTTP, sessions, or the database. See docs/AUTH.md.
 */

/** Who Google says the user is, after every check has passed. */
export interface GoogleProfile {
  /** Google's stable identifier for the account (`sub`). Users are matched on this, not on email. */
  subject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

/** What must be remembered between sending the user to Google and their return. */
export interface AuthorizationRequest {
  /** Where to send the browser. */
  url: string;
  /** Returned unchanged by Google; proves the callback belongs to this browser. */
  state: string;
  /** Embedded in the ID token by Google; proves the token was issued for this login. */
  nonce: string;
  /** Secret half of PKCE; proves the party redeeming the code is the one that asked for it. */
  codeVerifier: string;
}

/** Why a login was refused. Safe to log and to show; none of these carries a token. */
export type GoogleLoginFailure =
  | 'token_exchange_failed'
  | 'id_token_missing'
  | 'id_token_invalid'
  | 'nonce_mismatch'
  | 'email_not_verified'
  | 'profile_incomplete';

/**
 * A refused login. The message is the reason code and nothing else: the
 * library's own errors embed the raw ID token, which must not reach a log.
 */
export class GoogleLoginError extends Error {
  constructor(readonly reason: GoogleLoginFailure) {
    super(reason);
    this.name = 'GoogleLoginError';
  }
}

export interface GoogleIdentity {
  createAuthorization(): Promise<AuthorizationRequest>;
  exchangeCode(input: {
    code: string;
    codeVerifier: string;
    expectedNonce: string;
  }): Promise<GoogleProfile>;
}

/** The URLs of Google's OAuth endpoints. */
export type GoogleEndpoints = NonNullable<OAuth2ClientOptions['endpoints']>;

export interface GoogleIdentityOptions {
  /** Tests point these at a local stand-in for Google. Production uses the defaults. */
  endpoints?: GoogleEndpoints;
}

/** Identity only. No access to Gmail, Drive, or anything else is requested. */
const SCOPES = ['openid', 'email', 'profile'];

const REQUEST_TIMEOUT_MS = 10_000;

const randomToken = (): string => randomBytes(32).toString('base64url');

export function createGoogleIdentity(
  credentials: NonNullable<Config['google']>,
  options: GoogleIdentityOptions = {},
): GoogleIdentity {
  // One client for the life of the process, so Google's signing keys are
  // fetched once and cached. It never holds a user's tokens: nothing calls
  // setCredentials, and the tokens from an exchange are discarded after use.
  const client = new OAuth2Client({
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    redirectUri: credentials.callbackUrl,
    transporterOptions: { timeout: REQUEST_TIMEOUT_MS },
    ...(options.endpoints ? { endpoints: options.endpoints } : {}),
  });

  return {
    async createAuthorization() {
      const state = randomToken();
      const nonce = randomToken();
      const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
      if (!codeChallenge) throw new Error('PKCE challenge could not be generated');

      const url = new URL(
        client.generateAuthUrl({
          scope: SCOPES,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: CodeChallengeMethod.S256,
          // No refresh token: the application never calls Google on the user's behalf.
          access_type: 'online',
          prompt: 'select_account',
        }),
      );
      url.searchParams.set('nonce', nonce);

      return { url: url.toString(), state, nonce, codeVerifier };
    },

    async exchangeCode({ code, codeVerifier, expectedNonce }) {
      let idToken: string | null | undefined;
      try {
        const { tokens } = await client.getToken({ code, codeVerifier });
        idToken = tokens.id_token;
      } catch (error) {
        console.error('GOOGLE_TOKEN_EXCHANGE_ERROR:', error);
        throw new GoogleLoginError('token_exchange_failed');
      }
      if (!idToken) throw new GoogleLoginError('id_token_missing');

      let claims: TokenPayload | undefined;
      try {
        // Checks the signature against Google's published keys, the issuer,
        // the expiry, and that the token was issued to this client.
        const ticket = await client.verifyIdToken({ idToken, audience: credentials.clientId });
        claims = ticket.getPayload();
      } catch (error) {
        console.error('GOOGLE_ID_TOKEN_VERIFY_ERROR:', error);
        throw new GoogleLoginError('id_token_invalid');
      }
      if (!claims) throw new GoogleLoginError('id_token_invalid');

      if (claims.nonce !== expectedNonce) throw new GoogleLoginError('nonce_mismatch');
      // An unverified address could belong to someone else.
      if (claims.email_verified !== true) throw new GoogleLoginError('email_not_verified');
      if (!claims.sub || !claims.email) throw new GoogleLoginError('profile_incomplete');

      const email = claims.email.trim().toLowerCase();
      return {
        subject: claims.sub,
        email,
        name: claims.name?.trim() || email,
        avatarUrl: claims.picture ?? null,
      };
    },
  };
}
