import type { EmailForIndexing } from '../emails/email.repository.js';

/**
 * An email as the search index holds it: a flat copy of the row with the
 * parts of its campaign and sender that are searched or shown in a result.
 * The fields are exactly those of the mapping in index-definition.ts, which
 * rejects anything else.
 */
export interface SearchDocument {
  id: string;
  userId: string;
  campaignId: string;
  senderId: string;
  senderEmail: string;
  senderName: string;
  recipient: string;
  subject: string;
  bodyText: string;
  status: SearchStatus;
  scheduledAt: string;
  deferredUntil?: string;
  sentAt?: string;
  failedAt?: string;
  createdAt: string;
  updatedAt: string;
  messageId?: string;
  failureReason?: string;
}

/** Statuses as the API spells them. */
export const SEARCH_STATUSES = ['scheduled', 'processing', 'sent', 'failed'] as const;
export type SearchStatus = (typeof SEARCH_STATUSES)[number];

/**
 * The two characters that mark a highlighted stretch in search results (see
 * query.ts). They are private-use code points, which no real text needs, and
 * they are removed from everything that is indexed, so that stored text can
 * never be mistaken for a mark.
 */
export const HIGHLIGHT_START = '';
export const HIGHLIGHT_END = '';
const MARKS = /[]/g;

const clean = (text: string): string => text.replace(MARKS, '');

export function toSearchDocument(email: EmailForIndexing): SearchDocument {
  return {
    id: email.id,
    userId: email.userId,
    campaignId: email.campaignId,
    senderId: email.senderId,
    senderEmail: email.sender.email,
    senderName: email.sender.displayName,
    recipient: email.recipient,
    subject: clean(email.campaign.subject),
    bodyText: clean(email.campaign.bodyText),
    status: email.status.toLowerCase() as SearchStatus,
    scheduledAt: email.scheduledAt.toISOString(),
    createdAt: email.createdAt.toISOString(),
    updatedAt: email.updatedAt.toISOString(),
    // A field with no value is left out, not sent as null.
    ...(email.deferredUntil ? { deferredUntil: email.deferredUntil.toISOString() } : {}),
    ...(email.sentAt ? { sentAt: email.sentAt.toISOString() } : {}),
    ...(email.failedAt ? { failedAt: email.failedAt.toISOString() } : {}),
    ...(email.messageId ? { messageId: email.messageId } : {}),
    ...(email.failureReason ? { failureReason: clean(email.failureReason) } : {}),
  };
}
