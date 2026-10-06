import { describe, expect, it } from 'vitest';
import type { EmailDetail, EmailListItem } from '../../../src/modules/emails/email.service.js';
import { newId } from '../../../src/lib/ids.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import {
  createCampaign,
  createEmail,
  createSender,
  failedAt,
  sentAt,
} from '../../helpers/factories.js';
import { dataOf, errorOf } from '../../helpers/http.js';

const at = (minute: number) => new Date(Date.UTC(2026, 9, 6, 10, minute));
const metaOf = (response: { body: unknown }) => (response.body as { meta?: unknown }).meta;

describe('email lists', () => {
  const { app, db } = useTestApp();

  /** A signed-in user with one sender and one campaign to put emails in. */
  const setup = async (campaignFields: Parameters<typeof createCampaign>[1] = {}) => {
    const signedIn = await loginAs(app);
    const sender = await createSender(db, { userId: signedIn.user.id, displayName: 'Oliver' });
    const campaign = await createCampaign(db, {
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi John,</p><p>just wanted to follow up on our meeting.</p>',
      bodyText: 'Hi John,\n\njust wanted to follow up on our meeting.',
      ...campaignFields,
    });
    let sequence = 0;
    const email = (fields: Parameters<typeof createEmail>[1] = {}) =>
      createEmail(db, { campaignId: campaign.id, sequence: sequence++, ...fields });
    return { ...signedIn, sender, campaign, email };
  };

  describe('GET /api/emails/scheduled', () => {
    it('returns scheduled emails, soonest first, with everything a row shows', async () => {
      const { agent, sender, campaign, email } = await setup();
      const later = await email({ recipient: 'olive@example.com', scheduledAt: at(30) });
      const sooner = await email({ recipient: 'john@example.com', scheduledAt: at(10) });

      const response = await agent.get('/api/emails/scheduled');

      expect(response.status).toBe(200);
      expect(dataOf<EmailListItem[]>(response)).toEqual([
        {
          id: sooner.id,
          recipient: 'john@example.com',
          subject: 'Meeting follow-up',
          preview: 'Hi John, just wanted to follow up on our meeting.',
          status: 'scheduled',
          scheduledAt: '2026-10-06T10:10:00.000Z',
          deferredUntil: null,
          sentAt: null,
          failedAt: null,
          failureReason: null,
          sender: { id: sender.id, email: sender.email, displayName: 'Oliver' },
          campaignId: campaign.id,
        },
        expect.objectContaining({ id: later.id, recipient: 'olive@example.com' }),
      ]);
      expect(metaOf(response)).toEqual({ page: 1, pageSize: 25, total: 2, totalPages: 1 });
    });

    it('includes emails being sent right now, and excludes finished ones', async () => {
      const { agent, email } = await setup();
      await email({ scheduledAt: at(1) });
      await email({
        scheduledAt: at(2),
        status: 'PROCESSING',
        claimToken: newId(),
        processingStartedAt: at(2),
      });
      await email(sentAt(at(3)));
      await email(failedAt(at(4)));

      const items = dataOf<EmailListItem[]>(await agent.get('/api/emails/scheduled'));

      expect(items.map((item) => item.status)).toEqual(['scheduled', 'processing']);
    });

    it('shows where a rate-limited email was moved to', async () => {
      const { agent, email } = await setup();
      await email({ scheduledAt: at(5), deferredUntil: at(60) });

      const [item] = dataOf<EmailListItem[]>(await agent.get('/api/emails/scheduled'));

      expect(item).toMatchObject({
        scheduledAt: '2026-10-06T10:05:00.000Z',
        deferredUntil: '2026-10-06T11:00:00.000Z',
      });
    });

    it('never returns the message body or anything about SMTP', async () => {
      const { agent, email } = await setup();
      await email();

      const response = await agent.get('/api/emails/scheduled');

      expect(response.text).not.toMatch(/bodyHtml|bodyText|<p>|smtp|claimToken|bullJobId/i);
    });

    it('cuts a long body down to a short preview', async () => {
      const { agent, email } = await setup({ bodyText: `Hello ${'word '.repeat(200)}` });
      await email();

      const [item] = dataOf<EmailListItem[]>(await agent.get('/api/emails/scheduled'));

      expect(item?.preview.length).toBeLessThanOrEqual(140);
      expect(item?.preview.endsWith('…')).toBe(true);
    });
  });

  describe('GET /api/emails/sent', () => {
    it('returns sent and failed emails, most recent first', async () => {
      const { agent, email } = await setup();
      await email({ recipient: 'first@example.com', ...sentAt(at(1)) });
      await email({ recipient: 'third@example.com', ...sentAt(at(3)) });
      await email({ recipient: 'second@example.com', ...failedAt(at(2), '550 no such user') });
      await email({ recipient: 'pending@example.com' });

      const items = dataOf<EmailListItem[]>(await agent.get('/api/emails/sent'));

      expect(items.map((item) => [item.recipient, item.status])).toEqual([
        ['third@example.com', 'sent'],
        ['second@example.com', 'failed'],
        ['first@example.com', 'sent'],
      ]);
      expect(items[0]).toMatchObject({ sentAt: '2026-10-06T10:03:00.000Z', failedAt: null });
      expect(items[1]).toMatchObject({
        sentAt: null,
        failedAt: '2026-10-06T10:02:00.000Z',
        failureReason: '550 no such user',
      });
    });

    it.each([
      ['sent', ['sent', 'sent']],
      ['failed', ['failed']],
    ])('filters by status=%s', async (status, expected) => {
      const { agent, email } = await setup();
      await email(sentAt(at(1)));
      await email(sentAt(at(2)));
      await email(failedAt(at(3)));

      const response = await agent.get('/api/emails/sent').query({ status });

      expect(dataOf<EmailListItem[]>(response).map((item) => item.status)).toEqual(expected);
      expect(metaOf(response)).toMatchObject({ total: expected.length });
    });
  });

  describe('pagination', () => {
    it('pages on the server: each page has its slice and the totals', async () => {
      const { agent, email } = await setup();
      for (let minute = 0; minute < 7; minute += 1) await email({ scheduledAt: at(minute) });

      const pages = await Promise.all(
        [1, 2, 3, 4].map((page) => agent.get('/api/emails/scheduled').query({ page, pageSize: 3 })),
      );

      expect(pages.map((response) => dataOf<EmailListItem[]>(response).length)).toEqual([
        3, 3, 1, 0,
      ]);
      expect(metaOf(pages[1] as { body: unknown })).toEqual({
        page: 2,
        pageSize: 3,
        total: 7,
        totalPages: 3,
      });
      const ids = pages.flatMap((response) =>
        dataOf<EmailListItem[]>(response).map((item) => item.id),
      );
      expect(new Set(ids).size).toBe(7);
    });

    it('neither repeats nor skips a row when many emails share the same time', async () => {
      const { agent, email } = await setup();
      for (let i = 0; i < 10; i += 1) await email({ scheduledAt: at(0) });

      const seen: string[] = [];
      for (const page of [1, 2, 3, 4]) {
        const response = await agent.get('/api/emails/scheduled').query({ page, pageSize: 3 });
        seen.push(...dataOf<EmailListItem[]>(response).map((item) => item.id));
      }

      expect(seen).toHaveLength(10);
      expect(new Set(seen).size).toBe(10);
    });

    it.each([
      [{ pageSize: 101 }, 'query.pageSize'],
      [{ pageSize: 0 }, 'query.pageSize'],
      [{ page: 0 }, 'query.page'],
      [{ page: 'two' }, 'query.page'],
      [{ senderId: 'not-a-uuid' }, 'query.senderId'],
    ])('rejects %o', async (query, path) => {
      const { agent } = await setup();

      const response = await agent.get('/api/emails/scheduled').query(query);

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe(path);
    });

    it('rejects an unknown status filter on the sent list', async () => {
      const { agent } = await setup();

      expect((await agent.get('/api/emails/sent').query({ status: 'scheduled' })).status).toBe(422);
    });
  });

  describe('filter by sender', () => {
    it("returns only that sender's emails", async () => {
      const { agent, user, email } = await setup();
      await email({ recipient: 'from-first@example.com' });
      const other = await createSender(db, { userId: user.id });
      const otherCampaign = await createCampaign(db, { senderId: other.id });
      await createEmail(db, { campaignId: otherCampaign.id, recipient: 'from-second@example.com' });

      const response = await agent.get('/api/emails/scheduled').query({ senderId: other.id });

      expect(dataOf<EmailListItem[]>(response).map((item) => item.recipient)).toEqual([
        'from-second@example.com',
      ]);
    });
  });

  describe('GET /api/emails/counts', () => {
    it('counts what each view holds', async () => {
      const { agent, email } = await setup();
      await email();
      await email();
      await email({ status: 'PROCESSING', claimToken: newId(), processingStartedAt: at(1) });
      await email(sentAt(at(2)));
      await email(failedAt(at(3)));
      await email({ status: 'CANCELLED', finalizedAt: at(4) });

      expect(dataOf(await agent.get('/api/emails/counts'))).toEqual({
        scheduled: 3,
        sent: 1,
        failed: 1,
      });
    });

    it('is all zeros for a new user', async () => {
      const { agent } = await loginAs(app);

      expect(dataOf(await agent.get('/api/emails/counts'))).toEqual({
        scheduled: 0,
        sent: 0,
        failed: 0,
      });
    });
  });

  describe('GET /api/emails/:id', () => {
    it('returns the full email, including the body and delivery details', async () => {
      const { agent, email } = await setup();
      const sent = await email({
        ...sentAt(at(5)),
        messageId: '<abc@ethereal.email>',
        previewUrl: 'https://ethereal.email/message/abc',
      });

      const detail = dataOf<EmailDetail>(await agent.get(`/api/emails/${sent.id}`));

      expect(detail).toMatchObject({
        id: sent.id,
        status: 'sent',
        subject: 'Meeting follow-up',
        bodyHtml: '<p>Hi John,</p><p>just wanted to follow up on our meeting.</p>',
        messageId: '<abc@ethereal.email>',
        previewUrl: 'https://ethereal.email/message/abc',
        attemptCount: 1,
        failureCode: null,
        sentAt: '2026-10-06T10:05:00.000Z',
      });
      expect(detail.createdAt).toMatch(/^\d{4}-/);
    });

    it('shows why a failed email failed', async () => {
      const { agent, email } = await setup();
      const failed = await email(failedAt(at(5), '550 5.1.1 Mailbox does not exist'));

      expect(dataOf<EmailDetail>(await agent.get(`/api/emails/${failed.id}`))).toMatchObject({
        status: 'failed',
        failureCode: 'SMTP_PERMANENT',
        failureReason: '550 5.1.1 Mailbox does not exist',
      });
    });

    it('never exposes the claim token or the queue job ID', async () => {
      const { agent, email } = await setup();
      const processing = await email({
        status: 'PROCESSING',
        claimToken: newId(),
        processingStartedAt: at(1),
      });

      const response = await agent.get(`/api/emails/${processing.id}`);

      expect(response.text).not.toMatch(/claimToken|bullJobId|smtp/i);
      expect(response.text).not.toContain(processing.claimToken);
    });

    it('returns 404 for an unknown ID and 422 for a malformed one', async () => {
      const { agent } = await setup();

      expect((await agent.get(`/api/emails/${newId()}`)).status).toBe(404);
      expect((await agent.get('/api/emails/not-a-uuid')).status).toBe(422);
    });
  });

  describe('isolation between users', () => {
    it('shows each user only their own emails in every list and count', async () => {
      const { alice, bob } = await twoUsers(app);
      const aliceSender = await createSender(db, { userId: alice.user.id });
      const aliceCampaign = await createCampaign(db, { senderId: aliceSender.id });
      await createEmail(db, { campaignId: aliceCampaign.id, sequence: 0 });
      await createEmail(db, { campaignId: aliceCampaign.id, sequence: 1, ...sentAt(at(1)) });

      expect(dataOf(await bob.agent.get('/api/emails/scheduled'))).toEqual([]);
      expect(dataOf(await bob.agent.get('/api/emails/sent'))).toEqual([]);
      expect(dataOf(await bob.agent.get('/api/emails/counts'))).toEqual({
        scheduled: 0,
        sent: 0,
        failed: 0,
      });
      expect(dataOf<EmailListItem[]>(await alice.agent.get('/api/emails/scheduled'))).toHaveLength(
        1,
      );
      expect(dataOf<EmailListItem[]>(await alice.agent.get('/api/emails/sent'))).toHaveLength(1);
    });

    it("answers 404 for another user's email, exactly as for one that does not exist", async () => {
      const { alice, bob } = await twoUsers(app);
      const aliceSender = await createSender(db, { userId: alice.user.id });
      const aliceCampaign = await createCampaign(db, { senderId: aliceSender.id });
      const email = await createEmail(db, { campaignId: aliceCampaign.id });

      const theirs = await bob.agent.get(`/api/emails/${email.id}`);
      const missing = await bob.agent.get(`/api/emails/${newId()}`);

      expect(theirs.status).toBe(404);
      expect({ ...errorOf(theirs), requestId: '' }).toEqual({ ...errorOf(missing), requestId: '' });
      expect((await alice.agent.get(`/api/emails/${email.id}`)).status).toBe(200);
    });

    it("ignores a senderId filter that names another user's sender", async () => {
      const { alice, bob } = await twoUsers(app);
      const aliceSender = await createSender(db, { userId: alice.user.id });
      const aliceCampaign = await createCampaign(db, { senderId: aliceSender.id });
      await createEmail(db, { campaignId: aliceCampaign.id });

      const response = await bob.agent
        .get('/api/emails/scheduled')
        .query({ senderId: aliceSender.id });

      expect(dataOf(response)).toEqual([]);
    });
  });
});
