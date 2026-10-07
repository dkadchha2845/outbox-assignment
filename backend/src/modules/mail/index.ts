import type { Config } from '../../config/index.js';
import { createSmtpTransport } from './smtp.transport.js';
import { createStreamTransport } from './stream.transport.js';
import type { MailSender, MailTransport } from './transport.js';

export interface MailTransportDependencies {
  /** Decrypts a sender's stored SMTP password. Used by the SMTP transport only. */
  readSmtpPassword: (sender: MailSender) => string;
}

/** The mail transport the configuration asks for (MAIL_TRANSPORT). */
export function createMailTransport(
  config: Config,
  deps: MailTransportDependencies,
): MailTransport {
  switch (config.mail.transport) {
    case 'stream':
      return createStreamTransport();
    case 'smtp':
      return createSmtpTransport({
        readPassword: deps.readSmtpPassword,
        timeouts: { totalMs: config.mail.sendTimeoutMs },
      });
  }
}
