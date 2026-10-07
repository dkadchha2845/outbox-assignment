import { cn } from '../../lib/cn';
import type { EmailStatus } from '../../types/api';

const LABELS: Record<EmailStatus, string> = {
  scheduled: 'Scheduled',
  processing: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** What a status is called on screen. One list, so a row and the detail view agree. */
export const statusLabel = (status: EmailStatus): string => LABELS[status];

/**
 * The grey "Sent" pill of the Figma, and its counterparts for the other
 * states. The Figma draws no failed email; "Failed" uses the design's one
 * red, so that a failure does not look like a delivery.
 */
export function StatusPill({ status, title }: { status: EmailStatus; title?: string | undefined }) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-(--size-pill) items-center rounded-full border px-2 align-middle text-xs font-medium whitespace-nowrap',
        status === 'failed'
          ? 'border-danger-tint bg-danger-tint text-danger'
          : 'border-sent-line bg-sent-tint text-ink-soft',
      )}
    >
      {LABELS[status]}
    </span>
  );
}
