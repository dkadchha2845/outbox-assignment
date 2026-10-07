import { EmailListPanel } from '../components/emails/EmailListPanel';
import { usePageParam, useScheduledEmails } from '../hooks/useEmails';

/** Emails that are waiting to be sent, or being sent, soonest first (FR-24). */
export function ScheduledPage() {
  const page = usePageParam();
  const query = useScheduledEmails(page);

  return (
    <section aria-labelledby="scheduled-title">
      <h1 id="scheduled-title" className="sr-only">
        Scheduled
      </h1>
      <EmailListPanel
        view="scheduled"
        caption="Scheduled emails"
        query={query}
        empty={<p className="p-6 text-sm text-muted">No emails are scheduled.</p>}
      />
    </section>
  );
}
