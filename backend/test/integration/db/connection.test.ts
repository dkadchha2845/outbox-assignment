import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../../src/db/client.js';
import { testDatabaseUrl } from '../../helpers/env.js';

describe('database connection', () => {
  const db = createDatabase({ url: testDatabaseUrl() });

  afterAll(async () => {
    await db.$disconnect();
  });

  it('connects and runs a query', async () => {
    const rows = await db.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`;

    expect(rows).toEqual([{ ok: 1 }]);
  });

  it('is connected to the test database, not the development one', async () => {
    const rows = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;

    expect(rows[0]?.name).toMatch(/_test$/);
  });
});
