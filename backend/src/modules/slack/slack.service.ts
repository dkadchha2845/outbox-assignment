import { randomBytes } from 'node:crypto';
import { AppError } from '../../lib/errors.js';
import type { AppLogger } from '../../lib/logger.js';
import type { RedisClient } from '../../redis/client.js';
import { testMessage } from './alert.js';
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

/**
 * Why a connection attempt ended without a connection. Each is safe to show
 * and to log, and each travels to the dashboard as `?slack=error&reason=...`,
 * where it selects a sentence. A test keeps this list, the dashboard's
 * sentences, and the table in docs/SLACK.md the same.
 */
export const SLACK_CONNECT_FAILURES = [
  'not_configured',
  'access_denied',
  'invalid_state',
  'user_mismatch',
  'exchange_failed',
  'invalid_webhook',
] as const;
export type SlackConnectFailure = (typeof SLACK_CONNECT_FAILURES)[number];

/** The reason given when the failure was not one of those, but ours: the cause is in the log. */
export const SLACK_SERVER_ERROR = 'server_error';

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
  /**
   * Removes the user's connection. Slack is asked to revoke the installation,
   * and whatever it answers, or if it does not answer, the connection is
   * deleted here. Safe to call when there is none.
   */
  disconnect(userId: string, context: { ip: string | null }): Promise<{ wasConnected: boolean }>;
  /**
   * Posts a test message to the user's channel, now, and waits for Slack's
   * answer. Throws an AppError if there is no usable connection or Slack does
   * not take the message.
   */
  sendTest(userId: string): Promise<void>;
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

    async disconnect(userId, context) {
      // Revoking is a courtesy to the workspace: it removes the app there.
      // It must never be what keeps a user from disconnecting, so nothing in
      // this block can stop the delete below: not Slack refusing, not Slack
      // being down, not a stored token that can no longer be read.
      if (client) {
        try {
          const stored = await connections.readSecrets(userId);
          if (stored) await client.revokeToken(stored.accessToken);
        } catch (error) {
          deps.logger.warn({
            event: 'SLACK_REVOKE_FAILED',
            userId,
            // The client's errors are short codes. Anything else is not repeated.
            reason:
              error instanceof Error && /^[a-z_]{1,64}$/.test(error.message)
                ? error.message
                : 'stored_token_unreadable',
          });
        }
      }

      const wasConnected = await connections.remove(userId, context);
      if (wasConnected) deps.logger.info({ event: 'SLACK_DISCONNECTED', userId });
      return { wasConnected };
    },

    async sendTest(userId) {
      const notConnected = (): AppError =>
        new AppError(409, 'SLACK_NOT_CONNECTED', 'Connect Slack before sending a test message.');
      if (!client) throw notConnected();

      let stored;
      try {
        stored = await connections.readSecrets(userId);
      } catch {
        await connections.noteError(userId, 'stored_webhook_unreadable');
        throw new AppError(
          409,
          'SLACK_NOT_CONNECTED',
          'Reconnect Slack: the saved connection is no longer usable.',
        );
      }
      if (!stored) throw notConnected();
      if (stored.status !== 'ACTIVE') {
        throw new AppError(
          409,
          'SLACK_NOT_CONNECTED',
          'Reconnect Slack: the connection is no longer active.',
        );
      }

      const outcome = await client.postWebhook(stored.webhookUrl, testMessage());
      switch (outcome.kind) {
        case 'sent':
          await connections.markNotified(userId, new Date());
          return;
        case 'revoked':
          await connections.markRevoked(userId, outcome.detail);
          throw new AppError(
            502,
            'SLACK_ERROR',
            'Slack no longer accepts messages for this connection. Please reconnect Slack.',
          );
        case 'rejected':
        case 'retry':
          // A person is waiting for the answer, so there is no retrying here.
          await connections.noteError(userId, outcome.detail);
          throw new AppError(
            502,
            'SLACK_ERROR',
            'Slack did not accept the test message. Please try again in a moment.',
          );
      }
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
