import { createTransport } from 'nodemailer';
import { describe, expect, it } from 'vitest';
import { buildMessage } from '../../../src/modules/mail/message.js';
import { SmtpFailure } from '../../../src/modules/mail/smtp-failure.js';
import { createSmtpTransport } from '../../../src/modules/mail/smtp.transport.js';
import { MailSendError } from '../../../src/modules/mail/transport.js';
import { createEtherealProvisioner } from '../../../src/modules/senders/ethereal.provisioner.js';
import { liveEtherealTestsEnabled } from '../../helpers/live.js';

/**
 * Talks to the real Ethereal service. Skipped unless LIVE_ETHEREAL_TESTS=1
 * (`npm run test:live -w backend`).
 */
describe.skipIf(!liveEtherealTestsEnabled())('[live] Ethereal mailbox provisioning', () => {
  it('creates a mailbox whose credentials the Ethereal SMTP server accepts', async () => {
    const mailbox = await createEtherealProvisioner().provision();

    expect(mailbox.email).toMatch(/^[^@\s]+@ethereal\.email$/);
    expect(mailbox.smtpUser).toBe(mailbox.email);
    expect(mailbox).toMatchObject({ smtpHost: 'smtp.ethereal.email', smtpPort: 587 });

    // Connects, upgrades to TLS, and logs in. Rejects if any of that fails.
    const transporter = createTransport({
      host: mailbox.smtpHost,
      port: mailbox.smtpPort,
      secure: mailbox.smtpSecure,
      requireTLS: !mailbox.smtpSecure,
      auth: { user: mailbox.smtpUser, pass: mailbox.smtpPass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    try {
      await expect(transporter.verify()).resolves.toBe(true);
    } finally {
      transporter.close();
    }
  }, 40_000);

  it('creates a different mailbox each time', async () => {
    const provisioner = createEtherealProvisioner();

    const [first, second] = await Promise.all([provisioner.provision(), provisioner.provision()]);

    expect(second.email).not.toBe(first.email);
    expect(second.smtpPass).not.toBe(first.smtpPass);
  }, 30_000);

  it('rejects a wrong password, so a passing login above means something', async () => {
    const mailbox = await createEtherealProvisioner().provision();
    const transporter = createTransport({
      host: mailbox.smtpHost,
      port: mailbox.smtpPort,
      secure: mailbox.smtpSecure,
      requireTLS: !mailbox.smtpSecure,
      auth: { user: mailbox.smtpUser, pass: `${mailbox.smtpPass}-wrong` },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    try {
      await expect(transporter.verify()).rejects.toMatchObject({ code: 'EAUTH' });
    } finally {
      transporter.close();
    }
  }, 40_000);
});

/**
 * The failure paths are tested against a local server that can be made to
 * fail on demand. This checks, for the one failure the real service can be
 * asked to produce, that it reports it the way the local server does.
 */
describe.skipIf(!liveEtherealTestsEnabled())('[live] an SMTP failure at Ethereal', () => {
  it('a wrong password is refused at login, classified as permanent, and nothing is sent', async () => {
    const mailbox = await createEtherealProvisioner().provision();
    // As the worker process builds it: TLS required.
    const transport = createSmtpTransport({ readPassword: () => `${mailbox.smtpPass}-wrong` });

    const error = await transport
      .send(
        {
          id: 'live-sender',
          email: mailbox.email,
          displayName: 'Live Check',
          smtpHost: mailbox.smtpHost,
          smtpPort: mailbox.smtpPort,
          smtpSecure: mailbox.smtpSecure,
          smtpUser: mailbox.smtpUser,
          smtpPassEncrypted: 'not-used-by-this-test',
        },
        buildMessage({
          id: '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b',
          recipient: 'ada.lovelace@example.com',
          campaign: { subject: 'Must not arrive', bodyHtml: '<p>x</p>', bodyText: 'x' },
          sender: { email: mailbox.email, displayName: 'Live Check' },
        }),
      )
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({ kind: 'permanent' });
    expect((error as MailSendError).message).toMatch(/^535 /);
    const cause = (error as MailSendError).cause;
    expect(cause).toBeInstanceOf(SmtpFailure);
    expect(cause).toMatchObject({ phase: 'login', code: 'EAUTH', responseCode: 535 });
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(
      mailbox.smtpPass,
    );
  }, 40_000);
});
