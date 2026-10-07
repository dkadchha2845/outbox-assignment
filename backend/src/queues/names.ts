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

/** Copies of emails for the search index, written apart from sending for the same reason. */
export const SEARCH_INDEX_QUEUE = 'search-index';

/** Index every email of a campaign that has just been scheduled. */
export const INDEX_CAMPAIGN_JOB = 'index-campaign';

/** Index these emails as they are now, after something about them changed. */
export const INDEX_EMAILS_JOB = 'index-emails';

/**
 * The job ID for indexing a campaign. A schedule request that is repeated
 * adds the same job, and BullMQ keeps one. Jobs for changed emails have no
 * such ID: each change is news, and the index's own versioning puts them in order.
 */
export function indexCampaignJobId(campaignId: string): string {
  return `index-campaign-${campaignId}`;
}

/** Alerts for people, sent apart from email so that neither can hold up the other. */
export const NOTIFICATIONS_QUEUE = 'notifications';

/** A sender has reached its limit for a window. */
export const RATE_LIMIT_ALERT_JOB = 'rate-limit-alert';

/**
 * The job ID of the alert for one sender in one window. Like `emailJobId`, it
 * is a pure function of what the job is about, so however many workers notice
 * that the limit was reached, BullMQ keeps one job.
 */
export function rateLimitAlertJobId(senderId: string, windowStart: number): string {
  return `rl-alert-${senderId}-${windowStart}`;
}
