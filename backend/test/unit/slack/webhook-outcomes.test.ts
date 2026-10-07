import { describe, expect, it } from 'vitest';
import { createSlackClient } from '../../../src/modules/slack/client.js';
import { STUB_SLACK_APP, useSlackStub } from '../../helpers/slack-stub.js';

/**
 * How the Slack client reads each answer an incoming webhook can give. The
 * answers are the ones in Slack's documentation of incoming webhook errors,
 * served by the local stand-in over real HTTP.
 */
describe('posting to a webhook', () => {
  const { slack, stub } = useSlackStub();
  const webhook = () => `${stub().url}/services/T0STUBTEAM/B0HOOK/secret-part`;
  const post = () => slack.postWebhook(webhook(), { text: 'hello', blocks: [{ type: 'divider' }] });

  it('posts the message as JSON and reads "ok" as sent', async () => {
    expect(await post()).toEqual({ kind: 'sent' });

    expect(stub().webhookRequests).toEqual([
      {
        path: '/services/T0STUBTEAM/B0HOOK/secret-part',
        body: { text: 'hello', blocks: [{ type: 'divider' }] },
      },
    ]);
  });

  describe('try again later', () => {
    it('for 429, after the pause Slack asks for', async () => {
      stub().failWebhook({ status: 429, body: 'rate_limited', retryAfter: 30 });

      expect(await post()).toEqual({ kind: 'retry', retryAfterMs: 30_000, detail: 'rate_limited' });
    });

    it('for 429 with no pause stated', async () => {
      stub().failWebhook({ status: 429, body: '' });

      expect(await post()).toEqual({ kind: 'retry', retryAfterMs: null, detail: 'rate_limited' });
    });

    it.each([500, 502, 503])('for a %i from Slack', async (status) => {
      stub().failWebhook({ status, body: 'internal_error' });

      expect(await post()).toEqual({ kind: 'retry', retryAfterMs: null, detail: 'internal_error' });
    });

    it('when Slack cannot be reached at all', async () => {
      const nowhere = createSlackClient(STUB_SLACK_APP, { apiBaseUrl: 'http://127.0.0.1:1' });

      expect(
        await nowhere.postWebhook('http://127.0.0.1:1/services/T/B/x', { text: 'hello' }),
      ).toEqual({
        kind: 'retry',
        retryAfterMs: null,
        detail: 'slack_unreachable',
      });
    });
  });

  describe('the webhook is gone: stop using it', () => {
    it.each([
      [404, 'no_service'],
      [410, 'channel_is_archived'],
      [403, 'action_prohibited'],
      [403, 'invalid_token'],
      [404, 'channel_not_found'],
      [400, 'no_active_hooks'],
      [400, 'team_disabled'],
      [403, 'posting_to_general_channel_denied'],
    ])('for %i %s', async (status, body) => {
      stub().failWebhook({ status, body });

      expect(await post()).toEqual({ kind: 'revoked', detail: body });
    });
  });

  describe('this message was refused: the webhook may be fine', () => {
    it.each([
      [400, 'invalid_payload'],
      [400, 'no_text'],
      [400, 'too_many_attachments'],
    ])('for %i %s', async (status, body) => {
      stub().failWebhook({ status, body });

      expect(await post()).toEqual({ kind: 'rejected', detail: body });
    });
  });

  it("does not repeat an answer that is not one of Slack's short error codes", async () => {
    stub().failWebhook({
      status: 400,
      body: '<html><body>Bad Gateway from some proxy</body></html>',
    });

    expect(await post()).toEqual({ kind: 'rejected', detail: 'http_400' });
  });
});
