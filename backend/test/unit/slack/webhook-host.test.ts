import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSlackClient } from '../../../src/modules/slack/client.js';

/**
 * The webhook address comes from an API response and is later POSTed to by a
 * background worker. If the application would post to any address it was
 * given, whoever could influence that address could make our server send
 * requests wherever they liked. So it posts only to Slack's webhook host.
 *
 * This is the client as production builds it: no base URL override.
 */

const credentials = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'https://app.example.com/api/slack/callback',
};

describe('which webhook addresses the Slack client will use', () => {
  const client = createSlackClient(credentials);

  it("accepts an address on Slack's webhook host", () => {
    expect(
      client.isWebhookUrl(
        'https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX',
      ),
    ).toBe(true);
  });

  it.each([
    ['another site', 'https://evil.example/services/T0/B0/x'],
    ['plain http', 'http://hooks.slack.com/services/T0/B0/x'],
    [
      "a host that only starts with Slack's",
      'https://hooks.slack.com.evil.example/services/T0/B0/x',
    ],
    ["a host that only ends with Slack's", 'https://evilhooks.slack.com/services/T0/B0/x'],
    ["Slack's host used as a username", 'https://hooks.slack.com@evil.example/services/T0/B0/x'],
    ['another port', 'https://hooks.slack.com:8443/services/T0/B0/x'],
    ['the main Slack site', 'https://slack.com/services/T0/B0/x'],
    ['a local address', 'http://127.0.0.1:6379/'],
    ['the cloud metadata address', 'http://169.254.169.254/latest/meta-data/'],
    ['a file', 'file:///etc/passwd'],
    ["Slack's host with nothing after it", 'https://hooks.slack.com/'],
    ['something that is not an address', 'hooks.slack.com/services/x'],
    ['nothing', ''],
  ])('refuses %s', (_name, url) => {
    expect(client.isWebhookUrl(url)).toBe(false);
  });

  describe('at the moment of posting', () => {
    let server: Server;
    let localUrl: string;
    let requests = 0;

    beforeAll(async () => {
      server = createServer((_req, res) => {
        requests += 1;
        res.end('ok');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      localUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/services/T0/B0/x`;
    });
    afterAll(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    it('checks the address again and sends nothing to one that is not Slack, whatever was stored', async () => {
      // As if a row had been tampered with after it was written.
      const outcome = await client.postWebhook(localUrl, { text: 'hello' });

      expect(outcome).toEqual({ kind: 'revoked', detail: 'webhook_not_on_slack' });
      expect(requests).toBe(0);
    });
  });
});

describe('with a stand-in for Slack (tests only)', () => {
  it('accepts webhooks on the stand-in and nowhere else, including the real Slack', () => {
    const client = createSlackClient(credentials, { apiBaseUrl: 'http://127.0.0.1:4999' });

    expect(client.isWebhookUrl('http://127.0.0.1:4999/services/T0/B0/x')).toBe(true);
    expect(client.isWebhookUrl('http://127.0.0.1:5000/services/T0/B0/x')).toBe(false);
    expect(client.isWebhookUrl('https://hooks.slack.com/services/T0/B0/x')).toBe(false);
  });
});
