import { describe, expect, it, vi } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createSearchClient, searchErrorKind } from '../../../src/modules/search/client.js';
import { concreteIndexName } from '../../../src/modules/search/index-definition.js';
import { createSearchIndexer, SearchIndexError } from '../../../src/modules/search/indexer.js';
import { testConfig } from '../../helpers/config.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail, failedAt, sentAt } from '../../helpers/factories.js';
import { freePort } from '../../helpers/process.js';
import { useTestSearch } from '../../helpers/search.js';

/**
 * The indexer against the real PostgreSQL and the real Elasticsearch: what a
 * document looks like, that an older version of a row can never replace a
 * newer one, and that a bulk request that half worked is reported as a failure.
 */

describe('the search indexer', () => {
  const db = useTestDatabase();
  const search = useTestSearch();
  const emails = createEmailRepository(db);
  const indexer = createSearchIndexer({ client: search.client, alias: search.alias, emails });

  describe('what is written', () => {
    it('writes a scheduled email as a flat document with its subject, body and sender', async () => {
      const campaign = await createCampaign(db, {
        subject: 'Meeting follow-up',
        bodyHtml: '<p>Hi <b>there</b></p>',
        bodyText: 'Hi there',
      });
      const email = await createEmail(db, {
        campaignId: campaign.id,
        recipient: 'john.smith@acme.com',
        scheduledAt: new Date('2026-11-01T10:00:00.000Z'),
      });
      const sender = await db.sender.findUniqueOrThrow({ where: { id: campaign.senderId } });

      const outcome = await indexer.indexEmails([email.id]);

      expect(outcome).toEqual({ indexed: 1, current: 0, missing: 0 });
      expect(await search.document(email.userId, email.id)).toEqual({
        id: email.id,
        userId: email.userId,
        campaignId: campaign.id,
        senderId: sender.id,
        senderEmail: sender.email,
        senderName: sender.displayName,
        recipient: 'john.smith@acme.com',
        subject: 'Meeting follow-up',
        // The plain text. The HTML is not in the index at all.
        bodyText: 'Hi there',
        status: 'scheduled',
        scheduledAt: '2026-11-01T10:00:00.000Z',
        createdAt: email.createdAt.toISOString(),
        updatedAt: email.updatedAt.toISOString(),
      });
    });

    it('includes when and how an email was sent, or why it failed', async () => {
      const at = new Date('2026-10-01T08:00:00.000Z');
      const sent = await createEmail(db, sentAt(at));
      const failed = await createEmail(db, failedAt(at, '550 mailbox unavailable'));

      await indexer.indexEmails([sent.id, failed.id]);

      expect(await search.document(sent.userId, sent.id)).toMatchObject({
        status: 'sent',
        sentAt: at.toISOString(),
        messageId: sent.messageId,
      });
      expect(await search.document(failed.userId, failed.id)).toMatchObject({
        status: 'failed',
        failedAt: at.toISOString(),
        failureReason: '550 mailbox unavailable',
      });
    });

    it("stores each document under its owner's routing", async () => {
      const email = await createEmail(db);
      await indexer.indexEmails([email.id]);

      const stored = await search.client.get({
        index: search.alias,
        id: email.id,
        routing: email.userId,
      });

      expect(stored._routing).toBe(email.userId);
    });

    it('removes the characters that mark highlights from what it indexes', async () => {
      const campaign = await createCampaign(db, {
        subject: 'Hello world',
        bodyText: 'A body',
      });
      const email = await createEmail(db, { campaignId: campaign.id });

      await indexer.indexEmails([email.id]);

      expect(await search.document(email.userId, email.id)).toMatchObject({
        subject: 'Hello world',
        bodyText: 'A body',
      });
    });

    it('counts IDs that are not in the database, and indexes the rest', async () => {
      const email = await createEmail(db);

      const outcome = await indexer.indexEmails([email.id, newId(), newId(), email.id]);

      expect(outcome).toEqual({ indexed: 1, current: 0, missing: 2 });
    });

    it('does nothing, and asks nothing of Elasticsearch, for an empty list', async () => {
      const bulk = vi.spyOn(search.client, 'bulk');

      expect(await indexer.indexEmails([])).toEqual({ indexed: 0, current: 0, missing: 0 });
      expect(bulk).not.toHaveBeenCalled();
      bulk.mockRestore();
    });
  });

  describe('versions', () => {
    it('writes the row as it is now, with its version', async () => {
      const email = await createEmail(db);
      await indexer.indexEmails([email.id]);
      const token = newId();
      await emails.claim(email.id, token);
      await emails.markSent(email.id, token, {
        sentAt: new Date(),
        messageId: '<m@ethereal.email>',
      });

      const outcome = await indexer.indexEmails([email.id]);

      expect(outcome).toEqual({ indexed: 1, current: 0, missing: 0 });
      const stored = await search.client.get({
        index: search.alias,
        id: email.id,
        routing: email.userId,
      });
      // Created at 1; claimed and sent, 3.
      expect(stored._version).toBe(3);
      expect(stored._source).toMatchObject({ status: 'sent' });
    });

    it('never lets an older version of a row replace a newer one', async () => {
      const email = await createEmail(db);
      // A job read the row while it was still scheduled...
      const [stale] = await emails.findForIndexing([email.id]);
      if (!stale) throw new Error('expected the row');
      // ...the email was then sent, and the job for that ran first.
      const token = newId();
      await emails.claim(email.id, token);
      await emails.markSent(email.id, token, {
        sentAt: new Date(),
        messageId: '<m@ethereal.email>',
      });
      await indexer.indexEmails([email.id]);

      // The older write arrives late.
      const outcome = await indexer.writeTo(concreteIndexName(search.alias), [stale]);

      // Not written, and not an error.
      expect(outcome).toEqual({ indexed: 0, current: 1, missing: 0 });
      expect(await search.document(email.userId, email.id)).toMatchObject({ status: 'sent' });
    });

    it('counts a row that is already indexed at this version as up to date', async () => {
      const email = await createEmail(db);
      await indexer.indexEmails([email.id]);

      expect(await indexer.indexEmails([email.id])).toEqual({ indexed: 0, current: 1, missing: 0 });
      expect(await search.count()).toBe(1);
    });
  });

  describe('a campaign', () => {
    it('indexes every email of the campaign, a page at a time, and no other', async () => {
      const paged = createSearchIndexer({
        client: search.client,
        alias: search.alias,
        emails,
        pageSize: 3,
      });
      const bulk = vi.spyOn(search.client, 'bulk');
      const campaign = await createCampaign(db);
      for (let sequence = 0; sequence < 8; sequence += 1) {
        await createEmail(db, { campaignId: campaign.id, sequence });
      }
      await createEmail(db);

      const outcome = await paged.indexCampaign(campaign.id);

      expect(outcome).toEqual({ indexed: 8, current: 0, missing: 0 });
      // 3 + 3 + 2.
      expect(bulk).toHaveBeenCalledTimes(3);
      bulk.mockRestore();
      expect(await search.count()).toBe(8);
      const stored = await search.client.search({
        index: search.alias,
        query: { term: { campaignId: campaign.id } },
        size: 20,
      });
      expect(stored.hits.hits).toHaveLength(8);
    });

    it('asks for one more page when the last one was exactly full, and stops', async () => {
      const paged = createSearchIndexer({
        client: search.client,
        alias: search.alias,
        emails,
        pageSize: 2,
      });
      const campaign = await createCampaign(db);
      for (let sequence = 0; sequence < 4; sequence += 1) {
        await createEmail(db, { campaignId: campaign.id, sequence });
      }

      expect(await paged.indexCampaign(campaign.id)).toEqual({
        indexed: 4,
        current: 0,
        missing: 0,
      });
    });

    it('does nothing for a campaign that does not exist', async () => {
      expect(await indexer.indexCampaign(newId())).toEqual({ indexed: 0, current: 0, missing: 0 });
    });

    it('splits a page into several requests when the bodies are long', async () => {
      const small = createSearchIndexer({
        client: search.client,
        alias: search.alias,
        emails,
        // Room for two of these emails per request.
        maxBulkBytes: 2 * (5000 + 1024) + 500,
      });
      const bulk = vi.spyOn(search.client, 'bulk');
      const campaign = await createCampaign(db, { bodyText: 'x'.repeat(5000 - 20) });
      for (let sequence = 0; sequence < 5; sequence += 1) {
        await createEmail(db, { campaignId: campaign.id, sequence });
      }

      await small.indexCampaign(campaign.id);

      expect(bulk).toHaveBeenCalledTimes(3);
      bulk.mockRestore();
      expect(await search.count()).toBe(5);
    });
  });

  describe('when the index is not there', () => {
    it('creates it, with the strict mapping, and writes', async () => {
      await search.wipe();
      const email = await createEmail(db);

      const outcome = await indexer.indexEmails([email.id]);

      expect(outcome.indexed).toBe(1);
      const index = concreteIndexName(search.alias);
      const mapping = (await search.client.indices.getMapping({ index }))[index]?.mappings;
      expect(mapping?.dynamic).toBe('strict');
      // And the alias is an alias, not an index that Elasticsearch made up.
      expect(await search.client.indices.existsAlias({ name: search.alias })).toBe(true);
    });
  });

  describe('when a request only half works', () => {
    /** A row Elasticsearch will refuse: a keyword may not be longer than 32,766 bytes. */
    const unindexable = { messageId: `<${'m'.repeat(40_000)}@ethereal.email>` };

    it('reports a failure, naming how many and why, and nothing from the documents', async () => {
      const campaign = await createCampaign(db, { subject: 'Confidential pricing' });
      const good = await createEmail(db, { campaignId: campaign.id, sequence: 0 });
      const bad = await createEmail(db, {
        campaignId: campaign.id,
        sequence: 1,
        recipient: 'secret.person@example.com',
        ...sentAt(new Date()),
        ...unindexable,
      });
      const alsoGood = await createEmail(db, { campaignId: campaign.id, sequence: 2 });

      const error = await indexer.indexCampaign(campaign.id).catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(SearchIndexError);
      expect(error).toMatchObject({ failed: 1, outOf: 3 });
      const text = `${(error as Error).message} ${(error as Error).stack}`;
      expect(text).not.toContain('secret.person');
      expect(text).not.toContain('Confidential');
      expect(text).not.toContain('mmmm');
      // The two that were accepted are in the index; the refused one is not.
      expect(await search.document(good.userId, good.id)).not.toBeNull();
      expect(await search.document(alsoGood.userId, alsoGood.id)).not.toBeNull();
      expect(await search.document(bad.userId, bad.id)).toBeNull();
    });

    it('finishes the job when it is run again after the cause is gone', async () => {
      const campaign = await createCampaign(db);
      await createEmail(db, { campaignId: campaign.id, sequence: 0 });
      const bad = await createEmail(db, {
        campaignId: campaign.id,
        sequence: 1,
        ...sentAt(new Date()),
        ...unindexable,
      });
      await indexer.indexCampaign(campaign.id).catch(() => undefined);
      await db.email.update({ where: { id: bad.id }, data: { messageId: '<ok@ethereal.email>' } });

      const outcome = await indexer.indexCampaign(campaign.id);

      // One was written the first time and is up to date; the other is written now.
      expect(outcome).toEqual({ indexed: 1, current: 1, missing: 0 });
      expect(await search.count()).toBe(2);
    });
  });

  describe('when Elasticsearch cannot be reached', () => {
    it('fails with an error that says so', async () => {
      const nowhere = createSearchClient(
        { ...testConfig().elasticsearch, url: `http://127.0.0.1:${await freePort()}` },
        { requestTimeoutMs: 1000 },
      );
      const cutOff = createSearchIndexer({ client: nowhere, alias: search.alias, emails });
      const email = await createEmail(db);

      const error = await cutOff.indexEmails([email.id]).catch((thrown: unknown) => thrown);

      expect(searchErrorKind(error)).toBe('unavailable');
      await nowhere.close();
    });
  });
});
