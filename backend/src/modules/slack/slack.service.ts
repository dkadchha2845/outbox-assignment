import { randomBytes } from 'node:crypto';
import type { AppLogger } from '../../lib/logger.js';
import type { RedisClient } from '../../redis/client.js';
import { SlackExchangeError, type SlackClient } from './client.js';
import type { SlackRepository } from './slack.repository.js';

/**
 * Connecting a user's Slack workspace. See docs/SLACK.md, section 3.
 *
 * The flow leaves this application and comes back: the browser is sent to
 * Slack, the user picks a channel and approves, and Slack sends the browser
 * to our callback with a one-time code. What ties the return to the user who
 * left is the `state`: a random value this service creates, remembers in
 * Redis against that user for ten minutes, and accepts back exactly once.
 *
 * The callback cannot rely on the session cookie for that. Slack requires an
 * HTTPS redirect address, which in development is a tunnel's hostname, and
 * the browser does not send the dashboard's cookie to a different host.
 */

/** Why a connection attempt ended without a connection. Each is safe to show and to log. */
export type SlackConnectFailure =
  | 'not_configured'
  | 'access_denied'
  | 'invalid_state'
  | 'user_mismatch'
  | 'exchange_failed'
  | 'invalid_webhook';

export class SlackConnectError extends Error {
  constructor(
    readonly reason: SlackConnectFailure,
    /** A more specific reason for the log. Never a code, a token, or a URL. */
    readonly detail: string = reason,
  ) {
    super(reason);
    this.name = 'SlackConnectError';
  }
}

/** What Slack sent to the callback address. */
export interface SlackCallbackInput {
  code: string | undefined;
  state: string | undefined;
  /** Set by Slack when the user declined, for example `access_denied`. */
  providerError: string | undefined;
  /** The signed-in user of this browser, if the session cookie came along. */
  sessionUserId: string | undefined;
  ip: string | null;
}

/** A user's Slack connection as the API reports it. Never a secret. */
export type SlackStatus =
  | {
      /** Whether this server has Slack credentials at all. */
      configured: boolean;
      connected: false;
    }
  | {
      configured: boolean;
      connected: true;
      /** `revoked`: Slack stopped accepting the webhook; the user must reconnect. */
      status: 'active' | 'revoked' | 'error';
      teamName: string;
      channelName: string;
      connectedAt: string;
      lastNotifiedAt: string | null;
      lastError: string | null;
    };

export interface SlackService {
  /** Whether Slack credentials are configured on this server. */
  readonly configured: boolean;
  /**
   * What the user's connection looks like, from our own record of it. Slack
   * is not asked: reading status must be fast, and must work when Slack is not.
   */
  status(userId: string): Promise<SlackStatus>;
  /** Starts a connection for a user. Returns where to send their browser. */
  beginConnect(userId: string): Promise<string>;
  /** Finishes a connection. Throws SlackConnectError if anything does not check out. */
  completeConnect(input: SlackCallbackInput): Promise<{ userId: string; teamName: string }>;
}

/** How long a started connection may take to come back. */
export const SLACK_STATE_TTL_SECONDS = 10 * 60;

export const slackStateKey = (state: string): string => `slack:state:${state}`;

export function createSlackService(deps: {
  /** Null when Slack credentials are not configured. */
  client: SlackClient | null;
  connections: SlackRepository;
  redis: RedisClient;
  logger: AppLogger;
}): SlackService {
  const { client, connections, redis } = deps;

  return {
    configured: client !== null,

    async status(userId) {
      const configured = client !== null;
      const connection = await connections.find(userId);
      if (!connection) return { configured, connected: false };
      return {
        configured,
        connected: true,
        status: connection.status.toLowerCase() as 'active' | 'revoked' | 'error',
        teamName: connection.teamName,
        channelName: connection.channelName,
        connectedAt: connection.createdAt.toISOString(),
        lastNotifiedAt: connection.lastNotifiedAt?.toISOString() ?? null,
        lastError: connection.lastError,
      };
    },

    async beginConnect(userId) {
      if (!client) throw new SlackConnectError('not_configured');

      const state = randomBytes(32).toString('base64url');
      await redis.set(slackStateKey(state), userId, 'EX', SLACK_STATE_TTL_SECONDS);
      return client.authorizeUrl(state);
    },

    async completeConnect({ code, state, providerError, sessionUserId, ip }) {
      if (!client) throw new SlackConnectError('not_configured');

      // The state comes first and guards everything after it. It is read and
      // deleted in one step, so it works once: a callback that is replayed, or
      // retried, or made up, finds nothing. Nothing else in the request is
      // looked at, or trusted, until this has succeeded.
      if (!state || !/^[A-Za-z0-9_-]{20,128}$/.test(state)) {
        throw new SlackConnectError('invalid_state', 'state_missing');
      }
      const userId = await redis.getdel(slackStateKey(state));
      if (!userId) throw new SlackConnectError('invalid_state', 'state_unknown_or_expired');

      // If this browser is signed in, it must be as the user who started the
      // flow. Otherwise someone could start a connection, and get a signed-in
      // victim to finish it, attaching the attacker's channel to their account.
      if (sessionUserId !== undefined && sessionUserId !== userId) {
        throw new SlackConnectError('user_mismatch');
      }

      if (providerError) {
        throw new SlackConnectError(
          providerError === 'access_denied' ? 'access_denied' : 'exchange_failed',
          `provider_error:${providerError.slice(0, 64).replace(/[^a-z_]/gi, '')}`,
        );
      }
      if (!code) throw new SlackConnectError('exchange_failed', 'code_missing');

      try {
        const installation = await client.exchangeCode(code);
        const connection = await connections.save(userId, installation, { ip });
        return { userId, teamName: connection.teamName };
      } catch (error) {
        if (error instanceof SlackExchangeError) {
          throw new SlackConnectError(
            error.reason === 'invalid_webhook' ? 'invalid_webhook' : 'exchange_failed',
            `${error.reason}:${error.detail}`,
          );
        }
        throw error;
      }
    },
  };
}
