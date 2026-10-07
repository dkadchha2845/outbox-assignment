import type { AppLogger } from '../../lib/logger.js';
import type { EmailRepository } from '../emails/email.repository.js';
import type { SearchClient } from './client.js';
import { concreteIndexName, createIndex, INDEX_VERSION } from './index-definition.js';
import { createSearchIndexer, INDEX_PAGE_SIZE } from './indexer.js';

/**
 * Rebuilds the search index from PostgreSQL. See docs/ELASTICSEARCH.md,
 * section 5. Run with `npm run search:reindex -w backend`.
 *
 * It never changes the index that is in use. It fills a new one, and when the
 * new one is complete, moves the alias to it in a single step, so a search
 * made at any moment sees either the old index or the new one, whole. Then it
 * removes the old one.
 *
 * It is safe while the application is running. Emails that change during the
 * run are written, by the index worker, to the old index, which is about to be
 * dropped; so after the switch, every email changed since the run began is
 * read and written again. Versions make that harmless where it was not needed.
 *
 * It is the remedy for everything that can leave the index wrong: Elasticsearch
 * emptied, index jobs that gave up after an hour, a mapping change.
 */
export interface ReindexResult {
  /** The index the alias now points at. */
  index: string;
  /** Emails written to the new index. */
  indexed: number;
  /** Emails written again after the switch because they changed during the run. */
  caughtUp: number;
  /** Indices removed after the switch. */
  removed: string[];
}

/** How far back the catch-up reaches before the start, for a clock that differs from the database's. */
const CATCH_UP_MARGIN_MS = 60_000;

export async function reindex(deps: {
  client: SearchClient;
  alias: string;
  emails: Pick<
    EmailRepository,
    'pageAllForIndexing' | 'findForIndexing' | 'pageCampaignForIndexing'
  >;
  logger: AppLogger;
  pageSize?: number;
  now?: () => Date;
  /** Called after each page has been written. For tests, to change a row mid-run. */
  onPage?: (pageNumber: number) => Promise<void>;
}): Promise<ReindexResult> {
  const { client, alias, emails } = deps;
  const pageSize = deps.pageSize ?? INDEX_PAGE_SIZE;
  const startedAt = (deps.now ?? (() => new Date()))();
  const indexer = createSearchIndexer({ client, alias, emails, pageSize });

  // A name of its own, so that a run can never write into an index in use.
  const index = concreteIndexName(
    alias,
    `v${INDEX_VERSION}-${startedAt.toISOString().replace(/[-:.]/g, '').toLowerCase()}`,
  );
  await createIndex(client, index);

  // --- 1. Fill the new index ----------------------------------------------------
  let indexed = 0;
  try {
    let afterId: string | undefined;
    for (let pageNumber = 1; ; pageNumber += 1) {
      const rows = await emails.pageAllForIndexing({ afterId, limit: pageSize });
      if (rows.length === 0) break;
      const written = await indexer.writeTo(index, rows);
      indexed += written.indexed;
      afterId = rows.at(-1)?.id;
      await deps.onPage?.(pageNumber);
      if (rows.length < pageSize) break;
    }
    await client.indices.refresh({ index });
  } catch (error) {
    // Nothing has been switched: the index in use is as it was. The half-filled
    // one is of no use to anyone and is removed, if Elasticsearch will let us.
    await client.indices.delete({ index }, { ignore: [404] }).catch(() => undefined);
    throw error;
  }

  // --- 2. Switch ------------------------------------------------------------------
  // What has the alias now, and whether something that is not an alias has
  // taken its name (an index Elasticsearch made up for a write that came
  // before the real one existed).
  const isAlias = await client.indices.existsAlias({ name: alias });
  const previous = isAlias ? Object.keys(await client.indices.getAlias({ name: alias })) : [];
  const squatter = !isAlias && (await client.indices.exists({ index: alias }));

  // One request, applied as a whole: there is no moment with no index behind
  // the alias, and none with two.
  await client.indices.updateAliases({
    actions: [
      ...(squatter ? [{ remove_index: { index: alias } }] : []),
      ...previous.map((old) => ({ remove: { index: old, alias } })),
      { add: { index, alias, is_write_index: true } },
    ],
  });

  // --- 3. Catch up ----------------------------------------------------------------
  // Through the alias now, like any other write.
  let caughtUp = 0;
  const changedSince = new Date(startedAt.getTime() - CATCH_UP_MARGIN_MS);
  let afterChanged: string | undefined;
  for (;;) {
    const rows = await emails.pageAllForIndexing({
      afterId: afterChanged,
      changedSince,
      limit: pageSize,
    });
    if (rows.length === 0) break;
    const written = await indexer.indexEmails(rows.map((row) => row.id));
    caughtUp += written.indexed;
    afterChanged = rows.at(-1)?.id;
    if (rows.length < pageSize) break;
  }

  // --- 4. Remove what was replaced ----------------------------------------------------
  const removed = previous.filter((old) => old !== index);
  if (removed.length > 0) await client.indices.delete({ index: removed });
  if (squatter) removed.push(alias);

  deps.logger.info({ event: 'ELASTICSEARCH_REINDEXED', index, indexed, caughtUp, removed });
  return { index, indexed, caughtUp, removed };
}
