import { createTransport } from 'nodemailer';
import { describe, expect, it } from 'vitest';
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
