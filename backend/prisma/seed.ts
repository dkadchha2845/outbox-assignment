/**
 * Development seed: one user, two senders, and a few emails in each state, so
 * the dashboard has something to show before any email has been scheduled.
 *
 *   npm run db:seed -w backend
 *
 * Safe to run repeatedly: every row is keyed on a unique constraint, so a second
 * run creates nothing. Refuses to run when NODE_ENV is "production".
 *
 * Set SEED_USER_EMAIL to your own Google address to see this data after logging
 * in with Google; the default is a demo address nobody can log in as.
 *
 * Limits of this seed, on purpose:
 *   - The senders carry no usable SMTP password. Real Ethereal mailboxes are
 *     provisioned for them in Task 7.1.
 *   - The scheduled emails are 30 days out and have no queue job yet. Rows like
 *     that are exactly what the API's startup repair (Task 6.2) picks up, so
 *     once the queue exists they become real delayed jobs.
 */
import { pathToFileURL } from 'node:url';
import { createDatabase, type Database } from '../src/db/client.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { newId } from '../src/lib/ids.js';
import { emailJobId } from '../src/queues/names.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Marks a sender whose mailbox has not been provisioned. Not valid ciphertext, so it cannot be decrypted. */
export const UNPROVISIONED_SMTP_SECRET = 'unprovisioned';

export interface SeedOptions {
  userEmail: string;
  now?: Date;
}

export interface SeedSummary {
  userId: string;
  senders: number;
  campaigns: number;
  emailsCreated: number;
}

const SCHEDULED_RECIPIENTS = [
  'john.smith@example.com',
  'olive.martin@example.com',
  'priya.nair@example.com',
  'chen.wei@example.com',
  'fatima.khan@example.com',
  'lucas.meyer@example.com',
];

const SENT_RECIPIENTS = [
  'sarah.wilson@example.com',
  'support@example.org',
  'diego.alvarez@example.com',
  'hannah.berg@example.com',
];

const FAILED_RECIPIENTS = ['bounced.mailbox@example.net'];

export async function seedDatabase(db: Database, options: SeedOptions): Promise<SeedSummary> {
  const now = options.now ?? new Date();
  const userEmail = options.userEmail.trim().toLowerCase();

  const user = await db.user.upsert({
    where: { email: userEmail },
    update: {},
    create: { email: userEmail, name: 'Demo User' },
  });

  const [sales, support] = await Promise.all(
    [
      { email: 'demo.sales@ethereal.email', displayName: 'Demo User (Sales)', isDefault: true },
      {
        email: 'demo.support@ethereal.email',
        displayName: 'Demo User (Support)',
        isDefault: false,
      },
    ].map((sender) =>
      db.sender.upsert({
        where: { userId_email: { userId: user.id, email: sender.email } },
        update: {},
        create: {
          ...sender,
          userId: user.id,
          smtpHost: 'smtp.ethereal.email',
          smtpPort: 587,
          smtpUser: sender.email,
          smtpPassEncrypted: UNPROVISIONED_SMTP_SECRET,
        },
      }),
    ),
  );
  if (!sales || !support) throw new Error('Seed senders were not created.');

  const upcoming = await db.emailCampaign.upsert({
    where: { userId_idempotencyKey: { userId: user.id, idempotencyKey: 'seed-upcoming' } },
    update: {},
    create: {
      userId: user.id,
      senderId: sales.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just wanted to follow up on our meeting last week.</p>',
      bodyText: 'Hi, just wanted to follow up on our meeting last week.',
      startAt: new Date(now.getTime() + 30 * DAY),
      delayMs: 2000,
      hourlyLimit: 200,
      totalRecipients: SCHEDULED_RECIPIENTS.length,
      idempotencyKey: 'seed-upcoming',
      requestHash: 'seed',
    },
  });

  const finished = await db.emailCampaign.upsert({
    where: { userId_idempotencyKey: { userId: user.id, idempotencyKey: 'seed-finished' } },
    update: {},
    create: {
      userId: user.id,
      senderId: support.id,
      subject: 'Re: Project update',
      bodyHtml: '<p>Thanks for the update. Looks good!</p>',
      bodyText: 'Thanks for the update. Looks good!',
      startAt: new Date(now.getTime() - 3 * 60 * MINUTE),
      delayMs: 2000,
      hourlyLimit: 200,
      totalRecipients: SENT_RECIPIENTS.length + FAILED_RECIPIENTS.length,
      idempotencyKey: 'seed-finished',
      requestHash: 'seed',
    },
  });

  const rows: Prisma.EmailCreateManyInput[] = [];

  SCHEDULED_RECIPIENTS.forEach((recipient, sequence) => {
    const id = newId();
    rows.push({
      id,
      bullJobId: emailJobId(id),
      campaignId: upcoming.id,
      userId: user.id,
      senderId: sales.id,
      recipient,
      sequence,
      scheduledAt: new Date(upcoming.startAt.getTime() + sequence * upcoming.delayMs),
    });
  });

  SENT_RECIPIENTS.forEach((recipient, sequence) => {
    const id = newId();
    const sentAt = new Date(finished.startAt.getTime() + sequence * finished.delayMs);
    rows.push({
      id,
      bullJobId: emailJobId(id),
      campaignId: finished.id,
      userId: user.id,
      senderId: support.id,
      recipient,
      sequence,
      scheduledAt: sentAt,
      enqueuedAt: finished.startAt,
      status: 'SENT',
      attemptCount: 1,
      sentAt,
      finalizedAt: sentAt,
      messageId: `<${id}@ethereal.email>`,
      smtpResponse: '250 Accepted',
      version: 3,
    });
  });

  FAILED_RECIPIENTS.forEach((recipient, index) => {
    const id = newId();
    const sequence = SENT_RECIPIENTS.length + index;
    const failedAt = new Date(finished.startAt.getTime() + sequence * finished.delayMs);
    rows.push({
      id,
      bullJobId: emailJobId(id),
      campaignId: finished.id,
      userId: user.id,
      senderId: support.id,
      recipient,
      sequence,
      scheduledAt: failedAt,
      enqueuedAt: finished.startAt,
      status: 'FAILED',
      attemptCount: 1,
      failedAt,
      finalizedAt: failedAt,
      failureCode: 'SMTP_PERMANENT',
      failureReason: '550 5.1.1 Mailbox does not exist',
      version: 3,
    });
  });

  // On a repeat run every row collides with the (campaign, recipient) unique
  // constraint and is skipped.
  const { count } = await db.email.createMany({ data: rows, skipDuplicates: true });

  return { userId: user.id, senders: 2, campaigns: 2, emailsCreated: count };
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed: NODE_ENV is "production".');
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Run the seed with: npm run db:seed -w backend');
  }

  const db = createDatabase({ url, poolSize: 2 });
  try {
    const userEmail = process.env.SEED_USER_EMAIL ?? 'demo.user@example.com';
    const summary = await seedDatabase(db, { userEmail });
    console.log(
      `Seeded ${userEmail}: ${summary.senders} senders, ${summary.campaigns} campaigns, ` +
        `${summary.emailsCreated} new emails.`,
    );
  } finally {
    await db.$disconnect();
  }
}

// Run only when executed as a script, not when imported by a test.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
