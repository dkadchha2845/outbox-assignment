import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { dataOf } from '../../helpers/http.js';
import { useSlackStub } from '../../helpers/slack-stub.js';

describe('GET /api/slack/status', () => {
  const { slack, stub } = useSlackStub();
  const { app, db } = useTestApp({ overrides: { slack } });

  const connect = async (agent: TestAgent, choice?: { channel?: string; team?: string }) => {
    const started = await agent.get('/api/slack/connect');
    const url = started.headers.location ?? '';
    const code = stub().approve(url, choice);
    await agent
      .get('/api/slack/callback')
      .query({ code, state: new URL(url).searchParams.get('state') });
  };

  it('says "not connected" for a user who has not connected', async () => {
    const { agent } = await loginAs(app);

    const response = await agent.get('/api/slack/status');

    expect(response.status).toBe(200);
    expect(dataOf(response)).toEqual({ configured: true, connected: false });
  });

  it('describes an active connection: workspace, channel, and since when', async () => {
    const { agent } = await loginAs(app);
    const before = Date.now();
    await connect(agent, { team: 'Outbox Labs', channel: '#reachinbox-alerts' });

    const status = dataOf<Record<string, unknown>>(await agent.get('/api/slack/status'));

    expect(status).toEqual({
      configured: true,
      connected: true,
      status: 'active',
      teamName: 'Outbox Labs',
      channelName: '#reachinbox-alerts',
      connectedAt: expect.any(String) as string,
      lastNotifiedAt: null,
      lastError: null,
    });
    expect(new Date(status.connectedAt as string).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('says so when Slack has stopped accepting the webhook, with the reason', async () => {
    const { agent, user } = await loginAs(app);
    await connect(agent);
    await db.slackConnection.update({
      where: { userId: user.id },
      data: { status: 'REVOKED', lastError: 'no_service' },
    });

    expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
      connected: true,
      status: 'revoked',
      lastError: 'no_service',
    });
  });

  it('reports the last alert sent', async () => {
    const { agent, user } = await loginAs(app);
    await connect(agent);
    const notifiedAt = new Date('2026-10-07T10:00:03.000Z');
    await db.slackConnection.update({
      where: { userId: user.id },
      data: { lastNotifiedAt: notifiedAt },
    });

    expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
      lastNotifiedAt: notifiedAt.toISOString(),
    });
  });

  it('never includes the webhook address, the token, or anything else it was not asked for', async () => {
    const { agent } = await loginAs(app);
    await connect(agent);
    const issued = stub().lastInstallation();

    const response = await agent.get('/api/slack/status');

    expect(Object.keys(dataOf<object>(response)).sort()).toEqual([
      'channelName',
      'configured',
      'connected',
      'connectedAt',
      'lastError',
      'lastNotifiedAt',
      'status',
      'teamName',
    ]);
    expect(response.text).not.toContain(issued?.webhookUrl);
    expect(response.text).not.toContain(issued?.accessToken);
    expect(response.text).not.toMatch(/v1:|xoxb|\/services\//);
  });

  it("shows each user their own connection and nothing of anyone else's", async () => {
    const { alice, bob } = await twoUsers(app);
    await connect(alice.agent, { channel: '#alice-only' });

    const bobs = await bob.agent.get('/api/slack/status');

    expect(dataOf(bobs)).toEqual({ configured: true, connected: false });
    expect(bobs.text).not.toContain('alice');
    expect(dataOf(await alice.agent.get('/api/slack/status'))).toMatchObject({
      channelName: '#alice-only',
    });
  });

  it('does not ask Slack anything: it is our own record', async () => {
    const { agent } = await loginAs(app);
    await connect(agent);
    const requestsBefore = stub().exchangeRequests.length;

    await agent.get('/api/slack/status');
    await agent.get('/api/slack/status');

    expect(stub().exchangeRequests).toHaveLength(requestsBefore);
    expect(stub().webhookRequests).toEqual([]);
    expect(stub().revokedTokens).toEqual([]);
  });

  it('needs a signed-in user', async () => {
    expect((await request(app).get('/api/slack/status')).status).toBe(401);
  });
});

describe('GET /api/slack/status when Slack is not configured on the server', () => {
  const { app } = useTestApp();

  it('says so, so that the dashboard can explain instead of offering a button that cannot work', async () => {
    const { agent } = await loginAs(app);

    expect(dataOf(await agent.get('/api/slack/status'))).toEqual({
      configured: false,
      connected: false,
    });
  });
});
