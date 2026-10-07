import { formatFullDateTime, formatMessageDate } from '../../lib/date';
import type { EmailDetail } from '../../types/api';
import { initialsOf } from '../layout/UserCard';
import { DeliveryFacts } from './DeliveryFacts';
import { EmailBody } from './EmailBody';
import { finishTimeOf, sendTimeOf } from './EmailRow';
import { StatusPill } from './StatusPill';
import { TimePill } from './TimePill';

/** At the right of the sender's line: when it goes out, or how and when it ended. */
function Outcome({ email }: { email: EmailDetail }) {
  if (email.status === 'scheduled') return <TimePill at={sendTimeOf(email)} />;

  const at = finishTimeOf(email);
  return (
    <span className="flex items-center gap-2.5">
      <StatusPill status={email.status} />
      {at ? (
        <time dateTime={at} title={formatFullDateTime(at)} className="text-xs text-muted">
          {formatMessageDate(at)}
        </time>
      ) : null}
    </span>
  );
}

/**
 * One email in full, laid out as the Figma's detail view: an initial on a
 * green disc, who it is from and to, when, and the message under them. The
 * Figma shows an email that was received ("to me"); here it is one the user
 * sent, so the line names the recipient. Attachments are not part of this
 * application (PRD, OQ-2).
 */
export function EmailDetailView({ email }: { email: EmailDetail }) {
  return (
    <article>
      <div className="flex items-start gap-4">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-avatar text-base font-semibold text-white"
        >
          {initialsOf(email.sender.displayName).charAt(0)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-base font-semibold text-ink">{email.sender.displayName}</span>
            <span className="text-xs break-all text-muted">&lt;{email.sender.email}&gt;</span>
          </p>
          <p className="mt-1.5 text-sm break-all text-muted">to {email.recipient}</p>
        </div>
        <div className="shrink-0 pt-0.5">
          <Outcome email={email} />
        </div>
      </div>

      <div className="mt-6 pl-14">
        {email.status === 'failed' ? (
          <p role="note" className="mb-6 rounded-lg bg-danger-tint px-4 py-3 text-sm text-danger">
            <strong className="font-semibold">This email was not sent.</strong>{' '}
            {email.failureReason ?? 'The reason was not recorded.'}
          </p>
        ) : null}

        <EmailBody html={email.bodyHtml} />
        <DeliveryFacts email={email} />
      </div>
    </article>
  );
}
