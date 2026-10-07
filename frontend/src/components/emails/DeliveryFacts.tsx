import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatFullDateTime } from '../../lib/date';
import type { EmailDetail } from '../../types/api';
import { statusLabel } from './StatusPill';

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 py-1.5">
      <dt className="w-32 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  );
}

const moment = (iso: string) => <time dateTime={iso}>{formatFullDateTime(iso)}</time>;

/**
 * What happened to an email, as the server recorded it: its status, the
 * times, how many attempts it took, and where to see the message itself
 * (FR-26). The Figma's detail view is a received email and has none of this;
 * it is set quietly under the body.
 */
export function DeliveryFacts({ email }: { email: EmailDetail }) {
  return (
    <section aria-labelledby="delivery-title" className="mt-10 border-t border-line-soft pt-5">
      <h2 id="delivery-title" className="text-label font-medium tracking-wide text-faint uppercase">
        Delivery
      </h2>
      <dl className="mt-2 text-sm">
        <Fact term="Status">
          {email.status === 'scheduled' && email.deferredUntil
            ? 'Rescheduled'
            : statusLabel(email.status)}
        </Fact>
        <Fact term="From">
          {email.sender.displayName} &lt;{email.sender.email}&gt;
        </Fact>
        <Fact term="Scheduled for">{moment(email.scheduledAt)}</Fact>
        {email.deferredUntil ? (
          <Fact term="Moved to">
            {moment(email.deferredUntil)}
            <span className="block text-xs text-muted">
              The sender’s hourly limit was reached, so this email waits for the next hour.
            </span>
          </Fact>
        ) : null}
        {email.sentAt ? <Fact term="Sent">{moment(email.sentAt)}</Fact> : null}
        {email.failedAt ? <Fact term="Failed">{moment(email.failedAt)}</Fact> : null}
        {email.failureReason ? <Fact term="Reason">{email.failureReason}</Fact> : null}
        {email.attemptCount > 0 ? <Fact term="Attempts">{email.attemptCount}</Fact> : null}
        {email.messageId ? (
          <Fact term="Message ID">
            <span className="break-all select-all">{email.messageId}</span>
          </Fact>
        ) : null}
      </dl>
      {email.previewUrl ? (
        <a
          href={email.previewUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 inline-flex h-(--size-control) items-center gap-2 rounded-full border border-primary px-5 text-sm text-primary transition-colors hover:bg-primary-tint"
        >
          View the sent message on Ethereal
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
      ) : null}
    </section>
  );
}
