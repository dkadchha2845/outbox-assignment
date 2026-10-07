import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { useSlackStub } from '../../helpers/slack-stub.js';

describe('POST /api/slack/test', () => {
  const { slack, stub } = useSlackStub();
  const { app, db, logs } = useTestApp({ overrides: { slack } });

  const connect = async (agent: TestAgent, channel = '#alerts') => {
    const started = await agent.get('/api/slack/connect');
    const url = started.headers.location ?? '';
    const code = stub().approve(url, { channel });
    await agent
      .get('/api/slack/callback')
      .query({ code, state: new URL(url).searchParams.get('state') });
    const issued = stub().lastInstallation();
    if (!issued) throw new Error('the stub issued no installation');
    return issued;
  };

  it('posts one message, which says it is a test, to the channel the user connected', async () => {
    const { agent } = await loginAs(app);
    const issued = await connect(agent);
    const before = Date.now();

    const response = await agent.post('/api/slack/test');

    expect(response.status).toBe(200);
    expect(dataOf(response)).toEqual({ sent: true });
    expect(stub().webhookRequests).toHaveLength(1);
    const [message] = stub().webhookRequests;
    expect(`${stub().url}${message?.path}`).toBe(issued.webhookUrl);
    expect(message?.body.text).toContain('This is a test message.');
    expect(message?.body.blocks).toHaveLength(1);

    // The dashboard can show when Slack last heard from us.
    const status = dataOf<{ lastNotifiedAt: string; lastError: string | null }>(
      await agent.get('/api/slack/status'),
    );
    expect(new Date(status.lastNotifiedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(status.lastError).toBeNull();
  });

  it('answers 409 and calls nobody when the user has not connected Slack', async () => {
    const { agent } = await loginAs(app);

    const response = await agent.post('/api/slack/test');

    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('SLACK_NOT_CONNECTED');
    expect(stub().webhookRequests).toEqual([]);
  });

  it("posts to the caller's own channel, never to another user's", async () => {
    const { alice, bob } = await twoUsers(app);
    const alices = await connect(alice.agent, '#alice');
    await connect(bob.agent, '#bob');

    await alice.agent.post('/api/slack/test');

    expect(stub().webhookRequests.map((message) => `${stub().url}${message.path}`)).toEqual([
      alices.webhookUrl,
    ]);
  });

  it("answers 409 for a user with no connection even when another user's is active", async () => {
    const { alice, bob } = await twoUsers(app);
    await connect(alice.agent);

    const response = await bob.agent.post('/api/slack/test');

    expect(response.status).toBe(409);
    expect(stub().webhookRequests).toEqual([]);
  });

  it('answers 502 and marks the connection revoked when Slack says the webhook is gone', async () => {
    const { agent } = await loginAs(app);
    await connect(agent);
    stub().failWebhook({ status: 404, body: 'no_service' });

    const response = await agent.post('/api/slack/test');

    expect(response.status).toBe(502);
    expect(errorOf(response).code).toBe('SLACK_ERROR');
    expect(errorOf(response).message).toContain('reconnect');
    expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
      connected: true,
      status: 'revoked',
      lastError: 'no_service',
    });

    // And from then on it does not try: the user is told to reconnect.
    const again = await agent.post('/api/slack/test');
    expect(again.status).toBe(409);
    expect(errorOf(again).code).toBe('SLACK_NOT_CONNECTED');
    expect(stub().webhookRequests).toHaveLength(1);
  });

  it('answers 502 and keeps the connection active when Slack is only having a bad moment', async () => {
    const { agent } = await loginAs(app);
    await connect(agent);
    stub().failWebhook({ status: 503, body: 'internal_error' });

    const response = await agent.post('/api/slack/test');

    expect(response.status).toBe(502);
    expect(errorOf(response).code).toBe('SLACK_ERROR');
    // One try. A person is waiting for the answer; they can press the button again.
    expect(stub().webhookRequests).toHaveLength(1);
    expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
      status: 'active',
      lastError: 'internal_error',
    });

    // Pressing it again works, and clears the error.
    expect((await agent.post('/api/slack/test')).status).toBe(200);
    expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({ lastError: null });
  });

  it('answers 409 and says to reconnect when the stored address can no longer be read', async () => {
    const { agent, user } = await loginAs(app);
    await connect(agent);
    // What is left after ENCRYPTION_KEY changes: ciphertext nobody can open.
    const row = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });
    const [other] = await db.$queryRaw<{ id: string }[]>`SELECT gen_random_uuid()::text AS id`;
    await db.slackConnection.update({
      where: { userId: user.id },
      data: { id: other?.id ?? row.id },
    });

    const response = await agent.post('/api/slack/test');

    expect(response.status).toBe(409);
    expect(errorOf(response).code).toBe('SLACK_NOT_CONNECTED');
    expect(errorOf(response).message).toContain('Reconnect');
    expect(stub().webhookRequests).toEqual([]);
  });

  it('gives nothing away in the response or the log when Slack refuses', async () => {
    const { agent } = await loginAs(app);
    const issued = await connect(agent);
    stub().failWebhook({ status: 400, body: `invalid_payload at ${issued.webhookUrl}` });

    const response = await agent.post('/api/slack/test');

    expect(response.status).toBe(502);
    expect(JSON.stringify(response.body)).not.toContain('/services/');
    expect(logs.raw()).not.toContain(issued.webhookUrl);
    // What Slack said is not a plain error code, so it is not repeated anywhere.
    expect(dataOf<{ lastError: string }>(await agent.get('/api/slack/status')).lastError).toBe(
      'http_400',
    );
  });

  it('requires a session', async () => {
    const response = await request(app).post('/api/slack/test');

    expect(response.status).toBe(401);
    expect(stub().webhookRequests).toEqual([]);
  });

  it('cannot be triggered with a GET', async () => {
    const { agent } = await loginAs(app);
    await connect(agent);

    const response = await agent.get('/api/slack/test');

    expect(response.status).toBe(404);
    expect(stub().webhookRequests).toEqual([]);
  });
});
