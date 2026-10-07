import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../../src/modules/campaigns/schedule.service.js';
import { emailJobId } from '../../../src/queues/names.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs } from '../../helpers/auth.js';
import { testConfig } from '../../helpers/config.js';
import { createSender } from '../../helpers/factories.js';
import { dataOf } from '../../helpers/http.js';
import { waitFor } from '../../helpers/queue.js';
import { permanent, recordingTransport, transient } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

interface ListedEmail {
  id: string;
  recipient: string;
  status: string;
  failureReason: string | null;
}

/**
 * One campaign, followed from the request to its last email, with the three
 * places that hold its state compared at every stage:
 *
 *   the API        what the dashboard is told
 *   PostgreSQL     the source of truth
 *   Redis          the queue's jobs
 *
 * Each link of the chain has tests of its own (scheduling, enqueueing, the
 * worker, SMTP). This one is about the chain: that nothing is lost or
 * invented where one hands over to the next, and that the three never
 * disagree once a stage has settled.
 */
describe('a campaign, from the request to the last email', () => {
  const { app, db, queue, logs } = useTestApp({
    configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
    // A retry in a tenth of a second, not in half a minute.
    queue: { attempts: 3, backoffMs: 100 },
  });
  const workers = useTestWorkers({ db, logger: logs.logger });

  const RECIPIENTS = [
    'ada@example.com',
    'grace@example.com',
    'alan@example.com',
    'edsger@example.com',
  ];

  const schedule = async (startInMs: number) => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    const startAt = new Date(Date.now() + startInMs);
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Product update',
      bodyHtml: '<p>Here is what shipped this month.</p>',
      recipients: RECIPIENTS,
      startAt: startAt.toISOString(),
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    expect(response.status).toBe(201);
    const { campaignId } = dataOf<ScheduleResult>(response);
    const rows = () => db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
    const listed = async (view: 'scheduled' | 'sent') =>
      dataOf<ListedEmail[]>(await agent.get(`/api/emails/${view}`));
    const counts = async () =>
      dataOf<Record<string, number>>(await agent.get('/api/emails/counts'));
    return { agent, sender, startAt, campaignId, rows, listed, counts };
  };

  it('is the same in the API, the database, and the queue at every stage', async () => {
    const campaign = await schedule(1500);
    const transport = recordingTransport();

    // --- Scheduled: stored, queued, listed; nothing sent ------------------------------
    const stored = await campaign.rows();
    expect(stored.map((row) => row.recipient)).toEqual(RECIPIENTS);
    expect(stored.every((row) => row.status === 'SCHEDULED' && row.enqueuedAt !== null)).toBe(true);
    for (const row of stored) {
      expect(row.bullJobId).toBe(emailJobId(row.id));
      expect(await queue.getJobState(row.bullJobId)).toBe('delayed');
    }
    expect(await queue.getJobCounts('delayed', 'waiting', 'active', 'completed', 'failed')).toEqual(
      {
        delayed: 4,
        waiting: 0,
        active: 0,
        completed: 0,
        failed: 0,
      },
    );
    expect((await campaign.listed('scheduled')).map((email) => email.id)).toEqual(
      stored.map((row) => row.id),
    );
    expect(await campaign.listed('sent')).toEqual([]);
    expect(await campaign.counts()).toMatchObject({ scheduled: 4, sent: 0, failed: 0 });

    // --- A worker starts before the campaign is due: it waits ---------------------------
    // The second email is refused once and then accepted; the third is refused for good.
    const [, second, third] = stored;
    if (!second || !third) throw new Error('four emails were expected');
    let secondTries = 0;
    const realSend = transport.send.bind(transport);
    transport.send = (sender, message) => {
      if (message.to === third.recipient) transport.failNext(permanent());
      if (message.to === second.recipient && (secondTries += 1) === 1)
        transport.failNext(transient());
      return realSend(sender, message);
    };
    await workers.start({ transport, concurrency: 1 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(transport.sends).toHaveLength(0);
    expect((await campaign.rows()).every((row) => row.status === 'SCHEDULED')).toBe(true);

    // --- Due: every email ends, one way or the other -------------------------------------
    await waitFor(
      async () =>
        (await campaign.rows()).every((row) => row.status === 'SENT' || row.status === 'FAILED'),
      { what: 'every email to finish', timeoutMs: 15_000 },
    );
    const finished = await campaign.rows();
    expect(finished.map((row) => [row.recipient, row.status, row.attemptCount])).toEqual([
      ['ada@example.com', 'SENT', 1],
      ['grace@example.com', 'SENT', 2],
      ['alan@example.com', 'FAILED', 1],
      ['edsger@example.com', 'SENT', 1],
    ]);

    // Nothing went out before its time, and each accepted email went out once.
    expect(Math.min(...transport.sends.map((send) => send.at))).toBeGreaterThanOrEqual(
      campaign.startAt.getTime(),
    );
    const handedOver = transport.sends.map((send) => send.message.to);
    expect(handedOver.filter((to) => to === 'ada@example.com')).toHaveLength(1);
    expect(handedOver.filter((to) => to === 'grace@example.com')).toHaveLength(2);
    expect(handedOver.filter((to) => to === 'alan@example.com')).toHaveLength(1);
    expect(handedOver.filter((to) => to === 'edsger@example.com')).toHaveLength(1);

    // PostgreSQL: a sent email has its time and Message-ID and no failure; a failed one the reverse.
    for (const row of finished) {
      expect(row.claimToken).toBeNull();
      if (row.status === 'SENT') {
        expect(row.messageId).toContain(row.id);
        expect(row.failedAt).toBeNull();
        expect(row.sentAt?.getTime()).toBeGreaterThanOrEqual(campaign.startAt.getTime());
      } else {
        expect(row).toMatchObject({ sentAt: null, messageId: null, failureCode: 'SMTP_PERMANENT' });
        expect(row.failedAt).toBeInstanceOf(Date);
        expect(row.failureReason).toContain('550');
      }
    }

    // Redis: no job is waiting, delayed, or running, and each is in the state its row is in.
    await waitFor(
      async () => {
        const left = await queue.getJobCounts('delayed', 'waiting', 'active');
        return left.delayed === 0 && left.waiting === 0 && left.active === 0;
      },
      { what: 'the queue to settle' },
    );
    for (const row of finished) {
      expect([row.recipient, await queue.getJobState(row.bullJobId)]).toEqual([
        row.recipient,
        row.status === 'SENT' ? 'completed' : 'failed',
      ]);
    }

    // The API: the Scheduled view is empty, the Sent view has all four, the counts add up.
    expect(await campaign.listed('scheduled')).toEqual([]);
    const sent = await campaign.listed('sent');
    expect(sent.map((email) => [email.recipient, email.status]).sort()).toEqual([
      ['ada@example.com', 'sent'],
      ['alan@example.com', 'failed'],
      ['edsger@example.com', 'sent'],
      ['grace@example.com', 'sent'],
    ]);
    expect(sent.find((email) => email.status === 'failed')?.failureReason).toContain('550');
    expect(await campaign.counts()).toMatchObject({ scheduled: 0, sent: 3, failed: 1 });
  });

  it('accounts for every email of a larger campaign: none lost, none sent twice, none left queued', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    const recipients = Array.from({ length: 150 }, (_, i) => `lead${i}@example.com`);
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hello.</p>',
      recipients,
      startAt: null,
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    const { campaignId, scheduledCount } = dataOf<ScheduleResult>(response);
    expect(scheduledCount).toBe(150);
    const transport = recordingTransport();

    // Three workers on one queue, as three processes would be.
    await Promise.all([1, 2, 3].map(() => workers.start({ transport, concurrency: 5 })));
    await waitFor(
      async () => (await db.email.count({ where: { campaignId, status: 'SENT' } })) === 150,
      {
        what: 'all 150 to be sent',
        timeoutMs: 30_000,
      },
    );

    const delivered = transport.sends.map((send) => send.message.to);
    expect(delivered).toHaveLength(150);
    expect(new Set(delivered)).toEqual(new Set(recipients));
    expect(await db.email.count({ where: { campaignId, attemptCount: 1 } })).toBe(150);
    expect(await queue.getJobCounts('delayed', 'waiting', 'active', 'failed')).toEqual({
      delayed: 0,
      waiting: 0,
      active: 0,
      failed: 0,
    });
    expect(dataOf(await agent.get('/api/emails/counts'))).toMatchObject({
      scheduled: 0,
      sent: 150,
      failed: 0,
    });
  });
});
