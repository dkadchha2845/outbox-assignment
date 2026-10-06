import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../../src/generated/prisma/client.js';
import { newId } from '../../../src/lib/ids.js';
import { useTestDatabase } from '../../helpers/db.js';
import { expectViolation } from '../../helpers/expect-violation.js';
import {
  buildEmail,
  createCampaign,
  createEmail,
  createSender,
  createUser,
} from '../../helpers/factories.js';

/**
 * These tests bypass the application and write straight to PostgreSQL. They
 * prove that the rules hold even if application code has a bug.
 */
describe('database constraints', () => {
  const db = useTestDatabase();

  describe('users', () => {
    it('rejects an email address that is not lowercase', async () => {
      await expectViolation(
        createUser(db, { email: 'Ada@Example.com' }),
        'check',
        'users_email_lowercase_check',
      );
    });

    it('rejects a second user with the same email', async () => {
      await createUser(db, { email: 'ada@example.com' });

      await expectViolation(
        createUser(db, { email: 'ada@example.com' }),
        'unique',
        'users_email_key',
      );
    });
  });

  describe('senders', () => {
    it.each([
      ['an uppercase address', { email: 'Sales@Ethereal.email' }, 'senders_email_lowercase_check'],
      ['an hourly limit of zero', { hourlyLimit: 0 }, 'senders_hourly_limit_positive_check'],
      ['a negative minimum delay', { minDelayMs: -1 }, 'senders_min_delay_non_negative_check'],
      ['port 0', { smtpPort: 0 }, 'senders_smtp_port_range_check'],
      ['a port above 65535', { smtpPort: 70_000 }, 'senders_smtp_port_range_check'],
    ] satisfies [string, Partial<Prisma.SenderUncheckedCreateInput>, string][])(
      'rejects %s',
      async (_label, overrides, constraint) => {
        await expectViolation(createSender(db, overrides), 'check', constraint);
      },
    );

    it('accepts null limits, meaning "use the configured default"', async () => {
      const sender = await createSender(db, { hourlyLimit: null, minDelayMs: null });

      expect(sender.hourlyLimit).toBeNull();
      expect(sender.minDelayMs).toBeNull();
    });

    it('allows only one default sender per user', async () => {
      const user = await createUser(db);
      await createSender(db, { userId: user.id, isDefault: true });

      await expectViolation(
        createSender(db, { userId: user.id, isDefault: true }),
        'unique',
        'senders_one_default_per_user_key',
      );
    });

    it('allows many non-default senders, and a default for each user', async () => {
      const [first, second] = [await createUser(db), await createUser(db)];

      await createSender(db, { userId: first.id, isDefault: true });
      await createSender(db, { userId: first.id });
      await createSender(db, { userId: first.id });
      await createSender(db, { userId: second.id, isDefault: true });

      expect(await db.sender.count()).toBe(4);
    });

    it('rejects the same address twice for one user but allows it for two users', async () => {
      const [first, second] = [await createUser(db), await createUser(db)];
      await createSender(db, { userId: first.id, email: 'shared@ethereal.email' });
      await createSender(db, { userId: second.id, email: 'shared@ethereal.email' });

      await expectViolation(
        createSender(db, { userId: first.id, email: 'shared@ethereal.email' }),
        'unique',
        'senders_user_id_email_key',
      );
    });

    it('cannot be deleted while a campaign still uses it', async () => {
      const campaign = await createCampaign(db);

      await expectViolation(
        db.sender.delete({ where: { id: campaign.senderId } }),
        'foreign-key',
        'email_campaigns_sender_id_fkey',
      );
    });
  });

  describe('email campaigns', () => {
    it.each([
      ['a negative delay', { delayMs: -1 }, 'email_campaigns_delay_non_negative_check'],
      [
        'an hourly limit of zero',
        { hourlyLimit: 0 },
        'email_campaigns_hourly_limit_positive_check',
      ],
      [
        'zero recipients',
        { totalRecipients: 0 },
        'email_campaigns_total_recipients_positive_check',
      ],
    ] satisfies [string, Partial<Prisma.EmailCampaignUncheckedCreateInput>, string][])(
      'rejects %s',
      async (_label, overrides, constraint) => {
        await expectViolation(createCampaign(db, overrides), 'check', constraint);
      },
    );

    it('accepts a delay of zero', async () => {
      const campaign = await createCampaign(db, { delayMs: 0 });

      expect(campaign.delayMs).toBe(0);
    });

    it('rejects a reused idempotency key for the same user', async () => {
      const first = await createCampaign(db, { idempotencyKey: 'key-1' });

      await expectViolation(
        createCampaign(db, { senderId: first.senderId, idempotencyKey: 'key-1' }),
        'unique',
        'email_campaigns_user_id_idempotency_key_key',
      );
    });

    it('lets two different users use the same idempotency key', async () => {
      await createCampaign(db, { idempotencyKey: 'key-1' });
      await createCampaign(db, { idempotencyKey: 'key-1' });

      expect(await db.emailCampaign.count()).toBe(2);
    });
  });

  describe('emails', () => {
    const now = new Date();

    it.each([
      [
        'an uppercase recipient',
        { recipient: 'Lead@Example.com' },
        'emails_recipient_lowercase_check',
      ],
      ['a negative sequence', { sequence: -1 }, 'emails_sequence_non_negative_check'],
      ['a negative attempt count', { attemptCount: -1 }, 'emails_attempt_count_non_negative_check'],
      ['a version below 1', { version: 0 }, 'emails_version_positive_check'],
      [
        'a job ID that is not derived from the row ID',
        { bullJobId: `email-${newId()}` },
        'emails_bull_job_id_deterministic_check',
      ],
      [
        'PROCESSING without a claim token',
        { status: 'PROCESSING', processingStartedAt: now },
        'emails_processing_has_claim_check',
      ],
      [
        'PROCESSING without a start time',
        { status: 'PROCESSING', claimToken: newId() },
        'emails_processing_has_claim_check',
      ],
      [
        'SENT without a sent time',
        { status: 'SENT', finalizedAt: now, messageId: '<id@example.com>' },
        'emails_sent_has_evidence_check',
      ],
      [
        'SENT without a Message-ID',
        { status: 'SENT', finalizedAt: now, sentAt: now },
        'emails_sent_has_evidence_check',
      ],
      [
        'FAILED without a failure time',
        { status: 'FAILED', finalizedAt: now, failureCode: 'SMTP_PERMANENT' },
        'emails_failed_has_reason_check',
      ],
      [
        'FAILED without a failure code',
        { status: 'FAILED', finalizedAt: now, failedAt: now },
        'emails_failed_has_reason_check',
      ],
      [
        'a terminal status without a finalized time',
        { status: 'CANCELLED' },
        'emails_finalized_iff_terminal_check',
      ],
      [
        'a finalized time on an email that is still scheduled',
        { status: 'SCHEDULED', finalizedAt: now },
        'emails_finalized_iff_terminal_check',
      ],
    ] satisfies [string, Partial<Prisma.EmailUncheckedCreateInput>, string][])(
      'rejects %s',
      async (_label, overrides, constraint) => {
        await expectViolation(createEmail(db, overrides), 'check', constraint);
      },
    );

    it('rejects the same recipient twice in one campaign', async () => {
      const campaign = await createCampaign(db);
      await createEmail(db, { campaignId: campaign.id, recipient: 'ada@example.com', sequence: 0 });

      await expectViolation(
        createEmail(db, { campaignId: campaign.id, recipient: 'ada@example.com', sequence: 1 }),
        'unique',
        'emails_campaign_id_recipient_key',
      );
    });

    it('allows the same recipient in two different campaigns', async () => {
      await createEmail(db, { recipient: 'ada@example.com' });
      await createEmail(db, { recipient: 'ada@example.com' });

      expect(await db.email.count({ where: { recipient: 'ada@example.com' } })).toBe(2);
    });

    it('rejects two emails at the same position in a campaign', async () => {
      const campaign = await createCampaign(db);
      await createEmail(db, { campaignId: campaign.id, sequence: 0 });

      await expectViolation(
        createEmail(db, { campaignId: campaign.id, sequence: 0 }),
        'unique',
        'emails_campaign_id_sequence_key',
      );
    });

    it('rejects a whole batch if one row in it is a duplicate', async () => {
      const campaign = await createCampaign(db);
      const rows = [
        buildEmail(campaign, { recipient: 'ada@example.com', sequence: 0 }),
        buildEmail(campaign, { recipient: 'grace@example.com', sequence: 1 }),
        buildEmail(campaign, { recipient: 'ada@example.com', sequence: 2 }),
      ];

      await expectViolation(
        db.email.createMany({ data: rows }),
        'unique',
        'emails_campaign_id_recipient_key',
      );
      expect(await db.email.count()).toBe(0);
    });

    it('accepts every step of a normal lifecycle', async () => {
      const email = await createEmail(db);
      expect(email.status).toBe('SCHEDULED');
      expect(email.bullJobId).toBe(`email-${email.id}`);

      const claimed = await db.email.update({
        where: { id: email.id },
        data: { status: 'PROCESSING', claimToken: newId(), processingStartedAt: new Date() },
      });
      expect(claimed.status).toBe('PROCESSING');

      const sentAt = new Date();
      const sent = await db.email.update({
        where: { id: email.id },
        data: {
          status: 'SENT',
          sentAt,
          finalizedAt: sentAt,
          messageId: `<${email.id}@example.com>`,
        },
      });
      expect(sent.status).toBe('SENT');
    });

    it('accepts a failure that records when and why', async () => {
      const failedAt = new Date();
      const email = await createEmail(db, {
        status: 'FAILED',
        failedAt,
        finalizedAt: failedAt,
        failureCode: 'SMTP_PERMANENT',
        failureReason: '550 mailbox unavailable',
      });

      expect(email.status).toBe('FAILED');
    });

    it('cannot move a sent email back without clearing its finalized time', async () => {
      const sentAt = new Date();
      const email = await createEmail(db, {
        status: 'SENT',
        sentAt,
        finalizedAt: sentAt,
        messageId: '<id@example.com>',
      });

      await expectViolation(
        db.email.update({ where: { id: email.id }, data: { status: 'SCHEDULED' } }),
        'check',
        'emails_finalized_iff_terminal_check',
      );
    });
  });

  describe('rate limit events', () => {
    const windowStart = new Date('2026-10-06T10:00:00.000Z');
    const windowEnd = new Date('2026-10-06T11:00:00.000Z');

    async function eventFor(overrides: Partial<Prisma.RateLimitEventUncheckedCreateInput> = {}) {
      const sender = await createSender(db);
      return {
        userId: sender.userId,
        senderId: sender.id,
        windowStart,
        windowEnd,
        hourlyLimit: 200,
        ...overrides,
      };
    }

    it.each([
      [
        'a window that ends when it starts',
        { windowEnd: windowStart },
        'rate_limit_events_window_order_check',
      ],
      ['a limit of zero', { hourlyLimit: 0 }, 'rate_limit_events_hourly_limit_positive_check'],
      [
        'a negative deferred count',
        { deferredCount: -1 },
        'rate_limit_events_deferred_count_non_negative_check',
      ],
    ] satisfies [string, Partial<Prisma.RateLimitEventUncheckedCreateInput>, string][])(
      'rejects %s',
      async (_label, overrides, constraint) => {
        await expectViolation(
          db.rateLimitEvent.create({ data: await eventFor(overrides) }),
          'check',
          constraint,
        );
      },
    );

    it('records one event per sender per window, which de-duplicates alerts', async () => {
      const data = await eventFor();
      await db.rateLimitEvent.create({ data });

      await expectViolation(
        db.rateLimitEvent.create({ data }),
        'unique',
        'rate_limit_events_sender_id_window_start_key',
      );
    });

    it('allows the same sender to have an event in the next window', async () => {
      const data = await eventFor();
      await db.rateLimitEvent.create({ data });
      await db.rateLimitEvent.create({
        data: { ...data, windowStart: windowEnd, windowEnd: new Date('2026-10-06T12:00:00.000Z') },
      });

      expect(await db.rateLimitEvent.count()).toBe(2);
    });
  });

  describe('deleting a user', () => {
    it('removes everything the user owns and keeps the audit trail', async () => {
      const email = await createEmail(db);
      const userId = email.userId;
      await db.auditLog.create({ data: { userId, action: 'CAMPAIGN_SCHEDULED' } });
      await db.oAuthAccount.create({
        data: { userId, provider: 'GOOGLE', providerAccountId: 'google-sub-1' },
      });

      await db.user.delete({ where: { id: userId } });

      expect(await db.sender.count()).toBe(0);
      expect(await db.emailCampaign.count()).toBe(0);
      expect(await db.email.count()).toBe(0);
      expect(await db.oAuthAccount.count()).toBe(0);
      const [audit] = await db.auditLog.findMany();
      expect(audit).toMatchObject({ action: 'CAMPAIGN_SCHEDULED', userId: null });
    });
  });
});
