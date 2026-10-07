import { api } from './api';

/** The body of `POST /api/emails/schedule`. See docs/API_SPEC.md, section 6. */
export interface ScheduleRequest {
  senderId: string;
  subject: string;
  bodyHtml: string;
  recipients: string[];
  /** ISO 8601, or null for now. */
  startAt: string | null;
  delaySeconds: number;
  hourlyLimit: number;
}

export interface ScheduleResult {
  campaignId: string;
  /** What the server stored, after validating and de-duplicating the list itself. */
  scheduledCount: number;
  duplicatesRemoved: number;
  firstSendAt: string;
  lastPlannedSendAt: string;
  effective: { delayMs: number; hourlyLimit: number };
  /** True when this request repeated an earlier one and the original result is returned. */
  replayed: boolean;
}

/**
 * A key that names one attempt to schedule, to be sent with every try of that
 * attempt. `randomUUID` exists only on https and localhost; elsewhere the key
 * is made from random bytes, which the server accepts just the same.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Schedules a campaign. With the same key and the same request, the server
 * answers a repeat with the original result and creates nothing new.
 */
export function scheduleEmails(
  request: ScheduleRequest,
  idempotencyKey: string,
): Promise<ScheduleResult> {
  return api.post<ScheduleResult>('/api/emails/schedule', request, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}
