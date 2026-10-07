import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import { slackStateKey } from '../../../src/modules/slack/slack.service.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { STUB_SLACK_APP, useSlackStub } from '../../helpers/slack-stub.js';

/**
 * The Slack connect flow, with the application's real Slack client talking
 * over HTTP to a local stand-in for Slack (test/helpers/slack-stub.ts).
 *
 * What this proves: the requests are shaped as intended, and every way the
 * flow can go wrong is handled. What it does not prove: that Slack itself
 * accepts those requests. That takes a real workspace, and is recorded in
 * docs/QA_CHECKLIST.md.
 */

const DASHBOARD = 'http://localhost:5173';

describe('connecting Slack', () => {
  const { slack, stub } = useSlackStub();
  const { app, db, redis, logs } = useTestApp({ overrides: { slack } });

  /** Starts a connection as a signed-in user and returns where the browser was sent. */
  const begin = async (agent: TestAgent) => {
    const response = await agent.get('/api/slack/connect');
    const url = response.headers.location ?? '';
    return { response, url, state: new URL(url).searchParams.get('state') ?? '' };
  };

  /** The whole flow: start, approve on "Slack", come back with the code. */
  const connect = async (agent: TestAgent, choice?: { channel?: string; team?: string }) => {
    const { url, state } = await begin(agent);
    const code = stub().approve(url, choice);
    return agent.get('/api/slack/callback').query({ code, state });
  };

  describe('GET /api/slack/connect', () => {
    it('sends the browser to Slack with the client ID, the one scope, the redirect address, and a state', async () => {
      const { agent } = await loginAs(app);

      const { response, url } = await begin(agent);

      expect(response.status).toBe(302);
      const target = new URL(url);
      expect(`${target.origin}${target.pathname}`).toBe(`${stub().url}/oauth/v2/authorize`);
      expect(Object.fromEntries(target.searchParams)).toEqual({
        client_id: STUB_SLACK_APP.clientId,
        scope: 'incoming-webhook',
        redirect_uri: STUB_SLACK_APP.redirectUri,
        state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) as string,
      });
      // The client secret has no business in a URL.
      expect(url).not.toContain(STUB_SLACK_APP.clientSecret);
    });

    it('remembers the state on the server, against the user, for ten minutes', async () => {
      const { agent, user } = await loginAs(app);

      const { state } = await begin(agent);

      expect(await redis.get(slackStateKey(state))).toBe(user.id);
      const ttl = await redis.ttl(slackStateKey(state));
      expect(ttl).toBeGreaterThan(590);
      expect(ttl).toBeLessThanOrEqual(600);
    });

    it('gives every attempt a different state', async () => {
      const { agent } = await loginAs(app);

      const states = [(await begin(agent)).state, (await begin(agent)).state];

      expect(new Set(states).size).toBe(2);
    });

    it('needs a signed-in user', async () => {
      const response = await request(app).get('/api/slack/connect');

      expect(response.status).toBe(401);
      expect(await redis.keys('slack:state:*')).toEqual([]);
    });
  });

  describe('a successful connection', () => {
    it('exchanges the code, stores the connection, and sends the browser back to the dashboard', async () => {
      const { agent, user } = await loginAs(app);

      const response = await connect(agent, { channel: '#reachinbox-alerts', team: 'Outbox Labs' });

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=connected`);
      expect(
        await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } }),
      ).toMatchObject({
        teamId: 'T0STUBTEAM',
        teamName: 'Outbox Labs',
        channelName: '#reachinbox-alerts',
        scope: 'incoming-webhook',
        status: 'ACTIVE',
      });
    });

    it('authenticates to Slack with the client secret in a header, and sends the same redirect address', async () => {
      const { agent } = await loginAs(app);

      await connect(agent);

      expect(stub().exchangeRequests).toEqual([
        {
          code: expect.stringMatching(/^stub-slack-code-/) as string,
          redirectUri: STUB_SLACK_APP.redirectUri,
          basicAuth: `${STUB_SLACK_APP.clientId}:${STUB_SLACK_APP.clientSecret}`,
          secretInBody: false,
        },
      ]);
    });

    it('works when the callback arrives without the session cookie, as it does through a tunnel', async () => {
      const { agent, user } = await loginAs(app);
      const { url, state } = await begin(agent);
      const code = stub().approve(url);

      // A different host: the browser does not send the dashboard's cookie.
      const response = await request(app).get('/api/slack/callback').query({ code, state });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=connected`);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(1);
    });

    it('records who connected what, without any secret', async () => {
      const { agent, user } = await loginAs(app);

      await connect(agent);

      const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'SLACK_CONNECTED' } });
      expect(audit).toMatchObject({ userId: user.id, entityType: 'slack_connection' });
      expect(audit.metadata).toEqual({
        teamId: 'T0STUBTEAM',
        channelId: expect.any(String) as string,
      });
      expect(logs.byEvent('SLACK_CONNECTED')).toMatchObject([
        { userId: user.id, teamName: 'Outbox Labs' },
      ]);
    });

    it('connects each user to their own workspace', async () => {
      const { alice, bob } = await twoUsers(app);

      await connect(alice.agent, { channel: '#alice' });
      await connect(bob.agent, { channel: '#bob' });

      const rows = await db.slackConnection.findMany({ orderBy: { channelName: 'asc' } });
      expect(rows.map((row) => [row.userId, row.channelName])).toEqual([
        [alice.user.id, '#alice'],
        [bob.user.id, '#bob'],
      ]);
    });
  });

  describe('the state', () => {
    it('works once: the same callback a second time is refused', async () => {
      const { agent } = await loginAs(app);
      const { url, state } = await begin(agent);
      const code = stub().approve(url);
      await agent.get('/api/slack/callback').query({ code, state });

      const replay = await agent.get('/api/slack/callback').query({ code, state });

      expect(replay.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=invalid_state`);
      expect(stub().exchangeRequests).toHaveLength(1);
    });

    it('is gone once used, even if the attempt then failed', async () => {
      const { agent } = await loginAs(app);
      const { state } = await begin(agent);
      await agent.get('/api/slack/callback').query({ code: 'not-a-real-code', state });

      expect(await redis.exists(slackStateKey(state))).toBe(0);
      const retry = await agent
        .get('/api/slack/callback')
        .query({ code: 'not-a-real-code', state });
      expect(retry.headers.location).toContain('reason=invalid_state');
    });

    it.each([
      ['a state that was never issued', { state: 'A'.repeat(43) }],
      ['no state at all', {}],
      ['an empty state', { state: '' }],
      ['a state that is not even the right shape', { state: '../../etc/passwd' }],
    ])('refuses %s, without calling Slack', async (_name, query) => {
      const { agent } = await loginAs(app);
      const { url } = await begin(agent);
      const code = stub().approve(url);

      const response = await agent.get('/api/slack/callback').query({ code, ...query });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=invalid_state`);
      expect(stub().exchangeRequests).toEqual([]);
      expect(await db.slackConnection.count()).toBe(0);
    });

    it('refuses a state that has expired', async () => {
      const { agent } = await loginAs(app);
      const { url, state } = await begin(agent);
      const code = stub().approve(url);
      // Ten minutes pass.
      await redis.del(slackStateKey(state));

      const response = await agent.get('/api/slack/callback').query({ code, state });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=invalid_state`);
      expect(await db.slackConnection.count()).toBe(0);
    });

    it("attaches the workspace to the user who started the flow, not to whoever's browser finishes it", async () => {
      // An attacker starts a connection and gets a signed-in victim to open the
      // callback link. Without this check the attacker's channel would be
      // attached to the victim's account and receive the victim's alerts.
      const { alice: attacker, bob: victim } = await twoUsers(app);
      const { url, state } = await begin(attacker.agent);
      const code = stub().approve(url, { channel: '#attackers-channel' });

      const response = await victim.agent.get('/api/slack/callback').query({ code, state });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=user_mismatch`);
      expect(await db.slackConnection.count()).toBe(0);
      expect(stub().exchangeRequests).toEqual([]);
    });
  });

  describe('when it does not work out', () => {
    it('says so plainly when the user cancels on Slack', async () => {
      const { agent } = await loginAs(app);
      const { state } = await begin(agent);

      const response = await agent
        .get('/api/slack/callback')
        .query({ error: 'access_denied', state });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=access_denied`);
      expect(await db.slackConnection.count()).toBe(0);
      expect(logs.byEvent('SLACK_CONNECT_REFUSED')).toMatchObject([{ reason: 'access_denied' }]);
    });

    it('ignores a claimed cancellation that does not come with a valid state', async () => {
      const { agent } = await loginAs(app);

      const response = await agent.get('/api/slack/callback').query({ error: 'access_denied' });

      expect(response.headers.location).toContain('reason=invalid_state');
    });

    it.each([
      ['a code Slack does not recognize', (code: string) => `${code}-altered`],
      ['no code', () => undefined],
    ])('refuses %s', async (_name, alter) => {
      const { agent } = await loginAs(app);
      const { url, state } = await begin(agent);
      const code = alter(stub().approve(url));

      const response = await agent
        .get('/api/slack/callback')
        .query({ ...(code ? { code } : {}), state });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=exchange_failed`);
      expect(await db.slackConnection.count()).toBe(0);
    });

    it('refuses when Slack is down, and can be tried again from the start', async () => {
      const { agent } = await loginAs(app);
      stub().setExchangeDown(true);

      const failed = await connect(agent);
      stub().setExchangeDown(false);
      const retried = await connect(agent);

      expect(failed.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=exchange_failed`);
      expect(retried.headers.location).toBe(`${DASHBOARD}/?slack=connected`);
    });

    it('refuses an installation that came without a webhook', async () => {
      const { agent } = await loginAs(app);
      const { url, state } = await begin(agent);
      const code = stub().approveReturning(url, ({ incoming_webhook: _dropped, ...rest }) => rest);

      const response = await agent.get('/api/slack/callback').query({ code, state });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=exchange_failed`);
      expect(logs.byEvent('SLACK_CONNECT_REFUSED')[0]?.detail).toBe(
        'unexpected_response:incoming_webhook',
      );
    });

    it('never reflects anything from the query string into the redirect', async () => {
      const response = await request(app).get('/api/slack/callback').query({
        error: 'https://evil.example/',
        state: 'https://evil.example/',
        next: 'https://evil.example/',
      });

      expect(response.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=invalid_state`);
    });

    it('writes no code, state, token, or webhook address to the log', async () => {
      const { agent } = await loginAs(app);
      const { url, state } = await begin(agent);
      const code = stub().approve(url);
      await agent.get('/api/slack/callback').query({ code, state });
      const installation = stub().lastInstallation();

      const logged = logs.raw();
      expect(logged).not.toContain(code);
      expect(logged).not.toContain(state);
      expect(logged).not.toContain(installation?.accessToken);
      expect(logged).not.toContain(installation?.webhookUrl);
      expect(logged).not.toContain(STUB_SLACK_APP.clientSecret);
    });
  });
});

describe('connecting Slack when it is not configured', () => {
  const { app } = useTestApp();

  it('sends the browser back to the dashboard with a clear reason, and does not crash', async () => {
    const { agent } = await loginAs(app);

    const started = await agent.get('/api/slack/connect');
    const callback = await agent.get('/api/slack/callback').query({ code: 'x', state: 'y' });

    expect(started.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=not_configured`);
    expect(callback.headers.location).toBe(`${DASHBOARD}/?slack=error&reason=not_configured`);
  });
});
