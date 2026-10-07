/**
 * The shapes the API speaks. See docs/API_SPEC.md. These mirror the backend's
 * types by hand: the two workspaces share a contract, not code.
 */

/** `meta` of a list response. */
export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: PaginationMeta;
}

/** One thing wrong with a request, for example `{ path: 'body.hourlyLimit', message: '...' }`. */
export interface ErrorDetail {
  path: string;
  message: string;
}

export interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ErrorDetail[];
    requestId?: string;
  };
}

/** `GET /api/auth/me`. */
export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

/** An email's state, as the API spells it. */
export type EmailStatus = 'scheduled' | 'processing' | 'sent' | 'failed' | 'cancelled';

/** One row of `GET /api/emails/scheduled` or `/sent`. Times are ISO 8601 in UTC. */
export interface EmailListItem {
  id: string;
  recipient: string;
  subject: string;
  /** The start of the message as plain text. */
  preview: string;
  status: EmailStatus;
  scheduledAt: string;
  /** Set when the sender's hourly limit moved the email into a later window. */
  deferredUntil: string | null;
  sentAt: string | null;
  failedAt: string | null;
  failureReason: string | null;
  sender: { id: string; email: string; displayName: string };
  campaignId: string;
}

/** `GET /api/emails/:id`: a list item, and everything else there is to know about the email. */
export interface EmailDetail extends EmailListItem {
  /** Sanitized by the server when the campaign was stored. */
  bodyHtml: string;
  /** The ID the SMTP server gave the message. Null until it is sent. */
  messageId: string | null;
  /** Where Ethereal shows the message it caught. Null until it is sent. */
  previewUrl: string | null;
  attemptCount: number;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One of the user's sending identities, from `GET /api/senders`. SMTP credentials are never sent. */
export interface Sender {
  id: string;
  email: string;
  displayName: string;
  isDefault: boolean;
  isActive: boolean;
  /** What applies to this sender: its own values where it has them, the system's otherwise. */
  limits: { hourlyLimit: number; minDelayMs: number };
  /** The system's ceiling and floor, which no sender may exceed. */
  bounds: { maxHourlyLimit: number; minDelayMs: number };
}

/**
 * `GET /api/slack/status`: where rate-limit alerts go, if anywhere. The
 * webhook and the token never leave the server.
 */
export type SlackStatus =
  | {
      /** False when the server has no Slack credentials: connecting is then not possible. */
      configured: boolean;
      connected: false;
    }
  | {
      configured: boolean;
      connected: true;
      /** `revoked`: Slack stopped accepting the webhook, and the user has to connect again. */
      status: 'active' | 'revoked' | 'error';
      teamName: string;
      channelName: string;
      connectedAt: string;
      lastNotifiedAt: string | null;
      /** Slack's short code for the last failure, such as `channel_is_archived`. */
      lastError: string | null;
    };
