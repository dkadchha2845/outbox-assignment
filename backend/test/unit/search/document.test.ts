import { describe, expect, it } from 'vitest';
import type { EmailForIndexing } from '../../../src/modules/emails/email.repository.js';
import {
  HIGHLIGHT_END,
  HIGHLIGHT_START,
  SEARCH_STATUSES,
  toSearchDocument,
} from '../../../src/modules/search/document.js';

const at = (iso: string): Date => new Date(iso);

/** A scheduled email as the indexer reads it, with nothing optional set. */
const email = (overrides: Record<string, unknown> = {}): EmailForIndexing =>
  ({
    id: '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b',
    userId: '0192a1b2-0000-7000-8000-00000000000a',
    campaignId: '0192a1b2-0000-7000-8000-0000000000cc',
    senderId: '0192a1b2-0000-7000-8000-0000000000aa',
    recipient: 'john.smith@example.com',
    status: 'SCHEDULED',
    scheduledAt: at('2026-10-06T09:15:12.000Z'),
    deferredUntil: null,
    sentAt: null,
    failedAt: null,
    messageId: null,
    failureReason: null,
    createdAt: at('2026-10-06T09:00:00.000Z'),
    updatedAt: at('2026-10-06T09:00:01.000Z'),
    version: 1,
    sender: { email: 'oliver.brown@ethereal.email', displayName: 'Oliver Brown' },
    campaign: { subject: 'Meeting follow-up', bodyText: 'Hi John, just following up.' },
    ...overrides,
  }) as unknown as EmailForIndexing;

describe('toSearchDocument', () => {
  it('is a flat copy of the row, its sender, and its campaign, with times in ISO 8601', () => {
    expect(toSearchDocument(email())).toEqual({
      id: '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b',
      userId: '0192a1b2-0000-7000-8000-00000000000a',
      campaignId: '0192a1b2-0000-7000-8000-0000000000cc',
      senderId: '0192a1b2-0000-7000-8000-0000000000aa',
      senderEmail: 'oliver.brown@ethereal.email',
      senderName: 'Oliver Brown',
      recipient: 'john.smith@example.com',
      subject: 'Meeting follow-up',
      bodyText: 'Hi John, just following up.',
      status: 'scheduled',
      scheduledAt: '2026-10-06T09:15:12.000Z',
      createdAt: '2026-10-06T09:00:00.000Z',
      updatedAt: '2026-10-06T09:00:01.000Z',
    });
  });

  it('leaves out what has no value, and never writes a null', () => {
    const document = toSearchDocument(email());

    for (const field of ['deferredUntil', 'sentAt', 'failedAt', 'messageId', 'failureReason']) {
      expect(document).not.toHaveProperty(field);
    }
    expect(Object.values(document)).not.toContain(null);
  });

  it('carries the optional fields once they have values', () => {
    const document = toSearchDocument(
      email({
        status: 'FAILED',
        deferredUntil: at('2026-10-06T10:00:00.000Z'),
        sentAt: at('2026-10-06T10:00:02.000Z'),
        failedAt: at('2026-10-06T10:00:03.000Z'),
        messageId: '<0192a1b2@ethereal.email>',
        failureReason: 'The mailbox is full (552).',
      }),
    );

    expect(document).toMatchObject({
      status: 'failed',
      deferredUntil: '2026-10-06T10:00:00.000Z',
      sentAt: '2026-10-06T10:00:02.000Z',
      failedAt: '2026-10-06T10:00:03.000Z',
      messageId: '<0192a1b2@ethereal.email>',
      failureReason: 'The mailbox is full (552).',
    });
  });

  it.each(['SCHEDULED', 'PROCESSING', 'SENT', 'FAILED'])(
    'spells the status %s as the API does',
    (status) => {
      const spelled = toSearchDocument(email({ status })).status;

      expect(spelled).toBe(status.toLowerCase());
      expect(SEARCH_STATUSES).toContain(spelled);
    },
  );

  it('removes the highlight marks from everything a user wrote, so that stored text cannot fake a match', () => {
    const marked = (text: string): string => `${HIGHLIGHT_START}${text}${HIGHLIGHT_END}`;
    const document = toSearchDocument(
      email({
        failureReason: `rejected: ${marked('spam')}`,
        campaign: { subject: `${marked('Free')} offer`, bodyText: `Click ${marked('here')} now` },
      }),
    );

    expect(document.subject).toBe('Free offer');
    expect(document.bodyText).toBe('Click here now');
    expect(document.failureReason).toBe('rejected: spam');
    expect(JSON.stringify(document)).not.toMatch(
      new RegExp(`[${HIGHLIGHT_START}${HIGHLIGHT_END}]`),
    );
  });

  it('holds exactly the fields of the index mapping, which rejects any other', () => {
    const full = toSearchDocument(
      email({
        deferredUntil: at('2026-10-06T10:00:00.000Z'),
        sentAt: at('2026-10-06T10:00:02.000Z'),
        failedAt: at('2026-10-06T10:00:03.000Z'),
        messageId: '<x@y>',
        failureReason: 'x',
      }),
    );

    expect(Object.keys(full).sort()).toEqual(
      [
        'bodyText',
        'campaignId',
        'createdAt',
        'deferredUntil',
        'failedAt',
        'failureReason',
        'id',
        'messageId',
        'recipient',
        'scheduledAt',
        'senderEmail',
        'senderId',
        'senderName',
        'sentAt',
        'status',
        'subject',
        'updatedAt',
        'userId',
      ].sort(),
    );
  });
});
