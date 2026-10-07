import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { concreteIndexName } from '../../../src/modules/search/index-definition.js';
import { createSearchIndexer } from '../../../src/modules/search/indexer.js';
import { reindex } from '../../../src/modules/search/reindex.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail, failedAt, sentAt } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestSearch } from '../../helpers/search.js';

/**
 * Rebuilding the index from PostgreSQL, against the real Elasticsearch: into
 * nothing, over an index that has gone wrong, and while emails are changing.
 */

describe('search:reindex', () => {
  const db = useTestDatabase();
  const search = useTestSearch();
  const logs = captureLogs();
  const emails = createEmailRepository(db);
  const indexer = createSearchIndexer({ client: search.client, alias: search.alias, emails });

  const run = (options: Partial<Parameters<typeof reindex>[0]> = {}) =>
    reindex({
      client: search.client,
      alias: search.alias,
      emails,
      logger: logs.logger,
      ...options,
    });

  const indices = async (): Promise<string[]> =>
    Object.keys(await search.client.indices.get({ index: `${search.alias}*` })).sort();
  const aliased = async (): Promise<string[]> =>
    Object.keys(await search.client.indices.getAlias({ name: search.alias }));

  /** Emails in three states, belonging to two users. */
  const seed = async (count = 7) => {
    const at = new Date('2026-09-01T10:00:00.000Z');
    const first = await createCampaign(db, { subject: 'Meeting follow-up' });
    const second = await createCampaign(db, { subject: 'Quarterly invoice' });
    const rows = [];
    for (let i = 0; i < count; i += 1) {
      rows.push(
        await createEmail(db, {
          campaignId: i % 2 === 0 ? first.id : second.id,
          sequence: i,
          ...(i % 3 === 1 ? sentAt(at) : i % 3 === 2 ? failedAt(at) : {}),
        }),
      );
    }
    return rows;
  };

  it('rebuilds everything from PostgreSQL when Elasticsearch has nothing', async () => {
    const rows = await seed();
    // As after `docker compose down -v`: no index, no alias.
    await search.wipe();

    const result = await run();

    expect(result).toMatchObject({ indexed: 7, caughtUp: 0, removed: [] });
    expect(await search.count()).toBe(7);
    for (const row of rows) {
      const stored = await search.client.get<{ status: string }>({
        index: search.alias,
        id: row.id,
        routing: row.userId,
      });
      expect(stored._source?.status).toBe(row.status.toLowerCase());
      expect(stored._version).toBe(row.version);
    }
    expect(logs.byEvent('ELASTICSEARCH_REINDEXED')).toMatchObject([{ indexed: 7 }]);
  });

  it('writes a new index, moves the alias to it, and removes the old one', async () => {
    await seed();
    await indexer.indexCampaign((await db.emailCampaign.findFirstOrThrow()).id);
    const before = await aliased();
    expect(before).toEqual([concreteIndexName(search.alias)]);

    const result = await run();

    expect(await aliased()).toEqual([result.index]);
    expect(result.index).not.toBe(before[0]);
    expect(result.removed).toEqual(before);
    expect(await indices()).toEqual([result.index]);
    // Still strict, and still the index that writes go to.
    const mapping = (await search.client.indices.getMapping({ index: result.index }))[result.index];
    expect(mapping?.mappings.dynamic).toBe('strict');
    const alias = (await search.client.indices.getAlias({ name: search.alias }))[result.index];
    expect(alias?.aliases[search.alias]?.is_write_index).toBe(true);
  });

  it('puts right an index that has drifted from the database', async () => {
    const rows = await seed(4);
    await indexer.indexEmails(rows.map((row) => row.id));
    const [changed, removed] = rows;
    if (!changed || !removed) throw new Error('expected rows');
    // A document that is wrong at a version the database will never reach...
    await search.client.index({
      index: search.alias,
      id: changed.id,
      routing: changed.userId,
      version: 99,
      version_type: 'external',
      document: { ...(await search.document(changed.userId, changed.id)), status: 'failed' },
    });
    // ...one for an email that no longer exists, and one nobody ever indexed.
    await db.email.delete({ where: { id: removed.id } });
    const missing = await createEmail(db);

    await run();

    expect(await search.document(changed.userId, changed.id)).toMatchObject({
      status: 'scheduled',
    });
    expect(await search.document(removed.userId, removed.id)).toBeNull();
    expect(await search.document(missing.userId, missing.id)).not.toBeNull();
    expect(await search.count()).toBe(4);
  });

  it('includes emails that change while it runs', async () => {
    const rows = await seed(6);
    const [early] = rows;
    if (!early) throw new Error('expected rows');
    const created: string[] = [];

    const result = await run({
      pageSize: 2,
      onPage: async (page) => {
        if (page !== 2) return;
        // After its page was copied: an email is sent...
        const token = newId();
        await emails.claim(early.id, token);
        await emails.markSent(early.id, token, {
          sentAt: new Date(),
          messageId: '<m@ethereal.email>',
        });
        // ...and a new one is scheduled, whose ID sorts after every page still to come.
        created.push((await createEmail(db)).id);
      },
    });

    expect(await search.document(early.userId, early.id)).toMatchObject({ status: 'sent' });
    expect(await search.count()).toBe(7);
    expect(result.caughtUp).toBeGreaterThanOrEqual(1);
  });

  it('can be run twice, and the second run changes nothing but the index name', async () => {
    await seed();

    const first = await run();
    const second = await run({ now: () => new Date(Date.now() + 1000) });

    expect(second.indexed).toBe(7);
    expect(second.removed).toEqual([first.index]);
    expect(await indices()).toEqual([second.index]);
    expect(await search.count()).toBe(7);
  });

  it("replaces an index that Elasticsearch made up under the alias's name", async () => {
    const rows = await seed(3);
    await search.wipe();
    // A write that arrived before the real index existed, and did not ask for an alias.
    await search.client.index({ index: search.alias, document: { status: 123, anything: true } });

    const result = await run();

    expect(result.removed).toEqual([search.alias]);
    expect(await search.client.indices.existsAlias({ name: search.alias })).toBe(true);
    expect(await search.count()).toBe(3);
    expect(await search.document(rows[0]?.userId ?? '', rows[0]?.id ?? '')).not.toBeNull();
  });

  it('leaves the index in use untouched if it fails part way', async () => {
    const rows = await seed(4);
    await indexer.indexEmails(rows.map((row) => row.id));
    const before = await aliased();
    // A row Elasticsearch refuses: a keyword longer than it accepts.
    await db.email.update({
      where: { id: rows[1]?.id ?? '' },
      data: { messageId: `<${'m'.repeat(40_000)}@ethereal.email>` },
    });

    await expect(run()).rejects.toThrow(/documents were not indexed/);

    // The alias has not moved, and searches see what they saw before.
    expect(await aliased()).toEqual(before);
    // And the half-filled index is not left lying around.
    expect(await indices()).toEqual(before);
    expect(await search.count()).toBe(4);
  });

  it('works on an empty database', async () => {
    const result = await run();

    expect(result).toMatchObject({ indexed: 0, caughtUp: 0 });
    expect(await search.count()).toBe(0);
    expect(await aliased()).toEqual([result.index]);
  });
});
