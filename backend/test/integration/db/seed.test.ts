import { describe, expect, it } from 'vitest';
import { seedDatabase, UNPROVISIONED_SMTP_SECRET } from '../../../prisma/seed.js';
import { createSecretBox } from '../../../src/lib/crypto.js';
import { smtpPasswordContext } from '../../../src/modules/senders/sender.service.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createEmail } from '../../helpers/factories.js';
import { testProvisioner } from '../../helpers/mailboxes.js';

describe('development seed', () => {
  const db = useTestDatabase();
  const options = { userEmail: 'Demo.User@Example.com' };

  it('creates a user, two senders, and emails in every state the dashboard shows', async () => {
    const summary = await seedDatabase(db, options);

    expect(summary).toMatchObject({ senders: 2, campaigns: 2, emailsCreated: 11 });

    const user = await db.user.findUniqueOrThrow({ where: { email: 'demo.user@example.com' } });
    expect(user.id).toBe(summary.userId);

    const byStatus = await db.email.groupBy({ by: ['status'], _count: true });
    expect(Object.fromEntries(byStatus.map((row) => [row.status, row._count]))).toEqual({
      SCHEDULED: 6,
      SENT: 4,
      FAILED: 1,
    });
  });

  it('gives the user exactly one default sender', async () => {
    await seedDatabase(db, options);

    expect(await db.sender.count({ where: { isDefault: true } })).toBe(1);
  });

  it('plans scheduled emails in sequence order, spaced by the campaign delay', async () => {
    await seedDatabase(db, options);

    const scheduled = await db.email.findMany({
      where: { status: 'SCHEDULED' },
      orderBy: { sequence: 'asc' },
      include: { campaign: true },
    });
    const gaps = scheduled
      .slice(1)
      .map((email, i) => email.scheduledAt.getTime() - (scheduled[i]?.scheduledAt.getTime() ?? 0));

    expect(gaps).toEqual(Array(scheduled.length - 1).fill(scheduled[0]?.campaign.delayMs));
    expect(scheduled.every((email) => email.scheduledAt > new Date())).toBe(true);
  });

  it('creates nothing the second time it runs', async () => {
    await seedDatabase(db, options);
    const before = await Promise.all([
      db.user.count(),
      db.sender.count(),
      db.emailCampaign.count(),
      db.email.count(),
    ]);

    const second = await seedDatabase(db, options);

    expect(second.emailsCreated).toBe(0);
    expect(
      await Promise.all([
        db.user.count(),
        db.sender.count(),
        db.emailCampaign.count(),
        db.email.count(),
      ]),
    ).toEqual(before);
  });

  it('does not touch data that belongs to other users', async () => {
    const other = await createEmail(db, { recipient: 'john.smith@example.com' });

    await seedDatabase(db, options);

    expect(await db.email.findUniqueOrThrow({ where: { id: other.id } })).toEqual(other);
    expect(await db.user.count()).toBe(2);
  });

  describe('sender mailboxes', () => {
    const secrets = createSecretBox(Buffer.alloc(32, 9));

    it('gives each sender its own mailbox, with the password encrypted for that sender', async () => {
      const provisioner = testProvisioner();

      const summary = await seedDatabase(db, { ...options, mailboxes: { provisioner, secrets } });

      expect(summary.sendersWithoutMailbox).toBe(0);
      const senders = await db.sender.findMany({ orderBy: { isDefault: 'desc' } });
      expect(senders.map((sender) => sender.email)).toEqual(
        provisioner.issued.map((mailbox) => mailbox.email.toLowerCase()),
      );
      for (const [index, sender] of senders.entries()) {
        expect(secrets.decrypt(sender.smtpPassEncrypted, smtpPasswordContext(sender.id))).toBe(
          provisioner.issued[index]?.smtpPass,
        );
      }
    });

    it('does not ask for mailboxes again on a second run', async () => {
      const provisioner = testProvisioner();
      await seedDatabase(db, { ...options, mailboxes: { provisioner, secrets } });
      const before = await db.sender.findMany({ orderBy: { id: 'asc' } });

      await seedDatabase(db, { ...options, mailboxes: { provisioner, secrets } });

      expect(provisioner.issued).toHaveLength(2);
      expect(await db.sender.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    });

    it('marks the senders as having no mailbox when none is supplied', async () => {
      const summary = await seedDatabase(db, options);

      expect(summary.sendersWithoutMailbox).toBe(2);
      const senders = await db.sender.findMany();
      expect(senders.map((sender) => sender.smtpPassEncrypted)).toEqual([
        UNPROVISIONED_SMTP_SECRET,
        UNPROVISIONED_SMTP_SECRET,
      ]);
    });

    it('still seeds when the mailbox provider cannot be reached, and reports it', async () => {
      const provisioner = testProvisioner();
      provisioner.failNext();

      const summary = await seedDatabase(db, { ...options, mailboxes: { provisioner, secrets } });

      expect(summary).toMatchObject({ senders: 2, sendersWithoutMailbox: 1, emailsCreated: 11 });
    });

    it('gives a mailbox on a later run to a sender that had none, keeping its emails', async () => {
      await seedDatabase(db, options);
      const [before] = await db.sender.findMany({ where: { isDefault: true } });
      const provisioner = testProvisioner();

      const summary = await seedDatabase(db, { ...options, mailboxes: { provisioner, secrets } });

      expect(summary).toMatchObject({ sendersWithoutMailbox: 0, emailsCreated: 0 });
      expect(await db.sender.count()).toBe(2);
      const after = await db.sender.findUniqueOrThrow({ where: { id: before?.id ?? '' } });
      expect(after.email).toBe(provisioner.issued[0]?.email.toLowerCase());
      expect(secrets.decrypt(after.smtpPassEncrypted, smtpPasswordContext(after.id))).toBe(
        provisioner.issued[0]?.smtpPass,
      );
      expect(await db.email.count({ where: { senderId: after.id } })).toBe(6);
    });
  });
});
