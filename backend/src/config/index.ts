import { EnvValidationError, readProcessEnv, type Env } from './env.js';

/**
 * The application's configuration: validated environment variables arranged by
 * concern, plus values derived from them. Built once at startup and frozen.
 *
 * Integrations that need credentials (Google, Slack, the queue dashboard) are
 * `null` when not configured, so the type system forces every caller to handle
 * "not configured" explicitly.
 */
export interface Config {
  env: Env['NODE_ENV'];
  isProduction: boolean;
  isTest: boolean;

  http: {
    port: number;
    /** Scheme, host, and port of the dashboard, with no trailing slash. */
    frontendOrigin: string;
    jsonBodyLimit: string;
    /** How many proxy hops to trust when reading the client IP. */
    trustProxy: number;
  };

  log: {
    level: Env['LOG_LEVEL'];
    /** Human-readable output for a developer's terminal; JSON everywhere else. */
    pretty: boolean;
  };

  database: { url: string; poolSize: number };
  redis: { url: string };
  elasticsearch: { url: string; index: string; apiKey: string | null };

  session: {
    secret: string;
    cookieName: string;
    ttlMs: number;
    /** Cookies are sent over HTTPS only. Always true in production. */
    cookieSecure: boolean;
  };

  /** AES-256-GCM key for secrets stored in the database. */
  encryptionKey: Buffer;

  google: { clientId: string; clientSecret: string; callbackUrl: string } | null;
  slack: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    apiBaseUrl: string;
  } | null;

  mail: {
    transport: Env['MAIL_TRANSPORT'];
    /** The longest one SMTP conversation may take. */
    sendTimeoutMs: number;
    ethereal: {
      host: string;
      port: number;
      /** Mailbox for a user's first sender. Without it, one is provisioned on demand. */
      defaultAccount: { user: string; pass: string } | null;
    };
  };

  worker: {
    concurrency: number;
    emailJobAttempts: number;
    /** How long a job's worker may be silent before the job is given to another. */
    lockDurationMs: number;
    /**
     * How long after an email was claimed for sending the claim counts as
     * abandoned. Longer than any live attempt can hold one. See `CLAIM_GRACE_MS`.
     */
    claimStaleAfterMs: number;
  };

  /** System-wide bounds on sending. Senders and campaigns can only be stricter. */
  sending: {
    windowMs: number;
    maxPerWindow: number;
    minDelayMs: number;
  };

  limits: {
    maxRecipientsPerCampaign: number;
    maxUploadBytes: number;
  };

  /** Request rate limits for the HTTP API, per window. Unrelated to email sending. */
  apiRateLimit: {
    windowMs: number;
    general: number;
    auth: number;
    schedule: number;
  };

  bullBoard: { user: string; password: string } | null;
  e2eAuthBypassSecret: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * An attempt holds its claim on an email for the SMTP conversation, which is
 * bounded by SMTP_SEND_TIMEOUT_MS, and then for as long as it takes to record
 * the result, including a few retries of that write. This allows for the
 * second part, and for clocks on different machines not agreeing exactly.
 */
export const CLAIM_GRACE_MS = 10_000;

export function buildConfig(env: Env): Config {
  const isProduction = env.NODE_ENV === 'production';
  const frontendOrigin = new URL(env.FRONTEND_URL).origin;

  const config: Config = {
    env: env.NODE_ENV,
    isProduction,
    isTest: env.NODE_ENV === 'test',

    http: {
      port: env.PORT,
      frontendOrigin,
      // A campaign body is at most 100 KB and 10,000 addresses are about 300 KB.
      jsonBodyLimit: '2mb',
      trustProxy: env.TRUST_PROXY,
    },

    log: {
      level: env.LOG_LEVEL,
      pretty: env.NODE_ENV === 'development',
    },

    database: { url: env.DATABASE_URL, poolSize: env.DATABASE_POOL_SIZE },
    redis: { url: env.REDIS_URL },
    elasticsearch: {
      url: env.ELASTICSEARCH_URL,
      index: env.ELASTICSEARCH_INDEX,
      apiKey: env.ELASTICSEARCH_API_KEY ?? null,
    },

    session: {
      secret: env.SESSION_SECRET,
      cookieName: 'rib.sid',
      ttlMs: 7 * DAY_MS,
      cookieSecure: isProduction || frontendOrigin.startsWith('https://'),
    },

    encryptionKey: Buffer.from(env.ENCRYPTION_KEY, 'base64'),

    google:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
            callbackUrl: env.GOOGLE_CALLBACK_URL,
          }
        : null,

    slack:
      env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_REDIRECT_URI
        ? {
            clientId: env.SLACK_CLIENT_ID,
            clientSecret: env.SLACK_CLIENT_SECRET,
            redirectUri: env.SLACK_REDIRECT_URI,
            apiBaseUrl: env.SLACK_API_BASE_URL.replace(/\/+$/, ''),
          }
        : null,

    mail: {
      transport: env.MAIL_TRANSPORT,
      sendTimeoutMs: env.SMTP_SEND_TIMEOUT_MS,
      ethereal: {
        host: env.ETHEREAL_HOST,
        port: env.ETHEREAL_PORT,
        defaultAccount:
          env.ETHEREAL_USER && env.ETHEREAL_PASS
            ? { user: env.ETHEREAL_USER, pass: env.ETHEREAL_PASS }
            : null,
      },
    },

    worker: {
      concurrency: env.WORKER_CONCURRENCY,
      emailJobAttempts: env.EMAIL_JOB_ATTEMPTS,
      lockDurationMs: env.WORKER_LOCK_DURATION_MS,
      claimStaleAfterMs: env.SMTP_SEND_TIMEOUT_MS + CLAIM_GRACE_MS,
    },

    sending: {
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      maxPerWindow: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
      minDelayMs: env.MIN_SEND_DELAY_MS,
    },

    limits: {
      maxRecipientsPerCampaign: env.MAX_RECIPIENTS_PER_CAMPAIGN,
      maxUploadBytes: env.MAX_UPLOAD_BYTES,
    },

    apiRateLimit: {
      windowMs: 60_000,
      general: 300,
      auth: 20,
      schedule: 10,
    },

    bullBoard:
      env.BULL_BOARD_USER && env.BULL_BOARD_PASSWORD
        ? { user: env.BULL_BOARD_USER, password: env.BULL_BOARD_PASSWORD }
        : null,

    e2eAuthBypassSecret: env.E2E_AUTH_BYPASS_SECRET ?? null,
  };

  return deepFreeze(config);
}

/** Reads, validates, and freezes the configuration of the running process. */
export function loadConfig(): Config {
  return buildConfig(readProcessEnv());
}

/**
 * What is wrong with a configuration for the API in particular. These are not
 * rules of the schema because the worker reads the same environment and has
 * no HTTP side: a worker with no `TRUST_PROXY` is a correct worker.
 *
 * Each of these is a deployment that starts, answers its health check, and
 * can never sign anyone in, which is worse than one that does not start.
 */
export function apiConfigProblems(config: Config): string[] {
  const problems: string[] = [];

  // This server speaks plain HTTP, so a dashboard on https means a proxy in
  // front of it ends the TLS. The session cookie is then `Secure`, and is
  // only ever sent when that proxy is trusted to say the request was https.
  // Without this the login redirects to Google, comes back, and finds no
  // session: every attempt ends in `oauth_state_mismatch`.
  if (config.session.cookieSecure && config.http.trustProxy === 0) {
    problems.push(
      'TRUST_PROXY: must be at least 1 when FRONTEND_URL is https; ' +
        'without it the session cookie is never set and nobody can log in',
    );
  }

  // The default is the development address. Google would refuse it, on its
  // own error page, after the user has already chosen an account.
  if (config.isProduction && config.google && !config.google.callbackUrl.startsWith('https://')) {
    problems.push('GOOGLE_CALLBACK_URL: must be set to an https URL in production');
  }

  return problems;
}

/** Reads the configuration for the API, which has rules of its own. */
export function loadApiConfig(): Config {
  const config = loadConfig();
  const problems = apiConfigProblems(config);
  if (problems.length > 0) throw new EnvValidationError(problems);
  return config;
}

/**
 * A summary that is safe to log at startup: what is configured and how, with no
 * secret and no credential-bearing URL in it.
 */
export function describeConfig(config: Config): Record<string, unknown> {
  return {
    env: config.env,
    port: config.http.port,
    frontendOrigin: config.http.frontendOrigin,
    logLevel: config.log.level,
    databaseHost: hostOf(config.database.url),
    redisHost: hostOf(config.redis.url),
    elasticsearchHost: hostOf(config.elasticsearch.url),
    mailTransport: config.mail.transport,
    googleLogin: config.google ? 'configured' : 'not configured',
    slack: config.slack ? 'configured' : 'not configured',
    bullBoard: config.bullBoard ? 'configured' : 'not configured',
    workerConcurrency: config.worker.concurrency,
    sending: config.sending,
  };
}

function hostOf(connectionUrl: string): string {
  return new URL(connectionUrl).host;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
