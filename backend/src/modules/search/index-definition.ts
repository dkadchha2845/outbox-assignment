import { errors, type estypes } from '@elastic/elasticsearch';
import type { SearchClient } from './client.js';

/**
 * The search index for emails: its settings, its mapping, and how it is
 * created. See docs/ELASTICSEARCH.md, section 2.
 *
 * The index has a version in its name (`emails-v1`) and is only ever reached
 * through an alias (`emails`). A change to the mapping is then a new index, a
 * reindex from PostgreSQL, and a switch of the alias, with no downtime and no
 * code that knows which index is current.
 */

/** Raise this when the mapping changes in a way that needs a new index. */
export const INDEX_VERSION = 1;

/** The name of the index behind an alias. */
export const concreteIndexName = (alias: string, suffix: string = `v${INDEX_VERSION}`): string =>
  `${alias}-${suffix}`;

const date: estypes.MappingProperty = { type: 'date', format: 'strict_date_optional_time' };
/** Returned with a hit and never searched or sorted on. */
const storedOnly: estypes.MappingProperty = { type: 'keyword', index: false, doc_values: false };

export const indexSettings: estypes.IndicesIndexSettings = {
  // One node, so one shard and no replica. A real deployment would have replicas.
  number_of_shards: 1,
  number_of_replicas: 0,
  analysis: {
    normalizer: {
      lowercase: { type: 'custom', filter: ['lowercase'] },
    },
    tokenizer: {
      // john.smith+news@acme-mail.com → john, smith, news, acme, mail, com
      address_parts: {
        type: 'char_group',
        tokenize_on_chars: ['whitespace', '@', '.', '+', '-', '_'],
      },
    },
    filter: {
      // smith → sm, smi, smit, smith
      address_prefixes: { type: 'edge_ngram', min_gram: 2, max_gram: 20 },
    },
    analyzer: {
      address_parts: { type: 'custom', tokenizer: 'address_parts', filter: ['lowercase'] },
      address_prefixes: {
        type: 'custom',
        tokenizer: 'address_parts',
        filter: ['lowercase', 'address_prefixes'],
      },
    },
  },
};

export const indexMappings: estypes.MappingTypeMapping = {
  // A document with a field that is not listed here is rejected, not quietly
  // given a guessed type. The mapping stays what was decided.
  dynamic: 'strict',
  // A user's documents are routed by the user's ID. Every read and write must
  // say whose document it is.
  _routing: { required: true },
  properties: {
    id: { type: 'keyword' },
    userId: { type: 'keyword' },
    campaignId: { type: 'keyword' },
    senderId: { type: 'keyword' },
    senderEmail: { type: 'keyword', normalizer: 'lowercase' },
    senderName: storedOnly,
    recipient: {
      // The whole address, for an exact match.
      type: 'keyword',
      normalizer: 'lowercase',
      fields: {
        // Its parts, so that `acme` or `smith` finds john.smith@acme.com.
        parts: { type: 'text', analyzer: 'address_parts' },
        // The beginnings of its parts, for results while typing. The search
        // text is not cut into prefixes: `smi` should find `smith`, not
        // everything that starts with `sm`.
        prefix: {
          type: 'text',
          analyzer: 'address_prefixes',
          search_analyzer: 'address_parts',
        },
      },
    },
    subject: {
      type: 'text',
      fields: { keyword: { type: 'keyword', ignore_above: 256 } },
    },
    // Plain text made on the server from the cleaned HTML. HTML is never indexed.
    bodyText: { type: 'text' },
    status: { type: 'keyword' },
    scheduledAt: date,
    deferredUntil: date,
    sentAt: date,
    failedAt: date,
    createdAt: date,
    updatedAt: date,
    messageId: { type: 'keyword' },
    failureReason: { type: 'text' },
  },
};

const isAlreadyThere = (error: unknown): boolean =>
  error instanceof errors.ResponseError &&
  (error.meta.body as { error?: { type?: string } } | undefined)?.error?.type ===
    'resource_already_exists_exception';

/**
 * Makes sure the index exists and the alias points at it. Safe to call any
 * number of times, from any number of processes at once.
 *
 * @returns Whether this call created the index.
 * @throws If Elasticsearch cannot be reached, or if something that is not an
 *   alias already has the alias's name.
 */
export async function ensureIndex(client: SearchClient, alias: string): Promise<boolean> {
  if (await client.indices.existsAlias({ name: alias })) return false;

  const index = concreteIndexName(alias);
  try {
    await client.indices.create({
      index,
      settings: indexSettings,
      mappings: indexMappings,
      aliases: { [alias]: { is_write_index: true } },
    });
    return true;
  } catch (error) {
    if (!isAlreadyThere(error)) throw error;
    // Another process created it between the check and the create, or the
    // index is there without its alias. Either way, the alias is put in place.
    await client.indices.putAlias({ index, name: alias, is_write_index: true });
    return false;
  }
}

/**
 * Creates a new, empty index with the current mapping under a name of its own,
 * without touching the alias. Used by the reindex, which fills it and then
 * moves the alias over.
 */
export async function createIndex(client: SearchClient, index: string): Promise<void> {
  await client.indices.create({ index, settings: indexSettings, mappings: indexMappings });
}
