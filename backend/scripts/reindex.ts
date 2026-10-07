/**
 * Rebuilds the search index from PostgreSQL:
 *
 *   npm run search:reindex -w backend
 *
 * Safe to run at any time, including while the API and workers are running.
 * What it does and why is in src/modules/search/reindex.ts.
 */
import { loadConfig } from '../src/config/index.js';
import { createDatabase } from '../src/db/client.js';
import { createLogger } from '../src/lib/logger.js';
import { createEmailRepository } from '../src/modules/emails/email.repository.js';
import { createSearchClient, describeSearchError } from '../src/modules/search/client.js';
import { reindex } from '../src/modules/search/reindex.js';

const config = loadConfig();
const logger = createLogger({ service: 'reindex', level: 'info', pretty: config.log.pretty });
const db = createDatabase(config.database);
// A whole page of long emails is one request; allow it more time than a search gets.
const client = createSearchClient(config.elasticsearch, { requestTimeoutMs: 60_000 });

try {
  await reindex({
    client,
    alias: config.elasticsearch.index,
    emails: createEmailRepository(db),
    logger,
  });
} catch (error) {
  // Described, not printed: the client's errors carry documents.
  logger.error({ event: 'ELASTICSEARCH_INDEX_FAILED', ...describeSearchError(error) });
  process.exitCode = 1;
} finally {
  await client.close();
  await db.$disconnect();
  logger.flush();
}
