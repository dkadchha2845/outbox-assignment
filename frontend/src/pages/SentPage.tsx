import { Link } from 'react-router';
import { EmailListPanel } from '../components/emails/EmailListPanel';
import { StatusFilter } from '../components/emails/StatusFilter';
import { useEmailCounts } from '../hooks/useEmailCounts';
import { usePageParam, useSentEmails, useStatusParam } from '../hooks/useEmails';
import { paths } from '../lib/paths';

/** Emails that were sent, and emails that could not be, most recent first (FR-25). */
export function SentPage() {
  const page = usePageParam();
  const status = useStatusParam();
  const query = useSentEmails(page, status);
  const counts = useEmailCounts().data;
  // Nothing has failed and nothing is filtered: the view is the Figma's, with no filter row.
  const showFilter = status !== undefined || (counts?.failed ?? 0) > 0;

  return (
    <section aria-labelledby="sent-title">
      <h1 id="sent-title" className="sr-only">
        Sent
      </h1>
      {showFilter ? <StatusFilter active={status} counts={counts} /> : null}
      <EmailListPanel
        view="sent"
        caption={
          status === 'failed'
            ? 'Failed emails'
            : status === 'sent'
              ? 'Sent emails'
              : 'Sent and failed emails'
        }
        query={query}
        empty={
          status ? (
            <p className="p-6 text-sm text-muted">
              No {status === 'failed' ? 'failed' : 'sent'} emails.{' '}
              <Link to={paths.sent} className="text-primary-strong underline">
                Show all
              </Link>
            </p>
          ) : (
            <p className="p-6 text-sm text-muted">Nothing has been sent yet.</p>
          )
        }
      />
    </section>
  );
}
