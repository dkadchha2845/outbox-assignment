import { createHash, timingSafeEqual } from 'node:crypto';
import type { AuditEntry } from '../audit/audit.service.js';
import { GoogleLoginError, type GoogleIdentity } from './google-identity.js';
import {
  AccountConflictError,
  type AuthUser,
  type LoginOutcome,
  type UserRepository,
} from './user.repository.js';

/** What is remembered between sending the user to Google and their return. */
export interface PendingLogin {
  state: string;
  nonce: string;
  codeVerifier: string;
  /** Epoch milliseconds. A login not finished within ten minutes is abandoned. */
  startedAt: number;
}

/** Why a login did not complete. Each is safe to show to the user and to log. */
export type LoginRefusal =
  | 'not_configured'
  | 'access_denied'
  | 'oauth_state_mismatch'
  | 'login_expired'
  | 'email_not_verified'
  | 'account_conflict'
  | 'oauth_failed';

export class LoginRefusedError extends Error {
  constructor(
    readonly refusal: LoginRefusal,
    /** A more specific reason for the log. Never a token or a secret. */
    readonly detail: string = refusal,
  ) {
    super(refusal);
    this.name = 'LoginRefusedError';
  }
}

/** What Google sent back to the callback URL. */
export interface CallbackInput {
  code: string | undefined;
  state: string | undefined;
  /** Set by Google when the user declined, for example `access_denied`. */
  providerError: string | undefined;
  /** What this browser's session stored when the login began. */
  pending: PendingLogin | undefined;
  ip: string | null;
}

export interface AuthService {
  /** Starts a login. Returns where to send the browser and what to remember. */
  begin(): Promise<{ url: string; pending: PendingLogin }>;
  /** Finishes a login. Throws LoginRefusedError if anything does not check out. */
  complete(input: CallbackInput): Promise<{ user: AuthUser; outcome: LoginOutcome }>;
  /** Writes the audit record of a logout. */
  recordLogout(userId: string, context: { ip: string | null }): Promise<void>;
}

const PENDING_LOGIN_TTL_MS = 10 * 60 * 1000;

/** Compares two strings in time independent of where they first differ. */
function constantTimeEqual(a: string, b: string): boolean {
  const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export function createAuthService(deps: {
  /** Null when Google credentials are not configured. */
  google: GoogleIdentity | null;
  users: UserRepository;
  audit: (entry: AuditEntry) => Promise<void>;
  now?: () => number;
}): AuthService {
  const now = deps.now ?? Date.now;

  return {
    async begin() {
      if (!deps.google) throw new LoginRefusedError('not_configured');

      const request = await deps.google.createAuthorization();
      return {
        url: request.url,
        pending: {
          state: request.state,
          nonce: request.nonce,
          codeVerifier: request.codeVerifier,
          startedAt: now(),
        },
      };
    },

    async complete({ code, state, providerError, pending, ip }) {
      if (!deps.google) throw new LoginRefusedError('not_configured');

      // The state check comes first and guards everything after it. A callback
      // that does not carry the value this browser's session was given did not
      // result from a login this browser started: it is a forged or replayed
      // request, and nothing in it is trusted, including its error parameter.
      if (!pending || !state || !constantTimeEqual(state, pending.state)) {
        throw new LoginRefusedError('oauth_state_mismatch');
      }
      if (now() - pending.startedAt > PENDING_LOGIN_TTL_MS) {
        throw new LoginRefusedError('login_expired');
      }

      if (providerError) {
        throw new LoginRefusedError(
          providerError === 'access_denied' ? 'access_denied' : 'oauth_failed',
          `provider_error:${providerError.slice(0, 64)}`,
        );
      }
      if (!code) throw new LoginRefusedError('oauth_failed', 'code_missing');

      try {
        const profile = await deps.google.exchangeCode({
          code,
          codeVerifier: pending.codeVerifier,
          expectedNonce: pending.nonce,
        });
        return await deps.users.recordGoogleLogin(profile, { ip });
      } catch (error) {
        if (error instanceof GoogleLoginError) {
          throw new LoginRefusedError(
            error.reason === 'email_not_verified' ? 'email_not_verified' : 'oauth_failed',
            error.reason,
          );
        }
        if (error instanceof AccountConflictError) {
          throw new LoginRefusedError('account_conflict');
        }
        throw error;
      }
    },

    recordLogout(userId, { ip }) {
      return deps.audit({ userId, action: 'LOGOUT', entityType: 'user', entityId: userId, ip });
    },
  };
}
