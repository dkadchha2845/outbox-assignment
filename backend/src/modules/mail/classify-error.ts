import type { SmtpPhase } from './smtp-failure.js';
import { SmtpFailure } from './smtp-failure.js';
import { MailSendError, type MailFailureKind } from './transport.js';

/**
 * Decides what a failed SMTP conversation means for the email: try again, give
 * up, or never try again because it may already have been delivered.
 *
 * The decision uses two facts and nothing else:
 *
 *   1. What the server replied, if it replied. A reply is the server's own
 *      statement about the message, so it always wins.
 *        4xx  "not now"  → transient: it did not take the message; retry later.
 *        5xx  "no"       → permanent: it refused; retrying is pointless.
 *
 *   2. If there was no reply (the connection dropped, timed out, or was never
 *      made), how far the conversation had got.
 *        Before the message body started to leave → transient. The server
 *        cannot have the message, so sending again cannot duplicate it.
 *        After → ambiguous. The server may have accepted it and we will never
 *        know. It is not sent again.
 *
 * Everything that is not provably "the server does not have it" ends up as
 * ambiguous. See docs/QUEUE_DESIGN.md, sections 5 and 8.
 */

/** What the classifier needs to know about a failure. */
export interface SmtpFailureFacts {
  phase: SmtpPhase;
  /** Nodemailer's error code. */
  code?: string | undefined;
  /** The server's reply code, when the failure was a reply. */
  responseCode?: number | undefined;
  /** The server's reply text. */
  response?: string | undefined;
}

export interface Classification {
  kind: MailFailureKind;
  /** Stored on the email and shown in the dashboard. Written here or by the mail server. */
  reason: string;
}

/**
 * Failures with no server reply that happen before the message is sent and
 * that the same attempt would meet again every time: our own input was
 * unusable. Nothing was sent, and nothing will change by waiting.
 */
const HOPELESS_WITHOUT_REPLY = new Set(['EAUTH', 'ENOAUTH', 'EENVELOPE', 'EMESSAGE', 'ECONFIG']);

const BEFORE_THE_MESSAGE: Record<Exclude<SmtpPhase, 'body'>, string> = {
  connect: 'Could not connect to the mail server',
  login: 'The connection to the mail server was lost while logging in',
  envelope: 'The connection to the mail server was lost before the message was sent',
};

const UNUSABLE: Record<string, string> = {
  EAUTH: 'The mailbox credentials could not be used to log in',
  ENOAUTH: 'The mailbox credentials could not be used to log in',
  EENVELOPE: 'The sender or recipient address was not accepted',
  EMESSAGE: 'The message could not be sent as built',
  ECONFIG: 'The mail connection is misconfigured',
};

/** One line, printable, bounded: a server's reply is stored and shown, so it is tidied first. */
function tidy(reply: string): string {
  // \p{Cc}: control characters, which includes the line breaks of a multi-line reply.
  const oneLine = reply
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 299)}…`;
}

export function classifySmtpFailure(failure: SmtpFailureFacts): Classification {
  const { phase, responseCode } = failure;
  const code = failure.code ?? 'no code';

  // --- 1. The server answered ---------------------------------------------------
  if (responseCode !== undefined && responseCode >= 400 && responseCode <= 599) {
    const reply = tidy(failure.response ?? String(responseCode));
    return { kind: responseCode < 500 ? 'transient' : 'permanent', reason: reply };
  }

  // --- 2. No usable answer: the phase decides ---------------------------------------
  if (phase === 'body') {
    return {
      kind: 'ambiguous',
      reason:
        'The connection was lost after the message was transmitted and before the mail ' +
        `server confirmed it (${code}). It may or may not have been delivered, so it was not sent again.`,
    };
  }

  if (failure.code !== undefined && HOPELESS_WITHOUT_REPLY.has(failure.code)) {
    return {
      kind: 'permanent',
      reason: `${UNUSABLE[failure.code] ?? 'The send was refused'} (${code}).`,
    };
  }

  return { kind: 'transient', reason: `${BEFORE_THE_MESSAGE[phase]} (${code}).` };
}

/**
 * The error a transport throws for anything that went wrong while sending.
 * An error that is not an `SmtpFailure` did not come from a conversation we
 * can reason about, and is treated as the worst case.
 */
export function toMailSendError(error: unknown): MailSendError {
  if (error instanceof MailSendError) return error;
  if (error instanceof SmtpFailure) {
    const { kind, reason } = classifySmtpFailure(error);
    return new MailSendError(kind, reason, { cause: error });
  }
  return new MailSendError('ambiguous', 'The mail transport failed unexpectedly.', {
    cause: error,
  });
}
