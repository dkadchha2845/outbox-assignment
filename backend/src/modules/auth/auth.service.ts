import type { AppLogger } from '../../lib/logger.js';
import { constantTimeEqual } from '../../lib/secure-compare.js';
import type { AuditEntry } from '../audit/audit.service.js';
import type { SenderService } from '../senders/sender.service.js';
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

/**
 * Why a login did not complete. Each is safe to show to the user and to log,
 * and each travels to the login page as `?error=...`, where it selects a
 * sentence. A test keeps this list, the login page's sentences, and the
 * table in docs/AUTH.md the same.
 */
export const LOGIN_REFUSALS = [
  'not_configured',
  'access_denied',
  'oauth_state_mismatch',
  'login_expired',
  'email_not_verified',
  'account_conflict',
  'oauth_failed',
] as const;
export type LoginRefusal = (typeof LOGIN_REFUSALS)[number];

/** The code given when the failure was not one of those, but ours: the cause is in the log. */
export const LOGIN_SERVER_ERROR = 'server_error';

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

/** How long a started login may take to finish. */
export const PENDING_LOGIN_TTL_MS = 10 * 60 * 1000;

export function createAuthService(deps: {
  /** Null when Google credentials are not configured. */
  google: GoogleIdentity | null;
  users: UserRepository;
  /** Gives a user their first sender, so they can schedule email straight after logging in. */
  senders: Pick<SenderService, 'ensureDefault'>;
  audit: (entry: AuditEntry) => Promise<void>;
  logger: AppLogger;
  now?: () => number;
}): AuthService {
  const now = deps.now ?? Date.now;

  /**
   * Runs on every login, not only the first, so a user whose mailbox could not
   * be created last time gets it this time. It never fails the login: someone
   * who cannot get a mailbox right now can still log in, see their data, and
   * add a sender later.
   */
  const ensureDefaultSender = async (user: AuthUser, ip: string | null): Promise<void> => {
    try {
      const sender = await deps.senders.ensureDefault(user, { ip });
      if (sender) {
        deps.logger.info({ event: 'SENDER_PROVISIONED', userId: user.id, senderId: sender.id });
      }
    } catch (error) {
      deps.logger.error({ event: 'SENDER_PROVISION_FAILED', userId: user.id, err: error });
    }
  };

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

      let login: { user: AuthUser; outcome: LoginOutcome };
      try {
        const profile = await deps.google.exchangeCode({
          code,
          codeVerifier: pending.codeVerifier,
          expectedNonce: pending.nonce,
        });
        login = await deps.users.recordGoogleLogin(profile, { ip });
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

      await ensureDefaultSender(login.user, ip);
      return login;
    },

    recordLogout(userId, { ip }) {
      return deps.audit({ userId, action: 'LOGOUT', entityType: 'user', entityId: userId, ip });
    },
  };
}
