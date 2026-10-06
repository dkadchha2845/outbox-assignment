import type { PaginationMeta } from '../../http/envelope.js';
import { notFound } from '../../lib/errors.js';
import type {
  EmailDetailRow,
  EmailListRow,
  EmailRepository,
  PageRequest,
} from './email.repository.js';

/** Status as the API spells it. The database uses the same words in capitals. */
export type ApiEmailStatus = 'scheduled' | 'processing' | 'sent' | 'failed' | 'cancelled';

/** One row of the Scheduled or Sent view. See docs/API_SPEC.md, section 7. */
export interface EmailListItem {
  id: string;
  recipient: string;
  subject: string;
  /** The start of the message as plain text. */
  preview: string;
  status: ApiEmailStatus;
  scheduledAt: string;
  /** Set when the rate limiter moved the email into a later window. */
  deferredUntil: string | null;
  sentAt: string | null;
  failedAt: string | null;
  failureReason: string | null;
  sender: { id: string; email: string; displayName: string };
  campaignId: string;
}

export interface EmailDetail extends EmailListItem {
  /** Sanitized when the campaign was stored. */
  bodyHtml: string;
  messageId: string | null;
  previewUrl: string | null;
  attemptCount: number;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailService {
  listScheduled(
    userId: string,
    query: PageRequest & { senderId?: string | undefined },
  ): Promise<{ items: EmailListItem[]; meta: PaginationMeta }>;
  listSent(
    userId: string,
    query: PageRequest & { status?: 'sent' | 'failed' | undefined; senderId?: string | undefined },
  ): Promise<{ items: EmailListItem[]; meta: PaginationMeta }>;
  counts(userId: string): Promise<{ scheduled: number; sent: number; failed: number }>;
  detail(userId: string, id: string): Promise<EmailDetail>;
}

const PREVIEW_LENGTH = 140;

const iso = (date: Date | null): string | null => (date ? date.toISOString() : null);

function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= PREVIEW_LENGTH ? flat : `${flat.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…`;
}

function toListItem(row: EmailListRow | EmailDetailRow): EmailListItem {
  return {
    id: row.id,
    recipient: row.recipient,
    subject: row.campaign.subject,
    preview: previewOf(row.campaign.bodyText),
    status: row.status.toLowerCase() as ApiEmailStatus,
    scheduledAt: row.scheduledAt.toISOString(),
    deferredUntil: iso(row.deferredUntil),
    sentAt: iso(row.sentAt),
    failedAt: iso(row.failedAt),
    failureReason: row.failureReason,
    sender: row.sender,
    campaignId: row.campaignId,
  };
}

function toMeta(query: PageRequest, total: number): PaginationMeta {
  return {
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.ceil(total / query.pageSize),
  };
}

export function createEmailService(emails: EmailRepository): EmailService {
  return {
    async listScheduled(userId, query) {
      const { items, total } = await emails.listScheduled(userId, query);
      return { items: items.map(toListItem), meta: toMeta(query, total) };
    },

    async listSent(userId, query) {
      const status =
        query.status === 'sent' ? 'SENT' : query.status === 'failed' ? 'FAILED' : undefined;
      const { items, total } = await emails.listSent(userId, { ...query, status });
      return { items: items.map(toListItem), meta: toMeta(query, total) };
    },

    counts(userId) {
      return emails.counts(userId);
    },

    async detail(userId, id) {
      const row = await emails.findDetail(userId, id);
      // Missing and "belongs to someone else" are the same answer on purpose.
      if (!row) throw notFound('Email');

      return {
        ...toListItem(row),
        bodyHtml: row.campaign.bodyHtml,
        messageId: row.messageId,
        previewUrl: row.previewUrl,
        attemptCount: row.attemptCount,
        failureCode: row.failureCode,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },
  };
}
