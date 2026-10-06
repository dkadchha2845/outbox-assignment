import { Readable } from 'node:stream';
import { getTestMessageUrl } from 'nodemailer';
import SMTPConnection, { type SMTPConnectionOptions } from 'nodemailer/lib/smtp-connection';
import { composeMessage } from './message.js';
import {
  MailSendError,
  type MailSender,
  type MailTransport,
  type SendResult,
} from './transport.js';

/**
 * Sends mail over SMTP. The production transport (MAIL_TRANSPORT=smtp).
 *
 * One connection per email, driven step by step: connect, log in, send, quit.
 *
 * Why not Nodemailer's `createTransport()`, which would be less code (D-36):
 * it reports a dropped connection or a timeout in exactly the same way
 * wherever in the conversation it happened (`code: 'ECONNECTION'`,
 * `command: 'CONN'`), whether the server never greeted us or the whole message
 * had already been transmitted. This system retries a failed send only when
 * the server provably did not take the message, so it has to know which of
 * those it was. A test pins that Nodemailer behavior (smtp-transport.test.ts).
 *
 * Driving the connection directly, every failure says how far the conversation
 * had got, and nothing below this file ever decides to send again.
 */

/** How far the SMTP conversation had got when it failed. */
export type SmtpPhase =
  /** Opening the connection, the greeting, EHLO, and the TLS upgrade. */
  | 'connect'
  /** Authenticating. Nothing about the message has been said yet. */
  | 'login'
  /** MAIL FROM, RCPT TO, and the DATA command, up to the server's go-ahead. */
  | 'envelope'
  /** The message itself was handed to the socket. From here on the server may have it. */
  | 'body';

/**
 * A failed SMTP conversation, with what is needed to decide what it means:
 * where it failed and what, if anything, the server said.
 */
export class SmtpFailure extends Error {
  readonly phase: SmtpPhase;
  /** Nodemailer's code: ECONNECTION, ETIMEDOUT, EAUTH, EENVELOPE, and so on. */
  readonly code: string | undefined;
  /** The server's reply code, if the failure was a reply. */
  readonly responseCode: number | undefined;
  /** The server's reply text, if any. Never contains what we sent. */
  readonly response: string | undefined;

  constructor(phase: SmtpPhase, cause: unknown) {
    const details = (cause ?? {}) as { code?: unknown; responseCode?: unknown; response?: unknown };
    super(cause instanceof Error ? cause.message : 'SMTP conversation failed', { cause });
    this.name = 'SmtpFailure';
    this.phase = phase;
    this.code = typeof details.code === 'string' ? details.code : undefined;
    this.responseCode = typeof details.responseCode === 'number' ? details.responseCode : undefined;
    this.response = typeof details.response === 'string' ? details.response : undefined;
  }
}

export interface SmtpTimeouts {
  /** Resolving the server's name. */
  dnsMs: number;
  /** Establishing the TCP (and, on port 465, TLS) connection. */
  connectionMs: number;
  /** Waiting for the server's greeting once connected. */
  greetingMs: number;
  /** Silence on an open connection, in either direction. */
  socketMs: number;
  /** The whole conversation, however it is spending its time. */
  totalMs: number;
}

export const DEFAULT_SMTP_TIMEOUTS: SmtpTimeouts = {
  dnsMs: 10_000,
  connectionMs: 10_000,
  greetingMs: 10_000,
  socketMs: 20_000,
  totalMs: 60_000,
};

export interface SmtpTransportOptions {
  /**
   * Returns the sender's SMTP password. Called once per send, immediately
   * before logging in; the result is not kept.
   */
  readPassword: (sender: MailSender) => string;
  timeouts?: Partial<SmtpTimeouts>;
  /**
   * Refuse to log in over a connection that is not encrypted. On by default;
   * turned off only by tests that talk to a local server without TLS.
   */
  requireTls?: boolean;
}

/**
 * The options one connection is opened with. No credentials: those are passed
 * to the login step, so nothing that holds a password outlives the send.
 */
export function smtpConnectionOptions(
  sender: Pick<MailSender, 'smtpHost' | 'smtpPort' | 'smtpSecure'>,
  settings: { timeouts: SmtpTimeouts; requireTls: boolean },
): SMTPConnectionOptions {
  return {
    host: sender.smtpHost,
    port: sender.smtpPort,
    // true: TLS from the first byte (port 465). false: plain, then STARTTLS.
    secure: sender.smtpSecure,
    // Without this a server that does not offer STARTTLS, or an attacker who
    // strips the offer, would be sent the password and the mail in the clear.
    requireTLS: !sender.smtpSecure && settings.requireTls,
    tls: { minVersion: 'TLSv1.2' },
    dnsTimeout: settings.timeouts.dnsMs,
    connectionTimeout: settings.timeouts.connectionMs,
    greetingTimeout: settings.timeouts.greetingMs,
    socketTimeout: settings.timeouts.socketMs,
  };
}

type Done<T> = (error?: Error | null, value?: T) => void;

/** An Ethereal message URL as we are prepared to store and show it. */
const PREVIEW_URL = /^https:\/\/ethereal\.email\/message\/[A-Za-z0-9._~-]{1,200}$/;

/**
 * Where an accepted message can be read in Ethereal's web inbox. Ethereal ends
 * its acceptance reply with the message's ID there (`[STATUS=new MSGID=...]`),
 * and Nodemailer turns that into the URL.
 *
 * The ID is text a mail server sent us, and the URL ends up as a link in the
 * dashboard, so it is kept only if it is exactly an Ethereal message address.
 * Null for any other reply.
 */
export function previewUrlOf(response: string): string | null {
  const url = getTestMessageUrl({ response });
  return url && PREVIEW_URL.test(url) ? url : null;
}

export function createSmtpTransport(options: SmtpTransportOptions): MailTransport {
  const settings = {
    timeouts: { ...DEFAULT_SMTP_TIMEOUTS, ...options.timeouts },
    requireTls: options.requireTls ?? true,
  };
  /** Connections in use right now. Empty whenever no send is in progress. */
  const open = new Set<SMTPConnection>();

  return {
    async send(sender, message): Promise<SendResult> {
      let password: string;
      try {
        password = options.readPassword(sender);
      } catch (error) {
        // Nothing was sent and trying again cannot help: the stored value is
        // unreadable until someone fixes it.
        throw new MailSendError('permanent', "The sender's mailbox password could not be read.", {
          cause: error,
        });
      }

      const composed = await composeMessage(message);
      const connection = new SMTPConnection(smtpConnectionOptions(sender, settings));
      // A connection reports trouble as an 'error' event, which with no
      // listener would take the process down. Each step below listens while
      // it runs; this covers the gaps between and after them.
      connection.on('error', () => {});
      open.add(connection);

      let phase: SmtpPhase = 'connect';
      let exceededTotal = false;
      const deadline = setTimeout(() => {
        exceededTotal = true;
        connection.close();
      }, settings.timeouts.totalMs);

      /**
       * Runs one step of the conversation. A step ends through its callback,
       * or through the connection failing or closing underneath it. Whichever
       * comes first decides, and the phase is read at that moment, not later.
       */
      const step = <T>(run: (done: Done<T>) => void): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          let settled = false;
          const finish: Done<T> = (error, value) => {
            if (settled) return;
            settled = true;
            connection.off('error', onError);
            connection.off('end', onEnd);
            if (error) reject(new SmtpFailure(phase, error));
            else resolve(value as T);
          };
          const onError = (error: Error): void => finish(error);
          const onEnd = (): void =>
            finish(
              Object.assign(
                new Error(
                  exceededTotal
                    ? `The SMTP conversation took longer than ${settings.timeouts.totalMs} ms`
                    : 'Connection closed unexpectedly',
                ),
                { code: exceededTotal ? 'ETIMEDOUT' : 'ECONNECTION' },
              ),
            );
          connection.on('error', onError);
          connection.on('end', onEnd);
          run(finish);
        });

      try {
        await step<void>((done) => connection.connect(done));
        if (settings.requireTls && !connection.secure) {
          // `requireTLS` already enforces this. Checked again here because what
          // follows is the password.
          throw new SmtpFailure(
            'connect',
            Object.assign(new Error('The connection is not encrypted'), { code: 'ETLS' }),
          );
        }

        phase = 'login';
        await step<boolean>((done) =>
          connection.login({ user: sender.smtpUser, pass: password }, done),
        );

        phase = 'envelope';
        // The connection pulls from this stream only once the server has
        // answered the DATA command with its go-ahead. The first pull is
        // therefore the exact moment the message starts to leave, and the
        // moment after which a failure no longer means "not sent".
        const body = new Readable({
          read() {
            phase = 'body';
            this.push(composed.raw);
            this.push(null);
          },
        });
        const info = await step<{ response: string }>((done) =>
          connection.send({ from: composed.envelope.from, to: composed.envelope.to }, body, done),
        );

        // The server has the message. QUIT is a courtesy; if it fails the send
        // still succeeded.
        connection.quit();
        return {
          messageId: composed.messageId,
          response: info.response,
          previewUrl: previewUrlOf(info.response),
        };
      } catch (error) {
        connection.close();
        throw error;
      } finally {
        clearTimeout(deadline);
        open.delete(connection);
      }
    },

    close() {
      // The worker stops taking jobs and waits for the ones in progress before
      // it closes the transport, so this normally finds nothing.
      for (const connection of open) connection.close();
      open.clear();
      return Promise.resolve();
    },
  };
}
