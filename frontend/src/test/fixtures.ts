import type { EmailListItem } from '../types/api';

let counter = 0;

/** An email as the list endpoints return it. Scheduled, unless told otherwise. */
export function anEmail(overrides: Partial<EmailListItem> = {}): EmailListItem {
  counter += 1;
  return {
    id: `0192f3a1-0000-7000-8000-${String(counter).padStart(12, '0')}`,
    recipient: 'john.smith@example.com',
    subject: 'Meeting follow-up',
    preview: 'Hi John, just wanted to follow up on our meeting.',
    status: 'scheduled',
    scheduledAt: '2026-10-06T09:15:12.000Z',
    deferredUntil: null,
    sentAt: null,
    failedAt: null,
    failureReason: null,
    sender: {
      id: '0192f3a1-0000-7000-8000-0000000000aa',
      email: 'maud.kessler@ethereal.email',
      displayName: 'Oliver Brown',
    },
    campaignId: '0192f3a1-0000-7000-8000-0000000000cc',
    ...overrides,
  };
}

export const aSentEmail = (overrides: Partial<EmailListItem> = {}): EmailListItem =>
  anEmail({
    recipient: 'sarah.wilson@example.com',
    subject: 'Re: Project Update',
    preview: 'Thanks for the update, Sarah. Looks good!',
    status: 'sent',
    sentAt: '2026-10-06T09:15:14.000Z',
    ...overrides,
  });

/** A list response: the items and the `meta` the API sends with them. */
export function aPage<T>(
  items: T[],
  meta: { page?: number; pageSize?: number; total?: number } = {},
) {
  const pageSize = meta.pageSize ?? 25;
  const total = meta.total ?? items.length;
  return {
    success: true,
    data: items,
    meta: { page: meta.page ?? 1, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
}
