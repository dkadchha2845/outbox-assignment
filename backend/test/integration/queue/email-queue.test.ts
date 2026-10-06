import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { emailJobDefaults } from '../../../src/queues/email-queue.js';
import { EMAIL_QUEUE, emailJobId, SEND_EMAIL_JOB } from '../../../src/queues/names.js';
import { useTestQueue } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';

const dataFor = (emailId: string) => ({
  emailId,
  campaignId: newId(),
  senderId: newId(),
  userId: newId(),
  scheduledAt: new Date(Date.now() + 60_000).toISOString(),
});

describe('email queue', () => {
  const redis = useTestRedis();
  const { queue } = useTestQueue({ attempts: 4 });

  it('is named without a colon, which BullMQ reserves for its own keys', () => {
    expect(queue.name).toBe(EMAIL_QUEUE);
    expect(EMAIL_QUEUE).not.toContain(':');
    expect(emailJobId(newId())).not.toContain(':');
  });

  it('stores a job and returns it with its data intact', async () => {
    const emailId = newId();
    const data = dataFor(emailId);

    await queue.add(SEND_EMAIL_JOB, data, { jobId: emailJobId(emailId), delay: 60_000 });

    const job = await queue.getJob(emailJobId(emailId));
    expect(job?.name).toBe(SEND_EMAIL_JOB);
    expect(job?.data).toEqual(data);
    expect(await job?.getState()).toBe('delayed');
  });

  it('carries identifiers only: no recipient, subject, or body reaches Redis', async () => {
    const emailId = newId();
    await queue.add(SEND_EMAIL_JOB, dataFor(emailId), {
      jobId: emailJobId(emailId),
      delay: 60_000,
    });

    const stored = await redis.hgetall(`bull:${EMAIL_QUEUE}:${emailJobId(emailId)}`);

    expect(Object.keys(JSON.parse(stored.data ?? '{}') as object).sort()).toEqual([
      'campaignId',
      'emailId',
      'scheduledAt',
      'senderId',
      'userId',
    ]);
  });

  it('gives every job the retry and retention settings by default', async () => {
    const emailId = newId();
    const job = await queue.add(SEND_EMAIL_JOB, dataFor(emailId), {
      jobId: emailJobId(emailId),
      delay: 60_000,
    });

    expect(job.opts).toMatchObject({
      attempts: 4,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: { age: 604_800 },
    });
  });

  it('takes the number of attempts from configuration', () => {
    expect(emailJobDefaults({ attempts: 7 }).attempts).toBe(7);
  });

  it('keeps a delayed job in Redis as an entry in a sorted set, scored by its due time', async () => {
    const emailId = newId();
    const dueAt = Date.now() + 90_000;
    await queue.add(SEND_EMAIL_JOB, dataFor(emailId), {
      jobId: emailJobId(emailId),
      delay: 90_000,
    });

    // Depending on the protocol version the reply is flat or a list of pairs.
    const reply = (await redis.call(
      'ZRANGE',
      `bull:${EMAIL_QUEUE}:delayed`,
      0,
      -1,
      'WITHSCORES',
    )) as unknown[];
    const [member, score] = reply.flat() as [string, string | number];

    expect(member).toBe(emailJobId(emailId));
    // BullMQ packs the timestamp into the high bits of the score.
    const storedDueAt = Math.floor(Number(score) / 0x1000);
    expect(Math.abs(storedDueAt - dueAt)).toBeLessThan(1000);
  });

  it('reports counts by state', async () => {
    for (let i = 0; i < 3; i += 1) {
      const emailId = newId();
      await queue.add(SEND_EMAIL_JOB, dataFor(emailId), {
        jobId: emailJobId(emailId),
        delay: 60_000,
      });
    }

    expect(await queue.getJobCounts('delayed', 'waiting', 'active', 'completed', 'failed')).toEqual(
      {
        delayed: 3,
        waiting: 0,
        active: 0,
        completed: 0,
        failed: 0,
      },
    );
  });
});
