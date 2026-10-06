import type { Database } from '../../src/db/client.js';
import type {
  Email,
  EmailCampaign,
  Prisma,
  Sender,
  User,
} from '../../src/generated/prisma/client.js';
import { newId } from '../../src/lib/ids.js';
import { emailJobId } from '../../src/queues/names.js';

/**
 * Builders for valid rows. Each takes the fields a test cares about and fills in
 * the rest, creating parent rows when none is given.
 */

let sequence = 0;
function unique(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence.toString(36)}`;
}

/** Shaped like real ciphertext but not decryptable. Tests that send mail supply real values. */
export const PLACEHOLDER_CIPHERTEXT = 'v1:dGVzdA==:dGVzdA==:dGVzdA==';

export async function createUser(
  db: Database,
  overrides: Partial<Prisma.UserUncheckedCreateInput> = {},
): Promise<User> {
  const tag = unique();
  return db.user.create({
    data: {
      email: `user-${tag}@example.com`,
      name: `Test User ${tag}`,
      ...overrides,
    },
  });
}

export async function createSender(
  db: Database,
  overrides: Partial<Prisma.SenderUncheckedCreateInput> = {},
): Promise<Sender> {
  const userId = overrides.userId ?? (await createUser(db)).id;
  const tag = unique();
  return db.sender.create({
    data: {
      email: `sender-${tag}@ethereal.email`,
      displayName: `Sender ${tag}`,
      smtpHost: 'smtp.ethereal.email',
      smtpPort: 587,
      smtpUser: `sender-${tag}@ethereal.email`,
      smtpPassEncrypted: PLACEHOLDER_CIPHERTEXT,
      ...overrides,
      userId,
    },
  });
}

export async function createCampaign(
  db: Database,
  overrides: Partial<Prisma.EmailCampaignUncheckedCreateInput> = {},
): Promise<EmailCampaign> {
  const sender = overrides.senderId
    ? await db.sender.findUniqueOrThrow({ where: { id: overrides.senderId } })
    : await createSender(db, overrides.userId ? { userId: overrides.userId } : {});
  const tag = unique();
  return db.emailCampaign.create({
    data: {
      subject: `Subject ${tag}`,
      bodyHtml: '<p>Hello</p>',
      bodyText: 'Hello',
      startAt: new Date(),
      delayMs: 2000,
      hourlyLimit: 200,
      totalRecipients: 1,
      idempotencyKey: `key-${tag}`,
      requestHash: `hash-${tag}`,
      ...overrides,
      userId: sender.userId,
      senderId: sender.id,
    },
  });
}

/**
 * Fields of an email row, with the ID and job ID already consistent. Use it
 * directly when a test needs to insert a deliberately invalid row.
 */
export function buildEmail(
  campaign: Pick<EmailCampaign, 'id' | 'userId' | 'senderId'>,
  overrides: Partial<Prisma.EmailUncheckedCreateInput> = {},
): Prisma.EmailUncheckedCreateInput {
  const id = overrides.id ?? newId();
  return {
    recipient: `lead-${unique()}@example.com`,
    sequence: 0,
    scheduledAt: new Date(Date.now() + 60_000),
    bullJobId: emailJobId(id),
    ...overrides,
    id,
    campaignId: campaign.id,
    userId: campaign.userId,
    senderId: campaign.senderId,
  };
}

export async function createEmail(
  db: Database,
  overrides: Partial<Prisma.EmailUncheckedCreateInput> = {},
): Promise<Email> {
  const campaign = overrides.campaignId
    ? await db.emailCampaign.findUniqueOrThrow({ where: { id: overrides.campaignId } })
    : await createCampaign(db);
  return db.email.create({ data: buildEmail(campaign, overrides) });
}

/** Fields that make an email a valid SENT row, finished at the given time. */
export function sentAt(at: Date): Partial<Prisma.EmailUncheckedCreateInput> {
  return {
    status: 'SENT',
    scheduledAt: at,
    sentAt: at,
    finalizedAt: at,
    attemptCount: 1,
    messageId: `<${newId()}@ethereal.email>`,
    smtpResponse: '250 Accepted',
  };
}

/** Fields that make an email a valid FAILED row, finished at the given time. */
export function failedAt(
  at: Date,
  reason = '550 mailbox unavailable',
): Partial<Prisma.EmailUncheckedCreateInput> {
  return {
    status: 'FAILED',
    scheduledAt: at,
    failedAt: at,
    finalizedAt: at,
    attemptCount: 1,
    failureCode: 'SMTP_PERMANENT',
    failureReason: reason,
  };
}
