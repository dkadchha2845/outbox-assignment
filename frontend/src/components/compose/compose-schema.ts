import { z } from 'zod';
import type { Sender } from '../../types/api';

/**
 * The rules of the Compose form. They mirror the server's
 * (backend/src/http/schemas/schedule.ts and schedule.service.ts), so that a
 * mistake is pointed out beside the field as it is made. They are a courtesy:
 * the server checks everything again and is the one that decides.
 */
export const MAX_SUBJECT_LENGTH = 200;
export const MAX_BODY_LENGTH = 100_000;
export const MAX_DELAY_SECONDS = 3600;
/** A start time may be this far behind the clock: the time it takes to press Send. */
const PAST_TOLERANCE_MS = 60_000;
const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

export interface ComposeValues {
  senderId: string;
  /** Checked, lowercased, each once. */
  recipients: string[];
  subject: string;
  bodyHtml: string;
  /** Seconds between one email of the campaign and the next. Decimals allowed. */
  delaySeconds: number;
  hourlyLimit: number;
  /** Null means now. */
  startAt: Date | null;
}

/** The limits a schedule request is held to: the chosen sender's. */
export type SenderLimits = Pick<Sender, 'limits'>;

/** What a reader would see of an HTML message: its text, without the markup. */
export function visibleTextOf(html: string): string {
  const text = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  return text.replace(/\u00a0/g, ' ').trim();
}

const seconds = (value: number): string => `${value} ${value === 1 ? 'second' : 'seconds'}`;

/**
 * @param sender The chosen sender, whose minimum delay and hourly limit bound
 *   the two numbers. Without one, only the limits that hold for every sender apply.
 * @param now The clock, for the start time. A parameter so that tests can set it.
 */
export function composeSchema(sender?: SenderLimits, now: () => Date = () => new Date()) {
  const minDelay = sender ? sender.limits.minDelayMs / 1000 : 0;
  const maxHourly = sender?.limits.hourlyLimit;

  const hourlyLimit = z
    .number({ error: 'Enter how many emails an hour' })
    .int('A whole number of emails')
    .min(1, 'At least 1 an hour');

  return z.object({
    senderId: z.string().min(1, 'Choose who this is from'),
    recipients: z.array(z.string()).min(1, 'Add at least one recipient'),
    subject: z
      .string()
      .trim()
      .min(1, 'Enter a subject')
      .max(MAX_SUBJECT_LENGTH, `Keep the subject to ${MAX_SUBJECT_LENGTH} characters or fewer`)
      // A subject is a mail header. The server refuses a line break in one.
      .regex(/^[^\r\n]*$/, 'The subject must be a single line'),
    bodyHtml: z
      .string()
      .max(MAX_BODY_LENGTH, 'This message is too long to send (100 KB at most)')
      .refine((html) => visibleTextOf(html) !== '', 'Write a message'),
    delaySeconds: z
      .number({ error: 'Enter the delay in seconds' })
      .min(minDelay, `At least ${seconds(minDelay)} for this sender`)
      .max(MAX_DELAY_SECONDS, `At most ${MAX_DELAY_SECONDS} seconds (one hour)`),
    hourlyLimit:
      maxHourly === undefined
        ? hourlyLimit
        : hourlyLimit.max(maxHourly, `At most ${maxHourly} an hour for this sender`),
    startAt: z
      .date()
      .nullable()
      .refine(
        (at) => at === null || at.getTime() >= now().getTime() - PAST_TOLERANCE_MS,
        'Choose a time in the future',
      )
      .refine(
        (at) => at === null || at.getTime() <= now().getTime() + MAX_AHEAD_MS,
        'Choose a time within one year from now',
      ),
  });
}

/** A new, empty email from this sender: its own limits, to go out now. */
export function emptyCompose(sender: Sender | undefined): ComposeValues {
  return {
    senderId: sender?.id ?? '',
    recipients: [],
    subject: '',
    bodyHtml: '',
    // NaN is how a number input says "empty". The schema asks for a number then.
    delaySeconds: sender ? sender.limits.minDelayMs / 1000 : Number.NaN,
    hourlyLimit: sender ? sender.limits.hourlyLimit : Number.NaN,
    startAt: null,
  };
}

/** Whether there is anything in the form that would be lost by leaving it. */
export function hasWork(values: Partial<ComposeValues>): boolean {
  return (
    (values.recipients?.length ?? 0) > 0 ||
    (values.subject ?? '').trim() !== '' ||
    visibleTextOf(values.bodyHtml ?? '') !== '' ||
    (values.startAt ?? null) !== null
  );
}
