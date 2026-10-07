import { describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { newId } from '../../../src/lib/ids.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createEmail, failedAt, sentAt } from '../../helpers/factories.js';

const NOW = new Date('2026-10-06T10:00:00.000Z');
const sendResult = { sentAt: NOW, messageId: '<id@ethereal.email>', smtpResponse: '250 OK' };
const failure = { failedAt: NOW, code: 'SMTP_PERMANENT', reason: '550 no such user' };

describe('email status transitions', () => {
  const db = useTestDatabase();
  const emails = createEmailRepository(db);
  const row = (id: string) => db.email.findUniqueOrThrow({ where: { id } });

  /** An email that has been claimed, with the token of the attempt that owns it. */
  const claimed = async () => {
    const email = await createEmail(db);
    const token = newId();
    expect(await emails.claim(email.id, token, NOW)).toBe(true);
    return { id: email.id, token };
  };

  describe('claim: SCHEDULED → PROCESSING', () => {
    it('gives the email to the caller and records the attempt', async () => {
      const email = await createEmail(db);
      const token = newId();

      expect(await emails.claim(email.id, token, NOW)).toBe(true);

      expect(await row(email.id)).toMatchObject({
        status: 'PROCESSING',
        claimToken: token,
        processingStartedAt: NOW,
        attemptCount: 1,
        version: 2,
      });
    });

    it('refuses a second claim, and leaves the first owner in place', async () => {
      const { id, token } = await claimed();

      expect(await emails.claim(id, newId(), NOW)).toBe(false);

      expect(await row(id)).toMatchObject({ claimToken: token, attemptCount: 1, version: 2 });
    });

    it('lets exactly one of many simultaneous claims win', async () => {
      const email = await createEmail(db);
      const tokens = Array.from({ length: 25 }, () => newId());

      const results = await Promise.all(tokens.map((token) => emails.claim(email.id, token, NOW)));

      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = tokens[results.indexOf(true)];
      expect(await row(email.id)).toMatchObject({
        status: 'PROCESSING',
        claimToken: winner,
        attemptCount: 1,
      });
    });

    it.each([
      ['SENT', sentAt(NOW)],
      ['FAILED', failedAt(NOW)],
      ['CANCELLED', { status: 'CANCELLED' as const, finalizedAt: NOW }],
    ])('refuses to claim an email that is already %s', async (_status, fields) => {
      const email = await createEmail(db, fields);

      expect(await emails.claim(email.id, newId(), NOW)).toBe(false);

      expect(await row(email.id)).toEqual(email);
    });

    it('returns false for an email that does not exist', async () => {
      expect(await emails.claim(newId(), newId(), NOW)).toBe(false);
    });
  });

  describe('markSent: PROCESSING → SENT', () => {
    it('records when it was sent and under which Message-ID', async () => {
      const { id, token } = await claimed();

      expect(
        await emails.markSent(id, token, {
          ...sendResult,
          previewUrl: 'https://ethereal.email/message/x',
        }),
      ).toBe(true);

      expect(await row(id)).toMatchObject({
        status: 'SENT',
        sentAt: NOW,
        finalizedAt: NOW,
        messageId: '<id@ethereal.email>',
        smtpResponse: '250 OK',
        previewUrl: 'https://ethereal.email/message/x',
        claimToken: null,
        version: 3,
      });
    });

    it('refuses an attempt that does not hold the claim', async () => {
      const { id, token } = await claimed();

      expect(await emails.markSent(id, newId(), sendResult)).toBe(false);

      expect(await row(id)).toMatchObject({
        status: 'PROCESSING',
        claimToken: token,
        sentAt: null,
      });
    });

    it('refuses an email that was never claimed', async () => {
      const email = await createEmail(db);

      expect(await emails.markSent(email.id, newId(), sendResult)).toBe(false);
      expect((await row(email.id)).status).toBe('SCHEDULED');
    });

    it('cannot be applied twice', async () => {
      const { id, token } = await claimed();
      await emails.markSent(id, token, sendResult);

      expect(await emails.markSent(id, token, { ...sendResult, messageId: '<second@x>' })).toBe(
        false,
      );
      expect((await row(id)).messageId).toBe('<id@ethereal.email>');
    });
  });

  describe('markFailed: PROCESSING → FAILED', () => {
    it('records when and why', async () => {
      const { id, token } = await claimed();

      expect(await emails.markFailed(id, token, failure)).toBe(true);

      expect(await row(id)).toMatchObject({
        status: 'FAILED',
        failedAt: NOW,
        finalizedAt: NOW,
        failureCode: 'SMTP_PERMANENT',
        failureReason: '550 no such user',
        claimToken: null,
        sentAt: null,
        version: 3,
      });
    });

    it('refuses an attempt that does not hold the claim', async () => {
      const { id } = await claimed();

      expect(await emails.markFailed(id, newId(), failure)).toBe(false);
      expect((await row(id)).status).toBe('PROCESSING');
    });
  });

  describe('release: PROCESSING → SCHEDULED', () => {
    it('puts the email back so it can be tried again, keeping the reason', async () => {
      const { id, token } = await claimed();

      expect(await emails.release(id, token, '421 try again later')).toBe(true);

      expect(await row(id)).toMatchObject({
        status: 'SCHEDULED',
        claimToken: null,
        processingStartedAt: null,
        failureReason: '421 try again later',
        attemptCount: 1,
        finalizedAt: null,
        version: 3,
      });
    });

    it('lets the next attempt claim it, and counts that attempt', async () => {
      const { id, token } = await claimed();
      await emails.release(id, token, '421 try again later');
      const second = newId();

      expect(await emails.claim(id, second, NOW)).toBe(true);
      expect(await row(id)).toMatchObject({ claimToken: second, attemptCount: 2, version: 4 });
    });

    it('clears the earlier error once the retry succeeds', async () => {
      const { id, token } = await claimed();
      await emails.release(id, token, '421 try again later');
      const second = newId();
      await emails.claim(id, second, NOW);

      await emails.markSent(id, second, sendResult);

      expect(await row(id)).toMatchObject({ status: 'SENT', failureReason: null, attemptCount: 2 });
    });

    it('refuses an attempt that does not hold the claim', async () => {
      const { id } = await claimed();

      expect(await emails.release(id, newId(), 'nope')).toBe(false);
      expect((await row(id)).status).toBe('PROCESSING');
    });
  });

  describe('an attempt that lost its claim', () => {
    it('cannot overwrite the result of the attempt that replaced it', async () => {
      // Attempt A claims, stalls, and is released on its behalf; attempt B
      // claims and sends. A then wakes up and tries to report its own outcome.
      const email = await createEmail(db);
      const a = newId();
      const b = newId();
      await emails.claim(email.id, a, NOW);
      await emails.release(email.id, a, 'stalled');
      await emails.claim(email.id, b, NOW);
      await emails.markSent(email.id, b, sendResult);

      expect(await emails.markFailed(email.id, a, failure)).toBe(false);
      expect(await emails.markSent(email.id, a, { ...sendResult, messageId: '<late@x>' })).toBe(
        false,
      );
      expect(await emails.release(email.id, a, 'late')).toBe(false);

      expect(await row(email.id)).toMatchObject({
        status: 'SENT',
        messageId: '<id@ethereal.email>',
        failedAt: null,
      });
    });
  });

  describe('terminal states', () => {
    it.each([
      ['SENT', sentAt(NOW)],
      ['FAILED', failedAt(NOW)],
    ])('nothing moves an email out of %s', async (_status, fields) => {
      const email = await createEmail(db, fields);
      const token = newId();

      const results = [
        await emails.claim(email.id, token, NOW),
        await emails.markSent(email.id, token, sendResult),
        await emails.markFailed(email.id, token, failure),
        await emails.release(email.id, token, 'retry'),
      ];

      expect(results).toEqual([false, false, false, false]);
      expect(await row(email.id)).toEqual(email);
    });
  });

  describe('markDeferred: a scheduled email moved to a later time by the limiter', () => {
    const LATER = new Date('2030-01-01T11:00:00.000Z');

    it('records the new time and leaves the email scheduled', async () => {
      const email = await createEmail(db);

      expect(await emails.markDeferred(email.id, LATER)).toBe(true);

      expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
        status: 'SCHEDULED',
        deferredUntil: LATER,
        scheduledAt: email.scheduledAt,
        attemptCount: 0,
        claimToken: null,
        version: email.version + 1,
      });
    });

    it('changes nothing when told the same time again', async () => {
      const email = await createEmail(db);
      await emails.markDeferred(email.id, LATER);
      const after = await db.email.findUniqueOrThrow({ where: { id: email.id } });

      expect(await emails.markDeferred(email.id, LATER)).toBe(false);

      expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toEqual(after);
    });

    it('records a further move', async () => {
      const email = await createEmail(db);
      await emails.markDeferred(email.id, LATER);
      const evenLater = new Date(LATER.getTime() + 3_600_000);

      expect(await emails.markDeferred(email.id, evenLater)).toBe(true);

      expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
        deferredUntil: evenLater,
        version: email.version + 2,
      });
    });

    it('does not touch an email that is being sent or is finished', async () => {
      const claimed = await createEmail(db);
      await emails.claim(claimed.id, newId());
      const sent = await createEmail(db);
      const token = newId();
      await emails.claim(sent.id, token);
      await emails.markSent(sent.id, token, { sentAt: new Date(), messageId: '<a@b>' });
      const before = await db.email.findMany({ orderBy: { id: 'asc' } });

      expect(await emails.markDeferred(claimed.id, LATER)).toBe(false);
      expect(await emails.markDeferred(sent.id, LATER)).toBe(false);

      expect(await db.email.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
    });

    it('is kept, as a record of the move, once the email has been sent', async () => {
      const email = await createEmail(db);
      await emails.markDeferred(email.id, LATER);
      const token = newId();
      await emails.claim(email.id, token);
      await emails.markSent(email.id, token, { sentAt: new Date(), messageId: '<a@b>' });

      expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
        status: 'SENT',
        deferredUntil: LATER,
      });
    });
  });
});
