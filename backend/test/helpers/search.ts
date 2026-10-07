import { afterAll, beforeEach } from 'vitest';
import { createSearchClient, type SearchClient } from '../../src/modules/search/client.js';
import { ensureIndex } from '../../src/modules/search/index-definition.js';
import { testConfig, TEST_SEARCH_ALIAS } from './config.js';

/**
 * Deletes every index the tests made. They are recognized by name, and the
 * name must end in `-test`, so that this can never be pointed at the index
 * development uses.
 */
export async function deleteTestIndices(client: SearchClient, alias: string): Promise<void> {
  if (!alias.endsWith('-test')) {
    throw new Error(`Refusing to delete search index "${alias}": the name must end in "-test".`);
  }
  // Wildcard deletes are refused by Elasticsearch by default, so the names are listed first.
  const found = await client.indices.get({ index: `${alias}*`, allow_no_indices: true });
  const names = Object.keys(found);
  if (names.length > 0) await client.indices.delete({ index: names });
}

export interface TestSearch {
  client: SearchClient;
  alias: string;
  /** Makes everything indexed so far visible to searches, without waiting a second. */
  refresh: () => Promise<void>;
  /** How many documents are in the index, after a refresh. */
  count: () => Promise<number>;
  /** A document as stored, or null. */
  document: (userId: string, id: string) => Promise<Record<string, unknown> | null>;
  /** Removes the index and the alias, as if Elasticsearch were new. */
  wipe: () => Promise<void>;
}

/**
 * The real Elasticsearch from Docker Compose, with an index of the tests' own
 * that is deleted and created afresh before each test. Call once at the top of
 * a `describe`.
 */
export function useTestSearch(options: { create?: boolean } = {}): TestSearch {
  const config = testConfig();
  const alias = config.elasticsearch.index;
  if (alias !== TEST_SEARCH_ALIAS) throw new Error('The test configuration has no test index.');
  const client = createSearchClient(config.elasticsearch);

  beforeEach(async () => {
    await deleteTestIndices(client, alias);
    if (options.create !== false) await ensureIndex(client, alias);
  });
  afterAll(async () => {
    await client.close();
  });

  const refresh = async (): Promise<void> => {
    await client.indices.refresh({ index: alias });
  };

  return {
    client,
    alias,
    refresh,
    async count() {
      await refresh();
      return (await client.count({ index: alias })).count;
    },
    async document(userId, id) {
      const found = await client.get<Record<string, unknown>>(
        { index: alias, id, routing: userId },
        { ignore: [404] },
      );
      return found.found ? (found._source ?? null) : null;
    },
    wipe: () => deleteTestIndices(client, alias),
  };
}
