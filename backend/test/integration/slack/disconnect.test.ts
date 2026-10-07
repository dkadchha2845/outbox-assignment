import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { dataOf } from '../../helpers/http.js';
import { useSlackStub } from '../../helpers/slack-stub.js';

describe('POST /api/slack/disconnect', () => {
  const { slack, stub } = useSlackStub();
  const { app, db, logs } = useTestApp({ overrides: { slack } });

  const connect = async (agent: TestAgent, choice?: { channel?: string }) => {
    const started = await agent.get('/api/slack/connect');
    const url = started.headers.location ?? '';
    const code = stub().approve(url, choice);
    await agent
      .get('/api/slack/callback')
      .query({ code, state: new URL(url).searchParams.get('state') });
    const issued = stub().lastInstallation();
    if (!issued) throw new Error('the stub issued no installation');
    return issued;
  };

  it('revokes the installation at Slack and deletes the connection', async () => {
    const { agent, user } = await loginAs(app);
    const issued = await connect(agent);

    const response = await agent.post('/api/slack/disconnect');

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    // Slack was told, with the token that was stored encrypted.
    expect(stub().revokedTokens).toEqual([issued.accessToken]);
    // And nothing of the connection is left, secrets included.
    expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(0);
    expect(dataOf(await agent.get('/api/slack/status'))).toEqual({
      configured: true,
      connected: false,
    });
  });

  it('records who disconnected', async () => {
    const { agent, user } = await loginAs(app);
    await connect(agent);

    await agent.post('/api/slack/disconnect');

    expect(
      await db.auditLog.count({ where: { action: 'SLACK_DISCONNECTED', userId: user.id } }),
    ).toBe(1);
    expect(logs.byEvent('SLACK_DISCONNECTED')).toMatchObject([{ userId: user.id }]);
  });

  it('can be repeated: the second time there is nothing to do, and that is fine', async () => {
    const { agent } = await loginAs(app);
    await connect(agent);

    const responses = [
      await agent.post('/api/slack/disconnect'),
      await agent.post('/api/slack/disconnect'),
      await agent.post('/api/slack/disconnect'),
    ];

    expect(responses.map((response) => response.status)).toEqual([204, 204, 204]);
    expect(stub().revokeAttempts()).toBe(1);
    expect(await db.auditLog.count({ where: { action: 'SLACK_DISCONNECTED' } })).toBe(1);
  });

  it('answers 204 for a user who was never connected, without calling Slack', async () => {
    const { agent } = await loginAs(app);

    const response = await agent.post('/api/slack/disconnect');

    expect(response.status).toBe(204);
    expect(stub().revokeAttempts()).toBe(0);
  });

  describe('when the revoke does not go through', () => {
    it('still deletes the connection if Slack refuses', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);
      stub().setRevokeFailing(true);

      const response = await agent.post('/api/slack/disconnect');

      expect(response.status).toBe(204);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(0);
      expect(logs.byEvent('SLACK_REVOKE_FAILED')).toMatchObject([
        { userId: user.id, reason: 'invalid_auth', level: 'warn' },
      ]);
    });

    it('still deletes the connection, without a long wait, if Slack never answers', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);
      stub().setRevokeHanging(true);
      const startedAt = Date.now();

      const response = await agent.post('/api/slack/disconnect');

      expect(response.status).toBe(204);
      expect(Date.now() - startedAt).toBeLessThan(3000);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(0);
      expect(logs.byEvent('SLACK_REVOKE_FAILED')).toMatchObject([{ reason: 'slack_unreachable' }]);
    });

    it('still deletes the connection if the stored token can no longer be read', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);
      await db.slackConnection.update({
        where: { userId: user.id },
        data: { accessTokenEncrypted: 'v1:AAAA:AAAA:AAAA' },
      });

      const response = await agent.post('/api/slack/disconnect');

      expect(response.status).toBe(204);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(0);
      expect(logs.byEvent('SLACK_REVOKE_FAILED')).toMatchObject([
        { reason: 'stored_token_unreadable' },
      ]);
    });

    it('logs no token, whatever happened', async () => {
      const { agent } = await loginAs(app);
      const issued = await connect(agent);
      stub().setRevokeFailing(true);

      await agent.post('/api/slack/disconnect');

      expect(logs.raw()).not.toContain(issued.accessToken);
      expect(logs.raw()).not.toContain(issued.webhookUrl);
    });
  });

  describe('reconnecting', () => {
    it('works after a disconnect, as a new connection', async () => {
      const { agent, user } = await loginAs(app);
      const first = await connect(agent, { channel: '#first' });
      await agent.post('/api/slack/disconnect');

      const second = await connect(agent, { channel: '#second' });

      expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
        connected: true,
        status: 'active',
        channelName: '#second',
      });
      expect(second.webhookUrl).not.toBe(first.webhookUrl);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(1);
    });

    it('without disconnecting first replaces the channel, and the old secrets with it', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent, { channel: '#old' });
      const before = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });

      await connect(agent, { channel: '#new' });

      const after = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });
      expect(await db.slackConnection.count()).toBe(1);
      expect(after.channelName).toBe('#new');
      expect(after.id).toBe(before.id);
      expect(after.webhookUrlEncrypted).not.toBe(before.webhookUrlEncrypted);
      expect(after.accessTokenEncrypted).not.toBe(before.accessTokenEncrypted);
    });

    it('clears a revoked state: a fresh connection is active again', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);
      await db.slackConnection.update({
        where: { userId: user.id },
        data: { status: 'REVOKED', lastError: 'no_service', lastNotifiedAt: new Date() },
      });

      await connect(agent);

      expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
        status: 'active',
        lastError: null,
        lastNotifiedAt: null,
      });
    });
  });

  describe('who may', () => {
    it("leaves other users' connections alone", async () => {
      const { alice, bob } = await twoUsers(app);
      await connect(alice.agent, { channel: '#alice' });
      const bobs = await connect(bob.agent, { channel: '#bob' });

      await bob.agent.post('/api/slack/disconnect');

      expect(dataOf(await alice.agent.get('/api/slack/status'))).toMatchObject({
        connected: true,
        channelName: '#alice',
      });
      expect(stub().revokedTokens).toEqual([bobs.accessToken]);
    });

    it('needs a signed-in user', async () => {
      const response = await request(app).post('/api/slack/disconnect');

      expect(response.status).toBe(401);
    });

    it('cannot be done with a GET, so a link or an image cannot trigger it', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);

      const response = await agent.get('/api/slack/disconnect');

      expect(response.status).toBe(404);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(1);
    });

    it('is refused from another site, like every write', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);

      const response = await agent
        .post('/api/slack/disconnect')
        .set('Origin', 'https://evil.example');

      expect(response.status).toBe(403);
      expect(await db.slackConnection.count({ where: { userId: user.id } })).toBe(1);
    });
  });
});

describe('POST /api/slack/disconnect when Slack is no longer configured on the server', () => {
  const { slack, stub } = useSlackStub();
  // Two servers on the same database and session store: one with Slack
  // credentials, one without.
  const configured = useTestApp({ overrides: { slack } });
  const unconfigured = useTestApp();

  it('still lets a user remove a connection made while it was', async () => {
    const email = 'was.connected@example.com';
    const there = await loginAs(configured.app, { email });
    const started = await there.agent.get('/api/slack/connect');
    const url = started.headers.location ?? '';
    await there.agent
      .get('/api/slack/callback')
      .query({ code: stub().approve(url), state: new URL(url).searchParams.get('state') });
    expect(await configured.db.slackConnection.count({ where: { userId: there.user.id } })).toBe(1);

    // The same user, on the server that has no credentials.
    const here = await loginAs(unconfigured.app, { email });
    const response = await here.agent.post('/api/slack/disconnect');

    expect(here.user.id).toBe(there.user.id);
    expect(response.status).toBe(204);
    expect(await configured.db.slackConnection.count({ where: { userId: there.user.id } })).toBe(0);
    // It could not ask Slack to revoke, having no way to talk to Slack.
    expect(stub().revokeAttempts()).toBe(0);
  });
});
