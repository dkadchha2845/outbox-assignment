import {
  MailSendError,
  type MailSender,
  type MailTransport,
  type OutgoingMessage,
  type SendResult,
} from '../../src/modules/mail/transport.js';

export interface RecordedSend {
  sender: MailSender;
  message: OutgoingMessage;
  /** When the transport was handed the message. */
  at: number;
}

export interface RecordingTransport extends MailTransport {
  /** Every message handed to the transport, in order, including ones it then failed. */
  sends: RecordedSend[];
  /** Makes the next `count` sends fail with this error, then succeed again. */
  failNext: (error: Error, count?: number) => void;
  /** Makes every send take this long, to hold jobs "in progress". */
  setDelay: (ms: number) => void;
  /** The most sends that were ever in progress at the same moment. */
  peakConcurrency: () => number;
  closed: () => boolean;
}

/**
 * A mail transport for tests that need to see exactly what the worker tried to
 * send, or to make sending fail in a chosen way. Tests of sending itself use
 * the real stream or SMTP transports.
 */
export function recordingTransport(): RecordingTransport {
  const sends: RecordedSend[] = [];
  const failures: Error[] = [];
  let delayMs = 0;
  let inProgress = 0;
  let peak = 0;
  let isClosed = false;

  return {
    sends,
    failNext: (error, count = 1) => {
      for (let i = 0; i < count; i += 1) failures.push(error);
    },
    setDelay: (ms) => {
      delayMs = ms;
    },
    peakConcurrency: () => peak,
    closed: () => isClosed,

    async send(sender, message): Promise<SendResult> {
      sends.push({ sender, message, at: Date.now() });
      inProgress += 1;
      peak = Math.max(peak, inProgress);
      try {
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        const failure = failures.shift();
        if (failure) throw failure;
        return {
          messageId: message.messageId,
          response: '250 2.0.0 OK (recorded)',
          previewUrl: null,
        };
      } finally {
        inProgress -= 1;
      }
    },

    close: () => {
      isClosed = true;
      return Promise.resolve();
    },
  };
}

export const transient = (reply = '421 4.7.0 Try again later'): MailSendError =>
  new MailSendError('transient', reply);
export const permanent = (reply = '550 5.1.1 Mailbox does not exist'): MailSendError =>
  new MailSendError('permanent', reply);
export const ambiguous = (
  reply = 'Connection closed after the message was transmitted',
): MailSendError => new MailSendError('ambiguous', reply);
