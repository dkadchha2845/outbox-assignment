/**
 * Names used in Redis by the queues. Queue names, like job IDs, may not
 * contain ':' because BullMQ uses it to build its own keys.
 */
export const EMAIL_QUEUE = 'email-send';

/** The one kind of job on the email queue. */
export const SEND_EMAIL_JOB = 'send-email';

/**
 * The BullMQ job ID for an email. This is the only place the format is written.
 *
 * It is a pure function of the email's ID, so adding the "same" job twice
 * resolves to the same ID and BullMQ keeps one. The database enforces the same
 * rule with a CHECK constraint on `emails.bull_job_id`.
 *
 * A hyphen separates the parts because BullMQ does not allow ':' in custom job IDs.
 */
export function emailJobId(emailId: string): string {
  return `email-${emailId}`;
}
