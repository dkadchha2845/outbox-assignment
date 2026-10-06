import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../../src/modules/campaigns/schedule.service.js';
import { createStreamTransport } from '../../../src/modules/mail/stream.transport.js';
import { emailJobId } from '../../../src/queues/names.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs } from '../../helpers/auth.js';
import { createSender } from '../../helpers/factories.js';
import { dataOf } from '../../helpers/http.js';
import { waitFor } from '../../helpers/queue.js';
import { recordingTransport } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

describe('the email worker', () => {
  const { app, db, queue, logs } = useTestApp();
  const workers = useTestWorkers({ db, logger: logs.logger });

  /** Schedules a campaign through the API and returns its stored emails. */
  const schedule = async (overrides: Record<string, unknown> = {}) => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id, displayName: 'Oliver Brown' });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: ['ada@example.com'],
      startAt: null,
      delaySeconds: 2,
      hourlyLimit: 200,
      ...overrides,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);
    const emails = await db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
    return { sender, campaignId, emails };
  };

  const statusOf = async (id: string) =>
    (await db.email.findUniqueOrThrow({ where: { id } })).status;

  it('takes a due job from the queue, sends the email, and records it as sent', async () => {
    const transport = recordingTransport();
    await workers.start({ transport });

    const { emails, sender } = await schedule();
    const [email] = emails;
    if (!email) throw new Error('no email was scheduled');
    await waitFor(async () => (await statusOf(email.id)) === 'SENT', {
      what: 'the email to be sent',
    });

    // What was handed to the mail transport.
    expect(transport.sends).toHaveLength(1);
    expect(transport.sends[0]?.message).toEqual({
      from: { name: 'Oliver Brown', address: sender.email },
      to: 'ada@example.com',
      subject: 'Meeting follow-up',
      html: '<p>Hi, just following up.</p>',
      text: 'Hi, just following up.',
      messageId: `<${email.id}@ethereal.email>`,
    });

    // What was recorded.
    const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
    expect(row).toMatchObject({
      status: 'SENT',
      messageId: `<${email.id}@ethereal.email>`,
      attemptCount: 1,
      claimToken: null,
      failureCode: null,
    });
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(row.finalizedAt).toEqual(row.sentAt);
    expect(row.sentAt?.getTime()).toBeGreaterThanOrEqual(row.scheduledAt.getTime());

    // What BullMQ shows for the job.
    const job = await waitFor(async () => {
      const found = await queue.getJob(emailJobId(email.id));
      return (await found?.getState()) === 'completed' ? found : null;
    });
    expect(job.returnvalue).toEqual({ outcome: 'sent', messageId: `<${email.id}@ethereal.email>` });
  });

  it('works with the stream transport, which builds the real message', async () => {
    const built: string[] = [];
    await workers.start({
      transport: createStreamTransport({ onMessage: (raw) => built.push(raw) }),
    });

    const { emails } = await schedule();
    const [email] = emails;
    if (!email) throw new Error('no email was scheduled');
    await waitFor(async () => (await statusOf(email.id)) === 'SENT');

    expect(built).toHaveLength(1);
    expect(built[0]).toContain(`Message-ID: <${email.id}@ethereal.email>`);
    expect(built[0]).toContain('To: ada@example.com');
    const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
    expect(row.smtpResponse).toMatch(/not transmitted/);
  });

  it('does not send an email before its scheduled time', async () => {
    const transport = recordingTransport();
    await workers.start({ transport });
    const startAt = new Date(Date.now() + 1500);

    const { emails } = await schedule({ startAt: startAt.toISOString() });
    const [email] = emails;
    if (!email) throw new Error('no email was scheduled');

    // Well before the time: nothing has happened.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await statusOf(email.id)).toBe('SCHEDULED');
    expect(transport.sends).toEqual([]);

    await waitFor(async () => (await statusOf(email.id)) === 'SENT', { timeoutMs: 5000 });
    expect(transport.sends[0]?.at).toBeGreaterThanOrEqual(startAt.getTime());
    // And not long after it either.
    expect((transport.sends[0]?.at ?? 0) - startAt.getTime()).toBeLessThan(1000);
  });

  it('sends the emails of a campaign in order, spaced by the campaign delay', async () => {
    const transport = recordingTransport();
    await workers.start({ transport });

    const { emails } = await schedule({
      recipients: ['first@example.com', 'second@example.com', 'third@example.com'],
      delaySeconds: 2,
    });
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 3, {
      timeoutMs: 10_000,
      what: 'all three emails to be sent',
    });

    expect(transport.sends.map((send) => send.message.to)).toEqual([
      'first@example.com',
      'second@example.com',
      'third@example.com',
    ]);
    const gaps = transport.sends.slice(1).map((send, i) => send.at - (transport.sends[i]?.at ?? 0));
    for (const gap of gaps) {
      expect(gap).toBeGreaterThan(1900);
      expect(gap).toBeLessThan(2600);
    }
    expect(emails).toHaveLength(3);
  });

  it('logs the start and the result of each job with the IDs needed to trace it', async () => {
    await workers.start({ transport: recordingTransport() });

    const { emails, campaignId, sender } = await schedule();
    const [email] = emails;
    if (!email) throw new Error('no email was scheduled');
    await waitFor(() => logs.byEvent('EMAIL_SENT').length === 1);

    const ids = { emailId: email.id, campaignId, senderId: sender.id, jobId: emailJobId(email.id) };
    expect(logs.byEvent('EMAIL_JOB_STARTED')[0]).toMatchObject({
      ...ids,
      attempt: 1,
      level: 'info',
    });
    expect(logs.byEvent('EMAIL_SENT')[0]).toMatchObject({
      ...ids,
      messageId: `<${email.id}@ethereal.email>`,
    });
    // Who the email went to and what it said are not log material.
    expect(logs.raw()).not.toContain('ada@example.com');
    expect(logs.raw()).not.toContain('just following up');
  });

  it('never sends without a worker: the job simply waits', async () => {
    const { emails } = await schedule();
    const [email] = emails;
    if (!email) throw new Error('no email was scheduled');

    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(await statusOf(email.id)).toBe('SCHEDULED');
    expect(await (await queue.getJob(emailJobId(email.id)))?.getState()).toBe('waiting');
  });
});
