import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { searchErrorKind } from '../../../src/modules/search/client.js';
import {
  concreteIndexName,
  ensureIndex,
  INDEX_VERSION,
} from '../../../src/modules/search/index-definition.js';
import { useTestSearch } from '../../helpers/search.js';

/**
 * The index definition against the real Elasticsearch from Docker Compose:
 * what gets created, that creating it again is harmless, that the mapping
 * refuses what it does not know, and that the analyzers find an address the
 * ways docs/ELASTICSEARCH.md says they do.
 */

const ADDRESS = 'john.smith@acme.com';

describe('the search index', () => {
  const search = useTestSearch({ create: false });
  const { client, alias } = search;
  const index = concreteIndexName(alias);

  const typeOf = (error: unknown): string | undefined =>
    (error as { meta?: { body?: { error?: { type?: string } } } }).meta?.body?.error?.type;
  const rejection = async (attempt: Promise<unknown>): Promise<unknown> =>
    attempt.then(
      () => {
        throw new Error('expected Elasticsearch to refuse');
      },
      (error: unknown) => error,
    );

  /** A document with every required part, for one user. */
  const document = (overrides: Record<string, unknown> = {}) => ({
    id: newId(),
    userId: newId(),
    campaignId: newId(),
    senderId: newId(),
    senderEmail: 'sender@ethereal.email',
    senderName: 'Sender',
    recipient: ADDRESS,
    subject: 'Meeting follow-up',
    bodyText: 'Hi, just following up on our meeting.',
    status: 'scheduled',
    scheduledAt: '2026-10-07T10:00:00.000Z',
    createdAt: '2026-10-07T09:00:00.000Z',
    updatedAt: '2026-10-07T09:00:00.000Z',
    ...overrides,
  });
  const store = async (doc: ReturnType<typeof document>): Promise<void> => {
    await client.index({
      index: alias,
      id: doc.id,
      routing: doc.userId,
      document: doc,
      refresh: true,
    });
  };

  describe('creating it', () => {
    it('creates a versioned index with the alias pointing at it', async () => {
      const created = await ensureIndex(client, alias);

      expect(created).toBe(true);
      expect(index).toBe(`${alias}-v${INDEX_VERSION}`);
      const aliases = await client.indices.getAlias({ name: alias });
      expect(Object.keys(aliases)).toEqual([index]);
      expect(aliases[index]?.aliases[alias]?.is_write_index).toBe(true);
    });

    it('does nothing the second time', async () => {
      await ensureIndex(client, alias);
      await store(document());

      const again = await ensureIndex(client, alias);

      expect(again).toBe(false);
      // The same index, with what was in it.
      expect(await search.count()).toBe(1);
      expect(Object.keys(await client.indices.get({ index: `${alias}*` }))).toEqual([index]);
    });

    it('ends with one index when several processes create it at the same moment', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => ensureIndex(client, alias)),
      );

      expect(results.filter(Boolean)).toHaveLength(1);
      expect(Object.keys(await client.indices.get({ index: `${alias}*` }))).toEqual([index]);
      expect(await client.indices.existsAlias({ name: alias })).toBe(true);
    });

    it('puts the alias back on an index that has lost it', async () => {
      await ensureIndex(client, alias);
      await client.indices.deleteAlias({ index, name: alias });

      const created = await ensureIndex(client, alias);

      expect(created).toBe(false);
      expect(await client.indices.existsAlias({ name: alias })).toBe(true);
    });

    it("fails, and creates nothing, if an index already has the alias's name", async () => {
      // What Elasticsearch does by itself when something writes to a name
      // that does not exist: an index with guessed types.
      await client.index({ index: alias, document: { anything: 'at all' } });

      const error = await rejection(ensureIndex(client, alias));

      expect(typeOf(error)).toBe('invalid_alias_name_exception');
      expect(await client.indices.exists({ index })).toBe(false);
    });

    it('uses one shard and no replicas, as documented for a single node', async () => {
      await ensureIndex(client, alias);

      const settings = (await client.indices.getSettings({ index }))[index]?.settings?.index;

      expect(settings?.number_of_shards).toBe('1');
      expect(settings?.number_of_replicas).toBe('0');
    });
  });

  describe('the mapping', () => {
    it('is strict, and maps each field as documented', async () => {
      await ensureIndex(client, alias);

      const mapping = (await client.indices.getMapping({ index }))[index]?.mappings;
      const types = Object.fromEntries(
        Object.entries(mapping?.properties ?? {}).map(([name, field]) => [name, field.type]),
      );

      expect(mapping?.dynamic).toBe('strict');
      expect(mapping?._routing?.required).toBe(true);
      expect(types).toEqual({
        id: 'keyword',
        userId: 'keyword',
        campaignId: 'keyword',
        senderId: 'keyword',
        senderEmail: 'keyword',
        senderName: 'keyword',
        recipient: 'keyword',
        subject: 'text',
        bodyText: 'text',
        status: 'keyword',
        scheduledAt: 'date',
        deferredUntil: 'date',
        sentAt: 'date',
        failedAt: 'date',
        createdAt: 'date',
        updatedAt: 'date',
        messageId: 'keyword',
        failureReason: 'text',
      });
    });

    it('rejects a document with a field it does not know', async () => {
      await ensureIndex(client, alias);
      const doc = document({ bodyHtml: '<p>never indexed</p>' });

      const error = await rejection(store(doc));

      expect(typeOf(error)).toBe('strict_dynamic_mapping_exception');
      expect(searchErrorKind(error)).toBe('rejected');
      expect(await search.count()).toBe(0);
    });

    it('rejects a document that does not say whose it is', async () => {
      await ensureIndex(client, alias);
      const doc = document();

      const error = await rejection(client.index({ index: alias, id: doc.id, document: doc }));

      expect(typeOf(error)).toBe('routing_missing_exception');
    });

    it('rejects a date that is not a date', async () => {
      await ensureIndex(client, alias);

      const error = await rejection(store(document({ scheduledAt: 'tomorrow' })));

      expect(typeOf(error)).toBe('document_parsing_exception');
    });

    it('does not let a write create an index when the alias is missing', async () => {
      const doc = document();

      const error = await rejection(
        client.index({
          index: alias,
          id: doc.id,
          routing: doc.userId,
          document: doc,
          require_alias: true,
        }),
      );

      expect(searchErrorKind(error)).toBe('missing_index');
      expect(await client.indices.exists({ index: alias })).toBe(false);
    });
  });

  describe('the analyzers', () => {
    const tokens = async (analyzer: string, text: string): Promise<string[]> => {
      const analyzed = await client.indices.analyze({ index, analyzer, text });
      return (analyzed.tokens ?? []).map((token) => token.token);
    };

    it('split an address into its parts, in lower case', async () => {
      await ensureIndex(client, alias);

      expect(await tokens('address_parts', 'John.Smith+News@Acme-Mail_EU.com')).toEqual([
        'john',
        'smith',
        'news',
        'acme',
        'mail',
        'eu',
        'com',
      ]);
    });

    it('index the beginnings of each part, from two letters up', async () => {
      await ensureIndex(client, alias);

      expect(await tokens('address_prefixes', 'smith@io.dev')).toEqual([
        'sm',
        'smi',
        'smit',
        'smith',
        'io',
        'de',
        'dev',
      ]);
    });
  });

  describe('finding an address', () => {
    const found = async (field: string, query: string): Promise<boolean> => {
      const result = await client.search({
        index: alias,
        query: { match: { [field]: { query, operator: 'and' } } },
      });
      return result.hits.hits.length > 0;
    };

    it.each([
      ['recipient.parts', 'john'],
      ['recipient.parts', 'acme'],
      ['recipient.parts', 'acme.com'],
      ['recipient.parts', 'SMITH'],
      ['recipient.parts', ADDRESS],
      ['recipient.parts', 'smith john'],
      ['recipient.prefix', 'jo'],
      ['recipient.prefix', 'smi'],
      ['recipient.prefix', 'john.sm'],
      ['recipient.prefix', 'john.smith@ac'],
      ['recipient', ADDRESS],
      ['recipient', 'John.Smith@ACME.com'],
    ])('%s finds it for "%s"', async (field, query) => {
      await ensureIndex(client, alias);
      await store(document());

      expect(await found(field, query)).toBe(true);
    });

    it.each([
      ['recipient.parts', 'jane'],
      // A part must match whole in this field...
      ['recipient.parts', 'smi'],
      ['recipient.parts', 'john jane'],
      // ...and from its beginning in this one: no matches in the middle,
      ['recipient.prefix', 'mith'],
      // and not for a word that merely starts the same way.
      ['recipient.prefix', 'smithers'],
      ['recipient', 'john.smith@acme'],
      ['recipient', 'acme.com'],
    ])('%s does not find it for "%s"', async (field, query) => {
      await ensureIndex(client, alias);
      await store(document());

      expect(await found(field, query)).toBe(false);
    });

    it('finds an email by a word of its subject or its body', async () => {
      await ensureIndex(client, alias);
      await store(document());

      expect(await found('subject', 'follow-up')).toBe(true);
      expect(await found('bodyText', 'meeting following')).toBe(true);
      expect(await found('subject', 'invoice')).toBe(false);
    });
  });
});
