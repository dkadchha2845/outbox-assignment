import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatFullDateTime } from '../../lib/date';
import { paths } from '../../lib/paths';
import { ApiError } from '../../services/api';
import type { Sender } from '../../types/api';
import { Dialog, dialogButton } from '../ui/Dialog';
import { messageOf } from '../ui/ErrorState';
import type { ComposeValues } from './compose-schema';

const number = (value: number): string => value.toLocaleString('en-US');
const plural = (value: number, one: string, many: string): string =>
  `${number(value)} ${value === 1 ? one : many}`;

/** "8 minutes 18 seconds", "2 hours 5 minutes", "45 seconds". The two largest units. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.round(totalSeconds);
  const parts = [
    [Math.floor(seconds / 3600), 'hour', 'hours'],
    [Math.floor((seconds % 3600) / 60), 'minute', 'minutes'],
    [seconds % 60, 'second', 'seconds'],
  ] as const;
  const shown = parts.filter(([value]) => value > 0).slice(0, 2);
  if (shown.length === 0) return '0 seconds';
  return shown.map(([value, one, many]) => plural(value, one, many)).join(' ');
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 py-1.5">
      <dt className="w-28 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

/**
 * What is about to be scheduled, to be read before it is (FR-12): how many
 * emails, from whom, when the first goes out, how far apart, and how many an
 * hour. Nothing has been sent to the server when this opens; "Schedule" does
 * that. While the request is on its way the dialog cannot be closed or
 * pressed again, and if the request fails the reason is shown here, with the
 * same request ready to be sent again.
 */
export function ScheduleSummaryDialog({
  values,
  sender,
  isPending,
  error,
  onConfirm,
  onCancel,
}: {
  /** The validated form, or null while the dialog is closed. */
  values: ComposeValues | null;
  sender: Sender | undefined;
  isPending: boolean;
  error: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const count = values?.recipients.length ?? 0;
  const spread = values ? (count - 1) * values.delaySeconds : 0;
  const overLimit = values !== null && count > values.hourlyLimit;
  // The key was used for an earlier version of this email, which the server has already scheduled.
  const alreadyScheduled = error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED';

  return (
    <Dialog
      open={values !== null}
      // Not while the request is on its way: its answer would have nowhere to be shown.
      onOpenChange={(open) => {
        if (!open && !isPending) onCancel();
      }}
      title={`Schedule ${plural(count, 'email', 'emails')}?`}
      description="Each recipient gets their own email. Check the details before they are queued."
      footer={
        <>
          <button
            type="button"
            className={dialogButton.quiet}
            disabled={isPending}
            onClick={onCancel}
          >
            Cancel
          </button>
          {alreadyScheduled ? null : (
            <button
              type="button"
              className={dialogButton.primary}
              disabled={isPending}
              aria-busy={isPending}
              onClick={onConfirm}
            >
              {isPending ? 'Scheduling…' : error ? 'Try again' : 'Schedule'}
            </button>
          )}
        </>
      }
    >
      {values ? (
        <dl className="mt-4 text-sm">
          <Fact term="Emails">{plural(count, 'recipient', 'recipients')}</Fact>
          <Fact term="From">{sender?.email ?? 'Unknown sender'}</Fact>
          <Fact term="Subject">{values.subject}</Fact>
          <Fact term="Starts">
            {values.startAt ? (
              <time dateTime={values.startAt.toISOString()}>
                {formatFullDateTime(values.startAt.toISOString())}
              </time>
            ) : (
              'Now'
            )}
          </Fact>
          <Fact term="Delay">
            {plural(values.delaySeconds, 'second', 'seconds')} between emails
            {count > 1 ? (
              <span className="block text-xs text-muted">
                The last one is planned {formatDuration(spread)} after the first.
              </span>
            ) : null}
          </Fact>
          <Fact term="Hourly limit">
            {plural(values.hourlyLimit, 'email', 'emails')} an hour
            {overLimit ? (
              <span className="block text-xs text-muted">
                That is fewer than the {number(count)} to send, so the rest wait for the following
                hours. They stay in Scheduled, with their new times.
              </span>
            ) : null}
          </Fact>
        </dl>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="mt-4 rounded-lg bg-danger-tint px-3.5 py-3 text-sm text-danger"
        >
          {alreadyScheduled ? (
            <>
              An earlier version of this email was already scheduled, before you changed it. Nothing
              was scheduled now.{' '}
              <Link to={paths.scheduled} className="font-semibold underline">
                Check Scheduled
              </Link>{' '}
              before sending again.
            </>
          ) : (
            <>
              <strong className="font-semibold">Not scheduled.</strong> {messageOf(error)}
              {error instanceof ApiError && error.requestId ? (
                <span className="mt-1 block text-xs">Request ID: {error.requestId}</span>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
