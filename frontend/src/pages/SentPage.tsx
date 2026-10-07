import { ListFilter, Send } from 'lucide-react';
import { EmailListPanel } from '../components/emails/EmailListPanel';
import { StatusFilter } from '../components/emails/StatusFilter';
import { EmptyState } from '../components/ui/EmptyState';
import { useEmailCounts } from '../hooks/useEmailCounts';
import { usePageParam, useSentEmails, useStatusParam } from '../hooks/useEmails';
import { paths } from '../lib/paths';

import { useListFilters } from '../hooks/useSearchParamsState';
import { useEmailSearch } from '../hooks/useEmailSearch';

/** Emails that were sent, and emails that could not be, most recent first (FR-25). */
export function SentPage() {
  const page = usePageParam();
  const status = useStatusParam();
  const { filters, set: setFilters } = useListFilters();
  const isSearch = Boolean(filters.q || filters.senderId || filters.from || filters.to);

  const listQuery = useSentEmails(page, status, { enabled: !isSearch });
  const searchQuery = useEmailSearch(
    { ...filters, status: status ?? 'sent,failed', page, pageSize: 25 },
    { enabled: isSearch },
  );
  const query = isSearch ? searchQuery : listQuery;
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
        onClearSearch={() =>
          setFilters({ q: '', senderId: '', from: '', to: '' }, { replace: true })
        }
        isSearch={isSearch}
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
            <EmptyState
              icon={ListFilter}
              title={status === 'failed' ? 'No failed emails' : 'No sent emails'}
              action={{ label: 'Show all', to: paths.sent }}
            >
              {status === 'failed'
                ? 'Nothing has failed. Emails that could not be sent are listed here with the reason.'
                : 'Nothing has been sent yet. The emails listed under All could not be sent.'}
            </EmptyState>
          ) : (
            <EmptyState icon={Send} title="Nothing sent yet">
              Emails move here from Scheduled as they go out, each with the time it was sent. Any
              that cannot be sent are listed here too, with the reason.
            </EmptyState>
          )
        }
      />
    </section>
  );
}
