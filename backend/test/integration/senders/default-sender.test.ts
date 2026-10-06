import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createSecretBox } from '../../../src/lib/crypto.js';
import { createSenderRepository } from '../../../src/modules/senders/sender.repository.js';
import {
  createSenderService,
  smtpPasswordContext,
  type SenderView,
} from '../../../src/modules/senders/sender.service.js';
import { useTestApp } from '../../helpers/app.js';
import { createUser } from '../../helpers/factories.js';
import { useGoogleStub } from '../../helpers/google.js';
import { dataOf } from '../../helpers/http.js';
import { testProvisioner } from '../../helpers/mailboxes.js';
import { loginWithGoogle } from '../../helpers/session.js';

const DASHBOARD = 'http://localhost:5173';
const MAUD = { sub: 'google-maud', email: 'maud@example.com', name: 'Maud Kessler' };

describe('the default sender created at login', () => {
  const { google, stub } = useGoogleStub();
  const provisioner = testProvisioner();
  const { app, db, config, logs } = useTestApp({
    overrides: { google, mailboxProvisioner: provisioner },
  });

  it('gives a new user a default sender on a mailbox of their own, named after them', async () => {
    const agent = request.agent(app);

    const { callback } = await loginWithGoogle(agent, stub(), MAUD);

    expect(callback.headers.location).toBe(`${DASHBOARD}/`);
    const mailbox = provisioner.issued.at(-1);
    expect(dataOf<SenderView[]>(await agent.get('/api/senders'))).toEqual([
      expect.objectContaining({
        email: mailbox?.email.toLowerCase(),
        displayName: 'Maud Kessler',
        isDefault: true,
        isActive: true,
      }),
    ]);
  });

  it('stores the mailbox password encrypted and never logs it', async () => {
    await loginWithGoogle(request.agent(app), stub(), MAUD);
    const mailbox = provisioner.issued.at(-1);

    const row = await db.sender.findFirstOrThrow();

    expect(row.smtpPassEncrypted).not.toContain(mailbox?.smtpPass);
    expect(
      createSecretBox(config.encryptionKey).decrypt(
        row.smtpPassEncrypted,
        smtpPasswordContext(row.id),
      ),
    ).toBe(mailbox?.smtpPass);
    expect(logs.raw()).not.toContain(mailbox?.smtpPass);
    expect(logs.byEvent('SENDER_PROVISIONED')).toMatchObject([{ senderId: row.id }]);
  });

  it('does not create another sender on later logins', async () => {
    await loginWithGoogle(request.agent(app), stub(), MAUD);
    const issued = provisioner.issued.length;

    await loginWithGoogle(request.agent(app), stub(), MAUD);
    await loginWithGoogle(request.agent(app), stub(), MAUD);

    expect(await db.sender.count()).toBe(1);
    expect(provisioner.issued).toHaveLength(issued);
  });

  it('does not add one for a user who already has a sender, even an inactive one', async () => {
    await loginWithGoogle(request.agent(app), stub(), MAUD);
    await db.sender.updateMany({ data: { isActive: false, isDefault: false } });
    const issued = provisioner.issued.length;

    await loginWithGoogle(request.agent(app), stub(), MAUD);

    expect(await db.sender.count()).toBe(1);
    expect(provisioner.issued).toHaveLength(issued);
  });

  it('lets the user log in when the mailbox provider is down, and says so in the log', async () => {
    provisioner.failNext();
    const agent = request.agent(app);

    const { callback } = await loginWithGoogle(agent, stub(), MAUD);

    expect(callback.headers.location).toBe(`${DASHBOARD}/`);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    expect(await db.sender.count()).toBe(0);
    expect(logs.byEvent('SENDER_PROVISION_FAILED')).toHaveLength(1);
    expect(logs.byEvent('LOGIN_SUCCEEDED')).toHaveLength(1);
  });

  it('creates the sender on the next login after a failed attempt', async () => {
    provisioner.failNext();
    await loginWithGoogle(request.agent(app), stub(), MAUD);

    await loginWithGoogle(request.agent(app), stub(), MAUD);

    expect(await db.sender.count({ where: { isDefault: true } })).toBe(1);
  });

  it('ends with exactly one sender when two logins for a new user overlap', async () => {
    // Both calls must be past "does this user have a sender?" before either
    // creates one. The provisioner holds them there until both have arrived.
    const user = await createUser(db);
    let waiting = 0;
    let release: () => void = () => {};
    const bothWaiting = new Promise<void>((resolve) => (release = resolve));
    const inner = testProvisioner();
    const service = createSenderService({
      config,
      senders: createSenderRepository(db),
      secrets: createSecretBox(config.encryptionKey),
      provisioner: {
        async provision() {
          waiting += 1;
          if (waiting === 2) release();
          await bothWaiting;
          return inner.provision();
        },
      },
    });

    const results = await Promise.all([
      service.ensureDefault(user, { ip: null }),
      service.ensureDefault(user, { ip: null }),
    ]);

    expect(inner.issued).toHaveLength(2);
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect(await db.sender.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.sender.count({ where: { userId: user.id, isDefault: true } })).toBe(1);
  });

  it('shortens a very long name to what a sender name may hold', async () => {
    await loginWithGoogle(request.agent(app), stub(), { ...MAUD, name: 'M'.repeat(180) });

    expect((await db.sender.findFirstOrThrow()).displayName).toBe('M'.repeat(100));
  });
});

describe('logging in when mailbox provisioning is switched off', () => {
  const { google, stub } = useGoogleStub();
  const { app, db, logs } = useTestApp({ overrides: { google } });

  it('logs the user in without a sender and without an error', async () => {
    const { callback } = await loginWithGoogle(request.agent(app), stub(), MAUD);

    expect(callback.headers.location).toBe(`${DASHBOARD}/`);
    expect(await db.sender.count()).toBe(0);
    expect(logs.byEvent('SENDER_PROVISION_FAILED')).toEqual([]);
  });
});
