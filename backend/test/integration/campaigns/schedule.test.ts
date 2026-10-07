import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createCampaignRepository } from '../../../src/modules/campaigns/campaign.repository.js';
import {
  createScheduleService,
  type ScheduleResult,
} from '../../../src/modules/campaigns/schedule.service.js';
import { createSenderRepository } from '../../../src/modules/senders/sender.repository.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers, type SignedIn } from '../../helpers/auth.js';
import { createSender } from '../../helpers/factories.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { noSearchIndexJobs } from '../../../src/queues/search-index.js';

const ENDPOINT = '/api/emails/schedule';
const UNKNOWN_ID = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b';
const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();

describe('POST /api/emails/schedule', () => {
  const { app, db, logs } = useTestApp({
    configure: (config) => ({
      ...config,
      limits: { ...config.limits, maxRecipientsPerCampaign: 1500 },
      apiRateLimit: { ...config.apiRateLimit, schedule: 1000 },
    }),
  });

  /** A signed-in user with an active sender, and a valid request body for it. */
  const setup = async (senderFields: Parameters<typeof createSender>[1] = {}) => {
    const signedIn = await loginAs(app);
    const sender = await createSender(db, { userId: signedIn.user.id, ...senderFields });
    const body = (overrides: Record<string, unknown> = {}) => ({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just wanted to follow up on our meeting.</p>',
      recipients: ['ada@example.com', 'grace@example.com', 'alan@example.com'],
      startAt: inFuture(3_600_000),
      delaySeconds: 2,
      hourlyLimit: 200,
      ...overrides,
    });
    return { ...signedIn, sender, body };
  };

  const post = (who: SignedIn, body: unknown, key?: string) => {
    const req = who.agent.post(ENDPOINT);
    return (key ? req.set('Idempotency-Key', key) : req).send(body as object);
  };

  describe('a valid request', () => {
    it('stores one campaign and one scheduled email per recipient, and says what it did', async () => {
      const ctx = await setup();
      const startAt = inFuture(3_600_000);

      const response = await post(ctx, ctx.body({ startAt }));

      expect(response.status).toBe(201);
      const campaign = await db.emailCampaign.findFirstOrThrow();
      expect(dataOf<ScheduleResult>(response)).toEqual({
        campaignId: campaign.id,
        scheduledCount: 3,
        duplicatesRemoved: 0,
        firstSendAt: startAt,
        lastPlannedSendAt: new Date(new Date(startAt).getTime() + 4000).toISOString(),
        effective: { delayMs: 2000, hourlyLimit: 200 },
        replayed: false,
      });
      expect(campaign).toMatchObject({
        userId: ctx.user.id,
        senderId: ctx.sender.id,
        subject: 'Meeting follow-up',
        totalRecipients: 3,
        delayMs: 2000,
        hourlyLimit: 200,
      });
    });

    it('plans email i for start + i x delay, in the order the recipients were given', async () => {
      const ctx = await setup();
      const startAt = inFuture(3_600_000);

      await post(ctx, ctx.body({ startAt, delaySeconds: 30 }));

      const emails = await db.email.findMany({ orderBy: { sequence: 'asc' } });
      const start = new Date(startAt).getTime();
      expect(emails.map((email) => [email.recipient, email.scheduledAt.getTime() - start])).toEqual(
        [
          ['ada@example.com', 0],
          ['grace@example.com', 30_000],
          ['alan@example.com', 60_000],
        ],
      );
      for (const email of emails) {
        expect(email).toMatchObject({
          status: 'SCHEDULED',
          userId: ctx.user.id,
          senderId: ctx.sender.id,
          bullJobId: `email-${email.id}`,
        });
      }
    });

    it('appears in the Scheduled view straight away', async () => {
      const ctx = await setup();
      await post(ctx, ctx.body());

      const listed = dataOf<{ recipient: string; subject: string }[]>(
        await ctx.agent.get('/api/emails/scheduled'),
      );

      expect(listed.map((item) => item.recipient)).toEqual([
        'ada@example.com',
        'grace@example.com',
        'alan@example.com',
      ]);
      expect(listed[0]?.subject).toBe('Meeting follow-up');
    });

    it('records an audit entry and a log line with the IDs', async () => {
      const ctx = await setup();

      const { campaignId } = dataOf<ScheduleResult>(await post(ctx, ctx.body()));

      expect(await db.auditLog.findMany({ where: { action: 'CAMPAIGN_SCHEDULED' } })).toMatchObject(
        [{ userId: ctx.user.id, entityId: campaignId }],
      );
      expect(logs.byEvent('CAMPAIGN_SCHEDULED')).toMatchObject([
        { campaignId, senderId: ctx.sender.id, userId: ctx.user.id, emails: 3 },
      ]);
      // Recipients and message text are personal data: not in the log.
      expect(logs.raw()).not.toContain('ada@example.com');
      expect(logs.raw()).not.toContain('follow up on our meeting');
    });

    it('accepts a fractional delay', async () => {
      const ctx = await setup({ minDelayMs: null });

      const response = await post(ctx, ctx.body({ delaySeconds: 2.5 }));

      expect(dataOf<ScheduleResult>(response).effective.delayMs).toBe(2500);
    });
  });

  describe('start time', () => {
    it.each([[null], [undefined]])('starts now when startAt is %s', async (startAt) => {
      const ctx = await setup();
      const before = Date.now();

      const response = await post(ctx, ctx.body({ startAt }));

      const first = new Date(dataOf<ScheduleResult>(response).firstSendAt).getTime();
      expect(first).toBeGreaterThanOrEqual(before);
      expect(first).toBeLessThanOrEqual(Date.now());
    });

    it('treats a time a few seconds in the past as now', async () => {
      const ctx = await setup();
      const before = Date.now();

      const response = await post(ctx, ctx.body({ startAt: inFuture(-5000) }));

      expect(response.status).toBe(201);
      expect(
        new Date(dataOf<ScheduleResult>(response).firstSendAt).getTime(),
      ).toBeGreaterThanOrEqual(before);
    });

    it.each([
      ['well in the past', inFuture(-10 * 60_000), /in the past/],
      ['more than a year ahead', inFuture(400 * 86_400_000), /within one year/],
    ])('rejects a start time %s', async (_label, startAt, message) => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ startAt }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details).toEqual([
        { path: 'body.startAt', message: expect.stringMatching(message) as string },
      ]);
      expect(await db.emailCampaign.count()).toBe(0);
    });

    it.each(['tomorrow', '2026-10-07', '2026-10-07 10:00', '2026-10-07T10:00:00', 1791370800000])(
      'rejects the start time %s: it must be a full timestamp with a zone',
      async (startAt) => {
        const ctx = await setup();

        const response = await post(ctx, ctx.body({ startAt }));

        expect(response.status).toBe(422);
        expect(errorOf(response).details?.[0]?.path).toBe('body.startAt');
      },
    );

    it('accepts a timestamp with an offset and stores the same instant', async () => {
      const ctx = await setup();
      const instant = new Date(Date.now() + 86_400_000);
      instant.setMilliseconds(0);
      const withOffset = `${new Date(instant.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 19)}+05:30`;

      const response = await post(ctx, ctx.body({ startAt: withOffset }));

      expect(dataOf<ScheduleResult>(response).firstSendAt).toBe(instant.toISOString());
    });
  });

  describe('limits', () => {
    it("rejects a delay below the sender's minimum, stating it", async () => {
      const ctx = await setup({ minDelayMs: 5000 });

      const response = await post(ctx, ctx.body({ delaySeconds: 4 }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details).toEqual([
        { path: 'body.delaySeconds', message: 'must be at least 5 seconds for this sender' },
      ]);
    });

    it('rejects a delay below the system minimum for a sender with no minimum of its own', async () => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ delaySeconds: 0 }));

      expect(errorOf(response).details?.[0]).toEqual({
        path: 'body.delaySeconds',
        message: 'must be at least 2 seconds for this sender',
      });
    });

    it("rejects an hourly limit above the sender's, stating it", async () => {
      const ctx = await setup({ hourlyLimit: 50 });

      const response = await post(ctx, ctx.body({ hourlyLimit: 51 }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details).toEqual([
        { path: 'body.hourlyLimit', message: 'must be at most 50 for this sender' },
      ]);
    });

    it('accepts values exactly at the bounds', async () => {
      const ctx = await setup({ hourlyLimit: 50, minDelayMs: 5000 });

      const response = await post(ctx, ctx.body({ hourlyLimit: 50, delaySeconds: 5 }));

      expect(response.status).toBe(201);
    });

    it('stores a stricter campaign limit as given', async () => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ hourlyLimit: 3, delaySeconds: 10 }));

      expect(dataOf<ScheduleResult>(response).effective).toEqual({
        delayMs: 10_000,
        hourlyLimit: 3,
      });
    });

    it('reports every problem at once', async () => {
      const ctx = await setup();

      const response = await post(
        ctx,
        ctx.body({
          delaySeconds: 0,
          hourlyLimit: 5000,
          startAt: inFuture(-3_600_000),
          bodyHtml: '<p></p>',
        }),
      );

      expect(errorOf(response).details?.map((detail) => detail.path)).toEqual([
        'body.delaySeconds',
        'body.hourlyLimit',
        'body.startAt',
        'body.bodyHtml',
      ]);
    });
  });

  describe('recipients are validated again on the server', () => {
    it('removes duplicates, case-insensitively, and reports how many', async () => {
      const ctx = await setup();

      const response = await post(
        ctx,
        ctx.body({
          recipients: [
            'Ada@Example.com',
            'grace@example.com',
            'ada@example.com',
            ' GRACE@example.com ',
          ],
        }),
      );

      expect(dataOf<ScheduleResult>(response)).toMatchObject({
        scheduledCount: 2,
        duplicatesRemoved: 2,
      });
      const stored = await db.email.findMany({ orderBy: { sequence: 'asc' } });
      expect(stored.map((email) => email.recipient)).toEqual([
        'ada@example.com',
        'grace@example.com',
      ]);
    });

    it('refuses the whole request if any address is invalid, and says which', async () => {
      const ctx = await setup();

      const response = await post(
        ctx,
        ctx.body({
          recipients: ['ada@example.com', 'not-an-address', 'grace@example.com', 'lucas@'],
        }),
      );

      expect(response.status).toBe(422);
      expect(errorOf(response)).toMatchObject({
        code: 'INVALID_RECIPIENTS',
        message: '2 of the recipients are not valid email addresses.',
        details: [
          { path: 'body.recipients.1', message: '"not-an-address" is not a valid email address' },
          { path: 'body.recipients.3', message: '"lucas@" is not a valid email address' },
        ],
      });
      expect(await db.emailCampaign.count()).toBe(0);
      expect(await db.email.count()).toBe(0);
    });

    it('lists at most 50 invalid addresses but counts them all', async () => {
      const ctx = await setup();
      const recipients = Array.from({ length: 80 }, (_unused, i) => `broken-${i}@`);

      const response = await post(ctx, ctx.body({ recipients }));

      expect(errorOf(response).message).toBe(
        '80 of the recipients are not valid email addresses. The first 50 are listed.',
      );
      expect(errorOf(response).details).toHaveLength(50);
    });

    it('refuses more recipients than a campaign may have', async () => {
      const ctx = await setup();
      const recipients = Array.from({ length: 1501 }, (_unused, i) => `lead-${i}@example.com`);

      const response = await post(ctx, ctx.body({ recipients }));

      expect(response.status).toBe(422);
      expect(errorOf(response).code).toBe('TOO_MANY_RECIPIENTS');
      expect(await db.email.count()).toBe(0);
    });

    it.each([
      [[], 'body.recipients'],
      ['ada@example.com', 'body.recipients'],
      [[42], 'body.recipients.0'],
      [[null], 'body.recipients.0'],
      [[{ email: 'ada@example.com' }], 'body.recipients.0'],
    ])('rejects recipients given as %j', async (recipients, path) => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ recipients }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe(path);
    });

    it('ignores any count the client claims: the stored count is what was stored', async () => {
      const ctx = await setup();

      const response = await post(ctx, {
        ...ctx.body(),
        scheduledCount: 9999,
        totalRecipients: 9999,
      });

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe('body');
    });
  });

  describe('the message', () => {
    it('stores the body sanitized: scripts and handlers gone, formatting kept', async () => {
      const ctx = await setup();

      await post(
        ctx,
        ctx.body({
          bodyHtml:
            '<p onclick="steal()">Hi <strong>John</strong></p><script>steal()</script>' +
            '<img src="https://evil.example/pixel.gif"><a href="javascript:steal()">offer</a>',
        }),
      );

      const { bodyHtml, bodyText } = await db.emailCampaign.findFirstOrThrow();
      expect(bodyHtml).toBe(
        '<p>Hi <strong>John</strong></p><a target="_blank" rel="noopener noreferrer">offer</a>',
      );
      expect(bodyText).toBe('Hi John\n\noffer');
    });

    it.each([
      ['empty tags', '<p></p>'],
      ['only a script', '<script>alert(1)</script>'],
      ['only spaces', '   '],
      ['only an image', '<img src="https://example.com/a.png">'],
    ])('refuses a body with no visible text: %s', async (_label, bodyHtml) => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ bodyHtml }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details).toEqual([
        { path: 'body.bodyHtml', message: 'must contain some visible text' },
      ]);
    });

    it('refuses a body over 100 KB', async () => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ bodyHtml: `<p>${'x'.repeat(100_001)}</p>` }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe('body.bodyHtml');
    });

    it('trims the subject', async () => {
      const ctx = await setup();

      await post(ctx, ctx.body({ subject: '  Hello there  ' }));

      expect((await db.emailCampaign.findFirstOrThrow()).subject).toBe('Hello there');
    });

    it.each([
      ['empty', ''],
      ['only spaces', '   '],
      ['over 200 characters', 'x'.repeat(201)],
      ['two lines, which could inject a mail header', 'Hello\r\nBcc: victim@example.com'],
    ])('rejects a subject that is %s', async (_label, subject) => {
      const ctx = await setup();

      const response = await post(ctx, ctx.body({ subject }));

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]?.path).toBe('body.subject');
    });
  });

  describe('the sender', () => {
    it('answers 404 for a sender that does not exist', async () => {
      const ctx = await setup();

      expect((await post(ctx, ctx.body({ senderId: UNKNOWN_ID }))).status).toBe(404);
    });

    it("answers 404 for another user's sender, and schedules nothing from it", async () => {
      const { alice, bob } = await twoUsers(app);
      const alicesSender = await createSender(db, { userId: alice.user.id });
      const ctx = await setup();

      const response = await post(bob, ctx.body({ senderId: alicesSender.id }));

      expect(response.status).toBe(404);
      expect(await db.emailCampaign.count()).toBe(0);
    });

    it('refuses an inactive sender', async () => {
      const ctx = await setup({ isActive: false });

      const response = await post(ctx, ctx.body());

      expect(response.status).toBe(422);
      expect(errorOf(response).details?.[0]).toEqual({
        path: 'body.senderId',
        message: 'This sender is inactive',
      });
    });

    it('rejects a sender ID that is not a UUID', async () => {
      const ctx = await setup();

      expect((await post(ctx, ctx.body({ senderId: '1 OR 1=1' }))).status).toBe(422);
    });
  });

  describe('idempotency', () => {
    it('returns the original result, creating nothing, when the same request is repeated', async () => {
      const ctx = await setup();
      const key = randomUUID();
      const body = ctx.body();

      const first = await post(ctx, body, key);
      const second = await post(ctx, body, key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(dataOf<ScheduleResult>(second)).toEqual({
        ...dataOf<ScheduleResult>(first),
        replayed: true,
      });
      expect(await db.emailCampaign.count()).toBe(1);
      expect(await db.email.count()).toBe(3);
      expect(await db.auditLog.count({ where: { action: 'CAMPAIGN_SCHEDULED' } })).toBe(1);
    });

    it('creates one campaign when the same request arrives five times at once', async () => {
      const ctx = await setup();
      const key = randomUUID();
      const body = ctx.body();

      const responses = await Promise.all(Array.from({ length: 5 }, () => post(ctx, body, key)));

      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 200, 200, 200, 201,
      ]);
      const results = responses.map((response) => dataOf<ScheduleResult>(response));
      expect(new Set(results.map((result) => result.campaignId)).size).toBe(1);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(await db.emailCampaign.count()).toBe(1);
      expect(await db.email.count()).toBe(3);
    });

    it('refuses the same key with a different request', async () => {
      const ctx = await setup();
      const key = randomUUID();
      await post(ctx, ctx.body(), key);

      const response = await post(ctx, ctx.body({ subject: 'Something else' }), key);

      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await db.emailCampaign.count()).toBe(1);
    });

    it.each([
      ['a different recipient list', { recipients: ['other@example.com'] }],
      ['a different start time', { startAt: inFuture(7_200_000) }],
      ['a different delay', { delaySeconds: 9 }],
      ['a different limit', { hourlyLimit: 7 }],
      ['a different body', { bodyHtml: '<p>Different</p>' }],
    ])('treats %s as a different request', async (_label, change) => {
      const ctx = await setup();
      const key = randomUUID();
      await post(ctx, ctx.body(), key);

      expect((await post(ctx, ctx.body(change), key)).status).toBe(409);
    });

    it('treats the same recipients in different case as the same request', async () => {
      const ctx = await setup();
      const key = randomUUID();
      const body = ctx.body({ recipients: ['ada@example.com'] });
      await post(ctx, body, key);

      const response = await post(ctx, { ...body, recipients: [' ADA@example.com '] }, key);

      expect(response.status).toBe(200);
    });

    it('creates two campaigns for the same request sent twice without a key', async () => {
      const ctx = await setup();

      await post(ctx, ctx.body());
      await post(ctx, ctx.body());

      expect(await db.emailCampaign.count()).toBe(2);
      expect(await db.email.count()).toBe(6);
    });

    it('keeps keys separate per user', async () => {
      const first = await setup();
      const second = await setup();
      const key = randomUUID();

      const a = await post(first, first.body(), key);
      const b = await post(second, second.body(), key);

      expect([a.status, b.status]).toEqual([201, 201]);
      expect(await db.emailCampaign.count()).toBe(2);
    });

    it.each(['short', 'has spaces in it', 'x'.repeat(129), 'symbols!$#@'])(
      'rejects the malformed key "%s"',
      async (key) => {
        const ctx = await setup();

        const response = await post(ctx, ctx.body(), key);

        expect(response.status).toBe(422);
        expect(errorOf(response).details?.[0]?.path).toBe('headers.Idempotency-Key');
        expect(await db.emailCampaign.count()).toBe(0);
      },
    );
  });

  describe('1,000 recipients', () => {
    it('are scheduled by one request, in one transaction, in a few seconds', async () => {
      const ctx = await setup();
      const recipients = Array.from({ length: 1000 }, (_unused, i) => `lead-${i}@example.com`);

      const started = Date.now();
      const response = await post(ctx, ctx.body({ recipients }), randomUUID());
      const elapsed = Date.now() - started;

      expect(response.status).toBe(201);
      expect(dataOf<ScheduleResult>(response).scheduledCount).toBe(1000);
      expect(await db.email.count()).toBe(1000);
      expect(await db.emailCampaign.count()).toBe(1);
      const last = await db.email.findFirstOrThrow({ orderBy: { sequence: 'desc' } });
      expect(last).toMatchObject({ sequence: 999, recipient: 'lead-999@example.com' });
      expect(elapsed).toBeLessThan(3000);
      // One access-log line: it really was a single HTTP request.
      expect(logs.byEvent('HTTP_REQUEST').filter((line) => line.path === ENDPOINT)).toHaveLength(1);
    });
  });

  describe('access', () => {
    it('requires a session', async () => {
      const ctx = await setup();

      expect((await request(app).post(ENDPOINT).send(ctx.body())).status).toBe(401);
    });

    it('refuses a request posted from another site', async () => {
      const ctx = await setup();

      const response = await ctx.agent
        .post(ENDPOINT)
        .set('Origin', 'https://evil.example.com')
        .send(ctx.body());

      expect(response.status).toBe(403);
      expect(await db.emailCampaign.count()).toBe(0);
    });

    it('rejects fields it does not know, such as an attempt to set the owner', async () => {
      const ctx = await setup();

      const response = await post(ctx, { ...ctx.body(), userId: UNKNOWN_ID });

      expect(response.status).toBe(422);
      expect(await db.emailCampaign.count()).toBe(0);
    });
  });
});

describe('POST /api/emails/schedule request limit', () => {
  const { app, db } = useTestApp({
    configure: (config) => ({
      ...config,
      apiRateLimit: { ...config.apiRateLimit, schedule: 2 },
    }),
  });

  it('allows a user only so many schedule requests per minute', async () => {
    const who = await loginAs(app);
    const sender = await createSender(db, { userId: who.user.id });
    const body = {
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hi</p>',
      recipients: ['ada@example.com'],
      startAt: null,
      delaySeconds: 2,
      hourlyLimit: 200,
    };

    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1)
      statuses.push((await who.agent.post(ENDPOINT).send(body)).status);

    expect(statuses).toEqual([201, 201, 429]);
    expect(await db.emailCampaign.count()).toBe(2);
  });
});

/**
 * These need a clock that can be moved, so they call the service directly,
 * with the real repositories and database underneath it.
 */
describe('schedule service and time', () => {
  const { db, config, logs } = useTestApp();

  const serviceAt = (clock: { now: Date }) =>
    createScheduleService({
      config,
      senders: createSenderRepository(db),
      campaigns: createCampaignRepository(db),
      // These tests are about the clock, not the queue.
      enqueuer: { enqueuePending: () => Promise.resolve(0) },
      searchIndex: noSearchIndexJobs,
      logger: logs.logger,
      now: () => clock.now,
    });

  const T0 = new Date('2026-10-06T10:00:00.000Z');
  const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

  const inputFor = async () => {
    const sender = await createSender(db);
    return {
      userId: sender.userId,
      input: {
        senderId: sender.id,
        subject: 'Hello',
        bodyHtml: '<p>Hi</p>',
        recipients: ['ada@example.com', 'grace@example.com'],
        startAt: minutes(1),
        delaySeconds: 2,
        hourlyLimit: 200,
      },
    };
  };

  it('replays a request retried long after its start time, instead of rejecting it as "in the past"', async () => {
    const clock = { now: T0 };
    const service = serviceAt(clock);
    const { userId, input } = await inputFor();
    const context = { idempotencyKey: 'retry-key-0001', ip: null };
    const first = await service.schedule(userId, input, context);

    // Thirty minutes later the client retries the very same request.
    clock.now = minutes(30);
    const retry = await service.schedule(userId, input, context);

    expect(retry).toEqual({ ...first, replayed: true });
    expect(await db.emailCampaign.count()).toBe(1);
  });

  it('rejects that same late request when it is new, so the tolerance is real', async () => {
    const clock = { now: minutes(30) };
    const { userId, input } = await inputFor();

    const attempt = serviceAt(clock).schedule(userId, input, { idempotencyKey: null, ip: null });

    await expect(attempt).rejects.toMatchObject({ status: 422 });
    expect(await db.emailCampaign.count()).toBe(0);
  });

  it('uses the moment of the request as the start when none is given', async () => {
    const clock = { now: T0 };
    const { userId, input } = await inputFor();

    const result = await serviceAt(clock).schedule(
      userId,
      { ...input, startAt: null },
      { idempotencyKey: null, ip: null },
    );

    expect(result.firstSendAt).toBe('2026-10-06T10:00:00.000Z');
    expect(result.lastPlannedSendAt).toBe('2026-10-06T10:00:02.000Z');
  });

  it.each([
    ['59 seconds in the past', -59_000, true],
    ['61 seconds in the past', -61_000, false],
    ['364 days ahead', 364 * 86_400_000, true],
    ['366 days ahead', 366 * 86_400_000, false],
  ])('a start time %s is accepted: %s', async (_label, offsetMs, accepted) => {
    const clock = { now: T0 };
    const { userId, input } = await inputFor();

    const outcome = await serviceAt(clock)
      .schedule(
        userId,
        { ...input, startAt: new Date(T0.getTime() + offsetMs) },
        { idempotencyKey: null, ip: null },
      )
      .then(
        () => true,
        () => false,
      );

    expect(outcome).toBe(accepted);
  });
});
