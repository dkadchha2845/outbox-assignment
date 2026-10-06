import { composeMessage } from './message.js';
import type { MailTransport, OutgoingMessage, SendResult } from './transport.js';

/**
 * A transport that builds each message exactly as it would be sent, with real
 * headers and MIME structure, and then does not transmit it. The message is
 * built by the same function the SMTP transport uses (`composeMessage`), which
 * is Nodemailer's own message builder, not a hand-written stand-in.
 *
 * It exists for tests and for load runs: the brief says thousands of Ethereal
 * sends are not required, and with this the whole pipeline (queue, worker,
 * rate limiter, database) can be driven hard without a network.
 *
 * Selected with MAIL_TRANSPORT=stream. The environment validation refuses that
 * setting in production, where it would silently send nothing.
 */
export function createStreamTransport(
  options: {
    /** Receives every message built, as raw RFC 5322 text. For tests and load reports. */
    onMessage?: (raw: string, message: OutgoingMessage) => void;
  } = {},
): MailTransport {
  return {
    async send(_sender, message): Promise<SendResult> {
      const composed = await composeMessage(message);

      options.onMessage?.(composed.raw.toString('utf8'), message);

      return {
        messageId: composed.messageId,
        response: 'stream transport: message built, not transmitted',
        previewUrl: null,
      };
    },

    close: () => Promise.resolve(),
  };
}
