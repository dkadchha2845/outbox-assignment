import type { Database } from '../../db/client.js';
import type { EmailStatus, Prisma } from '../../generated/prisma/client.js';

/**
 * Data access for emails.
 *
 * Status transitions
 * ------------------
 * Every change of status is ONE conditional UPDATE that names the status the
 * row must currently have (and, when leaving PROCESSING, the claim token of the
 * attempt that owns it). The method returns whether a row was changed.
 *
 * There is no "read the status, then decide, then write" anywhere. Two workers
 * that both try to claim the same email both send the same UPDATE; PostgreSQL
 * applies one, the other matches zero rows, and that worker learns from the
 * `false` return that the email is not its to send. This is what makes sending
 * idempotent under concurrency. See docs/DATABASE.md, section 4.
 *
 * Every transition also increments `version`, which orders updates in the
 * search index.
 *
 * Reads for the dashboard take the owner's `userId` and filter on it.
 */

const bump = { version: { increment: 1 } } as const;

/** Statuses shown on the Scheduled view and on the Sent view. */
export const SCHEDULED_VIEW: EmailStatus[] = ['SCHEDULED', 'PROCESSING'];
export const SENT_VIEW: EmailStatus[] = ['SENT', 'FAILED'];

const listSelect = {
  id: true,
  campaignId: true,
  recipient: true,
  status: true,
  scheduledAt: true,
  deferredUntil: true,
  sentAt: true,
  failedAt: true,
  failureReason: true,
  campaign: { select: { subject: true, bodyText: true } },
  sender: { select: { id: true, email: true, displayName: true } },
} satisfies Prisma.EmailSelect;

const detailSelect = {
  ...listSelect,
  attemptCount: true,
  failureCode: true,
  messageId: true,
  previewUrl: true,
  createdAt: true,
  updatedAt: true,
  campaign: { select: { subject: true, bodyText: true, bodyHtml: true } },
} satisfies Prisma.EmailSelect;

/** Everything the worker needs to send one email, in one query. */
const sendingSelect = {
  id: true,
  status: true,
  recipient: true,
  campaignId: true,
  userId: true,
  attemptCount: true,
  claimToken: true,
  processingStartedAt: true,
  campaign: {
    select: { subject: true, bodyHtml: true, bodyText: true, delayMs: true, hourlyLimit: true },
  },
  sender: {
    select: {
      id: true,
      email: true,
      displayName: true,
      isActive: true,
      smtpHost: true,
      smtpPort: true,
      smtpSecure: true,
      smtpUser: true,
      smtpPassEncrypted: true,
      hourlyLimit: true,
      minDelayMs: true,
    },
  },
} satisfies Prisma.EmailSelect;

/** Everything the search index holds about one email, in one query. */
const indexingSelect = {
  id: true,
  userId: true,
  campaignId: true,
  senderId: true,
  recipient: true,
  sequence: true,
  status: true,
  scheduledAt: true,
  deferredUntil: true,
  sentAt: true,
  failedAt: true,
  failureReason: true,
  messageId: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  campaign: { select: { subject: true, bodyText: true } },
  sender: { select: { email: true, displayName: true } },
} satisfies Prisma.EmailSelect;

export type EmailListRow = Prisma.EmailGetPayload<{ select: typeof listSelect }>;
export type EmailForSending = Prisma.EmailGetPayload<{ select: typeof sendingSelect }>;
export type EmailDetailRow = Prisma.EmailGetPayload<{ select: typeof detailSelect }>;
export type EmailForIndexing = Prisma.EmailGetPayload<{ select: typeof indexingSelect }>;

/** What is needed to create the queue job of a stored email. */
export interface PendingEmail {
  id: string;
  campaignId: string;
  senderId: string;
  userId: string;
  scheduledAt: Date;
}

export interface PageRequest {
  page: number;
  pageSize: number;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface EmailRepository {
  // --- Transitions ------------------------------------------------------------

  /** SCHEDULED → PROCESSING. True if this caller now owns the email. */
  claim(id: string, claimToken: string, now?: Date): Promise<boolean>;

  /** PROCESSING → SENT, by the attempt holding `claimToken`. */
  markSent(
    id: string,
    claimToken: string,
    result: {
      sentAt: Date;
      messageId: string;
      smtpResponse?: string | null;
      previewUrl?: string | null;
    },
  ): Promise<boolean>;

  /** PROCESSING → FAILED, by the attempt holding `claimToken`. Final. */
  markFailed(
    id: string,
    claimToken: string,
    failure: { failedAt: Date; code: string; reason: string },
  ): Promise<boolean>;

  /**
   * PROCESSING → SCHEDULED, by the attempt holding `claimToken`: the send did
   * not happen and is safe to try again. `reason` records why.
   */
  release(id: string, claimToken: string, reason: string): Promise<boolean>;

  /**
   * Records that the limiter has moved a scheduled email to a later time
   * because its sender's window was full. Not a change of status: the email
   * stays SCHEDULED. Returns false if nothing needed changing (it already says
   * so, or the email is no longer waiting).
   */
  markDeferred(id: string, until: Date): Promise<boolean>;

  // --- Reads for the worker --------------------------------------------------------

  /**
   * The email with its campaign and sender. Not scoped to a user: the worker
   * acts for the system, on IDs that came from the queue.
   */
  findForSending(id: string): Promise<EmailForSending | null>;

  /**
   * How many of a sender's emails were planned for before `before` and are
   * still waiting. Asked when the sender reaches its limit: these are the
   * ones the limit is holding back. `exceptIds` leaves out emails that are on
   * their way: released by the limiter, and not yet marked as sending.
   */
  countScheduledBefore(senderId: string, before: Date, exceptIds?: string[]): Promise<number>;

  // --- Reads for the search index ------------------------------------------------
  // Like the worker's read, these are not scoped to a user: the indexer acts
  // for the system, and each document it writes carries its owner's ID.

  /** These emails as they are now. IDs that no longer exist are simply absent. */
  findForIndexing(ids: string[]): Promise<EmailForIndexing[]>;

  /** One page of a campaign's emails, in sequence, after `afterSequence`. */
  pageCampaignForIndexing(options: {
    campaignId: string;
    afterSequence?: number | undefined;
    limit: number;
  }): Promise<EmailForIndexing[]>;

  /**
   * One page of every email there is, in ID order, after `afterId`. For
   * rebuilding the index. With `changedSince`, only emails changed at or after
   * that time.
   */
  pageAllForIndexing(options: {
    afterId?: string | undefined;
    changedSince?: Date | undefined;
    limit: number;
  }): Promise<EmailForIndexing[]>;

  // --- Queue bookkeeping ----------------------------------------------------------

  /**
   * Scheduled emails that have no queue job yet, oldest first. Normally there
   * are none for longer than the moment between storing a campaign and
   * enqueueing it; any that remain are from a request that was interrupted.
   */
  findPendingEnqueue(options: {
    campaignId?: string | undefined;
    /** Return only rows after this ID, to page through a large set. */
    afterId?: string | undefined;
    limit: number;
  }): Promise<PendingEmail[]>;

  /** Records that these emails now have queue jobs. */
  markEnqueued(ids: string[], at: Date): Promise<void>;

  // --- Reads for the dashboard --------------------------------------------------

  listScheduled(
    userId: string,
    options: PageRequest & { senderId?: string | undefined },
  ): Promise<Page<EmailListRow>>;

  listSent(
    userId: string,
    options: PageRequest & {
      status?: 'SENT' | 'FAILED' | undefined;
      senderId?: string | undefined;
    },
  ): Promise<Page<EmailListRow>>;

  counts(userId: string): Promise<{ scheduled: number; sent: number; failed: number }>;

  findDetail(userId: string, id: string): Promise<EmailDetailRow | null>;
}

export function createEmailRepository(db: Database): EmailRepository {
  const page = async (
    where: Prisma.EmailWhereInput,
    orderBy: Prisma.EmailOrderByWithRelationInput[],
    { page: pageNumber, pageSize }: PageRequest,
  ): Promise<Page<EmailListRow>> => {
    const [items, total] = await Promise.all([
      db.email.findMany({
        where,
        orderBy,
        skip: (pageNumber - 1) * pageSize,
        take: pageSize,
        select: listSelect,
      }),
      db.email.count({ where }),
    ]);
    return { items, total };
  };

  return {
    async claim(id, claimToken, now = new Date()) {
      const { count } = await db.email.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: {
          status: 'PROCESSING',
          claimToken,
          processingStartedAt: now,
          attemptCount: { increment: 1 },
          ...bump,
        },
      });
      return count === 1;
    },

    async markSent(id, claimToken, result) {
      const { count } = await db.email.updateMany({
        where: { id, status: 'PROCESSING', claimToken },
        data: {
          status: 'SENT',
          sentAt: result.sentAt,
          finalizedAt: result.sentAt,
          messageId: result.messageId,
          smtpResponse: result.smtpResponse ?? null,
          previewUrl: result.previewUrl ?? null,
          failureReason: null,
          claimToken: null,
          ...bump,
        },
      });
      return count === 1;
    },

    async markFailed(id, claimToken, failure) {
      const { count } = await db.email.updateMany({
        where: { id, status: 'PROCESSING', claimToken },
        data: {
          status: 'FAILED',
          failedAt: failure.failedAt,
          finalizedAt: failure.failedAt,
          failureCode: failure.code,
          failureReason: failure.reason,
          claimToken: null,
          ...bump,
        },
      });
      return count === 1;
    },

    async release(id, claimToken, reason) {
      const { count } = await db.email.updateMany({
        where: { id, status: 'PROCESSING', claimToken },
        data: {
          status: 'SCHEDULED',
          claimToken: null,
          processingStartedAt: null,
          failureReason: reason,
          ...bump,
        },
      });
      return count === 1;
    },

    async markDeferred(id, until) {
      const { count } = await db.email.updateMany({
        // Only if it would change something, so that a job asking twice does
        // not bump the version twice.
        where: {
          id,
          status: 'SCHEDULED',
          OR: [{ deferredUntil: null }, { deferredUntil: { not: until } }],
        },
        data: { deferredUntil: until, ...bump },
      });
      return count === 1;
    },

    findForSending(id) {
      return db.email.findUnique({ where: { id }, select: sendingSelect });
    },

    countScheduledBefore(senderId, before, exceptIds = []) {
      // Served by the index on (sender_id, status, scheduled_at).
      return db.email.count({
        where: {
          senderId,
          status: 'SCHEDULED',
          scheduledAt: { lt: before },
          ...(exceptIds.length > 0 ? { id: { notIn: exceptIds } } : {}),
        },
      });
    },

    findForIndexing(ids) {
      if (ids.length === 0) return Promise.resolve([]);
      return db.email.findMany({ where: { id: { in: ids } }, select: indexingSelect });
    },

    pageCampaignForIndexing({ campaignId, afterSequence, limit }) {
      // Served by the unique index on (campaign_id, sequence).
      return db.email.findMany({
        where: {
          campaignId,
          ...(afterSequence === undefined ? {} : { sequence: { gt: afterSequence } }),
        },
        orderBy: { sequence: 'asc' },
        take: limit,
        select: indexingSelect,
      });
    },

    pageAllForIndexing({ afterId, changedSince, limit }) {
      return db.email.findMany({
        where: {
          ...(afterId ? { id: { gt: afterId } } : {}),
          ...(changedSince ? { updatedAt: { gte: changedSince } } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit,
        select: indexingSelect,
      });
    },

    findPendingEnqueue({ campaignId, afterId, limit }) {
      // Served by the partial index on rows with status SCHEDULED and no
      // enqueued_at, which is nearly always empty.
      return db.email.findMany({
        where: {
          status: 'SCHEDULED',
          enqueuedAt: null,
          ...(campaignId ? { campaignId } : {}),
          ...(afterId ? { id: { gt: afterId } } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit,
        select: { id: true, campaignId: true, senderId: true, userId: true, scheduledAt: true },
      });
    },

    async markEnqueued(ids, at) {
      if (ids.length === 0) return;
      await db.email.updateMany({
        where: { id: { in: ids }, enqueuedAt: null },
        data: { enqueuedAt: at },
      });
    },

    listScheduled(userId, options) {
      return page(
        {
          userId,
          status: { in: SCHEDULED_VIEW },
          ...(options.senderId ? { senderId: options.senderId } : {}),
        },
        // The ID breaks ties, so pages never overlap or skip when times are equal.
        [{ scheduledAt: 'asc' }, { id: 'asc' }],
        options,
      );
    },

    listSent(userId, options) {
      return page(
        {
          userId,
          status: options.status ?? { in: SENT_VIEW },
          ...(options.senderId ? { senderId: options.senderId } : {}),
        },
        [{ finalizedAt: 'desc' }, { id: 'desc' }],
        options,
      );
    },

    async counts(userId) {
      const groups = await db.email.groupBy({
        by: ['status'],
        where: { userId },
        _count: { _all: true },
      });
      const of = (...statuses: EmailStatus[]): number =>
        groups
          .filter((group) => statuses.includes(group.status))
          .reduce((sum, group) => sum + group._count._all, 0);

      return { scheduled: of(...SCHEDULED_VIEW), sent: of('SENT'), failed: of('FAILED') };
    },

    findDetail(userId, id) {
      return db.email.findFirst({ where: { id, userId }, select: detailSelect });
    },
  };
}
