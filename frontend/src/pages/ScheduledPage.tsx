import { Clock } from 'lucide-react';
import { EmailListPanel } from '../components/emails/EmailListPanel';
import { EmptyState } from '../components/ui/EmptyState';
import { usePageParam, useScheduledEmails } from '../hooks/useEmails';
import { paths } from '../lib/paths';

import { useListFilters } from '../hooks/useSearchParamsState';
import { useEmailSearch } from '../hooks/useEmailSearch';

/** Emails that are waiting to be sent, or being sent, soonest first (FR-24). */
export function ScheduledPage() {
  const page = usePageParam();
  const { filters } = useListFilters();
  const isSearch = Boolean(filters.q || filters.senderId || filters.from || filters.to);

  const listQuery = useScheduledEmails(page, { enabled: !isSearch });
  const searchQuery = useEmailSearch(
    { ...filters, status: 'scheduled,processing', page, pageSize: 25 },
    { enabled: isSearch },
  );
  const query = isSearch ? searchQuery : listQuery;
  const { set: setFilters } = useListFilters();

  return (
    <section aria-labelledby="scheduled-title">
      <h1 id="scheduled-title" className="sr-only">
        Scheduled
      </h1>
      <EmailListPanel
        view="scheduled"
        caption="Scheduled emails"
        query={query}
        isSearch={isSearch}
        onClearSearch={() =>
          setFilters({ q: '', senderId: '', from: '', to: '' }, { replace: true })
        }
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
