/**
 * Every log line carries an `event` field with one of these names. A fixed
 * vocabulary means logs can be searched and counted by event without parsing
 * message text, and a typo is a compile error.
 *
 * Lines about an email also carry `emailId`, `campaignId`, `senderId`, and
 * `jobId` where they apply. See docs/PRD.md section 14.
 */
export type LogEvent =
  // Process lifecycle
  | 'API_STARTED'
  | 'API_START_FAILED'
  | 'WORKER_STARTED'
  | 'WORKER_START_FAILED'
  | 'SHUTDOWN_STARTED'
  | 'SHUTDOWN_STEP_FAILED'
  | 'SHUTDOWN_COMPLETED'
  | 'SHUTDOWN_TIMED_OUT'
  // HTTP
  | 'HTTP_REQUEST'
  | 'UNEXPECTED_ERROR'
  // Authentication
  | 'LOGIN_SUCCEEDED'
  | 'LOGIN_REFUSED'
  | 'LOGOUT'
  // Senders
  | 'SENDER_PROVISIONED'
  | 'SENDER_PROVISION_FAILED'
  // Infrastructure
  | 'REDIS_ERROR'
  | 'RATE_LIMIT_STORE_ERROR'
  | 'DB_QUERY'
  // Email pipeline
  | 'CAMPAIGN_SCHEDULED'
  | 'CAMPAIGN_DUPLICATE_REQUEST'
  | 'QUEUE_REPAIRED'
  | 'QUEUE_REPAIR_FAILED'
  | 'EMAIL_JOB_STARTED'
  | 'EMAIL_CLAIM_SKIPPED'
  | 'EMAIL_JOB_POSTPONED'
  | 'EMAIL_RETRY_SCHEDULED'
  | 'EMAIL_RATE_LIMITED'
  | 'EMAIL_RESCHEDULED'
  | 'EMAIL_SEND_RELEASED'
  | 'SENDER_LIMIT_REACHED'
  | 'EMAIL_SENT'
  | 'EMAIL_FAILED'
  | 'EMAIL_AMBIGUOUS'
  // Slack
  | 'SLACK_CONNECTED'
  | 'SLACK_CONNECT_REFUSED'
  | 'SLACK_DISCONNECTED'
  | 'SLACK_REVOKE_FAILED'
  | 'SLACK_ALERT_SENT'
  | 'SLACK_ALERT_SKIPPED'
  | 'SLACK_ALERT_FAILED'
  // Search
  | 'ELASTICSEARCH_INDEXED'
  | 'ELASTICSEARCH_INDEX_FAILED'
  | 'ELASTICSEARCH_INDEX_CREATED'
  | 'ELASTICSEARCH_UNAVAILABLE'
  | 'ELASTICSEARCH_REINDEXED'
  | 'ADMIN_AUTH_FAILED'
  | 'ADMIN_QUEUE_ACTION';

/** The fields of a log line. `event` is required; everything else is context. */
export interface LogFields {
  event: LogEvent;
  [key: string]: unknown;
}
