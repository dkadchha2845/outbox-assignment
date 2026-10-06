import { createTransport } from 'nodemailer';
import type { MailTransport, OutgoingMessage, SendResult } from './transport.js';

/**
 * A transport that builds each message exactly as it would be sent, with real
 * headers and MIME structure, and then does not transmit it. It is Nodemailer's
 * own stream transport, not a hand-written stand-in.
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
  const transporter = createTransport({ streamTransport: true, buffer: true, newline: 'unix' });

  return {
    async send(_sender, message): Promise<SendResult> {
      const info = await transporter.sendMail({
        from: message.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        messageId: message.messageId,
      });

      // With `buffer: true` the built message is a Buffer.
      options.onMessage?.((info.message as Buffer).toString('utf8'), message);

      return {
        messageId: info.messageId,
        response: 'stream transport: message built, not transmitted',
        previewUrl: null,
      };
    },

    close: () => Promise.resolve(),
  };
}
