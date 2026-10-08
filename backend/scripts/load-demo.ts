/**
 * One large campaign through real worker processes, with what the limiter did:
 *
 *   npm run load:demo -w backend                           1,000 emails, 3 workers
 *   npm run load:demo -w backend -- --count 5000 --workers 5
 *   npm run load:demo -w backend -- --late 15              workers start 15 s late
 *   npm run load:demo -w backend -- --clean                remove what it made
 *
 * It schedules through the real schedule service, starts the real worker
 * entry point as child processes, and reads the workers' own log. Nothing is
 * transmitted: the workers run with MAIL_TRANSPORT=stream.
 *
 * Give it a database and a Redis database of its own (DATABASE_URL,
 * REDIS_URL). The workers it starts take every job in that Redis's email
 * queue, at this scenario's limits, so it refuses to start when the queue
 * holds anything, and it refuses in production. Its rows belong to a user of
 * their own (`load-demo@example.invalid`); the search index it writes to is
 * `emails-load`, not the application's.
 *
 * The scenario: a gap of 10 ms between sends and a limit of 2,000 per window
 * of 5 seconds, so that a thousand emails finish in seconds and cross a
 * window edge on the way. What is checked afterwards, from the releases the
 * limiter logged on Redis's clock:
 *
 *   - every email was sent, once
 *   - no two releases were closer than the gap
 *   - no window released more than the limit
 *
 * and what is reported: how long it took against the ideal (count x gap), and
 * how often an email was told to wait, which is where a limiter that makes
 * emails miss their turn and queue again would show.
 *
 * `--late` holds the workers back, so that they start to a backlog: every
 * email already overdue, as after an outage. That is the case the limiter's
 * LATE_GRACE_MS decides, and the one to run after changing it.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseEnv } from '../src/config/env.js';
import { buildConfig } from '../src/config/index.js';
import { createDatabase, type Database } from '../src/db/client.js';
import { createLogger } from '../src/lib/logger.js';
import { createCampaignRepository } from '../src/modules/campaigns/campaign.repository.js';
import { createScheduleService } from '../src/modules/campaigns/schedule.service.js';
import { createEmailRepository } from '../src/modules/emails/email.repository.js';
import { createSenderRepository } from '../src/modules/senders/sender.repository.js';
import { createEmailQueue } from '../src/queues/email-queue.js';
import { createEmailEnqueuer } from '../src/queues/enqueue.js';
import { createQueueConnection } from '../src/redis/client.js';

const LOAD_USER_EMAIL = 'load-demo@example.invalid';
const GAP_MS = 10;
const WINDOW_MS = 5000;
const LIMIT_PER_WINDOW = 2000;
const POLL_MS = 500;

/** The scenario, as the environment of this process and of every worker it starts. */
const SCENARIO: Record<string, string> = {
  // JSON logs, which is what this script reads from the workers.
  NODE_ENV: 'test',
  LOG_LEVEL: 'info',
  MAIL_TRANSPORT: 'stream',
  RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
  MIN_SEND_DELAY_MS: String(GAP_MS),
  MAX_EMAILS_PER_HOUR_PER_SENDER: String(LIMIT_PER_WINDOW),
  ELASTICSEARCH_INDEX: 'emails-load',
};

interface Release {
  releasedAt: number;
  windowStart: number;
}

interface WorkerLog {
  releases: Release[];
  /** Times an email was told to wait for its turn. */
  paced: number;
  /** Times an email was moved into a later window. */
  movedToLaterWindow: number;
  sent: number;
}

/** Finds, or makes once, the user and sender the campaign is scheduled for. */
async function ensureOwner(db: Database): Promise<{ userId: string; senderId: string }> {
  const user = await db.user.upsert({
    where: { email: LOAD_USER_EMAIL },
    update: {},
    create: { email: LOAD_USER_EMAIL, name: 'Load demo' },
  });

  // No mailbox: the stream transport builds each message and connects to nothing.
  const sender =
    (await db.sender.findFirst({ where: { userId: user.id } })) ??
    (await db.sender.create({
      data: {
        userId: user.id,
        email: LOAD_USER_EMAIL,
        displayName: 'Load demo',
        isDefault: true,
        smtpHost: 'smtp.ethereal.email',
        smtpPort: 587,
        smtpUser: LOAD_USER_EMAIL,
        smtpPassEncrypted: 'unprovisioned',
      },
    }));

  return { userId: user.id, senderId: sender.id };
}

async function clean(db: Database): Promise<number> {
  const user = await db.user.findUnique({ where: { email: LOAD_USER_EMAIL } });
  if (!user) return 0;

  const emails = await db.email.count({ where: { userId: user.id } });
  await db.user.delete({ where: { id: user.id } });
  return emails;
}

/** Starts one worker and adds what it logs to `log`. */
function startWorker(log: WorkerLog): ChildProcess {
  const worker = fileURLToPath(new URL('../src/worker.ts', import.meta.url));
  const tsx = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
  const child = fork(tsx, [worker], { env: { ...process.env, ...SCENARIO }, silent: true });

  if (child.stdout) {
    createInterface({ input: child.stdout }).on('line', (line) => {
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof entry !== 'object' || entry === null) return;

      const { event, releasedAt, windowStart } = entry as Record<string, unknown>;
      if (event === 'EMAIL_RATE_LIMITED') log.paced += 1;
      if (event === 'EMAIL_RESCHEDULED') log.movedToLaterWindow += 1;
      if (event === 'EMAIL_SENT') log.sent += 1;
      if (
        event === 'EMAIL_SEND_RELEASED' &&
        typeof releasedAt === 'number' &&
        typeof windowStart === 'number'
      ) {
        log.releases.push({ releasedAt, windowStart });
      }
    });
  }
  // A worker that cannot start says why on stderr; that should be seen.
  child.stderr?.pipe(process.stderr);
  return child;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What the releases say about the two limits. */
function judge(log: WorkerLog, count: number): { problems: string[]; smallestGapMs: number } {
  const problems: string[] = [];
  const times = log.releases.map((release) => release.releasedAt).sort((a, b) => a - b);

  let smallestGapMs = Number.POSITIVE_INFINITY;
  for (let i = 1; i < times.length; i++) {
    smallestGapMs = Math.min(smallestGapMs, (times[i] ?? 0) - (times[i - 1] ?? 0));
  }
  if (smallestGapMs < GAP_MS) {
    problems.push(`two releases were ${smallestGapMs} ms apart; the gap is ${GAP_MS} ms`);
  }

  const perWindow = new Map<number, number>();
  for (const { windowStart } of log.releases) {
    perWindow.set(windowStart, (perWindow.get(windowStart) ?? 0) + 1);
  }
  const fullest = Math.max(0, ...perWindow.values());
  if (fullest > LIMIT_PER_WINDOW) {
    problems.push(`a window released ${fullest}; the limit is ${LIMIT_PER_WINDOW}`);
  }

  if (log.releases.length !== count) {
    problems.push(`${log.releases.length} releases for ${count} emails`);
  }
  return { problems, smallestGapMs };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      count: { type: 'string', default: '1000' },
      workers: { type: 'string', default: '3' },
      late: { type: 'string', default: '0' },
      clean: { type: 'boolean', default: false },
    },
  });
  const count = Number(values.count);
  const workerCount = Number(values.workers);
  if (!Number.isInteger(count) || count < 1 || count > 10_000) {
    throw new Error('--count must be a whole number between 1 and 10,000.');
  }
  if (!Number.isInteger(workerCount) || workerCount < 1 || workerCount > 16) {
    throw new Error('--workers must be a whole number between 1 and 16.');
  }
  const lateSeconds = Number(values.late);
  if (!Number.isFinite(lateSeconds) || lateSeconds < 0 || lateSeconds > 300) {
    throw new Error('--late must be a number of seconds between 0 and 300.');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run: NODE_ENV is "production".');
  }

  // The root .env, for the two addresses; the scenario's values over it.
  const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
  try {
    process.loadEnvFile(rootEnv);
  } catch {
    // No file: the environment itself has to carry the addresses.
  }
  const config = buildConfig(parseEnv({ ...process.env, ...SCENARIO }));
  const logger = createLogger({ service: 'load-demo', level: 'silent', pretty: false });
  const db = createDatabase({ url: config.database.url, poolSize: 4 });

  if (values.clean) {
    console.log(`Removed the load-demo user and ${await clean(db)} emails.`);
    await db.$disconnect();
    return;
  }

  const connection = createQueueConnection({
    url: config.redis.url,
    name: 'load-demo',
    role: 'producer',
    onError: (error) => {
      console.error(`Redis: ${error.message}`);
    },
  });
  const queue = createEmailQueue({ connection, attempts: config.worker.emailJobAttempts });
  const workers: ChildProcess[] = [];

  try {
    const waiting = await queue.getJobCounts('waiting', 'delayed', 'active', 'prioritized');
    const held = Object.values(waiting).reduce((sum, n) => sum + n, 0);
    if (held > 0) {
      throw new Error(
        `The email queue in this Redis holds ${held} jobs. The workers started here would take ` +
          "them, at this scenario's limits. Point REDIS_URL at a Redis database of its own.",
      );
    }

    const owner = await ensureOwner(db);
    const emails = createEmailRepository(db);
    const schedule = createScheduleService({
      config,
      senders: createSenderRepository(db),
      campaigns: createCampaignRepository(db),
      enqueuer: createEmailEnqueuer({ queue, emails }),
      // The workers tell the index about each email as they send it.
      searchIndex: { campaignScheduled: async () => {}, emailsChanged: async () => {} },
      logger,
    });

    const scheduleStarted = Date.now();
    const campaign = await schedule.schedule(
      owner.userId,
      {
        senderId: owner.senderId,
        subject: `Load demo, ${count} emails`,
        bodyHtml: '<p>Load demo.</p>',
        recipients: Array.from({ length: count }, (_, i) => `recipient-${i}@example.com`),
        startAt: null,
        delaySeconds: GAP_MS / 1000,
        hourlyLimit: LIMIT_PER_WINDOW,
      },
      { idempotencyKey: `load-demo-${scheduleStarted}`, ip: null },
    );
    console.log(
      `Scheduled ${campaign.scheduledCount} emails in ${Date.now() - scheduleStarted} ms ` +
        `(gap ${campaign.effective.delayMs} ms, ${campaign.effective.hourlyLimit} per ${WINDOW_MS} ms window).`,
    );

    if (lateSeconds > 0) {
      console.log(`Holding the workers back for ${lateSeconds} s.`);
      await sleep(lateSeconds * 1000);
    }

    const log: WorkerLog = { releases: [], paced: 0, movedToLaterWindow: 0, sent: 0 };
    for (let i = 0; i < workerCount; i++) workers.push(startWorker(log));
    console.log(`Started ${workerCount} worker processes.`);

    const idealMs = count * GAP_MS;
    const giveUpAt = Date.now() + Math.max(120_000, idealMs * 20);
    const started = Date.now();
    let finished = 0;
    while (finished < count && Date.now() < giveUpAt) {
      await sleep(POLL_MS);
      finished = await db.email.count({
        where: { campaignId: campaign.campaignId, status: { in: ['SENT', 'FAILED'] } },
      });
    }
    const elapsedMs = Date.now() - started;
    // The last lines a worker wrote may still be on their way here.
    await sleep(500);

    const byStatus = await db.email.groupBy({
      by: ['status'],
      where: { campaignId: campaign.campaignId },
      _count: { _all: true },
    });
    const sent = byStatus.find((group) => group.status === 'SENT')?._count._all ?? 0;
    const { problems, smallestGapMs } = judge(log, count);
    if (sent !== count) {
      const summary = byStatus.map((group) => `${group.status} ${group._count._all}`).join(', ');
      problems.push(`${sent} of ${count} emails are SENT (${summary})`);
    }

    console.log(
      `\nFinished in ${(elapsedMs / 1000).toFixed(1)} s; ${(idealMs / 1000).toFixed(1)} s is the least the gap allows.`,
    );
    console.log(`  sent                         ${sent}`);
    console.log(`  releases                     ${log.releases.length}`);
    console.log(`  smallest gap between two     ${smallestGapMs} ms`);
    console.log(
      `  told to wait for their turn  ${log.paced} times, ${(log.paced / count).toFixed(2)} per email`,
    );
    console.log(`  moved to a later window      ${log.movedToLaterWindow} times`);

    if (problems.length > 0) {
      for (const problem of problems) console.error(`FAILED: ${problem}`);
      process.exitCode = 1;
    } else {
      console.log('\nBoth limits held, and every email was sent once.');
    }
  } finally {
    for (const worker of workers) worker.kill('SIGTERM');
    await queue.close();
    connection.disconnect();
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
