import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import { createSecretBox, DecryptionError } from '../../../src/lib/crypto.js';
import type { SlackInstallation } from '../../../src/modules/slack/client.js';
import { createSlackRepository } from '../../../src/modules/slack/slack.repository.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { createUser } from '../../helpers/factories.js';
import { useSlackStub } from '../../helpers/slack-stub.js';

/**
 * How a Slack connection is kept. Its webhook address and its access token
 * are secrets: anyone holding the webhook address can post to the channel.
 */
describe('storing a Slack connection', () => {
  const { slack, stub } = useSlackStub();
  const { app, db, config, logs } = useTestApp({ overrides: { slack } });
  const secrets = createSecretBox(config.encryptionKey);
  const repository = createSlackRepository(db, secrets);

  const connect = async (agent: TestAgent) => {
    const started = await agent.get('/api/slack/connect');
    const url = started.headers.location ?? '';
    const code = stub().approve(url);
    await agent
      .get('/api/slack/callback')
      .query({ code, state: new URL(url).searchParams.get('state') });
    const installation = stub().lastInstallation();
    if (!installation) throw new Error('the stub issued no installation');
    return installation;
  };

  const installation = (overrides: Partial<SlackInstallation> = {}): SlackInstallation => ({
    teamId: 'T1',
    teamName: 'Outbox Labs',
    channelId: 'C1',
    channelName: '#alerts',
    scope: 'incoming-webhook',
    webhookUrl: 'https://hooks.slack.com/services/T1/B1/the-secret-part',
    accessToken: 'xoxb-the-access-token',
    ...overrides,
  });

  describe('in the database', () => {
    it('holds the webhook address and the token as ciphertext, not as text', async () => {
      const { agent, user } = await loginAs(app);
      const issued = await connect(agent);

      // The row exactly as PostgreSQL has it.
      const [raw] = await db.$queryRaw<Record<string, unknown>[]>`
        SELECT * FROM slack_connections WHERE user_id = ${user.id}::uuid`;

      expect(raw?.webhook_url_encrypted).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]+$/);
      expect(raw?.access_token_encrypted).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]+$/);
      // Not the secret, not any recognizable part of it, in any column.
      const everything = JSON.stringify(raw);
      expect(everything).not.toContain(issued.webhookUrl);
      expect(everything).not.toContain(issued.accessToken);
      expect(everything).not.toContain('/services/');
      expect(everything).not.toContain('xoxb-');
      expect(everything).not.toContain(Buffer.from(issued.accessToken).toString('base64'));
    });

    it('can be read back by the application, with the key', async () => {
      const { agent, user } = await loginAs(app);
      const issued = await connect(agent);

      expect(await repository.readSecrets(user.id)).toMatchObject({
        status: 'ACTIVE',
        webhookUrl: issued.webhookUrl,
        accessToken: issued.accessToken,
      });
    });

    it('cannot be read with a different key', async () => {
      const { agent, user } = await loginAs(app);
      await connect(agent);
      const wrongKey = createSlackRepository(db, createSecretBox(Buffer.alloc(32, 99)));

      await expect(wrongKey.readSecrets(user.id)).rejects.toBeInstanceOf(DecryptionError);
    });

    it('encrypts the same secret differently every time', async () => {
      const user = await createUser(db);
      await repository.save(user.id, installation(), { ip: null });
      const first = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });

      await repository.save(user.id, installation(), { ip: null });
      const second = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });

      expect(second.webhookUrlEncrypted).not.toBe(first.webhookUrlEncrypted);
      expect(second.accessTokenEncrypted).not.toBe(first.accessTokenEncrypted);
    });

    it("does not decrypt in another user's row: a copied ciphertext is useless there", async () => {
      const [alice, bob] = [await createUser(db), await createUser(db)];
      await repository.save(
        alice.id,
        installation({ webhookUrl: 'https://hooks.slack.com/services/A/A/alice' }),
        { ip: null },
      );
      await repository.save(bob.id, installation(), { ip: null });
      const alices = await db.slackConnection.findUniqueOrThrow({ where: { userId: alice.id } });

      // Someone with write access to the database points Bob's alerts at Alice's channel.
      await db.slackConnection.update({
        where: { userId: bob.id },
        data: { webhookUrlEncrypted: alices.webhookUrlEncrypted },
      });

      await expect(repository.readSecrets(bob.id)).rejects.toBeInstanceOf(DecryptionError);
    });

    it('does not decrypt in the other column of its own row', async () => {
      const user = await createUser(db);
      await repository.save(user.id, installation(), { ip: null });
      const row = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });

      await db.slackConnection.update({
        where: { userId: user.id },
        data: { webhookUrlEncrypted: row.accessTokenEncrypted },
      });

      await expect(repository.readSecrets(user.id)).rejects.toBeInstanceOf(DecryptionError);
    });

    it('fails, and does not return garbage, when a stored value has been altered', async () => {
      const user = await createUser(db);
      await repository.save(user.id, installation(), { ip: null });
      const row = await db.slackConnection.findUniqueOrThrow({ where: { userId: user.id } });
      const altered = row.webhookUrlEncrypted.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));

      await db.slackConnection.update({
        where: { userId: user.id },
        data: { webhookUrlEncrypted: altered },
      });

      await expect(repository.readSecrets(user.id)).rejects.toBeInstanceOf(DecryptionError);
    });
  });

  describe('what leaves the repository', () => {
    it('gives callers that only want to know about the connection nothing secret', async () => {
      const user = await createUser(db);
      const saved = await repository.save(user.id, installation(), { ip: null });
      const found = await repository.find(user.id);

      for (const connection of [saved, found]) {
        expect(Object.keys(connection ?? {}).sort()).toEqual([
          'channelId',
          'channelName',
          'createdAt',
          'id',
          'lastError',
          'lastNotifiedAt',
          'scope',
          'status',
          'teamId',
          'teamName',
          'userId',
        ]);
        expect(JSON.stringify(connection)).not.toMatch(/the-secret-part|xoxb|v1:/);
      }
    });

    it("returns only the user's own connection", async () => {
      const [alice, bob] = [await createUser(db), await createUser(db)];
      await repository.save(alice.id, installation({ channelName: '#alice' }), { ip: null });

      expect(await repository.find(bob.id)).toBeNull();
      expect(await repository.readSecrets(bob.id)).toBeNull();
      expect((await repository.find(alice.id))?.channelName).toBe('#alice');
    });
  });

  describe("a webhook address that is not Slack's", () => {
    it.each([
      ['on another site', 'https://evil.example/services/T0/B0/x'],
      ['on a local address', 'http://127.0.0.1:6379/'],
      ['that is not an address at all', 'not a url'],
    ])('is refused before anything is stored: %s', async (_name, url) => {
      const { agent } = await loginAs(app);
      const started = await agent.get('/api/slack/connect');
      const authorizeUrl = started.headers.location ?? '';
      const code = stub().approveReturning(authorizeUrl, (answer) => ({
        ...answer,
        incoming_webhook: { ...(answer.incoming_webhook as object), url },
      }));

      const response = await agent
        .get('/api/slack/callback')
        .query({ code, state: new URL(authorizeUrl).searchParams.get('state') });

      expect(response.headers.location).toBe(
        'http://localhost:5173/?slack=error&reason=invalid_webhook',
      );
      expect(await db.slackConnection.count()).toBe(0);
      // And the address it was given is not repeated in the log.
      expect(logs.raw()).not.toContain('evil.example');
    });
  });

  describe('the log', () => {
    it('never holds a webhook address or a token, on connecting or on reading them back', async () => {
      const { alice, bob } = await twoUsers(app);
      const first = await connect(alice.agent);
      const second = await connect(bob.agent);
      await repository.readSecrets(alice.user.id);

      const logged = logs.raw();
      for (const secret of [
        first.webhookUrl,
        first.accessToken,
        second.webhookUrl,
        second.accessToken,
      ]) {
        expect(logged).not.toContain(secret);
      }
      expect(logged).not.toMatch(/xoxb-|\/services\//);
    });
  });
});
