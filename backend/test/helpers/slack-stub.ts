import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { createSlackClient, type SlackClient } from '../../src/modules/slack/client.js';

/**
 * A local stand-in for Slack: the three endpoints this application calls,
 * answering the way Slack's documentation says Slack does.
 *
 *   POST /api/oauth.v2.access   exchange a code for an installation
 *   POST /services/...          an incoming webhook
 *   POST /api/auth.revoke       end an installation
 *
 * The application's own Slack client runs against it unchanged, over real
 * HTTP. That proves the requests are shaped as intended and that every answer
 * is handled. It does not prove that Slack accepts them: only connecting a
 * real workspace does, and that is recorded in docs/QA_CHECKLIST.md.
 */

export const STUB_SLACK_APP = {
  clientId: '1234567890.0987654321',
  clientSecret: 'stub-slack-client-secret-3f9a1c',
  redirectUri: 'https://tunnel.example.test/api/slack/callback',
};

export interface WebhookRequest {
  /** The path of the webhook that was posted to. */
  path: string;
  /** The message, parsed. */
  body: { text?: string; blocks?: unknown[] };
}

export interface ExchangeRequest {
  code: string | null;
  redirectUri: string | null;
  /** The `Authorization` header, decoded: `clientId:clientSecret`. */
  basicAuth: string | null;
  /** Whether the secret also appeared in the body, where it should not be. */
  secretInBody: boolean;
}

export interface SlackStub {
  /** Base URL, to give to the Slack client in place of https://slack.com. */
  url: string;
  /**
   * Plays the user approving on Slack's screen and picking a channel: checks
   * the authorization URL the application built, and returns the one-time
   * code Slack would send back with the redirect.
   */
  approve: (authorizeUrl: string, choice?: { channel?: string; team?: string }) => string;
  /** Like `approve`, but the installation Slack returns is altered first. */
  approveReturning: (
    authorizeUrl: string,
    alter: (installation: Record<string, unknown>) => unknown,
  ) => string;
  exchangeRequests: ExchangeRequest[];
  /** Messages received by webhooks, in order. */
  webhookRequests: WebhookRequest[];
  /** Tokens that were revoked, in order. */
  revokedTokens: string[];
  /** The webhook URL and token given out by the most recent successful exchange. */
  lastInstallation: () => { webhookUrl: string; accessToken: string } | null;
  /** Makes the next `times` webhook posts answer with this instead of `ok`. */
  failWebhook: (
    answer: { status: number; body: string; retryAfter?: number },
    times?: number,
  ) => void;
  /** Makes auth.revoke answer `{ ok: false }` until cleared. */
  setRevokeFailing: (failing: boolean) => void;
  /** Makes auth.revoke accept the request and never answer, until cleared. */
  setRevokeHanging: (hanging: boolean) => void;
  /** How many times auth.revoke was called, whatever it answered. */
  revokeAttempts: () => number;
  /** Makes oauth.v2.access answer with a 500 until cleared. */
  setExchangeDown: (down: boolean) => void;
  reset: () => void;
  close: () => Promise<void>;
}

interface Grant {
  installation: unknown;
  redeemed: boolean;
}

export async function startSlackStub(): Promise<SlackStub> {
  const grants = new Map<string, Grant>();
  const exchangeRequests: ExchangeRequest[] = [];
  const webhookRequests: WebhookRequest[] = [];
  const revokedTokens: string[] = [];
  const webhookFailures: { status: number; body: string; retryAfter?: number }[] = [];
  let lastInstallation: { webhookUrl: string; accessToken: string } | null = null;
  let revokeFailing = false;
  let revokeHanging = false;
  let revokeAttempts = 0;
  let exchangeDown = false;
  let base = '';

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
      req.on('end', () => resolve(raw));
    });

  const server: Server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      const path = req.url ?? '';

      if (req.method === 'POST' && path === '/api/oauth.v2.access') {
        const form = new URLSearchParams(raw);
        const header = req.headers.authorization ?? '';
        const basicAuth = header.startsWith('Basic ')
          ? Buffer.from(header.slice(6), 'base64').toString('utf8')
          : null;
        exchangeRequests.push({
          code: form.get('code'),
          redirectUri: form.get('redirect_uri'),
          basicAuth,
          secretInBody: raw.includes(STUB_SLACK_APP.clientSecret),
        });

        if (exchangeDown) return json(res, 500, { ok: false, error: 'internal_error' });
        // Slack answers 200 with `ok: false` for nearly everything.
        if (basicAuth !== `${STUB_SLACK_APP.clientId}:${STUB_SLACK_APP.clientSecret}`) {
          return json(res, 200, { ok: false, error: 'invalid_client_id' });
        }
        if (form.get('redirect_uri') !== STUB_SLACK_APP.redirectUri) {
          return json(res, 200, { ok: false, error: 'bad_redirect_uri' });
        }
        const grant = grants.get(form.get('code') ?? '');
        if (!grant) return json(res, 200, { ok: false, error: 'invalid_code' });
        if (grant.redeemed) return json(res, 200, { ok: false, error: 'code_already_used' });
        grant.redeemed = true;
        const installation = grant.installation as {
          access_token?: string;
          incoming_webhook?: { url?: string };
        } | null;
        if (installation?.access_token && installation.incoming_webhook?.url) {
          lastInstallation = {
            webhookUrl: installation.incoming_webhook.url,
            accessToken: installation.access_token,
          };
        }
        return json(res, 200, grant.installation);
      }

      if (req.method === 'POST' && path.startsWith('/services/')) {
        webhookRequests.push({ path, body: JSON.parse(raw) as WebhookRequest['body'] });
        const failure = webhookFailures.shift();
        if (failure) {
          res.writeHead(failure.status, {
            'Content-Type': 'text/plain',
            ...(failure.retryAfter === undefined
              ? {}
              : { 'Retry-After': String(failure.retryAfter) }),
          });
          res.end(failure.body);
          return;
        }
        // A real webhook answers 200 with the plain text "ok".
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
        return;
      }

      if (req.method === 'POST' && path === '/api/auth.revoke') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        revokeAttempts += 1;
        if (revokeHanging) return;
        if (revokeFailing) return json(res, 200, { ok: false, error: 'invalid_auth' });
        revokedTokens.push(token);
        return json(res, 200, { ok: true, revoked: true });
      }

      json(res, 404, { ok: false, error: 'unknown_method' });
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const issue = (
    authorizeUrl: string,
    choice: { channel?: string; team?: string },
    alter: (installation: Record<string, unknown>) => unknown,
  ): string => {
    const url = new URL(authorizeUrl);
    const params = url.searchParams;
    // What Slack itself would refuse at this point.
    if (`${url.origin}${url.pathname}` !== `${base}/oauth/v2/authorize`) {
      throw new Error(`Not Slack's authorization address: ${url.origin}${url.pathname}`);
    }
    if (params.get('client_id') !== STUB_SLACK_APP.clientId) throw new Error('Unknown client_id.');
    if (params.get('redirect_uri') !== STUB_SLACK_APP.redirectUri)
      throw new Error('bad_redirect_uri');
    if (params.get('scope') !== 'incoming-webhook') throw new Error('Unexpected scope.');
    if (!params.get('state')) throw new Error('No state.');

    const id = randomBytes(6).toString('hex').toUpperCase();
    const installation = {
      ok: true,
      access_token: `xoxb-stub-${randomBytes(12).toString('hex')}`,
      token_type: 'bot',
      scope: 'incoming-webhook',
      bot_user_id: `U${id}`,
      app_id: 'A0STUBAPP',
      team: { id: 'T0STUBTEAM', name: choice.team ?? 'Outbox Labs' },
      authed_user: { id: 'U0STUBUSER' },
      incoming_webhook: {
        channel: choice.channel ?? '#alerts',
        channel_id: `C${id}`,
        configuration_url: 'https://outboxlabs.slack.com/services/B0STUB',
        url: `${base}/services/T0STUBTEAM/B${id}/${randomBytes(12).toString('hex')}`,
      },
    };
    const code = `stub-slack-code-${randomBytes(12).toString('hex')}`;
    grants.set(code, { installation: alter(installation), redeemed: false });
    return code;
  };

  return {
    url: base,
    approve: (authorizeUrl, choice = {}) =>
      issue(authorizeUrl, choice, (installation) => installation),
    approveReturning: (authorizeUrl, alter) => issue(authorizeUrl, {}, alter),
    exchangeRequests,
    webhookRequests,
    revokedTokens,
    lastInstallation: () => lastInstallation,
    failWebhook: (answer, times = 1) => {
      for (let i = 0; i < times; i += 1) webhookFailures.push(answer);
    },
    setRevokeFailing: (failing) => {
      revokeFailing = failing;
    },
    setRevokeHanging: (hanging) => {
      revokeHanging = hanging;
    },
    revokeAttempts: () => revokeAttempts,
    setExchangeDown: (down) => {
      exchangeDown = down;
    },
    reset: () => {
      exchangeRequests.length = 0;
      webhookRequests.length = 0;
      revokedTokens.length = 0;
      webhookFailures.length = 0;
      lastInstallation = null;
      revokeFailing = false;
      revokeHanging = false;
      revokeAttempts = 0;
      exchangeDown = false;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * Starts the stand-in for a test file, resets it before each test, and returns
 * the real Slack client pointed at it. The stub starts asynchronously, so the
 * client is handed out as a thin wrapper that builds it on first use.
 */
export function useSlackStub(): { slack: SlackClient; stub: () => SlackStub } {
  let stub: SlackStub | undefined;
  let client: SlackClient | undefined;

  const started = (): SlackStub => {
    if (!stub) throw new Error('The Slack stub has not started yet.');
    return stub;
  };
  const real = (): SlackClient => {
    client ??= createSlackClient(STUB_SLACK_APP, {
      apiBaseUrl: started().url,
      // Half a second instead of five, so a test of a hanging Slack is quick.
      revokeTimeoutMs: 500,
    });
    return client;
  };

  beforeAll(async () => {
    stub = await startSlackStub();
  });
  beforeEach(() => {
    started().reset();
  });
  afterAll(async () => {
    await stub?.close();
  });

  return {
    slack: {
      authorizeUrl: (state) => real().authorizeUrl(state),
      exchangeCode: (code) => real().exchangeCode(code),
      postWebhook: (url, message) => real().postWebhook(url, message),
      revokeToken: (token) => real().revokeToken(token),
      isWebhookUrl: (url) => real().isWebhookUrl(url),
    },
    stub: started,
  };
}
