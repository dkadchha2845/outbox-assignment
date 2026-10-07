import { beforeEach, describe, expect, it } from 'vitest';
import { createSearchClient } from '../../../src/modules/search/client.js';
import {
  INDEX_CAMPAIGN_JOB,
  INDEX_EMAILS_JOB,
  indexCampaignJobId,
} from '../../../src/queues/names.js';
import { createSearchIndexJobs } from '../../../src/queues/search-index.js';
import { testConfig } from '../../helpers/config.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail, sentAt } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { freePort } from '../../helpers/process.js';
import { useTestSearchIndexQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { useTestSearch } from '../../helpers/search.js';
import { useTestSearchIndexWorkers } from '../../helpers/worker.js';

/**
 * The search-index queue with a real worker: jobs added the way the rest of
 * the system adds them, run by BullMQ, written to the real Elasticsearch.
 */

describe('the search-index worker', () => {
  const db = useTestDatabase();
  const redis = useTestRedis();
  const search = useTestSearch();
  const { queue } = useTestSearchIndexQueue();
  const logs = captureLogs();
  const workers = useTestSearchIndexWorkers({ db, logger: logs.logger });
  const jobs = createSearchIndexJobs({ queue });

  beforeEach(() => {
    logs.clear();
  });

  const start = () => workers.start({ client: search.client, alias: search.alias });
  const finished = (count: number) =>
    waitFor(
      async () => (await queue.getCompletedCount()) + (await queue.getFailedCount()) === count,
      {
        timeoutMs: 15_000,
        what: `${count} index job(s) to finish`,
      },
    );

  it('indexes the emails a job names, as they are when it runs', async () => {
    const email = await createEmail(db);
    await jobs.emailsChanged([email.id]);
    // Between the job being added and being run, the email is sent.
    await db.email.update({
      where: { id: email.id },
      data: { ...sentAt(new Date()), version: { increment: 1 } },
    });

    await start();
    await finished(1);

    expect(await search.document(email.userId, email.id)).toMatchObject({ status: 'sent' });
    const [job] = await queue.getCompleted();
    expect(job?.name).toBe(INDEX_EMAILS_JOB);
    expect(job?.returnvalue).toEqual({ indexed: 1, current: 0, missing: 0 });
    expect(logs.byEvent('ELASTICSEARCH_INDEXED')).toMatchObject([{ indexed: 1, emails: 1 }]);
  });

  it('indexes a whole campaign from one job', async () => {
    const campaign = await createCampaign(db);
    for (let sequence = 0; sequence < 5; sequence += 1) {
      await createEmail(db, { campaignId: campaign.id, sequence });
    }
    await start();

    await jobs.campaignScheduled(campaign.id);
    await finished(1);

    expect(await search.count()).toBe(5);
    expect(logs.byEvent('ELASTICSEARCH_INDEXED')).toMatchObject([
      { indexed: 5, campaignId: campaign.id },
    ]);
  });

  it('puts only identifiers in Redis', async () => {
    const campaign = await createCampaign(db, { subject: 'Quarterly numbers' });
    const email = await createEmail(db, {
      campaignId: campaign.id,
      recipient: 'ada.lovelace@example.com',
    });

    await jobs.campaignScheduled(campaign.id);
    await jobs.emailsChanged([email.id]);

    const stored = await queue.getJobs(['waiting']);
    expect(stored.map((job) => [job.name, job.data]).sort()).toEqual(
      [
        [INDEX_CAMPAIGN_JOB, { campaignId: campaign.id }],
        [INDEX_EMAILS_JOB, { emailIds: [email.id] }],
      ].sort(),
    );
    const everything = (
      await Promise.all((await redis.keys('bull:search-index:*')).map((key) => redis.dump(key)))
    ).join('');
    expect(everything).not.toContain('ada.lovelace');
    expect(everything).not.toContain('Quarterly');
  });

  it('keeps one job for a campaign however often it is announced, and adds none for no emails', async () => {
    const campaign = await createCampaign(db);

    await Promise.all(Array.from({ length: 5 }, () => jobs.campaignScheduled(campaign.id)));
    await jobs.emailsChanged([]);

    const waiting = await queue.getJobs(['waiting']);
    expect(waiting.map((job) => job.id)).toEqual([indexCampaignJobId(campaign.id)]);
  });

  describe('a job that fails', () => {
    it('is tried again and, when Elasticsearch keeps refusing, ends in the failed set with nothing private in it', async () => {
      const campaign = await createCampaign(db, { subject: 'Confidential pricing' });
      const email = await createEmail(db, {
        campaignId: campaign.id,
        recipient: 'secret.person@example.com',
        ...sentAt(new Date()),
        // Longer than Elasticsearch accepts for a keyword.
        messageId: `<${'m'.repeat(40_000)}@ethereal.email>`,
      });
      await start();

      await jobs.emailsChanged([email.id]);
      await finished(1);

      const [failed] = await queue.getFailed();
      expect(failed?.attemptsMade).toBe(3);
      expect(failed?.failedReason).toMatch(/^Search indexing failed: rejected \([a-z_]+\)$/);
      // What BullMQ keeps, and the queue dashboard shows.
      const kept = JSON.stringify([failed?.failedReason, failed?.stacktrace]);
      expect(kept).not.toContain('secret.person');
      expect(kept).not.toContain('Confidential');
      expect(kept).not.toContain('mmmm');
      expect(kept).not.toContain('node_modules');

      // Two warnings, then an error when it gives up.
      const lines = logs.byEvent('ELASTICSEARCH_INDEX_FAILED');
      expect(lines.map((line) => [line.level, line.attempt, line.willRetry])).toEqual([
        ['warn', 1, true],
        ['warn', 2, true],
        ['error', 3, false],
      ]);
      expect(lines[0]).toMatchObject({ kind: 'rejected', failed: 1 });
      expect(logs.raw()).not.toContain('secret.person');
      expect(logs.raw()).not.toContain('Confidential');
      expect(logs.raw()).not.toContain('mmmm');
    });

    it('succeeds on a later try once the cause is gone', async () => {
      const email = await createEmail(db, {
        ...sentAt(new Date()),
        messageId: `<${'m'.repeat(40_000)}@ethereal.email>`,
      });
      await start();
      await queue.add(INDEX_EMAILS_JOB, { emailIds: [email.id] }, { attempts: 50, backoff: 100 });
      await waitFor(() => logs.byEvent('ELASTICSEARCH_INDEX_FAILED').length >= 2, {
        timeoutMs: 10_000,
        what: 'the job to have failed twice',
      });

      await db.email.update({
        where: { id: email.id },
        data: { messageId: '<ok@ethereal.email>' },
      });
      await finished(1);

      expect(await queue.getCompletedCount()).toBe(1);
      expect(await search.document(email.userId, email.id)).toMatchObject({
        messageId: '<ok@ethereal.email>',
      });
    });

    it('says that Elasticsearch could not be reached, when that is the reason', async () => {
      const nowhere = createSearchClient(
        { ...testConfig().elasticsearch, url: `http://127.0.0.1:${await freePort()}` },
        { requestTimeoutMs: 1000 },
      );
      const email = await createEmail(db);
      await workers.start({ client: nowhere, alias: search.alias });

      await jobs.emailsChanged([email.id]);
      await finished(1);

      expect(await queue.getFailedCount()).toBe(1);
      expect(logs.byEvent('ELASTICSEARCH_INDEX_FAILED')[0]).toMatchObject({
        kind: 'unavailable',
        willRetry: true,
      });
      await nowhere.close();
    });
  });
});
