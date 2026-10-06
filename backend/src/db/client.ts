import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export type Database = PrismaClient;

export interface DatabaseOptions {
  /** PostgreSQL connection string. */
  url: string;
  /** Maximum connections in this process's pool. */
  poolSize?: number;
  /**
   * Called once per SQL statement, for debugging and performance work. It
   * receives the statement text with placeholders, never the parameter values,
   * which can be recipients' addresses or message bodies.
   */
  onQuery?: (query: { sql: string; durationMs: number }) => void;
}

const DEFAULT_POOL_SIZE = 10;

/**
 * Builds a Prisma client on top of a `pg` connection pool.
 *
 * This is a factory, not a module-level singleton, so that the API process, the
 * worker process, and the tests each create exactly one client from their own
 * configuration and close it on shutdown.
 */
export function createDatabase(options: DatabaseOptions): Database {
  const adapter = new PrismaPg({
    connectionString: options.url,
    max: options.poolSize ?? DEFAULT_POOL_SIZE,
  });

  const { onQuery } = options;
  if (!onQuery) return new PrismaClient({ adapter });

  const client = new PrismaClient({ adapter, log: [{ emit: 'event', level: 'query' }] });
  client.$on('query', (event) => {
    onQuery({ sql: event.query, durationMs: event.duration });
  });
  return client;
}
