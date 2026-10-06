import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testDatabaseUrl } from './env.js';

const backendRoot = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Runs once before the integration suites: brings the test database up to the
 * latest migration, exactly as a deployment would (`prisma migrate deploy`).
 * A migration that fails to apply fails the whole run.
 */
export default function setup(): void {
  const url = testDatabaseUrl();

  try {
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      cwd: backendRoot,
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });
  } catch (error) {
    const output =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : String(error);
    throw new Error(`Could not migrate the test database.\n${output}`, { cause: error });
  }
}
