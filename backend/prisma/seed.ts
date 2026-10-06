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
 * Senders: each of the two gets a real Ethereal mailbox, created over the
 * network, with its password stored encrypted under ENCRYPTION_KEY. If Ethereal
 * cannot be reached (or ENCRYPTION_KEY is not set) the sender is still created,
 * marked as having no mailbox; running the seed again later gives it one. An
 * email sent from a sender without a mailbox fails with a clear reason.
 *
 * The scheduled emails are 30 days out and have no queue job. Rows like that
 * are what the API's startup repair picks up, so starting the API turns them
 * into real delayed jobs.
 */
import { pathToFileURL } from 'node:url';
import { createDatabase, type Database } from '../src/db/client.js';
import type { Prisma, Sender } from '../src/generated/prisma/client.js';
import { createSecretBox, type SecretBox } from '../src/lib/crypto.js';
import { newId } from '../src/lib/ids.js';
import { createEtherealProvisioner } from '../src/modules/senders/ethereal.provisioner.js';
import type { MailboxProvisioner } from '../src/modules/senders/mailbox-provisioner.js';
import { smtpPasswordContext } from '../src/modules/senders/sender.service.js';
import { emailJobId } from '../src/queues/names.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Marks a sender whose mailbox has not been provisioned. Not valid ciphertext, so it cannot be decrypted. */
export const UNPROVISIONED_SMTP_SECRET = 'unprovisioned';

export interface SeedOptions {
  userEmail: string;
  now?: Date;
  /** What is needed to give the senders real mailboxes. Without it they get none. */
  mailboxes?: { provisioner: MailboxProvisioner; secrets: SecretBox };
}

export interface SeedSummary {
  userId: string;
  senders: number;
  /** Senders that still have no mailbox after this run. */
  sendersWithoutMailbox: number;
  campaigns: number;
  emailsCreated: number;
}

const SEED_SENDERS = [
  { displayName: 'Demo User (Sales)', placeholder: 'demo.sales@ethereal.email', isDefault: true },
  {
    displayName: 'Demo User (Support)',
    placeholder: 'demo.support@ethereal.email',
    isDefault: false,
  },
] as const;

/**
 * Finds or creates one seed sender, and gives it a mailbox if it has none and
 * one can be created. The display name identifies it across runs, because its
 * address is only known once Ethereal has assigned one.
 */
async function seedSender(
  db: Database,
  userId: string,
  spec: (typeof SEED_SENDERS)[number],
  mailboxes: SeedOptions['mailboxes'],
): Promise<Sender> {
  const existing = await db.sender.findFirst({ where: { userId, displayName: spec.displayName } });
  if (existing && existing.smtpPassEncrypted !== UNPROVISIONED_SMTP_SECRET) return existing;

  // A sender is useful to the dashboard without a mailbox, so failing to get
  // one (no network) does not fail the seed.
  const mailbox = mailboxes ? await mailboxes.provisioner.provision().catch(() => null) : null;

  if (!mailbox || !mailboxes) {
    return (
      existing ??
      db.sender.create({
        data: {
          userId,
          email: spec.placeholder,
          displayName: spec.displayName,
          isDefault: spec.isDefault,
          smtpHost: 'smtp.ethereal.email',
          smtpPort: 587,
          smtpUser: spec.placeholder,
          smtpPassEncrypted: UNPROVISIONED_SMTP_SECRET,
        },
      })
    );
  }

  // The ID is fixed before the write: the password is encrypted under it.
  const id = existing?.id ?? newId();
  const connection = {
    email: mailbox.email.trim().toLowerCase(),
    smtpHost: mailbox.smtpHost,
    smtpPort: mailbox.smtpPort,
    smtpSecure: mailbox.smtpSecure,
    smtpUser: mailbox.smtpUser,
    smtpPassEncrypted: mailboxes.secrets.encrypt(mailbox.smtpPass, smtpPasswordContext(id)),
  };
  return existing
    ? db.sender.update({ where: { id }, data: connection })
    : db.sender.create({
        data: {
          id,
          userId,
          displayName: spec.displayName,
          isDefault: spec.isDefault,
          ...connection,
        },
      });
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

  // One at a time: the default sender must exist before the other one.
  const sales = await seedSender(db, user.id, SEED_SENDERS[0], options.mailboxes);
  const support = await seedSender(db, user.id, SEED_SENDERS[1], options.mailboxes);
  const sendersWithoutMailbox = [sales, support].filter(
    (sender) => sender.smtpPassEncrypted === UNPROVISIONED_SMTP_SECRET,
  ).length;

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

  return {
    userId: user.id,
    senders: 2,
    sendersWithoutMailbox,
    campaigns: 2,
    emailsCreated: count,
  };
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
    const encryptionKey = Buffer.from(process.env.ENCRYPTION_KEY ?? '', 'base64');
    const summary = await seedDatabase(db, {
      userEmail,
      ...(encryptionKey.length === 32
        ? {
            mailboxes: {
              provisioner: createEtherealProvisioner(),
              secrets: createSecretBox(encryptionKey),
            },
          }
        : {}),
    });
    console.log(
      `Seeded ${userEmail}: ${summary.senders} senders, ${summary.campaigns} campaigns, ` +
        `${summary.emailsCreated} new emails.`,
    );
    if (summary.sendersWithoutMailbox > 0) {
      console.warn(
        `${summary.sendersWithoutMailbox} sender(s) have no Ethereal mailbox: ` +
          (encryptionKey.length === 32
            ? 'Ethereal could not be reached.'
            : 'ENCRYPTION_KEY is not set.') +
          ' Run the seed again to give them one.',
      );
    }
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
