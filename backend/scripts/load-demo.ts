import { fork } from 'child_process';
import { parseArgs } from 'util';
import { createDatabase } from '../src/db/client.js';
import { createLogger } from '../src/lib/logger.js';
import { createEmailRepository } from '../src/modules/emails/email.repository.js';
import { createSenderRepository } from '../src/modules/senders/sender.repository.js';
import { createCampaignRepository } from '../src/modules/campaigns/campaign.repository.js';
import { createScheduleService } from '../src/modules/campaigns/schedule.service.js';
import { loadConfig } from '../src/config/index.js';
import { fileURLToPath } from 'url';
import { createEmailEnqueuer } from '../src/queues/enqueue.js';
import { createQueueConnection } from '../src/redis/client.js';
import { createEmailQueue } from '../src/queues/email-queue.js';

// We want to force stream transport and fast windows to make the test practical
process.env.MAIL_TRANSPORT = 'stream';
process.env.RATE_LIMIT_WINDOW_MS = '5000';
process.env.MIN_SEND_DELAY_MS = '10';
process.env.MAX_EMAILS_PER_HOUR_PER_SENDER = '2000';

const { values } = parseArgs({
  options: {
    count: { type: 'string', short: 'c', default: '1000' },
    workers: { type: 'string', short: 'w', default: '1' },
  },
});

const count = parseInt(values.count!, 10);
const workersCount = parseInt(values.workers!, 10);

const config = loadConfig();
const logger = createLogger({ service: 'load-demo', level: 'info', pretty: true });
const db = createDatabase(config.database);

const connection = createQueueConnection({
  url: config.redis.url,
  name: 'load-demo',
  role: 'producer',
  onError: () => {}, // ignore
});

const senders = createSenderRepository(db);
const campaigns = createCampaignRepository(db);
const emails = createEmailRepository(db);
const queue = createEmailQueue({ connection, attempts: config.sending.jobAttempts });
const enqueuer = createEmailEnqueuer({ queue, emails });

async function main() {
  logger.info({ count, workersCount, windowMs: config.sending.windowMs }, 'Starting load test');

  const user = await db.user.findUnique({ where: { email: 'demo.user@example.com' } });
  if (!user) throw new Error('demo.user@example.com not found. Run db:seed first.');

  const allSenders = await senders.list(user.id);
  const sender = allSenders[0];
  await db.sender.update({
    where: { id: sender.id },
    data: { minDelayMs: 10, hourlyLimit: 2000 },
  });

  await db.email.deleteMany({ where: { campaign: { senderId: sender.id } } });
  await db.emailCampaign.deleteMany({ where: { senderId: sender.id } });
  await db.rateLimitEvent.deleteMany({});
  
  try {
    await queue.obliterate({ force: true });
  } catch (e) {
    logger.warn('Failed to obliterate queue (maybe not existing or active jobs). Ignore.');
  }
  
  const recipients: string[] = [];
  for (let i = 0; i < count; i++) {
    recipients.push(`recipient${i}@example.com`);
  }
  recipients.push('recipient0@example.com');

  const scheduleService = createScheduleService({
    config,
    senders,
    campaigns,
    enqueuer,
    searchIndex: { campaignScheduled: async () => {} }, // Mock search index
    logger,
  });

  const start = Date.now();
  
  logger.info('Scheduling campaign...');
  const result = await scheduleService.schedule(
    user.id,
    {
      senderId: sender.id,
      subject: `Load Test ${Date.now()}`,
      bodyHtml: '<p>Load test</p>',
      recipients,
      startAt: null,
      delaySeconds: 0.01,
      hourlyLimit: 2000,
    },
    { idempotencyKey: `load-${Date.now()}`, ip: '127.0.0.1' },
  );
  
  const scheduleTime = Date.now() - start;
  logger.info(
    { scheduleTimeMs: scheduleTime, result },
    'Campaign scheduled successfully. Starting workers...',
  );

  const workerProcs = [];
  const workerPath = fileURLToPath(new URL('../src/worker.ts', import.meta.url));
  const tsxPath = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));

  for (let i = 0; i < workersCount; i++) {
    const proc = fork(tsxPath, [workerPath], {
      env: { ...process.env, LOG_LEVEL: 'info' },
    });
    workerProcs.push(proc);
  }

  const expectedSent = count;
  const startTime = Date.now();
  let done = false;

  logger.info(`Monitoring emails... Expecting ${expectedSent} SENT.`);

  while (!done) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    
    const stats = await db.email.groupBy({
      by: ['status'],
      where: { campaignId: result.campaignId },
      _count: true,
    });
    
    const counts = { PENDING: 0, SENT: 0, FAILED: 0 };
    for (const stat of stats) {
      counts[stat.status as keyof typeof counts] = stat._count;
    }

    logger.info({ counts, elapsedMs: Date.now() - startTime }, 'Progress');

    if (counts.SENT + counts.FAILED >= expectedSent) {
      done = true;
      break;
    }
  }

  logger.info('All emails processed. Validating...');

  const sentCount = await db.email.count({
    where: { campaignId: result.campaignId, status: 'SENT' },
  });
  if (sentCount !== expectedSent) {
    logger.error(`Validation failed: expected ${expectedSent} SENT, got ${sentCount}`);
  } else {
    logger.info('Validation passed: All emails reach SENT');
  }

  const sentEmails = await db.email.findMany({
    where: { campaignId: result.campaignId, status: 'SENT' },
    orderBy: { sentAt: 'asc' },
  });

  let minGap = Infinity;
  for (let i = 1; i < sentEmails.length; i++) {
    const gap = sentEmails[i].sentAt!.getTime() - sentEmails[i - 1].sentAt!.getTime();
    if (gap < minGap && gap > 0) minGap = gap;
  }
  
  if (minGap < 10) {
    logger.warn(`Validation warning: Minimum gap was ${minGap}ms (expected >= 10ms).`);
  } else {
    logger.info(`Validation passed: Spacing at least the gap (min gap: ${minGap}ms)`);
  }

  const rateLimitEvents = await db.rateLimitEvent.findMany({
    where: { senderId: sender.id },
    orderBy: { windowStart: 'asc' },
  });

  let maxInWindow = 0;
  for (const ev of rateLimitEvents) {
    if (ev.count > maxInWindow) maxInWindow = ev.count;
  }

  if (maxInWindow > 2000) {
    logger.error(`Validation failed: Max per window was ${maxInWindow}, expected <= 2000`);
  } else {
    logger.info(`Validation passed: Per-window counts within limit (max: ${maxInWindow})`);
  }

  logger.info('Load test complete. Shutting down workers...');

  for (const proc of workerProcs) {
    proc.kill();
  }
  await db.$disconnect();
  connection.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
