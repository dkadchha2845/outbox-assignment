import type { Database } from '../../db/client.js';
import type { EmailCampaign, Prisma } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { emailJobId } from '../../queues/names.js';
import { recordAudit } from '../audit/audit.service.js';
import type { PlannedEmail } from './planner.js';

export interface NewCampaign {
  userId: string;
  senderId: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  startAt: Date;
  delayMs: number;
  hourlyLimit: number;
  idempotencyKey: string;
  requestHash: string;
  /** One entry per recipient, already validated, de-duplicated, and planned. */
  emails: readonly PlannedEmail[];
}

/** What the queue needs to know about an email that was just stored. */
export interface StoredEmail {
  id: string;
  scheduledAt: Date;
}

export interface CampaignRepository {
  findByIdempotencyKey(userId: string, idempotencyKey: string): Promise<EmailCampaign | null>;
  /**
   * Stores a campaign, one email row per recipient, and the audit entry, in a
   * single transaction: all of it exists afterwards, or none of it.
   */
  createWithEmails(
    campaign: NewCampaign,
    audit: { ip: string | null },
  ): Promise<{ campaign: EmailCampaign; emails: StoredEmail[] }>;
}

/**
 * Rows per INSERT. PostgreSQL allows 65,535 bound parameters in one statement;
 * 1,000 rows of eight columns is 8,000, and keeps each statement small enough
 * not to hold a lock for long.
 */
export const INSERT_CHUNK_SIZE = 1000;

/** Ten thousand rows insert in well under this; the default of five seconds is too tight. */
const TRANSACTION_TIMEOUT_MS = 30_000;

export function createCampaignRepository(db: Database): CampaignRepository {
  return {
    findByIdempotencyKey(userId, idempotencyKey) {
      return db.emailCampaign.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
      });
    },

    createWithEmails(input, audit) {
      const { emails, ...fields } = input;
      if (emails.length === 0) throw new RangeError('A campaign needs at least one email.');

      return db.$transaction(
        async (tx) => {
          const campaign = await tx.emailCampaign.create({
            data: { ...fields, totalRecipients: emails.length },
          });

          // IDs are generated here, not by the database, because each row's
          // queue job ID is derived from its own ID (and a CHECK constraint
          // verifies that it is).
          const rows: Prisma.EmailCreateManyInput[] = emails.map((email) => {
            const id = newId();
            return {
              id,
              bullJobId: emailJobId(id),
              campaignId: campaign.id,
              userId: campaign.userId,
              senderId: campaign.senderId,
              recipient: email.recipient,
              sequence: email.sequence,
              scheduledAt: email.scheduledAt,
            };
          });

          for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
            await tx.email.createMany({ data: rows.slice(offset, offset + INSERT_CHUNK_SIZE) });
          }

          await recordAudit(tx, {
            userId: campaign.userId,
            action: 'CAMPAIGN_SCHEDULED',
            entityType: 'campaign',
            entityId: campaign.id,
            metadata: { senderId: campaign.senderId, emails: emails.length },
            ip: audit.ip,
          });

          return {
            campaign,
            emails: rows.map((row) => ({
              id: row.id as string,
              scheduledAt: row.scheduledAt as Date,
            })),
          };
        },
        { timeout: TRANSACTION_TIMEOUT_MS },
      );
    },
  };
}
