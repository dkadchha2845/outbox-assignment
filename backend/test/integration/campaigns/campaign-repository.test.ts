import { describe, expect, it } from 'vitest';
import { databaseErrorKind, violatedConstraint } from '../../../src/db/errors.js';
import {
  createCampaignRepository,
  INSERT_CHUNK_SIZE,
  type NewCampaign,
} from '../../../src/modules/campaigns/campaign.repository.js';
import { planCampaign } from '../../../src/modules/campaigns/planner.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createSender } from '../../helpers/factories.js';

const START = new Date('2026-10-07T09:00:00.000Z');
const audit = { ip: '203.0.113.9' };

describe('campaign repository', () => {
  const db = useTestDatabase();
  const campaigns = createCampaignRepository(db);

  const newCampaign = async (
    recipients: string[],
    overrides: Partial<NewCampaign> = {},
  ): Promise<NewCampaign> => {
    const sender = await createSender(db);
    return {
      userId: sender.userId,
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      startAt: START,
      delayMs: 2000,
      hourlyLimit: 200,
      idempotencyKey: 'key-1',
      requestHash: 'hash-1',
      emails: planCampaign({ startAt: START, delayMs: 2000, recipients }),
      ...overrides,
    };
  };

  describe('createWithEmails', () => {
    it('stores the campaign and one scheduled email per recipient, in order', async () => {
      const input = await newCampaign(['ada@example.com', 'grace@example.com', 'alan@example.com']);

      const { campaign, emails } = await campaigns.createWithEmails(input, audit);

      expect(campaign).toMatchObject({
        subject: 'Meeting follow-up',
        totalRecipients: 3,
        delayMs: 2000,
        hourlyLimit: 200,
        idempotencyKey: 'key-1',
      });
      const rows = await db.email.findMany({ orderBy: { sequence: 'asc' } });
      expect(
        rows.map((row) => [row.sequence, row.recipient, row.scheduledAt.toISOString()]),
      ).toEqual([
        [0, 'ada@example.com', '2026-10-07T09:00:00.000Z'],
        [1, 'grace@example.com', '2026-10-07T09:00:02.000Z'],
        [2, 'alan@example.com', '2026-10-07T09:00:04.000Z'],
      ]);
      for (const row of rows) {
        expect(row).toMatchObject({
          status: 'SCHEDULED',
          campaignId: campaign.id,
          userId: input.userId,
          senderId: input.senderId,
          bullJobId: `email-${row.id}`,
          attemptCount: 0,
          enqueuedAt: null,
          version: 1,
        });
      }
      expect(emails).toEqual(rows.map((row) => ({ id: row.id, scheduledAt: row.scheduledAt })));
    });

    it('gives every email its own ID, increasing in sequence order', async () => {
      const recipients = Array.from({ length: 50 }, (_unused, i) => `lead-${i}@example.com`);

      const { emails } = await campaigns.createWithEmails(await newCampaign(recipients), audit);

      const ids = emails.map((email) => email.id);
      expect(new Set(ids).size).toBe(50);
      // UUID v7 is time-ordered, so creation order is index order.
      expect([...ids].sort()).toEqual(ids);
    });

    it('records an audit entry in the same transaction', async () => {
      const input = await newCampaign(['ada@example.com', 'grace@example.com']);

      const { campaign } = await campaigns.createWithEmails(input, audit);

      expect(await db.auditLog.findMany()).toMatchObject([
        {
          userId: input.userId,
          action: 'CAMPAIGN_SCHEDULED',
          entityType: 'campaign',
          entityId: campaign.id,
          ip: '203.0.113.9',
          metadata: { senderId: input.senderId, emails: 2 },
        },
      ]);
    });

    it('stores nothing at all if one email cannot be stored', async () => {
      // The second chunk contains a duplicate recipient, so the failure happens
      // after the campaign row and a full first chunk have been written.
      const recipients = Array.from(
        { length: INSERT_CHUNK_SIZE + 5 },
        (_unused, i) => `lead-${i}@example.com`,
      );
      recipients[INSERT_CHUNK_SIZE + 2] = 'lead-3@example.com';
      const input = await newCampaign(recipients);

      const attempt = campaigns.createWithEmails(input, audit);

      await expect(attempt).rejects.toSatisfy(
        (error) =>
          databaseErrorKind(error) === 'unique' &&
          violatedConstraint(error) === 'emails_campaign_id_recipient_key',
      );
      expect(await db.emailCampaign.count()).toBe(0);
      expect(await db.email.count()).toBe(0);
      expect(await db.auditLog.count()).toBe(0);
    });

    it('stores 2,500 emails across several INSERT statements, all or nothing', async () => {
      const recipients = Array.from({ length: 2500 }, (_unused, i) => `lead-${i}@example.com`);
      const input = await newCampaign(recipients);

      const started = Date.now();
      const { campaign, emails } = await campaigns.createWithEmails(input, audit);
      const elapsed = Date.now() - started;

      expect(emails).toHaveLength(2500);
      expect(campaign.totalRecipients).toBe(2500);
      expect(await db.email.count({ where: { campaignId: campaign.id } })).toBe(2500);
      const last = await db.email.findFirstOrThrow({ orderBy: { sequence: 'desc' } });
      expect(last).toMatchObject({ sequence: 2499, recipient: 'lead-2499@example.com' });
      expect(last.scheduledAt.getTime()).toBe(START.getTime() + 2499 * 2000);
      expect(elapsed).toBeLessThan(5000);
    });

    it('refuses a campaign with no emails', async () => {
      const input = await newCampaign([]);

      expect(() => campaigns.createWithEmails(input, audit)).toThrow(RangeError);
      expect(await db.emailCampaign.count()).toBe(0);
    });

    it('reports a reused idempotency key as a unique violation on that constraint', async () => {
      const first = await newCampaign(['ada@example.com']);
      await campaigns.createWithEmails(first, audit);

      const error: unknown = await campaigns
        .createWithEmails(
          {
            ...first,
            emails: planCampaign({ startAt: START, delayMs: 0, recipients: ['x@example.com'] }),
          },
          audit,
        )
        .catch((reason: unknown) => reason);

      expect(databaseErrorKind(error)).toBe('unique');
      expect(violatedConstraint(error)).toBe('email_campaigns_user_id_idempotency_key_key');
      expect(await db.email.count()).toBe(1);
    });
  });

  describe('findByIdempotencyKey', () => {
    it('finds the campaign a user created with that key', async () => {
      const input = await newCampaign(['ada@example.com']);
      const { campaign } = await campaigns.createWithEmails(input, audit);

      expect(await campaigns.findByIdempotencyKey(input.userId, 'key-1')).toMatchObject({
        id: campaign.id,
        requestHash: 'hash-1',
      });
    });

    it('returns null for an unknown key', async () => {
      const input = await newCampaign(['ada@example.com']);
      await campaigns.createWithEmails(input, audit);

      expect(await campaigns.findByIdempotencyKey(input.userId, 'other-key')).toBeNull();
    });

    it("does not find another user's campaign that happens to use the same key", async () => {
      const mine = await newCampaign(['ada@example.com']);
      const theirs = await newCampaign(['grace@example.com']);
      await campaigns.createWithEmails(theirs, audit);

      expect(await campaigns.findByIdempotencyKey(mine.userId, 'key-1')).toBeNull();
    });
  });
});
