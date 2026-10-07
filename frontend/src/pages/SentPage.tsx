import { ListFilter, Send } from 'lucide-react';
import { EmailListPanel } from '../components/emails/EmailListPanel';
import { StatusFilter } from '../components/emails/StatusFilter';
import { EmptyState } from '../components/ui/EmptyState';
import { useEmailCounts } from '../hooks/useEmailCounts';
import { useViewSearch } from '../hooks/useEmailSearch';
import { usePageParam, useSentEmails, useStatusParam } from '../hooks/useEmails';
import { paths } from '../lib/paths';

/** Emails that were sent, and emails that could not be, most recent first (FR-25). */
export function SentPage() {
  const page = usePageParam();
  const status = useStatusParam();
  const { query: searchQuery, search } = useViewSearch(status ?? 'sent,failed', page);
  const listQuery = useSentEmails(page, status, { enabled: !search });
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
        query={search ? searchQuery : listQuery}
        search={search}
        caption={
          status === 'failed'
            ? 'Failed emails'
            : status === 'sent'
              ? 'Sent emails'
              : 'Sent and failed emails'
        }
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
