import type { Config } from '../../config/index.js';
import { createStreamTransport } from './stream.transport.js';
import type { MailTransport } from './transport.js';

/** The mail transport the configuration asks for. */
export function createMailTransport(config: Config): MailTransport {
  switch (config.mail.transport) {
    case 'stream':
      return createStreamTransport();
    case 'smtp':
      // Sending through Ethereal SMTP is built in Phase 7 (Task 7.2).
      throw new Error(
        'The SMTP mail transport is not built yet (Task 7.2). ' +
          'Until then, run the worker with MAIL_TRANSPORT=stream.',
      );
  }
}
