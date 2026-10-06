import { z } from 'zod';

/**
 * The shape of a schedule request. Rules that depend on the sender, the
 * system limits, or the clock are checked in the service, which can name the
 * exact bound; this schema only guarantees the types and keeps sizes sane.
 */
export const scheduleBody = z.strictObject({
  senderId: z.uuid(),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    // A subject is a mail header. A line break in it could start another header.
    .regex(/^[^\r\n]*$/, 'must be a single line'),
  bodyHtml: z.string().min(1).max(100_000),
  // The element limit here is a backstop against absurd payloads. The real
  // limit, MAX_RECIPIENTS_PER_CAMPAIGN, is applied to unique valid addresses.
  recipients: z.array(z.string().max(320)).min(1).max(200_000),
  startAt: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .nullish()
    .transform((value) => value ?? null),
  // Decimals are allowed (2.5 seconds); the service converts to milliseconds.
  delaySeconds: z.number().min(0).max(3600),
  hourlyLimit: z.number().int().min(1).max(1_000_000),
});

/**
 * `Idempotency-Key`: chosen by the client, once per attempt to schedule, and
 * repeated on every retry of that attempt. A UUID is the usual choice.
 */
export const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{8,128}$/, 'must be 8 to 128 letters, digits, or the characters _ . : -');
