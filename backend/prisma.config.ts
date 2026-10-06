import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not read .env files on its own. The repository keeps a single
// .env at the root, shared with Docker Compose.
const rootEnvFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

const databaseUrl = process.env.DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  // `prisma generate` needs no database, so a missing URL is only an error for
  // the commands that connect (migrate, db seed), and Prisma reports it there.
  ...(databaseUrl ? { datasource: { url: databaseUrl } } : {}),
});
