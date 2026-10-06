import { pino, type DestinationStream, type LoggerOptions } from 'pino';
import type { Config } from '../config/index.js';
import type { LogFields } from './log-events.js';

/**
 * Structured logging. Every line is one JSON object with a timestamp, a level,
 * the service name, and an `event` from the fixed vocabulary in log-events.ts.
 */
export interface AppLogger {
  debug(fields: LogFields, message?: string): void;
  info(fields: LogFields, message?: string): void;
  warn(fields: LogFields, message?: string): void;
  error(fields: LogFields, message?: string): void;
  fatal(fields: LogFields, message?: string): void;
  /** A logger that adds these fields to every line, for example a request ID. */
  child(bindings: Record<string, unknown>): AppLogger;
  isLevelEnabled(level: string): boolean;
  /** Writes out anything buffered. Call before exiting the process. */
  flush(): void;
}

/**
 * Field names whose values must never be written to a log, wherever they
 * appear in the first three levels of a logged object.
 *
 * This is a safety net, not the mechanism. The rule is that secrets are not
 * passed to the logger in the first place; redaction catches the mistake when
 * someone logs a whole request, config, or database row.
 */
const SECRET_FIELDS = [
  'password',
  'pass',
  'secret',
  'token',
  'apiKey',
  'authorization',
  'cookie',
  'set-cookie',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'idToken',
  'id_token',
  'clientSecret',
  'client_secret',
  'codeVerifier',
  'code_verifier',
  'sessionSecret',
  'encryptionKey',
  'webhookUrl',
  'webhook_url',
  'smtpPass',
  'smtpPassEncrypted',
  'webhookUrlEncrypted',
  'accessTokenEncrypted',
];

const REDACTED = '[REDACTED]';

export const REDACT_PATHS: string[] = SECRET_FIELDS.flatMap((field) => {
  const key = /^[A-Za-z_$][\w$]*$/.test(field) ? field : `["${field}"]`;
  const nested = key.startsWith('[') ? key : `.${key}`;
  return [key, `*${nested}`, `*.*${nested}`];
});

export interface LoggerOptionsInput {
  /** Which process is logging: `api` or `worker`. */
  service: string;
  level: Config['log']['level'];
  /** Human-readable output for a developer's terminal. */
  pretty: boolean;
  /** Where to write. Defaults to stdout. Tests pass an in-memory stream. */
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptionsInput): AppLogger {
  const settings: LoggerOptions = {
    level: options.level,
    base: { service: options.service },
    timestamp: pino.stdTimeFunctions.isoTime,
    // "level":"info" instead of pino's numeric default: readable without a lookup table.
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    serializers: { err: pino.stdSerializers.err },
  };

  if (options.destination) return pino(settings, options.destination);

  if (options.pretty) {
    return pino({
      ...settings,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'HH:MM:ss.l',
          // Lead each line with the event name, which is what a developer scans for.
          messageFormat: '{event} {msg}',
          ignore: 'pid,hostname,service,event',
        },
      },
    });
  }

  return pino(settings);
}
