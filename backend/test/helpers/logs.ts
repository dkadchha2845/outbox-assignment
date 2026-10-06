import { Writable } from 'node:stream';
import { createLogger, type AppLogger } from '../../src/lib/logger.js';
import type { LogEvent } from '../../src/lib/log-events.js';

export interface LogLine {
  level: string;
  event?: LogEvent;
  [key: string]: unknown;
}

export interface LogCapture {
  logger: AppLogger;
  /** Every line written so far, parsed. */
  lines: () => LogLine[];
  /** Lines with the given event. */
  byEvent: (event: LogEvent) => LogLine[];
  /** Everything written so far, exactly as it would appear in a log file. */
  raw: () => string;
  clear: () => void;
}

/**
 * A real logger, with the production serializers and redaction, that writes to
 * memory instead of stdout so a test can read back what was logged.
 */
export function captureLogs(level: 'debug' | 'info' = 'debug'): LogCapture {
  let buffer = '';
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      buffer += chunk.toString('utf8');
      callback();
    },
  });

  const logger = createLogger({ service: 'test', level, pretty: false, destination });
  const lines = (): LogLine[] =>
    buffer
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as LogLine);

  return {
    logger,
    lines,
    byEvent: (event) => lines().filter((line) => line.event === event),
    raw: () => buffer,
    clear: () => {
      buffer = '';
    },
  };
}
