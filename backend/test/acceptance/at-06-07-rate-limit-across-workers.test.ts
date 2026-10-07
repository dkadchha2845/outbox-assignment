import { describe, expect, it } from 'vitest';
import type { Email } from '../../src/generated/prisma/client.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { createCampaign, createEmail } from '../helpers/factories.js';
import { loggedEvents, useProcesses, type RunningProcess } from '../helpers/process.js';
import { useTestQueue, waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';

/**
 * AT-6 — Three worker processes, many emails.
 *   Expected: no email is sent twice, and no window exceeds the limit.
 *
 * AT-7 — A minimum delay of 2 seconds.
 *   Expected: every pair of consecutive sends for a sender is at least 2
 *   seconds apart, by the limiter's clock.
 *
 * Three copies of the real worker, `src/worker.ts`, each its own
 * operating-system process with its own memory and its own connections,
 * fifteen sending slots between them. Every email is already due when they
 * start, so all three go for the same backlog at once. Nothing they share is
 * in a process: the only things that can keep them in step are Redis and
 * PostgreSQL.
 *
 * The mail transport is Nodemailer's stream transport (MAIL_TRANSPORT=stream):
 * each message is built and nothing is transmitted, so the test measures the
 * limiter and not a mail server. Windows are two seconds long instead of an
 * hour (RATE_LIMIT_WINDOW_MS).
 *
 * What is measured is what each worker logged when the limiter released a
 * send: the release time and window, on Redis's clock.
 */

const WINDOW_MS = 2000;
const WORKERS = 3;

interface Release {
  emailId: string;
  senderId: string;
  releasedAt: number;
  windowStart: number;
  sentInWindow: number;
}

describe('AT-6 and AT-7: limits hold across three worker processes', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const processes = useProcesses();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  /** A sender with one campaign of `count` emails, all already due. */
  const backlog = async (count: number, limits: { hourlyLimit: number; delayMs: number }) => {
    const campaign = await createCampaign(db, limits);
    const emails: Email[] = [];
    for (let sequence = 0; sequence < count; sequence += 1) {
      emails.push(
        await createEmail(db, {
          campaignId: campaign.id,
          sequence,
          scheduledAt: new Date(Date.now() - 5000),
        }),
      );
    }
    return { senderId: campaign.senderId, emails, ...limits };
  };

  const startWorkers = async (): Promise<RunningProcess[]> => {
    const started = Array.from({ length: WORKERS }, () =>
      processes.start(
        'src/worker.ts',
        testEnv({
          LOG_LEVEL: 'info',
          MAIL_TRANSPORT: 'stream',
          WORKER_CONCURRENCY: '5',
          RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
          MIN_SEND_DELAY_MS: '0',
          MAX_EMAILS_PER_HOUR_PER_SENDER: '200',
        }),
      ),
    );
    await Promise.all(started.map((worker) => worker.waitForOutput('WORKER_STARTED', 30_000)));
    return started;
  };

  const gapsBetween = (releases: Release[]): number[] => {
    const times = releases.map((release) => release.releasedAt).sort((a, b) => a - b);
    return times.slice(1).map((time, i) => time - (times[i] ?? 0));
  };
  const perWindow = (releases: Release[]): number[] => {
    const counts = new Map<number, number>();
    for (const release of releases) {
      counts.set(release.windowStart, (counts.get(release.windowStart) ?? 0) + 1);
    }
    return [...counts.entries()].sort(([a], [b]) => a - b).map(([, count]) => count);
  };

  it('no email is sent twice, no window is above its limit, and sends keep their gap', async () => {
    // Three senders, each with its own limits, as three campaigns would set them.
    const busy = await backlog(30, { hourlyLimit: 8, delayMs: 100 });
    const tight = await backlog(22, { hourlyLimit: 5, delayMs: 0 });
    // AT-7's sender: a two-second minimum delay.
    const slow = await backlog(6, { hourlyLimit: 200, delayMs: 2000 });
    const senders = [busy, tight, slow];
    const total = 30 + 22 + 6;
    await enqueuer.enqueuePending();

    const workers = await startWorkers();
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === total, {
      timeoutMs: 60_000,
      intervalMs: 100,
      what: `all ${total} emails to be sent`,
    });
    // Let anything that should not happen have the chance to.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const releases = workers.flatMap(
      (worker) => loggedEvents(worker, 'EMAIL_SEND_RELEASED') as unknown as Release[],
    );
    const sentLines = workers.map((worker) => loggedEvents(worker, 'EMAIL_SENT'));

    // ── AT-6: no email is sent twice ────────────────────────────────────────────────
    const sentIds = sentLines.flat().map((line) => line.emailId as string);
    expect(sentIds).toHaveLength(total);
    expect(new Set(sentIds).size).toBe(total);
    expect(releases).toHaveLength(total);
    expect(new Set(releases.map((release) => release.emailId)).size).toBe(total);
    const rows = await db.email.findMany();
    expect(rows.every((row) => row.status === 'SENT' && row.attemptCount === 1)).toBe(true);
    expect(new Set(rows.map((row) => row.messageId)).size).toBe(total);

    // It really was three processes doing the work, not one with two idle.
    expect(sentLines.every((lines) => lines.length > 0)).toBe(true);
    expect(new Set(workers.map((worker) => worker.child.pid)).size).toBe(WORKERS);

    for (const sender of senders) {
      const own = releases.filter((release) => release.senderId === sender.senderId);
      expect(own).toHaveLength(sender.emails.length);

      // ── AT-6: no window exceeds the limit ──────────────────────────────────────────
      const counts = perWindow(own);
      expect(Math.max(...counts), `sender with limit ${sender.hourlyLimit}`).toBeLessThanOrEqual(
        sender.hourlyLimit,
      );
      // Every send was counted in the window it was released in.
      for (const release of own) {
        expect(release.windowStart).toBe(release.releasedAt - (release.releasedAt % WINDOW_MS));
        expect(release.sentInWindow).toBeLessThanOrEqual(sender.hourlyLimit);
      }

      // ── AT-7: consecutive sends are at least the gap apart ─────────────────────────
      if (sender.delayMs > 0) {
        expect(
          Math.min(...gapsBetween(own)),
          `sender with gap ${sender.delayMs}`,
        ).toBeGreaterThanOrEqual(sender.delayMs);
      }
    }

    // The limits were actually binding: both limited senders filled windows.
    expect(perWindow(releases.filter((r) => r.senderId === busy.senderId))).toContain(8);
    expect(perWindow(releases.filter((r) => r.senderId === tight.senderId))).toContain(5);
    // AT-7 in its own words: six sends, two seconds apart, so ten seconds from first to last.
    const slowTimes = releases
      .filter((release) => release.senderId === slow.senderId)
      .map((release) => release.releasedAt);
    expect(Math.max(...slowTimes) - Math.min(...slowTimes)).toBeGreaterThanOrEqual(5 * 2000);

    // Reaching a limit was announced once per sender per window, across all three processes.
    const announced = workers.flatMap((worker) => loggedEvents(worker, 'SENDER_LIMIT_REACHED'));
    const announcedKeys = announced.map(
      (line) => `${String(line.senderId)}@${String(line.windowStart)}`,
    );
    expect(new Set(announcedKeys).size).toBe(announcedKeys.length);
    expect(announced.length).toBeGreaterThanOrEqual(2);
  }, 120_000);
});
