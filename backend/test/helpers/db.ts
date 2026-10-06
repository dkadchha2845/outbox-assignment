import { afterAll, beforeEach } from 'vitest';
import { createDatabase, type Database } from '../../src/db/client.js';
import { testDatabaseUrl } from './env.js';

/** Deletes every row from every application table. */
export async function resetDatabase(db: Database): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;

  // Table names come from the PostgreSQL catalog, not from input.
  const list = tables.map((table) => `"${table.tablename}"`).join(', ');
  await db.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

/**
 * Gives a test file a client for the test database, empties the database before
 * each test, and closes the connection when the file is done.
 *
 * Call it once at the top of a `describe` block.
 */
export function useTestDatabase(): Database {
  const db = createDatabase({ url: testDatabaseUrl(), poolSize: 5 });

  beforeEach(async () => {
    await resetDatabase(db);
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  return db;
}
