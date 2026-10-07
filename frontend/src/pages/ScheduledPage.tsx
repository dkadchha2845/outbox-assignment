import { Clock } from 'lucide-react';
import { EmailListPanel } from '../components/emails/EmailListPanel';
import { EmptyState } from '../components/ui/EmptyState';
import { usePageParam, useScheduledEmails } from '../hooks/useEmails';
import { paths } from '../lib/paths';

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
        empty={
          <EmptyState
            icon={Clock}
            title="Nothing scheduled"
            action={{ label: 'Compose', to: paths.compose }}
          >
            Emails you schedule wait here until they are sent. Write one, add your recipients, and
            choose when it goes out.
          </EmptyState>
        }
      />
    </section>
  );
}
