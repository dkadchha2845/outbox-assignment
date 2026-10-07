import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../src/queues/names.js';
import { TEST_LOGIN_SECRET, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { createSender } from '../helpers/factories.js';
import { dataOf, errorOf } from '../helpers/http.js';
import { freePort, loggedEvents, useProcesses, type RunningProcess } from '../helpers/process.js';
import { useTestQueue, waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';

/**
 * AT-4 with the requests arriving at different processes.
 *
 * at-04-idempotency.test.ts repeats a request, in sequence and at once, to
 * one instance of the application. That reaches the race it is about (two
 * requests both find no campaign for the key, and both insert), because the
 * requests interleave at every `await`. But they share an event loop and a
 * connection pool. Here there are two API processes, as there would be behind
 * a load balancer, and three worker processes, and the same request is sent
 * to both APIs at the same moment, many times over. Nothing but PostgreSQL's
 * unique constraint can decide between two processes; and nothing but the
 * claim can decide between three workers.
 *
 * Sends are counted in the workers' own logs and in the database. The API
 * allows a user ten schedule requests a minute, counted in Redis for every
 * instance together, so each round is a new user's ten.
 */
const RECIPIENTS = [
  'ada@example.com',
  'grace@example.com',
  'alan@example.com',
  'edsger@example.com',
];
const ROUNDS = 5;
// The API allows a user ten schedule requests a minute, counted in Redis for
// every instance together. Each round is one user's ten.
const REQUESTS_PER_ROUND = 10;

describe('AT-4 across processes: two APIs, three workers, the same request at once', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const processes = useProcesses();

  /** Two APIs and three workers on the same database and Redis. */
  const cluster = async () => {
    const shared = { LOG_LEVEL: 'info', MAIL_TRANSPORT: 'stream', MIN_SEND_DELAY_MS: '0' };
    const ports = [await freePort(), await freePort()];
    const apis = ports.map((port) =>
      processes.start('src/server.ts', testEnv({ ...shared, PORT: String(port) })),
    );
    const workers = [1, 2, 3].map(() => processes.start('src/worker.ts', testEnv(shared)));
    await Promise.all([
      ...apis.map((api) => api.waitForOutput('API_STARTED', 30_000)),
      ...workers.map((worker) => worker.waitForOutput('WORKER_STARTED', 30_000)),
    ]);

    /** One user signed in to both APIs, with a sender of their own. */
    const signIn = async (email: string) => {
      const agents = ports.map((port) => request.agent(`http://127.0.0.1:${port}`));
      const logins = await Promise.all(
        agents.map((agent) =>
          agent.post('/auth/test-login').send({ secret: TEST_LOGIN_SECRET, email }),
        ),
      );
      const userIds = logins.map((login) => dataOf<{ id: string }>(login).id);
      expect(new Set(userIds).size).toBe(1);
      const sender = await createSender(db, { userId: userIds[0] ?? '' });
      return { agents, sender };
    };
    return { apis, workers, signIn };
  };

  const sentPerEmail = (workers: RunningProcess[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const line of workers.flatMap((worker) => loggedEvents(worker, 'EMAIL_SENT'))) {
      const id = String(line.emailId);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  };

  it('makes one campaign of each request and sends each email once, however the copies race', async () => {
    const { apis, workers, signIn } = await cluster();
    const campaignIds: string[] = [];

    for (let round = 0; round < ROUNDS; round += 1) {
      const { agents, sender } = await signIn(`round.${round}@example.com`);
      const key = randomUUID();
      const body = {
        senderId: sender.id,
        subject: `Round ${round + 1}`,
        bodyHtml: '<p>Hello</p>',
        recipients: RECIPIENTS,
        // Due at once: the winner's emails are being claimed while the copies still arrive.
        delaySeconds: 0,
        hourlyLimit: 200,
      };

      // The same request, at the same moment, half to each API.
      const responses = await Promise.all(
        Array.from({ length: REQUESTS_PER_ROUND }, (_, i) => {
          const agent = agents[i % agents.length];
          if (!agent) throw new Error('no agent');
          return agent.post('/api/emails/schedule').set('Idempotency-Key', key).send(body);
        }),
      );

      // One was the request; every other was told it was a repeat, and of the same campaign.
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([...Array<number>(REQUESTS_PER_ROUND - 1).fill(200), 201]);
      const results = responses.map((response) => dataOf<ScheduleResult>(response));
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.campaignId)).size).toBe(1);
      campaignIds.push(results[0]?.campaignId ?? '');
    }

    const total = ROUNDS * RECIPIENTS.length;
    expect(await db.emailCampaign.count()).toBe(ROUNDS);
    expect(await db.email.count()).toBe(total);
    expect(new Set(campaignIds).size).toBe(ROUNDS);

    // Somewhere in those rounds two requests did both try to insert, and PostgreSQL
    // refused one: this was the race, not a row of polite replays. The API says so
    // each time it happens, and names a campaign that exists.
    const lostRaces = apis.flatMap((api) => loggedEvents(api, 'CAMPAIGN_DUPLICATE_REQUEST'));
    expect(lostRaces.length).toBeGreaterThanOrEqual(1);
    expect(lostRaces.every((line) => campaignIds.includes(String(line.campaignId)))).toBe(true);
    // And both APIs took part in scheduling: it was not one process and a bystander.
    expect(
      apis
        .map(
          (api) =>
            loggedEvents(api, 'CAMPAIGN_SCHEDULED').length +
            loggedEvents(api, 'CAMPAIGN_DUPLICATE_REQUEST').length,
        )
        .every((count) => count > 0),
    ).toBe(true);

    // --- The same jobs are offered again while the workers are sending ---------------
    const emails = await db.email.findMany();
    await Promise.all(
      emails.flatMap((email) =>
        [1, 2].map(() =>
          queue.add(
            SEND_EMAIL_JOB,
            {
              emailId: email.id,
              campaignId: email.campaignId,
              senderId: email.senderId,
              userId: email.userId,
              scheduledAt: email.scheduledAt.toISOString(),
            },
            { jobId: emailJobId(email.id) },
          ),
        ),
      ),
    );

    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === total, {
      timeoutMs: 30_000,
      intervalMs: 100,
      what: `all ${total} emails to be sent`,
    });
    // Time for anything that should not happen to happen.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const sent = sentPerEmail(workers);
    expect(sent.size).toBe(total);
    expect([...sent.values()].every((count) => count === 1)).toBe(true);
    expect(new Set(sent.keys())).toEqual(new Set(emails.map((email) => email.id)));
    expect(await db.email.count({ where: { attemptCount: 1, status: 'SENT' } })).toBe(total);
    // And the three workers shared the work: it was not one worker and two spectators.
    expect(
      workers.filter((worker) => loggedEvents(worker, 'EMAIL_SENT').length > 0).length,
    ).toBeGreaterThan(1);
  }, 120_000);

  it('lets one of two different requests have a key, at once and across processes: the other is refused and stores nothing', async () => {
    const { signIn } = await cluster();

    for (let round = 0; round < 8; round += 1) {
      // A user for every four rounds, to stay under the request limit.
      const { agents, sender } = await signIn(`two.requests.${Math.floor(round / 4)}@example.com`);
      const [first, second] = agents;
      if (!first || !second) throw new Error('two APIs were expected');
      const base = {
        senderId: sender.id,
        bodyHtml: '<p>Hello</p>',
        delaySeconds: 0,
        hourlyLimit: 200,
      };
      const key = randomUUID();
      const startAt = new Date(Date.now() + 3_600_000).toISOString();
      const [a, b] = await Promise.all([
        first
          .post('/api/emails/schedule')
          .set('Idempotency-Key', key)
          .send({ ...base, startAt, subject: `A ${round}`, recipients: ['ada@example.com'] }),
        second
          .post('/api/emails/schedule')
          .set('Idempotency-Key', key)
          .send({
            ...base,
            startAt,
            subject: `B ${round}`,
            recipients: ['grace@example.com', 'alan@example.com'],
          }),
      ]);

      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const [won, lost] = a.status === 201 ? [a, b] : [b, a];
      expect(errorOf(lost).code).toBe('IDEMPOTENCY_KEY_REUSED');
      const { campaignId, scheduledCount } = dataOf<ScheduleResult>(won);
      // Only the winner's emails exist for that key, all of them and no others.
      const stored = await db.emailCampaign.findMany({ where: { idempotencyKey: key } });
      expect(stored.map((campaign) => campaign.id)).toEqual([campaignId]);
      expect(await db.email.count({ where: { campaignId } })).toBe(scheduledCount);
    }

    expect(await db.emailCampaign.count()).toBe(8);
    const emails = await db.email.count();
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: emails });
  }, 120_000);

  it('counts a user’s requests once for both APIs: the eleventh in a minute is refused by either', async () => {
    const { signIn } = await cluster();
    const { agents, sender } = await signIn('request.limit@example.com');
    const send = (index: number) => {
      const agent = agents[index % agents.length];
      if (!agent) throw new Error('no agent');
      return agent.post('/api/emails/schedule').send({
        senderId: sender.id,
        subject: `Request ${index}`,
        bodyHtml: '<p>Hello</p>',
        recipients: ['ada@example.com'],
        startAt: new Date(Date.now() + 3_600_000).toISOString(),
        delaySeconds: 0,
        hourlyLimit: 200,
      });
    };

    // Twelve at once, six to each API. If each API counted for itself, all twelve would pass.
    const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => send(i)));

    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(2);
    expect(await db.emailCampaign.count()).toBe(10);
    const refused = responses.find((response) => response.status === 429);
    expect(errorOf(refused ?? { body: {} }).code).toBe('RATE_LIMITED');
    expect(Number(refused?.headers['retry-after'])).toBeGreaterThan(0);
  }, 120_000);
});
