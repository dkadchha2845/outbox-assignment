import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createSecretBox } from '../../../src/lib/crypto.js';
import {
  MAX_SENDERS_PER_USER,
  smtpPasswordContext,
  type SenderView,
} from '../../../src/modules/senders/sender.service.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { testConfig } from '../../helpers/config.js';
import { createCampaign, createSender } from '../../helpers/factories.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { testProvisioner } from '../../helpers/mailboxes.js';

const UNKNOWN_ID = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b';

describe('senders', () => {
  const provisioner = testProvisioner();
  const { app, db, config, logs } = useTestApp({ overrides: { mailboxProvisioner: provisioner } });

  describe('POST /api/senders', () => {
    it('creates a sender on a newly provisioned mailbox and returns it without credentials', async () => {
      const { agent } = await loginAs(app);

      const response = await agent.post('/api/senders').send({ displayName: '  Oliver (Sales)  ' });

      expect(response.status).toBe(201);
      const mailbox = provisioner.issued.at(-1);
      expect(dataOf(response)).toEqual({
        id: expect.any(String) as string,
        email: mailbox?.email.toLowerCase(),
        displayName: 'Oliver (Sales)',
        isDefault: true,
        isActive: true,
        limits: { hourlyLimit: 200, minDelayMs: 2000 },
        bounds: { maxHourlyLimit: 200, minDelayMs: 2000 },
      });
    });

    it('stores the SMTP password encrypted, bound to that sender', async () => {
      const { agent } = await loginAs(app);
      const created = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'Sales' }),
      );
      const mailbox = provisioner.issued.at(-1);

      const row = await db.sender.findUniqueOrThrow({ where: { id: created.id } });

      expect(row.smtpPassEncrypted).toMatch(/^v1:/);
      expect(row.smtpPassEncrypted).not.toContain(mailbox?.smtpPass);
      const secrets = createSecretBox(config.encryptionKey);
      expect(secrets.decrypt(row.smtpPassEncrypted, smtpPasswordContext(row.id))).toBe(
        mailbox?.smtpPass,
      );
      expect(() =>
        secrets.decrypt(row.smtpPassEncrypted, smtpPasswordContext(UNKNOWN_ID)),
      ).toThrow();
    });

    it('never puts SMTP credentials in a response or a log', async () => {
      const { agent } = await loginAs(app);

      const created = await agent.post('/api/senders').send({ displayName: 'Sales' });
      const listed = await agent.get('/api/senders');
      const mailbox = provisioner.issued.at(-1);

      for (const text of [created.text, listed.text, logs.raw()]) {
        expect(text).not.toContain(mailbox?.smtpPass);
        expect(text).not.toMatch(/smtpPass|smtpUser|smtpHost|v1:/);
      }
    });

    it('makes the first sender the default and later ones not', async () => {
      const { agent } = await loginAs(app);

      const first = dataOf<SenderView>(await agent.post('/api/senders').send({ displayName: 'A' }));
      const second = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'B' }),
      );

      expect(first.isDefault).toBe(true);
      expect(second.isDefault).toBe(false);
    });

    it("accepts the sender's own limits when they are stricter than the system's", async () => {
      const { agent } = await loginAs(app);

      const response = await agent
        .post('/api/senders')
        .send({ displayName: 'Slow', hourlyLimit: 50, minDelayMs: 5000 });

      expect(dataOf<SenderView>(response).limits).toEqual({ hourlyLimit: 50, minDelayMs: 5000 });
    });

    it.each([
      [{ displayName: 'Fast', hourlyLimit: 201 }, 'body.hourlyLimit', /at most 200/],
      [{ displayName: 'Fast', minDelayMs: 1999 }, 'body.minDelayMs', /at least 2000/],
    ])('rejects limits looser than the system allows: %o', async (body, path, message) => {
      const { agent } = await loginAs(app);
      const mailboxesBefore = provisioner.issued.length;

      const response = await agent.post('/api/senders').send(body);

      expect(response.status).toBe(422);
      expect(errorOf(response).details).toEqual([
        { path, message: expect.stringMatching(message) as string },
      ]);
      expect(await db.sender.count()).toBe(0);
      // Refused before a mailbox was requested from the provider.
      expect(provisioner.issued).toHaveLength(mailboxesBefore);
    });

    it.each([
      [{}, 'body.displayName'],
      [{ displayName: '   ' }, 'body.displayName'],
      [{ displayName: 'x'.repeat(101) }, 'body.displayName'],
      [{ displayName: 'A', hourlyLimit: 0 }, 'body.hourlyLimit'],
      [{ displayName: 'A', hourlyLimit: 1.5 }, 'body.hourlyLimit'],
      [{ displayName: 'A', minDelayMs: -1 }, 'body.minDelayMs'],
      [{ displayName: 'A', smtpPass: 'mine' }, 'body'],
      [{ displayName: 'A', userId: UNKNOWN_ID }, 'body'],
    ])('rejects %o', async (body, path) => {
      const { agent } = await loginAs(app);

      const response = await agent.post('/api/senders').send(body);

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe(path);
    });

    it('records an audit entry', async () => {
      const { agent, user } = await loginAs(app);

      const created = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'A' }),
      );

      const audit = await db.auditLog.findMany({ where: { action: 'SENDER_CREATED' } });
      expect(audit).toMatchObject([
        { userId: user.id, entityType: 'sender', entityId: created.id },
      ]);
    });

    it(`refuses more than ${MAX_SENDERS_PER_USER} senders for one user`, async () => {
      const { agent, user } = await loginAs(app);
      for (let i = 0; i < MAX_SENDERS_PER_USER; i += 1) await createSender(db, { userId: user.id });

      const response = await agent.post('/api/senders').send({ displayName: 'One too many' });

      expect(response.status).toBe(409);
      expect(await db.sender.count()).toBe(MAX_SENDERS_PER_USER);
    });

    it('answers 502, creates nothing, and leaks nothing, when the mailbox provider fails', async () => {
      const { agent } = await loginAs(app);
      provisioner.failNext();

      const response = await agent.post('/api/senders').send({ displayName: 'A' });

      expect(response.status).toBe(502);
      expect(errorOf(response)).toMatchObject({
        code: 'MAILBOX_PROVIDER_ERROR',
        message: 'A mailbox could not be created right now. Please try again.',
      });
      expect(response.text).not.toMatch(/ETIMEDOUT|nodemailer/);
      expect(await db.sender.count()).toBe(0);
      // The operator, unlike the client, is told what happened.
      expect(logs.raw()).toContain('ETIMEDOUT');
    });

    it('works again once the provider does', async () => {
      const { agent } = await loginAs(app);
      provisioner.failNext();
      await agent.post('/api/senders').send({ displayName: 'A' });

      const retry = await agent.post('/api/senders').send({ displayName: 'A' });

      expect(retry.status).toBe(201);
      expect(dataOf<SenderView>(retry).isDefault).toBe(true);
    });
  });

  describe('GET /api/senders', () => {
    it('lists the default first, then the rest in creation order', async () => {
      const { agent } = await loginAs(app);
      await agent.post('/api/senders').send({ displayName: 'First' });
      await agent.post('/api/senders').send({ displayName: 'Second' });
      const third = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'Third' }),
      );
      await agent.patch(`/api/senders/${third.id}`).send({ isDefault: true });

      const listed = dataOf<SenderView[]>(await agent.get('/api/senders'));

      expect(listed.map((sender) => sender.displayName)).toEqual(['Third', 'First', 'Second']);
      expect(listed.map((sender) => sender.isDefault)).toEqual([true, false, false]);
    });

    it('returns an empty list for a user with no senders', async () => {
      const { agent } = await loginAs(app);

      expect(dataOf(await agent.get('/api/senders'))).toEqual([]);
    });
  });

  describe('PATCH /api/senders/:id', () => {
    const withSender = async () => {
      const { agent, user } = await loginAs(app);
      const sender = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'A' }),
      );
      return { agent, user, sender };
    };

    it('changes the name and the limits', async () => {
      const { agent, sender } = await withSender();

      const response = await agent
        .patch(`/api/senders/${sender.id}`)
        .send({ displayName: 'Renamed', hourlyLimit: 20, minDelayMs: 9000 });

      expect(response.status).toBe(200);
      expect(dataOf(response)).toMatchObject({
        displayName: 'Renamed',
        limits: { hourlyLimit: 20, minDelayMs: 9000 },
      });
    });

    it('clears a limit with null, so the system limit applies again', async () => {
      const { agent, sender } = await withSender();
      await agent.patch(`/api/senders/${sender.id}`).send({ hourlyLimit: 20 });

      const response = await agent.patch(`/api/senders/${sender.id}`).send({ hourlyLimit: null });

      expect(dataOf<SenderView>(response).limits.hourlyLimit).toBe(200);
      expect(
        (await db.sender.findUniqueOrThrow({ where: { id: sender.id } })).hourlyLimit,
      ).toBeNull();
    });

    it('rejects limits looser than the system allows', async () => {
      const { agent, sender } = await withSender();

      const response = await agent.patch(`/api/senders/${sender.id}`).send({ hourlyLimit: 500 });

      expect(response.status).toBe(422);
    });

    it('moves the default flag: exactly one default before and after', async () => {
      const { agent, sender: first } = await withSender();
      const second = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'B' }),
      );

      const response = await agent.patch(`/api/senders/${second.id}`).send({ isDefault: true });

      expect(dataOf<SenderView>(response).isDefault).toBe(true);
      const rows = await db.sender.findMany({ orderBy: { createdAt: 'asc' } });
      expect(rows.map((row) => [row.id, row.isDefault])).toEqual([
        [first.id, false],
        [second.id, true],
      ]);
    });

    it('refuses to deactivate the default sender', async () => {
      const { agent, sender } = await withSender();

      const response = await agent.patch(`/api/senders/${sender.id}`).send({ isActive: false });

      expect(response.status).toBe(409);
      expect(errorOf(response).message).toMatch(/another sender the default first/);
    });

    it('refuses to make an inactive sender the default', async () => {
      const { agent } = await withSender();
      const second = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'B' }),
      );
      await agent.patch(`/api/senders/${second.id}`).send({ isActive: false }).expect(200);

      const response = await agent.patch(`/api/senders/${second.id}`).send({ isDefault: true });

      expect(response.status).toBe(409);
    });

    it('deactivates and reactivates a non-default sender', async () => {
      const { agent } = await withSender();
      const second = dataOf<SenderView>(
        await agent.post('/api/senders').send({ displayName: 'B' }),
      );

      const off = await agent.patch(`/api/senders/${second.id}`).send({ isActive: false });
      const on = await agent.patch(`/api/senders/${second.id}`).send({ isActive: true });

      expect(dataOf<SenderView>(off).isActive).toBe(false);
      expect(dataOf<SenderView>(on).isActive).toBe(true);
    });

    it.each([
      [{}, 422],
      [{ isDefault: false }, 422],
      [{ email: 'other@example.com' }, 422],
      [{ smtpPassEncrypted: 'x' }, 422],
      [{ userId: UNKNOWN_ID }, 422],
    ])('rejects the body %o', async (body, status) => {
      const { agent, sender } = await withSender();

      expect((await agent.patch(`/api/senders/${sender.id}`).send(body)).status).toBe(status);
    });

    it('returns 404 for an unknown ID and 422 for a malformed one', async () => {
      const { agent } = await withSender();

      expect(
        (await agent.patch(`/api/senders/${UNKNOWN_ID}`).send({ displayName: 'X' })).status,
      ).toBe(404);
      expect((await agent.patch('/api/senders/not-a-uuid').send({ displayName: 'X' })).status).toBe(
        422,
      );
    });
  });

  describe('isolation between users', () => {
    it("does not list another user's senders", async () => {
      const { alice, bob } = await twoUsers(app);
      await alice.agent.post('/api/senders').send({ displayName: "Alice's" });

      expect(dataOf(await bob.agent.get('/api/senders'))).toEqual([]);
    });

    it("answers 404, not 403, for another user's sender, and changes nothing", async () => {
      const { alice, bob } = await twoUsers(app);
      const sender = dataOf<SenderView>(
        await alice.agent.post('/api/senders').send({ displayName: "Alice's" }),
      );

      const response = await bob.agent
        .patch(`/api/senders/${sender.id}`)
        .send({ displayName: 'Hijacked', isDefault: true });

      const unknown = await bob.agent
        .patch(`/api/senders/${UNKNOWN_ID}`)
        .send({ displayName: 'X' });
      expect(response.status).toBe(404);
      // Indistinguishable from an ID that does not exist.
      expect({ ...errorOf(response), requestId: '' }).toEqual({
        ...errorOf(unknown),
        requestId: '',
      });
      const row = await db.sender.findUniqueOrThrow({ where: { id: sender.id } });
      expect(row).toMatchObject({ displayName: "Alice's", userId: alice.user.id });
    });

    it('gives each user their own default', async () => {
      const { alice, bob } = await twoUsers(app);

      const a = dataOf<SenderView>(
        await alice.agent.post('/api/senders').send({ displayName: 'A' }),
      );
      const b = dataOf<SenderView>(await bob.agent.post('/api/senders').send({ displayName: 'B' }));

      expect([a.isDefault, b.isDefault]).toEqual([true, true]);
    });
  });

  it('keeps a sender that campaigns still use: it can be deactivated, never deleted', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    await createCampaign(db, { senderId: sender.id });

    expect((await agent.delete(`/api/senders/${sender.id}`)).status).toBe(404);
    expect(await db.sender.count()).toBe(1);
  });
});

describe('senders when mailbox provisioning is not configured', () => {
  const { app, db } = useTestApp();

  it('answers 503 with a clear reason instead of creating an unusable sender', async () => {
    const { agent } = await loginAs(app);

    const response = await request.agent(app).post('/api/senders').send({ displayName: 'A' });
    const authed = await agent.post('/api/senders').send({ displayName: 'A' });

    expect(response.status).toBe(401);
    expect(authed.status).toBe(503);
    expect(errorOf(authed).code).toBe('NOT_CONFIGURED');
    expect(await db.sender.count()).toBe(0);
  });

  it('still lists senders', async () => {
    const { agent, user } = await loginAs(app);
    await createSender(db, { userId: user.id, displayName: 'Seeded' });

    expect(dataOf<SenderView[]>(await agent.get('/api/senders'))).toMatchObject([
      { displayName: 'Seeded' },
    ]);
  });
});

describe('senders when an Ethereal account is configured in the environment', () => {
  const provisioner = testProvisioner();
  const { app, db, config, logs } = useTestApp({
    configure: () =>
      testConfig({
        ETHEREAL_USER: 'Own.Account@ethereal.email',
        ETHEREAL_PASS: 'own-account-pass',
      }),
    overrides: { mailboxProvisioner: provisioner },
  });

  it("backs a user's first sender with that account, without calling the provider", async () => {
    const { agent } = await loginAs(app);
    const issuedBefore = provisioner.issued.length;

    const created = dataOf<SenderView>(
      await agent.post('/api/senders').send({ displayName: 'Mine' }),
    );

    expect(provisioner.issued).toHaveLength(issuedBefore);
    expect(created).toMatchObject({ email: 'own.account@ethereal.email', isDefault: true });
    const row = await db.sender.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({
      smtpHost: 'smtp.ethereal.email',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: 'Own.Account@ethereal.email',
    });
    expect(
      createSecretBox(config.encryptionKey).decrypt(
        row.smtpPassEncrypted,
        smtpPasswordContext(row.id),
      ),
    ).toBe('own-account-pass');
    expect(logs.raw()).not.toContain('own-account-pass');
  });

  it('provisions a new mailbox for every sender after the first', async () => {
    const { agent } = await loginAs(app);
    await agent.post('/api/senders').send({ displayName: 'First' });
    const issuedBefore = provisioner.issued.length;

    const second = dataOf<SenderView>(
      await agent.post('/api/senders').send({ displayName: 'Second' }),
    );

    expect(provisioner.issued).toHaveLength(issuedBefore + 1);
    expect(second.email).toBe(provisioner.issued.at(-1)?.email.toLowerCase());
    expect(second.isDefault).toBe(false);
  });

  it('gives each user their own first sender on that account', async () => {
    const { alice, bob } = await twoUsers(app);

    const a = await alice.agent.post('/api/senders').send({ displayName: 'Alice' });
    const b = await bob.agent.post('/api/senders').send({ displayName: 'Bob' });

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(dataOf<SenderView>(a).id).not.toBe(dataOf<SenderView>(b).id);
  });
});

describe('senders with an Ethereal account configured and provisioning switched off', () => {
  const { app } = useTestApp({
    configure: () =>
      testConfig({
        ETHEREAL_USER: 'own.account@ethereal.email',
        ETHEREAL_PASS: 'own-account-pass',
      }),
  });

  it('creates the first sender, and says why it cannot create a second', async () => {
    const { agent } = await loginAs(app);

    const first = await agent.post('/api/senders').send({ displayName: 'First' });
    const second = await agent.post('/api/senders').send({ displayName: 'Second' });

    expect(first.status).toBe(201);
    expect(second.status).toBe(503);
    expect(errorOf(second).code).toBe('NOT_CONFIGURED');
  });
});
