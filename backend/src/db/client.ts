import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export type Database = PrismaClient;

export interface DatabaseOptions {
  /** PostgreSQL connection string. */
  url: string;
  /** Maximum connections in this process's pool. */
  poolSize?: number;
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
  return new PrismaClient({ adapter });
}
