import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootEnvFile = fileURLToPath(new URL('../../../.env', import.meta.url));

let loaded = false;

function loadRootEnv(): void {
  if (loaded) return;
  if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);
  loaded = true;
}

/**
 * Returns the connection string of the database the test suites may use.
 *
 * Tests truncate every table. To make it impossible to point them at real data
 * by mistake, the database name must end in `_test`.
 */
export function testDatabaseUrl(): string {
  loadRootEnv();

  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error('TEST_DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  }

  const databaseName = new URL(url).pathname.replace(/^\//, '');
  if (!databaseName.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests against database "${databaseName}": the name must end in "_test".`,
    );
  }

  return url;
}
