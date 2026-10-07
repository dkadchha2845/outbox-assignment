import { useEffect, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { useScheduleEmails } from '../../hooks/useScheduleEmails';
import { formatDayTime } from '../../lib/date';
import { paths } from '../../lib/paths';
import { ApiError } from '../../services/api';
import type { ScheduleResult } from '../../services/schedule';
import { useToast } from '../ui/Toast';
import type { ComposeValues } from './compose-schema';

const FIELDS = [
  'senderId',
  'recipients',
  'subject',
  'bodyHtml',
  'delaySeconds',
  'hourlyLimit',
  'startAt',
] as const satisfies readonly (keyof ComposeValues)[];

/** The form field a server error is about: `body.recipients.3` is about `recipients`. */
export function fieldOf(path: string): (typeof FIELDS)[number] | null {
  const name = path.replace(/^body\./, '').split('.')[0];
  return FIELDS.find((field) => field === name) ?? null;
}

const emails = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'email' : 'emails'}`;

function announcement(result: ScheduleResult) {
  const removed =
    result.duplicatesRemoved > 0
      ? ` ${result.duplicatesRemoved.toLocaleString('en-US')} repeated ${result.duplicatesRemoved === 1 ? 'address was' : 'addresses were'} left out.`
      : '';
  return {
    title: result.replayed
      ? `Already scheduled: ${emails(result.scheduledCount)}`
      : `${emails(result.scheduledCount)} scheduled`,
    description: `The first goes out ${formatDayTime(result.firstSendAt)}.${removed}`,
  };
}

/**
 * What happens from Send to the Scheduled view: the summary is shown; on
 * confirmation the request is sent once; on success a toast says so and the
 * user is taken to Scheduled; a refusal about a field is put on that field,
 * and anything else is shown in the summary, where it can be tried again.
 */
export function useComposeSubmit(form: UseFormReturn<ComposeValues>) {
  const navigate = useNavigate();
  const toast = useToast();
  const { schedule, isPending, error, result, reset } = useScheduleEmails();
  /** The validated form the summary is showing. Null while it is closed. */
  const [review, setReview] = useState<ComposeValues | null>(null);

  // A refusal that names fields goes to those fields, and the summary closes so they can be seen.
  useEffect(() => {
    if (!(error instanceof ApiError) || error.status !== 422) return;
    const mapped = error.details
      .map((detail) => ({ field: fieldOf(detail.path), message: detail.message }))
      .filter((detail) => detail.field !== null);
    const about = error.code === 'INVALID_RECIPIENTS' ? 'recipients' : mapped[0]?.field;
    if (!about) return;

    for (const { field, message } of mapped) {
      if (field) form.setError(field, { type: 'server', message });
    }
    if (error.code === 'INVALID_RECIPIENTS') {
      form.setError('recipients', { type: 'server', message: error.message });
    }
    setReview(null);
    reset();
  }, [error, form, reset]);

  // Scheduled. The guard on leaving has been told (see `scheduled` below) by the time this runs.
  useEffect(() => {
    if (!result) return;
    toast(announcement(result));
    void navigate(paths.scheduled);
  }, [result, toast, navigate]);

  return {
    review,
    isPending,
    error,
    /** True once the server has accepted the email: there is no longer anything to lose by leaving. */
    scheduled: result !== undefined,
    /** Send was pressed and the form is valid: show what is about to happen. */
    open: (values: ComposeValues) => setReview(values),
    cancel: () => {
      setReview(null);
      reset();
    },
    confirm: () => {
      if (!review) return;
      schedule({
        senderId: review.senderId,
        subject: review.subject,
        bodyHtml: review.bodyHtml,
        recipients: review.recipients,
        startAt: review.startAt ? review.startAt.toISOString() : null,
        delaySeconds: review.delaySeconds,
        hourlyLimit: review.hourlyLimit,
      });
    },
  };
}
