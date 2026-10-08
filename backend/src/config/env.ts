import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * The environment variables the backend understands, with their types, bounds,
 * and defaults. This is the only module allowed to read `process.env`; the rest
 * of the code receives a typed `Config` (see ./index.ts).
 *
 * Every variable here is documented in the root `.env.example`, and a test
 * fails if the two lists drift apart.
 */

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const url = (protocol: RegExp) => z.url({ protocol });

/** Per-variable rules. Rules that involve several variables are in `envSchema` below. */
export const envVariables = z.object({
  // --- Process ---------------------------------------------------------------
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: integer(1, 65_535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * Number of reverse proxies in front of the API. Each one appends the address
   * it received the request from; this many are trusted when working out the
   * client's IP for request rate limits. 0 means clients connect directly.
   */
  TRUST_PROXY: integer(0, 10).default(0),
  /** Origin of the dashboard. CORS and the CSRF origin check allow only this. */
  FRONTEND_URL: url(/^https?$/).default('http://localhost:5173'),

  // --- Stores ----------------------------------------------------------------
  DATABASE_URL: url(/^postgres(ql)?$/),
  DATABASE_POOL_SIZE: integer(1, 100).default(10),
  REDIS_URL: url(/^rediss?$/),
  ELASTICSEARCH_URL: url(/^https?$/).default('http://localhost:9200'),
  ELASTICSEARCH_INDEX: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'must be lowercase letters, digits, "-" or "_"')
    .default('emails'),
  ELASTICSEARCH_API_KEY: z.string().optional(),

  // --- Sessions and encryption -------------------------------------------------
  SESSION_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Base64 of exactly 32 random bytes: the AES-256-GCM key for stored secrets. */
  ENCRYPTION_KEY: z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, 'must be base64 of 32 bytes'),

  // --- Google OAuth ------------------------------------------------------------
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CALLBACK_URL: url(/^https?$/).default('http://localhost:4000/auth/google/callback'),

  // --- Slack OAuth -------------------------------------------------------------
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_REDIRECT_URI: url(/^https?$/).optional(),
  /** Overridden only by tests, to point the Slack client at a local stub. */
  SLACK_API_BASE_URL: url(/^https?$/).default('https://slack.com'),

  // --- Mail --------------------------------------------------------------------
  /** `stream` builds messages without a network connection; for tests and load runs. */
  MAIL_TRANSPORT: z.enum(['smtp', 'stream']).default('smtp'),
  ETHEREAL_HOST: z.string().default('smtp.ethereal.email'),
  ETHEREAL_PORT: integer(1, 65_535).default(465),
  /** An Ethereal username is the mailbox's address. */
  ETHEREAL_USER: z.email().optional(),
  ETHEREAL_PASS: z.string().optional(),
  /** The longest one SMTP conversation may take, start to finish. */
  SMTP_SEND_TIMEOUT_MS: integer(1000, 600_000).default(60_000),

  // --- Worker and throttling ---------------------------------------------------
  WORKER_CONCURRENCY: integer(1, 100).default(5),
  EMAIL_JOB_ATTEMPTS: integer(1, 10).default(4),
  /**
   * How long a worker may go without renewing its hold on a job before the job
   * is given to another worker. Renewal is automatic while the process lives,
   * so this is how quickly the death of a worker is noticed.
   */
  WORKER_LOCK_DURATION_MS: integer(1000, 600_000).default(30_000),
  /** Floor for the gap between two sends from one sender. */
  MIN_SEND_DELAY_MS: integer(0, 3_600_000).default(2000),
  /** Ceiling for sends from one sender in one window. */
  MAX_EMAILS_PER_HOUR_PER_SENDER: integer(1, 100_000).default(200),
  /** Length of a rate-limit window. One hour, except in tests and demos. */
  RATE_LIMIT_WINDOW_MS: integer(1000, 86_400_000).default(3_600_000),

  // --- Request limits ----------------------------------------------------------
  MAX_RECIPIENTS_PER_CAMPAIGN: integer(1, 100_000).default(10_000),
  MAX_UPLOAD_BYTES: integer(1024, 10_485_760).default(1_048_576),

  // --- Queue dashboard ---------------------------------------------------------
  BULL_BOARD_USER: z.string().optional(),
  BULL_BOARD_PASSWORD: z.string().optional(),

  // --- Tests only --------------------------------------------------------------
  /** Enables a login route for browser tests. Refused outside NODE_ENV=test. */
  E2E_AUTH_BYPASS_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
});

/** Variables that are only meaningful as a group: all set, or none. */
const GROUPS: (keyof z.infer<typeof envVariables>)[][] = [
  ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET', 'SLACK_REDIRECT_URI'],
  ['ETHEREAL_USER', 'ETHEREAL_PASS'],
  ['BULL_BOARD_USER', 'BULL_BOARD_PASSWORD'],
];

export const envSchema = envVariables.superRefine((env, ctx) => {
  const reject = (variable: keyof typeof env, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [variable], message });
  };

  for (const group of GROUPS) {
    const missing = group.filter((name) => env[name] === undefined);
    if (missing.length > 0 && missing.length < group.length) {
      for (const name of missing) {
        reject(name, `is required when ${group.filter((n) => n !== name).join(' or ')} is set`);
      }
    }
  }

  // The per-variable rule has already reported a FRONTEND_URL that is not an
  // http(s) URL. The rules below only apply to one that is.
  const frontend = parseHttpUrl(env.FRONTEND_URL);
  if (frontend && (frontend.pathname !== '/' || frontend.search !== '' || frontend.hash !== '')) {
    reject('FRONTEND_URL', 'must be an origin only, with no path, query, or fragment');
  }

  // A login route that bypasses Google must never exist outside the test suite.
  if (env.E2E_AUTH_BYPASS_SECRET !== undefined && env.NODE_ENV !== 'test') {
    reject('E2E_AUTH_BYPASS_SECRET', 'is only allowed when NODE_ENV is "test"');
  }

  if (env.NODE_ENV === 'production') {
    if (env.MAIL_TRANSPORT !== 'smtp') {
      reject('MAIL_TRANSPORT', 'must be "smtp" in production; "stream" sends nothing');
    }
    if (env.GOOGLE_CLIENT_ID === undefined) {
      reject('GOOGLE_CLIENT_ID', 'is required in production; without it nobody can log in');
    }
    if (frontend && frontend.protocol !== 'https:') {
      reject('FRONTEND_URL', 'must use https in production');
    }
    if (env.SLACK_API_BASE_URL !== 'https://slack.com') {
      reject('SLACK_API_BASE_URL', 'must not be overridden in production');
    }
    if (env.BULL_BOARD_PASSWORD !== undefined && env.BULL_BOARD_PASSWORD.length < 12) {
      reject('BULL_BOARD_PASSWORD', 'must be at least 12 characters in production');
    }
  }
});

export type Env = z.infer<typeof envSchema>;

function parseHttpUrl(value: string): URL | null {
  if (!URL.canParse(value)) return null;
  const parsed = new URL(value);
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
}

/** Thrown when the environment is unusable. The message names variables, never values. */
export class EnvValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Validates a set of environment variables. A variable set to an empty string
 * (`FOO=` in a .env file) is treated as not set.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );

  const result = envSchema.safeParse(present);
  if (!result.success) {
    throw new EnvValidationError(result.error.issues.map(describeIssue));
  }
  return result.data;
}

/** One line per problem: the variable and what is wrong with it. Never its value. */
function describeIssue(issue: z.core.$ZodIssue): string {
  const variable = issue.path.join('.') || 'environment';
  const missing = issue.code === 'invalid_type' && issue.message.includes('received undefined');
  return `${variable}: ${missing ? 'is required' : issue.message}`;
}

/**
 * Reads the real environment. In development the repository's root `.env` is
 * loaded first; variables already set in the process take precedence over it.
 */
export function readProcessEnv(): Env {
  const rootEnvFile = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

  return parseEnv(process.env);
}
