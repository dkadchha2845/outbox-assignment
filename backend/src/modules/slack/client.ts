import { z } from 'zod';
import type { Config } from '../../config/index.js';

/**
 * Everything this application says to Slack, and nothing else: the protocol
 * only. It knows nothing about HTTP requests coming in, users, or the
 * database. See docs/SLACK.md.
 *
 * Three calls are made, all with `fetch`:
 *
 *   oauth.v2.access   exchanges the code from the OAuth redirect for an
 *                     installation, which includes the incoming webhook;
 *   the webhook       posts a message to the channel the user picked;
 *   auth.revoke       ends the installation when the user disconnects.
 *
 * No error thrown or returned here contains a token, a webhook URL, or the
 * client secret.
 */

/** The one permission asked for: post to one channel, chosen by the user on Slack's screen. */
export const SLACK_SCOPE = 'incoming-webhook';

const SLACK_API_BASE_URL = 'https://slack.com';
/** Where real incoming webhooks live. A webhook URL anywhere else is refused. */
const SLACK_WEBHOOK_ORIGIN = 'https://hooks.slack.com';

const REQUEST_TIMEOUT_MS = 10_000;
/** Disconnecting must not hang on Slack: the revoke is best effort. */
const REVOKE_TIMEOUT_MS = 5000;

/** What a completed installation gives us. The last two fields are secrets. */
export interface SlackInstallation {
  teamId: string;
  teamName: string;
  channelId: string;
  /** As Slack shows it, for example `#alerts`. */
  channelName: string;
  scope: string;
  /** Posting to this URL posts to the channel. Whoever has it can post. */
  webhookUrl: string;
  /** Kept only so that the installation can be revoked on disconnect. */
  accessToken: string;
}

/** Why an exchange did not produce a usable installation. */
export type SlackExchangeFailure =
  /** Slack refused the code, or could not be reached. */
  | 'exchange_failed'
  /** Slack answered, but not with an installation that includes a webhook. */
  | 'unexpected_response'
  /** The webhook URL in the answer is not on Slack's webhook host. */
  | 'invalid_webhook';

export class SlackExchangeError extends Error {
  constructor(
    readonly reason: SlackExchangeFailure,
    /** Slack's own error code (`invalid_code`, ...) or a short description. Never a secret. */
    readonly detail: string,
  ) {
    super(`${reason}: ${detail}`);
    this.name = 'SlackExchangeError';
  }
}

/** A message for a channel: Block Kit, with plain text for notifications and old clients. */
export interface SlackMessage {
  text: string;
  blocks?: unknown[];
}

/** What happened to a message posted to a webhook, as far as the caller needs to act on it. */
export type WebhookOutcome =
  | { kind: 'sent' }
  /** Slack was busy, down, or unreachable. Trying again later is right. */
  | { kind: 'retry'; retryAfterMs: number | null; detail: string }
  /** The webhook no longer works: removed, channel archived, app uninstalled. Stop using it. */
  | { kind: 'revoked'; detail: string }
  /** Slack refused this particular message. The webhook itself may be fine. */
  | { kind: 'rejected'; detail: string };

export interface SlackClient {
  /** Where to send the browser to start an installation. */
  authorizeUrl(state: string): string;
  /** @throws SlackExchangeError */
  exchangeCode(code: string): Promise<SlackInstallation>;
  postWebhook(webhookUrl: string, message: SlackMessage): Promise<WebhookOutcome>;
  /** Ends the installation the token belongs to. Rejects if Slack did not confirm it. */
  revokeToken(accessToken: string): Promise<void>;
  /** Whether a URL is a webhook this client would post to. */
  isWebhookUrl(url: string): boolean;
}

export interface SlackClientOptions {
  /** Overridden only by tests, to point at a local stand-in for Slack. */
  apiBaseUrl?: string;
  /** Overrides how long a revoke may take. Shortened in tests. */
  revokeTimeoutMs?: number;
}

const installationSchema = z.object({
  ok: z.literal(true),
  access_token: z.string().min(1),
  scope: z.string(),
  team: z.object({ id: z.string().min(1), name: z.string() }),
  incoming_webhook: z.object({
    url: z.string().min(1),
    channel: z.string(),
    channel_id: z.string().min(1),
  }),
});

/**
 * Webhook errors that mean the connection is gone for good, from Slack's
 * documentation of incoming webhook errors. Anything else that is refused is
 * a problem with the one message.
 */
const WEBHOOK_GONE = new Set([
  'action_prohibited',
  'channel_is_archived',
  'channel_not_found',
  'invalid_token',
  'no_active_hooks',
  'no_service',
  'no_service_id',
  'no_team',
  'posting_to_general_channel_denied',
  'team_disabled',
  'user_not_found',
]);

/** Slack's error codes are short lowercase words. Anything else is not repeated. */
const errorCode = (text: unknown, fallback: string): string =>
  typeof text === 'string' && /^[a-z_]{1,64}$/.test(text.trim()) ? text.trim() : fallback;

export function createSlackClient(
  credentials: Pick<NonNullable<Config['slack']>, 'clientId' | 'clientSecret' | 'redirectUri'>,
  options: SlackClientOptions = {},
): SlackClient {
  const apiBaseUrl = (options.apiBaseUrl ?? SLACK_API_BASE_URL).replace(/\/+$/, '');
  // Against the real Slack, webhooks are on hooks.slack.com and nowhere else.
  // Against a stand-in, they are on the stand-in.
  const webhookOrigin =
    apiBaseUrl === SLACK_API_BASE_URL ? SLACK_WEBHOOK_ORIGIN : new URL(apiBaseUrl).origin;

  const isWebhookUrl = (url: string): boolean =>
    URL.canParse(url) && new URL(url).origin === webhookOrigin && new URL(url).pathname !== '/';

  return {
    isWebhookUrl,

    authorizeUrl(state) {
      const url = new URL(`${apiBaseUrl}/oauth/v2/authorize`);
      url.searchParams.set('client_id', credentials.clientId);
      url.searchParams.set('scope', SLACK_SCOPE);
      url.searchParams.set('redirect_uri', credentials.redirectUri);
      url.searchParams.set('state', state);
      return url.toString();
    },

    async exchangeCode(code) {
      let body: unknown;
      try {
        const response = await fetch(`${apiBaseUrl}/api/oauth.v2.access`, {
          method: 'POST',
          headers: {
            // The client secret goes in a header, as Slack recommends, not in the body.
            Authorization: `Basic ${Buffer.from(
              `${credentials.clientId}:${credentials.clientSecret}`,
            ).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ code, redirect_uri: credentials.redirectUri }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          redirect: 'error',
        });
        body = await response.json();
      } catch {
        // The cause is not kept: a fetch error can carry the request, and the
        // request carries the client secret.
        throw new SlackExchangeError('exchange_failed', 'slack_unreachable');
      }

      const answer = body as { ok?: unknown; error?: unknown } | null;
      if (answer?.ok !== true) {
        throw new SlackExchangeError('exchange_failed', errorCode(answer?.error, 'not_ok'));
      }

      const installation = installationSchema.safeParse(body);
      if (!installation.success) {
        // Field names only. The answer holds a token and is not repeated.
        const fields = installation.error.issues.map((issue) => issue.path.join('.') || 'body');
        throw new SlackExchangeError('unexpected_response', [...new Set(fields)].join(','));
      }

      const { access_token, scope, team, incoming_webhook: webhook } = installation.data;
      // This URL will be POSTed to, later, by a background worker. It is
      // accepted only if it is where Slack's webhooks are.
      if (!isWebhookUrl(webhook.url)) {
        throw new SlackExchangeError('invalid_webhook', 'webhook_not_on_slack');
      }

      return {
        teamId: team.id,
        teamName: team.name,
        channelId: webhook.channel_id,
        channelName: webhook.channel,
        scope,
        webhookUrl: webhook.url,
        accessToken: access_token,
      };
    },

    async postWebhook(webhookUrl, message) {
      // Checked again at the moment of use, whatever was checked when it was stored.
      if (!isWebhookUrl(webhookUrl)) return { kind: 'revoked', detail: 'webhook_not_on_slack' };

      let response: Response;
      try {
        response = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(message),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          redirect: 'error',
        });
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        return {
          kind: 'retry',
          retryAfterMs: null,
          detail: timedOut ? 'timeout' : 'slack_unreachable',
        };
      }

      if (response.ok) return { kind: 'sent' };

      const detail = errorCode(await response.text().catch(() => ''), `http_${response.status}`);

      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        return {
          kind: 'retry',
          retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
          detail: 'rate_limited',
        };
      }
      if (response.status >= 500) return { kind: 'retry', retryAfterMs: null, detail };
      if ([403, 404, 410].includes(response.status) || WEBHOOK_GONE.has(detail)) {
        return { kind: 'revoked', detail };
      }
      return { kind: 'rejected', detail };
    },

    async revokeToken(accessToken) {
      let answer: { ok?: unknown; error?: unknown } | null;
      try {
        const response = await fetch(`${apiBaseUrl}/api/auth.revoke`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(options.revokeTimeoutMs ?? REVOKE_TIMEOUT_MS),
          redirect: 'error',
        });
        answer = (await response.json()) as { ok?: unknown; error?: unknown } | null;
      } catch {
        throw new Error('slack_unreachable');
      }
      if (answer?.ok !== true) throw new Error(errorCode(answer?.error, 'not_ok'));
    },
  };
}
